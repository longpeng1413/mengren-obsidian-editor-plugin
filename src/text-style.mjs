import { ViewPlugin, Decoration, EditorView, keymap } from '@codemirror/view'; import { RangeSetBuilder, EditorState, Transaction, Prec } from '@codemirror/state';
import { classify, docModelField, toggleBulletList, toggleOrderedList, isTableRule, F_YAML, F_INDENT, escaped } from './doc-model.mjs';
const HEX = /^#[0-9a-f]{6}$/i, ACTIONS = new Set(['color', 'highlight', 'underline', 'clear-color', 'clear-highlight', 'clear-underline', 'clear']); function readStyleTag(raw) {
  let m = raw.match(/^<span data-mengren-style="1" style="([^"]*)">$/i); if (m) { const styles = {}; for (const decl of m[1].split(';').filter(s => s.trim())) {
      const pair = decl.trim().match(/^(color|background-color|text-decoration)\s*:\s*(.+)$/i); if (!pair) return null; const k = pair[1].toLowerCase(), v = pair[2].trim();
      if (k === 'text-decoration') { if (v !== 'underline') return null; styles.underline = true; }
      else { if (!HEX.test(v)) return null; styles[k === 'color' ? 'color' : 'highlight'] = v.toLowerCase(); } } return styles; }
  if ((m = raw.match(/^<span style="color:\s*(#[0-9a-f]{6});?">$/i))) return { color: m[1].toLowerCase() };
  if ((m = raw.match(/^<mark style="background-color:\s*(#[0-9a-f]{6});(?: color:\s*(#[0-9a-f]{6});)?">$/i))) return { highlight: m[1].toLowerCase(), legacyForeground: m[2]?.toLowerCase() };
  return /^<u>$/i.test(raw) ? { underline: true } : null; } function mergedStyles(parent, own) { const res = { ...parent, ...own }; delete res.legacyForeground;
  if (!res.color && own.legacyForeground && own.legacyForeground !== '#202020') res.color = own.legacyForeground; return res; }
function styleCss(s) { return [s.color && `color: ${s.color};`, s.highlight && `background-color: ${s.highlight};`,
  s.underline && 'text-decoration: underline;'].filter(Boolean).join(' '); }
function spanOpen(s) { const c = styleCss(s); return c ? `<span data-mengren-style="1" style="${c}">` : ''; } function scanBalanced(s, i, open, close) { let depth = 1;
  for (let k = i + 1; k < s.length; k++) { if (s[k] === '\\' && k + 1 < s.length) { k++; continue; }
    if (open === '(' && (s[k] === '"' || s[k] === "'")) { const q = s[k++]; while (k < s.length && s[k] !== q) { if (s[k] === '\\') k++; k++; } continue; }
    if (s[k] === open) depth++; else if (s[k] === close && --depth === 0) return k; } return -1; } function findDelimClose(s, start, delim) {
  const len = delim.length, wordRe = /[\p{L}\p{N}]/u; for (let k = start; k <= s.length - len; k++) { if (s[k] === '\\' && k + 1 < s.length) { k++; continue; }
    if (s[k] === '`') { let n = 1; while (s[k + n] === '`') n++; const e = s.indexOf('`'.repeat(n), k + n); k = e >= 0 ? e + n - 1 : k + n - 1; continue; }
    if (s[k] === '<') { const gt = s.indexOf('>', k + 1); if (gt > k) { k = gt; continue; } }
    if (s.startsWith('[[', k) || s.startsWith('![[', k)) { const e = s.indexOf(']]', k + 2); if (e > k) { k = e + 1; continue; } }
    if (s.startsWith(delim, k)) {
      if ((len === 1 && s[k + 1] === delim) || (len === 2 && s[k + 2] === delim[0])) { if (len === 1) k++; continue; }
      const prev = s[k - 1] || '', next = s[k + len] || '';
      if (/\s/.test(prev) || (delim === '_' && wordRe.test(prev) && wordRe.test(next))) continue;
      return k; } }
  return -1; }
