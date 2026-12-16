const {test}=require('node:test');
const assert=require('node:assert/strict');
const {classify,blankSpacing,paintedGaps,formatNote,scanImages,imageDimensions,resizedToken,sameDocumentPatch,splitPipes,dragSize,tableCellRange,toggleBulletList}=require('../src/doc-model.mjs');
const {stylePatch}=require('../src/text-style.mjs');
const {
  TEXT_LH, WIDTHS, SIZES, COLORS, SHAPES, DEFAULT_PREFS, MIN_CROP,
  clamp, fullCrop, cropOrNull, markFactor, strokePx, erasePx, textPx,
  fitScale, textBox, arrowTips, hitText, eraseTexts, mirrorItems, mirrorCrop, cropDrag,
  cropRect, hasChanges, aspectChanged, snapshotOf, restoreFrom, widthLabel, sizeLabel,
  sanitizePrefs, mimeFor, normalizedMime, refusalFor, sizeWarning,
}=require('../src/image-editor.mjs');

test('one separator collapses; each additional saved plain blank stays visible',()=>{
  for(let count=1;count<=4;count++) {
    const text='前文'+ '\n'.repeat(count+1)+'后文';
    const gaps=blankSpacing(classify(text));
    assert.equal(gaps.rows.size,count-1);
    assert.equal(gaps.runs.reduce((n,r)=>n+r.extra,0),count-1);
    assert.equal(formatNote(text).text,text);
    assert.equal(blankSpacing(classify(text.replace(/\n/g,'\r\n'))).rows.size,count-1);
  }
  assert.equal(blankSpacing(classify('前文\n')).rows.size,0);
  assert.equal(blankSpacing(classify('前文\n\n')).rows.size,0);
  assert.equal(blankSpacing(classify('前文\n\n\n')).rows.size,1);
  assert.equal(blankSpacing(classify('\n\n正文')).rows.size,2);
});

test('extra-blank calculation does not reinterpret YAML, fences, HTML, quotes or indented code',()=>{
  for(const text of ['---\n\n\na: 1\n---','```\n\n\n```','<div>\n\n</div>','> 引用\n>\n>\n> 续行','    code\n\n\n    more']) {
    assert.equal(blankSpacing(classify(text)).rows.size,0,text);
  }
});

test('painted code, quote and Callout edges restore half the visible prose gap outside their paint',()=>{
  const gaps=text=>{const g=paintedGaps(classify(text));return {blanks:[...g.blanks],above:[...g.above],below:[...g.below]};};
  const table='| 层次 | 职责 |\n| --- | --- |\n| 甲 | 乙 |';
  // One half per painted side on the first separator; prose and lists keep their own padding.
  const mixed='正文\n\n```text\n代码\n```\n\n> 引用\n\n正文';
  assert.deepEqual(gaps(mixed),{blanks:[[1,1],[5,2],[7,1]],above:[],below:[]});
  assert.deepEqual(gaps(mixed.replace(/\n/g,'\r\n')),gaps(mixed));
  assert.deepEqual(gaps('> [!note] 提示\n> 内容\n\n'+table+'\n\n~~~\n代码\n~~~').blanks,[[2,1],[6,1]]);
  // Tables, images, headings, lists, Tab rows and prose alone need no restored half.
  for(const text of ['正文\n\n'+table+'\n\n- 列表','## 标题\n\n![[图.png]]\n\n'+table,'\t知识行\n\n正文']) assert.deepEqual(gaps(text),{blanks:[],above:[],below:[]},text);
  // Extra blanks keep N-1 visible rows; the first separator carries the half.
  const extra='```\n代码\n```\n\n\n正文';
  assert.deepEqual(gaps(extra).blanks,[[3,1]]);
  assert.deepEqual([...blankSpacing(classify(extra)).rows],[4]);
  // Without a blank line, the unpainted line touching the paint gets the space.
  assert.deepEqual(gaps('正文\n```\n代码\n```\n## 标题\n> 引用\n\n正文'),{blanks:[[6,1]],above:[4],below:[0,4]});
  // Lazy quote prose belongs to the quote; tables touching paint keep their own padding.
  assert.deepEqual(gaps('> 引用\n懒续行\n\n正文').blanks,[[2,1]]);
  assert.deepEqual(gaps('```\n代码\n```\n'+table),{blanks:[],above:[],below:[]});
  // Indented quotes and code inside lists keep list spacing, as in Reading/PDF.
  assert.deepEqual(gaps('- 列表\n  ```\n  代码\n  ```\n\n  > 引用\n\n正文'),{blanks:[],above:[],below:[]});
  // Tab knowledge runs given by the layout are painted (blank rows inside a run
  // belong to it); horizontal rules carry their own padding like images.
  const tab=(text,rows)=>{const g=paintedGaps({...classify(text),tabRows:new Set(rows)});return {blanks:[...g.blanks],above:[...g.above],below:[...g.below]};};
  assert.deepEqual(tab('正文\n\n\t知识一\n\n\t知识二\n\n正文',[2,3,4]),{blanks:[[1,1],[5,1]],above:[],below:[]});
  assert.deepEqual(tab('## 标题\n\n\t知识\n\n```\n代码\n```',[2]),{blanks:[[1,1],[3,2]],above:[],below:[]});
  assert.deepEqual(tab('\t知识\n## 标题',[0]),{blanks:[],above:[1],below:[]});
  assert.deepEqual(gaps('![[图.png]]\n\n---\n\n正文'),{blanks:[],above:[],below:[]});
  assert.deepEqual(gaps('```\n代码\n```\n***\n> 引用\n\n---'),{blanks:[[5,1]],above:[],below:[]});
  // A trailing caret position is not a separator; source text is never rewritten.
  assert.deepEqual(gaps('```\n代码\n```\n').blanks,[]);
  assert.equal(formatNote(mixed).text,mixed);
});

test('image dimension input reads wiki, Markdown, references and escaped table alt safely',()=>{
  for(const source of ['![[图.png|280x150]]','![图|280x150](<附件/图.png>)','| 图 |\n| --- |\n| ![图\\|280x150](图.png) |','![图|280x150][id]\n\n[id]: 图.png']) {
    assert.deepEqual(imageDimensions(scanImages(source)[0]),{width:280,height:150});
  }
  assert.deepEqual(imageDimensions(scanImages('![280](图.png)')[0]),{width:280,height:null});
  assert.equal(imageDimensions(scanImages('![[图.png|别名280]]')[0]),null);
  assert.equal(imageDimensions(scanImages('![图](图片280x150.png)')[0]),null);
});

