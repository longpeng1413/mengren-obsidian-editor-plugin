const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { Lexer } = require('marked');
const { classify, docModelField } = require('../src/doc-model.mjs');
const { textStyleExtension } = require('../src/text-style.mjs');

(async () => {
const { EditorState } = await import('@codemirror/state');

const chunk = [
  '## 第 {N} 节 · 交易结构复盘',
  '',
  '这是一个包含 **<span data-mengren-style="1" style="color: #d64545;">关键风控规则</span>** 的普通段落，附带时间区间 [15:24–15:58] 与普通说明。',
  '',
  '- 顶层条目 {N}',
  '\t- Tab 嵌套子条目 A',
  '\t- Tab 嵌套子条目 B',
  '',
  '```js',
  'const riskRatio = 0.02;',
  'function check(x) { return x > 0; }',
  '```',
  '',
  '| 维度 | 数值 | 说明 |',
  '| --- | --- | --- |',
  '| 盈亏比 | 3.2 | ![[附件/图.png\\|320]] |',
  '',
].join('\n');

const blocks = [];
for (let i = 1; i <= 2400; i++) blocks.push(chunk.replaceAll('{N}', String(i)));
const bigDoc = blocks.join('\n');
const lineCount = bigDoc.split('\n').length;
const byteSize = Buffer.byteLength(bigDoc, 'utf8');
assert.ok(lineCount >= 40000, `Expected >= 40000 lines, got ${lineCount}`);
assert.ok(byteSize > 1024 * 1024, `Expected > 1 MB, got ${byteSize}`);

const baseRuns = 10;
const tBase0 = performance.now();
for (let i = 0; i < baseRuns; i++) {
  classify(bigDoc); classify(bigDoc); classify(bigDoc); classify(bigDoc);
  new Lexer({ gfm: true }).lex(bigDoc);
}
const baselineAvgMs = (performance.now() - tBase0) / baseRuns;

let state = EditorState.create({ doc: bigDoc, extensions: [docModelField, ...textStyleExtension()] });
const chunkLines = chunk.split('\n').length;
const midBaseLine = 1200 * chunkLines; // 1-based line of "## 第 1201 节"
const complexLineNum = midBaseLine + 3; // **<span>...</span>** + [15:24–15:58]
const listLineNum = midBaseLine + 5;    // - 顶层条目 1201
assert.ok(state.doc.line(complexLineNum).text.includes('<span'));
assert.ok(state.doc.line(listLineNum).text.startsWith('- 顶层条目'));

// Warm up
const midPos = state.doc.line(midBaseLine + 1).from + 4;
for (let i = 0; i < 20; i++) state = state.update({ selection: { anchor: midPos + (i % 5) } }).state;
for (let i = 0; i < 10; i++) {
  const p = state.doc.line(listLineNum).to;
  state = state.update({ changes: { from: p, to: p, insert: 'a' } }).state;
}

const bench = (runs, fn) => {
  const t0 = performance.now();
  for (let i = 0; i < runs; i++) fn(i);
  const avg = (performance.now() - t0) / runs;
  return { avg, speedup: baselineAvgMs / Math.max(avg, 1e-6) };
};

// 1) Cursor move / viewport refresh (!docChanged)
const g1 = bench(500, i => {
  state = state.update({ selection: { anchor: midPos + (i % 10) } }).state;
  state.field(docModelField);
});

// 2) Typing at end of `- ` list line
const g2 = bench(200, () => {
  const l = state.doc.line(listLineNum);
  state = state.update({ changes: { from: l.to, to: l.to, insert: 'x' } }).state;
  state.field(docModelField);
});

// 3) Typing at end of complex **<span>...</span>** + [15:24–15:58] paragraph line
const g3 = bench(200, () => {
  const l = state.doc.line(complexLineNum);
  state = state.update({ changes: { from: l.to, to: l.to, insert: 'y' } }).state;
  state.field(docModelField);
});

// 4) Pressing Enter in list to insert `\n- 新条目`
let enterLine = listLineNum;
const g4 = bench(150, i => {
  const l = state.doc.line(enterLine);
  state = state.update({ changes: { from: l.to, to: l.to, insert: `\n- 新条目${i}` } }).state;
  state.field(docModelField);
  enterLine++;
});

console.log('=== Mengren Editor 性能基准门禁报告 (4项反特调) ===');
console.log(`压测文档规模: ${lineCount} 行 (${(byteSize / 1024 / 1024).toFixed(2)} MB)`);
console.log(`旧架构基线 (4x全量classify + marked全文编译): ${baselineAvgMs.toFixed(2)} ms / 次`);
const rows = [
  ['1. 光标移动/视口刷新 (!docChanged)', g1, 0.10],
  ['2. `- ` 无序列表行末尾打字', g2, 1.00],
  ['3. **<span> + [区间] 复杂行打字', g3, 1.00],
  ['4. 列表中按 Enter 插入 \\n- 新条目', g4, 1.50],
];
for (const [label, r, limit] of rows) {
  console.log(`${label}: ${r.avg.toFixed(4)} ms / 次 (提速 ${Math.round(r.speedup)}x, 门禁 < ${limit} ms)`);
  assert.ok(r.avg < limit, `${label} avg ${r.avg.toFixed(4)} ms must be < ${limit} ms`);
  assert.ok(r.speedup >= 100, `${label} speedup ${r.speedup.toFixed(1)}x must be >= 100x`);
}
})();
