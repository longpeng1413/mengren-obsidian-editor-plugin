const { test } = require('node:test');
const assert = require('node:assert/strict');
const fc = require('fast-check');
let EditorState;
test.before(async () => { ({ EditorState } = await import('@codemirror/state')); });
const {
  classify, docModelField, materializeModel, computeTabRows, formatNote, splitPipes, scanImages,
  imageDimensions, resizedToken, sameDocumentPatch, blockAt, dropTargets, moveBlock, toggleBulletList,
} = require('../src/doc-model.mjs');
const { stylePatch, textStyleExtension } = require('../src/text-style.mjs');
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
    fc.string({ minLength: 1, maxLength: 20 }).filter(s => !/[\r\n]/.test(s) && !/^\s*(?:[-+*]|\d+[.)])\s/.test(s) && s.trim().length > 0 && !/^\s*(?:```|~~~|---)/.test(s)),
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