test('prose paragraphs, heading, image and top-level list acquire standard blank lines',()=>{
  const input='# 计划\n风险预算\n执行规则\n![[图.png]]\n- 入场\n- 出场\n';
  assert.equal(formatNote(input).text,'# 计划\n\n风险预算\n\n执行规则\n\n![[图.png]]\n\n- 入场\n\n- 出场\n');
});
test('formatter is idempotent and preserves CRLF and final newline',()=>{
  const once=formatNote('正文一\r\n正文二\r\n').text;
  assert.equal(once,'正文一\r\n\r\n正文二\r\n');assert.equal(formatNote(once).text,once);
});
test('indented list paragraphs are metadata, not opaque code; independent code is preserved',()=>{
  const d=classify('- A\n  child\n\n  second\n\n- B\n\noutside\n\n\tcode\n\n\tmore');
  assert.equal(d.continuations[1],true);assert.equal(d.continuations[3],true);
  assert.equal(d.indentedCode[9],true);assert.equal(d.indentedCode[10],true);assert.equal(d.indentedCode[11],true);
  assert.deepEqual(classify('  prose\n   prose').kinds,['prose','prose']);
  assert.deepEqual(classify('prose\n\tsoft line').kinds,['prose','prose']);
});
test('explicit indented paragraph formatting inserts only blanks and is idempotent',()=>{
  const text='- A\n  paragraph one\n  paragraph two\n  - nested\n    child\n\n    [link]: x\n        "title"';
  const opts={splitIndentedListParagraphs:true};
  const out=formatNote(text,opts).text;
  assert.equal(out,'- A\n\n  paragraph one\n\n  paragraph two\n  - nested\n\n    child\n\n    [link]: x\n        "title"');
  assert.equal(formatNote(out,opts).text,out);
  assert.equal(formatNote('- A\n  child\noutside',opts).text,'- A\n\n  child\n\noutside');
  for(const input of ['- A\n      code\n      more','- A\n  **multi\n  line**','- A\n  line  \n  break','> quote\n> continuation','\tcode\n\tmore']) assert.equal(formatNote(input,opts).text,input);
});

test('quote followed immediately by a heading and list releases the protected region',()=>{
  const input='## 第一节\n> 第一段引用\n## 第二节\n> 第二段引用\n- 列表一\n- 列表二\n\n正文';
  const data=classify(input);
  assert.deepEqual(data.kinds,['heading','protected','heading','protected','list','list','blank','prose']);
  assert.deepEqual(data.quotes,[false,true,false,true,false,false,false,false]);
  const formatted=formatNote(input).text;
  assert.equal(formatted,'## 第一节\n\n> 第一段引用\n\n## 第二节\n\n> 第二段引用\n\n- 列表一\n\n- 列表二\n\n正文');
  assert.equal(formatNote(formatted).text,formatted);
});

test('valid quote lazy prose, Callouts, quoted headings and nested quote children remain intact',()=>{
  for(const text of ['> 引用正文\n合法的惰性续行\n仍是引用正文','> [!note] 标题\n> 引用正文\n合法续行','- 父级\n  > 子级引用\n  > 第二行','> # 引用内标题\n> 引用内正文']) assert.equal(formatNote(text).text,text);
  assert.deepEqual(classify('> # 引用标题\n外部正文').kinds,['protected','prose']);
  assert.deepEqual(classify('>\n外部正文').kinds,['protected','prose']);
});

test('quote state ends at fences, thematic breaks, HTML and ordered-list interruptions',()=>{
  for(const middle of ['```\n代码\n```','---','<div>\nHTML\n</div>','1. 外部列表']) {
    const text='> 引用\n'+middle+'\n\n外部正文';
    const data=classify(text);assert.equal(data.quotes[1],false,middle);assert.equal(data.kinds.at(-1),'prose');
  }
  assert.equal(classify('> 引用\n2. 合法的惰性续行').quotes[1],true);
  assert.equal(classify('> 引用\n    合法的缩进续行').quotes[1],true);
});

test('heading ends a list continuation; genuine lazy list prose is marked without a new paragraph',()=>{
  const data=classify('- 列表\n惰性续行\n## 新标题\n新正文');
  assert.deepEqual(data.kinds,['list','protected','heading','prose']);
  assert.deepEqual(data.continuations,[false,true,false,false]);
  assert.equal(formatNote('- 列表\n续行',{splitProseLines:false}).text,'- 列表\n续行');
});

