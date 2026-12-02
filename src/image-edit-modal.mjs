/* The image editing window: a port of 猛人学习's shotedit.js onto an Obsidian
   Modal (translation is not ported; 猛人学习 still has it).

   Differences from the original, all deliberate:
   - state lives on the modal instance (no global SE), so several windows and
     pop-out windows cannot interfere;
   - elements are built with createEl / createElementNS, never innerHTML
     (Obsidian's review rules);
   - keys go through the modal's scope, so Obsidian's own Ctrl+Z / Ctrl+S never
     see them; a capture listener on the dialog is the fallback for hosts whose
     keymap fires later;
   - the photo is decoded from vault.readBinary through an object URL, never
     through getResourcePath, so the canvas stays origin-clean and can be
     exported;
   - saving overwrites the original file after one confirmation. Nothing is
     written when nothing was drawn, cropped or mirrored. */

import { Modal } from 'obsidian';
import {
  TEXT_LH, WIDTHS, SIZES, COLORS, SHAPES, MIN_CROP, UNDO_MAX, clamp,
  fullCrop, fitScale, hitText, eraseTexts, mirrorItems, mirrorCrop, cropDrag,
  markFactor, strokePx, erasePx, textPx, hasChanges, snapshotOf, restoreFrom,
  widthLabel, sizeLabel,
} from './image-edit-core.mjs';
import { paint, makeMetrics, exportBlob } from './image-edit-render.mjs';

const SVG_NS = 'http://www.w3.org/2000/svg';

