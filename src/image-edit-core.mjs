/* Screenshot-style image editing: pure data functions only (no DOM), so they run
   in Node tests and in the plugin bundle alike.

   The mark format is the same one 猛人学习's editor uses (app/web/shotedit.js), so
   the two tools draw the same picture:
   crop  = [left, top, right, bottom] as fractions of the image
   items = {k:'pen'|'erase', c?, w, p:[[x,y], …]}
           {k:'arrow'|'line'|'ellipse'|'rect'|'fill', c, w, p:[[x,y],[x,y]]}
           {k:'text', c, s, x, y, t}
   Coordinates are pixels of the un-cropped, already-mirrored image; the crop is
   applied last, when the file is written. Line widths and font sizes scale with
   the image width (1280 px wide ≈ 1×) so a large and a small screenshot look
   alike. Nothing here is ever stored in the vault: it lives only inside one
   editing window. */

const TEXT_LH = 1.3;
const WIDTHS = [['细', 2], ['默认', 3], ['中', 5], ['粗', 8], ['特粗', 12]];
const SIZES = [['小号', 16], ['中号', 24], ['大号', 36], ['特大', 52]];
const COLORS = ['#ff3b30', '#ff9500', '#ffcc00', '#34c759', '#00a2ff', '#5856d6', '#ff2d92', '#000000', '#ffffff', '#8e8e93'];
const SHAPES = ['arrow', 'line', 'ellipse', 'rect', 'fill'];
const TOOLS = ['crop', 'pen', 'arrow', 'line', 'ellipse', 'rect', 'fill', 'text', 'erase'];
const FONT_FAMILY = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Source Han Sans SC", sans-serif';
const MIN_CROP = 0.03;
const UNDO_MAX = 100;
const DEFAULT_PREFS = { tool: '', color: '#ff3b30', width: 5, size: 24 };
const MAX_PIXELS_MOBILE = 16777216; // iOS canvas area limit
const MAX_PIXELS_WARN = 50000000;
// Obsidian only draws these formats back into the file it came from.
const EDITABLE_EXT = ['png', 'jpg', 'jpeg', 'webp'];
const REJECT_EXT = { gif: 'GIF 会丢动画，暂不支持编辑', svg: 'SVG 是矢量图，浏览器不能按原格式存回去', bmp: '这种格式浏览器不能按原格式保存', avif: '这种格式浏览器不能按原格式保存', heic: '这种格式浏览器不能按原格式保存', tif: '这种格式浏览器不能按原格式保存', tiff: '这种格式浏览器不能按原格式保存' };

const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const fullCrop = (crop) => crop[0] <= 0.001 && crop[1] <= 0.001 && crop[2] >= 0.999 && crop[3] >= 0.999;
const cropOrNull = (crop) => fullCrop(crop) ? null : crop.map(x => Math.round(x * 10000) / 10000);
// How thick a stroke or how large text is in picture pixels. What the eye judges
// is the size on the screen while drawing, so the factor comes from how much the
// picture is shrunk to fit the window (see fitScale), not from its width. A wide
// chart and a tall phone screenshot are shrunk by very different amounts; sizing
// by width made every tool look tiny on the tall one.
const markFactor = (scale) => clamp(1 / (scale > 0 ? scale : 1), 0.2, 20);
const strokePx = (width, factor) => +(width * factor).toFixed(1);
const erasePx = (width, factor) => +(Math.max(12, width * 4) * factor).toFixed(1);
const textPx = (size, factor) => +(size * factor).toFixed(1);
const fontString = (sizePx) => sizePx + 'px ' + FONT_FAMILY;

// How much to shrink the image for the screen: never larger than 2.5×, never 0.
function fitScale(availWidth, availHeight, width, height) {
  if (!width || !height) return 1;
  return Math.min(Math.max(0.01, availWidth / width), Math.max(0.01, availHeight / height), 2.5);
}

