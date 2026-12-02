/* Canvas painting for the image editor: same strokes as 猛人学习's shotedit.js
   (round caps, arrow heads max(width×4, 12) long and 0.55 rad wide, text line
   height 1.3 with the baseline at y + ascent). The eraser only removes what was
   drawn, never the photo underneath, because marks live on their own layer. */
import { TEXT_LH, fontString, arrowTips, textBox, cropRect } from './image-edit-core.mjs';

// Marks are painted on a layer the same size as the photo, so 'destination-out'
// (the eraser) can only take away earlier marks.
function ensureLayer(layer, width, height) {
  if (layer.width !== width || layer.height !== height) { layer.width = width; layer.height = height; }
  else layer.getContext('2d').clearRect(0, 0, width, height);
  return layer;
}

function drawShape(ctx, item) {
  const p = item.p;
  if (!p || !p.length) return;
  ctx.save();
  ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = item.w;
  ctx.strokeStyle = ctx.fillStyle = item.c || '#000';
  if (item.k === 'erase') ctx.globalCompositeOperation = 'destination-out';
  if (item.k === 'pen' || item.k === 'erase') {
    ctx.beginPath();
    if (p.length === 1) { ctx.arc(p[0][0], p[0][1], item.w / 2, 0, Math.PI * 2); ctx.fill(); }
    else { ctx.moveTo(p[0][0], p[0][1]); for (let i = 1; i < p.length; i++) ctx.lineTo(p[i][0], p[i][1]); ctx.stroke(); }
  } else {
    const a = p[0], b = p[p.length - 1];
    const x = Math.min(a[0], b[0]), y = Math.min(a[1], b[1]);
    const w = Math.abs(b[0] - a[0]), h = Math.abs(b[1] - a[1]);
    if (item.k === 'line' || item.k === 'arrow') {
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
      const tips = item.k === 'arrow' ? arrowTips(item) : null;
      if (tips) for (const tip of tips) { ctx.moveTo(b[0], b[1]); ctx.lineTo(tip[0], tip[1]); }
      ctx.stroke();
    } else if (item.k === 'ellipse') {
      ctx.beginPath(); ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2); ctx.stroke();
    } else if (item.k === 'rect') {
      ctx.lineJoin = 'miter'; ctx.strokeRect(x, y, w, h);
    } else if (item.k === 'fill') {
      ctx.fillRect(x, y, w, h);
    }
  }
  ctx.restore();
}

function ascentOf(ctx, sizePx) {
  ctx.save(); ctx.font = fontString(sizePx);
  const metrics = ctx.measureText('国Ag');
  const ascent = metrics.fontBoundingBoxAscent || sizePx * 1.06;
  ctx.restore();
  return ascent;
}

// The first line's baseline sits one ascent below y; later lines add 1.3×size.
function drawText(ctx, item) {
  ctx.save();
  const ascent = ascentOf(ctx, item.s);
  ctx.font = fontString(item.s);
  ctx.fillStyle = item.c; ctx.textBaseline = 'alphabetic';
  String(item.t ?? '').split('\n').forEach((line, n) => ctx.fillText(line, item.x, item.y + ascent + n * item.s * TEXT_LH));
  ctx.restore();
}

// Paints the whole picture at its natural size: photo (mirrored if asked), the
// mark layer, then text. The text being edited is skipped; the textarea shows
// it. state.layer is reused between frames.
function paint(ctx, state) {
  const { image, items, flip, width: W, height: H, measure } = state;
  if (!image || !W) return;
  const layer = ensureLayer(state.layer, W, H);
  ctx.clearRect(0, 0, W, H);
  ctx.save(); if (flip) { ctx.translate(W, 0); ctx.scale(-1, 1); } ctx.drawImage(image, 0, 0, W, H); ctx.restore();
  const lc = layer.getContext('2d');
  for (const item of items) if (item.k !== 'text') drawShape(lc, item);
  if (state.drawing) drawShape(lc, state.drawing);
  ctx.drawImage(layer, 0, 0);
  items.forEach((item, i) => { if (item.k === 'text' && i !== state.editIndex) drawText(ctx, item); });
  const selected = items[state.selected];
  if (selected && selected.k === 'text' && state.editIndex < 0) {
    // Selected text gets a blue dashed frame, like 猛人学习.
    const box = textBox(selected, measure);
    const scale = state.scale || 1, m = 3 / scale;
    ctx.save(); ctx.strokeStyle = '#2da9ff'; ctx.lineWidth = 1 / scale;
    ctx.setLineDash([4 / scale, 3 / scale]);
    ctx.strokeRect(box[0] - m, box[1] - m, box[2] - box[0] + 2 * m, box[3] - box[1] + 2 * m);
    ctx.restore();
  }
}

// Canvas text helpers the modal needs for hit testing and the editing textarea.
function makeMetrics(ctx) {
  return {
    measure(text, sizePx) {
      ctx.save(); ctx.font = fontString(sizePx);
      const width = ctx.measureText(text).width;
      ctx.restore();
      return width;
    },
    ascent: sizePx => ascentOf(ctx, sizePx),
  };
}

// The cropped picture at its natural resolution, ready to encode.
function composeCanvas(doc, image, state) {
  const canvas = doc.createElement('canvas');
  const rect = cropRect(state.crop, state.width, state.height);
  canvas.width = rect.width; canvas.height = rect.height;
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.translate(-rect.x, -rect.y);
  ctx.save(); if (state.flip) { ctx.translate(state.width, 0); ctx.scale(-1, 1); }
  ctx.drawImage(image, 0, 0, state.width, state.height);
  ctx.restore();
  const layer = doc.createElement('canvas');
  layer.width = state.width; layer.height = state.height;
  const lc = layer.getContext('2d');
  for (const item of state.items) if (item.k !== 'text') drawShape(lc, item);
  ctx.drawImage(layer, 0, 0);
  for (const item of state.items) if (item.k === 'text') drawText(ctx, item);
  ctx.restore();
  return canvas;
}

function toBlob(canvas, mime, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('这台设备不能把图片编码成 ' + mime)), mime, quality);
  });
}

// PNG is lossless; JPG/WEBP keep 0.92, which is visually indistinguishable and
// still small. Re-encoding a JPG loses a little every save, hence 0.92.
function exportBlob(doc, image, state, mime) {
  const canvas = composeCanvas(doc, image, state);
  return toBlob(canvas, mime, mime === 'image/png' ? undefined : 0.92);
}

export { paint, drawShape, drawText, makeMetrics, composeCanvas, exportBlob, ensureLayer };