test('explicit per-line mode separates top-level list from prose but protects nested/lazy-preserve modes',()=>{
  const input='- A\n- B\n后续正文';
  assert.equal(formatNote(input).text,'- A\n\n- B\n\n后续正文');
  assert.equal(formatNote(input,{splitProseLines:false}).text,'- A\n\n- B\n后续正文');
  assert.equal(formatNote('- A\n  - B\n嵌套的惰性续行').text,'- A\n  - B\n嵌套的惰性续行');
  const formatted=formatNote(input).text;assert.equal(formatNote(formatted).text,formatted);
});
test('YAML, fences, callouts, nested lists, reference definitions and HTML are preserved',()=>{
  const cases=[
    '---\ntags: [交易]\naliases:\n  - 测试\n---\n',
    '```js\nlet x=1;\n![[fake.png]]\n```',
    '~~~~\n```\n![[fake.png]]\n~~~~',
    '> [!warning] 风险\n> 第一段\n> - 注意\n>   - 第二项',
    '> 引用\n合法的惰性续行\n不能插入空行',
    '- 主项目\n  - 子项目 A\n  - 子项目 B\n    续行内容',
    '[链接]: <Attachments/附件.pdf>\n    "标题"',
    '<div>\n正文\n正文\n</div>',
    '<!--\n正文\n正文\n-->',
    '$$\na+b\nc+d\n$$',
    '标题\n====',
  ];
  for(const input of cases) assert.equal(formatNote(input).text,input,input);
});
test('hard breaks and optional soft-line preservation',()=>{
  assert.equal(formatNote('第一行  \n第二行').text,'第一行  \n第二行');
  assert.equal(formatNote('第一行\\\n第二行').text,'第一行\\\n第二行');
  assert.equal(formatNote('第一行\n第二行',{splitProseLines:false}).text,'第一行\n第二行');
});
test('multiline inline code, emphasis, inline HTML and links are not split',()=>{
  for(const input of ['`第一行\n第二行`','**第一行\n第二行**','<span style="color: #d64545;">第一行\n第二行</span>','[第一行\n第二行](链接.md)']) assert.equal(formatNote(input).text,input);
});
test('tables nested in lists and quotes escape inserted image size pipes',()=>{
  for(const prefix of ['  ','> ']) {
    const text=(prefix==='  '?'- 项目\n':'')+[prefix+'| A | B |',prefix+'| --- | --- |',prefix+'| A | ![[图.png]] |'].join('\n');
    const token=scanImages(text)[0];assert.ok(token.inTable);
    assert.ok(sameDocumentPatch(text,token,resizedToken(token,320)).includes('图.png\\|320'));
  }
});
test('table source is untouched and table boundaries separated',()=>{
  const table='| 内容 | 图片 |\n| --- | --- |\n| 测试 | ![[中文 路径.png\\|320]] |';
  assert.equal(formatNote('正文\n'+table+'\n后续').text,'正文\n\n'+table+'\n\n后续');
});
test('formatter adds blank before sibling after nested items without reindenting',()=>{
  const input='- A\n  - a\n  - b\n- B';
  assert.equal(formatNote(input).text,'- A\n  - a\n  - b\n\n- B');
});
test('Tab-indented nested list items are list lines like space-indented ones',()=>{
  const input='- 中继行情必须等：\n\t- 1.高位空消化\n\t  续行\n\t- 2.归零轴\n\t\t- 更深一层\n- B';
  const d=classify(input);
  assert.deepEqual(d.kinds,['list','list','protected','list','list','list']);
  assert.equal(d.continuations[2],true);
  assert.deepEqual(d.kinds,classify(input.replace(/\t/g,'    ')).kinds);
  assert.equal(formatNote(input).text,input.replace('\n- B','\n\n- B'));
  // Outside a list a Tab-indented marker stays an indented block / prose line.
  assert.deepEqual(classify('正文\n\n\t- 知识行').indentedCode,[false,false,true]);
  assert.deepEqual(classify('正文\n\t- 软换行').kinds,['prose','prose']);
});
test('an unpaired ** or ~~ does not protect the lists and blocks after it',()=>{
  const input='- **规律**——见后面的复盘**\n\t- 子项\n\n---\n\n- 第一条\n- ~~删除~~\n\t- 子项\n- 中间**加粗**结尾\n- 最后';
  const d=classify(input);
  assert.deepEqual(d.kinds,['list','list','blank','protected','blank','list','list','list','list','list']);
  // Emphasis that really wraps inside one paragraph or list item stays protected.
  assert.deepEqual(classify('前文**跨行\n加粗**后文').kinds,['protected','protected']);
  assert.deepEqual(classify('- 项目**跨行\n  加粗**结尾\n- 下一项').kinds,['protected','protected','list']);
  assert.equal(formatNote('前文**跨行\n加粗**后文').text,'前文**跨行\n加粗**后文');
});
test('fences, YAML, inline code and comments produce no image matches',()=>{
  const input='---\nexample: ![[fake.png]]\n---\n```\n![[fake.png]]\n```\n`![[fake.png]]`\n<!-- ![[fake.png]] -->\n![[real.png]]';
  assert.deepEqual(scanImages(input).map(x=>x.target),['real.png']);
});
test('indented list and quote images remain editable',()=>{
  assert.deepEqual(scanImages('- A\n  ![[附件/图.png]]\n\n> ![[引用图.png]]').map(x=>x.target),['附件/图.png','引用图.png']);
});
test('all internal image width changes preserve Chinese paths and fragments',()=>{
  const token=scanImages('前文 ![[附件/中文 图片.png#outline|200]] 后文')[0];
  assert.equal(resizedToken(token,320),'![[附件/中文 图片.png#outline|320]]');
});
test('Excalidraw native alignment survives width and free-size changes',()=>{
  for(const input of ['![[绘图.excalidraw|120|left]]','![[绘图.excalidraw.md|120x80|left]]']) {
    const token=scanImages(input)[0];
    assert.equal(resizedToken(token,320,220),input.replace(/120(?:x80)?/,'320x220'));
  }
  assert.equal(resizedToken(scanImages('![[绘图.excalidraw|right-wrap]]')[0],320),'![[绘图.excalidraw|320|right-wrap]]');
});
test('Markdown images preserve nested destination parentheses and titles',()=>{
  const input='![交易图](<附件/图 (1).png> "说明")';
  assert.equal(resizedToken(scanImages(input)[0],320),'![交易图|320](<附件/图 (1).png> "说明")');
  const nested='![图](https://example.com/a(b).png "标题")';
  assert.equal(resizedToken(scanImages(nested)[0],320),'![图|320](https://example.com/a(b).png "标题")');
});
test('old numeric-only alt dimension is replaced, not retained as fake alias',()=>{
  assert.equal(resizedToken(scanImages('![250](https://example.com/a.png)')[0],320),'![320](https://example.com/a.png)');
});
test('reference images resize alt and preserve definitions',()=>{
  for(const input of ['![描述][chart]\n\n[chart]: 图.png','![chart][]\n\n[chart]: 图.png']) {
    const token=scanImages(input)[0];assert.ok(token);
    const replaced=resizedToken(token,300);
    assert.equal(replaced,input.startsWith('![描述]') ? '![描述|300][chart]' : '![chart|300][chart]');
  }
});
test('wiki alias converts to readable native Markdown and correct relative path',()=>{
  const token=scanImages('![[图.png|别名]]')[0];
  const output=resizedToken(token,320,null,{resolvedPath:'附件/图.png',notePath:'笔记/今日.md'});
  assert.equal(output,'![别名|320](<../%E9%99%84%E4%BB%B6/%E5%9B%BE.png>)');
  assert.throws(()=>resizedToken(token,320),/解析/);
});
test('table internal, Markdown, reference and Excalidraw images retain exact column count',()=>{
  for(const image of ['![[图.png]]','![图](附件/图.png)','![[绘图.excalidraw\\|120\\|left]]','![说明\\|200](图.png)']) {
    const input='| 标签 | 图片 |\n| --- | --- |\n| 风险 | '+image+' |';
    const token=scanImages(input)[0];assert.ok(token.inTable);
    const replacement=resizedToken(token,320,220);
    assert.ok(replacement.includes('\\|320x220'));
    const output=sameDocumentPatch(input,token,replacement);
    assert.equal(splitPipes(output.split('\n')[2]).length,2);
  }
});
test('table alias conversion escapes all pipe characters',()=>{
  const input='| 标签 | 图片 |\n| --- | --- |\n| A | ![[图.png\\|说明]] |';
  const token=scanImages(input)[0];
  const output=sameDocumentPatch(input,token,resizedToken(token,320,null,{resolvedPath:'图.png',notePath:'A.md'}));
  assert.ok(output.includes('![说明\\|320]'));assert.equal(splitPipes(output.split('\n')[2]).length,2);
});
test('table separator guard and stale token guard reject unsafe patches',()=>{
  const input='| A | B |\n| --- | --- |\n| A | ![[图.png]] |';
  const token=scanImages(input)[0];
  assert.throws(()=>sameDocumentPatch(input,token,'![[图.png|320]]'),/列数/);
  assert.throws(()=>sameDocumentPatch('新增'+input,token,'x'),/已变化/);
});
test('repeated image patch edits only selected occurrence',()=>{
  const text='![[图.png]]\n\n![[图.png]]';const token=scanImages(text)[1];
  assert.equal(sameDocumentPatch(text,token,resizedToken(token,320)),'![[图.png]]\n\n![[图.png|320]]');
});
test('native table widget anchor maps each rendered row and column to exact source',()=>{
  const text='![[图.png]]\n\n| A | B |\n| --- | --- |\n| a | ![[图.png\\|180]] |\n| b | ![[图.png\\|180]] |';
  const anchor=text.indexOf('| A'),tokens=scanImages(text);
  const cell=tableCellRange(text,anchor,2,1);
  assert.equal(tokens.filter(t=>t.start>=cell.from&&t.end<=cell.to)[0].start,tokens[2].start);
  assert.equal(cell.count,2);assert.equal(tableCellRange(text,0,1,1),null);
});
test('all four corners maintain aspect ratio; Alt permits free dimensions',()=>{
  for(const [corner,dx,dy] of [['se',100,10],['sw',-100,10],['ne',100,-10],['nw',-100,-10]]) assert.deepEqual(dragSize({width:200,height:100},dx,dy,corner,false),{width:300,height:150});
  assert.deepEqual(dragSize({width:200,height:100},100,10,'se',true),{width:300,height:110});
});
test('invalid dimensions and injected color values are rejected',()=>{
  const token=scanImages('![[图.png]]')[0];
  assert.throws(()=>resizedToken(token,NaN));assert.throws(()=>resizedToken(token,10));assert.throws(()=>resizedToken(token,300,-1));
  assert.throws(()=>stylePatch('风险',0,2,'color','#fff;position:fixed'));
});
test('text color replace and nested three-style clear',()=>{
  let text='风险';let start=0,end=2;
  for(const [kind,value] of [['color','#d64545'],['color','#367bd6'],['highlight','#ffe1bd'],['underline',null]]) {
    const patch=stylePatch(text,start,end,kind,value);
    text=text.slice(0,patch.from)+patch.text+text.slice(patch.to);start=patch.selectFrom;end=patch.selectTo;
  }
  assert.equal((text.match(/<span/g)||[]).length,1);
  const patch=stylePatch(text,start,end,'clear');
  assert.equal(text.slice(0,patch.from)+patch.text+text.slice(patch.to),'风险');
});
test('underline toggles; multi-block text is not wrapped in invalid HTML',()=>{
  assert.equal(stylePatch('<u>风险</u>',3,5,'underline').text,'风险');
  assert.throws(()=>stylePatch('第一段\n\n第二段',0,8,'color','#d64545'),/跨段落/);
});

