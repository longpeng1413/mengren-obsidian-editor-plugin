import { EditorState } from '@codemirror/state';
import { imageDimensions, resizedToken, sameDocumentPatch, dragSize, isExcalidraw, isImageTarget, tableCellRange, cleanTarget } from './doc-model.mjs';
import { getModals, DEFAULT_PREFS, EDITABLE_EXT, MAX_PIXELS_MOBILE, sanitizePrefs, refusalFor, sizeWarning, mimeFor, normalizedMime, hasChanges, aspectChanged,
  exportBlob } from './image-editor.mjs'; const TAP_TIME = 300, TAP_SLOP = 10; function imageElement(target) {
  if (!target?.closest || target.closest('.tet-resize-overlay, .tet-modal, .embed-actions, .edit-block-button, .clickable-icon, button, [role="button"]')) return null;
  const embed = target.closest('.excalidraw-embedded-img[filesource], .internal-embed, .excalidraw-embedded-img');
  if (embed && /\.excalidraw(?:\.md)?(?:#|$)/i.test(embed.getAttribute('src') || embed.getAttribute('data-src') || embed.getAttribute('filesource') || '')) {
    return { element: embed.querySelector('img,svg') || embed, embed }; }
  if (embed && (embed.classList.contains('image-embed') || isImageTarget(embed.getAttribute('src') || ''))) {
    const child = embed.querySelector('img'); if (child) return { element: child, embed }; } const image = target.closest('img');
  if (image && image.closest('.markdown-source-view, .markdown-preview-view, .markdown-rendered')) return { element: image, embed: embed || image };
  const svg = target.closest('.excalidraw-svg svg, svg.excalidraw-svg'); return svg ? { element: svg, embed: embed || svg } : null; }
function createImageTools({ Modal, Notice, MarkdownView, Platform, editorInfoField, normalizePath }) { class ImageResizeManager {
    constructor(plugin) { this.plugin = plugin; this.contexts = new WeakMap(); this.bindings = new Map(); this.session = null; this.resolveId = 0; } bind(doc) {
      if (this.bindings.has(doc)) return;
      const pointer = e => this.onSelect(e), key = e => this.onKey(e, doc), scroll = () => { if (this.session && !this.session.dragging) this.position(); };
      const click = e => { if (this.blockClick && e.detail <= 1 && imageElement(e.target)) { e.preventDefault(); e.stopPropagation(); this.blockClick = false; } };
      const win = doc.defaultView, evs = [['pointerdown', pointer], ['click', click], ['keydown', key], ['scroll', scroll]];
      for (const [n, fn] of evs) doc.addEventListener(n, fn, true); win?.addEventListener('resize', scroll);
      this.bindings.set(doc, () => { for (const [n, fn] of evs) doc.removeEventListener(n, fn, true); win?.removeEventListener('resize', scroll); }); }
    unbind(doc) { this.bindings.get(doc)?.(); this.bindings.delete(doc); } annotate(el, ctx) { this.contexts.set(el, ctx); }
    contextFor(el) { for (let n = el; n; n = n.parentElement) if (this.contexts.has(n)) return { ctx: this.contexts.get(n), root: n }; return null; }
    findEditorView(el) { for (const v of this.plugin.cmViews) if (v.dom.contains(el)) return v; return null; } async locate(hit) {
      const cm = this.findEditorView(hit.element), ctxInfo = this.contextFor(hit.element); let info = cm?.state.field(editorInfoField, false);
      if (!info?.file && !ctxInfo) this.plugin.app.workspace.iterateAllLeaves(l => { if (l.view instanceof MarkdownView && l.view.containerEl.contains(hit.element)) info = l.view; });
      const file = this.plugin.app.vault.getAbstractFileByPath((ctxInfo?.ctx.sourcePath || info?.file?.path) || '');
      if (!file || file.extension !== 'md') throw new Error('没有找到图片所在的 Markdown 笔记');
      const editor = cm ? info?.editor : null, text = editor ? editor.getValue() : await this.plugin.app.vault.read(file);
      let candidates = this.plugin.imageTokens(text, file.path); const tableNode = hit.element.closest('table'), tableCell = hit.element.closest('td,th'); if (cm) {
        let pos; try { pos = cm.posAtDOM(hit.embed); } catch { try { pos = cm.posAtDOM(hit.element); } catch { /* */ } } if (Number.isInteger(pos)) {
          const line = cm.state.doc.lineAt(pos), local = candidates.filter(t => t.start >= line.from && t.start <= line.to);
          const covering = local.filter(t => pos >= t.start && pos <= t.end); if (covering.length) candidates = covering; else if (local.length) candidates = local; }
        if (tableNode && tableCell) { let anchor; try { anchor = cm.posAtDOM(tableNode); } catch { /* */ }
          const cr = Number.isInteger(anchor) ? tableCellRange(text, anchor, tableCell.parentElement.rowIndex, tableCell.cellIndex) : null;
          if (cr && cr.count === tableCell.parentElement.cells.length) candidates = candidates.filter(t => t.start >= cr.from && t.end <= cr.to);
          else throw new Error('表格行列与源码尚未同步，未写回；请重新点击图片'); } } else if (ctxInfo) { const sec = ctxInfo.ctx.getSectionInfo(ctxInfo.root);
        if (sec) candidates = candidates.filter(t => t.line >= sec.lineStart && t.line <= sec.lineEnd); }
      const targetAttr = hit.embed.getAttribute('src') || hit.embed.getAttribute('data-src') || hit.embed.getAttribute('data-href') || hit.embed.getAttribute('filesource');
      const source = hit.element.getAttribute('src') || hit.element.getAttribute('href') || '', alt = hit.element.getAttribute('alt') || '';
      const matches = candidates.filter(t => { const cleaned = cleanTarget(t.target), res = this.plugin.app.metadataCache.getFirstLinkpathDest(cleaned, file.path);
        return (targetAttr && (cleanTarget(targetAttr) === cleaned || res?.path === cleanTarget(targetAttr))) ||
          (source && (cleanTarget(source) === cleaned || (res && cleanTarget(source).includes(res.path)))) ||
          !!(alt && [cleaned, cleaned.split('/').at(-1), t.alt.replace(/\\?\|\d+(?:x\d+)?$/, '')].includes(alt)); });
      if (!matches.length) throw new Error('图片与源码链接不匹配，未写回；请使用“设置光标处图片尺寸”命令'); candidates = matches; if (candidates.length > 1) {
        const root = (cm && tableCell) ? tableCell : ctxInfo?.root || hit.element.closest('.cm-line, .cm-embed-block, .markdown-preview-section'); if (root) {
          const matching = [...root.querySelectorAll('img, .excalidraw-svg svg, svg.excalidraw-svg')].filter(n => !n.closest('.tet-resize-overlay')).filter(n => {
            const p = n.closest('.excalidraw-embedded-img[filesource],.internal-embed'), pt = p?.getAttribute('src') || p?.getAttribute('filesource');
            return (targetAttr && pt === targetAttr) || (!!source && n.getAttribute('src') === source); });
          const idx = matching.indexOf(hit.element); if (idx >= 0 && matching.length === candidates.length) candidates = [candidates[idx]]; } }
      if (candidates.length !== 1) throw new Error('无法唯一定位这张图片；请将光标放到对应图片语法内，使用“设置图片尺寸”命令');
      const token = candidates[0], resolved = this.plugin.app.metadataCache.getFirstLinkpathDest(cleanTarget(token.target), file.path);
      return { file, editor, info, cm, text, token, resolvedPath: resolved?.path, notePath: file.path, hitDoc: hit.element.ownerDocument }; } onKey(e, doc) {
      if (e.key === 'Escape') { this.lastPress = null; this.resolveId++; this.close(); return; } const s = this.session;
      if (!s || s.dragging || s.box.ownerDocument !== doc || doc.querySelector('.tet-modal, .modal') || e.target?.closest?.('input, textarea, select')) return;
      const cm = s.cm; if (!cm || cm.state.facet(EditorState.readOnly) || cm.state.doc.toString() !== s.source.text) return;
      const token = s.source.token, mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
      if (e.key === 'Delete' || e.key === 'Backspace' || (mod && !e.altKey && !e.shiftKey && k === 'x')) { this.lastPress = null; e.preventDefault(); e.stopPropagation();
        if (mod) try { void doc.defaultView?.navigator?.clipboard?.writeText?.(token.raw); } catch { /* */ } this.deleteSelectedImage(cm, token);
      } else if (mod && !e.altKey && !e.shiftKey && k === 'c') {
        e.preventDefault(); e.stopPropagation(); try { void doc.defaultView?.navigator?.clipboard?.writeText?.(token.raw); } catch { /* */ }
      } else if (e.key === 'Enter' && !mod && !e.altKey && !e.shiftKey) { this.lastPress = null; e.preventDefault(); e.stopPropagation();
        const d = cm.state.doc, line = d.lineAt(token.end); const eol = d.sliceString(0, Math.min(d.length, 2000)).includes('\r\n') ? '\r\n' : '\n';
        this.withScrollLock(cm, () => cm.dispatch({ changes: { from: line.to, to: line.to, insert: eol },
          selection: { anchor: line.to + eol.length }, scrollIntoView: false, userEvent: 'input', }));
      } else if (['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(e.key)) { this.lastPress = null; e.preventDefault(); e.stopPropagation();
        const pos = (e.key === 'ArrowLeft' || e.key === 'ArrowUp') ? token.start : token.end;
        this.withScrollLock(cm, () => cm.dispatch({ selection: { anchor: pos }, scrollIntoView: false })); } } withScrollLock(cm, fn) {
      const top = cm.scrollDOM.scrollTop; this.close(); fn(); cm.contentDOM.focus({ preventScroll: true }); if (cm.scrollDOM.scrollTop !== top) cm.scrollDOM.scrollTop = top; }
    deleteSelectedImage(cm, token) { const doc = cm.state.doc, line = doc.lineAt(token.start); let from = token.start, to = token.end;
      if (!token.inTable && line.text.trim() === token.raw) { const eolLen = n => n < doc.lines ? (doc.sliceString(doc.line(n).to, doc.line(n).to + 2) === '\r\n' ? 2 : 1) : 0;
        const prevBlank = line.number > 1 && !doc.line(line.number - 1).text.trim(), nextBlank = line.number < doc.lines && !doc.line(line.number + 1).text.trim();
        if (doc.lines === 1) { from = 0; to = doc.length; }
        else if (line.number === 1) { from = 0; to = nextBlank ? Math.min(doc.length, doc.line(2).to + eolLen(2)) : Math.min(doc.length, line.to + eolLen(1)); }
        else if (prevBlank && nextBlank) { from = line.from; to = Math.min(doc.length, doc.line(line.number + 1).to + eolLen(line.number + 1)); }
        else if (line.number === doc.lines) { from = prevBlank && line.number > 2 ? doc.line(line.number - 2).to : doc.line(line.number - 1).to; to = doc.length; }
        else { from = line.from; to = Math.min(doc.length, line.to + eolLen(line.number)); } } this.withScrollLock(cm, () => cm.dispatch({ changes: { from, to, insert: '' },
        selection: { anchor: Math.max(0, Math.min(from, doc.length - (to - from))) },
        scrollIntoView: false, userEvent: 'delete.image', })); } async onSelect(event) {
      if (!this.plugin.settings.imageResize || event.button !== 0 || event.target.closest?.('.tet-resize-overlay') || event.altKey || event.ctrlKey || event.metaKey
        || event.shiftKey) return; const hit = imageElement(event.target); if (hit && event.pointerType === 'touch') {
        const doc = event.target.ownerDocument, start = { id: event.pointerId, x: event.clientX, y: event.clientY, t: Date.now() }; const end = e => {
          if (e.pointerId !== start.id) return; doc.removeEventListener('pointerup', end, true); doc.removeEventListener('pointercancel', end, true);
          if (e.type === 'pointerup' && Date.now() - start.t < TAP_TIME && Math.hypot(e.clientX - start.x, e.clientY - start.y) < TAP_SLOP) void this.choose(e, hit); };
        doc.addEventListener('pointerup', end, true); doc.addEventListener('pointercancel', end, true); return; } return this.choose(event, hit); } async choose(event, hit) {
      const id = ++this.resolveId; if (!hit) { this.close(); return; }
      const now = Date.now(), last = this.lastPress; this.lastPress = { t: now, x: event.clientX, y: event.clientY };
      if (event.detail > 1 || (last && now - last.t < 500 && Math.hypot(event.clientX - last.x, event.clientY - last.y) < 8)) { this.resolveId++; this.close(); return; }
      if (!this.findEditorView(hit.element) && !this.plugin.settings.readingResize) return; event.preventDefault(); event.stopPropagation(); this.blockClick = true; this.close();
      try { const source = await this.locate(hit); if (id !== this.resolveId || !hit.element.isConnected) return;
        if (isExcalidraw(source.token) && !this.plugin.excalidrawAvailable()) throw new Error('请启用 Excalidraw 插件后缩放绘图嵌入'); this.show(hit, source);
      } catch (err) { if (id === this.resolveId) new Notice(err.message); } } show(hit, source) {
      const doc = hit.element.ownerDocument, box = doc.createElement('div'), label = doc.createElement('div'); box.className = 'tet-resize-overlay'; box.tabIndex = -1;
      box.setAttribute('role', 'group'); box.setAttribute('aria-label', '图片缩放：拖动四角，Alt 自由宽高，Esc 取消'); label.className = 'tet-resize-label'; box.appendChild(label);
      this.session = { ...hit, source, cm: source.cm, box, label, dragging: false, cleanup: null }; for (const c of ['nw', 'ne', 'sw', 'se']) {
        const h = doc.createElement('button'); h.className = `tet-resize-handle tet-${c}`; h.setAttribute('aria-label', `拖动 ${c} 缩放图片`); h.title = '拖动保持比例；按 Alt 自由调整宽高';
        h.addEventListener('pointerdown', e => this.startDrag(e, c)); box.appendChild(h); } if (this.plugin.settings.imageEdit) {
        const edit = doc.createElement('button'); edit.className = 'tet-resize-edit'; edit.type = 'button'; edit.textContent = '✏ 编辑'; edit.title = '编辑图片：裁剪、镜像、画笔、箭头、文字、复制、另存';
        edit.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); });
        edit.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); this.close(); void this.plugin.imageEdit.openFromSource(source, doc); });
        box.appendChild(edit); } doc.body.appendChild(box); this.position(); const top = source.cm?.scrollDOM?.scrollTop; box.focus({ preventScroll: true });
      if (source.cm && top !== undefined && source.cm.scrollDOM.scrollTop !== top) { source.cm.scrollDOM.scrollTop = top; } } position(rect = null) {
      const s = this.session; if (!s) return; if (!s.element.isConnected) { this.close(); return; } const r = rect || s.element.getBoundingClientRect();
      Object.assign(s.box.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
      s.label.textContent = `${Math.round(r.width)} × ${Math.round(r.height)} · Alt 自由缩放`; } startDrag(event, corner) { const s = this.session; if (!s) return;
      event.preventDefault(); event.stopPropagation();
      const initial = s.element.getBoundingClientRect(), doc = s.element.ownerDocument, x = event.clientX, y = event.clientY, win = doc.defaultView;
      s.dragging = true; s.box.classList.add('tet-dragging'); let dims = { width: initial.width, height: initial.height }, moved = false, free = false; const move = e => {
        if (e.pointerId !== event.pointerId) return; moved = moved || Math.abs(e.clientX - x) + Math.abs(e.clientY - y) > 3; free = e.altKey || this.plugin.settings.freeResize;
        dims = dragSize(initial, e.clientX - x, e.clientY - y, corner, free, this.plugin.settings.maxImageWidth);
        this.position({ left: corner.includes('w') ? initial.right - dims.width : initial.left, top: corner.includes('n') ? initial.bottom - dims.height : initial.top, ...dims });
      };
      const cleanup = () => { doc.removeEventListener('pointermove', move, true); doc.removeEventListener('pointerup', end, true); doc.removeEventListener('pointercancel', cancel,
        true); win?.removeEventListener('blur', cancel); s.cleanup = null; s.dragging = false; }; const cancel = () => { cleanup(); this.close(); };
      const end = async e => { if (e.pointerId !== event.pointerId) return; cleanup(); this.close(); if (moved) try { await this.commit(s.source, dims.width, free ? dims.height : null);
        } catch (err) { new Notice(err.message, 6000); } };
      s.cleanup = cleanup; doc.addEventListener('pointermove', move, true); doc.addEventListener('pointerup', end, true); doc.addEventListener('pointercancel', cancel, true);
        win?.addEventListener('blur', cancel); } async commit(source, width, height) {
      const { file, editor, text, token } = source, replacement = resizedToken(token, width, height, source); sameDocumentPatch(text, token, replacement); let ed = editor;
        if (!ed) this.plugin.app.workspace.iterateAllLeaves(l => { if (l.view instanceof MarkdownView && l.view.file?.path === file.path && l.view.getMode() === 'source') ed = l.view.editor;
        }); if (ed) {
        if (ed.getValue() !== text || (editor && source.info && source.info.file?.path !== file.path)) throw new Error(editor ? '拖动期间笔记已变化，已取消写回；请重新点击图片' : '另一编辑窗格有未同步更改，已取消写回');
        ed.transaction({ changes: [{ from: ed.offsetToPos(token.start), to: ed.offsetToPos(token.end), text: replacement }] }); } else {
        await this.plugin.backup(file, text, 'image');
        await this.plugin.app.vault.process(file, cur => { if (cur !== text) throw new Error('笔记已变化，已取消写回；请重新点击图片'); return sameDocumentPatch(cur, token, replacement); }); }
      new Notice(`图片尺寸已保存：${Math.round(width)}${height === null ? ' px（保持比例）' : ' × ' + Math.round(height) + ' px'}`); }
    close() { const s = this.session; this.session = null; if (s) { s.cleanup?.(); s.box.remove(); } }
    destroy() { this.resolveId++; this.close(); for (const fn of this.bindings.values()) fn(); this.bindings.clear(); } }
  const stamp = () => { const n = new Date(), p = x => String(x).padStart(2, '0');
    return `${n.getFullYear()}${p(n.getMonth() + 1)}${p(n.getDate())}-${p(n.getHours())}${p(n.getMinutes())}${p(n.getSeconds())}`; }; class ImageEditManager {
    constructor(plugin) { this.plugin = plugin; this.sessions = new Set(); } prefs() { return sanitizePrefs(this.plugin.settings.imageEditPrefs, DEFAULT_PREFS); }
    async savePrefs(prefs) { this.plugin.settings.imageEditPrefs = prefs; await this.plugin.saveData(this.plugin.settings); } reasonFor(file) { if (!file) return '找不到这张图片的文件';
      if (isExcalidraw({ target: file.path })) return 'Excalidraw 绘图请用绘图插件编辑'; if (file.extension === 'gif') return 'GIF 会丢动画，暂不支持编辑';
      return EDITABLE_EXT.includes(file.extension) ? null : '只能编辑 PNG、JPG 和 WEBP 图片'; } async openFromSource(source, triggerDoc = null) { try {
        if (!this.plugin.settings.imageEdit) throw new Error('图片编辑已关闭，请在设置里打开“图片编辑”'); const token = source.token, target = token?.target || '';
        if (/^https?:/i.test(target) || /^data:/i.test(target)) throw new Error('网络图片没有对应文件，不能覆盖保存'); if (isExcalidraw(token)) throw new Error('Excalidraw 绘图请用绘图插件编辑');
        const vault = this.plugin.app.vault, file = (source.resolvedPath ? vault.getAbstractFileByPath(source.resolvedPath) : null)
          || this.plugin.app.metadataCache.getFirstLinkpathDest(cleanTarget(target), source.notePath || '');
        const refusal = refusalFor({ target, extension: file ? file.extension : '', resolved: file, isMobile: Platform.isMobile }); if (refusal) throw new Error(refusal);
        await this.open(file, source, triggerDoc || source.hitDoc); } catch (e) { new Notice(e.message || String(e), 6000); } } async openFile(file, triggerDoc = null) {
      try { if (!this.plugin.settings.imageEdit) throw new Error('图片编辑已关闭，请在设置里打开“图片编辑”'); const r = this.reasonFor(file); if (r) throw new Error(r); await this.open(file, null,
        triggerDoc); } catch (e) { new Notice(e.message || String(e), 6000); } }
    async stat(file) { try { const s = await this.plugin.app.vault.adapter.stat(file.path); if (s) return { mtime: s.mtime, size: s.size };
      } catch { /* */ } return { mtime: file.stat?.mtime ?? 0, size: file.stat?.size ?? 0 }; }
    loadImage(doc, url) { const C = doc?.defaultView?.Image || window.Image; return new Promise((res, rej) => { const img = new C(); img.onload = () => res(img);
      img.onerror = () => rej(new Error('这张图片读不出来')); img.src = url; }); } async open(file, source, triggerDoc = null) {
      const app = this.plugin.app, stat = await this.stat(file), buffer = await app.vault.readBinary(file), mime = mimeFor(file.path);
      const doc = triggerDoc || app.workspace.containerEl.ownerDocument, url = (doc.defaultView || window).URL.createObjectURL(new Blob([buffer], { type: mime })); let modal;
      try { const image = await this.loadImage(doc, url), w = image.naturalWidth, h = image.naturalHeight;
        if (Platform.isMobile && w * h > MAX_PIXELS_MOBILE) throw new Error('这张图太大（超过 1600 万像素），手机上的画布装不下，请在电脑上编辑');
        const warn = sizeWarning(w, h, false); if (warn) new Notice(warn, 8000);
        const ctx = { file, image, source, stat, mime, doc }, { ImageEditModal, ConfirmModal } = getModals(Modal);
        modal = new ImageEditModal(this.plugin, { image, width: w, height: h, prefs: this.prefs(), isMobile: Platform.isMobile, commit: st => this.commit(ctx, st),
          confirmDiscard: () => new ConfirmModal(app, { title: '放弃这次的修改？', lines: ['这次画的东西、裁剪和镜像都不会保存。'], okText: '放弃修改', cancelText: '继续编辑' }).ask(),
          saveCopy: blob => this.saveCopy(file, blob), savePrefs: prefs => this.savePrefs(prefs), onClosed: () => { (doc.defaultView || window).URL.revokeObjectURL(url);
          this.sessions.delete(modal); } }); this.sessions.add(modal); modal.open(); } catch (e) { (doc.defaultView || window).URL.revokeObjectURL(url); throw e; } }
    notesUsing(path) { let c = 0; for (const t of Object.values(this.plugin.app.metadataCache.resolvedLinks || {})) if (t && Object.prototype.hasOwnProperty.call(t, path)) c++;
      return c; } async commit(ctx, state) { const { file, image, source, stat, mime, doc } = ctx; if (!hasChanges(state)) return 'unchanged';
      const others = this.notesUsing(file.path) - 1, lines = ['保存会直接覆盖原图，原图不能找回。', '画上去的箭头、文字、裁剪会“烧进”图片，下次再编辑时不能再拖动或修改。'];
      if (others > 0) lines.push(`这张图还被另外 ${others} 篇笔记使用，保存后它们都会一起变。`); const { ConfirmModal } = getModals(Modal);
      if (!(await new ConfirmModal(this.plugin.app, { title: '保存图片', lines, okText: '保存（覆盖原图）', cancelText: '取消' }).ask())) return 'cancelled';
      const now = await this.stat(file); if (now.mtime !== stat.mtime || now.size !== stat.size) throw new Error('图片在编辑期间被改过，未保存');
      const blob = await exportBlob(doc, image, state, mime); if (normalizedMime(blob.type) !== normalizedMime(mime)) throw new Error('这台设备不能按原格式保存这张图');
      await this.plugin.app.vault.modifyBinary(file, await blob.arrayBuffer());
      this.refreshShownImages(file); new Notice('图片已保存'); void this.fixNoteSize(source, state); return 'saved'; } async fixNoteSize(source, state) { try {
        if (!source?.file || !source.token || !aspectChanged(state.width, state.height, state.crop)) return;
        const liveText = source.editor ? source.editor.getValue() : await this.plugin.app.vault.read(source.file);
        const tokens = this.plugin.imageTokens(liveText, source.file.path).filter(t => {
          const res = this.plugin.app.metadataCache.getFirstLinkpathDest(cleanTarget(t.target), source.file.path);
          return (source.resolvedPath && res?.path === source.resolvedPath) || cleanTarget(t.target) === cleanTarget(source.token.target); }); if (!tokens.length) return;
        tokens.sort((a, b) => Math.abs(a.start - source.token.start) - Math.abs(b.start - source.token.start));
        const dims = imageDimensions(tokens[0]); if (!dims || dims.height === null) return;
        await this.plugin.images.commit({ ...source, text: liveText, token: tokens[0] }, dims.width, null);
      } catch (e) { new Notice('图片已保存，但笔记里的宽高没能改掉：' + (e.message || String(e)), 8000); } } refreshShownImages(file) { try {
        const res = this.plugin.app.vault.adapter.getResourcePath?.(file.path); if (!res) return;
        const bare = String(res).split('?')[0], fresh = bare + '?' + Date.now(), docs = new Set(this.plugin.documents || []);
        docs.add(this.plugin.app.workspace.containerEl.ownerDocument);
        for (const d of docs) for (const img of d?.querySelectorAll?.('img') || []) { const s = img.getAttribute('src') || '';
          if (s.startsWith('app://') && s.split('?')[0] === bare) img.setAttribute('src', fresh); }
      } catch { /* */ } } async saveCopy(file, blob) {
      const folder = file.parent?.path && file.parent.path !== '/' ? file.parent.path + '/' : '', name = `${file.basename.replace(/[\\/:*?"<>|]/g, '_')} 编辑 ${stamp()}`;
      let path = normalizePath(`${folder}${name}.png`), n = 1;
      while (this.plugin.app.vault.getAbstractFileByPath(path) && n < 50) path = normalizePath(`${folder}${name} (${++n}).png`);
      await this.plugin.app.vault.createBinary(path, await blob.arrayBuffer()); return path; }
    destroy() { for (const m of [...this.sessions]) try { m.destroy(); } catch { /* */ } this.sessions.clear(); } }
  return { ImageResizeManager, ImageEditManager, imageElement, cleanTarget, stamp }; } export { createImageTools, cleanTarget };
