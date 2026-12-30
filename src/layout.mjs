import { ViewPlugin, Decoration, keymap } from '@codemirror/view'; import { RangeSetBuilder, EditorState, Prec } from '@codemirror/state'; import { editorInfoField } from 'obsidian'; import {
  classify, blankSpacing, docModelField, tabKnowledgeKeys, localExtraBlank, localPaintGap,
  isHardBreakLine, smartParagraphEnterEdit, smartParagraphBackspaceEdit,
  F_QUOTE, F_QBLANK, F_CONT, F_INDENT, F_TABROW, } from './doc-model.mjs'; import { isLivePreview, collectLineSpans } from './text-style.mjs'; import { HIGHLIGHTS } from './speech.mjs'; function layoutExtension(plugin) {
  const runSmart = (view, fn, userEvent) => {
    if (!plugin.settings.smartParagraphEnter || !isLivePreview(view.state, editorInfoField)
      || view.state.facet(EditorState.readOnly) || view.composing || view.compositionStarted
      || view.state.selection.ranges.length !== 1) return false;
    const m = view.state.field(docModelField, false);
    if (!m) return false;
    const sel = view.state.selection.main, edit = fn(view.state.doc, m, sel.from, sel.to);
    if (!edit) return false;
    view.dispatch({ changes: { from: edit.from, to: edit.to, insert: edit.insert }, selection: { anchor: edit.anchor }, scrollIntoView: true, userEvent });
    return true;
  };
  return [ViewPlugin.fromClass(class {
    constructor(view) { this.view = view; plugin.cmViews.add(view); plugin.bindDocument(view.dom.ownerDocument); this.decorations = this.build(); }
    update(u) { if (u.docChanged || u.viewportChanged || u.focusChanged || u.transactions.length) this.decorations = this.build(); }
    destroy() { plugin.cmViews.delete(this.view); } build() { const builder = new RangeSetBuilder(); if (!plugin.settings.layoutEnabled) return builder.finish();
      const view = this.view; if (!isLivePreview(view.state, editorInfoField)) return builder.finish();
      const doc = view.state.doc, m = view.state.field(docModelField); const lastLine = doc.line(doc.lines); const limit = doc.lines - (lastLine.length === 0 ? 1 : 0);
      const empty = doc.length === 0 || (doc.lines <= 8 && !doc.toString().trim()); const ro = view.state.facet(EditorState.readOnly);
      const input = !ro && (view.hasFocus || empty)
        ? view.state.selection.ranges.map(r => [doc.lineAt(r.from).number, doc.lineAt(r.to).number]) : [];
      const useTab = plugin.settings.tabKnowledgeLines, useExtra = plugin.settings.preserveExtraBlankLines;
      const singleGap = plugin.settings.singleEnterBlockGap;
      const isHardBreak = i => i >= 0 && isHardBreakLine(m.textAt(i));
      const hasQuotePrefix = i => /^\s*>/.test(m.textAt(i));
      const pm = useTab ? m : {
        lineCount: m.lineCount, kindAt: i => m.kindAt(i), fenceAt: i => m.fenceAt(i),
        flagAt: i => m.flagAt(i) & ~F_TABROW, textAt: i => m.textAt(i), }; let prev = -1; for (const r of view.visibleRanges) {
        for (let n = doc.lineAt(r.from).number, last = doc.lineAt(r.to).number; n <= last; n++) { const line = doc.line(n), idx = n - 1, kind = m.kindAt(idx), f = m.flagAt(idx);
          if (line.from <= prev) continue; prev = line.from; if (kind === 'table' || (kind === 'protected' && !(f & (F_CONT | F_QUOTE | F_INDENT)))) continue;
          let cls = kind === 'blank' ? 'tet-gap' : kind === 'heading' ? 'tet-heading'
            : kind === 'list' ? 'tet-list-line' : kind === 'image' ? 'tet-image-line' : 'tet-prose'; if (kind === 'prose') {
            if (m.kindAt(idx - 1) !== 'prose' || (singleGap && !isHardBreak(idx - 1))) cls += ' tet-block-start';
            if (m.kindAt(idx + 1) !== 'prose' || (singleGap && !isHardBreak(idx))) cls += ' tet-block-end'; }
          if (kind === 'list') { cls += ' tet-block-start'; if (!(m.flagAt(idx + 1) & F_CONT) || (singleGap && !isHardBreak(idx))) cls += ' tet-block-end'; }
          if (f & F_CONT) { cls += ' tet-list-continuation';
            if ((m.kindAt(idx - 1) !== 'list' && !(m.flagAt(idx - 1) & F_CONT)) || (singleGap && !isHardBreak(idx - 1))) cls += ' tet-block-start';
            if (!(m.flagAt(idx + 1) & F_CONT) || (singleGap && !isHardBreak(idx))) cls += ' tet-block-end'; }
          if (f & F_QUOTE) {
            cls = (f & F_QBLANK) ? 'tet-quote-line tet-quote-gap' : 'tet-quote-line'; if (!(f & F_QBLANK)) {
              const pf = m.flagAt(idx - 1), nf = m.flagAt(idx + 1), curQ = hasQuotePrefix(idx);
              if (!(pf & F_QUOTE) || (pf & F_QBLANK) || (singleGap && (curQ !== hasQuotePrefix(idx - 1) || !isHardBreak(idx - 1)))) cls += ' tet-block-start';
              if (!(nf & F_QUOTE) || (nf & F_QBLANK) || (singleGap && (curQ !== hasQuotePrefix(idx + 1) || !isHardBreak(idx)))) cls += ' tet-block-end'; } }
          if (f & F_INDENT) {
            if (useTab && (f & F_TABROW)) { cls = line.text.trim() ? 'tet-code-line tet-tab-knowledge-line tet-block-start tet-block-end' : 'tet-gap tet-tab-gap';
              if (!m.isTabRow(idx - 1)) cls += ' tet-tab-first'; if (!m.isTabRow(idx + 1)) cls += ' tet-tab-last'; } else { cls = 'tet-code-line';
              if (!(m.flagAt(idx - 1) & F_INDENT)) cls += ' tet-block-start'; if (!(m.flagAt(idx + 1) & F_INDENT)) cls += ' tet-block-end'; } }
          if (kind === 'heading') cls += ` tet-h${Math.min(6, (line.text.match(/^\s*(#+)/)?.[1] || '#').length)}`;
          if ((cls.includes('tet-gap') || cls.includes('tet-quote-gap')) && input.some(([a, b]) => n >= a && n <= b)) cls += ' tet-input-gap';
          if (useExtra && localExtraBlank(m, idx, limit)) cls += ' tet-extra-blank'; const pg = localPaintGap(pm, idx, { strictQuotePrefix: singleGap });
          if (pg.blank) cls += pg.blank === 2 ? ' tet-paint-gap tet-paint-gap-2' : ' tet-paint-gap'; if (pg.above) cls += ' tet-paint-above';
          if (pg.below) cls += ' tet-paint-below'; builder.add(line.from, line.from, Decoration.line({ attributes: { class: cls } })); } } return builder.finish(); }
  }, { decorations: v => v.decorations }), Prec.high(keymap.of([
    { key: 'Enter', run: v => runSmart(v, (d, m, f, t) => smartParagraphEnterEdit(d, m, f, t, collectLineSpans), 'input.type') },
    { key: 'Backspace', run: v => runSmart(v, smartParagraphBackspaceEdit, 'delete.backward') },
  ]))]; } const tabContexts = new WeakMap(), blankContexts = new WeakMap(), seContexts = new WeakMap(), normCode = t => t.replace(/\r\n/g, '\n').replace(/\n$/, '');