test('highlight preserves explicitly colored text and clear accepts that foreground',()=>{
  const text='<span style="color: #d64545;"><u>风险</u></span>',start=text.indexOf('风险');
  const patch=stylePatch(text,start,start+2,'highlight','#ffe1bd');
  assert.ok(patch.text.includes('color: #d64545;'));
  const next=text.slice(0,patch.from)+patch.text+text.slice(patch.to);
  const clear=stylePatch(next,patch.selectFrom,patch.selectTo,'clear');
  assert.equal(next.slice(0,clear.from)+clear.text+next.slice(clear.to),'风险');
});
test('clear covers selected legacy siblings but never changes unselected siblings or third-party HTML',()=>{
  const text='<u>A</u> + <u>B</u>';
  assert.equal(stylePatch(text,0,text.length,'clear').text,'A + B');
  assert.equal(stylePatch(text,3,4,'clear').text,'A + <u>B</u>');
  const custom='<span class="custom">风险</span>';
  assert.equal(stylePatch(custom,0,custom.length,'clear').text,custom);
});

const {speechSegments,segmentAt}=require('../src/speech.mjs');
test('read-aloud sentences skip metadata, code, math, comments, URLs and embeds, keeping source offsets',()=>{
  const text=['---','tags: [甲]','---','# 标题 #标签','> [!note] 提示标题','> 引用，含[[笔记/甲.md#小节|别名]]和[[乙#二级]]。','','```js','const a=1;','```',
    '正文$x^2$公式%%注释%%，[文字](https://a.com)，网址 https://b.com/x 结束。![[图.png]]![说明](c.png)','| 层次 | 职责 |','| --- | --- |','| 甲 | 乙 |','',
    '**粗体**和==高亮==和<span data-mengren-style="1" style="color:red">红字</span>。Hello world. Next one!','$$','E=mc^2','$$','- [ ] 任务 ^abc123','\t知识行[^1]','***','<!-- 多行','注释 -->尾巴'].join('\n');
  const s=speechSegments(text);
  assert.deepEqual(s.map(x=>x.text),['标题','提示标题','引用，含别名和乙 二级。','正文公式，文字，网址 结束。','层次 ， 职责','甲 ， 乙','粗体和高亮和红字。','Hello world.','Next one!','任务','知识行','尾巴']);
  // Offsets point at the first and last spoken characters in the source.
  for(const x of s) {assert.equal(text[x.from],x.text[0]);assert.equal(text[x.to-1],x.text.at(-1));}
  assert.equal(text.slice(s[2].from,s[2].to),'引用，含[[笔记/甲.md#小节|别名]]和[[乙#二级]]。');
  // CRLF and a restricted range (selection / from here) keep the same offsets.
  const crlf=speechSegments(text.replace(/\n/g,'\r\n'));
  assert.deepEqual(crlf.map(x=>x.text),s.map(x=>x.text));
  const from=text.indexOf('公式'),to=text.indexOf('网址');
  assert.deepEqual(speechSegments(text,{start:from,end:to}).map(x=>x.text),['公式，文字']);
  assert.equal(segmentAt(s,text.indexOf('含')),2);
  assert.equal(segmentAt(s,text.length),s.length);
});
test('long read-aloud sentences split at a soft break, never mid-word when avoidable',()=>{
  const clause='这是一段很长的说明文字';
  const text=Array(12).fill(clause).join('，')+'。';
  const s=speechSegments(text);
  assert.ok(s.length>1);
  for(const x of s) {assert.ok(x.text.length<=80,x.text);assert.ok(x.text.endsWith('，')||x.text.endsWith('。')||x.text.endsWith('文字'),x.text);}
  assert.equal(s.map(x=>x.text).join('').replace(/，/g,''),text.replace(/[，]/g,''));
  // Closing quotes stay with their sentence; unclosed fences silence the rest.
  assert.deepEqual(speechSegments('他说：“好。”然后走了。').map(x=>x.text),['他说：“好。”','然后走了。']);
  assert.deepEqual(speechSegments('前文\n```js\n代码').map(x=>x.text),['前文']);
  // Plain-text code blocks are read line by line, without tree-drawing glyphs.
  const tree='```text\n02、规则体系\n├── 00、规则体系说明\n└── 02、课程专用规则\n```\n\n```python\nprint(1)\n```\n\n```\n无语言\n```\n\n> ```md\n> 引用里的块\n> ```';
  const read=speechSegments(tree);
  assert.deepEqual(read.map(x=>x.text),['02、规则体系','00、规则体系说明','02、课程专用规则','无语言','引用里的块']);
  for(const x of read) assert.equal(tree.slice(x.from,x.to),x.text);
});