// Text is drawn from its top-left corner; the box is what the eraser and the
// click-to-edit test use. measure(text, sizePx) returns a pixel width.
function textBox(item, measure) {
  const lines = String(item.t ?? '').split('\n');
  let width = item.s * 0.5;
  for (const line of lines) width = Math.max(width, measure(line, item.s));
  return [item.x, item.y, item.x + width, item.y + lines.length * item.s * TEXT_LH];
}

// The two short strokes of the arrow head: length max(width×4, 12), 0.55 rad.
function arrowTips(item) {
  const p = item.p;
  if (!p || p.length < 2) return null;
  const a = p[0], b = p[p.length - 1];
  const dx = b[0] - a[0], dy = b[1] - a[1];
  if (dx * dx + dy * dy < 16) return null;
  const angle = Math.atan2(dy, dx), length = Math.max(item.w * 4, 12);
  return [-0.55, 0.55].map(step => [b[0] - length * Math.cos(angle + step), b[1] - length * Math.sin(angle + step)]);
}

// Topmost text under a point, with a little slack that shrinks as the image grows.
function hitText(items, point, scale, measure) {
  const margin = 4 / (scale || 1);
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.k !== 'text') continue;
    const [l, t, r, b] = textBox(item, measure);
    if (point[0] >= l - margin && point[0] <= r + margin && point[1] >= t - margin && point[1] <= b + margin) return i;
  }
  return -1;
}

// The eraser takes a whole text block when it touches it; strokes are erased
// pixel by pixel through 'destination-out', so they are untouched here.
function eraseTexts(items, from, to, width, measure) {
  const m = width / 2;
  const l = Math.min(from[0], to[0]) - m, r = Math.max(from[0], to[0]) + m;
  const t = Math.min(from[1], to[1]) - m, b = Math.max(from[1], to[1]) + m;
  const kept = items.filter(item => {
    if (item.k !== 'text') return true;
    const [x0, y0, x1, y1] = textBox(item, measure);
    return x1 < l || x0 > r || y1 < t || y0 > b;
  });
  return { items: kept, removed: items.length !== kept.length };
}

// Mirroring moves marks to the other side; text keeps its own left-to-right
// shape (it is not turned into mirror writing) and only changes place.
function mirrorItems(items, imageWidth, measure) {
  return items.map(item => {
    if (item.k === 'text') {
      const [l, , r] = textBox(item, measure);
      return { ...item, x: +(imageWidth - item.x - (r - l)).toFixed(1) };
    }
    return { ...item, p: item.p.map(([x, y]) => [+(imageWidth - x).toFixed(1), y]) };
  });
}
const mirrorCrop = crop => [1 - crop[2], crop[1], 1 - crop[0], crop[3]];

// Dragging the crop frame. 'new' draws a fresh box, 'move' shifts it, other
// handles are the eight edges/corners (n/s/e/w joined).
function cropDrag(handle, base, startPoint, point, min = MIN_CROP) {
  const dx = point[0] - startPoint[0], dy = point[1] - startPoint[1];
  let [l, t, r, b] = base;
  if (handle === 'new') {
    return [Math.min(startPoint[0], point[0]), Math.min(startPoint[1], point[1]),
      Math.max(startPoint[0], point[0]), Math.max(startPoint[1], point[1])];
  }
  if (handle === 'move') {
    const w = r - l, h = b - t;
    l = clamp(l + dx, 0, 1 - w); t = clamp(t + dy, 0, 1 - h);
    return [l, t, l + w, t + h];
  }
  if (handle.includes('w')) l = clamp(l + dx, 0, r - min);
  if (handle.includes('e')) r = clamp(r + dx, l + min, 1);
  if (handle.includes('n')) t = clamp(t + dy, 0, b - min);
  if (handle.includes('s')) b = clamp(b + dy, t + min, 1);
  return [l, t, r, b];
}