let blankCache = null; function decorateTabKnowledge(el, ctx, settings) { for (const pre of [...(el.matches?.('pre') ? [el] : []), ...el.querySelectorAll('pre')]) {
    tabContexts.set(pre, ctx); if (!settings.layoutEnabled || !settings.tabKnowledgeLines || pre.classList.contains('tet-tab-knowledge')) continue;
    const code = pre.querySelector('code'); if (!code || [...code.classList].some(c => c.startsWith('language-'))) continue;
    let info; try { info = ctx.getSectionInfo(pre); } catch { continue; } if (!info?.text || !tabKnowledgeKeys(info.text).has(normCode(code.textContent))) continue;
    const text = code.textContent, rows = normCode(text).split('\n'); code.replaceChildren(); rows.forEach((row, i) => {
      const span = code.ownerDocument.createElement('span'); span.className = row.trim() ? 'tet-tab-row' : 'tet-tab-empty'; span.textContent = row;
      code.appendChild(span); if (i < rows.length - 1 || text.endsWith('\n')) code.appendChild(code.ownerDocument.createTextNode('\n')); });
    pre.classList.add('tet-tab-knowledge'); code.classList.add('tet-tab-code'); } } function refreshTabKnowledge(doc, settings) { for (const pre of doc.querySelectorAll('pre')) {
    if (pre.classList.contains('tet-tab-knowledge')) {
      const code = pre.querySelector('code'); if (code) { code.replaceChildren(code.textContent); code.classList.remove('tet-tab-code'); }
      pre.classList.remove('tet-tab-knowledge'); } const ctx = tabContexts.get(pre); if (ctx && settings) decorateTabKnowledge(pre, ctx, settings); } }