test('read-aloud skips bracketed video timestamps but keeps ordinary times',()=>{
  const text='- 准备怎样拿单。[59:10] [59:14] [1:00:29]\n[59:10] 那这两种模型你要想一想？\n下午 3:30 开会，见[1:00:29](https://v.example/#t=3629)、[00:16][17:41]和[笔记](a.md)。\n[12:34.5] 带小数的时间';
  const s=speechSegments(text);
  assert.deepEqual(s.map(x=>x.text),['准备怎样拿单。','那这两种模型你要想一想？','下午 3:30 开会，见、和笔记。','带小数的时间']);
  for(const x of s) {assert.equal(text[x.from],x.text[0]);assert.equal(text[x.to-1],x.text.at(-1));}
  // Bracketed text that is not a time is still read.
  assert.deepEqual(speechSegments('[注意] 第 3 段 [1:2]').map(x=>x.text),['注意 第 3 段 1:2']);
});

const {blockAt,dropTargets,moveBlock}=require('../src/doc-model.mjs');
const blockDoc=['# 一','','段落一','续行','','## 甲','','- a','\t- a1','\t- a2','- b','','![[图.png]]','','## 乙','','正文乙','','# 二','','尾段',''].join('\n');
test('drag blocks: heading carries its section, list item its children, paragraph its lines',()=>{
  const at=l=>{const b=blockAt(blockDoc,l);return b&&[b.kind,b.from,b.to];};
  assert.deepEqual(at(0),['heading',0,16]);
  assert.deepEqual(at(5),['heading',5,12]);
  assert.deepEqual(at(18),['heading',18,20]);
  assert.deepEqual(at(3),['paragraph',2,3]);
  assert.deepEqual(at(7),['list',7,9]);
  assert.deepEqual(at(9),['list',9,9]);
  assert.deepEqual(at(12),['image',12,12]);
  assert.equal(at(1),null);
  // Lazy continuation lines belong to the list item above them.
  assert.deepEqual(blockAt('- a\n续写\n\n正文',1),{kind:'list',from:0,to:1,indent:''});
  // Front matter is never draggable.
  assert.equal(blockAt('---\na: 1\n---\n正文',1),null);
});
test('drag blocks: code fences, quotes, Callouts and tables move whole; indented ones stay with their list item',()=>{
  const t=['正文','','```js','let a=1','','b()','```','','> 引用一','> 续','>','> 段二','','> [!note] 标题','> 内容','','| a | b |','| --- | --- |','| 1 | 2 |','','- 项','  > 列表里的引用','  ```','  代码','  ```','','尾'].join('\n');
  const at=l=>{const b=blockAt(t,l);return b&&[b.kind,b.from,b.to];};
  assert.deepEqual(at(3),['code',2,6]);assert.deepEqual(at(6),['code',2,6]);
  assert.deepEqual(at(10),['quote',8,11]);
  assert.deepEqual(at(14),['callout',13,14]);
  assert.deepEqual(at(17),['table',16,18]);
  assert.deepEqual(at(21),['list',20,24]);assert.deepEqual(at(23),['list',20,24]);
  assert.equal(at(4),null);
  assert.deepEqual(dropTargets(t,blockAt(t,9)).map(x=>x.line),[0,2,8,13,16,20,26,27]);
  const move=(line,target)=>moveBlock(t,blockAt(t,line),{line:target}).text;
  assert.equal(move(3,0),'```js\nlet a=1\n\nb()\n```\n\n正文\n\n> 引用一\n> 续\n>\n> 段二\n\n> [!note] 标题\n> 内容\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n- 项\n  > 列表里的引用\n  ```\n  代码\n  ```\n\n尾');
  assert.equal(move(17,2),'正文\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n```js\nlet a=1\n\nb()\n```\n\n> 引用一\n> 续\n>\n> 段二\n\n> [!note] 标题\n> 内容\n\n- 项\n  > 列表里的引用\n  ```\n  代码\n  ```\n\n尾');
  assert.equal(move(14,26),'正文\n\n```js\nlet a=1\n\nb()\n```\n\n> 引用一\n> 续\n>\n> 段二\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n- 项\n  > 列表里的引用\n  ```\n  代码\n  ```\n\n> [!note] 标题\n> 内容\n\n尾');
  // Tab knowledge rows move as one run, blank lines inside included.
  const tab='A\n\n\t知识一\n\n\t知识二\n\nB';
  assert.deepEqual(blockAt(tab,4),{kind:'tab',from:2,to:4});
  assert.equal(moveBlock(tab,blockAt(tab,2),{line:7}).text,'A\n\nB\n\n\t知识一\n\n\t知识二');
  assert.equal(moveBlock(tab,blockAt(tab,2),{line:0}).text,'\t知识一\n\n\t知识二\n\nA\n\nB');
  // A quote dropped right after a paragraph gets its blank line, so it never becomes lazy text.
  assert.equal(moveBlock('段落\n\n尾\n\n> 引',blockAt('段落\n\n尾\n\n> 引',4),{line:2}).text,'段落\n\n> 引\n\n尾');
});
test('drag blocks: like wolai, a heading section lands between any top-level blocks, never inside itself',()=>{
  assert.deepEqual(dropTargets(blockDoc,blockAt(blockDoc,5)).map(t=>t.line),[0,2,5,14,16,18,20,21]);
  assert.ok(dropTargets(blockDoc,blockAt(blockDoc,0)).every(t=>t.line===0||t.line>16));
  const list=dropTargets(blockDoc,blockAt(blockDoc,8));
  assert.ok(list.some(t=>t.line===10&&t.indent===''&&t.list));
  assert.ok(list.some(t=>t.line===10&&t.indent==='\t'&&t.list));
});
test('drag blocks: moving keeps blank-line separators and list spacing',()=>{
  const move=(text,line,target)=>moveBlock(text,blockAt(text,line),target)?.text;
  assert.equal(move(blockDoc,5,{line:18}),'# 一\n\n段落一\n续行\n\n## 乙\n\n正文乙\n\n## 甲\n\n- a\n\t- a1\n\t- a2\n- b\n\n![[图.png]]\n\n# 二\n\n尾段\n');
  assert.equal(move(blockDoc,2,{line:20}),'# 一\n\n## 甲\n\n- a\n\t- a1\n\t- a2\n- b\n\n![[图.png]]\n\n## 乙\n\n正文乙\n\n# 二\n\n段落一\n续行\n\n尾段\n');
  assert.equal(move(blockDoc,12,{line:0}),'![[图.png]]\n\n# 一\n\n段落一\n续行\n\n## 甲\n\n- a\n\t- a1\n\t- a2\n- b\n\n## 乙\n\n正文乙\n\n# 二\n\n尾段\n');
  // List items take the level of the drop position; children shift with them.
  assert.equal(move(blockDoc,8,{line:10,indent:'',list:true}),blockDoc.replace('\t- a1\n\t- a2\n- b','\t- a2\n- a1\n- b'));
  assert.equal(move('- p\n  - c\n  - d\n- q',3,{line:2,indent:'  ',list:true}),'- p\n  - c\n  - q\n  - d');
  assert.equal(move('- p\n\t- c\n- q',0,{line:3,indent:'',list:true}),'- q\n- p\n\t- c');
  // Loose lists stay loose; tight lists stay tight.
  assert.equal(move('- a\n\n- b\n\n- c',0,{line:5,indent:'',list:true}),'- b\n\n- c\n\n- a');
  assert.equal(move('- a\n- b\n- c',0,{line:3,indent:'',list:true}),'- b\n- c\n- a');
  // Start/end of note: no stray blank lines, the trailing newline is kept as it was.
  assert.equal(move('A\n\nB\n\nC',4,{line:0}),'C\n\nA\n\nB');
  assert.equal(move('A\n\nB\n\nC\n',0,{line:5}),'B\n\nC\n\nA\n');
  assert.equal(move('P\n\n- a\n\nQ',2,{line:0,indent:'',list:false}),'- a\n\nP\n\nQ');
  // CRLF stays CRLF; dropping a block back where it was changes nothing.
  assert.equal(moveBlock('A\r\n\r\nB\r\n',blockAt('A\n\nB\n',2),{line:0}).text,'B\r\n\r\nA\r\n');
  assert.equal(move('A\n\nB',0,{line:0}),undefined);
  assert.equal(move('A\n\nB',0,{line:1}),undefined);
});
test('drag blocks: indented lines under a paragraph are its children and move with it (wolai)',()=>{
  const cases=[
    ['父正文\n\n\t子说明一\n\t子说明二\n\n下一段',3],
    ['父正文\n\t- 子项一\n\t- 子项二\n\n下一段',2],
    ['父正文\n\n\t- 子项一\n\t- 子项二\n\n下一段',3],
    ['父正文\n  - 子项一\n  - 子项二\n\n下一段',2],
  ];
  for(const [text,to] of cases) {
    assert.deepEqual(blockAt(text,0),{kind:'paragraph',from:0,to},text);
    const lines=text.split('\n'),parent=lines.slice(0,to+1).join('\n');
    assert.equal(moveBlock(text,blockAt(text,0),{line:lines.length}).text,'下一段\n\n'+parent,text);
    // Drop positions skip the gap between a parent and its children.
    assert.deepEqual(dropTargets(text,blockAt(text,lines.length-1)).map(t=>t.line),[0,lines.length-1,lines.length]);
  }
  // A child alone still drags by itself.
  assert.equal(blockAt('父正文\n\n\t子说明\n\n下一段',2).kind,'tab');
  // The list right under a paragraph is its child even unindented; it ends at a rule, heading or the next paragraph.
  const listKids='父正文\n\n- 子一\n- 子二\n***\n\n下一段';
  assert.deepEqual(blockAt(listKids,0),{kind:'paragraph',from:0,to:3});
  assert.equal(moveBlock(listKids,blockAt(listKids,0),{line:7}).text,'***\n\n下一段\n\n父正文\n\n- 子一\n- 子二');
  assert.deepEqual(blockAt('父正文\n- 子一\n\n## 标题',0),{kind:'paragraph',from:0,to:1});
  assert.deepEqual(blockAt('父正文\n\n- 子一\n\n另一段\n\n- 它的子',0),{kind:'paragraph',from:0,to:2});
  assert.deepEqual(blockAt(listKids,2),{kind:'list',from:2,to:2,indent:''});
  // A past-the-end drop still gets its blank line.
  assert.equal(moveBlock('A\n\nB',blockAt('A\n\nB',0),{line:9}).text,'B\n\nA');
});

