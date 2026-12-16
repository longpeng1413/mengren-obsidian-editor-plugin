const TEXT_LH = 1.3, WIDTHS = [['细', 2], ['默认', 3], ['中', 5], ['粗', 8], ['特粗', 12]], SIZES = [['小号', 16], ['中号', 24], ['大号', 36], ['特大', 52]];
const COLORS = ['#ff3b30', '#ff9500', '#ffcc00', '#34c759', '#00a2ff', '#5856d6', '#ff2d92', '#000000', '#ffffff', '#8e8e93'];
const SHAPES = ['arrow', 'line', 'ellipse', 'rect', 'fill'], TOOLS = ['crop', 'pen', 'arrow', 'line', 'ellipse', 'rect', 'fill', 'text', 'erase'];
const FONT_FAMILY = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Source Han Sans SC", sans-serif';
const MIN_CROP = 0.03, UNDO_MAX = 100, DEFAULT_PREFS = { tool: '', color: '#ff3b30', width: 5, size: 24 };
const MAX_PIXELS_MOBILE = 16777216, MAX_PIXELS_WARN = 50000000, EDITABLE_EXT = ['png', 'jpg', 'jpeg', 'webp'];
const REJECT_EXT = { gif: 'GIF 会丢动画，暂不支持编辑', svg: 'SVG 是矢量图，浏览器不能按原格式存回去', bmp: '这种格式浏览器不能按原格式保存', avif: '这种格式浏览器不能按原格式保存', heic: '这种格式浏览器不能按原格式保存', tif: '这种格式浏览器不能按原格式保存',
  tiff: '这种格式浏览器不能按原格式保存' }; const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const fullCrop = c => c[0] <= 0.001 && c[1] <= 0.001 && c[2] >= 0.999 && c[3] >= 0.999; const cropOrNull = c => fullCrop(c) ? null : c.map(x => Math.round(x * 10000) / 10000);
const markFactor = scale => clamp(1 / (scale > 0 ? scale : 1), 0.2, 20);
const strokePx = (w, f) => +(w * f).toFixed(1), erasePx = (w, f) => +(Math.max(12, w * 4) * f).toFixed(1), textPx = (s, f) => +(s * f).toFixed(1);
const fontString = s => `${s}px ${FONT_FAMILY}`; const fitScale = (aw, ah, w, h) => (!w || !h) ? 1 : Math.min(Math.max(0.01, aw / w), Math.max(0.01, ah / h), 2.5);
function textBox(item, measure) { const lines = String(item.t ?? '').split('\n'); let width = item.s * 0.5;
  for (const line of lines) width = Math.max(width, measure(line, item.s)); return [item.x, item.y, item.x + width, item.y + lines.length * item.s * TEXT_LH]; }
function arrowTips(item) { const p = item.p; if (!p || p.length < 2) return null;
  const a = p[0], b = p[p.length - 1], dx = b[0] - a[0], dy = b[1] - a[1]; if (dx * dx + dy * dy < 16) return null;
  const angle = Math.atan2(dy, dx), len = Math.max(item.w * 4, 12);
  return [-0.55, 0.55].map(step => [b[0] - len * Math.cos(angle + step), b[1] - len * Math.sin(angle + step)]); } function hitText(items, point, scale, measure) {
  const m = 4 / (scale || 1); for (let i = items.length - 1; i >= 0; i--) { if (items[i].k !== 'text') continue; const [l, t, r, b] = textBox(items[i], measure);
    if (point[0] >= l - m && point[0] <= r + m && point[1] >= t - m && point[1] <= b + m) return i; } return -1; } function eraseTexts(items, from, to, width, measure) {
  const m = width / 2, l = Math.min(from[0], to[0]) - m, r = Math.max(from[0], to[0]) + m, t = Math.min(from[1], to[1]) - m, b = Math.max(from[1], to[1]) + m;
  const kept = items.filter(it => it.k !== 'text' || (box => box[2] < l || box[0] > r || box[3] < t || box[1] > b)(textBox(it, measure)));
  return { items: kept, removed: items.length !== kept.length }; }
const mirrorItems = (items, w, m) => items.map(it => it.k === 'text' ? { ...it, x: +(w - it.x - (textBox(it, m)[2] - textBox(it, m)[0])).toFixed(1) } : { ...it,
  p: it.p.map(([x, y]) => [+(w - x).toFixed(1), y]) }); const mirrorCrop = c => [1 - c[2], c[1], 1 - c[0], c[3]]; function cropDrag(handle, base, start, point, min = MIN_CROP) {
  const dx = point[0] - start[0], dy = point[1] - start[1]; let [l, t, r, b] = base;
  if (handle === 'new') return [Math.min(start[0], point[0]), Math.min(start[1], point[1]), Math.max(start[0], point[0]), Math.max(start[1], point[1])];
  if (handle === 'move') { const w = r - l, h = b - t; l = clamp(l + dx, 0, 1 - w); t = clamp(t + dy, 0, 1 - h); return [l, t, l + w, t + h]; }
  if (handle.includes('w')) l = clamp(l + dx, 0, r - min); if (handle.includes('e')) r = clamp(r + dx, l + min, 1);
  if (handle.includes('n')) t = clamp(t + dy, 0, b - min); if (handle.includes('s')) b = clamp(b + dy, t + min, 1); return [l, t, r, b]; }