// The same outline icons 猛人学习 shows in its toolbar.
const ICONS = {
  crop: [['path', { d: 'M6 2v14a2 2 0 0 0 2 2h14' }], ['path', { d: 'M18 22V8a2 2 0 0 0-2-2H2' }]],
  mirror: [['path', { d: 'M12 3v18' }], ['path', { d: 'M8 7 3 12l5 5V7z' }], ['path', { d: 'm16 7 5 5-5 5V7z' }]],
  pen: [['path', { d: 'M12 20h9' }], ['path', { d: 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z' }]],
  arrow: [['path', { d: 'M5 19 19 5' }], ['path', { d: 'M9 5h10v10' }]],
  line: [['path', { d: 'M5 19 19 5' }]],
  ellipse: [['ellipse', { cx: 12, cy: 12, rx: 9, ry: 7 }]],
  rect: [['rect', { x: 3, y: 5, width: 18, height: 14, rx: 1 }]],
  fill: [['rect', { x: 3, y: 5, width: 18, height: 14, rx: 1, fill: 'currentColor' }]],
  text: [['path', { d: 'M4 7V5h16v2' }], ['path', { d: 'M12 5v14' }], ['path', { d: 'M9 19h6' }]],
  erase: [['path', { d: 'm7 21-4.3-4.3a1 1 0 0 1 0-1.4l10-10a1 1 0 0 1 1.4 0l5.6 5.6a1 1 0 0 1 0 1.4L11 21' }],
    ['path', { d: 'M22 21H7' }], ['path', { d: 'm5 11 9 9' }]],
  width: [['path', { d: 'M4 6h16' }], ['path', { d: 'M4 12h16' }], ['path', { d: 'M4 18h16' }]],
  size: [['path', { d: 'M3 7V5h10v2' }], ['path', { d: 'M8 5v14' }], ['path', { d: 'M14 13v-1h7v1' }], ['path', { d: 'M17.5 12v7' }]],
  undo: [['path', { d: 'M9 14 4 9l5-5' }], ['path', { d: 'M4 9h11a5 5 0 0 1 0 10h-3' }]],
  redo: [['path', { d: 'm15 14 5-5-5-5' }], ['path', { d: 'M20 9H9a5 5 0 0 0 0 10h3' }]],
  clear: [['path', { d: 'M3 6h18' }], ['path', { d: 'M8 6V4h8v2' }], ['path', { d: 'M19 6l-1 14H6L5 6' }]],
  copy: [['path', { d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' }],
    ['rect', { x: 9, y: 9, width: 13, height: 13, rx: 2 }]],
  save: [['path', { d: 'M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z' }],
    ['path', { d: 'M17 21v-8H7v8' }], ['path', { d: 'M7 3v5h8' }]],
};

const BAR = [
  { tool: 'crop', icon: 'crop', title: '裁剪：拖出要留下的部分' },
  { act: 'mirror', icon: 'mirror', title: '左右镜像' },
  { sep: true },
  { tool: 'pen', icon: 'pen', title: '画笔' },
  { tool: 'arrow', icon: 'arrow', title: '箭头' },
  { tool: 'line', icon: 'line', title: '直线' },
  { tool: 'ellipse', icon: 'ellipse', title: '圆形' },
  { tool: 'rect', icon: 'rect', title: '方框' },
  { tool: 'fill', icon: 'fill', title: '实心框（可以遮住不想要的地方）' },
  { tool: 'text', icon: 'text', title: '文字' },
  { tool: 'erase', icon: 'erase', title: '橡皮：擦掉画上去的东西' },
  { sep: true },
  { menu: 'width', icon: 'width', title: '线条粗细' },
  { menu: 'size', icon: 'size', title: '文字大小' },
  { menu: 'color', icon: 'color', title: '颜色' },
  { sep: true },
  { act: 'undo', icon: 'undo', title: '撤销' },
  { act: 'redo', icon: 'redo', title: '恢复' },
  { act: 'clear', icon: 'clear', title: '清除全部标注' },
  { sep: true },
  { act: 'copy', icon: 'copy', title: '复制图片' },
  { act: 'save', icon: 'save', title: '另存为图片' },
];

function iconEl(doc, name) {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  for (const [key, value] of Object.entries({
    viewBox: '0 0 24 24', width: '16', height: '16', fill: 'none', stroke: 'currentColor',
    'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
  })) svg.setAttribute(key, value);
  for (const [tag, attrs] of ICONS[name] || []) {
    const node = doc.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    svg.appendChild(node);
  }
  return svg;
}

// A question the plugin asks itself: Obsidian modals, not window.confirm, which
// behaves differently on phones.
class ConfirmModal extends Modal {
  constructor(app, options) {
    super(app);
    this.options = options;
    this.pending = null;
  }
  ask() {
    return new Promise(resolve => { this.pending = resolve; this.open(); });
  }
  onOpen() {
    this.modalEl.classList.add('tet-confirm-modal');
    this.titleEl.setText(this.options.title);
    for (const line of this.options.lines || []) this.contentEl.createEl('p', { text: line });
    const row = this.contentEl.createDiv({ cls: 'tet-confirm-actions' });
    const cancel = row.createEl('button', { cls: 'tet-confirm-cancel', text: this.options.cancelText || '取消' });
    cancel.addEventListener('click', () => this.settle(false));
    const ok = row.createEl('button', { cls: 'tet-confirm-ok', text: this.options.okText || '确定' });
    ok.addEventListener('click', () => this.settle(true));
  }
  settle(value) {
    const resolve = this.pending;
    this.pending = null;
    this.close();
    resolve?.(value);
  }
  onClose() {
    this.contentEl.empty();
    const resolve = this.pending;
    this.pending = null;
    resolve?.(false);
  }
}

class ImageEditModal extends Modal {
  constructor(plugin, options) {
    super(plugin.app);
    this.plugin = plugin;
    this.options = options;           // { image, width, height, prefs, isMobile, commit, savePrefs }
    this.st = {
      ...options.prefs, crop: [0, 0, 1, 1], flip: false, items: [], undo: [], redo: [],
      sel: -1, edit: null, draw: null, scale: 1,
    };
    this.W = options.width;
    this.H = options.height;
    this.busy = false;
    this.escAt = 0;
  }

  // ---- window ----------------------------------------------------------
  onOpen() {
    super.onOpen?.();
    const el = this.modalEl;
    // Modal.doc is a getter in Obsidian: keep our own, differently named field.
    this.viewDoc = el.ownerDocument;
    el.classList.add('tet-image-edit-modal');
    if (this.options.isMobile) el.classList.add('is-mobile');
    this.titleEl.setText('编辑图片');
    this.buildUi();
    this.ctx = this.canvas.getContext('2d');
    this.layer = this.viewDoc.createElement('canvas');
    this.metrics = makeMetrics(this.ctx);
    this.canvas.width = this.W;
    this.canvas.height = this.H;
    this.scopeKeys = [];
    this.bindEvents();
    this.layout();
    this.render();
    this.setInfo('');
    this.stage.focus?.();
  }

  onClose() {
    this.finishText(true);
    this.modalEl.removeEventListener('keydown', this.onKeyDown, true);
    this.viewDoc.defaultView?.removeEventListener('resize', this.onResize);
    for (const entry of this.scopeKeys) this.scope?.unregister?.(entry);
    this.scopeKeys = [];
    this.contentEl.empty();
    this.options.savePrefs?.(this.remember());
    this.options.onClosed?.();
  }

  buildUi() {
    const el = this.contentEl;
    el.empty();
    const body = el.createDiv({ cls: 'tet-image-edit-body' });
    this.pop = body.createDiv({ cls: 'tet-image-edit-pop' });
    this.pop.hidden = true;
    this.stageWrap = body.createDiv({ cls: 'tet-image-edit-stage-wrap' });
    this.stage = this.stageWrap.createDiv({ cls: 'tet-image-edit-stage' });
    this.stage.tabIndex = -1;
    this.canvas = this.stage.createEl('canvas', { cls: 'tet-image-edit-canvas' });
    this.box = this.stage.createDiv({ cls: 'tet-image-edit-box' });
    for (const handle of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) this.box.createEl('i').dataset.h = handle;
    this.textarea = this.stage.createEl('textarea', { cls: 'tet-image-edit-text' });
    this.textarea.rows = 1;
    this.textarea.spellcheck = false;
    this.textarea.hidden = true;

    this.foot = body.createDiv({ cls: 'tet-image-edit-foot' });
    const left = this.foot.createDiv({ cls: 'tet-image-edit-foot-l' });
    this.resetButton = left.createEl('button', { cls: 'tet-image-edit-reset', text: '恢复原图' });
    this.resetButton.title = '去掉所有裁剪、镜像和标注（可以撤销）';
    this.infoEl = left.createSpan({ cls: 'tet-image-edit-info' });
    this.infoEl.dataset.tip = '右键撤销，Ctrl+右键恢复；保存会直接覆盖原图';

    this.bar = this.foot.createDiv({ cls: 'tet-image-edit-bar' });
    for (const entry of BAR) {
      if (entry.sep) { this.bar.createEl('i', { cls: 'tet-image-edit-sep' }); continue; }
      const button = this.bar.createEl('button', { cls: 'tet-image-edit-tool' });
      button.type = 'button';
      button.title = entry.title;
      if (entry.tool) button.dataset.tool = entry.tool;
      if (entry.act) button.dataset.act = entry.act;
      if (entry.menu) button.dataset.menu = entry.menu;
      if (entry.icon === 'color') {
        this.swatch = button.createEl('i', { cls: 'tet-image-edit-swatch' });
      } else button.appendChild(iconEl(this.viewDoc, entry.icon));
    }

    const right = this.foot.createDiv({ cls: 'tet-image-edit-foot-r' });
    this.cancelButton = right.createEl('button', { cls: 'tet-image-edit-cancel', text: '取消' });
    this.okButton = right.createEl('button', { cls: 'tet-image-edit-ok', text: '完成' });
    this.cancelButton.type = 'button'; this.okButton.type = 'button';
    this.syncBar();
  }

  setInfo(text, bad) {
    this.infoEl.textContent = text || '';
    this.infoEl.title = text || '';
    this.infoEl.classList.toggle('bad', !!bad);
  }

  syncBar() {
    for (const button of this.bar.querySelectorAll('[data-tool]')) button.classList.toggle('on', button.dataset.tool === this.st.tool);
    this.stage.dataset.tool = this.st.tool;
    const undo = this.bar.querySelector('[data-act="undo"]'), redo = this.bar.querySelector('[data-act="redo"]');
    if (undo) undo.disabled = !this.st.undo.length;
    if (redo) redo.disabled = !this.st.redo.length;
    if (this.swatch) this.swatch.style.background = this.st.color;
    const widthButton = this.bar.querySelector('[data-menu="width"]'), sizeButton = this.bar.querySelector('[data-menu="size"]');
    if (widthButton) widthButton.title = '线条粗细（现在：' + widthLabel(this.st.width) + '）';
    if (sizeButton) sizeButton.title = '文字大小（现在：' + sizeLabel(this.st.size) + '）';
  }

  layout() {
    if (!this.W) return;
    const win = this.viewDoc.defaultView;
    const footHeight = this.foot.offsetHeight;
    const availWidth = Math.max(200, win.innerWidth * 0.98 - 40);
    const availHeight = Math.max(150, win.innerHeight * 0.98 - footHeight - 50);
    this.st.scale = fitScale(availWidth, availHeight, this.W, this.H);
    const width = Math.round(this.W * this.st.scale), height = Math.round(this.H * this.st.scale);
    this.canvas.style.width = width + 'px';
    this.canvas.style.height = height + 'px';
    this.boxDraw();
    if (this.st.edit) this.styleText();
  }

  render() {
    if (!this.W) return;
    paint(this.ctx, {
      image: this.options.image, items: this.st.items, flip: this.st.flip,
      width: this.W, height: this.H, layer: this.layer, measure: this.metrics.measure,
      scale: this.st.scale, selected: this.st.sel,
      editIndex: this.st.edit ? this.st.edit.i : -1,
      drawing: this.st.draw && this.st.draw.item ? this.st.draw.item : null,
    });
    this.boxDraw();
  }

  // Marks are made the size they look on this screen: 5 means about 5 pixels.
  factor() {
    return markFactor(this.st.scale);
  }

  boxDraw() {
    const [l, t, r, b] = this.st.crop;
    Object.assign(this.box.style, {
      left: l * 100 + '%', top: t * 100 + '%', width: (r - l) * 100 + '%', height: (b - t) * 100 + '%',
    });
    this.box.classList.toggle('full', fullCrop(this.st.crop));
  }

  // ---- history ---------------------------------------------------------
  commit(snapshot) {
    this.st.undo.push(snapshot);
    if (this.st.undo.length > UNDO_MAX) this.st.undo.shift();
    this.st.redo = [];
    this.syncBar();
  }
  undo() {
    this.finishText(true);
    if (!this.st.undo.length) return;
    this.st.redo.push(snapshotOf(this.st));
    restoreFrom(this.st, this.st.undo.pop());
    this.syncBar(); this.render();
  }
  redo() {
    this.finishText(true);
    if (!this.st.redo.length) return;
    this.st.undo.push(snapshotOf(this.st));
    restoreFrom(this.st, this.st.redo.pop());
    this.syncBar(); this.render();
  }
  clearMarks() {
    this.finishText(true);
    if (!this.st.items.length) { this.setInfo('还没有画任何东西'); return; }
    this.commit(snapshotOf(this.st));
    this.st.items = []; this.st.sel = -1;
    this.render();
    this.setInfo('已清除全部标注（Ctrl+Z 可以撤销）');
  }
  mirror() {
    this.finishText(true);
    this.commit(snapshotOf(this.st));
    this.st.items = mirrorItems(this.st.items, this.W, this.metrics.measure);
    this.st.crop = mirrorCrop(this.st.crop);
    this.st.flip = !this.st.flip;
    this.render();
  }
  resetAll() {
    this.finishText(true);
    if (!this.st.items.length && !this.st.flip && fullCrop(this.st.crop)) { this.setInfo('现在就是原图'); return; }
    this.commit(snapshotOf(this.st));
    this.st.items = []; this.st.flip = false; this.st.crop = [0, 0, 1, 1]; this.st.sel = -1;
    this.render();
    this.setInfo('已恢复原图（Ctrl+Z 可以撤销）');
  }

  // ---- tools and menus -------------------------------------------------
  setTool(tool) {
    this.finishText(true);
    this.st.tool = this.st.tool === tool ? '' : tool;   // tap again to put a tool down
    this.pop.hidden = true;
    this.syncBar(); this.render();
  }

  toggleMenu(button, kind) {
    if (!this.pop.hidden && this.pop.dataset.kind === kind) { this.pop.hidden = true; return; }
    this.finishText(true);
    this.pop.empty();
    this.pop.dataset.kind = kind;
    const selectedItem = this.st.items[this.st.sel];
    const textSelected = selectedItem && selectedItem.k === 'text';
    if (kind === 'width') {
      for (const [name, value] of WIDTHS) {
        const option = this.pop.createEl('button', { cls: 'tet-image-edit-option' });
        option.dataset.v = value;
        if (value === this.st.width) option.classList.add('on');
        const line = this.viewDoc.createElementNS(SVG_NS, 'svg');
        line.setAttribute('width', '28'); line.setAttribute('height', '12');
        const stroke = this.viewDoc.createElementNS(SVG_NS, 'line');
        for (const [k, v] of Object.entries({ x1: 2, y1: 6, x2: 26, y2: 6, stroke: 'currentColor', 'stroke-width': Math.min(10, value), 'stroke-linecap': 'round' })) stroke.setAttribute(k, String(v));
        line.appendChild(stroke); option.appendChild(line);
        option.createSpan({ text: name + ' ' + value });
        option.addEventListener('click', () => { this.st.width = value; this.pop.hidden = true; this.syncBar(); });
      }
    } else if (kind === 'size') {
      for (const [name, value] of SIZES) {
        const option = this.pop.createEl('button', { cls: 'tet-image-edit-option', text: name + ' ' + value });
        option.dataset.v = value;
        if (value === this.st.size) option.classList.add('on');
        option.addEventListener('click', () => {
          this.st.size = value;
          this.applyTextStyle('s', textPx(value, this.factor()));
          this.pop.hidden = true; this.syncBar();
        });
      }
      if (textSelected) this.pop.createEl('label', { text: '选中的文字会一起改' });
    } else {
      const grid = this.pop.createDiv({ cls: 'tet-image-edit-colors' });
      for (const color of COLORS) {
        const dot = grid.createEl('button', { cls: 'tet-image-edit-color' });
        dot.dataset.c = color;
        dot.title = color;
        dot.style.background = color;
        if (color === this.st.color) dot.classList.add('on');
        dot.addEventListener('click', () => { this.pickColor(color); this.pop.hidden = true; });
      }
      const row = this.pop.createEl('label');
      row.append('其他颜色 ');
      const picker = row.createEl('input');
      picker.type = 'color'; picker.value = this.st.color;
      picker.addEventListener('change', () => this.pickColor(picker.value));
      if (textSelected) this.pop.createEl('label', { text: '选中的文字会一起改' });
    }
    this.pop.hidden = false;
    // The toolbar sits at the bottom, so menus open upwards.
    const dialogRect = this.modalEl.getBoundingClientRect();
    const buttonRect = button.getBoundingClientRect();
    this.pop.style.left = Math.max(4, Math.min(buttonRect.left - dialogRect.left, dialogRect.width - this.pop.offsetWidth - 4)) + 'px';
    this.pop.style.top = Math.max(4, buttonRect.top - dialogRect.top - this.pop.offsetHeight - 4) + 'px';
  }

  pickColor(color) {
    this.st.color = color;
    this.applyTextStyle('c', color);
    this.syncBar();
    for (const dot of this.pop.querySelectorAll('[data-c]')) dot.classList.toggle('on', dot.dataset.c === color);
  }

  // Changing colour or size while text is selected also restyles that text.
  applyTextStyle(key, value) {
    const item = this.st.items[this.st.sel];
    if (!item || item.k !== 'text' || item[key] === value) return;
    this.commit(snapshotOf(this.st));
    item[key] = value;
    this.render();
  }

  // ---- text ------------------------------------------------------------
  styleText() {
    const edit = this.st.edit, item = edit.it, scale = this.st.scale;
    const area = this.textarea;
    Object.assign(area.style, {
      left: item.x * scale - 1 + 'px', top: item.y * scale - 1 + 'px',
      fontSize: item.s * scale + 'px', color: item.c,
    });
    area.style.width = '1px'; area.style.width = area.scrollWidth + item.s * scale * 0.6 + 'px';
    area.style.height = '1px'; area.style.height = area.scrollHeight + 'px';
  }

  beginText(index, point) {
    const size = textPx(this.st.size, this.factor());
    const item = index != null ? this.st.items[index]
      : { k: 'text', c: this.st.color, s: size, x: point[0], y: point[1] - size * TEXT_LH / 2, t: '' };
    this.st.edit = { i: index, it: { ...item }, snap: snapshotOf(this.st) };
    this.st.sel = -1;
    this.textarea.hidden = false;
    this.textarea.value = item.t || '';
    this.styleText();
    this.render();
    this.textarea.focus();
    this.textarea.setSelectionRange(this.textarea.value.length, this.textarea.value.length);
  }

  finishText(commit) {
    const edit = this.st.edit;
    if (!edit) return;
    this.st.edit = null;
    const text = this.textarea.value.replace(/\s+$/, '');
    this.textarea.hidden = true;
    if (commit) {
      if (edit.i == null) {
        if (text.trim()) { this.commit(edit.snap); this.st.items.push({ ...edit.it, t: text }); this.st.sel = this.st.items.length - 1; }
      } else if (!text.trim()) {
        // Emptying a block deletes it.
        this.commit(edit.snap); this.st.items.splice(edit.i, 1); this.st.sel = -1;
      } else if (text !== this.st.items[edit.i].t) {
        this.commit(edit.snap); this.st.items[edit.i].t = text; this.st.sel = edit.i;
      } else this.st.sel = edit.i;
    }
    this.render();
  }

  // The eraser takes any text block it touches as a whole.
  eraseTextsBetween(from, to, width) {
    const result = eraseTexts(this.st.items, from, to, width, this.metrics.measure);
    if (result.removed) { this.st.items = result.items; this.st.sel = -1; }
  }

  // ---- pointer ---------------------------------------------------------
  point(event) {
    const rect = this.canvas.getBoundingClientRect();
    return [
      +clamp((event.clientX - rect.left) / rect.width * this.W, 0, this.W).toFixed(1),
      +clamp((event.clientY - rect.top) / rect.height * this.H, 0, this.H).toFixed(1),
    ];
  }
  fraction(event) {
    const rect = this.canvas.getBoundingClientRect();
    return [clamp((event.clientX - rect.left) / rect.width, 0, 1), clamp((event.clientY - rect.top) / rect.height, 0, 1)];
  }

  onPointerDown(event) {
    if (!this.W || event.target === this.textarea) return;
    if (this.pop.contains(event.target) || event.target.closest?.('[data-menu]')) return;
    this.pop.hidden = true;
    // Right button undoes; Ctrl (Cmd) + right button redoes, as in 猛人学习.
    if (event.button === 2) { event.preventDefault(); this.st.draw = null; (event.ctrlKey || event.metaKey ? this.redo() : this.undo()); return; }
    if (event.button !== 0) return;
    event.preventDefault();
    if (this.st.edit) { this.finishText(true); return; }
    try { this.stage.setPointerCapture(event.pointerId); } catch { /* synthetic events in tests have no pointer */ }
    const point = this.point(event);
    if (this.st.tool === 'crop') {
      const nearlyFull = this.st.crop[2] - this.st.crop[0] > 0.98 && this.st.crop[3] - this.st.crop[1] > 0.98;
      const handle = event.target.dataset?.h || (event.target.closest?.('.tet-image-edit-box') && !nearlyFull ? 'move' : 'new');
      this.st.draw = { kind: 'crop', h: handle, p: this.fraction(event), c: this.st.crop.slice(), snap: snapshotOf(this.st) };
      return;
    }
    if (this.st.tool === 'text' || !this.st.tool) {
      const hit = hitText(this.st.items, point, this.st.scale, this.metrics.measure);
      if (hit >= 0) {
        this.st.sel = hit;
        this.st.draw = { kind: 'textdrag', i: hit, p0: point, start: [this.st.items[hit].x, this.st.items[hit].y], moved: false, snap: snapshotOf(this.st) };
        this.render();
        return;
      }
      if (this.st.sel >= 0) { this.st.sel = -1; this.render(); }
      if (this.st.tool === 'text') this.beginText(null, point);
      return;
    }
    this.st.sel = -1;
    if (this.st.tool === 'pen' || this.st.tool === 'erase') {
      const item = this.st.tool === 'pen'
        ? { k: 'pen', c: this.st.color, w: strokePx(this.st.width, this.factor()), p: [point] }
        : { k: 'erase', w: erasePx(this.st.width, this.factor()), p: [point] };
      this.st.draw = { kind: 'stroke', item, snap: snapshotOf(this.st) };
      if (item.k === 'erase') this.eraseTextsBetween(point, point, item.w);
    } else if (SHAPES.includes(this.st.tool)) {
      this.st.draw = { kind: 'shape', item: { k: this.st.tool, c: this.st.color, w: strokePx(this.st.width, this.factor()), p: [point, point] }, snap: snapshotOf(this.st) };
    }
    this.render();
  }

  onPointerMove(event) {
    const draw = this.st.draw;
    if (!draw) {
      if (this.W && (!this.st.tool || this.st.tool === 'text')) {
        const over = hitText(this.st.items, this.point(event), this.st.scale, this.metrics.measure) >= 0;
        this.stage.classList.toggle('over-text', over);
      }
      return;
    }
    if (draw.kind === 'crop') {
      this.st.crop = cropDrag(draw.h, draw.c, draw.p, this.fraction(event), MIN_CROP);
      this.boxDraw();
      return;
    }
    const point = this.point(event);
    if (draw.kind === 'textdrag') {
      const dx = point[0] - draw.p0[0], dy = point[1] - draw.p0[1];
      if (!draw.moved && Math.hypot(dx, dy) * this.st.scale < 3) return;
      draw.moved = true;
      Object.assign(this.st.items[draw.i], { x: +(draw.start[0] + dx).toFixed(1), y: +(draw.start[1] + dy).toFixed(1) });
    } else if (draw.kind === 'stroke') {
      const points = draw.item.p, last = points[points.length - 1];
      if (Math.hypot(point[0] - last[0], point[1] - last[1]) * this.st.scale < 1.5) return;
      if (draw.item.k === 'erase') this.eraseTextsBetween(last, point, draw.item.w);
      points.push(point);
    } else if (draw.kind === 'shape') {
      draw.item.p[1] = point;
    }
    this.render();
  }

  onPointerEnd(event) {
    const draw = this.st.draw;
    if (!draw) return;
    this.st.draw = null;
    if (draw.kind === 'crop') {
      const [l, t, r, b] = this.st.crop;
      if (r - l < MIN_CROP || b - t < MIN_CROP) this.st.crop = draw.c;           // a plain click changes nothing
      else if (this.st.crop.join() !== draw.c.join()) this.commit(draw.snap);
      this.boxDraw();
      return;
    }
    if (draw.kind === 'textdrag') {
      if (draw.moved) this.commit(draw.snap);
      else if (event.type === 'pointerup') this.beginText(draw.i);                // a click without moving edits the text
    } else if (draw.kind === 'stroke') {
      this.commit(draw.snap); this.st.items.push(draw.item);
    } else if (draw.kind === 'shape') {
      const [a, b] = draw.item.p;
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) * this.st.scale >= 3) { this.commit(draw.snap); this.st.items.push(draw.item); }
    }
    this.render();
  }

  // ---- keyboard --------------------------------------------------------
  hasFocusInTyping(event) {
    const node = event?.target;
    return !!(node && node.closest && node.closest('textarea, input, select'));
  }

  // Returns false when the key was consumed (Obsidian's scope convention).
  handleKey(event) {
    if (this.hasFocusInTyping(event)) return true;
    if (event.__tetImageEdit) { event.preventDefault(); event.stopPropagation(); return false; }
    const action = this.shortcut(event);
    if (!action) return true;
    event.__tetImageEdit = true;
    event.preventDefault();
    event.stopPropagation();
    action();
    return false;
  }

  shortcut(event) {
    const ctrl = event.ctrlKey || event.metaKey, key = String(event.key || '').toLowerCase();
    if (ctrl && key === 'z' && !event.shiftKey) return () => this.undo();
    if (ctrl && (key === 'y' || (key === 'z' && event.shiftKey))) return () => this.redo();
    if (event.key === 'Delete') return () => this.deleteSelected();
    if (ctrl && key === 'c') return () => void this.copy();
    if (ctrl && key === 's') return () => void this.saveCopy();
    if (event.key === 'Escape') return () => this.escape();
    return null;
  }

  deleteSelected() {
    const item = this.st.items[this.st.sel];
    if (item && item.k === 'text') {
      this.commit(snapshotOf(this.st));
      this.st.items.splice(this.st.sel, 1);
      this.st.sel = -1;
      this.render();
    } else this.clearMarks();
  }

  // Escape: cancel just the text being written, then the open menu, then close.
  escape() {
    if (this.st.edit || Date.now() - this.escAt < 400) { this.finishText(false); return; }
    if (!this.pop.hidden) { this.pop.hidden = true; return; }
    void this.requestClose();
  }

  // ---- copy and save a copy -------------------------------------------
  async exportBlobPng() {
    return exportBlob(this.viewDoc, this.options.image, {
      crop: this.st.crop, flip: this.st.flip, items: this.st.items, width: this.W, height: this.H,
    }, 'image/png');
  }

  async copy() {
    this.finishText(true);
    this.setInfo('正在复制…');
    try {
      const blob = await this.exportBlobPng();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      this.setInfo('已复制到剪贴板，可以直接粘贴到微信、Word、其他笔记');
    } catch {
      this.setInfo('这台设备不支持复制图片', true);
    }
  }

  async saveCopy() {
    this.finishText(true);
    try {
      const blob = await this.exportBlobPng();
      const path = await this.options.saveCopy(blob);
      this.setInfo('已另存为：' + path);
    } catch (error) {
      this.setInfo(error.message || String(error), true);
    }
  }

  // ---- finish ----------------------------------------------------------
  // Anything that wants to shut this window (our own buttons, Obsidian's Escape
  // or its close button) comes through here first, so a drawing is never thrown
  // away without one question.
  async requestClose() {
    this.finishText(true);
    if (this.busy) return;
    if (hasChanges(this.st) && !(await this.options.confirmDiscard())) return;
    this.readyToClose = true;
    this.close();
  }

  close() {
    if (this.readyToClose) { super.close(); return; }
    if (this.busy) return;
    if (!hasChanges(this.st)) { this.readyToClose = true; super.close(); return; }
    void this.requestClose();
  }

  // Unloading the plugin closes the window without asking.
  destroy() {
    this.readyToClose = true;
    this.close();
  }

  async finish() {
    if (this.busy) return;
    this.finishText(true);
    if (!hasChanges(this.st)) { this.readyToClose = true; this.close(); return; }
    this.busy = true;
    this.okButton.disabled = true;
    this.setInfo('正在保存…');
    try {
      const result = await this.options.commit({
        crop: this.st.crop, flip: this.st.flip, items: this.st.items.slice(), width: this.W, height: this.H,
      });
      if (result === 'cancelled') { this.setInfo('没有保存，图片没变'); return; }
      this.readyToClose = true;
      this.close();
    } catch (error) {
      this.setInfo(error.message || String(error), true);
    } finally {
      this.busy = false;
      this.okButton.disabled = false;
    }
  }

  remember() {
    const prefs = { tool: this.st.tool === 'crop' ? '' : this.st.tool, color: this.st.color, width: this.st.width, size: this.st.size };
    return prefs;
  }

  // ---- wiring ----------------------------------------------------------
  bindEvents() {
    this.onKeyDown = event => { this.handleKey(event); };
    this.modalEl.addEventListener('keydown', this.onKeyDown, true);
    this.onResize = () => { if (this.W) { this.layout(); this.render(); } };
    this.viewDoc.defaultView?.addEventListener('resize', this.onResize);

    // Obsidian hands the keys to the topmost modal scope before its own
    // undo/save commands; registering here is what keeps them apart.
    for (const [mods, key] of [[['Mod'], 'z'], [['Mod'], 'y'], [['Mod', 'Shift'], 'z'], [['Mod'], 'c'], [['Mod'], 's'], [[], 'Delete'], [[], 'Escape']]) {
      const registration = this.scope?.register?.(mods, key, event => this.handleKey(event));
      if (registration) this.scopeKeys.push(registration);   // unregister() takes what register() returned
    }

    this.stage.addEventListener('contextmenu', event => event.preventDefault());
    this.stage.addEventListener('pointerdown', event => this.onPointerDown(event));
    this.stage.addEventListener('pointermove', event => this.onPointerMove(event));
    this.stage.addEventListener('pointerup', event => this.onPointerEnd(event));
    this.stage.addEventListener('pointercancel', event => this.onPointerEnd(event));
    this.textarea.addEventListener('input', () => { if (this.st.edit) this.styleText(); });
    this.textarea.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.isComposing || event.keyCode === 229) return;   // input method is choosing a character
      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); this.finishText(true); }
      else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.escAt = Date.now(); this.finishText(false); }
    });
    this.textarea.addEventListener('blur', () => { if (this.st.edit) this.finishText(true); });

    this.bar.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button || button.disabled) return;
      if (button.dataset.tool) return this.setTool(button.dataset.tool);
      if (button.dataset.menu) { event.stopPropagation(); return this.toggleMenu(button, button.dataset.menu); }
      this.pop.hidden = true;
      const actions = {
        mirror: () => this.mirror(), undo: () => this.undo(), redo: () => this.redo(),
        clear: () => this.clearMarks(), copy: () => void this.copy(), save: () => void this.saveCopy(),
      };
      actions[button.dataset.act]?.();
    });
    this.pop.addEventListener('pointerdown', event => event.stopPropagation());
    this.resetButton.addEventListener('click', () => this.resetAll());
    this.cancelButton.addEventListener('click', () => void this.requestClose());
    this.okButton.addEventListener('click', () => void this.finish());
  }
}

export { ImageEditModal, ConfirmModal, ICONS, BAR };