// ---- image editing: pure data -------------------------------------------
const fakeMeasure=(text,size)=>String(text).length*size*0.6;

test('image edit: mirroring moves marks across and keeps text readable',()=>{
  const items=[
    {k:'arrow',c:'#f00',w:5,p:[[10,20],[110,20]]},
    {k:'text',c:'#000',s:20,x:10,y:30,t:'abc'},
    {k:'pen',c:'#000',w:3,p:[[5,5],[15,5],[25,5]]},
  ];
  const mirrored=mirrorItems(items,200,fakeMeasure);
  // strokes land on the other side, y unchanged
  assert.deepEqual(mirrored[0].p,[[190,20],[90,20]]);
  assert.deepEqual(mirrored[2].p,[[195,5],[185,5],[175,5]]);
  // text keeps its own width: 3 chars × 12px, so x = 200 − 10 − 36
  const [l,,r]=textBox(items[1],fakeMeasure);
  assert.equal(mirrored[1].x,200-10-(r-l));
  assert.equal(mirrored[1].t,'abc');
  // the original array is untouched
  assert.deepEqual(items[0].p,[[10,20],[110,20]]);
  assert.deepEqual(mirrorCrop([0.1,0.2,0.6,0.8]),[0.4,0.2,0.9,0.8]);
});

