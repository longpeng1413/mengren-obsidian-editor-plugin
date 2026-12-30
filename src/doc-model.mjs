import { StateField } from '@codemirror/state'; const HR = /^\uFEFF? {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const YAML_OPEN_RE = /^\uFEFF?---\s*$/, YAML_CLOSE_RE = /^(?:---|\.\.\.)\s*$/;
const FENCE_RE = /^\s*(`{3,}|~{3,})/;
const HTML_OPEN_RE = /^\s*<(div|table|pre|script|style|details|section|figure|iframe)\b/i;
const HTML_CLOSE_RE = /<\/(?:div|table|pre|script|style|details|section|figure|iframe)>/i;
const INLINE_HTML_START_RE = /^\s*<(?:\/?(?:span|mark|u|b|i|em|strong|s|del|ins|sub|sup|code|kbd|samp|var|small|abbr|cite|q|a|br|wbr|ruby|rt|rp|time|data|bdi|bdo|font|img|input)\b|(?:https?:|mailto:)[^\s<>]+>)/i;
const isBlockHtmlStart = s => /^\s*<(?:!|\?|\/?[A-Za-z])/.test(s) && !INLINE_HTML_START_RE.test(s);
const TASK_PREFIX_RE = /^([ \t]*)([-+*][ \t]+\[[ xX]\][ \t]+)/;
const BULLET_PREFIX_RE = /^([ \t]*)([-+*][ \t]+)/;
const ORDERED_PREFIX_RE = /^([ \t]*)(\d+[.)][ \t]+)/;
const HEADING_PREFIX_RE = /^([ \t]*)(#{1,6}[ \t]+)/;
const CALLOUT_HEAD_RE = /^[ \t]*>[ \t]*\[![^\]]+\][+-]?(?:[ \t]+.*)?$/;
function parseLineStructure(line) {
  const indent = line.match(/^[ \t]*/)[0];
  let rest = line.slice(indent.length), quote = '';
  while (/^[ \t]*>/.test(rest)) {
    const m = /^[ \t]*>[ \t]?/.exec(rest);
    quote += m[0];
    rest = rest.slice(m[0].length);
  }
  const innerIndent = rest.match(/^[ \t]*/)[0];
  const body = rest.slice(innerIndent.length);
  let kind = 'prose', marker = '', hLevel = 0, m;
  if ((m = TASK_PREFIX_RE.exec(body))) { kind = 'task'; marker = m[2]; }
  else if ((m = ORDERED_PREFIX_RE.exec(body))) { kind = 'ordered'; marker = m[2]; }
  else if ((m = BULLET_PREFIX_RE.exec(body))) { kind = 'bullet'; marker = m[2]; }
  else if ((m = HEADING_PREFIX_RE.exec(body))) { kind = 'heading'; marker = m[2]; hLevel = m[2].trim().length; }
  const markerStart = indent.length + quote.length + innerIndent.length;
  const contentStart = markerStart + marker.length;
  return { indent, quote, innerIndent, kind, marker, headingLevel: hLevel, markerStart, contentStart, content: line.slice(contentStart) };
}
const BLOCK_STRUCT_RE = /^\s*(?:`{3,}|~{3,}|\$\$|<(?:div|table|pre|script|style|details|section|figure|iframe)\b)|<!--|-->|%%/i;
const KIND_NAMES = ['prose', 'blank', 'heading', 'list', 'image', 'table', 'protected']; const KIND_IDX = Object.fromEntries(KIND_NAMES.map((k, i) => [k, i]));
const F_TABLE = 8, F_OPAQUE = 16, F_QUOTE = 32, F_QBLANK = 64, F_CONT = 128; const F_INDENT = 256, F_YAML = 512, F_COMMENT = 1024, F_TABROW = 2048, CHUNK_SIZE = 512;
const blank = s => !s.trim(), indentOf = s => columns(s.match(/^[ \t]*/)[0]), headingLevel = s => (s.match(/^ {0,3}(#{1,6})(?:\s|$)/)?.[1] || '').length; function linesOf(text) {
  const lines = [], re = /([^\r\n]*)(\r\n|\n|\r|$)/g; for (let m; (m = re.exec(text)) && m[0];) lines.push({ text: m[1], eol: m[2], start: m.index, end: re.lastIndex });
  if (!lines.length || /[\r\n]$/.test(text)) lines.push({ text: '', eol: '', start: text.length, end: text.length }); return lines; }
function escaped(text, index) { let c = 0; while (index > 0 && text[--index] === '\\') c++; return c % 2 === 1; }
function hasPipe(line) { for (let i = 0; i < line.length; i++) if (line[i] === '|' && !escaped(line, i)) return true; return false; } function pipeCells(line) {
  const cells = []; let start = 0; for (let i = 0; i < line.length; i++) if (line[i] === '|' && !escaped(line, i)) { cells.push({ from: start, to: i }); start = i + 1; }
  cells.push({ from: start, to: line.length }); if (!line.slice(cells[0].from, cells[0].to).trim()) cells.shift();
  if (cells.length && !line.slice(cells.at(-1).from, cells.at(-1).to).trim()) cells.pop(); return cells; }
const splitPipes = line => pipeCells(line).map(c => line.slice(c.from, c.to));
const isTableRule = line => hasPipe(line) && splitPipes(line).every(c => /^\s*:?-{3,}:?\s*$/.test(c)) && splitPipes(line).length > 0;
function tableCellRange(text, anchor, row, column) {
  const data = classify(text); let line = data.lines.findIndex(l => anchor >= l.start && (anchor < l.end || (l.start === l.end && anchor === l.start)));
  if (line < 0 || !data.table[line]) return null; while (line > 0 && data.table[line - 1]) line--;
  const sourceLine = line + (row === 0 ? 0 : row + 1); if (!data.table[sourceLine]) return null;
  const raw = data.lines[sourceLine], cells = pipeCells(raw.text), cell = cells[column];
  return cell ? { from: raw.start + cell.from, to: raw.start + cell.to, line: sourceLine, count: cells.length } : null; }
function columns(space) { let n = 0; for (const c of space) n = c === '\t' ? n + 4 - (n % 4) : n + 1; return n; } function listItem(line) {
  const m = /^([ \t]*)([-+*]|\d+[.)])(\s+)(.*)$/.exec(line); if (!m) return null;
  return { indent: columns(m[1]), content: m[4], tab: m[1].includes('\t'), contentIndent: columns(m[1] + m[2] + m[3].replace(/\t[\s\S]*/, '\t')) }; }
const interruptsParagraph = line => (
  /^ {0,3}#{1,6}(?:\s|$)/.test(line) || /^ {0,3}(?:`{3,}|~{3,}|\$\$)/.test(line) || HR.test(line)
  || /^ {0,3}(?:[-+*]|1[.)])\s+\S/.test(line)
  || /^ {0,3}<(?:!--|\?|!\[CDATA\[|![A-Z]|\/?(?:div|table|pre|script|style|details|section|figure|iframe)\b)/i.test(line)
);
function classify(text, { splitLazyListLines = false, allowYaml = true } = {}) {
  const lines = linesOf(text), n = lines.length, mk = v => Array(n).fill(v);
  const kinds = mk('prose'), table = mk(false), opaque = mk(false), quotes = mk(false);
  const quoteBlanks = mk(false), continuations = mk(false), indentedCode = mk(false);
  const yamlFlags = mk(false), comments = mk(false), fenceOf = mk(-1);
  let fence = null, yaml = false, comment = false, html = false, math = false, yamlEnd = -1, openBlockStart = -1;
  let quote = false, quoteCanLazy = false, list = false, lastListIndent = 0, listContentIndent = 2, reference = false;
  const reset = () => { list = false; quote = false; quoteCanLazy = false; reference = false; };
  const hasYamlClose = allowYaml && n > 1 && YAML_OPEN_RE.test(lines[0].text)
    && lines.some((l, k) => k > 0 && YAML_CLOSE_RE.test(l.text));
  for (let i = 0; i < n; i++) {
    const s = lines[i].text;
    if (quote && !/^\s*>/.test(s) && interruptsParagraph(s)) quote = false;
    if (hasYamlClose && i === 0) yaml = true;
    if (yaml) { kinds[i] = 'protected'; opaque[i] = yamlFlags[i] = true; yamlEnd = i; reset();
      if (i > 0 && YAML_CLOSE_RE.test(s)) yaml = false; continue; }
    if (fence) { kinds[i] = 'protected'; opaque[i] = true; fenceOf[i] = fence.start; reset();
      if (new RegExp('^\\s*' + fence.char + '{' + fence.length + ',}\\s*$').test(s)) fence = null; continue; }
    const fm = !comment && !math && !html ? FENCE_RE.exec(s) : null;
    if (fm) { fence = { char: fm[1][0], length: fm[1].length, start: i }; kinds[i] = 'protected'; opaque[i] = true; fenceOf[i] = i; reset(); continue; }
    if (comment || /<!--|%%/.test(s)) {
      const was = !!comment; kinds[i] = 'protected'; opaque[i] = comments[i] = true; reset();
      if (/<!--/.test(s) && !/-->/.test(s)) comment = '-->';
      else if (/%%/.test(s) && s.split('%%').length === 2) comment = comment ? false : '%%';
      else if (comment && s.includes(comment)) comment = false;
      if (!was && comment && openBlockStart < 0) openBlockStart = i;
      if (!comment && openBlockStart >= 0 && !math && !fence) openBlockStart = -1;
      continue;
    }
    if (/^\s*\$\$/.test(s) || math) {
      const was = math; kinds[i] = 'protected'; opaque[i] = true; reset();
      if (/^\s*\$\$/.test(s)) math = math ? false : s.trim() === '$$';
      if (!was && math && openBlockStart < 0) openBlockStart = i;
      if (!math && openBlockStart >= 0 && !comment && !fence) openBlockStart = -1;
      continue;
    }
    if (html || HTML_OPEN_RE.test(s)) { kinds[i] = 'protected'; opaque[i] = true; reset(); html = s.trim() ? !HTML_CLOSE_RE.test(s) : false; continue; }
    if (!s.trim()) { kinds[i] = 'blank'; quote = false; reference = false; continue; }
    if (/^\s*>/.test(s)) {
      kinds[i] = 'protected'; quotes[i] = quote = true; list = reference = false;
      const c = s.replace(/^(?:\s*>\s?)+/, ''); quoteBlanks[i] = !c.trim();
      quoteCanLazy = (!!c.trim() && !interruptsParagraph(c)) || !!listItem(c)?.content.trim(); continue;
    }
    if (quote && quoteCanLazy) { kinds[i] = 'protected'; quotes[i] = true; continue; }
    quote = false;
    if (/^\s*\[[^\]]+\]:/.test(s)) { kinds[i] = 'protected'; opaque[i] = reference = true; list = false; continue; }
    if (reference && /^( {2,}|\t)/.test(s)) { kinds[i] = 'protected'; opaque[i] = true; continue; }
    reference = false;
    if (HR.test(s)) { kinds[i] = 'protected'; list = false; continue; }
    if (i + 1 < n && hasPipe(s.replace(/^\s*(?:>\s*)+/, '')) && isTableRule(lines[i + 1].text.replace(/^\s*(?:>\s*)+/, ''))) list = false;
    const li = listItem(s);
    if (li && (!li.tab || list)) { kinds[i] = 'list'; list = true; lastListIndent = li.indent; listContentIndent = li.contentIndent; continue; }
    if (/^( {2,}|\t)/.test(s)) {
      const indent = columns(s.match(/^\s*/)[0]);
      if (list && indent >= listContentIndent) { kinds[i] = 'protected'; opaque[i] = false;
        continuations[i] = indent < listContentIndent + 4 && !interruptsParagraph(s.trimStart()) && !/^\s*[<>![]/.test(s); continue; }
      if (indent >= 4 && !(i > 0 && kinds[i - 1] === 'prose' && lines[i - 1].text.trim())) {
        kinds[i] = 'protected'; opaque[i] = indentedCode[i] = true; list = false; continue; }
      list = false;
    }
    if (list && i > 0 && lines[i - 1].text.trim() && !opaque[i - 1] && !interruptsParagraph(s)
      && (!splitLazyListLines || lastListIndent > 0 || /(?: {2,}|\\)$/.test(lines[i - 1].text))) {
      kinds[i] = 'protected'; continuations[i] = true; continue; }
    list = false;
    if (/^ {0,3}#{1,6}(?:\s|$)/.test(s)) kinds[i] = 'heading';
    else if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(s) || /\[[^\]]*$/.test(s) || isBlockHtmlStart(s)) kinds[i] = 'protected';
    else if (/^\s*(?:=+|-+)\s*$/.test(s) && i > 0 && kinds[i - 1] === 'prose') kinds[i] = kinds[i - 1] = 'protected';
    else if (/^\s*!\[/.test(s)) kinds[i] = 'image';
  }
  const tc = s => s.replace(/^\s*(?:>\s*)+/, '');
  const startsBlock = idx => !lines[idx].text.trim() || !!listItem(lines[idx].text)
    || interruptsParagraph(lines[idx].text.trimStart()) || /^\s*>/.test(lines[idx].text) || table[idx];
  for (let i = 1; i < n; i++) if (!opaque[i] && !opaque[i - 1] && isTableRule(tc(lines[i].text))
    && hasPipe(tc(lines[i - 1].text)) && splitPipes(tc(lines[i - 1].text)).length > 0) {
    let j = i - 1;
    while (j < n && !opaque[j] && tc(lines[j].text).trim() && hasPipe(tc(lines[j].text))) { table[j] = true; kinds[j] = 'table'; continuations[j] = false; j++; }
    if (j > i) i = j - 1;
  }
  for (let a = 0; a < n;) {
    if (opaque[a] || table[a] || kinds[a] === 'blank') { a++; continue; }
    let b = a; while (b + 1 < n && !opaque[b + 1] && !table[b + 1] && !startsBlock(b + 1)) b++;
    if (b > a) {
      const seg = text.slice(lines[a].start, lines[b].end), base = lines[a].start;
      for (const re of [/(`+)([\s\S]*?)\1/g, /(\*\*|__|~~)([\s\S]*?)\1/g, /<(span|mark|u)\b[^>]*>[\s\S]*?<\/\1>/gi, /\[[^\]]*\n[^\]]*\](?:\([^)]*\)|\[[^\]]*\])/g]) {
        for (let m; (m = re.exec(seg));) if (/[\r\n]/.test(m[0])) for (let k = a; k <= b; k++) {
          if (lines[k].start < base + re.lastIndex && lines[k].end > base + m.index) { kinds[k] = 'protected'; continuations[k] = false; } } } } a = b + 1; }
  for (let i = 1; i < n - 1; i++) if (kinds[i] === 'blank' && indentedCode[i - 1]) { let j = i; while (j < n && kinds[j] === 'blank') j++;
    if (indentedCode[j]) for (let k = i; k < j; k++) { indentedCode[k] = true; kinds[k] = 'protected'; } }
  return { lines, kinds, table, opaque, quotes, quoteBlanks, continuations, indentedCode,
    yaml: yamlFlags, comments, yamlEnd, fenceOf, unclosedStart: fence ? fence.start : openBlockStart, trailingList: list }; }
const isTabKnowledgeLine = s => /^ {0,3}\t\S|^ {0,3}\t\s+\S/.test(s); function computeTabRows(lines, indentedCode) { const keys = new Set(), excluded = new Set(), runs = [];
  for (let i = 0; i < lines.length; i++) if (indentedCode[i] && !indentedCode[i - 1]) { let j = i; while (indentedCode[j]) j++;
    const rows = lines.slice(i, j).map(l => l.text), key = rows.map(s => s.replace(/^(?: {0,3}\t| {4})/, '')).join('\n'); runs.push([i, j, key]);
    (rows.filter(s => s.trim()).every(isTabKnowledgeLine) ? keys : excluded).add(key); i = j - 1; } let fence = null, body = []; for (const line of lines) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line.text);
    if (!fence && m) { fence = m[1]; body = []; continue; }
    if (fence) { if (new RegExp('^ {0,3}' + fence[0] + '{' + fence.length + ',}\\s*$').test(line.text)) { excluded.add(body.join('\n')); fence = null; } else body.push(line.text); }
  }
  for (const k of excluded) keys.delete(k);
  const tabRows = new Set();
  for (const [i, j, key] of runs) if (keys.has(key)) for (let k = i; k < j; k++) tabRows.add(k);
  return { tabRows, keys }; }
const ENCODE_BITS = [['table', F_TABLE], ['opaque', F_OPAQUE], ['quotes', F_QUOTE], ['quoteBlanks', F_QBLANK],
  ['continuations', F_CONT], ['indentedCode', F_INDENT], ['yaml', F_YAML], ['comments', F_COMMENT]];
function encodeClassified(data, tabRows = null, offset = 0) {
  const n = data.kinds.length, flags = new Array(n), fence = new Array(n);
  for (let i = 0; i < n; i++) {
    let f = KIND_IDX[data.kinds[i]] ?? 0;
    for (const [k, b] of ENCODE_BITS) if (data[k][i]) f |= b;
    if (tabRows?.has(i + offset)) f |= F_TABROW;
    flags[i] = f; fence[i] = data.fenceOf[i] < 0 ? -1 : i - data.fenceOf[i];
  }
  return { flags, fence };
}
function makeChunks(flags, fence) {
  const chunks = [];
  for (let i = 0; i < flags.length; i += CHUNK_SIZE) {
    const fl = flags.slice(i, i + CHUNK_SIZE), fe = fence.slice(i, i + CHUNK_SIZE);
    chunks.push({ flags: fl, fence: fe, len: fl.length, hasIndent: fl.some(v => v & F_INDENT) });
  }
  return chunks;
}
class DocModel {
  constructor({ doc, chunks, yamlEnd, unclosedStart, hasIndented }) {
    this.doc = doc; this.chunks = chunks; this.yamlEnd = yamlEnd; this.unclosedStart = unclosedStart;
    this.hasIndented = hasIndented; this.lineCount = doc.lines; this.starts = new Array(chunks.length);
    for (let i = 0, off = 0; i < chunks.length; i++) { this.starts[i] = off; off += chunks[i].len; }
    this._last = 0;
  }
  _find(i) {
    const st = this.starts, ch = this.chunks;
    if (this._last < ch.length && i >= st[this._last] && i < st[this._last] + ch[this._last].len) return [this._last, i - st[this._last]];
    let lo = 0, hi = ch.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (i < st[mid]) hi = mid - 1; else if (i >= st[mid] + ch[mid].len) lo = mid + 1; else { this._last = mid; return [mid, i - st[mid]]; }
    }
    return [0, 0];
  }
  flagAt(i) { if (i < 0 || i >= this.lineCount) return 0; const [c, o] = this._find(i); return this.chunks[c].flags[o]; }
  kindAt(i) { return (i < 0 || i >= this.lineCount) ? 'blank' : KIND_NAMES[this.flagAt(i) & 7]; }
  fenceAt(i) { if (i < 0 || i >= this.lineCount) return -1; const [c, o] = this._find(i), d = this.chunks[c].fence[o]; return d < 0 ? -1 : i - d; }
  isTabRow(i) { return (this.flagAt(i) & F_TABROW) !== 0; }
  textAt(i) { return (i < 0 || i >= this.lineCount) ? '' : this.doc.line(i + 1).text; }
  replaceRange(from, oldTo, newFlags, newFence, nextDoc = this.doc) {
    const [c0, o0] = from >= this.lineCount ? [this.chunks.length - 1, this.chunks.at(-1).len] : this._find(from);
    const [c1, o1] = oldTo >= this.lineCount ? [this.chunks.length - 1, this.chunks.at(-1).len] : this._find(oldTo);
    const mergedF = this.chunks[c0].flags.slice(0, o0).concat(newFlags, this.chunks[c1].flags.slice(o1));
    const mergedE = this.chunks[c0].fence.slice(0, o0).concat(newFence, this.chunks[c1].fence.slice(o1));
    const chunks = this.chunks.slice(0, c0).concat(makeChunks(mergedF, mergedE), this.chunks.slice(c1 + 1));
    if (!chunks.length) chunks.push({ flags: [KIND_IDX.blank], fence: [-1], len: 1, hasIndent: false });
    return new DocModel({ doc: nextDoc, chunks, yamlEnd: this.yamlEnd, unclosedStart: this.unclosedStart, hasIndented: chunks.some(c => c.hasIndent) });
  }
}
function materializeModel(m) {
  if (!m?.chunks) return m;
  const n = m.lineCount, res = { src: new Array(n), body: m.yamlEnd + 1, kinds: new Array(n), fenceOf: new Array(n),
    tabRows: new Set(), yamlEnd: m.yamlEnd, unclosedStart: m.unclosedStart };
  for (const [k] of ENCODE_BITS) res[k] = new Array(n);
  for (let i = 0, ci = 0; ci < m.chunks.length; ci++) {
    const { flags, fence, len } = m.chunks[ci];
    for (let o = 0; o < len; o++, i++) {
      const f = flags[o]; res.kinds[i] = KIND_NAMES[f & 7];
      for (const [k, b] of ENCODE_BITS) res[k][i] = !!(f & b);
      res.fenceOf[i] = fence[o] < 0 ? -1 : i - fence[o];
      if (f & F_TABROW) res.tabRows.add(i); res.src[i] = m.doc.line(i + 1).text;
    }
  }
  return res;
}
function buildDocModel(doc) {
  const data = classify(doc.toString()), { tabRows } = computeTabRows(data.lines, data.indentedCode);
  const { flags, fence } = encodeClassified(data, tabRows), chunks = makeChunks(flags, fence);
  if (!chunks.length) chunks.push({ flags: [KIND_IDX.blank], fence: [-1], len: 1, hasIndent: false });
  return new DocModel({ doc, chunks, yamlEnd: data.yamlEnd, unclosedStart: data.unclosedStart, hasIndented: data.indentedCode.some(Boolean) });
}
function refreshTabRowsOnModel(m) {
  const n = m.lineCount, lines = new Array(n), indentedCode = new Array(n);
  for (let i = 0, ci = 0; ci < m.chunks.length; ci++) {
    const ch = m.chunks[ci];
    for (let o = 0; o < ch.len; o++, i++) { lines[i] = { text: m.doc.line(i + 1).text }; indentedCode[i] = !!(ch.flags[o] & F_INDENT); }
  }
  const { tabRows } = computeTabRows(lines, indentedCode);
  const chunks = m.chunks.map((ch, ci) => ({
    ...ch, flags: ch.flags.map((f, o) => tabRows.has(m.starts[ci] + o) ? (f | F_TABROW) : (f & ~F_TABROW)),
  }));
  return new DocModel({ ...m, chunks });
}
function updateDocModel(prev, tr) {
  const doc = tr.state.doc, oldDoc = tr.startState.doc;
  let minOld = oldDoc.lines, maxOld = -1, minNew = doc.lines, maxNew = -1;
  tr.changes.iterChangedRanges((a0, a1, b0, b1) => {
    minOld = Math.min(minOld, oldDoc.lineAt(a0).number - 1); maxOld = Math.max(maxOld, oldDoc.lineAt(a1).number - 1);
    minNew = Math.min(minNew, doc.lineAt(b0).number - 1); maxNew = Math.max(maxNew, doc.lineAt(b1).number - 1);
  });
  if (maxNew < minNew) return new DocModel({ ...prev, doc });
  if (minOld <= prev.yamlEnd || prev.unclosedStart >= 0) return buildDocModel(doc);
  const topDash = YAML_OPEN_RE.test(oldDoc.line(1).text) || YAML_OPEN_RE.test(doc.line(1).text);
  if (topDash && (minOld === 0 || minNew === 0)) return buildDocModel(doc);
  const openTopDash = prev.yamlEnd < 0 && topDash;
  for (let l = minOld; l <= maxOld; l++) if (BLOCK_STRUCT_RE.test(oldDoc.line(l + 1).text) || (openTopDash && YAML_CLOSE_RE.test(oldDoc.line(l + 1).text))) return buildDocModel(doc);
  for (let l = minNew; l <= maxNew; l++) if (BLOCK_STRUCT_RE.test(doc.line(l + 1).text) || (openTopDash && YAML_CLOSE_RE.test(doc.line(l + 1).text))) return buildDocModel(doc);
  const delta = doc.lines - oldDoc.lines, fStart = prev.fenceAt(minOld);
  if (fStart >= 0 && fStart === prev.fenceAt(maxOld)) {
    let fEnd = maxOld; while (fEnd + 1 < oldDoc.lines && prev.fenceAt(fEnd + 1) === fStart) fEnd++;
    if (minOld > fStart && maxOld < fEnd) {
      const fl = [], fe = [], span = maxNew - minNew + 1 + (fEnd - maxOld), baseDelta = minNew - fStart;
      for (let k = 0; k < span; k++) { fl.push(KIND_IDX.protected | F_OPAQUE); fe.push(baseDelta + k); }
      const next = prev.replaceRange(minOld, fEnd + 1, fl, fe, doc);
      return prev.hasIndented ? refreshTabRowsOnModel(next) : next;
    }
    return buildDocModel(doc);
  }
  let wStart = Math.max(prev.yamlEnd + 1, minOld - 1), steps = 0;
  while (wStart > prev.yamlEnd + 1 && steps++ < 250) {
    if (prev.kindAt(wStart - 1) === 'blank' && !(prev.flagAt(wStart - 1) & (F_INDENT | F_QUOTE))) {
      let p = wStart - 1; while (p > prev.yamlEnd + 1 && prev.kindAt(p - 1) === 'blank') p--;
      if (p <= prev.yamlEnd + 1 || (prev.kindAt(p - 1) !== 'list' && !(prev.flagAt(p - 1) & (F_CONT | F_INDENT)))) break;
    }
    wStart--;
  }
  if (steps >= 250) return buildDocModel(doc);
  let newEnd = Math.min(doc.lines - 1, maxNew + 1), down = 0;
  while (newEnd < doc.lines - 1 && down++ < 250) {
    if (doc.line(newEnd + 1).text.trim() === '') {
      const oldNext = newEnd + 1 - delta;
      if (oldNext > 0 && oldNext < oldDoc.lines && prev.kindAt(oldNext - 1) === 'blank' && !(prev.flagAt(oldNext - 1) & (F_INDENT | F_QUOTE))
        && prev.fenceAt(oldNext) < 0 && !(prev.flagAt(oldNext) & (F_INDENT | F_CONT | F_QUOTE | F_TABLE))
        && !/^(?: {2,}|\t|>|\[|\s*[-=*_|])/.test(doc.line(newEnd + 2).text)) break;
    }
    newEnd++;
  }
  if (down >= 250) return buildDocModel(doc);
  const oldEnd = newEnd - delta; if (oldEnd < wStart - 1) return buildDocModel(doc);
  const local = classify(doc.sliceString(doc.line(wStart + 1).from, doc.line(newEnd + 1).to), { allowYaml: wStart === 0 });
  if (local.lines.length !== newEnd - wStart + 1 || local.unclosedStart >= 0) return buildDocModel(doc);
  let oldHadIndent = false, oldHadList = false;
  for (let i = wStart; i <= oldEnd; i++) {
    if (prev.flagAt(i) & F_INDENT) oldHadIndent = true;
    if (prev.kindAt(i) === 'list') oldHadList = true;
  }
  if (local.trailingList || oldHadList) {
    let nx = newEnd + 1; while (nx < doc.lines && !doc.line(nx + 1).text.trim()) nx++;
    if (nx < doc.lines && /^(?: {2,}|\t)/.test(doc.line(nx + 1).text)) return buildDocModel(doc);
  }
  const enc = encodeClassified(local), next = prev.replaceRange(wStart, oldEnd + 1, enc.flags, enc.fence, doc);
  return (oldHadIndent || enc.flags.some(f => f & F_INDENT)) ? refreshTabRowsOnModel(next) : next;
}
const docModelField = StateField.define({ create: s => buildDocModel(s.doc), update: (prev, tr) => tr.docChanged ? updateDocModel(prev, tr) : prev });
function blankSpacing(data) {
  const rows = new Set(), runs = [], { lines, kinds } = data, limit = lines.length - (lines.at(-1)?.text === '' && lines.at(-1)?.eol === '' ? 1 : 0);
  for (let i = 0; i < limit; i++) if (kinds[i] === 'blank') {
    let end = i + 1; while (end < limit && kinds[end] === 'blank') end++;
    const extra = end - i - (i > 0 ? 1 : 0); for (let n = end - extra; n < end; n++) rows.add(n);
    if (extra > 0) runs.push({ from: i, to: end - 1, before: i > 0 ? i - 1 : null, after: end < limit ? end : null, extra });
    i = end - 1; }
  return { rows, runs }; }
const mKind = (m, i) => m.kindAt ? m.kindAt(i) : m.kinds[i];
const mFlag = (m, i, bit, prop) => m.flagAt ? !!(m.flagAt(i) & bit) : !!(m[prop]?.[i] ?? m[prop]?.has?.(i));
const mFence = (m, i) => m.fenceAt ? m.fenceAt(i) : m.fenceOf[i];
const mText = (m, i) => m.textAt ? m.textAt(i) : (m.lines[i]?.text || '');
const mLen = m => m.lineCount ?? m.kinds.length;
function isHardBreakLine(s) {
  if (!/(?: {2,}|\\)$/.test(s)) return false;
  if (s.endsWith('\\') && escaped(s, s.length - 1)) return false;
  const body = s.replace(/^(?:\s*>\s?)+/, '').replace(/^[ \t]*(?:[-+*]|\d+[.)])\s+/, '');
  return /\S/.test(body);
}
function isPaintedLine(m, idx, strictQuotePrefix = true) {
  if (idx < 0 || idx >= mLen(m)) return false;
  const f = mFence(m, idx);
  if (mFlag(m, idx, F_TABROW, 'tabRows') || (f >= 0 && /^[`~]/.test(mText(m, f)))) return true;
  if (!mFlag(m, idx, F_QUOTE, 'quotes')) return false;
  if (strictQuotePrefix && !/^\s*>/.test(mText(m, idx))) return false;
  let k = idx; while (k > 0 && mFlag(m, k - 1, F_QUOTE, 'quotes')) k--; return /^>/.test(mText(m, k)); } function localExtraBlank(m, idx, limit) {
  if (mKind(m, idx) !== 'blank' || idx >= limit) return false; let s = idx, e = idx + 1; while (s > 0 && mKind(m, s - 1) === 'blank') s--;
  while (e < limit && mKind(m, e) === 'blank') e++; const extra = e - s - (s > 0 ? 1 : 0); return extra > 0 && idx >= e - extra; }
const isOwnBlock = (m, i) => mKind(m, i) === 'table' || mKind(m, i) === 'image'
  || (mKind(m, i) === 'protected' && !mFlag(m, i, F_QUOTE, 'quotes') && mFence(m, i) < 0 && HR.test(mText(m, i))); function localPaintGap(m, idx, { strictQuotePrefix = true } = {}) { const n = mLen(m);
  if (mKind(m, idx) === 'blank') { if (idx > 0 && mKind(m, idx - 1) !== 'blank') { let e = idx; while (e + 1 < n && mKind(m, e + 1) === 'blank') e++;
      if (e + 1 < n) return { blank: (isPaintedLine(m, idx - 1, strictQuotePrefix) ? 1 : 0) + (isPaintedLine(m, e + 1, strictQuotePrefix) ? 1 : 0), above: false, below: false }; }
    return { blank: 0, above: false, below: false }; } const cur = isPaintedLine(m, idx, strictQuotePrefix); return { blank: 0,
    above: idx > 0 && mKind(m, idx - 1) !== 'blank' && isPaintedLine(m, idx - 1, strictQuotePrefix) !== cur && isPaintedLine(m, idx - 1, strictQuotePrefix) && !isOwnBlock(m, idx),
    below: idx + 1 < n && mKind(m, idx + 1) !== 'blank' && isPaintedLine(m, idx + 1, strictQuotePrefix) !== cur && isPaintedLine(m, idx + 1, strictQuotePrefix) && !isOwnBlock(m, idx), }; }
function paintedGaps(data, { strictQuotePrefix = true } = {}) { const { lines, kinds } = data, blanks = new Map(), above = new Set(), below = new Set(); for (let i = 0; i < lines.length; i++) {
    if (kinds[i] === 'blank') { let end = i; while (kinds[end + 1] === 'blank') end++;
      if (i > 0 && end + 1 < lines.length) { const c = (isPaintedLine(data, i - 1, strictQuotePrefix) ? 1 : 0) + (isPaintedLine(data, end + 1, strictQuotePrefix) ? 1 : 0); if (c) blanks.set(i, c); }
      i = end; continue; } const next = i + 1; if (next >= lines.length || kinds[next] === 'blank') continue; const a = isPaintedLine(data, i, strictQuotePrefix), b = isPaintedLine(data, next, strictQuotePrefix);
    if (a !== b) { if (a && !isOwnBlock(data, next)) above.add(next); if (b && !isOwnBlock(data, i)) below.add(i); } } return { blanks, above, below }; }
const tabKnowledgeKeys = source => { const d = classify(source); return computeTabRows(d.lines, d.indentedCode).keys; };
function formatNote(text, { splitProseLines = true, looseLists = true, splitIndentedListParagraphs = false } = {}) {
  const { lines, kinds, table, quotes, continuations } = classify(text, { splitLazyListLines: splitProseLines });
  const eol = /\r\n/.test(text) ? '\r\n' : '\n', insertBefore = new Set();
  const isText = k => k === 'prose' || k === 'heading' || k === 'image', isBlk = k => isText(k) || k === 'table'; for (let i = 1; i < lines.length; i++) {
    const a = kinds[i - 1], b = kinds[i]; if (a === 'blank' || b === 'blank' || (table[i - 1] && table[i])) continue;
    if (continuations[i - 1] && isBlk(b) && /^\S/.test(lines[i].text)) insertBefore.add(i); if (splitIndentedListParagraphs && continuations[i]
      && /^( {2,}|\t)\S/.test(lines[i].text) && (a === 'list' || continuations[i - 1]) && !/(?: {2,}|\\)$/.test(lines[i - 1].text) && !/(?: {2,}|\\)$/.test(lines[i].text)) insertBefore.add(i);
    if (quotes[i] && !quotes[i - 1] && /^>/.test(lines[i].text) && isBlk(a)) insertBefore.add(i);
    if (quotes[i - 1] && !quotes[i] && /^>/.test(lines[i - 1].text) && (isBlk(b) || b === 'list') && /^\S/.test(lines[i].text)) insertBefore.add(i);
    const topA = listItem(lines[i - 1].text), topB = listItem(lines[i].text); if (looseLists && b === 'list' && topB?.indent === 0) {
      let j = i - 1; while (j >= 0 && lines[j].text.trim() && !listItem(lines[j].text) && /^( {2,}|\t)/.test(lines[j].text)) j--;
      if ((topA && topA.indent === 0) || (j >= 0 && kinds[j] === 'list')) insertBefore.add(i); }
    if ((isBlk(a) && b === 'list' && topB?.indent === 0) || (a === 'list' && topA?.indent === 0 && isBlk(b))) insertBefore.add(i);
    if ((a === 'table' && b !== 'table' && isText(b)) || (b === 'table' && a !== 'table' && isText(a))) insertBefore.add(i);
    if (isText(a) && isText(b) && (a !== 'prose' || b !== 'prose' || (splitProseLines && !/(?: {2,}|\\)$/.test(lines[i - 1].text)))) insertBefore.add(i); }
  return { text: lines.map((l, i) => (insertBefore.has(i) ? eol : '') + l.text + l.eol).join(''), inserted: insertBefore.size,
    protectedLines: kinds.filter(k => k === 'protected' || k === 'table').length }; } function closeBracket(text, start, close) {
  const open = close === ']' ? '[' : '('; let depth = 1; for (let i = start; i < text.length; i++) { if (escaped(text, i)) continue; if (text[i] === open) depth++;
    if (text[i] === close && --depth === 0) return i; if (text[i] === '\n' && close === ']') return -1; } return -1; } function scanImages(text) {
  const data = classify(text), ranges = [], references = new Map(), tokens = []; let qFence = null; data.lines.forEach((l, i) => {
    const m = /^\s*\[([^\]]+)\]:\s*(?:<([^>]+)>|(\S+))/.exec(l.text); if (m) references.set(m[1].toLowerCase(), m[2] || m[3]);
    if (data.yaml[i] || data.fenceOf[i] >= 0 || data.indentedCode[i] || data.comments[i]) return ranges.push([l.start, l.end]); if (data.quotes[i]) {
      const stripped = l.text.replace(/^\s*>\s?/, ''), fm = FENCE_RE.exec(stripped);
      if (qFence) { ranges.push([l.start, l.end]); if (new RegExp('^\\s*' + qFence.c + '{' + qFence.l + ',}\\s*$').test(stripped)) qFence = null; }
      else if (fm) { qFence = { c: fm[1][0], l: fm[1].length }; ranges.push([l.start, l.end]); } } });
  for (let m, re = /(`+)([^]*?)\1/g; (m = re.exec(text));) ranges.push([m.index, re.lastIndex]);
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 0, rIdx = 0, lIdx = 0; i < text.length; i++) {
    while (rIdx < ranges.length && ranges[rIdx][1] <= i) rIdx++;
    if (rIdx < ranges.length && ranges[rIdx][0] <= i) { i = ranges[rIdx][1] - 1; continue; }
    if (text[i] !== '!' || text[i + 1] !== '[' || escaped(text, i)) continue;
    while (lIdx + 1 < data.lines.length && data.lines[lIdx + 1].start <= i) lIdx++;
    const base = { start: i, line: lIdx, inTable: data.table[lIdx] };
    if (text[i + 2] === '[') {
      let end = text.indexOf(']]', i + 3); if (end < 0 || text.slice(i, end).includes('\n')) continue;
      end += 2; const parts = text.slice(i + 3, end - 2).split(/\\?\|/);
      tokens.push({ ...base, end, raw: text.slice(i, end), type: 'wiki', parts, target: parts[0], alt: parts.slice(1).join('|') }); i = end - 1; continue;
    }
    const altEnd = closeBracket(text, i + 2, ']'); if (altEnd < 0) continue;
    const alt = text.slice(i + 2, altEnd); let end, target, type;
    if (text[altEnd + 1] === '(') {
      let cur = altEnd + 2; while (/\s/.test(text[cur] || '') && cur < text.length) cur++;
      end = closeBracket(text, altEnd + 2, ')'); if (end < 0) continue;
      if (text[cur] === '<') { const ae = text.indexOf('>', cur + 1); if (ae < 0) continue; target = text.slice(cur + 1, ae); } else target = text.slice(cur,
        end).replace(/\s+["'][^]*$/, '');
      end++; type = 'markdown';
    } else if (text[altEnd + 1] === '[') {
      const refEnd = closeBracket(text, altEnd + 2, ']'); if (refEnd < 0) continue;
      target = references.get((text.slice(altEnd + 2, refEnd) || alt).toLowerCase()); if (!target) continue;
      end = refEnd + 1; type = 'reference';
    } else continue;
    tokens.push({ ...base, end, raw: text.slice(i, end), type, target, alt, altEnd: altEnd - i }); i = end - 1; }
  return tokens; }
const isExcalidraw = t => !!t.isDrawing || /\.excalidraw(?:\.md)?(?:#|$)/i.test(t.target);
const isImageTarget = t => /\.(?:png|jpe?g|gif|webp|svg|bmp|avif|heic|tiff?)(?:[?#]|$)/i.test(t) || /^(?:https?:|data:image\/)/i.test(t);
const cleanTarget = v => { try { v = decodeURIComponent(v);
  } catch { /* */ } return v.replace(/\\([ ()])/g, '$1').replace(/\\?\|.*$/, '').replace(/^<|>$/g, '').split('#')[0].replace(/^\.\//, ''); };
function relativeTarget(filePath, notePath) {
  const base = notePath.split('/').slice(0, -1), dest = filePath.split('/');
  while (base.length && dest.length && base[0] === dest[0]) { base.shift(); dest.shift(); }
  return [...base.map(() => '..'), ...dest].map(p => encodeURIComponent(p)).join('/'); }
function imageDimensions(token) {
  const size = token.type === 'wiki' ? token.parts.slice(1).find(p => /^\d+(?:x\d+)?$/.test(p.trim())) : token.alt?.match(/(?:^|\\?\|)(\d+(?:x\d+)?)$/)?.[1];
  if (!size) return null; const [w, h] = size.trim().split('x').map(Number); return { width: w, height: h ?? null }; }
function resizedToken(token, width, height = null, options = {}) {
  width = Math.round(width); if (!Number.isFinite(width) || width < 24 || width > 8192) throw new Error('图片宽度必须在 24–8192 px 之间');
  if (height !== null) { height = Math.round(height); if (!Number.isFinite(height) || height < 24 || height > 8192) throw new Error('图片高度必须在 24–8192 px 之间'); }
  const size = height === null ? String(width) : `${width}x${height}`, pipe = token.inTable ? '\\|' : '|';
  if (token.type === 'wiki') {
    const parts = [...token.parts], si = parts.findIndex((p, i) => i > 0 && /^\d+(?:x\d+)?$/.test(p.trim()));
    if (si >= 0) parts[si] = size; else if (parts.length === 1) parts.push(size); else if (isExcalidraw(token)) parts.splice(1, 0, size);
    else {
      if (!options.resolvedPath || !options.notePath) throw new Error('无法解析带别名的图片路径；请使用图片尺寸命令检查');
      const alt = parts.slice(1).join('|').replace(/\\?\|/g, pipe).replace(/\\?\]/g, m => m === ']' ? '\\]' : m);
      return `![${alt}${pipe}${size}](<${relativeTarget(options.resolvedPath, options.notePath)}${token.target.includes('#') ? '#' + token.target.split('#').slice(1).join('#') : ''}>)`;
    }
    return `![[${parts.join(pipe)}]]`; }
  const hadPipe = /\\?\|\d+(?:x\d+)?$/.test(token.alt);
  let alt = hadPipe ? token.alt.replace(/\\?\|\d+(?:x\d+)?$/, '') : (/^\d+(?:x\d+)?$/.test(token.alt) ? '' : token.alt);
  if (/^\\?\|$/.test(alt)) alt = '';
  if (token.inTable && alt) alt = alt.replace(/\\?\|/g, '\\|');
  const suffix = token.raw.slice(token.altEnd + 1), fixed = token.type === 'reference' && suffix === '[]' ? `[${token.alt}]` : suffix;
  return `![${alt ? alt + pipe : ''}${size}]${fixed}`; }
function sameDocumentPatch(text, token, replacement) {
  if (text.slice(token.start, token.end) !== token.raw) throw new Error('笔记已变化，请重新点击图片后调整');
  const before = text.slice(0, token.start), after = text.slice(token.end);
  if (token.inTable) {
    const ls = before.lastIndexOf('\n') + 1, nx = text.indexOf('\n', token.end);
    if (splitPipes(text.slice(ls, nx < 0 ? text.length : nx)).length !== splitPipes(before.slice(ls) + replacement + after.split('\n')[0]).length) throw new Error('尺寸写回会改变表格列数，已取消');
  }
  return before + replacement + after; }
function dragSize(initial, dx, dy, corner, free, maxWidth = 4096) {
  const sx = corner.includes('w') ? -1 : 1, sy = corner.includes('n') ? -1 : 1, max = Math.min(8192, Math.max(24, maxWidth));
  const rawW = initial.width + dx * sx, rawH = initial.height + dy * sy;
  if (free) return { width: Math.round(Math.max(24, Math.min(max, rawW))), height: Math.round(Math.max(24, Math.min(8192, rawH))) };
  const ratio = initial.width / initial.height;
  const w = Math.max(24, 24 * ratio, Math.min(max, 8192 * ratio, Math.abs(dx / initial.width) >= Math.abs(dy / initial.height) ? rawW : rawH * ratio));
  return { width: Math.round(w), height: Math.round(w / ratio) }; }
function model(text, cached = null) {
  if (cached?.chunks) return materializeModel(cached);
  const data = cached || classify(text);
  return { ...data, src: text.split('\n'), body: data.yamlEnd + 1 };
}
const isListStart = (m, i) => m.kinds[i] === 'list' && !m.quotes[i] && !!listItem(m.src[i]);
function itemEnd(m, k) {
  const base = indentOf(m.src[k]), n = m.src.length; let end = k, j = k + 1;
  while (j < n) {
    if (blank(m.src[j])) { let nx = j; while (nx < n && blank(m.src[nx])) nx++; if (nx < n && indentOf(m.src[nx]) > base) { j = nx; continue; } break; }
    if (indentOf(m.src[j]) > base || (m.continuations[j] && !isListStart(m, j))) { end = j++; continue; }
    break; }
  return end; }
function childrenEnd(m, end) {
  for (let j = end + 1; j < m.src.length;) {
    if (blank(m.src[j])) { j++; continue; }
    if (indentOf(m.src[j]) > 0) { end = j++; continue; }
    if (isListStart(m, j)) { end = itemEnd(m, j); j = end + 1; continue; }
    break; }
  return end; }
const isParagraphLine = (m, i) => {
  const s = m.src[i];
  if (i < m.body || blank(s) || m.opaque[i] || m.quotes[i] || m.fenceOf[i] >= 0 || m.indentedCode[i] || m.table[i] || m.continuations[i]) return false;
  return m.kinds[i] === 'prose' || (m.kinds[i] === 'protected' && !HR.test(s) && !isBlockHtmlStart(s) && indentOf(s) < 4); };
function blockAt(text, line, m = model(text)) {
  const s = m.src[line]; if (s === undefined || line < m.body || blank(s)) return null;
  if (m.kinds[line] === 'heading' && !m.quotes[line]) {
    const level = headingLevel(s); let j = line + 1;
    while (j < m.src.length && !(m.kinds[j] === 'heading' && !m.quotes[j] && headingLevel(m.src[j]) <= level)) j++;
    let end = j - 1; while (end > line && blank(m.src[end])) end--; return { kind: 'heading', from: line, to: end, level }; }
  if (m.kinds[line] === 'image' && !m.quotes[line]) return { kind: 'image', from: line, to: line };
  const run = (flag, f = line, t = line) => { while (f - 1 >= m.body && flag(f - 1)) f--; while (t + 1 < m.src.length && flag(t + 1)) t++; return [f, t]; }, fence = m.fenceOf[line];
  if (fence >= 0 && !/^[ \t]/.test(m.src[fence])) return { kind: 'code', from: fence, to: run(j => m.fenceOf[j] === fence, fence)[1] };
  if (m.quotes[line]) { const [f, t] = run(j => m.quotes[j]); if (/^>/.test(m.src[f])) return { kind: /^>\s*\[![^\]]*\]/.test(m.src[f]) ? 'callout' : 'quote', from: f, to: t }; }
  if (m.table[line]) { const [f, t] = run(j => m.table[j]); if (!/^[ \t]/.test(m.src[f])) return { kind: 'table', from: f, to: t }; }
  if (m.indentedCode[line]) { let [f, t] = run(j => m.indentedCode[j]); while (t > f && blank(m.src[t])) t--; return { kind: 'tab', from: f, to: t }; }
  for (let k = line; k >= m.body && line - k < 5000; k--) {
    if (isListStart(m, k)) { const end = itemEnd(m, k); if (end >= line) return { kind: 'list', from: k, to: end,
      indent: m.src[k].match(/^[ \t]*/)[0] }; if (indentOf(m.src[k]) === 0) break; }
    else if (!blank(m.src[k]) && indentOf(m.src[k]) === 0 && !m.continuations[k]) break; }
  if (!isParagraphLine(m, line)) return null;
  let f = line, t = line; while (f - 1 >= m.body && isParagraphLine(m, f - 1)) f--; while (t + 1 < m.src.length && isParagraphLine(m, t + 1)) t++;
  return { kind: 'paragraph', from: f, to: indentOf(m.src[f]) === 0 ? childrenEnd(m, t) : t }; }
function topEnd(m, i) {
  if (m.kinds[i] === 'heading' || m.kinds[i] === 'image') return i;
  const b = blockAt('', i, m); if (b && b.from === i) return b.to;
  let j = i; while (j + 1 < m.src.length && !blank(m.src[j + 1]) && !m.kinds[j + 1].match(/heading|list|image/)) j++; return j; }
const endTarget = m => m.src.length - (m.src.length > 1 && m.src.at(-1) === '' ? 1 : 0);
function validListIndent(m, block, line, indent) {
  if (!indent || columns(indent) === 0) return true;
  let p = line - 1; while (p >= m.body && ((p >= block.from && p <= block.to) || blank(m.src[p]))) p--;
  if (p < m.body) return false;
  for (let k = p; k >= m.body && p - k < 5000; k--) {
    if (k >= block.from && k <= block.to) { k = block.from; continue; }
    if (isListStart(m, k) && itemEnd(m, k) >= p) return indentOf(m.src[k]) <= columns(indent);
    if (!blank(m.src[k]) && indentOf(m.src[k]) === 0 && !m.continuations[k]) return false; }
  return false; }
function dropTargets(text, block, m = model(text)) {
  const out = [], seen = new Set(), maxSafe = m.unclosedStart >= 0 && block.from < m.unclosedStart ? m.unclosedStart : Infinity;
  const indentedNonList = block.kind === 'tab' || (block.kind === 'paragraph' && indentOf(m.src[block.from]) > 0);
  const add = (line, indent = null, list = false, ref = null) => {
    if (line > maxSafe || (line > block.from && line <= block.to)) return;
    if (indentedNonList) { let p = line - 1; while (p >= m.body && ((p >= block.from && p <= block.to) || blank(m.src[p]))) p--;
      if (p >= m.body && (isListStart(m, p) || m.continuations[p])) return; }
    if (block.kind === 'list' && indent && !validListIndent(m, block, line, indent)) { indent = ''; list = false; ref = null; }
    const key = line + '|' + indent; if (!seen.has(key)) { seen.add(key); out.push({ line, indent, list, ref }); } };
  const starts = []; for (let i = m.body; i < m.src.length;) { if (blank(m.src[i])) { i++; continue; } starts.push(i); i = topEnd(m, i) + 1; }
  const last = endTarget(m);
  if (block.kind === 'list') {
    for (let i = m.body; i < m.src.length; i++) if (isListStart(m, i)
      && (i < block.from || i > block.to)) { const ind = m.src[i].match(/^[ \t]*/)[0]; add(i, ind, true, i); add(itemEnd(m, i) + 1, ind, true, i); }
    for (const i of starts) if (!isListStart(m, i)) add(i, ''); add(last, '');
  } else { for (const i of starts) add(i); add(last); }
  return out.sort((a, b) => a.line - b.line || columns(a.indent || '') - columns(b.indent || '')); }
function reindent(lines, from, to) {
  return from === to ? lines : lines.map((line, idx) => {
    if (blank(line)) return line; if (line.startsWith(from)) return to + line.slice(from.length);
    if (idx > 0 && columns(to) > columns(from) && indentOf(line) <= columns(from)) return to + '  ' + line.trimStart();
    const lead = line.match(/^[ \t]*/)[0], cols = Math.max(0, columns(lead) - columns(from) + columns(to)), unit = to.includes('\t') || (!to && from.includes('\t')) ? '\t' : ' ';
    return (unit === '\t' ? '\t'.repeat(Math.floor(cols / 4)) + ' '.repeat(cols % 4) : ' '.repeat(cols)) + line.slice(lead.length); }); }
function moveBlock(text, block, target) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n', src = text.replace(/\r\n/g, '\n').split('\n'), { from, to } = block;
  let t = target.line; if (t > from && t <= to) return null;
  let seg = src.slice(from, to + 1); if (block.kind === 'list' && target.indent != null) seg = reindent(seg, block.indent, target.indent);
  if ((t === from || t === to + 1) && seg.every((l, i) => l === src[from + i])) return null;
  const rest = src.slice(0, from).concat(src.slice(to + 1)); if (t > to) t -= seg.length;
  if (from > 0 && from < rest.length && blank(rest[from - 1]) && blank(rest[from]) && !(from === rest.length - 1 && rest[from] === '')) { rest.splice(from, 1); if (t > from) t--; }
  else if (from === 0 && rest.length > 1 && blank(rest[0])) { rest.splice(0, 1); if (t > 0) t--; }
  else if (((from === rest.length - 1 && rest[from] === '') || from === rest.length) && from > 0 && blank(rest[from - 1])) { rest.splice(from - 1, 1); if (t >= from) t--; }
  t = Math.min(t, rest.length);
  const before = t > 0 ? rest[t - 1] : null, after = t < rest.length ? rest[t] : null, nonBlank = s => s != null && !blank(s);
  let head = [], tail = [];
  if (block.kind === 'list' && target.list) {
    const listish = s => nonBlank(s) && (!!listItem(s) || indentOf(s) > 0);
    const loose = (from > 1 && blank(src[from - 1]) && listish(src[from - 2])) || (to + 2 < src.length && blank(src[to + 1]) && listish(src[to + 2]));
    if (loose) { if (nonBlank(before)) head = ['']; if (nonBlank(after)) tail = ['']; }
    else { if (before !== null && blank(before) && nonBlank(after)) tail = [''];
      if (after !== null && blank(after) && nonBlank(before) && !(t === rest.length - 1 && after === '')) head = ['']; }
  } else { if (nonBlank(before)) head = ['']; if (nonBlank(after)) tail = ['']; }
  return { text: rest.slice(0, t).concat(head, seg, tail, rest.slice(t)).join(eol), line: t + head.length, lines: seg.length }; }
function toggleList(text, fromOffset = 0, toOffset = fromOffset, mode = 'bullet') {
  const x = Math.max(0, Math.min(text.length, fromOffset)), y = Math.max(0, Math.min(text.length, toOffset));
  const a = Math.min(x, y), b = Math.max(x, y), data = classify(text), lines = data.lines;
  const lineAtOff = off => { const idx = lines.findIndex(l => off >= l.start && off < l.end); return idx < 0 ? lines.length - 1 : idx; };
  const first = lineAtOff(a); let last = lineAtOff(b); if (b > a && lines[last].start === b && last > first) last--;
  const editable = []; for (let i = first; i <= last; i++) if (!data.yaml[i] && data.fenceOf[i] < 0 && !data.table[i] && !CALLOUT_HEAD_RE.test(lines[i].text)) editable.push(i);
  if (!editable.length) return { text, changes: [], selectFrom: a, selectTo: b };
  const changes = [];
  if (first === last && editable.length === 1 && !lines[first].text.trim()) {
    const l = lines[first], ind = l.text.match(/^[ \t]*/)[0], mark = mode === 'ordered' ? '1. ' : '- ', at = l.start + ind.length;
    changes.push({ from: at, to: at, insert: mark });
  } else {
    const nonBlank = editable.filter(i => lines[i].text.trim().length > 0);
    if (!nonBlank.length) return { text, changes: [], selectFrom: a, selectTo: b };
    if (mode === 'bullet') {
      const isPlainBullet = s => BULLET_PREFIX_RE.test(s) && !TASK_PREFIX_RE.test(s);
      const allBullets = nonBlank.every(i => isPlainBullet(lines[i].text));
      for (const i of nonBlank) {
        const l = lines[i], s = l.text;
        if (allBullets) {
          const m = BULLET_PREFIX_RE.exec(s);
          changes.push({ from: l.start + m[1].length, to: l.start + m[1].length + m[2].length, insert: '' });
        } else {
          const prev = TASK_PREFIX_RE.exec(s) || ORDERED_PREFIX_RE.exec(s) || HEADING_PREFIX_RE.exec(s);
          if (prev) changes.push({ from: l.start + prev[1].length, to: l.start + prev[1].length + prev[2].length, insert: '- ' });
          else if (!BULLET_PREFIX_RE.test(s)) {
            const at = l.start + s.match(/^[ \t]*/)[0].length;
            changes.push({ from: at, to: at, insert: '- ' });
          }
        }
      }
    } else if (nonBlank.every(i => ORDERED_PREFIX_RE.test(lines[i].text))) {
      for (const i of nonBlank) {
        const l = lines[i], m = ORDERED_PREFIX_RE.exec(l.text);
        changes.push({ from: l.start + m[1].length, to: l.start + m[1].length + m[2].length, insert: '' });
      }
    } else {
      const stack = []; let prevIdx = -1;
      for (const i of nonBlank) {
        if (prevIdx >= 0) {
          for (let k = prevIdx + 1; k < i; k++) {
            if (data.yaml[k] || (data.fenceOf[k] >= 0 && !/^[ \t]/.test(lines[data.fenceOf[k]].text))) { stack.length = 0; break; }
          }
        }
        prevIdx = i;
        const l = lines[i], s = l.text, ind = s.match(/^[ \t]*/)[0], col = columns(ind);
        while (stack.length && stack.at(-1).col > col) stack.pop();
        if (stack.length && stack.at(-1).col === col) stack.at(-1).count++; else stack.push({ col, count: 1 });
        const nextMark = `${stack.at(-1).count}. `;
        const prev = TASK_PREFIX_RE.exec(s) || ORDERED_PREFIX_RE.exec(s) || BULLET_PREFIX_RE.exec(s) || HEADING_PREFIX_RE.exec(s);
        const oldMark = prev ? prev[2] : '';
        if (oldMark !== nextMark) { const at = l.start + ind.length; changes.push({ from: at, to: at + oldMark.length, insert: nextMark }); }
      }
    }
  }
  if (!changes.length) return { text, changes: [], selectFrom: a, selectTo: b };
  let out = '', cur = 0;
  for (const c of changes) { out += text.slice(cur, c.from) + c.insert; cur = c.to; }
  out += text.slice(cur);
  const mapOff = off => {
    let d = 0;
    for (const c of changes) {
      if (off < c.from) break;
      if (off <= c.to) return c.from + d + c.insert.length;
      d += c.insert.length - (c.to - c.from);
    }
    return off + d;
  };
  if (a === b && first === last && !lines[first].text.trim()) {
    const p = changes[0].from + changes[0].insert.length;
    return { text: out, changes, selectFrom: p, selectTo: p };
  }
  return { text: out, changes, selectFrom: mapOff(a), selectTo: mapOff(b) };
}
const toggleBulletList = (text, fromOffset = 0, toOffset = fromOffset) => toggleList(text, fromOffset, toOffset, 'bullet');
const toggleOrderedList = (text, fromOffset = 0, toOffset = fromOffset) => toggleList(text, fromOffset, toOffset, 'ordered');
const NON_PROSE_FLAGS = F_TABLE | F_OPAQUE | F_QBLANK | F_INDENT | F_YAML | F_COMMENT | F_TABROW;
const isPlainProseLine = (m, idx) => idx >= 0 && idx < m.lineCount && m.kindAt(idx) === 'prose'
  && (m.flagAt(idx) & (NON_PROSE_FLAGS | F_QUOTE | F_CONT)) === 0
  && m.fenceAt(idx) < 0 && indentOf(m.textAt(idx)) < 4;
const hasUnbalancedInlineHtml = s => {
  if (!/<\/?(?:span|mark|u)\b/i.test(s)) return false;
  const stack = [];
  for (const m of s.matchAll(/<(\/?)(span|mark|u)\b[^>]*>/gi)) {
    const tag = m[2].toLowerCase();
    if (!m[1]) stack.push(tag);
    else if (stack.pop() !== tag) return true;
  }
  return stack.length > 0;
};
const isLazyTopProseLine = (m, idx) => {
  if (idx < 0 || idx >= m.lineCount || m.fenceAt(idx) >= 0) return false;
  const f = m.flagAt(idx);
  if ((f & NON_PROSE_FLAGS) !== 0) return false;
  const s = m.textAt(idx);
  if (!s.trim() || indentOf(s) !== 0) return false;
  if (!(f & F_CONT) && !((f & F_QUOTE) && !/^\s*>/.test(s))) return false;
  if (/^\s*!\[/.test(s) || HR.test(s) || isBlockHtmlStart(s) || listItem(s) || /\[[^\]]*$/.test(s)
    || /^ {0,3}#{1,6}(?:\s|$)/.test(s) || /^\s*\[[^\]]+\]:/.test(s) || hasUnbalancedInlineHtml(s)) return false;
  return true;
};
const isSmartProseLine = (m, idx) => isPlainProseLine(m, idx) || isLazyTopProseLine(m, idx);
function smartParagraphEnterEdit(doc, m, from, to, getSpans = null) {
  if (from > to) [from, to] = [to, from];
  const lineA = doc.lineAt(from), lineB = doc.lineAt(to);
  if (lineA.number !== lineB.number) return null;
  const idx = lineA.number - 1;
  if (!isSmartProseLine(m, idx)) return null;
  const before = lineA.text.slice(0, from - lineA.from);
  if (!before.trim() || isHardBreakLine(before)) return null;
  let insFrom = from, insTo = to;
  if (getSpans && /<(?:span|mark|u)\b/i.test(lineA.text)) {
    for (const sp of getSpans(lineA.text, lineA.from)) {
      if (from === to && from === sp.openTo && sp.from === lineA.from) return null;
      if (from === to && from === sp.closeFrom && sp.to === lineA.to) { insFrom = insTo = sp.to; continue; }
      if ((from > sp.from && from < sp.to) || (to > sp.from && to < sp.to)) return null;
    }
  }
  return { from: insFrom, to: insTo, insert: '\n\n', anchor: insFrom + 2 };
}
function smartParagraphBackspaceEdit(doc, m, from, to) {
  if (from !== to) return null;
  const cur = doc.lineAt(from), idx = cur.number - 1;
  if (from !== cur.from || idx < 2) return null;
  if (doc.line(idx).text !== '' || m.kindAt(idx - 1) !== 'blank' || (m.flagAt(idx - 1) & (F_INDENT | F_QUOTE)) !== 0) return null;
  if (!isSmartProseLine(m, idx - 2)) return null;
  const formA = cur.text === '' && (idx === doc.lines - 1 || m.kindAt(idx + 1) === 'blank');
  const formB = isPlainProseLine(m, idx);
  if (!formA && !formB) return null;
  const prevProse = doc.line(idx - 1);
  return { from: prevProse.to, to: cur.from, insert: '', anchor: prevProse.to };
}
export {
  HR, linesOf, escaped, hasPipe, splitPipes, isTableRule, columns, listItem, classify, docModelField,
  F_TABLE, F_OPAQUE, F_QUOTE, F_QBLANK, F_CONT, F_INDENT, F_YAML, F_COMMENT, F_TABROW,
  computeTabRows, materializeModel, isHardBreakLine, isPaintedLine, localExtraBlank, localPaintGap, blankSpacing, paintedGaps,
  tabKnowledgeKeys, formatNote, scanImages, isExcalidraw, isImageTarget, relativeTarget, imageDimensions,
  resizedToken, sameDocumentPatch, dragSize, tableCellRange, cleanTarget, model, blockAt, dropTargets,
  moveBlock, endTarget, itemEnd, toggleBulletList, toggleOrderedList, isPlainProseLine,
  smartParagraphEnterEdit, smartParagraphBackspaceEdit,
  TASK_PREFIX_RE, BULLET_PREFIX_RE, ORDERED_PREFIX_RE, HEADING_PREFIX_RE, CALLOUT_HEAD_RE, parseLineStructure,
};
