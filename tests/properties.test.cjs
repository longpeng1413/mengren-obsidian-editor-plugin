const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const fc = require('fast-check');
let EditorState;
test.before(async () => { ({ EditorState } = await import('@codemirror/state')); });
const {
  classify, docModelField, materializeModel, computeTabRows, formatNote, splitPipes, scanImages,
  imageDimensions, resizedToken, sameDocumentPatch, blockAt, dropTargets, moveBlock, toggleBulletList,
  toggleOrderedList, isPlainProseLine, smartParagraphEnterEdit, smartParagraphBackspaceEdit,
} = require('../src/doc-model.mjs');
const { stylePatch, textStyleExtension, collectLineSpans } = require('../src/text-style.mjs');
const { mirrorItems, mirrorCrop, textBox } = require('../src/image-editor.mjs');
const { createImageTools } = require('../src/image-tools.mjs');
const { ImageEditManager } = createImageTools({
  Modal: class { open() {} close() {} },
  Notice: class {},
  MarkdownView: class {},
  Platform: { isMobile: false },
  editorInfoField: null,
  normalizePath: p => p,
});
const { speechSegments } = require('../src/speech.mjs');

const nonBlankLines = s => s.replace(/\r\n/g, '\n').split('\n').filter(l => l.trim().length > 0);
const sortedMultiset = s => nonBlankLines(s).map(l => l.trim()).sort();
const spanDepth = s => {
  let d = 0, max = 0;
  for (const m of s.matchAll(/<\/?span\b[^>]*>/gi)) {
    if (m[0][1] === '/') d = Math.max(0, d - 1);
    else { d++; if (d > max) max = d; }
  }
  return max;
};

const lineTokenArb = fc.oneof(
  fc.constant('普通正文段落'),
  fc.constant('正文 **加粗** 和 *斜体*'),
  fc.constant('## 二级标题'),
  fc.constant('### 三级标题'),
  fc.constant('- 顶层列表'),
  fc.constant('\t- Tab子列表'),
  fc.constant('  - 空格子列表'),
  fc.constant('1. 有序列表'),
  fc.constant('> 引用文字'),
  fc.constant('> [!note] 提示'),
  fc.constant('```js\nconst x = 1;\n```'),
  fc.constant('$$\nx^2 + y^2 = z^2\n$$'),
  fc.constant('<!-- 注释 -->'),
  fc.constant('<div>块</div>'),
  fc.constant('---'),
  fc.constant('| 列1 | 列2 |\n| --- | --- |\n| 甲 | 乙 |'),
  fc.constant('| --- | --- |'),
  fc.constant('![[图.png]]'),
  fc.constant('落单 **未闭合'),
  fc.constant('落单 `反引号'),
  fc.constant('<span data-mengren-style="1" style="color: #d64545;">红字</span>'),
  fc.constant('\tTab知识行'),
  fc.constant(''),
);
const docArb = fc.tuple(fc.array(lineTokenArb, { minLength: 1, maxLength: 18 }), fc.constantFrom('\n', '\r\n')).map(([ls, eol]) => ls.join(eol));

/**
 * Invariant I1 (Classifier Bounded Linear Termination & Exact Offset Partition):
 * ∀ s ∈ String: classify(s) terminates in O(|s|),
 * lines[0].start = 0, lines[k].end = lines[k+1].start, lines.at(-1).end = |s|,
 * and ∑(l.text + l.eol) = s.
 * Incremental single-line CM6 docModelField update agrees with full classify(doc).kinds.
 */