test('image edit: crop frame draws, moves and clamps to the picture',()=>{
  assert.deepEqual(cropDrag('new',[0,0,1,1],[0.1,0.1],[0.5,0.4]),[0.1,0.1,0.5,0.4]);
  assert.deepEqual(cropDrag('new',[0,0,1,1],[0.5,0.5],[0.2,0.3]),[0.2,0.3,0.5,0.5]);
  assert.deepEqual(cropDrag('move',[0.1,0.1,0.6,0.6],[0.1,0.1],[0.2,0.15]),[0.2,0.15,0.7,0.65]);
  // moving stops at the border instead of leaving the image
  const round4=a=>a.map(v=>+v.toFixed(4));
  assert.deepEqual(round4(cropDrag('move',[0.5,0.5,0.8,0.8],[0,0],[-0.9,0.9])),[0,0.7,0.3,1]);
  assert.deepEqual(round4(cropDrag('move',[0.2,0.2,0.5,0.5],[0,0],[0.1,0.2])),[0.3,0.4,0.6,0.7]);
  // east handle grows, but never past the right edge or below MIN_CROP
  assert.deepEqual(cropDrag('e',[0.1,0.1,0.5,0.5],[0.5,0.5],[0.9,0.5]),[0.1,0.1,0.9,0.5]);
  assert.deepEqual(cropDrag('se',[0.1,0.1,0.5,0.5],[0.5,0.5],[2,2]),[0.1,0.1,1,1]);
  assert.deepEqual(cropDrag('nw',[0.2,0.2,0.8,0.8],[0,0],[1,1]),[0.8-MIN_CROP+0.0,0.8-MIN_CROP,0.8,0.8].map(v=>+v.toFixed(6)));
});

test('image edit: the crop turns into whole pixels and detects reshaped pictures',()=>{
  assert.deepEqual(cropRect([0,0,1,1],400,300),{x:0,y:0,width:400,height:300});
  assert.deepEqual(cropRect([0.5,0.5,1,1],400,300),{x:200,y:150,width:200,height:150});
  // rounding never yields an empty picture
  assert.deepEqual(cropRect([0.999,0.999,1,1],400,300),{x:399,y:299,width:1,height:1});
  assert.equal(fullCrop([0,0,1,1]),true);
  assert.equal(fullCrop([0,0,0.999,1]),true);
  assert.deepEqual(cropOrNull([0,0,1,1]),null);
  assert.deepEqual(cropOrNull([0.25,0,1,1]),[0.25,0,1,1]);
  assert.equal(aspectChanged(400,300,[0,0,1,1]),false);
  assert.equal(aspectChanged(400,300,[0,0,1,0.5]),true);
  assert.equal(aspectChanged(400,300,[0.5,0,1,0.5]),false);   // half the picture, same 4:3
  assert.equal(aspectChanged(400,300,[0.5,0,1,0.375]),true);   // narrower than the original
});

test('image edit: arrow heads follow the stroke width and never point forward',()=>{
  const tips=arrowTips({k:'arrow',w:5,p:[[0,0],[100,0]]});
  assert.equal(tips.length,2);
  const length=Math.max(5*4,12);
  for(const tip of tips){
    assert.ok(tip[0]<100);
    assert.ok(Math.abs(Math.hypot(tip[0]-100,tip[1])-length)<0.001);
  }
  assert.ok(Math.abs(tips[0][1]+tips[1][1])<0.001);       // symmetric above/below
  // a stroke shorter than 4px gets no head at all
  assert.equal(arrowTips({k:'arrow',w:5,p:[[0,0],[2,1]]}),null);
  // the wider the pen, the longer the head
  const wide=arrowTips({k:'arrow',w:12,p:[[0,0],[100,0]]});
  assert.ok(Math.hypot(wide[0][0]-100,wide[0][1])>length);
});

test('image edit: text boxes carry every line and drive click-to-edit',()=>{
  const item={k:'text',c:'#000',s:20,x:10,y:40,t:'aa\nbbbb'};
  const box=textBox(item,fakeMeasure);
  assert.equal(box[0],10);assert.equal(box[1],40);
  assert.equal(box[2],10+Math.max(20*0.5,4*20*0.6));
  assert.equal(box[3],40+2*20*TEXT_LH);
  const items=[{k:'pen',w:3,p:[[0,0]]},item];
  assert.equal(hitText(items,[12,42],1,fakeMeasure),1);
  assert.equal(hitText(items,[300,300],1,fakeMeasure),-1);
  // the slack is 4 screen pixels, so a zoomed-out picture gives more image pixels
  assert.equal(hitText(items,[200,42],1,fakeMeasure),-1);
  assert.equal(hitText(items,[200,42],0.01,fakeMeasure),1);
});

test('image edit: the eraser takes whole text blocks but never the photo',()=>{
  const text={k:'text',c:'#000',s:20,x:100,y:100,t:'hello'};
  const stroke={k:'pen',w:3,p:[[0,0],[10,10]]};
  const missed=eraseTexts([text,stroke],[0,0],[10,10],20,fakeMeasure);
  assert.equal(missed.removed,false);
  assert.equal(missed.items.length,2);
  const [l,t,r,b]=textBox(text,fakeMeasure);
  const hit=eraseTexts([text,stroke],[l+2,t+2],[l+3,t+3],20,fakeMeasure);
  assert.equal(hit.removed,true);
  assert.deepEqual(hit.items,[stroke]);   // strokes stay; they are erased on the layer
});

test('image edit: only real marks count as a change',()=>{
  const empty={items:[],flip:false,crop:[0,0,1,1]};
  assert.equal(hasChanges(empty),false);
  assert.equal(hasChanges({...empty,items:[{k:'pen',w:3,p:[[1,1]]}]}),true);
  assert.equal(hasChanges({...empty,flip:true}),true);
  assert.equal(hasChanges({...empty,crop:[0,0,0.5,1]}),true);
  const snap=snapshotOf({items:[{k:'pen'}],flip:true,crop:[0.1,0,1,1]});
  const state={items:[],flip:false,crop:[0,0,1,1],sel:3};
  restoreFrom(state,snap);
  assert.deepEqual(state.items,[{k:'pen'}]);
  assert.equal(state.flip,true);assert.equal(state.sel,-1);
  assert.deepEqual(state.crop,[0.1,0,1,1]);
});