function cropRect(crop, width, height) {
  const x = Math.min(Math.round(clamp(crop[0], 0, 1) * width), Math.max(0, width - 1)), y = Math.min(Math.round(clamp(crop[1], 0, 1) * height), Math.max(0, height - 1));
  return { x, y, width: Math.max(1, Math.min(Math.round(clamp(crop[2], 0, 1) * width), width) - x), height: Math.max(1,
    Math.min(Math.round(clamp(crop[3], 0, 1) * height), height) - y) }; } const hasChanges = st => !!(st.items.length || st.flip || !fullCrop(st.crop));
const aspectChanged = (w, h, crop) => { const r = cropRect(crop, w, h); return Math.abs(r.width / r.height - w / h) > 0.01; };
const snapshotOf = st => JSON.stringify({ items: st.items, crop: st.crop, flip: st.flip });
const restoreFrom = (st, json) => { const s = JSON.parse(json); st.items = s.items; st.crop = s.crop; st.flip = s.flip; st.sel = -1; };
const widthLabel = w => (WIDTHS.find(x => x[1] === w) || [String(w)])[0], sizeLabel = s => (SIZES.find(x => x[1] === s) || [String(s)])[0];
function sanitizePrefs(saved, fallback) { const out = { ...fallback }; if (!saved || typeof saved !== 'object') return out;
  if (typeof saved.tool === 'string' && TOOLS.includes(saved.tool) && saved.tool !== 'crop') out.tool = saved.tool;
  if (typeof saved.color === 'string' && /^#[0-9a-f]{6}$/i.test(saved.color)) out.color = saved.color.toLowerCase();
  if (WIDTHS.some(x => x[1] === saved.width)) out.width = saved.width; if (SIZES.some(x => x[1] === saved.size)) out.size = saved.size; return out; }
const mimeFor = p => { const e = String(p).split('.').pop().toLowerCase(); return e === 'jpg' || e === 'jpeg' ? 'image/jpeg' : 'image/' + e; };
const normalizedMime = t => String(t || '').toLowerCase().replace('image/jpg', 'image/jpeg'); function refusalFor({ target, extension, resolved }) {
  if (/^https?:/i.test(target) || /^data:/i.test(target)) return '网络图片没有对应文件，不能覆盖保存'; if (!resolved) return '找不到这张图片的文件';
  return REJECT_EXT[extension] || (EDITABLE_EXT.includes(extension) ? null : '只能编辑 PNG、JPG 和 WEBP 图片'); } function sizeWarning(width, height, isMobile) {
  const px = width * height; return isMobile ? (px > MAX_PIXELS_MOBILE ? '这张图太大（超过 1600 万像素），手机上的画布装不下，请在电脑上编辑' : null)
    : (px > MAX_PIXELS_WARN ? `这张图有 ${Math.round(px / 1e6)} 百万像素，编辑和保存可能比较慢` : null); }
function ensureLayer(layer, w, h) { if (layer.width !== w || layer.height !== h) { layer.width = w; layer.height = h; } else layer.getContext('2d').clearRect(0, 0, w, h); return layer;
  } function drawShape(ctx, item) { const p = item.p; if (!p?.length) return;
  ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = item.w; ctx.strokeStyle = ctx.fillStyle = item.c || '#000';
  if (item.k === 'erase') ctx.globalCompositeOperation = 'destination-out'; if (item.k === 'pen' || item.k === 'erase') {
    ctx.beginPath(); if (p.length === 1) { ctx.arc(p[0][0], p[0][1], item.w / 2, 0, Math.PI * 2); ctx.fill(); }
    else { ctx.moveTo(p[0][0], p[0][1]); for (let i = 1; i < p.length; i++) ctx.lineTo(p[i][0], p[i][1]); ctx.stroke(); } } else {
    const a = p[0], b = p[p.length - 1], x = Math.min(a[0], b[0]), y = Math.min(a[1], b[1]), w = Math.abs(b[0] - a[0]), h = Math.abs(b[1] - a[1]);
    if (item.k === 'line' || item.k === 'arrow') { ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
      if (item.k === 'arrow') for (const tip of arrowTips(item) || []) { ctx.moveTo(b[0], b[1]); ctx.lineTo(tip[0], tip[1]); } ctx.stroke();
    } else if (item.k === 'ellipse') { ctx.beginPath(); ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2); ctx.stroke(); }
    else if (item.k === 'rect') { ctx.lineJoin = 'miter'; ctx.strokeRect(x, y, w, h); } else if (item.k === 'fill') ctx.fillRect(x, y, w, h); } ctx.restore(); }
function ascentOf(ctx, s) { ctx.save(); ctx.font = fontString(s); const a = ctx.measureText('国Ag').fontBoundingBoxAscent || s * 1.06; ctx.restore(); return a; }
function drawText(ctx, item) { ctx.save(); const ascent = ascentOf(ctx, item.s); ctx.font = fontString(item.s); ctx.fillStyle = item.c; ctx.textBaseline = 'alphabetic';
  String(item.t ?? '').split('\n').forEach((l, n) => ctx.fillText(l, item.x, item.y + ascent + n * item.s * TEXT_LH)); ctx.restore(); }