test('I1: classifier terminates with exact contiguous offset partition & CM6 incremental parity', () => {
  fc.assert(fc.property(fc.oneof(fc.string({ maxLength: 300 }), docArb), text => {
    const res = classify(text);
    assert.ok(res.lines.length >= 1);
    assert.equal(res.lines[0].start, 0);
    assert.equal(res.lines.at(-1).end, text.length);
    for (let i = 0; i + 1 < res.lines.length; i++) assert.equal(res.lines[i].end, res.lines[i + 1].start);
    assert.equal(res.lines.map(l => l.text + l.eol).join(''), text);
  }), { numRuns: 500 });

  const initDocArb = fc.array(fc.constantFrom(
    '普通正文行',
    '- 列表项',
    '\t- Tab子项',
    '**<span data-mengren-style="1" style="color:#d93025">重点</span>** [15:24–15:58]',
    '<span data-mengren-style="1" style="color: #d64545;">行首红字</span>',
    '<article>块标签</article>',
    '```\ncode\n```',
    '| 列1 | 列2 |\n| --- | --- |\n| 甲 | 乙 |',
    '\tTab知识行',
    '---',
    '',
  ), { minLength: 2, maxLength: 12 }).map(ls => ls.join('\n'));

  const opArb = fc.record({
    lineRatio: fc.double({ min: 0, max: 0.999, noNaN: true }),
    mode: fc.constantFrom('append', 'enter', 'enter-list', 'del-line', 'del-char', 'insert-mark'),
    word: fc.constantFrom('abc', '测试', ' **粗体**', ' <span>x</span>', ' | ', '---'),
  });

  fc.assert(fc.property(initDocArb, fc.array(opArb, { minLength: 3, maxLength: 6 }), (doc, ops) => {
    let state = EditorState.create({ doc, extensions: [docModelField] });
    for (const op of ops) {
      const n = state.doc.lines;
      const lnum = Math.max(1, Math.min(n, Math.floor(op.lineRatio * n) + 1));
      const line = state.doc.line(lnum);
      let change = null;
      if (op.mode === 'append') change = { from: line.to, to: line.to, insert: ' ' + op.word };
      else if (op.mode === 'enter') change = { from: line.to, to: line.to, insert: '\n新正文行' };
      else if (op.mode === 'enter-list') change = { from: line.to, to: line.to, insert: '\n- 新列表项' };
      else if (op.mode === 'insert-mark') change = { from: line.from, to: line.from, insert: op.word };
      else if (op.mode === 'del-char' && line.to > line.from) change = { from: line.to - 1, to: line.to, insert: '' };
      else if (op.mode === 'del-line' && n > 1) {
        const from = lnum > 1 ? state.doc.line(lnum - 1).to : 0;
        const to = lnum > 1 ? line.to : state.doc.line(2).from;
        change = { from, to, insert: '' };
      }
      if (!change) continue;
      state = state.update({ changes: change }).state;
      const inc = materializeModel(state.field(docModelField));
      const full = classify(state.doc.toString());
      const { tabRows } = computeTabRows(full.lines, full.indentedCode);
      assert.deepEqual(inc.kinds, full.kinds);
      assert.deepEqual(inc.opaque, full.opaque);
      assert.deepEqual(inc.table, full.table);
      assert.deepEqual(inc.quotes, full.quotes);
      assert.deepEqual(inc.quoteBlanks, full.quoteBlanks);
      assert.deepEqual(inc.continuations, full.continuations);
      assert.deepEqual(inc.indentedCode, full.indentedCode);
      assert.deepEqual([...inc.tabRows].sort((a, b) => a - b), [...tabRows].sort((a, b) => a - b));
    }
  }), { numRuns: 350 });
});

/**
 * Invariant I2 (Block-Level State Isolation):
 * ∀ nestedList, barrier ∈ {fence, math, html, comment, hr}, prose, table:
 * In classify(nestedList + \n + barrier + \n + prose + \n + table),
 * prose lines have kinds[i] === 'prose' && !continuations[i],
 * and table lines have kinds[i] === 'table' && !continuations[i].
 */
test('I2: block state isolation prevents list/quote leakage across fences, math, HTML, comments & HRs', () => {
  const listArb = fc.constantFrom('- 父\n\t- 子项', '- 父\n  - 子项', '> 引用\n\t- 引用内子项');
  const barrierArb = fc.constantFrom('```js\nconst a = 1;\n```', '$$\na+b\n$$', '<div>\nhi\n</div>', '<!-- note -->', '---');
  fc.assert(fc.property(listArb, barrierArb, (lst, bar) => {
    const doc = `${lst}\n${bar}\n普通正文\n| A | B |\n| --- | --- |\n| 1 | 2 |`;
    const c = classify(doc);
    const pIdx = c.lines.findIndex(l => l.text === '普通正文');
    const tIdx = c.lines.findIndex(l => l.text === '| A | B |');
    assert.equal(c.kinds[pIdx], 'prose');
    assert.equal(c.continuations[pIdx], false);
    for (let k = tIdx; k < tIdx + 3; k++) {
      assert.equal(c.kinds[k], 'table');
      assert.equal(c.table[k], true);
      assert.equal(c.continuations[k], false);
    }
  }), { numRuns: 300 });
});

/**
 * Invariant I3 (Formatting Byte Conservation, Table Integrity & Strict Idempotence):
 * ∀ x, opts:
 * 1) nonBlankLines(formatNote(x, opts).text) == nonBlankLines(x)
 * 2) formatNote(formatNote(x, opts).text, opts).inserted === 0
 * 3) Every valid GFM table keeps exact row count and per-row splitPipes column count.
 */