// The pixels the crop keeps, rounded to whole pixels and never empty.
function cropRect(crop, width, height) {
  // A crop is never empty: the kept pixels stay inside the picture, so a frame
  // pressed against the far edge still yields at least one row and column.
  const x = Math.min(Math.round(clamp(crop[0], 0, 1) * width), Math.max(0, width - 1));
  const y = Math.min(Math.round(clamp(crop[1], 0, 1) * height), Math.max(0, height - 1));
  const right = Math.min(Math.round(clamp(crop[2], 0, 1) * width), width);
  const bottom = Math.min(Math.round(clamp(crop[3], 0, 1) * height), height);
  return { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y) };
}

function hasChanges(state) {
  return !!(state.items.length || state.flip || !fullCrop(state.crop));
}

// Cropping changes the picture's proportions unless the frame keeps the shape.
function aspectChanged(imageWidth, imageHeight, crop) {
  const rect = cropRect(crop, imageWidth, imageHeight);
  return Math.abs(rect.width / rect.height - imageWidth / imageHeight) > 0.01;
}

const snapshotOf = (state) => JSON.stringify({ items: state.items, crop: state.crop, flip: state.flip });
function restoreFrom(state, json) {
  const saved = JSON.parse(json);
  state.items = saved.items; state.crop = saved.crop; state.flip = saved.flip; state.sel = -1;
}

const widthLabel = width => (WIDTHS.find(x => x[1] === width) || [String(width)])[0];
const sizeLabel = size => (SIZES.find(x => x[1] === size) || [String(size)])[0];

// The last used tool, colour, stroke width and font size survive a reload; the
// crop tool is deliberately not remembered.
function sanitizePrefs(saved, fallback) {
  const out = { ...fallback };
  if (!saved || typeof saved !== 'object') return out;
  if (typeof saved.tool === 'string' && TOOLS.includes(saved.tool) && saved.tool !== 'crop') out.tool = saved.tool;
  if (typeof saved.color === 'string' && /^#[0-9a-f]{6}$/i.test(saved.color)) out.color = saved.color.toLowerCase();
  if (WIDTHS.some(x => x[1] === saved.width)) out.width = saved.width;
  if (SIZES.some(x => x[1] === saved.size)) out.size = saved.size;
  return out;
}

function mimeFor(path) {
  const ext = String(path).split('.').pop().toLowerCase();
  return ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/' + ext;
}
const normalizedMime = type => String(type || '').toLowerCase().replace('image/jpg', 'image/jpeg');

// Why this link cannot be edited here (null = fine).
function refusalFor({ target, extension, resolved, isMobile }) {
  if (/^https?:/i.test(target) || /^data:/i.test(target)) return '网络图片没有对应文件，不能覆盖保存';
  if (!resolved) return '找不到这张图片的文件';
  if (extension === 'gif') return REJECT_EXT.gif;
  if (REJECT_EXT[extension]) return REJECT_EXT[extension];
  if (!EDITABLE_EXT.includes(extension)) return '只能编辑 PNG、JPG 和 WEBP 图片';
  return null;
}

// Canvas area limits, mobile stricter than desktop.
function sizeWarning(width, height, isMobile) {
  const pixels = width * height;
  if (isMobile) return pixels > MAX_PIXELS_MOBILE ? '这张图太大（超过 1600 万像素），手机上的画布装不下，请在电脑上编辑' : null;
  return pixels > MAX_PIXELS_WARN ? '这张图有 ' + Math.round(pixels / 1e6) + ' 百万像素，编辑和保存可能比较慢' : null;
}

export {
  TEXT_LH, WIDTHS, SIZES, COLORS, SHAPES, TOOLS, FONT_FAMILY, MIN_CROP, UNDO_MAX,
  MAX_PIXELS_MOBILE, MAX_PIXELS_WARN, EDITABLE_EXT, DEFAULT_PREFS,
  clamp, fullCrop, cropOrNull, markFactor, strokePx, erasePx, textPx, fontString,
  fitScale, textBox, arrowTips, hitText, eraseTexts, mirrorItems, mirrorCrop, cropDrag,
  cropRect, hasChanges, aspectChanged, snapshotOf, restoreFrom, widthLabel, sizeLabel,
  sanitizePrefs, mimeFor, normalizedMime, refusalFor, sizeWarning,
};