function drawBase(ctx, image, flip, W, H) { ctx.save(); if (flip) { ctx.translate(W, 0); ctx.scale(-1, 1); } ctx.drawImage(image, 0, 0, W, H); ctx.restore(); }
function paint(ctx, state) { const { image, items, flip, width: W, height: H, measure } = state; if (!image || !W) return;
  ctx.clearRect(0, 0, W, H); drawBase(ctx, image, flip, W, H); let baked = state.bakedLayer;
  if (!baked || state.bakedDirty) { baked = ensureLayer(baked || state.layer, W, H); const lc = baked.getContext('2d'); for (const it of items) if (it.k !== 'text') drawShape(lc, it); }
  if (state.drawing?.k === 'erase') { const work = ensureLayer(state.layer, W, H), wc = work.getContext('2d'); wc.drawImage(baked, 0, 0); drawShape(wc, state.drawing);
    ctx.drawImage(work, 0, 0); } else { ctx.drawImage(baked, 0, 0); if (state.drawing) drawShape(ctx, state.drawing); }
  items.forEach((it, i) => { if (it.k === 'text' && i !== state.editIndex) drawText(ctx, it); }); const sel = items[state.selected];
  if (sel?.k === 'text' && state.editIndex < 0) { const box = textBox(sel, measure), sc = state.scale || 1, m = 3 / sc; ctx.save(); ctx.strokeStyle = '#2da9ff';
      ctx.lineWidth = 1 / sc; ctx.setLineDash([4 / sc, 3 / sc]); ctx.strokeRect(box[0] - m, box[1] - m, box[2] - box[0] + 2 * m, box[3] - box[1] + 2 * m); ctx.restore(); } }
const makeMetrics = ctx => ({ measure: (t, s) => { ctx.save(); ctx.font = fontString(s); const w = ctx.measureText(t).width; ctx.restore(); return w; },
  ascent: s => ascentOf(ctx, s) }); function composeCanvas(doc, image, state) {
  const canvas = doc.createElement('canvas'), rect = cropRect(state.crop, state.width, state.height); canvas.width = rect.width; canvas.height = rect.height;
  const ctx = canvas.getContext('2d'); ctx.save(); ctx.translate(-rect.x, -rect.y); drawBase(ctx, image, state.flip, state.width, state.height);
  const layer = doc.createElement('canvas'); layer.width = state.width; layer.height = state.height;
  const lc = layer.getContext('2d'); for (const it of state.items) if (it.k !== 'text') drawShape(lc, it);
  ctx.drawImage(layer, 0, 0); for (const it of state.items) if (it.k === 'text') drawText(ctx, it); ctx.restore(); return canvas; }
const exportBlob = (doc, img, st, mime) => new Promise((res, rej) => composeCanvas(doc, img, st).toBlob(b => b ? res(b) : rej(new Error('这台设备不能把图片编码成 ' + mime)), mime,
  mime === 'image/png' ? undefined : 0.92));