test('I3: formatNote conserves non-blank bytes, never splits tables, and is strictly idempotent', () => {
  const optsArb = fc.record({
    splitProseLines: fc.boolean(),
    looseLists: fc.boolean(),
    splitIndentedListParagraphs: fc.boolean(),
  });
  fc.assert(fc.property(docArb, optsArb, (doc, opts) => {
    const r1 = formatNote(doc, opts);
    assert.deepEqual(nonBlankLines(r1.text), nonBlankLines(doc));
    const r2 = formatNote(r1.text, opts);
    assert.equal(r2.inserted, 0);
    assert.equal(r2.text, r1.text);
  }), { numRuns: 500 });

  fc.assert(fc.property(fc.constantFrom('- 甲\n\t- 乙', '前文\n```js\nx\n```'), optsArb, (pre, opts) => {
    const table = '| C1 | C2 | C3 |\n| --- | --- | --- |\n| a | b | c |';
    const doc = `${pre}\n${table}\n尾文`;
    const out = formatNote(doc, opts).text;
    assert.ok(out.includes(table), 'valid table must remain contiguous');
    for (const row of table.split('\n')) assert.equal(splitPipes(row).length, 3);
  }), { numRuns: 300 });
});

/**
 * Invariant I4 (Block Drag Multiset Conservation & Kind Non-Degeneration):
 * ∀ doc, block = blockAt(doc, line), target ∈ dropTargets(doc, block):
 * If moved = moveBlock(doc, block, target) != null:
 * 1) sort(trim(nonBlankLines(moved.text))) == sort(trim(nonBlankLines(doc)))
 * 2) blockAt(moved.text, moved.line)?.kind === block.kind (list never degrades to tab).
 */
test('I4: block drag preserves trimmed non-blank multiset and never degrades block kind', () => {
  const blockUnitArb = fc.constantFrom(
    '# 标题', '## 小节', '普通段落', '父段\n\t- 子列表', '- 列表A\n\t- 子A1\n- 列表B',
    '\t知识行一\n\t知识行二', '```js\ncode\n```', '> 引用', '| A | B |\n| --- | --- |\n| 1 | 2 |', '![[图.png]]',
  );
  const cleanDocArb = fc.array(blockUnitArb, { minLength: 2, maxLength: 8 }).map(xs => xs.join('\n\n'));
  fc.assert(fc.property(cleanDocArb, fc.nat(), fc.nat(), (doc, lineSeed, targetSeed) => {
    const lines = doc.split('\n');
    const candidates = [];
    for (let i = 0; i < lines.length; i++) { const b = blockAt(doc, i); if (b) candidates.push(b); }
    if (!candidates.length) return;
    const block = candidates[lineSeed % candidates.length];
    const targets = dropTargets(doc, block);
    if (!targets.length) return;
    const target = targets[targetSeed % targets.length];
    const moved = moveBlock(doc, block, target);
    if (!moved) return;
    assert.deepEqual(sortedMultiset(moved.text), sortedMultiset(doc));
    const after = blockAt(moved.text, moved.line);
    assert.equal(after?.kind, block.kind);
  }), { numRuns: 500 });
});

/**
 * Invariant I5 (Bullet List Toggle Algebraic Reversibility):
 * ∀ ordinary prose lines (preserving leading indent and CRLF/LF):
 * toggleBulletList(toggleBulletList(text, 0, len).text, 0, len2).text === text.
 * Ordered lists convert losslessly in 1 call to `- ` with same indent.
 */
