import { ViewPlugin, Decoration } from '@codemirror/view'; import { RangeSetBuilder, EditorState } from '@codemirror/state'; import { editorInfoField } from 'obsidian'; import {
  classify, blankSpacing, docModelField, tabKnowledgeKeys, localExtraBlank, localPaintGap,
  F_QUOTE, F_QBLANK, F_CONT, F_INDENT, F_TABROW, } from './doc-model.mjs'; import { HIGHLIGHTS } from './speech.mjs'; function layoutExtension(plugin) {
  return [ViewPlugin.fromClass(class {
    constructor(view) { this.view = view; plugin.cmViews.add(view); plugin.bindDocument(view.dom.ownerDocument); this.decorations = this.build(); }
    update(u) { if (u.docChanged || u.viewportChanged || u.focusChanged || u.transactions.length) this.decorations = this.build(); }
    destroy() { plugin.cmViews.delete(this.view); } build() { const builder = new RangeSetBuilder(); if (!plugin.settings.layoutEnabled) return builder.finish();
      const view = this.view, info = view.state.field(editorInfoField, false); if (info?.getMode?.() === 'source' && info?.getState?.()?.source === true) return builder.finish();
      const doc = view.state.doc, m = view.state.field(docModelField); const lastLine = doc.line(doc.lines); const limit = doc.lines - (lastLine.length === 0 ? 1 : 0);
      const empty = doc.length === 0 || (doc.lines <= 8 && !doc.toString().trim()); const ro = view.state.facet(EditorState.readOnly);
      const input = !ro && (view.hasFocus || empty)
        ? view.state.selection.ranges.map(r => [doc.lineAt(r.from).number, doc.lineAt(r.to).number]) : [];
      const useTab = plugin.settings.tabKnowledgeLines, useExtra = plugin.settings.preserveExtraBlankLines; const pm = useTab ? m : {
        lineCount: m.lineCount, kindAt: i => m.kindAt(i), fenceAt: i => m.fenceAt(i),
        flagAt: i => m.flagAt(i) & ~F_TABROW, textAt: i => m.textAt(i), }; let prev = -1; for (const r of view.visibleRanges) {
        for (let n = doc.lineAt(r.from).number, last = doc.lineAt(r.to).number; n <= last; n++) { const line = doc.line(n), idx = n - 1, kind = m.kindAt(idx), f = m.flagAt(idx);
          if (line.from <= prev) continue; prev = line.from; if (kind === 'table' || (kind === 'protected' && !(f & (F_CONT | F_QUOTE | F_INDENT)))) continue;
          let cls = kind === 'blank' ? 'tet-gap' : kind === 'heading' ? 'tet-heading'
            : kind === 'list' ? 'tet-list-line' : kind === 'image' ? 'tet-image-line' : 'tet-prose'; if (kind === 'prose') {
            if (m.kindAt(idx - 1) !== 'prose') cls += ' tet-block-start'; if (m.kindAt(idx + 1) !== 'prose') cls += ' tet-block-end'; }
          if (kind === 'list') { cls += ' tet-block-start'; if (!(m.flagAt(idx + 1) & F_CONT)) cls += ' tet-block-end'; } if (f & F_CONT) { cls += ' tet-list-continuation';
            if (m.kindAt(idx - 1) === 'blank') cls += ' tet-block-start'; if (!(m.flagAt(idx + 1) & F_CONT)) cls += ' tet-block-end'; } if (f & F_QUOTE) {
            cls = (f & F_QBLANK) ? 'tet-quote-line tet-quote-gap' : 'tet-quote-line'; if (!(f & F_QBLANK)) { const pf = m.flagAt(idx - 1), nf = m.flagAt(idx + 1);
              if (!(pf & F_QUOTE) || (pf & F_QBLANK)) cls += ' tet-block-start'; if (!(nf & F_QUOTE) || (nf & F_QBLANK)) cls += ' tet-block-end'; } } if (f & F_INDENT) {
            if (useTab && (f & F_TABROW)) { cls = line.text.trim() ? 'tet-code-line tet-tab-knowledge-line tet-block-start tet-block-end' : 'tet-gap tet-tab-gap';
              if (!m.isTabRow(idx - 1)) cls += ' tet-tab-first'; if (!m.isTabRow(idx + 1)) cls += ' tet-tab-last'; } else { cls = 'tet-code-line';
              if (!(m.flagAt(idx - 1) & F_INDENT)) cls += ' tet-block-start'; if (!(m.flagAt(idx + 1) & F_INDENT)) cls += ' tet-block-end'; } }
          if (kind === 'heading') cls += ` tet-h${Math.min(6, (line.text.match(/^\s*(#+)/)?.[1] || '#').length)}`;
          if ((cls.includes('tet-gap') || cls.includes('tet-quote-gap')) && input.some(([a, b]) => n >= a && n <= b)) cls += ' tet-input-gap';
          if (useExtra && localExtraBlank(m, idx, limit)) cls += ' tet-extra-blank'; const pg = localPaintGap(pm, idx);
          if (pg.blank) cls += pg.blank === 2 ? ' tet-paint-gap tet-paint-gap-2' : ' tet-paint-gap'; if (pg.above) cls += ' tet-paint-above';
          if (pg.below) cls += ' tet-paint-below'; builder.add(line.from, line.from, Decoration.line({ attributes: { class: cls } })); } } return builder.finish(); }
  }, { decorations: v => v.decorations })]; } const tabContexts = new WeakMap(), blankContexts = new WeakMap(), normCode = t => t.replace(/\r\n/g, '\n').replace(/\n$/, '');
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
function applyLayout(doc, settings) { doc.body.classList.toggle('tet-enabled', settings.layoutEnabled);
  const vars = { '--tet-line-height': settings.lineHeight, '--tet-block-padding': settings.blockPadding + 'em', '--tet-h1': settings.headingH1 + 'em',
    '--tet-h2': settings.headingH2 + 'em', '--tet-h3': settings.headingH3 + 'em', '--tet-h4': settings.headingH4 + 'em', '--tet-list-indent': settings.listIndent + 'em' };
  if (!settings.mediaFollowsBody) { vars['--tet-image-padding'] = settings.imagePadding + 'em'; vars['--tet-table-padding'] = settings.tablePadding + 'em'; }
  const speechColor = HIGHLIGHTS[settings.speechHighlight]?.[1]; if (speechColor) vars['--tet-speech-highlight'] = speechColor;
  let style = doc.getElementById('tet-layout-vars'); if (!style) { style = doc.createElement('style'); style.id = 'tet-layout-vars'; doc.head.appendChild(style); }
  const accent = doc.defaultView?.getComputedStyle(doc.body).getPropertyValue('--interactive-accent').trim();
  const paint = speechColor || (accent ? `color-mix(in srgb, ${accent} 40%, transparent)` : HIGHLIGHTS.yellow[1]);
  style.textContent = `:root { ${Object.entries(vars).map(([k, v]) => `${k}: ${v};`).join(' ')} }\n::highlight(tet-speaking) { background-color: ${paint}; }`; }
export { layoutExtension, applyLayout, decorateTabKnowledge, refreshTabKnowledge, tabKnowledgeKeys, decorateExtraBlankLines, refreshExtraBlankLines };