function decorateExtraBlankLines(el, ctx, settings) { if (el.closest('.markdown-source-view')) return; blankContexts.set(el, ctx); el.classList.add('tet-spacing-root');
  for (const s of el.querySelectorAll('.tet-extra-gap')) s.remove(); if (!settings?.layoutEnabled || !settings.preserveExtraBlankLines) return;
  const children = [...el.children].filter(n => !n.classList.contains('tet-extra-gap')), nodes = children.length ? children : [el], used = new Set(); for (const node of nodes) {
    let sec; try { sec = ctx.getSectionInfo(node); } catch { continue; } if (!sec?.text || !Number.isInteger(sec.lineStart) || !Number.isInteger(sec.lineEnd)) continue;
    if (blankCache?.text !== sec.text) blankCache = { text: sec.text, runs: blankSpacing(classify(sec.text)).runs }; for (const run of blankCache.runs) {
      const before = run.after === sec.lineStart, after = run.after === null && run.before === sec.lineEnd, key = run.from + ':' + run.to;
      if ((!before && !after) || used.has(key)) continue; used.add(key);
      const sp = el.ownerDocument.createElement('div'); sp.className = 'tet-extra-gap'; sp.setAttribute('aria-hidden', 'true'); sp.style.setProperty('--tet-extra-lines',
        String(run.extra)); if (node === el) { if (before) el.prepend(sp); else el.append(sp); } else if (before) node.before(sp); else node.after(sp); } } }
function refreshExtraBlankLines(doc, settings) { for (const el of doc.querySelectorAll('.tet-spacing-root')) { const ctx = blankContexts.get(el);
    if (settings && ctx) decorateExtraBlankLines(el, ctx, settings);
    else { for (const s of el.querySelectorAll('.tet-extra-gap')) s.remove(); el.classList.remove('tet-spacing-root'); } } if (!settings) blankCache = null; }
function meaningfulSibling(node, dir) {
  for (let n = node[dir]; n; n = n[dir]) {
    if (n.nodeType === 3 && /^\s*$/.test(n.nodeValue)) continue;
    if (n.nodeType === 1 && n.classList.contains('tet-br-gap')) continue;
    return n;
  }
  return null;
}
const BLOCK_TAGS = new Set(['UL', 'OL', 'P', 'BLOCKQUOTE', 'PRE', 'DIV', 'TABLE', 'HR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
const HTML_BR_RE = /<br\s*\/?>/i;
let seCache = null;
const normLineText = s => s
  .replace(/^(?:\s*>\s?)+/, '')
  .replace(/^[ \t]*(?:[-+*]|\d+[.)])(?:\s+\[[ xX]\])?\s+/, '')
  .replace(/%%[\s\S]*?%%/g, '')
  .replace(/!\[[^\]]*\]\([^)]*\)|!\[\[[^\]]*\]\]/g, '')
  .replace(/`+([^`]*)`+/g, '$1')
  .replace(/<((?:https?:|mailto:)[^\s<>]+)>/gi, '$1')
  .replace(/<\/?[A-Za-z][^>]*>/g, '')
  .replace(/\\([\\`*_{}[\]()#+\-.!~|])/g, '$1')
  .replace(/(\*\*|__|~~|==|\*|_)/g, '')
  .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
  .replace(/\[\[([^\]]+)\]\]/g, '$1')
  .replace(/\s+/g, ' ')
  .trim();