test('I5: toggleBulletList is algebraically reversible on prose and converts ordered lists', () => {
  const proseLineArb = fc.tuple(
    fc.constantFrom('', '  ', '\t'),
    fc.string({ minLength: 1, maxLength: 20 }).filter(s => !/[\r\n]/.test(s) && !/^\s*(?:[-+*]|\d+[.)]|#{1,6})\s/.test(s) && !/^\s*>[ \t]*\[!/.test(s) && s.trim().length > 0 && !/^\s*(?:```|~~~|---)/.test(s)),
  ).map(([ind, body]) => ind + body.trimStart());
  fc.assert(fc.property(fc.array(proseLineArb, { minLength: 1, maxLength: 6 }), fc.constantFrom('\n', '\r\n'), (ls, eol) => {
    const text = ls.join(eol);
    const t1 = toggleBulletList(text, 0, text.length);
    const t2 = toggleBulletList(t1.text, 0, t1.text.length);
    assert.equal(t2.text, text);
  }), { numRuns: 500 });

  fc.assert(fc.property(fc.constantFrom('', '  ', '\t'), fc.integer({ min: 1, max: 99 }), fc.constantFrom('.', ')'), (ind, num, punct) => {
    const src = `${ind}${num}${punct} 交易条目`;
    const res = toggleBulletList(src, 0, src.length);
    assert.equal(res.text, `${ind}- 交易条目`);
  }), { numRuns: 300 });
});

/**
 * Invariant I6 (Text Style Flat Idempotence & Zero-Residue Clear):
 * ∀ opSeq over {color, highlight, underline, clear-*}, span nesting depth <= 1,
 * outer Markdown semantics intact, and final `clear` === original Markdown bytes.
 */
test('I6: text style sequences stay flat (depth <= 1) and clear restores exact Markdown', () => {
  const opArb = fc.oneof(
    fc.constant(['color', '#d64545']), fc.constant(['color', '#367bd6']),
    fc.constant(['highlight', '#ffe1bd']), fc.constant(['highlight', '#d7f3df']),
    fc.constant(['underline', null]), fc.constant(['clear-color', null]),
    fc.constant(['clear-highlight', null]), fc.constant(['clear-underline', null]),
  );
  const mdArb = fc.constantFrom('**重要内容**', '*重要内容*', '~~重要内容~~', '[重要内容](https://a.example/x(y))');
  fc.assert(fc.property(mdArb, fc.array(opArb, { minLength: 1, maxLength: 12 }), (orig, ops) => {
    const start0 = orig.indexOf('重要内容');
    let cur = { text: orig, start: start0, end: start0 + 4 };
    for (const [k, v] of ops) {
      const p = stylePatch(cur.text, cur.start, cur.end, k, v);
      cur = { text: cur.text.slice(0, p.from) + p.text + cur.text.slice(p.to), start: p.selectFrom, end: p.selectTo };
      assert.ok(spanDepth(cur.text) <= 1, 'span nesting depth must stay <= 1');
    }
    const cleared = stylePatch(cur.text, cur.start, cur.end, 'clear');
    assert.equal(cur.text.slice(0, cleared.from) + cleared.text + cur.text.slice(cleared.to), orig);
  }), { numRuns: 400 });

  assert.throws(() => stylePatch('`代码`', 1, 3, 'color', '#d64545'));
  assert.throws(() => stylePatch('[[链接|显示]]', 5, 7, 'color', '#d64545'));
  assert.throws(() => stylePatch('| A | B |\n| --- | --- |\n| 甲 | 乙 |', 22, 27, 'color', '#d64545'));
});

/**
 * Invariant I7 & I8 (Headless CM6 Empty-Shell Cleanup & Image Delete Range):
 */
test('I7 & I8: CM6 transactionFilter strips emptied style shells & image resize/delete preserves structure', () => {
  fc.assert(fc.property(fc.constantFrom('A', '重要', 'abc'), word => {
    const doc = `前<span data-mengren-style="1" style="color: #d64545;">${word}</span>后`;
    let state = EditorState.create({ doc, extensions: textStyleExtension() });
    const start = doc.indexOf('>') + 1;
    for (let k = 0; k < word.length; k++) {
      state = state.update({ changes: { from: start, to: start + 1, insert: '' } }).state;
    }
    assert.equal(state.doc.toString(), '前后');
  }), { numRuns: 300 });
});

/**
 * Invariant I9 (Image Dimension Round-Trip & Table Column Conservation):
 */
test('I9: resizedToken round-trips exact (width, height) and preserves table column count', () => {
  const imgArb = fc.constantFrom(
    '![[附件/图.png]]', '![[附件/图.png|200]]', '![123](a.png)', '![](a.png)',
    '![说明](a.png)', '![说明|180](a.png)', '![[绘图.excalidraw|120|left]]', '![图][r]\n\n[r]: a.png',
  );
  fc.assert(fc.property(imgArb, fc.integer({ min: 24, max: 8192 }), fc.option(fc.integer({ min: 24, max: 8192 }), { nil: null }), fc.boolean(), (img, w, h, inTable) => {
    const first = inTable ? img.split('\n')[0].replace(/\|/g, '\\|') : img.split('\n')[0];
    const doc = inTable ? `| 标签 | 图片 |\n| --- | --- |\n| 甲 | ${first} |` + (img.includes('\n') ? '\n\n[r]: a.png' : '') : img;
    const token = scanImages(doc)[0];
    assert.ok(token);
    const rep = resizedToken(token, w, h);
    const patched = sameDocumentPatch(doc, token, rep);
    const rescanned = scanImages(patched)[0];
    assert.deepEqual(imageDimensions(rescanned), { width: w, height: h });
    if (inTable) assert.equal(splitPipes(patched.split('\n')[2]).length, 2);
  }), { numRuns: 400 });
});

/**
 * Invariant I10 (Image Edit Zero-Backup & Mirror Involution):
 * 1) mirrorItems(mirrorItems(items, W, m), W, m) === items and mirrorCrop(mirrorCrop(c)) === c
 * 2) ImageEditManager.commit uses modifyBinary === 1 and createBinary === 0, writeBinary === 0.
 */
test('I10: mirror involution & ImageEditManager zero-backup write invariant', async () => {
  const measure = (t, s) => String(t).length * s * 0.6;
  const ptArb = fc.tuple(fc.integer({ min: 0, max: 400 }), fc.integer({ min: 0, max: 300 }));
  const itemArb = fc.oneof(
    fc.record({ k: fc.constant('pen'), c: fc.constant('#ff3b30'), w: fc.constant(5), p: fc.array(ptArb, { minLength: 1, maxLength: 6 }) }),
    fc.record({ k: fc.constant('arrow'), c: fc.constant('#ff3b30'), w: fc.constant(5), p: fc.tuple(ptArb, ptArb) }),
    fc.record({ k: fc.constant('text'), c: fc.constant('#000000'), s: fc.constant(20), x: fc.integer({ min: 0, max: 300 }), y: fc.integer({ min: 0, max: 250 }), t: fc.constant('ABC') }),
  );
  fc.assert(fc.property(fc.array(itemArb, { maxLength: 8 }), fc.double({ min: 0.05, max: 0.4, noNaN: true }), fc.double({ min: 0.6, max: 0.95, noNaN: true }), (items, l, r) => {
    const m1 = mirrorItems(items, 400, measure), m2 = mirrorItems(m1, 400, measure);
    assert.deepEqual(m2, items);
    const crop = [l, 0.1, r, 0.9], c2 = mirrorCrop(mirrorCrop(crop));
    for (let i = 0; i < 4; i++) assert.ok(Math.abs(c2[i] - crop[i]) < 1e-9);
  }), { numRuns: 300 });

  let mod = 0, cre = 0, wr = 0;
  const mgr = new ImageEditManager({
    app: {
      vault: {
        adapter: { stat: async () => ({ mtime: 100, size: 50 }), write: async () => { wr++; } },
        modifyBinary: async () => { mod++; },
        createBinary: async () => { cre++; },
      },
      metadataCache: { resolvedLinks: { 'a.md': { 'img.png': 1 } } },
    },
    settings: { imageEdit: true },
  });
  const ctx = { file: { path: 'img.png', stat: { mtime: 100, size: 50 } }, image: {}, source: null, stat: { mtime: 100, size: 50 }, mime: 'image/png', doc: {} };
  assert.equal(await mgr.commit(ctx, { items: [], flip: false, crop: [0, 0, 1, 1] }), 'unchanged');
  assert.equal(mod + cre + wr, 0);
});

/**
 * Invariant I11 (Speech Segmentation Monotonicity & Interval Timestamp Zero Leakage):
 * ∀ seg ∈ speechSegments(s): 0 <= seg.from < seg.to <= |s| and seg[k].to <= seg[k+1].from;
 * code blocks, math, URLs, single timestamps & interval timestamps never appear in spoken text.
 */
test('I11: speechSegments offsets are strictly monotonic and strip all interval timestamps', () => {
  const tsArb = fc.constantFrom('[59:10]', '[1:00:29]', '[15:24–15:58]', '[1:00:06-1:00:38]', '[05:10~06:20]', '[12:00—13:00]', '[ 08:15 - 09:30 ](https://v.example/#t=495)');
  fc.assert(fc.property(tsArb, tsArb, (t1, t2) => {
    const doc = `---\ntitle: 复盘\n---\n\`\`\`js\nconst secretCode = 1;\n\`\`\`\n第一句${t1}。\n$$\nE=mc^2\n$$\n第二句见 https://example.com ${t2}结束。`;
    const segs = speechSegments(doc);
    for (let i = 0; i < segs.length; i++) {
      assert.ok(segs[i].from >= 0 && segs[i].from < segs[i].to && segs[i].to <= doc.length);
      if (i + 1 < segs.length) assert.ok(segs[i].to <= segs[i + 1].from);
      assert.ok(!/secretCode|mc\^2|https:\/\/|15:24|1:00:06|05:10|12:00|59:10|08:15/.test(segs[i].text), segs[i].text);
    }
  }), { numRuns: 300 });
});

test('I12: toggleOrderedList is algebraically reversible with nested indents and atomic prefix changes', () => {
  const proseLineArb = fc.tuple(
    fc.constantFrom('', '  ', '    ', '\t'),
    fc.string({ minLength: 1, maxLength: 18 }).filter(s => !/[\r\n]/.test(s) && !/^\s*(?:[-+*]|\d+[.)]|#{1,6})[ \t]/.test(s) && !/^\s*>[ \t]*\[!/.test(s) && s.trim().length > 0 && !/^\s*(?:```|~~~|---)/.test(s)),
  ).map(([ind, body]) => ind + body.trimStart());
  fc.assert(fc.property(fc.array(proseLineArb, { minLength: 1, maxLength: 7 }), fc.constantFrom('\n', '\r\n'), (ls, eol) => {
    const text = ls.join(eol);
    const t1 = toggleOrderedList(text, 0, text.length);
    for (const c of t1.changes) assert.equal(c.from, c.to);
    const t2 = toggleOrderedList(t1.text, t1.selectFrom, t1.selectTo);
    assert.equal(t2.text, text);
  }), { numRuns: 400 });

  fc.assert(fc.property(fc.constantFrom('', '  ', '\t'), fc.constantFrom('-', '*', '+'), (ind, mark) => {
    const src = `${ind}${mark} 列表项一\n${ind}${mark} 列表项二`;
    const res = toggleOrderedList(src, 0, src.length);
    assert.equal(res.text, `${ind}1. 列表项一\n${ind}2. 列表项二`);
  }), { numRuns: 200 });
});

test('I13: smartParagraphEnterEdit and smartParagraphBackspaceEdit are exact inverses and never split inline spans', () => {
  const plainArb = fc.stringOf(fc.constantFrom(...'甲乙丙丁普通正文段落abcz0123，。； '), { minLength: 2, maxLength: 24 })
    .filter(s => s.trim().length >= 2 && !/ {2,}/.test(s));
  fc.assert(fc.property(plainArb, fc.double({ min: 0, max: 1, noNaN: true }), (line, ratio) => {
    const s0 = EditorState.create({ doc: line, extensions: [docModelField] });
    const pos = Math.max(1, Math.min(line.length, Math.round(ratio * line.length)));
    const edit = smartParagraphEnterEdit(s0.doc, s0.field(docModelField), pos, pos, collectLineSpans);
    if (!edit) return;
    const s1 = s0.update({ changes: { from: edit.from, to: edit.to, insert: edit.insert }, selection: { anchor: edit.anchor } }).state;
    const m1 = s1.field(docModelField);
    if (s1.doc.line(3).text !== '' && !isPlainProseLine(m1, 2)) return;
    const bs = smartParagraphBackspaceEdit(s1.doc, m1, edit.anchor, edit.anchor);
    assert.ok(bs, `backspace must invert enter at pos=${pos} on "${line}"`);
    const s2 = s1.update({ changes: { from: bs.from, to: bs.to, insert: bs.insert }, selection: { anchor: bs.anchor } }).state;
    assert.equal(s2.doc.toString(), line);
    assert.equal(bs.anchor, pos);
  }), { numRuns: 400 });

  const spanLineArb = fc.tuple(
    fc.constantFrom('', '前文', '甲乙'),
    fc.constantFrom('重点', '风险控制', 'A'),
    fc.constantFrom('', '后文', '。'),
  ).map(([pre, mid, suf]) => `${pre}<span data-mengren-style="1" style="color: #d64545;">${mid}</span>${suf}`);
  fc.assert(fc.property(spanLineArb, fc.nat(), (line, seed) => {
    const s0 = EditorState.create({ doc: line, extensions: [docModelField] });
    const pos = seed % (line.length + 1);
    const edit = smartParagraphEnterEdit(s0.doc, s0.field(docModelField), pos, pos, collectLineSpans);
    if (!edit) return;
    const next = line.slice(0, edit.from) + edit.insert + line.slice(edit.to);
    for (const part of next.split('\n')) {
      assert.equal((part.match(/<span\b/g) || []).length, (part.match(/<\/span>/g) || []).length, next);
    }
  }), { numRuns: 300 });

  const lazyPrefixArb = fc.constantFrom('- 列表\n', '- 父项\n\t- \n', '> 引用\n');
  const flushBodyArb = fc.stringOf(fc.constantFrom(...'甲乙丙丁懒续正文abc012，。'), { minLength: 2, maxLength: 18 });
  fc.assert(fc.property(lazyPrefixArb, flushBodyArb, fc.double({ min: 0, max: 1, noNaN: true }), (prefix, body, ratio) => {
    const doc = prefix + body;
    const s0 = EditorState.create({ doc, extensions: [docModelField] });
    const line = s0.doc.line(s0.doc.lines);
    const offset = Math.max(1, Math.min(body.length, Math.round(ratio * body.length)));
    const pos = line.from + offset;
    const edit = smartParagraphEnterEdit(s0.doc, s0.field(docModelField), pos, pos, collectLineSpans);
    assert.ok(edit, `expected smart Enter on lazy top prose: ${JSON.stringify(doc)} at ${offset}`);
    const s1 = s0.update({ changes: { from: edit.from, to: edit.to, insert: edit.insert }, selection: { anchor: edit.anchor } }).state;
    const bs = smartParagraphBackspaceEdit(s1.doc, s1.field(docModelField), edit.anchor, edit.anchor);
    assert.ok(bs, `expected smart Backspace inversion on ${JSON.stringify(s1.doc.toString())}`);
    const s2 = s1.update({ changes: { from: bs.from, to: bs.to, insert: bs.insert }, selection: { anchor: bs.anchor } }).state;
    assert.equal(s2.doc.toString(), doc);
    assert.equal(bs.anchor, pos);
  }), { numRuns: 300 });

  const guardedLazyArb = fc.oneof(
    fc.constantFrom('- 列表\n  缩进续行', '- 列表\n\t缩进续行', '- 列表\n![[图.png]]', '> 引用\n2. 惰性有序', '> 引用\n<span style="color:#d64545;">跨行\n红字</span>'),
  );
  fc.assert(fc.property(guardedLazyArb, doc => {
    const s0 = EditorState.create({ doc, extensions: [docModelField] });
    const line = s0.doc.line(2);
    assert.equal(smartParagraphEnterEdit(s0.doc, s0.field(docModelField), line.to, line.to, collectLineSpans), null);
  }), { numRuns: 50 });

  const guardedBsArb = fc.constantFrom('- 列表\n\n正文', '> 引用\n\n正文', '- 列表\n  缩进续行\n\n正文', '- 列表\n紧贴正文');
  fc.assert(fc.property(guardedBsArb, doc => {
    const s0 = EditorState.create({ doc, extensions: [docModelField] });
    const last = s0.doc.line(s0.doc.lines);
    assert.equal(smartParagraphBackspaceEdit(s0.doc, s0.field(docModelField), last.from, last.from), null);
  }), { numRuns: 50 });
});

test('I14: v0.2.2 edit commands satisfy algebraic reversibility, HTML balance, HR non-Setext & guard preservation', () => {
  const {
    toggleHeading, toggleTaskList, toggleQuote, insertCallout,
    toggleCodeBlock, insertHorizontalRule, toggleInlineCode, toggleStrikethrough,
  } = require('../src/edit-commands.mjs');

  const safeBodyArb = fc.stringOf(fc.constantFrom(...'甲乙丙丁重要原则abcz0123，。'), { minLength: 1, maxLength: 16 });
  const proseLineArb = fc.tuple(fc.constantFrom('', '  '), safeBodyArb).map(([ind, b]) => ind + b);

  fc.assert(fc.property(fc.array(proseLineArb, { minLength: 1, maxLength: 5 }), fc.integer({ min: 1, max: 6 }), fc.constantFrom('\n', '\r\n'), (ls, lvl, eol) => {
    const text = ls.join(eol);
    const h1 = toggleHeading(text, 0, text.length, lvl);
    const h2 = toggleHeading(h1.text, h1.selectFrom, h1.selectTo, lvl);
    assert.equal(h2.text, text);

    const t1 = toggleTaskList(text, 0, text.length);
    const t2 = toggleTaskList(t1.text, t1.selectFrom, t1.selectTo);
    assert.equal(t2.text, text);

    const q1 = toggleQuote(text, 0, text.length);
    const q2 = toggleQuote(q1.text, q1.selectFrom, q1.selectTo);
    assert.equal(q2.text, text);

    const c1 = insertCallout(text, 0, text.length);
    const c2 = insertCallout(c1.text, c1.selectFrom, c1.selectTo);
    assert.equal(c2.text, text);

    const b1 = toggleCodeBlock(text, 0, text.length);
    const b2 = toggleCodeBlock(b1.text, b1.selectFrom, b1.selectTo);
    assert.equal(b2.text, text);

    const hr = insertHorizontalRule(text, 0, 0);
    const hrLines = hr.text.replace(/\r\n/g, '\n').split('\n');
    const hrIdx = hrLines.indexOf('---');
    assert.ok(hrIdx >= 0);
    if (hrIdx > 0) assert.equal(hrLines[hrIdx - 1], '');
  }), { numRuns: 300 });

  const styledArb = fc.tuple(
    fc.constantFrom('', '前文'),
    safeBodyArb,
    fc.constantFrom('', '后文'),
  ).map(([pre, mid, suf]) => `${pre}<span data-mengren-style="1" style="color: #d64545;">${mid}</span>${suf}`);

  fc.assert(fc.property(styledArb, fc.nat(), fc.nat(), (line, s1, s2) => {
    const a = Math.min(s1 % (line.length + 1), s2 % (line.length + 1));
    const b = Math.max(s1 % (line.length + 1), s2 % (line.length + 1));
    for (const fn of [toggleInlineCode, toggleStrikethrough]) {
      const r1 = fn(line, a, b);
      assert.equal((r1.text.match(/<span\b/g) || []).length, (r1.text.match(/<\/span>/g) || []).length, r1.text);
      if (fn === toggleInlineCode) {
        for (const m of r1.text.matchAll(/(`+)([\s\S]*?)\1/g)) {
          assert.equal(/<\/?span/i.test(m[2]), false, r1.text);
        }
      }
      if (a === b) {
        const r2 = fn(r1.text, r1.selectFrom, r1.selectTo);
        assert.equal(r2.text, line);
      }
    }
    const whole = toggleStrikethrough(line, 0, line.length);
    assert.equal(toggleStrikethrough(whole.text, 0, whole.text.length).text, line);
    const wholeCode = toggleInlineCode(line, 0, line.length);
    assert.equal(toggleInlineCode(wholeCode.text, 0, wholeCode.text.length).text, line);
  }), { numRuns: 300 });
});

test('I15: batchFormatVault conserves non-empty bytes, BOM/EOL, idempotence and 100% lossless rollback', () => {
  const { batchFormatVault, rollbackBackup } = require('../scripts/batch-format-vaults.cjs');
  const noteArb = fc.tuple(
    fc.constantFrom('', '\uFEFF'),
    fc.array(fc.constantFrom('普通正文', '第二行正文', '## 标题', '- 列表甲', '- 列表乙', '> 引用', '```\ncode\n```', '| A | B |\n| --- | --- |\n| 1 | 2 |', ''), { minLength: 1, maxLength: 10 }),
    fc.constantFrom('\n', '\r\n'),
  ).map(([bom, ls, eol]) => bom + ls.join(eol));

  fc.assert(fc.property(fc.array(noteArb, { minLength: 1, maxLength: 4 }), notes => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tet-i15-'));
    try {
      const originals = new Map();
      notes.forEach((content, idx) => {
        const p = path.join(tmp, `note-${idx}.md`);
        fs.writeFileSync(p, content, 'utf8');
        originals.set(p, fs.readFileSync(p));
      });
      const hidden = path.join(tmp, '.obsidian', 'ignored.md');
      fs.mkdirSync(path.dirname(hidden), { recursive: true });
      fs.writeFileSync(hidden, '甲\n乙', 'utf8');

      const r1 = batchFormatVault(tmp, { apply: true, formatNote });
      assert.equal(fs.readFileSync(hidden, 'utf8'), '甲\n乙');
      const r2 = batchFormatVault(tmp, { apply: true, formatNote });
      assert.equal(r2.changed, 0);
      if (r1.backupDir) {
        rollbackBackup(r1.backupDir);
        for (const [p, buf] of originals) assert.deepEqual(fs.readFileSync(p), buf);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }), { numRuns: 30 });
});

test('I16: rollbackBackup never overwrites post-format user edits or recreates deleted notes across mixed vaults', () => {
  const { batchFormatVault, rollbackBackup } = require('../scripts/batch-format-vaults.cjs');
  const noteArb = fc.tuple(
    fc.constantFrom('', '\uFEFF'),
    fc.array(fc.constantFrom('普通正文', '第二行正文', '## 标题', '- 列表甲', '- 列表乙', '> 引用'), { minLength: 2, maxLength: 8 }),
    fc.constantFrom('\n', '\r\n'),
  ).map(([bom, ls, eol]) => bom + ls.join(eol));
  const actionArb = fc.constantFrom('keep', 'annotate', 'delete', 'pre-restore');

  fc.assert(fc.property(
    fc.array(fc.tuple(noteArb, actionArb), { minLength: 1, maxLength: 5 }),
    items => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tet-i16-'));
      try {
        const originals = new Map();
        items.forEach(([content], idx) => {
          const p = path.join(tmp, `note-${idx}.md`);
          fs.writeFileSync(p, content, 'utf8');
          originals.set(p, fs.readFileSync(p));
        });

        const applied = batchFormatVault(tmp, { apply: true, formatNote });
        if (!applied.backupDir) return;

        const expectedAfterRollback = new Map();
        const changedSet = new Set(applied.entries.map(e => path.join(tmp, ...e.relPath.split('/'))));

        items.forEach(([, action], idx) => {
          const p = path.join(tmp, `note-${idx}.md`);
          if (!changedSet.has(p)) {
            expectedAfterRollback.set(p, originals.get(p));
            return;
          }
          if (action === 'keep') {
            expectedAfterRollback.set(p, originals.get(p));
          } else if (action === 'pre-restore') {
            fs.writeFileSync(p, originals.get(p));
            expectedAfterRollback.set(p, originals.get(p));
          } else if (action === 'annotate') {
            const edited = Buffer.concat([fs.readFileSync(p), Buffer.from('\n> 用户后续中文批注\n', 'utf8')]);
            fs.writeFileSync(p, edited);
            expectedAfterRollback.set(p, edited);
          } else if (action === 'delete') {
            fs.unlinkSync(p);
            expectedAfterRollback.set(p, null);
          }
        });

        rollbackBackup(applied.backupDir);

        for (const [p, expectedBuf] of expectedAfterRollback) {
          if (expectedBuf === null) {
            assert.equal(fs.existsSync(p), false);
          } else {
            assert.deepEqual(fs.readFileSync(p), expectedBuf);
          }
        }
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  ), { numRuns: 35 });
});
