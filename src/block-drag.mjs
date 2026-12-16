import { ViewPlugin } from '@codemirror/view'; import { MarkdownRenderer, Component, editorInfoField } from 'obsidian'; import { EditorState } from '@codemirror/state';
import { foldedRanges, foldEffect } from '@codemirror/language'; import { docModelField, model, blockAt, dropTargets, moveBlock } from './doc-model.mjs';
const HANDLE_GAP = 48, EDGE = 48, TOUCH_EDGE = 72, CARD_LINES = 40, LONG_PRESS = 300, SLOP = 10; function diff(a, b) {
  let start = 0; while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length; while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  return { from: start, to: endA, insert: b.slice(start, endB) }; } function blockDragExtension(plugin) { return ViewPlugin.fromClass(class { constructor(view) {
      this.view = view; this.hover = null; this.drag = null; this.press = null; this.cache = null; this.guardUntil = 0; const doc = view.dom.ownerDocument;
      this.handle = view.dom.appendChild(doc.createElement('div')); this.handle.className = 'tet-drag-handle';
      this.handle.setAttribute('aria-label', '拖动移动这一块'); this.handle.appendChild(doc.createElement('span')).className = 'tet-drag-dots'; this.handle.hidden = true;
      const onBlock = e => { if (this.touching() || Date.now() <= this.guardUntil) { e.preventDefault(); e.stopImmediatePropagation(); } }; this.domEvs = [
        [view.dom, 'pointermove', e => this.move(e)], [view.dom, 'pointerleave', e => { if (!this.drag && !this.handle.contains(e.relatedTarget)) this.hide(); }],
        [view.scrollDOM, 'scroll', () => { if (!this.drag) this.hide(); }], [this.handle, 'pointerdown', e => this.start(e)],
        [view.dom, 'touchstart', e => this.touchStart(e), { passive: true }], [view.dom, 'touchmove', e => this.touchMove(e), { passive: false }],
        [view.dom, 'touchend', e => this.touchEnd(e), { passive: false }], [view.dom, 'touchcancel', e => this.touchEnd(e), { passive: false }],
        [doc, 'contextmenu', onBlock, true], [doc, 'selectstart', onBlock, true], [doc, 'dragstart', onBlock, true],
      ]; for (const [el, n, fn, opt] of this.domEvs) el.addEventListener(n, fn, opt); } update(u) {
      if (u.docChanged) { this.cache = null; this.clearPress(); if (!this.drag) this.hide(); return; }
      if ((u.geometryChanged || u.viewportChanged) && this.hover && !this.drag && !this.handle.hidden) { const block = this.hover;
        this.view.requestMeasure({ read: () => this.place(block, true), write: s => { if (s && this.hover === block) Object.assign(this.handle.style, s); } }); } }
    destroy() { this.cancel(); this.clearPress(); for (const [el, n, fn, opt] of this.domEvs) el.removeEventListener(n, fn, opt); this.handle.remove(); }
    enabled() { return plugin.settings.blockDrag && !this.view.state.facet(EditorState.readOnly); } model() {
      const doc = this.view.state.doc; if (this.cache?.doc === doc) return this.cache; const text = doc.toString(), dm = this.view.state.field(docModelField, false);
      return (this.cache = { doc, text, m: model(text, dm?.doc === doc ? dm : null) }); } hide() { this.handle.hidden = true; this.hover = null; }
    touching() { return !!this.drag && this.drag.touch !== undefined; } blockAtY(y, target = null) { const v = this.view, { text, m } = this.model();
      if (target && v.contentDOM.contains(target)) { try { const p = v.posAtDOM(target); if (p >= 0) return blockAt(text, v.state.doc.lineAt(p).number - 1, m); } catch { /* */ } }
      const row = v.lineBlockAtHeight(y - v.documentTop); return blockAt(text, v.state.doc.lineAt(row.from).number - 1, m); } column() {
      const c = this.view.contentDOM, win = c.ownerDocument.defaultView, pad = el => el ? parseFloat(win.getComputedStyle(el).paddingLeft) || 0 : 0;
      return c.getBoundingClientRect().left + pad(c) + pad(c.querySelector(':scope > .cm-line')); } row(lineIndex) { const view = this.view, doc = view.state.doc;
      if (lineIndex >= doc.lines) { const y = view.documentTop + view.lineBlockAt(doc.length).bottom; return { top: y, bottom: y, left: view.contentDOM.getBoundingClientRect().left }; }
      const line = doc.line(lineIndex + 1), block = view.lineBlockAt(line.from),
        at = view.coordsAtPos(line.from + line.text.match(/^[ \t]*/)[0].length, 1), top = view.documentTop + block.top;
      if (at && at.top >= top - 1 && at.bottom <= view.documentTop + block.bottom + 1) return { top: at.top, bottom: at.bottom, left: at.left, blockTop: top };
      return { top, bottom: Math.min(top + 24, view.documentTop + block.bottom), left: view.contentDOM.getBoundingClientRect().left + 6, blockTop: top }; } move(e) {
      if (this.drag) return this.touching() ? undefined : this.dragTo(e.clientX, e.clientY, e.pointerId);
      if (e.pointerType !== 'mouse' || e.buttons || !this.enabled() || this.handle.contains(e.target)) return (!e.buttons && this.enabled()
        && this.handle.contains(e.target)) ? undefined : this.hide(); const block = this.blockAtY(e.clientY); if (!block) return this.hide();
      if (this.hover && this.hover.from === block.from && this.hover.to === block.to && !this.handle.hidden) return;
      this.place(block); this.handle.dataset.kind = block.kind; this.handle.hidden = false; this.hover = block; } place(block, read = false) {
      const r = this.row(block.from), box = this.view.dom.getBoundingClientRect(), style = { top: `${(r.top + r.bottom) / 2 - 11 - box.top}px`,
        left: `${this.column() - HANDLE_GAP - box.left}px` }; if (!read) Object.assign(this.handle.style, style); return style; } start(e) {
      if (e.button !== 0 || !this.hover || !this.enabled()) return; e.preventDefault(); e.stopPropagation();
      if (!this.begin(this.hover, e.clientX, e.clientY, { pointer: e.pointerId, start: { x: e.clientX, y: e.clientY }, moved: false })) return;
      try { this.handle.setPointerCapture(e.pointerId); } catch { /* */ } this.handle.classList.add('is-dragging'); this.onUp = ev => { if (ev.pointerId !== this.drag?.pointer) return;
        if (ev.type === 'pointerup' && !this.drag.moved) { const b = this.drag.block; this.cancel(); return this.blockMenu(b); } this.finish(ev.type === 'pointerup'); };
      this.handle.addEventListener('pointerup', this.onUp); this.handle.addEventListener('pointercancel', this.onUp); } begin(block, x, y, extra) {
      const view = this.view, { text, m } = this.model(), folds = foldedRanges(view.state);
      const hidden = l => { if (l >= view.state.doc.lines) return false; const at = view.state.doc.line(l + 1).from; let ins = false; folds.between(at, at,
        (f, t) => { if (f < at && t >= at) ins = true; }); return ins; };
      const targets = dropTargets(text, block, m).filter(t => !hidden(t.line)); if (!targets.length) return false; const doc = view.dom.ownerDocument; let folded = false;
      if (block.kind === 'heading') { const end = view.state.doc.line(block.from + 1).to; folds.between(end, end + 1, f => { if (f === end) folded = true; }); }
      const shade = view.dom.appendChild(doc.createElement('div')); shade.className = 'tet-drag-source';
      const indicator = view.dom.appendChild(doc.createElement('div')); indicator.className = 'tet-drop-indicator'; indicator.hidden = true;
      this.drag = { block, docRef: view.state.doc, text, targets, folded, shade, indicator, target: null, x, y, frame: 0, ...extra };
      doc.body.classList.add('tet-block-dragging'); this.onKey = ev => { if (ev.key === 'Escape') { ev.preventDefault(); this.cancel(); } };
      doc.addEventListener('keydown', this.onKey, true); this.paint(); this.autoscroll(); return true; } touchStart(e) {
      this.clearPress(); if (this.drag || e.touches.length !== 1 || !this.enabled() || (this.view.hasFocus && plugin.settings.touchSelectWhileTyping)) return;
      const t = e.touches[0], block = this.blockAtY(t.clientY, e.target); if (!block) return;
      this.press = { block, id: t.identifier, x: t.clientX, y: t.clientY, target: e.target, timer: this.view.dom.ownerDocument.defaultView.setTimeout(() => this.lift(), LONG_PRESS) };
    } clearPress() { if (this.press) { this.view.dom.ownerDocument.defaultView?.clearTimeout(this.press.timer); this.press = null; } } lift() {
      const p = this.press; if (!p || this.view.state.doc !== this.model().doc) return this.clearPress();
      const doc = this.view.dom.ownerDocument; if (!this.begin(p.block, p.x, p.y, { touch: p.id, start: { x: p.x, y: p.y, target: p.target }, moved: false })) return this.clearPress();
      this.press = null; const content = this.view.contentDOM; this.drag.editable = content.getAttribute('contenteditable');
      content.setAttribute('contenteditable', 'false'); doc.getSelection()?.removeAllRanges(); this.ghost(); this.pick();
      try { doc.defaultView.navigator.vibrate?.(15); } catch { /* */ } }
    touchOf(e) { for (const t of e.changedTouches) if (t.identifier === (this.drag?.touch ?? this.press?.id)) return t; return null; } touchMove(e) {
      if (this.press && !this.drag) { const t = this.touchOf(e); if (t && Math.hypot(t.clientX - this.press.x, t.clientY - this.press.y) > SLOP) this.clearPress(); return; }
      const t = this.touching() && this.touchOf(e); if (!t) return; e.preventDefault(); this.dragTo(t.clientX, t.clientY); } touchEnd(e) {
      if (this.press && !this.drag) { this.clearPress(); return; } if (!this.touching() || !this.touchOf(e)) return; e.preventDefault();
      if (e.type === 'touchend' && !this.drag.moved) { const { x, y, target } = this.drag.start; this.cancel(); this.guardUntil = 0; return this.menu(target, x, y); }
      this.guardUntil = Date.now() + 600; this.finish(e.type === 'touchend', true); } blockMenu(block) {
      const view = this.view, line = view.state.doc.line(block.from + 1), r = this.row(block.from), x = Math.round(r.left + 4), y = Math.round((r.top + r.bottom) / 2);
      let el = view.dom.ownerDocument.elementFromPoint(x, y); if (!el || !view.contentDOM.contains(el)) { try {
          const { node } = view.domAtPos(line.from + line.text.match(/^[ \t]*/)[0].length); el = node.nodeType === 1 ? node : node.parentElement; } catch { el = null; } }
      if (block.kind === 'image') el = el?.closest('.internal-embed, .cm-embed-block')?.querySelector('img') || el; this.menu(el, x, y); }
    menu(target, x, y) { const doc = this.view.dom.ownerDocument;
      (target?.isConnected ? target : doc.elementFromPoint(x, y))?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y, view: doc.defaultView }));
      } ghost() { const d = this.drag, view = this.view, doc = view.dom.ownerDocument, win = doc.defaultView, content = view.contentDOM.getBoundingClientRect();
      const card = doc.body.appendChild(doc.createElement('div')); card.className = 'tet-drag-ghost';
      const body = card.appendChild(doc.createElement('div')); body.className = 'tet-drag-ghost-body markdown-rendered';
      card.appendChild(doc.createElement('div')).className = 'tet-drag-ghost-hint'; card.lastChild.textContent = '松手取消';
      const width = Math.min(content.width, win.innerWidth - 16);
      Object.assign(card.style, { width: `${width}px`, left: `${Math.max(8, Math.min(content.left, win.innerWidth - width - 8))}px` });
      const doc0 = view.state.doc, lines = []; for (let i = d.block.from; i <= d.block.to && lines.length < CARD_LINES; i++) lines.push(doc0.line(i + 1).text);
      const lead = d.block.kind === 'list' ? d.block.indent : d.block.kind === 'tab' ? /^(?:\t| {4})/ : '';
      let md = lines.map(l => typeof lead === 'string' ? (l.startsWith(lead) ? l.slice(lead.length) : l) : l.replace(lead, '')).join('\n');
      if (d.block.to - d.block.from + 1 > CARD_LINES) md += '\n\n…'; const comp = new Component(); comp.load(); d.card = { el: card, component: comp };
      try { Promise.resolve(MarkdownRenderer.render(plugin.app, md, body, view.state.field(editorInfoField, false)?.file?.path ?? '', comp)).catch(() => { body.textContent = md; });
        } catch { body.textContent = md; } this.moveGhost(); } moveGhost() { const card = this.drag?.card?.el; if (!card) return; const y = this.drag.y;
      card.style.transform = !this.touching() ? `translateY(${y + 16}px)` : (y - card.offsetHeight - 28 >= 0 ? `translateY(${y - 28}px) translateY(-100%)` : `translateY(${y + 28}px)`);
    } visible() { const r = this.view.scrollDOM.getBoundingClientRect(), win = this.view.dom.ownerDocument.defaultView; return { top: Math.max(r.top, 0),
      bottom: Math.min(r.bottom, win.visualViewport?.height ?? win.innerHeight) }; } paint() {
      const d = this.drag, v = this.view, box = v.dom.getBoundingClientRect(), c = v.contentDOM.getBoundingClientRect(), doc = v.state.doc;
      const top = v.documentTop + v.lineBlockAt(doc.line(d.block.from + 1).from).top, bot = v.documentTop + v.lineBlockAt(doc.line(d.block.to + 1).from).bottom;
      Object.assign(d.shade.style, { top: `${top - box.top}px`, height: `${Math.max(4, bot - top)}px`, left: `${c.left - box.left}px`, width: `${c.width}px` }); }
    dragTo(x, y, ptr) { const d = this.drag; if (ptr !== undefined && ptr !== d.pointer) return;
      d.x = x; d.y = y; if (!d.moved && Math.hypot(x - d.start.x, y - d.start.y) > (this.touching() ? SLOP : 4)) { d.moved = true; if (!d.card) this.ghost(); }
      this.moveGhost(); this.pick(); } pick() {
      const d = this.drag, view = this.view, doc = view.state.doc, box = view.dom.getBoundingClientRect(), content = view.contentDOM.getBoundingClientRect();
      const vis = this.visible(), vr = view.visibleRanges;
      const minLine = vr.length ? Math.max(0, doc.lineAt(vr[0].from).number - 3) : 0, maxLine = vr.length ? Math.min(doc.lines, doc.lineAt(vr.at(-1).to).number + 2) : doc.lines;
      let lo = 0, hi = d.targets.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (d.targets[mid].line < minLine) lo = mid + 1; else hi = mid; }
      const rc = new Map(), getRow = l => rc.get(l) || rc.set(l, this.row(l)).get(l); let best = null;
      for (let i = lo; i < d.targets.length && d.targets[i].line <= maxLine; i++) {
        const t = d.targets[i], r = getRow(t.line), y = t.line >= doc.lines ? r.top : (r.blockTop ?? r.top); if (y < vis.top - 2 || y > vis.bottom + 2) continue;
        const x = t.ref != null ? getRow(t.ref).left : content.left + 6, score = Math.abs(d.y - y) * 4 + Math.abs(d.x - (x + 24)) / 8;
        if (!best || score < best.score) best = { t, x, y, score }; } d.target = best?.t || null; d.card?.el.classList.toggle('is-cancel', !best);
      if (!best) { d.indicator.hidden = true; return; }
      Object.assign(d.indicator.style, { top: `${best.y - box.top - 1}px`, left: `${best.x - box.left}px`, width: `${Math.max(40, content.right - best.x)}px` });
      d.indicator.hidden = false; this.paint(); } autoscroll() { const d = this.drag; if (!d) return;
      const win = this.view.dom.ownerDocument.defaultView, scroller = this.view.scrollDOM, r = this.visible(), edge = this.touching() ? TOUCH_EDGE : EDGE;
      const step = d.y < r.top + edge ? -Math.ceil((r.top + edge - d.y) / 4) : d.y > r.bottom - edge ? Math.ceil((d.y - r.bottom + edge) / 4) : 0;
      if (step) { scroller.scrollTop += step; this.pick(); } d.frame = win.requestAnimationFrame(() => this.autoscroll()); } finish(drop, touch = false) {
      const d = this.drag; if (!d) return; const target = drop ? d.target : null; this.cancel(); if (!target || this.view.state.doc !== d.docRef) return;
      const view = this.view, res = moveBlock(d.text, d.block, target); if (!res) return;
      view.dispatch({ changes: diff(d.text, res.text), userEvent: 'move.drop', scrollIntoView: false });
      const doc = view.state.doc, first = doc.line(Math.min(doc.lines, res.line + 1)), effects = [];
      if (d.folded && res.lines > 1) { const last = doc.line(Math.min(doc.lines, res.line + res.lines));
        if (last.to > first.to) effects.push(foldEffect.of({ from: first.to, to: last.to })); } this.flash(res.line, res.line + res.lines - 1);
      if (touch) { if (effects.length) view.dispatch({ effects }); return; } view.dispatch({ selection: { anchor: first.from }, effects }); view.focus(); } flash(from, to) {
      const view = this.view, doc = view.dom.ownerDocument; view.requestMeasure({ read: () => { const d = view.state.doc; if (from >= d.lines) return null;
          const top = view.documentTop + view.lineBlockAt(d.line(from + 1).from).top, bot = view.documentTop + view.lineBlockAt(d.line(Math.min(d.lines, to + 1)).from).bottom;
          const box = view.dom.getBoundingClientRect(), c = view.contentDOM.getBoundingClientRect();
          return { top: top - box.top, height: Math.max(4, bot - top), left: c.left - box.left, width: c.width }; },
        write: rect => { if (!rect) return; const el = view.dom.appendChild(doc.createElement('div')); el.className = 'tet-drop-flash';
          Object.assign(el.style, { top: `${rect.top}px`, height: `${rect.height}px`, left: `${rect.left}px`, width: `${rect.width}px` });
          doc.defaultView.setTimeout(() => el.remove(), 900); }, }); } cancel() { const d = this.drag; if (!d) return; this.drag = null; const doc = this.view.dom.ownerDocument;
      doc.defaultView?.cancelAnimationFrame(d.frame); d.shade.remove(); d.indicator.remove(); if (d.card) { d.card.el.remove(); d.card.component.unload(); }
      if (d.editable != null) this.view.contentDOM.setAttribute('contenteditable', d.editable);
      this.handle.classList.remove('is-dragging'); doc.body.classList.remove('tet-block-dragging');
      if (this.onUp) { this.handle.removeEventListener('pointerup', this.onUp); this.handle.removeEventListener('pointercancel', this.onUp); this.onUp = null; }
      doc.removeEventListener('keydown', this.onKey, true); if (d.pointer !== undefined) try { this.handle.releasePointerCapture(d.pointer); } catch { /* */ } this.hide(); } }); }
export { blockDragExtension, diff };