const SVG_NS = 'http://www.w3.org/2000/svg';
const ICONS = { crop: 'M6 2v14a2 2 0 0 0 2 2h14|M18 22V8a2 2 0 0 0-2-2H2', mirror: 'M12 3v18|M8 7 3 12l5 5V7z|m16 7 5 5-5 5V7z',
  pen: 'M12 20h9|M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z', arrow: 'M5 19 19 5|M9 5h10v10', line: 'M5 19 19 5',
  ellipse: [['ellipse', { cx: 12, cy: 12, rx: 9, ry: 7 }]], rect: [['rect', { x: 3, y: 5, width: 18, height: 14, rx: 1 }]],
  fill: [['rect', { x: 3, y: 5, width: 18, height: 14, rx: 1, fill: 'currentColor' }]], text: 'M4 7V5h16v2|M12 5v14|M9 19h6',
  erase: 'm7 21-4.3-4.3a1 1 0 0 1 0-1.4l10-10a1 1 0 0 1 1.4 0l5.6 5.6a1 1 0 0 1 0 1.4L11 21|M22 21H7|m5 11 9 9',
  width: 'M4 6h16|M4 12h16|M4 18h16', size: 'M3 7V5h10v2|M8 5v14|M14 13v-1h7v1|M17.5 12v7',
  undo: 'M9 14 4 9l5-5|M4 9h11a5 5 0 0 1 0 10h-3', redo: 'm15 14 5-5-5-5|M20 9H9a5 5 0 0 0 0 10h3',
  clear: 'M3 6h18|M8 6V4h8v2|M19 6l-1 14H6L5 6',
  copy: [['path', { d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' }], ['rect', { x: 9, y: 9, width: 13, height: 13, rx: 2 }]],
  save: 'M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z|M17 21v-8H7v8|M7 3v5h8', }; const BAR = [
  ['t:crop', '裁剪：拖出要留下的部分'], ['a:mirror', '左右镜像'], '|',
  ['t:pen', '画笔'], ['t:arrow', '箭头'], ['t:line', '直线'], ['t:ellipse', '圆形'], ['t:rect', '方框'],
  ['t:fill', '实心框（可以遮住不想要的地方）'], ['t:text', '文字'], ['t:erase', '橡皮：擦掉画上去的东西'], '|',
  ['m:width', '线条粗细'], ['m:size', '文字大小'], ['m:color', '颜色'], '|',
  ['a:undo', '撤销'], ['a:redo', '恢复'], ['a:clear', '清除全部标注'], '|', ['a:copy', '复制图片'], ['a:save', '另存为图片'],
]; function iconEl(doc, name) { const svg = doc.createElementNS(SVG_NS, 'svg');
  for (const [k, v] of [['viewBox', '0 0 24 24'], ['width', '16'], ['height', '16'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '2'], ['stroke-linecap', 'round'],
    ['stroke-linejoin', 'round']]) svg.setAttribute(k, v); const spec = ICONS[name], items = typeof spec === 'string' ? spec.split('|').map(d => ['path', { d }]) : (spec || []);
  for (const [tag, attrs] of items) { const n = doc.createElementNS(SVG_NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v)); svg.appendChild(n); }
  return svg; } function createImageEditModals(Modal) { class ConfirmModal extends Modal { constructor(app, options) { super(app); this.options = options; this.pending = null; }
    ask() { return new Promise(resolve => { this.pending = resolve; this.open(); }); } onOpen() {
      this.modalEl.classList.add('tet-confirm-modal'); this.titleEl.setText(this.options.title);
      for (const l of this.options.lines || []) this.contentEl.createEl('p', { text: l }); const row = this.contentEl.createDiv({ cls: 'tet-confirm-actions' });
      row.createEl('button', { cls: 'tet-confirm-cancel', text: this.options.cancelText || '取消' }).addEventListener('click', () => this.settle(false));
      row.createEl('button', { cls: 'tet-confirm-ok', text: this.options.okText || '确定' }).addEventListener('click', () => this.settle(true)); }
    settle(v) { const r = this.pending; this.pending = null; this.close(); r?.(v); }
    onClose() { this.contentEl.empty(); const r = this.pending; this.pending = null; r?.(false); } } class ImageEditModal extends Modal { constructor(plugin, options) {
      super(plugin.app); this.plugin = plugin; this.options = options; this.W = options.width; this.H = options.height; this.busy = false; this.escAt = 0; this.raf = 0;
        this.bakedDirty = true; this.st = { ...options.prefs, crop: [0, 0, 1, 1], flip: false, items: [], undo: [], redo: [], sel: -1, edit: null, draw: null, scale: 1 }; }
    onOpen() { super.onOpen?.(); this.viewDoc = this.modalEl.ownerDocument; this.modalEl.classList.add('tet-image-edit-modal');
      if (this.options.isMobile) this.modalEl.classList.add('is-mobile'); this.titleEl.setText('编辑图片'); this.buildUi();
      this.ctx = this.canvas.getContext('2d'); this.layer = this.viewDoc.createElement('canvas'); this.bakedLayer = this.viewDoc.createElement('canvas');
      this.metrics = makeMetrics(this.ctx); this.canvas.width = this.W; this.canvas.height = this.H; this.scopeKeys = [];
      this.bindEvents(); this.layout(); this.render(); this.setInfo(''); this.stage.focus?.(); } onClose() {
      this.cancelRaf(); this.finishText(false); this.modalEl.removeEventListener('keydown', this.onKeyDown, true);
      this.viewDoc.defaultView?.removeEventListener('resize', this.onResize);
      for (const e of this.scopeKeys) this.scope?.unregister?.(e); this.scopeKeys = []; this.contentEl.empty();
      this.options.savePrefs?.(this.remember()); this.options.onClosed?.(); } buildUi() { this.contentEl.empty();
      const b = this.contentEl.createDiv({ cls: 'tet-image-edit-body' }); this.pop = b.createDiv({ cls: 'tet-image-edit-pop' }); this.pop.hidden = true;
      this.stageWrap = b.createDiv({ cls: 'tet-image-edit-stage-wrap' }); this.stage = this.stageWrap.createDiv({ cls: 'tet-image-edit-stage' }); this.stage.tabIndex = -1;
      this.canvas = this.stage.createEl('canvas', { cls: 'tet-image-edit-canvas' }); this.box = this.stage.createDiv({ cls: 'tet-image-edit-box' });
      for (const h of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) this.box.createEl('i').dataset.h = h;
      this.textarea = this.stage.createEl('textarea', { cls: 'tet-image-edit-text' }); this.textarea.rows = 1; this.textarea.spellcheck = false; this.textarea.hidden = true;
      this.foot = b.createDiv({ cls: 'tet-image-edit-foot' }); const left = this.foot.createDiv({ cls: 'tet-image-edit-foot-l' });
      this.resetButton = left.createEl('button', { cls: 'tet-image-edit-reset', text: '恢复原图' }); this.resetButton.title = '去掉所有裁剪、镜像和标注（可以撤销）';
      this.infoEl = left.createSpan({ cls: 'tet-image-edit-info' }); this.infoEl.dataset.tip = '右键撤销，Ctrl+右键恢复；保存会直接覆盖原图';
      this.bar = this.foot.createDiv({ cls: 'tet-image-edit-bar' }); for (const e of BAR) { if (e === '|') { this.bar.createEl('i', { cls: 'tet-image-edit-sep' }); continue; }
        const [kind, key] = e[0].split(':'), btn = this.bar.createEl('button', { cls: 'tet-image-edit-tool' });
        btn.type = 'button'; btn.title = e[1]; btn.dataset[{ t: 'tool', a: 'act', m: 'menu' }[kind]] = key;
        if (key === 'color') this.swatch = btn.createEl('i', { cls: 'tet-image-edit-swatch' }); else btn.appendChild(iconEl(this.viewDoc, key)); }
      const right = this.foot.createDiv({ cls: 'tet-image-edit-foot-r' }); this.cancelButton = right.createEl('button', { cls: 'tet-image-edit-cancel', text: '取消' });
      this.okButton = right.createEl('button', { cls: 'tet-image-edit-ok', text: '完成' }); this.cancelButton.type = this.okButton.type = 'button'; this.syncBar(); }
    setInfo(t, bad) { this.infoEl.textContent = t || ''; this.infoEl.title = t || ''; this.infoEl.classList.toggle('bad', !!bad); } syncBar() {
      for (const b of this.bar.querySelectorAll('[data-tool]')) b.classList.toggle('on', b.dataset.tool === this.st.tool); this.stage.dataset.tool = this.st.tool;
      const undo = this.bar.querySelector('[data-act="undo"]'), redo = this.bar.querySelector('[data-act="redo"]');
      if (undo) undo.disabled = !this.st.undo.length; if (redo) redo.disabled = !this.st.redo.length; if (this.swatch) this.swatch.style.background = this.st.color;
      const wb = this.bar.querySelector('[data-menu="width"]'), sb = this.bar.querySelector('[data-menu="size"]');
      if (wb) wb.title = `线条粗细（现在：${widthLabel(this.st.width)}）`; if (sb) sb.title = `文字大小（现在：${sizeLabel(this.st.size)}）`; } layout() {
      if (!this.W) return; const win = this.viewDoc.defaultView;
      this.st.scale = fitScale(Math.max(200, win.innerWidth * 0.98 - 40), Math.max(150, win.innerHeight * 0.98 - this.foot.offsetHeight - 50), this.W, this.H);
      this.canvas.style.width = Math.round(this.W * this.st.scale) + 'px'; this.canvas.style.height = Math.round(this.H * this.st.scale) + 'px';
      this.boxDraw(); if (this.st.edit) this.styleText(); } cancelRaf() { if (this.raf) { this.viewDoc?.defaultView?.cancelAnimationFrame?.(this.raf); this.raf = 0; } }
    scheduleRender() { if (this.raf) return; const fn = this.viewDoc?.defaultView?.requestAnimationFrame; if (!fn) { this.render(); return; } this.raf = fn(() => { this.raf = 0;
      this.render(); }); } render() { this.cancelRaf(); if (!this.W) return;
      paint(this.ctx, { image: this.options.image, items: this.st.items, flip: this.st.flip, width: this.W, height: this.H, layer: this.layer, bakedLayer: this.bakedLayer,
        bakedDirty: this.bakedDirty, measure: this.metrics.measure, scale: this.st.scale, selected: this.st.sel, editIndex: this.st.edit ? this.st.edit.i : -1,
        drawing: this.st.draw?.item || null }); this.bakedDirty = false; this.boxDraw(); } factor() { return markFactor(this.st.scale); }
    boxDraw() { const [l, t, r, b] = this.st.crop; Object.assign(this.box.style, { left: l * 100 + '%', top: t * 100 + '%', width: (r - l) * 100 + '%', height: (b - t) * 100 + '%' });
      this.box.classList.toggle('full', fullCrop(this.st.crop)); }
    commit(snap) { this.st.undo.push(snap); if (this.st.undo.length > UNDO_MAX) this.st.undo.shift(); this.st.redo = []; this.syncBar(); }
    stepHistory(from, to) { this.finishText(true); if (!from.length) return; to.push(snapshotOf(this.st)); restoreFrom(this.st, from.pop()); this.bakedDirty = true; this.syncBar();
      this.render(); } undo() { this.stepHistory(this.st.undo, this.st.redo); } redo() { this.stepHistory(this.st.redo, this.st.undo); }
    clearMarks() { this.finishText(true); if (!this.st.items.length) return this.setInfo('还没有画任何东西'); this.commit(snapshotOf(this.st)); this.st.items = []; this.st.sel = -1;
      this.bakedDirty = true; this.render(); this.setInfo('已清除全部标注（Ctrl+Z 可以撤销）'); }
    mirror() { this.finishText(true); this.commit(snapshotOf(this.st)); this.st.items = mirrorItems(this.st.items, this.W, this.metrics.measure);
      this.st.crop = mirrorCrop(this.st.crop); this.st.flip = !this.st.flip; this.bakedDirty = true; this.render(); }
    resetAll() { this.finishText(true); if (!this.st.items.length && !this.st.flip && fullCrop(this.st.crop)) return this.setInfo('现在就是原图'); this.commit(snapshotOf(this.st));
      this.st.items = []; this.st.flip = false; this.st.crop = [0, 0, 1, 1]; this.st.sel = -1; this.bakedDirty = true; this.render(); this.setInfo('已恢复原图（Ctrl+Z 可以撤销）'); }
    setTool(t) { this.finishText(true); this.st.tool = this.st.tool === t ? '' : t; this.pop.hidden = true; this.syncBar(); this.render(); } toggleMenu(button, kind) {
      if (!this.pop.hidden && this.pop.dataset.kind === kind) { this.pop.hidden = true; return; }
      this.finishText(true); this.pop.empty(); this.pop.dataset.kind = kind; const textSel = this.st.items[this.st.sel]?.k === 'text';
      if (kind === 'width') for (const [name, val] of WIDTHS) {
        const opt = this.pop.createEl('button', { cls: 'tet-image-edit-option' }); opt.dataset.v = val; if (val === this.st.width) opt.classList.add('on');
        const svg = this.viewDoc.createElementNS(SVG_NS, 'svg'); svg.setAttribute('width', '28'); svg.setAttribute('height', '12');
        const ln = this.viewDoc.createElementNS(SVG_NS, 'line'); for (const [k, v] of [['x1', 2], ['y1', 6], ['x2', 26], ['y2', 6], ['stroke', 'currentColor'],
          ['stroke-width', Math.min(10, val)], ['stroke-linecap', 'round']]) ln.setAttribute(k, String(v));
        svg.appendChild(ln); opt.appendChild(svg); opt.createSpan({ text: `${name} ${val}` }); opt.addEventListener('click', () => { this.st.width = val; this.pop.hidden = true;
          this.syncBar(); }); } else if (kind === 'size') {
        for (const [name, val] of SIZES) { const o = this.pop.createEl('button', { cls: 'tet-image-edit-option', text: `${name} ${val}` }); o.dataset.v = val;
          if (val === this.st.size) o.classList.add('on'); o.addEventListener('click', () => { this.st.size = val; this.applyTextStyle('s', textPx(val, this.factor()));
          this.pop.hidden = true; this.syncBar(); }); } if (textSel) this.pop.createEl('label', { text: '选中的文字会一起改' }); } else {
        const grid = this.pop.createDiv({ cls: 'tet-image-edit-colors' });
        for (const c of COLORS) { const d = grid.createEl('button', { cls: 'tet-image-edit-color' }); d.dataset.c = d.title = c; d.style.background = c;
          if (c === this.st.color) d.classList.add('on'); d.addEventListener('click', () => { this.pickColor(c); this.pop.hidden = true; }); }
        const row = this.pop.createEl('label'); row.append('其他颜色 '); const pk = row.createEl('input'); pk.type = 'color'; pk.value = this.st.color; pk.addEventListener('change',
          () => this.pickColor(pk.value)); if (textSel) this.pop.createEl('label', { text: '选中的文字会一起改' }); }
      this.pop.hidden = false; const dr = this.modalEl.getBoundingClientRect(), br = button.getBoundingClientRect();
      this.pop.style.left = Math.max(4, Math.min(br.left - dr.left, dr.width - this.pop.offsetWidth - 4)) + 'px';
      this.pop.style.top = Math.max(4, br.top - dr.top - this.pop.offsetHeight - 4) + 'px'; }
    pickColor(c) { this.st.color = c; this.applyTextStyle('c', c); this.syncBar(); for (const d of this.pop.querySelectorAll('[data-c]')) d.classList.toggle('on', d.dataset.c === c); }
    applyTextStyle(k, v) { const it = this.st.items[this.st.sel]; if (!it || it.k !== 'text' || it[k] === v) return; this.commit(snapshotOf(this.st)); it[k] = v; this.render(); }
    styleText() { const it = this.st.edit.it, sc = this.st.scale, area = this.textarea;
      Object.assign(area.style, { left: it.x * sc - 1 + 'px', top: it.y * sc - 1 + 'px', fontSize: it.s * sc + 'px', color: it.c, width: '1px', height: '1px' });
      Object.assign(area.style, { width: area.scrollWidth + it.s * sc * 0.6 + 'px', height: area.scrollHeight + 'px' }); }
    beginText(idx, pt) {
      const s = textPx(this.st.size, this.factor()), it = idx != null ? this.st.items[idx] : { k: 'text', c: this.st.color, s, x: pt[0], y: pt[1] - s * TEXT_LH / 2, t: '' };
      this.st.edit = { i: idx, it: { ...it }, snap: snapshotOf(this.st) }; this.st.sel = -1; this.textarea.hidden = false; this.textarea.value = it.t || '';
      this.styleText(); this.render(); this.textarea.focus(); this.textarea.setSelectionRange(this.textarea.value.length, this.textarea.value.length); } finishText(commit) {
      const edit = this.st.edit; if (!edit) return; this.st.edit = null; const text = this.textarea.value.replace(/\s+$/, ''); this.textarea.hidden = true; if (commit) {
        if (edit.i == null) { if (text.trim()) { this.commit(edit.snap); this.st.items.push({ ...edit.it, t: text }); this.st.sel = this.st.items.length - 1; } }
        else if (!text.trim()) { this.commit(edit.snap); this.st.items.splice(edit.i, 1); this.st.sel = -1; }
        else if (text !== this.st.items[edit.i].t) { this.commit(edit.snap); this.st.items[edit.i].t = text; this.st.sel = edit.i; } else this.st.sel = edit.i; } this.render(); }
    eraseTextsBetween(from, to, w) { const r = eraseTexts(this.st.items, from, to, w, this.metrics.measure); if (r.removed) { this.st.items = r.items; this.st.sel = -1; } }
    point(ev) { const r = this.canvas.getBoundingClientRect();
      return [+clamp((ev.clientX - r.left) / r.width * this.W, 0, this.W).toFixed(1), +clamp((ev.clientY - r.top) / r.height * this.H, 0, this.H).toFixed(1)]; }
    fraction(ev) { const r = this.canvas.getBoundingClientRect(); return [clamp((ev.clientX - r.left) / r.width, 0, 1), clamp((ev.clientY - r.top) / r.height, 0, 1)]; }
    onPointerDown(ev) { if (!this.W || ev.target === this.textarea || this.pop.contains(ev.target) || ev.target.closest?.('[data-menu]')) return; this.pop.hidden = true;
      if (ev.button === 2) { ev.preventDefault(); this.st.draw = null; (ev.ctrlKey || ev.metaKey ? this.redo() : this.undo()); return; }
      if (ev.button !== 0) return; ev.preventDefault(); if (this.st.edit) { this.finishText(true); return; } try { this.stage.setPointerCapture(ev.pointerId); } catch { /* */ }
      const pt = this.point(ev); if (this.st.tool === 'crop') { const full = this.st.crop[2] - this.st.crop[0] > 0.98 && this.st.crop[3] - this.st.crop[1] > 0.98;
        this.st.draw = { kind: 'crop', h: ev.target.dataset?.h || (ev.target.closest?.('.tet-image-edit-box') && !full ? 'move' : 'new'), p: this.fraction(ev), c: this.st.crop.slice(),
          snap: snapshotOf(this.st) }; return; } if (this.st.tool === 'text' || !this.st.tool) { const hit = hitText(this.st.items, pt, this.st.scale, this.metrics.measure);
        if (hit >= 0) { this.st.sel = hit; this.st.draw = { kind: 'textdrag', i: hit, p0: pt, start: [this.st.items[hit].x, this.st.items[hit].y], moved: false,
          snap: snapshotOf(this.st) }; this.render(); return; }
        if (this.st.sel >= 0) { this.st.sel = -1; this.render(); } if (this.st.tool === 'text') this.beginText(null, pt); return; } this.st.sel = -1;
      if (this.st.tool === 'pen' || this.st.tool === 'erase') {
        const item = this.st.tool === 'pen' ? { k: 'pen', c: this.st.color, w: strokePx(this.st.width, this.factor()), p: [pt] } : { k: 'erase', w: erasePx(this.st.width,
          this.factor()), p: [pt] }; this.st.draw = { kind: 'stroke', item, snap: snapshotOf(this.st) }; if (item.k === 'erase') this.eraseTextsBetween(pt, pt, item.w);
      } else if (SHAPES.includes(this.st.tool)) this.st.draw = { kind: 'shape', item: { k: this.st.tool, c: this.st.color, w: strokePx(this.st.width, this.factor()), p: [pt, pt] },
        snap: snapshotOf(this.st) }; this.render(); } onPointerMove(ev) { const draw = this.st.draw;
      if (!draw) { if (this.W && (!this.st.tool || this.st.tool === 'text')) this.stage.classList.toggle('over-text',
        hitText(this.st.items, this.point(ev), this.st.scale, this.metrics.measure) >= 0); return; }
      if (draw.kind === 'crop') { this.st.crop = cropDrag(draw.h, draw.c, draw.p, this.fraction(ev), MIN_CROP); this.boxDraw(); return; } const pt = this.point(ev);
      if (draw.kind === 'textdrag') { const dx = pt[0] - draw.p0[0], dy = pt[1] - draw.p0[1]; if (!draw.moved && Math.hypot(dx, dy) * this.st.scale < 3) return; draw.moved = true;
        Object.assign(this.st.items[draw.i], { x: +(draw.start[0] + dx).toFixed(1), y: +(draw.start[1] + dy).toFixed(1) }); }
      else if (draw.kind === 'stroke') { const pts = draw.item.p, last = pts[pts.length - 1]; if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) * this.st.scale < 1.5) return;
        if (draw.item.k === 'erase') this.eraseTextsBetween(last, pt, draw.item.w); pts.push(pt); } else if (draw.kind === 'shape') draw.item.p[1] = pt; this.scheduleRender(); }
    onPointerEnd(ev) { const draw = this.st.draw; if (!draw) return; this.st.draw = null;
      if (draw.kind === 'crop') { const [l, t, r, b] = this.st.crop; if (r - l < MIN_CROP || b - t < MIN_CROP) this.st.crop = draw.c;
        else if (this.st.crop.join() !== draw.c.join()) this.commit(draw.snap); this.boxDraw(); return; }
      if (draw.kind === 'textdrag') { if (draw.moved) this.commit(draw.snap); else if (ev.type === 'pointerup') this.beginText(draw.i); }
      else if (draw.kind === 'stroke') { this.commit(draw.snap); this.st.items.push(draw.item); if (!this.bakedDirty) drawShape(this.bakedLayer.getContext('2d'), draw.item); }
      else if (draw.kind === 'shape') { const [a, b] = draw.item.p; if (Math.hypot(b[0] - a[0], b[1] - a[1]) * this.st.scale >= 3) { this.commit(draw.snap);
        this.st.items.push(draw.item); if (!this.bakedDirty) drawShape(this.bakedLayer.getContext('2d'), draw.item); } } this.render(); }
    handleKey(ev) { if (ev?.target?.closest?.('textarea, input, select')) return true; if (ev.__tetImageEdit) { ev.preventDefault(); ev.stopPropagation(); return false;
      } const action = this.shortcut(ev); if (!action) return true; ev.__tetImageEdit = true; ev.preventDefault(); ev.stopPropagation(); action(); return false; } shortcut(ev) {
      const ctrl = ev.ctrlKey || ev.metaKey, k = String(ev.key || '').toLowerCase(); if (ctrl && k === 'z' && !ev.shiftKey) return () => this.undo();
      if (ctrl && (k === 'y' || (k === 'z' && ev.shiftKey))) return () => this.redo(); if (ev.key === 'Delete' || ev.key === 'Backspace') return () => this.deleteSelected();
      if (ctrl && k === 'c') return () => void this.copy(); if (ctrl && k === 's') return () => void this.saveCopy(); return ev.key === 'Escape' ? () => this.escape() : null; }
    deleteSelected() { const it = this.st.items[this.st.sel]; if (it?.k === 'text') { this.commit(snapshotOf(this.st)); this.st.items.splice(this.st.sel, 1); this.st.sel = -1;
      this.render(); } else this.setInfo('点工具栏垃圾桶按钮可清除全部标注'); }
    escape() { if (this.st.edit || Date.now() - this.escAt < 400) return this.finishText(false); if (!this.pop.hidden) { this.pop.hidden = true; return; } void this.requestClose(); }
    exportBlobPng() { return exportBlob(this.viewDoc, this.options.image, { crop: this.st.crop, flip: this.st.flip, items: this.st.items, width: this.W, height: this.H }, 'image/png');
      } async copy() { this.finishText(true); this.setInfo('正在复制…'); try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': await this.exportBlobPng() })]);
      this.setInfo('已复制到剪贴板，可以直接粘贴到微信、Word、其他笔记'); } catch { this.setInfo('这台设备不支持复制图片', true); } }
    async saveCopy() { this.finishText(true); try { this.setInfo('已另存为：' + await this.options.saveCopy(await this.exportBlobPng()));
      } catch (e) { this.setInfo(e.message || String(e), true); } }
    async requestClose() { this.finishText(false); if (this.busy) return; if (hasChanges(this.st) && !(await this.options.confirmDiscard())) return; this.readyToClose = true;
      this.close(); }
    close() { if (this.readyToClose || (!hasChanges(this.st) && !this.st.edit)) { this.readyToClose = true; super.close(); return; } if (!this.busy) void this.requestClose(); }
    destroy() { this.readyToClose = true; this.close(); } async finish() {
      if (this.busy) return; this.finishText(true); if (!hasChanges(this.st)) { this.readyToClose = true; this.close(); return; }
      this.busy = true; this.okButton.disabled = true; this.setInfo('正在保存…');
      try { const res = await this.options.commit({ crop: this.st.crop, flip: this.st.flip, items: this.st.items.slice(), width: this.W, height: this.H });
        if (res === 'cancelled') return this.setInfo('没有保存，图片没变'); this.readyToClose = true; this.close(); }
      catch (e) { this.setInfo(e.message || String(e), true); } finally { this.busy = false; this.okButton.disabled = false; } }
    remember() { return { tool: this.st.tool === 'crop' ? '' : this.st.tool, color: this.st.color, width: this.st.width, size: this.st.size }; } bindEvents() {
      this.onKeyDown = e => { this.handleKey(e); }; this.modalEl.addEventListener('keydown', this.onKeyDown, true);
      this.onResize = () => { if (this.W) { this.layout(); this.render(); } }; this.viewDoc.defaultView?.addEventListener('resize', this.onResize);
      for (const [m, k] of [[['Mod'], 'z'], [['Mod'], 'y'], [['Mod', 'Shift'], 'z'], [['Mod'], 'c'], [['Mod'], 's'], [[], 'Delete'], [[], 'Backspace'],
        [[], 'Escape']]) { const r = this.scope?.register?.(m, k, e => this.handleKey(e)); if (r) this.scopeKeys.push(r); }
      this.stage.addEventListener('contextmenu', e => e.preventDefault());
      for (const [ev, fn] of [['pointerdown', e => this.onPointerDown(e)], ['pointermove', e => this.onPointerMove(e)], ['pointerup', e => this.onPointerEnd(e)],
        ['pointercancel', e => this.onPointerEnd(e)]]) this.stage.addEventListener(ev, fn);
      this.textarea.addEventListener('input', () => { if (this.st.edit) this.styleText(); });
      this.textarea.addEventListener('keydown', e => { e.stopPropagation(); if (e.isComposing || e.keyCode === 229) return; if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault();
        this.finishText(true); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.escAt = Date.now(); this.finishText(false); } });
      this.textarea.addEventListener('blur', () => { if (this.st.edit) this.finishText(true); }); this.bar.addEventListener('click', e => {
        const b = e.target.closest('button'); if (!b || b.disabled) return;
        if (b.dataset.tool) return this.setTool(b.dataset.tool); if (b.dataset.menu) { e.stopPropagation(); return this.toggleMenu(b, b.dataset.menu); }
        this.pop.hidden = true; ({ mirror: () => this.mirror(), undo: () => this.undo(), redo: () => this.redo(), clear: () => this.clearMarks(), copy: () => void this.copy(),
          save: () => void this.saveCopy() })[b.dataset.act]?.(); }); this.pop.addEventListener('pointerdown', e => e.stopPropagation());
      this.resetButton.addEventListener('click', () => this.resetAll()); this.cancelButton.addEventListener('pointerdown', () => { if (this.st.edit) this.finishText(false); });
      this.cancelButton.addEventListener('click', () => void this.requestClose()); this.okButton.addEventListener('click', () => void this.finish()); } }
  return { ImageEditModal, ConfirmModal }; } let cachedModals = null; const getModals = Modal => cachedModals || (cachedModals = createImageEditModals(Modal)); export {
  TEXT_LH, WIDTHS, SIZES, COLORS, SHAPES, TOOLS, FONT_FAMILY, MIN_CROP, UNDO_MAX, MAX_PIXELS_MOBILE, MAX_PIXELS_WARN, EDITABLE_EXT, DEFAULT_PREFS,
  clamp, fullCrop, cropOrNull, markFactor, strokePx, erasePx, textPx, fontString, fitScale, textBox, arrowTips, hitText, eraseTexts, mirrorItems,
  mirrorCrop, cropDrag, cropRect, hasChanges, aspectChanged, snapshotOf, restoreFrom, widthLabel, sizeLabel, sanitizePrefs, mimeFor, normalizedMime,
  refusalFor, sizeWarning, paint, drawShape, drawText, makeMetrics, composeCanvas, exportBlob, ensureLayer, createImageEditModals, getModals, ICONS, BAR, };
