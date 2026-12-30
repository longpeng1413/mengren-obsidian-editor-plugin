import {
  classify, escaped, isTableRule, toggleBulletList, toggleOrderedList,
  TASK_PREFIX_RE, BULLET_PREFIX_RE, ORDERED_PREFIX_RE, HEADING_PREFIX_RE, CALLOUT_HEAD_RE, parseLineStructure,
} from './doc-model.mjs';
import { collectLineSpans, textPrefix } from './text-style.mjs';

const eolOf = text => (/\r\n/.test(text) ? '\r\n' : '\n');
const clampBounds = (text, fromOffset, toOffset) => {
  const x = Math.max(0, Math.min(text.length, fromOffset));
  const y = Math.max(0, Math.min(text.length, toOffset));
  return x <= y ? [x, y] : [y, x];
};
const safeCaret = (text, off, lineEnd) => {
  const p = Math.min(off, lineEnd);
  return p > 0 && p < text.length && /[\uD800-\uDBFF]/.test(text[p - 1]) && /[\uDC00-\uDFFF]/.test(text[p]) ? p - 1 : p;
};
const noOp = (text, a, b) => ({ text, changes: [], selectFrom: a, selectTo: b });
function lineBounds(lines, a, b) {
  const lineAt = off => { const idx = lines.findIndex(l => off >= l.start && off < l.end); return idx < 0 ? lines.length - 1 : idx; };
  const first = lineAt(a);
  let last = lineAt(b);
  if (b > a && lines[last].start === b && last > first) last--;
  return [first, last];
}
function applyChanges(text, changes, a, b, overrideSel = null) {
  if (!changes.length) return noOp(text, a, b);
  let out = '', cur = 0;
  for (const c of changes) { out += text.slice(cur, c.from) + c.insert; cur = c.to; }
  out += text.slice(cur);
  if (overrideSel) return { text: out, changes, selectFrom: overrideSel[0], selectTo: overrideSel[1] };
  const mapOff = off => {
    let d = 0;
    for (const c of changes) {
      if (off < c.from) break;
      if (off <= c.to) return c.from + d + c.insert.length;
      d += c.insert.length - (c.to - c.from);
    }
    return off + d;
  };
  return { text: out, changes, selectFrom: mapOff(a), selectTo: mapOff(b) };
}
function toggleParagraph(text, fromOffset = 0, toOffset = fromOffset) {
  const [a, b] = clampBounds(text, fromOffset, toOffset), data = classify(text), lines = data.lines;
  const [first, last] = lineBounds(lines, a, b), changes = [];
  for (let i = first; i <= last; i++) {
    const l = lines[i], s = l.text;
    if (!s.trim() || data.yaml[i] || data.fenceOf[i] >= 0 || data.table[i] || CALLOUT_HEAD_RE.test(s)) continue;
    const p = parseLineStructure(s);
    if (p.contentStart > p.indent.length) changes.push({ from: l.start + p.indent.length, to: l.start + p.contentStart, insert: '' });
  }
  return applyChanges(text, changes, a, b);
}
function toggleHeading(text, fromOffset = 0, toOffset = fromOffset, level = 1) {
  const lvl = Math.max(1, Math.min(6, Math.floor(level) || 1)), want = '#'.repeat(lvl) + ' ';
  const [a, b] = clampBounds(text, fromOffset, toOffset), data = classify(text), lines = data.lines;
  const [first, last] = lineBounds(lines, a, b), editable = [];
  for (let i = first; i <= last; i++) if (!data.yaml[i] && data.fenceOf[i] < 0 && !data.table[i] && !CALLOUT_HEAD_RE.test(lines[i].text)) editable.push(i);
  if (!editable.length) return noOp(text, a, b);
  if (first === last && editable.length === 1) {
    const l = lines[first], p = parseLineStructure(l.text);
    if (!p.content.trim() && p.kind === 'prose') {
      const at = l.start + p.contentStart;
      return applyChanges(text, [{ from: at, to: at, insert: want }], a, b, [at + want.length, at + want.length]);
    }
  }
  const nonBlank = editable.filter(i => lines[i].text.trim().length > 0);
  if (!nonBlank.length) return noOp(text, a, b);
  const parsed = nonBlank.map(i => [i, parseLineStructure(lines[i].text)]);
  const allSame = parsed.every(([, p]) => p.kind === 'heading' && p.headingLevel === lvl);
  const changes = [];
  for (const [i, p] of parsed) {
    const l = lines[i], from = l.start + p.markerStart, to = l.start + p.contentStart;
    if (allSame) changes.push({ from, to, insert: '' });
    else if (p.marker !== want) changes.push({ from, to, insert: want });
  }
  return applyChanges(text, changes, a, b);
}
function toggleTaskList(text, fromOffset = 0, toOffset = fromOffset) {
  const [a, b] = clampBounds(text, fromOffset, toOffset), data = classify(text), lines = data.lines;
  const [first, last] = lineBounds(lines, a, b), editable = [];
  for (let i = first; i <= last; i++) if (!data.yaml[i] && data.fenceOf[i] < 0 && !data.table[i] && !CALLOUT_HEAD_RE.test(lines[i].text)) editable.push(i);
  if (!editable.length) return noOp(text, a, b);
  if (first === last && editable.length === 1 && !lines[first].text.trim()) {
    const l = lines[first], ind = l.text.match(/^[ \t]*/)[0], at = l.start + ind.length;
    return applyChanges(text, [{ from: at, to: at, insert: '- [ ] ' }], a, b, [at + 6, at + 6]);
  }
  const nonBlank = editable.filter(i => lines[i].text.trim().length > 0);
  if (!nonBlank.length) return noOp(text, a, b);
  const allTasks = nonBlank.every(i => TASK_PREFIX_RE.test(lines[i].text)), changes = [];
  for (const i of nonBlank) {
    const l = lines[i], s = l.text;
    if (allTasks) {
      const m = TASK_PREFIX_RE.exec(s);
      changes.push({ from: l.start + m[1].length, to: l.start + m[1].length + m[2].length, insert: '' });
    } else if (!TASK_PREFIX_RE.test(s)) {
      const prev = ORDERED_PREFIX_RE.exec(s) || BULLET_PREFIX_RE.exec(s) || HEADING_PREFIX_RE.exec(s);
      if (prev) changes.push({ from: l.start + prev[1].length, to: l.start + prev[1].length + prev[2].length, insert: '- [ ] ' });
      else { const at = l.start + s.match(/^[ \t]*/)[0].length; changes.push({ from: at, to: at, insert: '- [ ] ' }); }
    }
  }
  return applyChanges(text, changes, a, b);
}
function toggleQuote(text, fromOffset = 0, toOffset = fromOffset) {
  const [a, b] = clampBounds(text, fromOffset, toOffset), data = classify(text), lines = data.lines;
  const [first, last] = lineBounds(lines, a, b), editable = [];
  for (let i = first; i <= last; i++) if (!data.yaml[i] && data.fenceOf[i] < 0) editable.push(i);
  if (!editable.length) return noOp(text, a, b);
  if (first === last && editable.length === 1 && !lines[first].text.trim()) {
    const l = lines[first], ind = l.text.match(/^[ \t]*/)[0], at = l.start + ind.length;
    return applyChanges(text, [{ from: at, to: at, insert: '> ' }], a, b, [at + 2, at + 2]);
  }
  const nonBlank = editable.filter(i => lines[i].text.trim().length > 0);
  if (!nonBlank.length) return noOp(text, a, b);
  const allQuoted = nonBlank.every(i => /^[ \t]*>/.test(lines[i].text)), changes = [];
  if (allQuoted) {
    for (const i of editable) {
      const l = lines[i], s = l.text, m = /^([ \t]*)(>[ \t]?)/.exec(s);
      if (!m) continue;
      if (s.slice(m[0].length) === '') changes.push({ from: l.start, to: l.start + s.length, insert: '' });
      else changes.push({ from: l.start + m[1].length, to: l.start + m[1].length + m[2].length, insert: '' });
    }
  } else {
    for (const i of editable) {
      const l = lines[i], s = l.text;
      if (!s.trim()) changes.push({ from: l.start, to: l.start + s.length, insert: '>' });
      else changes.push({ from: l.start, to: l.start, insert: '> ' });
    }
  }
  return applyChanges(text, changes, a, b);
}
function insertCallout(text, fromOffset = 0, toOffset = fromOffset, type = 'note') {
  const [a, b] = clampBounds(text, fromOffset, toOffset), data = classify(text), lines = data.lines, eol = eolOf(text);
  const [first, last] = lineBounds(lines, a, b), editable = [];
  for (let i = first; i <= last; i++) if (!data.yaml[i] && data.fenceOf[i] < 0) editable.push(i);
  if (!editable.length) return noOp(text, a, b);
  const isQuoteLine = i => i >= 0 && i < lines.length && !data.yaml[i] && data.fenceOf[i] < 0 && /^[ \t]*>/.test(lines[i].text);
  if (editable.every(isQuoteLine)) {
    let top = editable[0], bot = editable.at(-1);
    while (top > 0 && isQuoteLine(top - 1)) top--;
    while (bot + 1 < lines.length && isQuoteLine(bot + 1)) bot++;
    if (CALLOUT_HEAD_RE.test(lines[top].text)) {
      const start = lines[top].start, end = lines[bot].start + lines[bot].text.length;
      const body = top === bot ? '' : lines.slice(top + 1, bot + 1).map(l => {
        const s = l.text.replace(/^[ \t]*>[ \t]?/, '');
        return s.trim() ? s : '';
      }).join(eol);
      const sel = a === b ? [start + body.length, start + body.length] : [start, start + body.length];
      return applyChanges(text, [{ from: start, to: end, insert: body }], a, b, sel);
    }
  }
  if (first === last && editable.length === 1 && !lines[first].text.trim()) {
    const l = lines[first], ins = `> [!${type}]${eol}> `;
    return applyChanges(text, [{ from: l.start, to: l.start + l.text.length, insert: ins }], a, b, [l.start + ins.length, l.start + ins.length]);
  }
  const eFirst = editable[0], eLast = editable.at(-1), start = lines[eFirst].start, end = lines[eLast].start + lines[eLast].text.length;
  const head = `> [!${type}]`;
  const body = lines.slice(eFirst, eLast + 1).map(l => (l.text.trim() ? `> ${l.text}` : '>'));
  const ins = [head, ...body].join(eol), firstLead = lines[eFirst].text.trim() ? 2 : 1;
  const selFrom = start + head.length + eol.length + firstLead, selTo = start + ins.length;
  return applyChanges(text, [{ from: start, to: end, insert: ins }], a, b, a === b ? [selTo, selTo] : [selFrom, selTo]);
}
function toggleCodeBlock(text, fromOffset = 0, toOffset = fromOffset) {
  const [a, b] = clampBounds(text, fromOffset, toOffset), data = classify(text), lines = data.lines, eol = eolOf(text);
  const [first, last] = lineBounds(lines, a, b);
  const f0 = data.fenceOf[first], f1 = data.fenceOf[last];
  if (f0 >= 0 && f0 === f1) {
    let fEnd = f0;
    while (fEnd + 1 < lines.length && data.fenceOf[fEnd + 1] === f0) fEnd++;
    const openM = /^\s*(`{3,}|~{3,})/.exec(lines[f0].text);
    const closed = openM && fEnd > f0 && new RegExp('^\\s*' + openM[1][0] + '{' + openM[1].length + ',}\\s*$').test(lines[fEnd].text);
    if (!closed) return noOp(text, a, b);
    const start = lines[f0].start, end = lines[fEnd].start + lines[fEnd].text.length;
    const inner = lines.slice(f0 + 1, fEnd).map(l => l.text).join(eol);
    const sel = a === b ? [start + inner.length, start + inner.length] : [start, start + inner.length];
    return applyChanges(text, [{ from: start, to: end, insert: inner }], a, b, sel);
  }
  const editable = [];
  for (let i = first; i <= last; i++) if (!data.yaml[i] && data.fenceOf[i] < 0) editable.push(i);
  if (!editable.length) return noOp(text, a, b);
  const eFirst = editable[0], eLast = editable.at(-1), start = lines[eFirst].start, end = lines[eLast].start + lines[eLast].text.length;
  const lead = eFirst > 0 && lines[eFirst - 1].text.trim() ? eol : '';
  const trail = eLast + 1 < lines.length && lines[eLast + 1].text.trim() ? eol : '';
  if (eFirst === eLast && !lines[eFirst].text.trim()) {
    const ins = `${lead}\`\`\`${eol}${eol}\`\`\`${trail}`;
    const caret = start + lead.length + 3 + eol.length;
    return applyChanges(text, [{ from: start, to: end, insert: ins }], a, b, [caret, caret]);
  }
  const body = lines.slice(eFirst, eLast + 1).map(l => l.text).join(eol);
  let maxTicks = 0;
  for (const m of body.matchAll(/`+/g)) if (m[0].length > maxTicks) maxTicks = m[0].length;
  const fence = '`'.repeat(Math.max(3, maxTicks + 1));
  const ins = `${lead}${fence}${eol}${body}${eol}${fence}${trail}`;
  const selFrom = start + lead.length + fence.length + eol.length, selTo = selFrom + body.length;
  return applyChanges(text, [{ from: start, to: end, insert: ins }], a, b, [selFrom, selTo]);
}
function insertHorizontalRule(text, fromOffset = 0, toOffset = fromOffset) {
  const [a, b] = clampBounds(text, fromOffset, toOffset), data = classify(text), lines = data.lines, eol = eolOf(text);
  const [first, last] = lineBounds(lines, a, b);
  if (data.yaml[first] || data.yaml[last] || data.fenceOf[first] >= 0 || data.fenceOf[last] >= 0 || data.table[first] || data.table[last]) return noOp(text, a, b);
  const i = last, l = lines[i], prevNonBlank = i > 0 && lines[i - 1].text.trim().length > 0;
  const nextNonBlank = i + 1 < lines.length && lines[i + 1].text.trim().length > 0;
  if (!l.text.trim()) {
    const lead = prevNonBlank ? eol : '', trail = nextNonBlank ? eol : '';
    const ins = `${lead}---${trail}`, caret = l.start + lead.length + 3;
    return applyChanges(text, [{ from: l.start, to: l.start + l.text.length, insert: ins }], a, b, [caret, caret]);
  }
  const at = l.start + l.text.length;
  if (nextNonBlank) {
    const ins = `${eol}${eol}---${eol}`, caret = at + eol.length * 2 + 3;
    return applyChanges(text, [{ from: at, to: at, insert: ins }], a, b, [caret, caret]);
  }
  if (i + 1 < lines.length) {
    const ins = `${eol}${eol}---`, caret = at + ins.length + l.eol.length;
    return applyChanges(text, [{ from: at, to: at, insert: ins }], a, b, [caret, caret]);
  }
  const ins = `${eol}${eol}---${eol}${eol}`;
  return applyChanges(text, [{ from: at, to: at, insert: ins }], a, b, [at + ins.length, at + ins.length]);
}
function insertTable(text, fromOffset = 0, toOffset = fromOffset, rows = 3, cols = 3) {
  const [a, b] = clampBounds(text, fromOffset, toOffset), data = classify(text), lines = data.lines, eol = eolOf(text);
  const [first, last] = lineBounds(lines, a, b);
  if (data.yaml[first] || data.yaml[last] || data.fenceOf[first] >= 0 || data.fenceOf[last] >= 0 || data.table[first] || data.table[last]) return noOp(text, a, b);
  const c = Math.max(1, Math.min(10, Math.floor(cols) || 3)), dataRows = Math.max(1, Math.min(20, (Math.floor(rows) || 3) - 1));
  const head = '| ' + Array.from({ length: c }, (_, k) => `列${k + 1}`).join(' | ') + ' |';
  const rule = '| ' + Array.from({ length: c }, () => '---').join(' | ') + ' |';
  const blankRow = '| ' + Array.from({ length: c }, () => '').join(' | ') + ' |';
  const table = [head, rule, ...Array.from({ length: dataRows }, () => blankRow)].join(eol);
  const i = last, l = lines[i], prevNonBlank = i > 0 && lines[i - 1].text.trim().length > 0;
  const nextNonBlank = i + 1 < lines.length && lines[i + 1].text.trim().length > 0;
  if (!l.text.trim()) {
    const lead = prevNonBlank ? eol : '', trail = nextNonBlank ? eol : '';
    const ins = `${lead}${table}${trail}`, selFrom = l.start + lead.length + 2;
    return applyChanges(text, [{ from: l.start, to: l.start + l.text.length, insert: ins }], a, b, [selFrom, selFrom + 2]);
  }
  const at = l.start + l.text.length, lead = `${eol}${eol}`, trail = nextNonBlank ? eol : '';
  const ins = `${lead}${table}${trail}`, selFrom = at + lead.length + 2;
  return applyChanges(text, [{ from: at, to: at, insert: ins }], a, b, [selFrom, selFrom + 2]);
}
const isInlineGuardedLine = (data, i) => {
  const s = data.lines[i].text;
  if (data.yaml[i] || data.fenceOf[i] >= 0 || data.indentedCode[i] || data.opaque[i]) return true;
  if (data.table[i] && isTableRule(s.replace(/^\s*(?:>\s*)+/, ''))) return true;
  return data.kinds[i] === 'protected' && !data.quotes[i] && !data.continuations[i] && !/^\s*<(?:span|mark|u)\b/i.test(s);
};
function insideHtmlTag(lineText, lineFrom, off) {
  for (const m of lineText.matchAll(/<\/?[A-Za-z][^<>\n]*>/g)) {
    const f = lineFrom + m.index, t = f + m[0].length;
    if (off > f && off < t) return true;
  }
  return false;
}
function safeInlineSegments(lineText, lineFrom, sA, sB, allowWholeSpan) {
  const spans = collectLineSpans(lineText, lineFrom), holes = [];
  for (const sp of spans) {
    if (sp.to <= sA || sp.from >= sB) continue;
    if (allowWholeSpan && sA <= sp.from && sB >= sp.to) continue;
    holes.push([sp.from, sp.openTo], [sp.closeFrom, sp.to]);
  }
  for (const m of lineText.matchAll(/<\/?[A-Za-z][^<>\n]*>/g)) {
    const f = lineFrom + m.index, t = f + m[0].length;
    if (t <= sA || f >= sB) continue;
    if (allowWholeSpan && spans.some(sp => sA <= sp.from && sB >= sp.to && f >= sp.from && t <= sp.to)) continue;
    holes.push([f, t]);
  }
  if (!holes.length) return [[sA, sB]];
  holes.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const segs = [];
  let cur = sA;
  for (const [hf, ht] of holes) {
    if (hf > cur) segs.push([cur, Math.min(hf, sB)]);
    if (ht > cur) cur = ht;
    if (cur >= sB) break;
  }
  if (cur < sB) segs.push([cur, sB]);
  return segs.filter(([x, y]) => y > x && lineText.slice(x - lineFrom, y - lineFrom).trim().length > 0);
}
function collectInlineSegments(text, data, a, b, allowWholeSpan) {
  const lines = data.lines, [first, last] = lineBounds(lines, a, b), segs = [];
  for (let i = first; i <= last; i++) {
    const l = lines[i];
    if (!l.text.trim() || isInlineGuardedLine(data, i)) continue;
    const lineMin = l.start + textPrefix(l.text).length, lineMax = l.start + l.text.length;
    const sA = Math.max(lineMin, a), sB = Math.min(lineMax, b);
    if (sA >= sB) continue;
    const cells = [];
    if (data.table[i]) {
      let cStart = sA;
      for (let k = sA; k < sB; k++) if (text[k] === '|' && !escaped(text, k)) { cells.push([cStart, k]); cStart = k + 1; }
      cells.push([cStart, sB]);
    } else cells.push([sA, sB]);
    for (let [ca, cb] of cells) {
      if (data.table[i]) {
        while (ca < cb && /[ \t]/.test(text[ca])) ca++;
        while (cb > ca && /[ \t]/.test(text[cb - 1])) cb--;
      }
      if (ca >= cb || !text.slice(ca, cb).trim()) continue;
      for (const [p, q] of safeInlineSegments(l.text, l.start, ca, cb, allowWholeSpan)) {
        segs.push({ from: p, to: q, lineMin, lineMax });
      }
    }
  }
  return segs;
}
function unwrapCodeSpan(s) {
  const m = /^(`+)([\s\S]*?)\1$/.exec(s);
  if (!m) return null;
  const delim = m[1], inner = m[2];
  let i = delim.length;
  while (i < s.length - delim.length) {
    if (s[i] === '`') {
      let k = i; while (s[k] === '`') k++;
      if (k - i === delim.length) return null;
      i = k;
    } else i++;
  }
  if (inner.length >= 2 && inner.startsWith(' ') && inner.endsWith(' ') && inner.trim().length > 0) return inner.slice(1, -1);
  return inner;
}
function wrapCodeSpan(s) {
  let maxTicks = 0;
  for (const m of s.matchAll(/`+/g)) if (m[0].length > maxTicks) maxTicks = m[0].length;
  const delim = '`'.repeat(maxTicks + 1);
  const pad = s.startsWith('`') || s.endsWith('`') || (s.startsWith(' ') && s.endsWith(' ') && s.trim().length > 0) ? ' ' : '';
  return `${delim}${pad}${s}${pad}${delim}`;
}
function outerCodeMatch(text, seg) {
  let p = seg.from, q = seg.to;
  if (p > seg.lineMin && q < seg.lineMax && text[p - 1] === ' ' && text[q] === ' ') {
    let lp = p - 1, rq = q + 1;
    while (lp > seg.lineMin && text[lp - 1] === '`') lp--;
    while (rq < seg.lineMax && text[rq] === '`') rq++;
    const nL = p - 1 - lp, nR = rq - (q + 1);
    if (nL > 0 && nL === nR && unwrapCodeSpan(text.slice(lp, rq)) !== null) return { from: lp, to: rq, inner: text.slice(p, q) };
  }
  let lp = p, rq = q;
  while (lp > seg.lineMin && text[lp - 1] === '`') lp--;
  while (rq < seg.lineMax && text[rq] === '`') rq++;
  const nL = p - lp, nR = rq - q;
  if (nL > 0 && nL === nR && unwrapCodeSpan(text.slice(lp, rq)) !== null) return { from: lp, to: rq, inner: unwrapCodeSpan(text.slice(lp, rq)) };
  return null;
}
function finishInlineToggle(text, a, b, info) {
  const allWrapped = info.every(x => x.wrapped);
  const changes = info.filter(x => allWrapped || !x.wrapped).map(x => ({ from: x.from, to: x.to, insert: x.insert }));
  const res = applyChanges(text, changes, a, b);
  if (info.length === 1) {
    const ch = changes[0];
    return { ...res, selectFrom: ch.from, selectTo: ch.from + ch.insert.length };
  }
  const firstFrom = changes[0].from, lastCh = changes.at(-1);
  let delta = 0;
  for (const c of changes) delta += c.insert.length - (c.to - c.from);
  return { ...res, selectFrom: Math.min(a, firstFrom), selectTo: Math.max(b, lastCh.to) + delta };
}
function toggleInlineCode(text, fromOffset = 0, toOffset = fromOffset) {
  const [a, b] = clampBounds(text, fromOffset, toOffset), data = classify(text), lines = data.lines;
  if (a === b) {
    const [i] = lineBounds(lines, a, b), l = lines[i], at = safeCaret(text, a, l.start + l.text.length);
    if (isInlineGuardedLine(data, i) || insideHtmlTag(l.text, l.start, at)) return noOp(text, a, b);
    if (at > l.start && at < l.start + l.text.length && text[at - 1] === '`' && text[at] === '`') {
      return applyChanges(text, [{ from: at - 1, to: at + 1, insert: '' }], at, at, [at - 1, at - 1]);
    }
    return applyChanges(text, [{ from: at, to: at, insert: '``' }], at, at, [at + 1, at + 1]);
  }
  const segs = collectInlineSegments(text, data, a, b, false);
  if (!segs.length) return noOp(text, a, b);
  const info = segs.map(seg => {
    const raw = text.slice(seg.from, seg.to), inner = unwrapCodeSpan(raw);
    if (inner !== null) return { seg, wrapped: true, from: seg.from, to: seg.to, insert: inner };
    const outer = outerCodeMatch(text, seg);
    if (outer) return { seg, wrapped: true, from: outer.from, to: outer.to, insert: outer.inner };
    return { seg, wrapped: false, from: seg.from, to: seg.to, insert: wrapCodeSpan(raw) };
  });
  return finishInlineToggle(text, a, b, info);
}
function unwrapStrike(s) {
  if (!s.startsWith('~~') || !s.endsWith('~~') || s.length < 4) return null;
  const inner = s.slice(2, -2);
  let i = 0;
  while (i < inner.length) {
    if (inner[i] === '`') {
      let n = 1; while (inner[i + n] === '`') n++;
      const e = inner.indexOf('`'.repeat(n), i + n);
      i = e >= 0 ? e + n : i + n; continue;
    }
    if (inner.startsWith('~~', i)) return null;
    i++;
  }
  return inner;
}
function toggleStrikethrough(text, fromOffset = 0, toOffset = fromOffset) {
  const [a, b] = clampBounds(text, fromOffset, toOffset), data = classify(text), lines = data.lines;
  if (a === b) {
    const [i] = lineBounds(lines, a, b), l = lines[i], at = safeCaret(text, a, l.start + l.text.length);
    const isExactEmptyStrike = at >= l.start + 2 && at + 2 <= l.start + l.text.length
      && text.slice(at - 2, at + 2) === '~~~~'
      && (at - 3 < l.start || text[at - 3] !== '~')
      && (at + 2 >= l.start + l.text.length || text[at + 2] !== '~');
    const isSelfUnclosedTilde = data.fenceOf[i] === i && data.unclosedStart === i && !data.yaml[i] && !data.indentedCode[i];
    if (isExactEmptyStrike && (!isInlineGuardedLine(data, i) || isSelfUnclosedTilde) && !insideHtmlTag(l.text, l.start, at)) {
      return applyChanges(text, [{ from: at - 2, to: at + 2, insert: '' }], at, at, [at - 2, at - 2]);
    }
    if (isInlineGuardedLine(data, i) || insideHtmlTag(l.text, l.start, at)) return noOp(text, a, b);
    return applyChanges(text, [{ from: at, to: at, insert: '~~~~' }], at, at, [at + 2, at + 2]);
  }
  const segs = collectInlineSegments(text, data, a, b, true);
  if (!segs.length) return noOp(text, a, b);
  const info = segs.map(seg => {
    const raw = text.slice(seg.from, seg.to), inner = unwrapStrike(raw);
    if (inner !== null) return { seg, wrapped: true, from: seg.from, to: seg.to, insert: inner };
    if (seg.from - 2 >= seg.lineMin && seg.to + 2 <= seg.lineMax && text.slice(seg.from - 2, seg.from) === '~~' && text.slice(seg.to, seg.to + 2) === '~~') {
      return { seg, wrapped: true, from: seg.from - 2, to: seg.to + 2, insert: raw };
    }
    return { seg, wrapped: false, from: seg.from, to: seg.to, insert: `~~${raw}~~` };
  });
  return finishInlineToggle(text, a, b, info);
}

const EDIT_COMMANDS = [
  { id: 'toggle-paragraph', name: '转为普通正文', hotkeys: [{ modifiers: ['Mod', 'Alt'], key: '0' }], userEvent: 'input.block', run: toggleParagraph },
  { id: 'toggle-heading-1', name: '切换 1 级标题', hotkeys: [{ modifiers: ['Mod', 'Alt'], key: '1' }], userEvent: 'input.block', run: (t, f, to) => toggleHeading(t, f, to, 1) },
  { id: 'toggle-heading-2', name: '切换 2 级标题', hotkeys: [{ modifiers: ['Mod', 'Alt'], key: '2' }], userEvent: 'input.block', run: (t, f, to) => toggleHeading(t, f, to, 2) },
  { id: 'toggle-heading-3', name: '切换 3 级标题', hotkeys: [{ modifiers: ['Mod', 'Alt'], key: '3' }], userEvent: 'input.block', run: (t, f, to) => toggleHeading(t, f, to, 3) },
  { id: 'toggle-heading-4', name: '切换 4 级标题', hotkeys: [{ modifiers: ['Mod', 'Alt'], key: '4' }], userEvent: 'input.block', run: (t, f, to) => toggleHeading(t, f, to, 4) },
  { id: 'toggle-heading-5', name: '切换 5 级标题', hotkeys: [{ modifiers: ['Mod', 'Alt'], key: '5' }], userEvent: 'input.block', run: (t, f, to) => toggleHeading(t, f, to, 5) },
  { id: 'toggle-heading-6', name: '切换 6 级标题', hotkeys: [{ modifiers: ['Mod', 'Alt'], key: '6' }], userEvent: 'input.block', run: (t, f, to) => toggleHeading(t, f, to, 6) },
  { id: 'toggle-bullet-list', name: '切换无序列表', hotkeys: [{ modifiers: ['Mod', 'Shift'], key: '8' }], userEvent: 'input.list', run: toggleBulletList },
  { id: 'toggle-ordered-list', name: '切换有序列表', hotkeys: [{ modifiers: ['Mod', 'Shift'], key: '7' }], userEvent: 'input.list', run: toggleOrderedList },
  { id: 'toggle-task-list', name: '切换待办清单', hotkeys: [{ modifiers: ['Mod', 'Shift'], key: '9' }], userEvent: 'input.list', run: toggleTaskList },
  { id: 'toggle-quote', name: '切换引用块', hotkeys: [{ modifiers: ['Mod', 'Shift'], key: '.' }], userEvent: 'input.block', run: toggleQuote },
  { id: 'insert-callout', name: '插入 / 切换提示框（Callout）', hotkeys: [{ modifiers: ['Mod', 'Alt'], key: 'Q' }], userEvent: 'input.block', run: insertCallout },
  { id: 'toggle-code-block', name: '切换围栏代码块', hotkeys: [{ modifiers: ['Mod', 'Alt'], key: 'C' }], userEvent: 'input.block', run: toggleCodeBlock },
  { id: 'insert-hr', name: '插入水平分割线', hotkeys: [{ modifiers: ['Mod', 'Alt'], key: '-' }], userEvent: 'input.block', run: insertHorizontalRule },
  { id: 'insert-table', name: '插入 3×3 表格', hotkeys: [{ modifiers: ['Mod', 'Alt'], key: 'T' }], userEvent: 'input.block', run: insertTable },
  { id: 'toggle-inline-code', name: '切换行内代码', hotkeys: [{ modifiers: ['Mod', 'Alt'], key: '`' }], userEvent: 'input.style', run: toggleInlineCode },
  { id: 'toggle-strikethrough', name: '切换删除线', hotkeys: [{ modifiers: ['Mod', 'Shift'], key: 'X' }], userEvent: 'input.style', run: toggleStrikethrough },
];

export {
  toggleParagraph, toggleHeading, toggleTaskList, toggleQuote, insertCallout,
  toggleCodeBlock, insertHorizontalRule, insertTable, toggleInlineCode, toggleStrikethrough,
  EDIT_COMMANDS,
};