test('image edit: marks are sized by how big they look on screen',()=>{
  // A "5" stroke looks like about 5 pixels whatever the picture is, which is the
  // size the eye judges while drawing.
  for(const scale of [0.35,0.5,1,1.49,2.5]) {
    const screen=strokePx(5,markFactor(scale))*scale;
    // Sizes are rounded to a tenth of a pixel, so allow that rounding.
    assert.ok(Math.abs(screen-5)<0.12,'scale '+scale+' gives '+screen);
  }
  assert.equal(markFactor(1),1);
  assert.equal(markFactor(0.5),2);
  assert.equal(markFactor(0),1);          // no layout yet: keep the old unit
  assert.equal(markFactor(10),0.2);       // never thinner than 1/5 of a unit
  assert.equal(markFactor(0.01),20);      // never absurdly thick
  // The two pictures from the report.
  assert.ok(Math.abs(markFactor(0.35)-2.857)<0.01,'tall phone screenshot, shrunk to 0.35');
  assert.ok(Math.abs(markFactor(0.9)-1.111)<0.01,'wide chart, shrunk to 0.9');
  assert.equal(strokePx(5,2.857),14.3);
  assert.equal(erasePx(2,2),24);          // the eraser is at least 12 units wide
  assert.equal(erasePx(5,2),40);
  assert.equal(textPx(24,0.4),9.6);
  assert.equal(textPx(52,2.857),148.6);
  assert.equal(widthLabel(5),'中');assert.equal(sizeLabel(24),'中号');
  assert.equal(WIDTHS.length>0&&SIZES.length>0&&COLORS.length>0&&SHAPES.includes('fill'),true);
});

test('image edit: remembered tools are validated, never trusted',()=>{
  assert.deepEqual(sanitizePrefs(null,DEFAULT_PREFS),DEFAULT_PREFS);
  assert.deepEqual(sanitizePrefs({tool:'crop',color:'#ABCDEF',width:8,size:36},DEFAULT_PREFS),{tool:'',color:'#abcdef',width:8,size:36});
  assert.deepEqual(sanitizePrefs({tool:'translate',color:'red',width:7,size:99},DEFAULT_PREFS),DEFAULT_PREFS);
  assert.deepEqual(sanitizePrefs({tool:'arrow'},DEFAULT_PREFS).tool,'arrow');
  assert.deepEqual(sanitizePrefs('nonsense',DEFAULT_PREFS),DEFAULT_PREFS);
});

test('image edit: what may be edited, and what the limit warnings say',()=>{
  assert.equal(refusalFor({target:'附件/图.png',extension:'png',resolved:{path:'附件/图.png'}}),null);
  assert.ok(refusalFor({target:'https://x/a.png',extension:'png',resolved:{}}).includes('网络图片'));
  assert.ok(refusalFor({target:'data:image/png;base64,xx',extension:'png',resolved:{}}).includes('网络图片'));
  assert.ok(refusalFor({target:'a.gif',extension:'gif',resolved:{}}).includes('GIF'));
  assert.ok(refusalFor({target:'a.svg',extension:'svg',resolved:{}}).includes('SVG'));
  assert.ok(refusalFor({target:'a.bmp',extension:'bmp',resolved:{}}).includes('不能按原格式'));
  assert.ok(refusalFor({target:'a.png',extension:'png',resolved:null}).includes('找不到'));
  assert.ok(refusalFor({target:'a.heic',extension:'heic',resolved:{}}).length>0);
  assert.equal(sizeWarning(400,300,true),null);
  assert.ok(sizeWarning(9000,9000,true).includes('太大'));
  assert.equal(sizeWarning(400,300,false),null);
  assert.ok(sizeWarning(9000,9000,false).includes('百万像素'));
  assert.equal(mimeFor('a/b/c.PNG'),'image/png');
  assert.equal(mimeFor('a/c.jpg'),'image/jpeg');
  assert.equal(mimeFor('a/c.jpeg'),'image/jpeg');
  assert.equal(mimeFor('a/c.webp'),'image/webp');
  assert.equal(normalizedMime('image/jpg'),'image/jpeg');
  assert.equal(normalizedMime('IMAGE/PNG'),'image/png');
});

test('Bug #1: classify handles heading followed by pipe rule without infinite loop',()=>{
  const res=classify('## 二级标题\n| --- | --- |\n> 引用文字');
  assert.deepEqual(res.kinds,['heading','prose','protected']);
  assert.deepEqual(res.table,[false,false,false]);
});

test('Bug #2: nested list before fenced code never leaks into following table & formatNote is idempotent',()=>{
  const src='\t- 子项\n```js\nconst x = 1;\n```\n普通正文\n| 列1 | 列2 |\n| --- | --- |\n| A | B |';
  const once=formatNote(src), twice=formatNote(once.text);
  assert.equal(twice.inserted,0);
  assert.equal(twice.text,once.text);
  assert.ok(once.text.includes('| 列1 | 列2 |\n| --- | --- |\n| A | B |'));
});

test('Bug #5: toggleBulletList reverses prose, converts ordered lists, handles empty line & protects YAML/code',()=>{
  const prose='  第一行\r\n  第二行';
  const r1=toggleBulletList(prose,0,prose.length);
  assert.equal(r1.text,'  - 第一行\r\n  - 第二行');
  assert.equal(toggleBulletList(r1.text,r1.selectFrom,r1.selectTo).text,prose);
  const empty=toggleBulletList('',0,0);
  assert.equal(empty.text,'- ');
  assert.equal(empty.selectFrom,2);
  assert.equal(empty.selectTo,2);
  assert.equal(toggleBulletList('  1. 第一项\n  2) 第二项',0,15).text,'  - 第一项\n  - 第二项');
  const guarded='---\ntitle: a\n---\n```js\nx\n```\n正文';
  assert.equal(toggleBulletList(guarded,0,guarded.length).text,'---\ntitle: a\n---\n```js\nx\n```\n- 正文');
});

test('Bug #6: list drag never degrades to tab and tab block never sticks to list',()=>{
  const src='- 父项\n\t- 子项\n\n普通正文\n\n\t知识行';
  const listB=blockAt(src,1);
  assert.equal(listB.kind,'list');
  for(const t of dropTargets(src,listB)){
    const res=moveBlock(src,listB,t);
    if(res) assert.equal(blockAt(res.text,res.line).kind,'list');
  }
  const tabB=blockAt(src,5);
  assert.equal(tabB.kind,'tab');
  for(const t of dropTargets(src,tabB)){
    const res=moveBlock(src,tabB,t);
    if(res) assert.equal(blockAt(res.text,res.line).kind,'tab');
  }
});

test('Bug #7: speechSegments skips interval timestamps with dashes, tildes and links',()=>{
  const segs=speechSegments('讲解 [15:24–15:58] 要点 [1:00:06-1:00:38] 补充 [05:10~06:20] 与 [12:00—13:00](https://a.com) 结束。');
  assert.equal(segs.map(s=>s.text).join(' ').replace(/\s+/g,' '),'讲解 要点 补充 与 结束。');
});

test('Bug #8: resizedToken keeps pure numeric alt clean without leading pipe',()=>{
  const tok=scanImages('![123](a.png)')[0];
  const out=resizedToken(tok,500);
  assert.equal(out,'![500](a.png)');
  assert.deepEqual(imageDimensions(scanImages(out)[0]),{width:500,height:null});
});