function tokenizeInline(s, base) {
  const nodes = []; let i = 0, txt = 0;
  const flush = to => { if (to > txt) nodes.push({ type: 'text', raw: s.slice(txt, to), from: base + txt, to: base + to }); };
  const push = (type, to, extra = {}) => { flush(i); nodes.push({ type, raw: s.slice(i, to), from: base + i, to: base + to, ...extra }); i = txt = to; };
  while (i < s.length) {
    let d2; const ch = s[i];
    if (ch === '\\' && i + 1 < s.length && /[!-/:-@[-`{-~]/.test(s[i + 1])) { push('protected', i + 2); continue; }
    if (ch === '`') { let n = 1; while (s[i + n] === '`') n++; const e = s.indexOf('`'.repeat(n), i + n); if (e >= 0) { push('protected', e + n); continue; } i += n; continue; }
    if (s.startsWith('![[', i) || s.startsWith('[[', i)) { const e = s.indexOf(']]', i + 2); if (e >= 0) { push('protected', e + 2); continue; } }
    if (ch === '!' && s[i + 1] === '[') {
      const rb = scanBalanced(s, i + 1, '[', ']');
      if (rb > 0) { const rp = s[rb + 1] === '(' ? scanBalanced(s, rb + 1, '(', ')') : s[rb + 1] === '[' ? scanBalanced(s, rb + 1, '[', ']') : -1;
        if (rp > 0) { push('protected', rp + 1); continue; } }
    }
    if (ch === '<') {
      if (s.startsWith('<!--', i)) { const ce = s.indexOf('-->', i + 4); if (ce > 0) { push('protected', ce + 3); continue; } }
      const tag = /^<\/?(span|mark|u)(?:\s[^<>]*)?>/i.exec(s.slice(i)); if (tag) { push('html', i + tag[0].length); continue; }
      if (/^<\/?(?:span|mark|u)\b(?![^<>]*>)/i.test(s.slice(i))) { push('invalid', s.length); break; }
      const gen = /^<(?:[A-Za-z][A-Za-z0-9-]*:(?:\/\/)?[^\s<>]+|\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?)>/.exec(s.slice(i)); if (gen) { push('protected', i + gen[0].length); continue; }
    }
    if (ch === '[') {
      const rb = scanBalanced(s, i, '[', ']');
      if (rb > i) {
        const tail = s[rb + 1] === '(' ? scanBalanced(s, rb + 1, '(', ')') : s[rb + 1] === '[' ? scanBalanced(s, rb + 1, '[', ']') : -1;
        if (tail > 0) {
          flush(i);
          nodes.push({
            type: 'semantic', semantic: 'link', raw: s.slice(i, tail + 1), from: base + i,
            to: base + tail + 1, prefix: '[', suffix: s.slice(rb, tail + 1),
            children: tokenizeInline(s.slice(i + 1, rb), base + i + 1),
          });
          i = txt = tail + 1; continue;
        }
      } }
    if ((d2 = (s.startsWith('**', i) || s.startsWith('__', i) || s.startsWith('~~', i)) ? s.slice(i, i + 2) : (ch === '*' || ch === '_') ? ch : null)) {
      const len = d2.length, ok = len === 2 ? !/\s/.test(s[i + 2] || '') : !/\s/.test(s[i + 1] || '') && !(ch === '_' && /[\p{L}\p{N}]/u.test(s[i - 1] || ''));
      if (ok) {
        const close = findDelimClose(s, i + len, d2);
        if (close > i + len) {
          flush(i);
          nodes.push({
            type: 'semantic', semantic: len === 1 ? 'em' : d2 === '~~' ? 'del' : 'strong',
            raw: s.slice(i, close + len), from: base + i, to: base + close + len, prefix: d2, suffix: d2,
            children: tokenizeInline(s.slice(i + len, close), base + i + len),
          });
          i = txt = close + len; continue;
        }
      } }
    i++; }
  flush(s.length);
  return groupHTML(nodes); }
function groupHTML(nodes) {
  const result = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i], open = node.type === 'html' && node.raw.match(/^<(span|mark|u)(?:\s[^>]*)?>$/i);
    if (!open) { result.push(node); continue; }
    let depth = 1, end = i + 1;
    const openRe = new RegExp('^<' + open[1] + '(?:\\s[^>]*)?>$', 'i'), closeRe = new RegExp('^</' + open[1] + '\\s*>$', 'i');
    for (; end < nodes.length; end++) if (nodes[end].type === 'html') { if (openRe.test(nodes[end].raw)) depth++; if (closeRe.test(nodes[end].raw) && --depth === 0) break; }
    if (end >= nodes.length) { result.push({ ...node, type: 'invalid' }); continue; }
    const close = nodes[end], styles = readStyleTag(node.raw);
    result.push({ type: styles ? 'style' : 'foreign', from: node.from, to: close.to, prefix: node.raw, suffix: close.raw, raw: nodes.slice(i, end + 1).map(n => n.raw).join(''), styles,
      children: groupHTML(nodes.slice(i + 1, end)) });
    i = end; }
  return result; }
const overlaps = (n, a, b) => n.from < b && n.to > a;
function textPrefix(line) {
  let p = line.match(/^\s*/)?.[0] || '';
  while (line.slice(p.length).startsWith('>')) p += line.slice(p.length).match(/^>\s?/)[0];
  return p + (line.slice(p.length).match(/^(?:#{1,6}\s+|(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)/)?.[0] || ''); }
function walkLine(lineText, lineFrom, onStyle) {
  const prefix = textPrefix(lineText), nodes = tokenizeInline(lineText.slice(prefix.length), lineFrom + prefix.length);
  const visit = (ns, flags = {}, ps = {}) => {
    for (const n of ns) {
      const own = n.type === 'semantic' ? { ...flags, [n.semantic]: true } : flags;
      if (n.type === 'style') { const st = mergedStyles(ps, n.styles); onStyle(n, st, flags); visit(n.children, own, st); }
      else if (n.children) visit(n.children, own, ps); } };
  visit(nodes);
  return { prefix, nodes }; }
function stylePatch(text, start, end, kind, value) {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > text.length || start >= end) throw new Error('请先选中文字');
  if (!ACTIONS.has(kind)) throw new Error('未知样式');
  if ((kind === 'color' || kind === 'highlight') && !HEX.test(value)) throw new Error('颜色必须是 #RRGGBB');
  if (/[\r\n]/.test(text.slice(start, end))) throw new Error('文字样式不跨段落或表格行应用，请在一个物理行内选择');
  const from = text.lastIndexOf('\n', start - 1) + 1, next = text.indexOf('\n', end), to = next < 0 ? text.length : next;
  const data = classify(text), li = data.lines.findIndex(l => l.start === from);
  if (data.indentedCode[li]
    || (data.kinds[li] === 'protected' && !data.quotes[li] && !data.continuations[li] && !/^\s*<(?:span|mark|u)\b/i.test(text.slice(from, to)))) throw new Error('代码块、元数据及其他受保护结构不应用文字样式');
  if (data.table[li] && /(?:^|[^\\])\|/.test(text.slice(start, end))) throw new Error('请在同一个表格单元格内选择文字');
  const { prefix, nodes } = walkLine(text.slice(from, to), from, () => {}), selected = [];
  const malformed = ns => ns.some(n => n.type === 'invalid' || (n.children && malformed(n.children)));
  if (malformed(nodes)) throw new Error('HTML 标签未闭合或跨行，未修改；请先检查源码');
  const collect = (ns, styles = {}) => {
    for (const n of ns) {
      if (n.type === 'style') collect(n.children, mergedStyles(styles, n.styles));
      else if (n.children) collect(n.children, styles);
      else if (n.type === 'text' && overlaps(n, start, end) && n.raw.slice(Math.max(0, start - n.from), Math.min(n.raw.length, end - n.from)).trim()) selected.push(styles);
    } };
  collect(nodes);
  if (!selected.length) throw new Error('选区只有代码、链接语法或受保护内容；请选正文或链接显示文字');
  const underline = kind === 'underline' && !selected.every(s => s.underline), chunks = [];
  const add = (raw, styles = null, sel = false) => { if (raw) chunks.push({ raw, styles, sel }); };
  const changed = styles => {
    const s = { ...styles };
    if (kind === 'color' || kind === 'highlight') s[kind] = value.toLowerCase();
    else if (kind === 'underline') { if (underline) s.underline = true; else delete s.underline; }
    else if (kind === 'clear') return {};
    else delete s[kind.slice(6)];
    return s; };
  const render = (ns, styles = {}, norm = false) => {
    for (const n of ns) {
      if (!norm && !overlaps(n, start, end) && !(n.type === 'style' && n.prefix.startsWith('<span data-mengren-style="1"'))) { add(n.raw); continue; }
      if (n.type === 'style') render(n.children, mergedStyles(styles, n.styles), true);
      else if (n.children) { add(n.prefix); render(n.children, styles, norm); add(n.suffix); }
      else if (n.type === 'text') {
        const a = Math.max(n.from, start), b = Math.min(n.to, end);
        if (a >= b) { add(n.raw, styles); continue; }
        add(n.raw.slice(0, a - n.from), styles); add(n.raw.slice(a - n.from, b - n.from), changed(styles), true); add(n.raw.slice(b - n.from), styles);
      } else add(n.raw); } };
  add(prefix); render(nodes);
  const runs = [];
  for (const ch of chunks) { const key = ch.styles !== null ? spanOpen(ch.styles) : null, last = runs.at(-1); if (key !== null && last?.key === key) last.parts.push(ch);
    else runs.push({ key, parts: [ch] }); }
  let output = '', selectFrom = null, selectTo = null;
  for (const run of runs) {
    const open = run.key || ''; output += open;
    for (const ch of run.parts) { if (ch.sel) { if (selectFrom === null) selectFrom = from + output.length; selectTo = from + output.length + ch.raw.length; } output += ch.raw; }
    if (open) output += '</span>'; }
  return { from, to, text: output, selectFrom: selectFrom ?? start, selectTo: selectTo ?? end }; }
function captureSelection(editor, file) {
  const text = editor.getValue(), start = editor.posToOffset(editor.getCursor('from')), end = editor.posToOffset(editor.getCursor('to'));
  if (start === end) throw new Error('请先选中文字');
  return { editor, file, text, start, end }; }
function commitStyle(snapshot, kind, value) {
  const { editor, text, start, end } = snapshot;
  if (editor.getValue() !== text || (snapshot.info && snapshot.info.file?.path !== snapshot.file?.path)) throw new Error('笔记已变化，请重新选择文字');
  const p = stylePatch(text, start, end, kind, value), next = text.slice(0, p.from) + p.text + text.slice(p.to);
  const pos = o => { const ps = next.slice(0, o).split('\n'); return { line: ps.length - 1, ch: ps.at(-1).length }; };
  if (next !== text) editor.transaction({ changes: [{ from: editor.offsetToPos(p.from), to: editor.offsetToPos(p.to), text: p.text }],
    selection: { from: pos(p.selectFrom), to: pos(p.selectTo) } });
  else editor.setSelection(pos(p.selectFrom), pos(p.selectTo));
  editor.focus(); }
function semanticStyleRanges(text) {
  const data = classify(text), ranges = [];
  for (let i = 0; i < data.lines.length; i++) {
    if (data.indentedCode[i] || (data.kinds[i] === 'protected' && !data.quotes[i] && !data.continuations[i])) continue;
    walkLine(data.lines[i].text, data.lines[i].start, (n, _, flags) => ranges.push({ from: n.from, to: n.to, ...flags })); }
  return ranges; }
const isLivePreview = (state, editorInfoField) => { const info = editorInfoField ? state.field(editorInfoField, false) : null;
  return !(info?.getMode?.() === 'source' && info?.getState?.()?.source === true); };
function collectLineSpans(lineText, lineFrom) {
  if (!/<(?:span|mark|u)\b/i.test(lineText)) return [];
  const out = [];
  walkLine(lineText, lineFrom, (n, styles, flags) => out.push({ from: n.from, to: n.to, openTo: n.from + n.prefix.length, closeFrom: n.to - n.suffix.length, styles, flags }));
  return out; }
function styleSelectionPatches(text, start, end, kind, value) {
  if (start >= end) return { changes: [], selectFrom: start, selectTo: end };
  if (!/[\r\n]/.test(text.slice(start, end))) {
    const p = stylePatch(text, start, end, kind, value);
    return { changes: [{ from: p.from, to: p.to, insert: p.text }], selectFrom: p.selectFrom, selectTo: p.selectTo };
  }
  const data = classify(text), changes = [];
  for (let i = 0; i < data.lines.length; i++) {
    const l = data.lines[i], lEnd = l.start + l.text.length;
    if (lEnd <= start || l.start >= end) continue;
    if (!l.text.trim() || data.yaml[i] || data.fenceOf[i] >= 0 || data.indentedCode[i]) continue;
    if (data.kinds[i] === 'protected' && !data.quotes[i] && !data.continuations[i]) continue;
    if (data.table[i] && isTableRule(l.text.replace(/^\s*(?:>\s*)+/, ''))) continue;
    const sA = Math.max(l.start + textPrefix(l.text).length, start), sB = Math.min(lEnd, end);
    if (sA >= sB) continue;
    const ranges = [];
    if (data.table[i]) {
      let cStart = sA;
      for (let k = sA; k < sB; k++) if (text[k] === '|' && !escaped(text, k)) { ranges.push([cStart, k]); cStart = k + 1; }
      ranges.push([cStart, sB]);
    } else ranges.push([sA, sB]);
    let lineText = text, delta = 0;
    for (const [ra, rb] of ranges) {
      if (ra + delta >= rb + delta || !lineText.slice(ra + delta, rb + delta).trim()) continue;
      try {
        const p = stylePatch(lineText, ra + delta, rb + delta, kind, value);
        lineText = lineText.slice(0, p.from) + p.text + lineText.slice(p.to);
        delta += p.text.length - (p.to - p.from);
      } catch { /* */ }
    }
    const nextLine = lineText.slice(l.start, lEnd + delta);
    if (nextLine !== l.text) changes.push({ from: l.start, to: lEnd, insert: nextLine });
  }
  let d = 0;
  for (const c of changes) d += c.insert.length - (c.to - c.from);
  return { changes, selectFrom: start, selectTo: Math.max(start, end + d) };
}
function caretOffsetIn(root, x, y) {
  const doc = root.ownerDocument, len = (root.textContent || '').length;
  const r = doc.caretRangeFromPoint?.(x, y);
  if (r && root.contains(r.startContainer)) {
    const pre = doc.createRange(); pre.selectNodeContents(root); pre.setEnd(r.startContainer, r.startOffset);
    return pre.toString().length;
  }
  const cp = doc.caretPositionFromPoint?.(x, y);
  if (cp && root.contains(cp.offsetNode)) {
    const pre = doc.createRange(); pre.selectNodeContents(root); pre.setEnd(cp.offsetNode, cp.offset);
    return pre.toString().length;
  }
  const box = root.getBoundingClientRect();
  return box.width > 0 ? Math.round(((x - box.left) / box.width) * len) : 0;
}
function textStyleExtension(plugin = null, editorInfoField = null) {
  const isGuard = (m, idx) => m && ((m.flagAt(idx) & (F_YAML | F_INDENT)) || m.fenceAt(idx) >= 0);
  const viewPlugin = ViewPlugin.fromClass(class {
    constructor(view) {
      this.view = view; this.lp = isLivePreview(view.state, editorInfoField);
      this.bar = null; this.barSig = ''; this.mouseDown = false; this.embedGuard = null; this.build();
      this.bind();
    }
    update(u) {
      const lp = isLivePreview(u.state, editorInfoField);
      if (u.docChanged || u.viewportChanged || lp !== this.lp) { this.lp = lp; this.build(); }
      if (plugin && (u.docChanged || u.selectionSet || u.focusChanged || lp !== this.lp)) {
        if (u.docChanged || !lp || u.state.selection.main.empty) this.hideBar(); else this.scheduleBar();
      }
    }
    destroy() { this.unbind?.(); this.bar?.remove(); }
    build() {
      const db = new RangeSetBuilder(), ab = new RangeSetBuilder();
      if (!this.lp) { this.decorations = db.finish(); this.atoms = ab.finish(); return; }
      const view = this.view, doc = view.state.doc, m = view.state.field(docModelField, false), seen = new Set(), items = [];
      for (const r of view.visibleRanges) for (let n = doc.lineAt(r.from).number, last = doc.lineAt(r.to).number; n <= last; n++) {
        if (seen.has(n) || isGuard(m, n - 1)) continue;
        seen.add(n); const line = doc.line(n);
        for (const sp of collectLineSpans(line.text, line.from)) {
          items.push({ from: sp.from, to: sp.openTo, deco: Decoration.replace({}), atom: true });
          if (sp.closeFrom > sp.openTo) {
            const cls = ['tet-styled', sp.flags.strong && 'tet-s-b', sp.flags.em && 'tet-s-i', sp.flags.del && (sp.styles.underline ? 'tet-s-du' : 'tet-s-d')].filter(Boolean).join(' ');
            items.push({ from: sp.openTo, to: sp.closeFrom, deco: Decoration.mark({ class: cls, attributes: { 'data-mengren-style': '1', style: styleCss(sp.styles) } }) });
          }
          items.push({ from: sp.closeFrom, to: sp.to, deco: Decoration.replace({}), atom: true });
        }
      }
      items.sort((a, b) => a.from - b.from || a.to - b.to);
      for (const it of items) { db.add(it.from, it.to, it.deco); if (it.atom) ab.add(it.from, it.to, Decoration.mark({})); }
      this.decorations = db.finish(); this.atoms = ab.finish();
    }
    handleEmbedClick(e) {
      const view = this.view;
      if (!this.lp || e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || view.state.facet(EditorState.readOnly)) return false;
      const g = this.embedGuard;
      if (g && Date.now() - g.t < 250 && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 4) {
        e.preventDefault(); e.stopPropagation(); if (e.type === 'click') this.embedGuard = null; return true;
      }
      const embed = e.target?.closest?.('.cm-html-embed');
      if (!embed || !view.contentDOM.contains(embed) || !embed.querySelector('[data-mengren-style="1"], span[style], mark, u')) return false;
      let pos; try { pos = view.posAtDOM(embed); } catch { return false; }
      const doc = view.state.doc, line = doc.lineAt(pos), spans = collectLineSpans(line.text, line.from);
      const sp = spans.find(s => pos >= s.from && pos <= s.to && doc.sliceString(s.openTo, s.closeFrom) === embed.textContent)
        || spans.find(s => pos >= s.from && pos <= s.to);
      if (!sp) return false;
      const off = Math.max(0, Math.min(sp.closeFrom - sp.openTo, caretOffsetIn(embed, e.clientX, e.clientY)));
      e.preventDefault(); e.stopPropagation();
      this.embedGuard = { t: Date.now(), x: e.clientX, y: e.clientY };
      view.dispatch({ selection: { anchor: sp.openTo + off }, scrollIntoView: false });
      view.contentDOM.focus({ preventScroll: true });
      return true;
    }
    bind() {
      const view = this.view, doc = view.dom.ownerDocument;
      const onDown = e => { if (!this.handleEmbedClick(e) && plugin) this.mouseDown = true; };
      const onMouse = e => this.handleEmbedClick(e);
      const onUp = () => { this.mouseDown = false; this.scheduleBar(); };
      const onScroll = () => { if (this.bar && !this.bar.hidden) this.hideBar(); };
      const onKey = e => { if (e.key === 'Escape' && this.bar && !this.bar.hidden) this.hideBar(); };
      view.dom.addEventListener('pointerdown', onDown, true);
      view.dom.addEventListener('mousedown', onMouse, true);
      view.dom.addEventListener('click', onMouse, true);
      if (plugin) {
        doc.addEventListener('pointerup', onUp, true);
        view.scrollDOM.addEventListener('scroll', onScroll, true); doc.addEventListener('keydown', onKey, true);
      }
      this.unbind = () => {
        view.dom.removeEventListener('pointerdown', onDown, true);
        view.dom.removeEventListener('mousedown', onMouse, true);
        view.dom.removeEventListener('click', onMouse, true);
        if (plugin) {
          doc.removeEventListener('pointerup', onUp, true);
          view.scrollDOM.removeEventListener('scroll', onScroll, true); doc.removeEventListener('keydown', onKey, true);
        }
      };
    }
    hideBar() { if (this.bar) this.bar.hidden = true; }
    ensureBar() {
      const doc = this.view.dom.ownerDocument;
      const colors = (plugin?.settings?.colors || []).slice(0, 6);
      const sig = colors.map(c => `${c.name}|${c.text}|${c.background}`).join(';');
      if (this.bar && this.barSig === sig) return this.bar;
      if (!this.bar) {
        this.bar = doc.body.appendChild(doc.createElement('div'));
        this.bar.className = 'tet-float-bar'; this.bar.hidden = true;
        this.bar.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); });
      } else this.bar.replaceChildren();
      this.barSig = sig;
      const act = (kind, value) => {
        const view = this.view, sel = view.state.selection.main; if (sel.empty) return;
        const text = view.state.doc.toString();
        if (kind === 'bullet' || kind === 'ordered') {
          const res = (kind === 'ordered' ? toggleOrderedList : toggleBulletList)(text, sel.from, sel.to);
          if (res.text !== text) view.dispatch({ changes: res.changes, selection: { anchor: res.selectFrom, head: res.selectTo }, userEvent: 'input.list' });
        } else {
          try {
            const p = styleSelectionPatches(text, sel.from, sel.to, kind, value);
            if (p.changes.length) view.dispatch({ changes: p.changes, selection: { anchor: p.selectFrom, head: p.selectTo }, userEvent: 'input.style' });
          } catch { /* */ }
        }
        view.focus(); this.hideBar();
      };
      const mk = (cls, title, kind, val, bg, label) => {
        const b = this.bar.appendChild(doc.createElement('button'));
        b.type = 'button'; b.className = cls; b.title = title; b.dataset.kind = kind;
        if (val) b.dataset.val = val; if (bg) b.style.backgroundColor = bg; if (label) b.textContent = label;
        b.addEventListener('click', () => act(kind, val));
      };
      for (const c of colors) mk('tet-fb-dot', `文字：${c.name}`, 'color', c.text, c.text);
      this.bar.appendChild(doc.createElement('i')).className = 'tet-fb-sep';
      for (const c of colors) mk('tet-fb-dot tet-fb-bg', `高亮：${c.name}`, 'highlight', c.background, c.background);
      this.bar.appendChild(doc.createElement('i')).className = 'tet-fb-sep';
      for (const [k, l, t] of [['underline', 'U', '下划线'], ['clear', '✕', '清除样式'], ['bullet', '• 列表', '切换无序列表'], ['ordered', '1. 列表', '切换有序列表']]) mk('tet-fb-btn', t, k, null, null, l);
      return this.bar;
    }
    scheduleBar() {
      this.view.requestMeasure({
        read: () => {
          const view = this.view, sel = view.state.selection.main;
          if (!this.lp || this.mouseDown || sel.empty || !view.hasFocus || view.state.facet(EditorState.readOnly)) return null;
          const doc = view.state.doc, a = doc.lineAt(sel.from), b = doc.lineAt(sel.to), m = view.state.field(docModelField, false);
          let hasEditable = false;
          for (let n = a.number; n <= b.number; n++) {
            const line = doc.line(n);
            if (!isGuard(m, n - 1) && doc.sliceString(Math.max(sel.from, line.from), Math.min(sel.to, line.to)).trim()) { hasEditable = true; break; }
          }
          if (!hasEditable) return null;
          const rA = view.coordsAtPos(sel.from), rB = view.coordsAtPos(Math.min(sel.to, a.to));
          return rA && rB ? { left: (rA.left + rB.left) / 2, top: Math.min(rA.top, rB.top), bottom: Math.max(rA.bottom, rB.bottom) } : null;
        },
        write: pos => {
          if (!pos) return this.hideBar();
          const bar = this.ensureBar(); bar.hidden = false;
          bar.style.removeProperty('left');
          const win = this.view.dom.ownerDocument.defaultView;
          const vw = win?.visualViewport?.width ?? win?.innerWidth ?? 1200;
          const vh = win?.visualViewport?.height ?? win?.innerHeight ?? 800;
          const w = bar.offsetWidth || 360, h = bar.offsetHeight || 30;
          bar.style.left = Math.max(8, Math.min(pos.left - w / 2, Math.max(8, vw - w - 8))) + 'px';
          const above = pos.top - h - 8;
          bar.style.top = (above < 8 ? Math.min(Math.max(8, vh - h - 8), pos.bottom + 8) : above) + 'px';
        },
      });
    }
  }, { decorations: v => v.decorations, provide: p => EditorView.atomicRanges.of(view => view.plugin(p)?.atoms || Decoration.none) });
  const edgeShellEdit = (doc, pos, dir) => {
    const line = doc.lineAt(pos);
    if (!/<(?:span|mark|u)\b/i.test(line.text)) return null;
    for (const sp of collectLineSpans(line.text, line.from)) {
      if ((dir < 0 && (pos === sp.closeFrom || pos === sp.to)) || (dir > 0 && (pos === sp.from || pos === sp.openTo))) {
        const ch = [...doc.sliceString(sp.openTo, sp.closeFrom)], all = ch.length <= 1;
        const from = all ? sp.from : dir < 0 ? sp.closeFrom - ch.at(-1).length : sp.openTo;
        const to = all ? sp.to : dir < 0 ? sp.closeFrom : sp.openTo + ch[0].length;
        return { changes: { from, to, insert: '' }, selection: { anchor: from } };
      }
    }
    return null;
  };
  const filter = EditorState.transactionFilter.of(tr => {
    if (!isLivePreview(tr.startState, editorInfoField)) return tr;
    if (!tr.docChanged && tr.selection && tr.selection.ranges.length === 1) {
      const sel = tr.selection.main;
      if (!sel.empty) {
        const line = tr.newDoc.lineAt(sel.from);
        if (sel.to <= line.to && /<(?:span|mark|u)\b/i.test(line.text)) {
          for (const sp of collectLineSpans(line.text, line.from)) {
            if (sel.from === sp.from && sel.to === sp.to && sp.closeFrom > sp.openTo) {
              const fwd = sel.anchor <= sel.head;
              return [tr, { selection: { anchor: fwd ? sp.openTo : sp.closeFrom, head: fwd ? sp.closeFrom : sp.openTo } }];
            }
          }
        }
      }
      return tr;
    }
    if (!tr.docChanged || /^(?:undo|redo)\b/.test(tr.annotation(Transaction.userEvent) || '')) return tr;
    const oldDoc = tr.startState.doc, edits = [];
    tr.changes.iterChanges((fromA, toA, b0, b1, ins) => edits.push({ fromA, toA, ins: ins.toString() }));
    if (edits.length === 1 && !edits[0].ins && edits[0].toA > edits[0].fromA) {
      const { fromA, toA } = edits[0], line = oldDoc.lineAt(fromA);
      if (oldDoc.lineAt(toA).number === line.number && /<(?:span|mark|u)\b/i.test(line.text)) {
        for (const sp of collectLineSpans(line.text, line.from)) {
          const dir = fromA === sp.closeFrom && toA === sp.to ? -1 : fromA === sp.from && toA === sp.openTo ? 1 : 0;
          const patch = dir ? edgeShellEdit(oldDoc, dir < 0 ? sp.to : sp.from, dir) : null;
          if (patch) return [patch];
        }
      }
    }
    const newDoc = tr.newDoc, clean = [], seen = new Set();
    tr.changes.iterChangedRanges((a0, a1, b0, b1) => {
      for (let n = newDoc.lineAt(b0).number, last = newDoc.lineAt(b1).number; n <= last; n++) {
        if (seen.has(n)) continue;
        seen.add(n);
        const line = newDoc.line(n);
        if (/<(?:span|mark|u)\b/i.test(line.text)) {
          for (const sp of collectLineSpans(line.text, line.from)) {
            if (sp.openTo === sp.closeFrom) clean.push({ from: sp.from, to: sp.to, insert: '' });
          }
        }
      }
    });
    return clean.length ? [tr, { changes: clean, sequential: true }] : tr;
  });
  const edgeDelete = (view, dir) => {
    const sel = view.state.selection;
    if (!isLivePreview(view.state, editorInfoField) || view.state.facet(EditorState.readOnly)
      || sel.ranges.length !== 1 || !sel.main.empty) return false;
    const patch = edgeShellEdit(view.state.doc, sel.main.head, dir);
    if (!patch) return false;
    view.dispatch({ ...patch, userEvent: dir < 0 ? 'delete.backward' : 'delete.forward' });
    return true;
  };
  return [Prec.low(viewPlugin), filter, Prec.high(keymap.of([
    { key: 'Backspace', run: v => edgeDelete(v, -1) },
    { key: 'Delete', run: v => edgeDelete(v, 1) },
  ]))];
}
export { stylePatch, styleSelectionPatches, captureSelection, commitStyle, readStyleTag, semanticStyleRanges, textStyleExtension, HEX, isLivePreview, collectLineSpans, textPrefix };