function sectionMeta(sec) {
  if (!sec?.text || !Number.isInteger(sec.lineStart) || !Number.isInteger(sec.lineEnd)
    || sec.lineStart < 0 || sec.lineEnd < sec.lineStart) return null;
  if (seCache?.text !== sec.text) seCache = { text: sec.text, lines: sec.text.replace(/\r\n/g, '\n').split('\n'), sections: new Map() };
  const key = `${sec.lineStart}:${sec.lineEnd}`;
  let entry = seCache.sections.get(key);
  if (!entry) {
    const srcLines = seCache.lines.slice(sec.lineStart, sec.lineEnd + 1);
    const pieces = [];
    let hasHardOrHtmlBr = false;
    for (const line of srcLines) {
      const hard = isHardBreakLine(line);
      if (HTML_BR_RE.test(line)) {
        hasHardOrHtmlBr = true;
        const parts = line.split(/<br\s*\/?>/i);
        for (let i = 0; i < parts.length; i++) {
          pieces.push({ norm: normLineText(parts[i]), skipAfter: i < parts.length - 1 ? true : hard });
        }
      } else {
        if (hard) hasHardOrHtmlBr = true;
        pieces.push({ norm: normLineText(line), skipAfter: hard });
      }
    }
    entry = { key, lineCount: srcLines.length, pieces, hasHardOrHtmlBr };
    seCache.sections.set(key, entry);
  }
  return entry;
}
function extractDirectSegments(box, brs) {
  const brSet = new Set(brs), segs = [''], afterBlock = [];
  let seenBlock = false, leadBeforeBlock = '', endedTail = false;
  for (let n = box.firstChild; n; n = n.nextSibling) {
    if (brSet.has(n)) { afterBlock.push(seenBlock); segs.push(''); endedTail = false; continue; }
    if (n.nodeType === 1 && n.classList.contains('tet-br-gap')) continue;
    if (n.nodeType === 1 && BLOCK_TAGS.has(n.nodeName)) {
      if (!seenBlock && segs.length === 1) leadBeforeBlock = segs[0];
      seenBlock = true;
      if (afterBlock.length < brs.length) segs[segs.length - 1] = '';
      else endedTail = true;
      continue;
    }
    if (!endedTail) segs[segs.length - 1] += n.textContent || '';
  }
  const norm = s => s.replace(/\s+/g, ' ').trim();
  return { segs: segs.map(norm), afterBlock, lead: norm(seenBlock ? leadBeforeBlock : segs[0]) };
}
function matchPiece(pieces, from, segNorm) {
  if (!segNorm) return -1;
  let first = from;
  while (first < pieces.length && !pieces[first].norm) first++;
  if (first < pieces.length) {
    const p = pieces[first].norm;
    if (p === segNorm || p.includes(segNorm) || segNorm.includes(p)) return first;
  }
  for (let i = first + 1; i < pieces.length; i++) if (pieces[i].norm === segNorm) return i;
  for (let i = first + 1; i < pieces.length; i++) {
    const p = pieces[i].norm;
    if (p && (p.includes(segNorm) || segNorm.includes(p))) return i;
  }
  return -1;
}
function decorateSingleEnterGaps(el, ctx, settings) {
  if (el.closest('.markdown-source-view')) return;
  seContexts.set(el, ctx); el.classList.add('tet-se-root');
  for (const s of el.querySelectorAll('.tet-br-gap')) s.remove();
  for (const br of el.querySelectorAll('br.tet-soft-br')) br.classList.remove('tet-soft-br');
  if (!settings?.layoutEnabled || !settings.singleEnterBlockGap) return;
  const boxes = [...(el.matches?.('p, li') ? [el] : []), ...el.querySelectorAll('p, li')]
    .filter(b => !b.closest('td, th, pre, code, table, .callout'));
  const cursors = new Map();
  for (const box of boxes) {
    const brs = [...box.children].filter(n => n.nodeName === 'BR');
    let meta = null;
    try { meta = sectionMeta(ctx?.getSectionInfo?.(box)); } catch { /* */ }
    if (meta && meta.lineCount <= 1) continue;
    if (!brs.length) {
      if (meta?.hasHardOrHtmlBr) {
        const cur = cursors.get(meta.key) ?? 0;
        const hit = matchPiece(meta.pieces, cur, extractDirectSegments(box, brs).lead);
        if (hit >= 0) cursors.set(meta.key, hit + 1);
      }
      continue;
    }
    const fast = !meta || !meta.hasHardOrHtmlBr;
    const directP = !fast && !box.closest('blockquote, li') && box.nodeName === 'P' && brs.length === meta.pieces.length - 1;
    const info = !fast && !directP ? extractDirectSegments(box, brs) : null;
    let cur = !fast && !directP ? (cursors.get(meta.key) ?? 0) : 0, preCur = cur;
    if (info && info.afterBlock[0] && info.lead) {
      const leadHit = matchPiece(meta.pieces, cur, info.lead);
      if (leadHit >= 0) cur = preCur = leadHit + 1;
    }
    for (let k = 0; k < brs.length; k++) {
      const br = brs[k];
      let skip = false;
      if (directP) skip = meta.pieces[k].skipAfter;
      else if (info) {
        const hit = matchPiece(meta.pieces, cur, info.segs[k]);
        if (hit >= 0) { skip = meta.pieces[hit].skipAfter; cur = hit + 1; if (!info.afterBlock[k]) preCur = cur; }
      }
      const prev = meaningfulSibling(br, 'previousSibling'), next = meaningfulSibling(br, 'nextSibling');
      if (!prev || !next || prev.nodeName === 'BR' || next.nodeName === 'BR'
        || BLOCK_TAGS.has(prev.nodeName) || BLOCK_TAGS.has(next.nodeName) || skip) continue;
      br.classList.add('tet-soft-br');
      const sp = el.ownerDocument.createElement('span');
      sp.className = 'tet-br-gap'; sp.setAttribute('aria-hidden', 'true');
      br.after(sp);
    }
    if (info) {
      if (!info.afterBlock.at(-1)) {
        const tailHit = matchPiece(meta.pieces, cur, info.segs[brs.length]);
        preCur = tailHit >= 0 ? tailHit + 1 : cur;
      }
      cursors.set(meta.key, preCur);
    }
  }
}
function refreshSingleEnterGaps(doc, settings) {
  for (const el of doc.querySelectorAll('.tet-se-root')) {
    const ctx = seContexts.get(el);
    if (settings && ctx) decorateSingleEnterGaps(el, ctx, settings);
    else {
      for (const s of el.querySelectorAll('.tet-br-gap')) s.remove();
      for (const br of el.querySelectorAll('br.tet-soft-br')) br.classList.remove('tet-soft-br');
      el.classList.remove('tet-se-root');
    }
  }
  if (!settings) seCache = null;
}
function applyLayout(doc, settings) { doc.body.classList.toggle('tet-enabled', settings.layoutEnabled);
  doc.body.classList.toggle('tet-single-enter-gap', !!(settings.layoutEnabled && settings.singleEnterBlockGap));
  const vars = { '--tet-line-height': settings.lineHeight, '--tet-block-padding': settings.blockPadding + 'em', '--tet-h1': settings.headingH1 + 'em',
    '--tet-h2': settings.headingH2 + 'em', '--tet-h3': settings.headingH3 + 'em', '--tet-h4': settings.headingH4 + 'em', '--tet-list-indent': settings.listIndent + 'em' };
  if (!settings.mediaFollowsBody) { vars['--tet-image-padding'] = settings.imagePadding + 'em'; vars['--tet-table-padding'] = settings.tablePadding + 'em'; }
  const speechColor = HIGHLIGHTS[settings.speechHighlight]?.[1]; if (speechColor) vars['--tet-speech-highlight'] = speechColor;
  let style = doc.getElementById('tet-layout-vars'); if (!style) { style = doc.createElement('style'); style.id = 'tet-layout-vars'; doc.head.appendChild(style); }
  const accent = doc.defaultView?.getComputedStyle(doc.body).getPropertyValue('--interactive-accent').trim();
  const paint = speechColor || (accent ? `color-mix(in srgb, ${accent} 40%, transparent)` : HIGHLIGHTS.yellow[1]);
  style.textContent = `:root { ${Object.entries(vars).map(([k, v]) => `${k}: ${v};`).join(' ')} }\n::highlight(tet-speaking) { background-color: ${paint}; }`; }
export { layoutExtension, applyLayout, decorateTabKnowledge, refreshTabKnowledge, tabKnowledgeKeys, decorateExtraBlankLines, refreshExtraBlankLines, decorateSingleEnterGaps, refreshSingleEnterGaps };
