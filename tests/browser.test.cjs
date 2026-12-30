const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {build}=require('esbuild');
const {chromium}=require('playwright');
let browser,page;
const {cases:styleCases}=require('../scripts/style-fixture.cjs');
const root=path.resolve(__dirname,'..'),work=path.join(root,'.test-artifacts');
before(async()=>{
  fs.mkdirSync(work,{recursive:true});
  const bundle=await build({entryPoints:[path.join(__dirname,'helpers/browser-entry.js')],bundle:true,write:false,platform:'browser',format:'iife',alias:{obsidian:path.join(__dirname,'helpers/obsidian-mock.js'),
    // CodeMirror ships ESM and CJS builds; pin one file so import and require share instances.
    '@codemirror/state':path.join(root,'node_modules/@codemirror/state/dist/index.js'),'@codemirror/view':path.join(root,'node_modules/@codemirror/view/dist/index.js')}});
  browser=await chromium.launch({executablePath:process.env.TET_BROWSER || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',headless:true,args:['--disable-background-timer-throttling','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding']});
  page=await browser.newPage({viewport:{width:1200,height:900}});
  await page.route('https://fixture.invalid/**',route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#d8eaff"/><text x="20" y="50" font-size="20">Trader Chart</text></svg>'}));
  page.bundle=bundle.outputFiles[0].text;
  await page.setContent('<html><head></head><body></body></html>');
  await page.addStyleTag({content:page.css=fs.readFileSync(path.join(root,'styles.css'),'utf8')+'body{font:16px sans-serif;padding:40px;background:#fff;color:#202020}.cm-editor{border:1px solid #ddd;width:800px}.cm-content{padding:20px}.markdown-preview-view{width:800px}.modal{position:fixed;inset:20px;background:white;z-index:2000;padding:24px;overflow:auto;border:1px solid #ccc}.setting-item{display:flex;justify-content:space-between;gap:15px;margin:10px 0}'});
  await page.addScriptTag({content:bundle.outputFiles[0].text});
});
after(async()=>{await browser?.close();});
async function setup(text,mode='live') {await page.evaluate(([t,m])=>window.setup(t,m),[text,mode]);await page.waitForTimeout(100);}
async function drag(selector,dx,dy,alt=false) {
  await page.locator(selector).first().click();
  await page.waitForSelector('.tet-resize-overlay');
  const rect=await page.locator('.tet-se').boundingBox();
  await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);await page.mouse.down();
  if(alt) await page.keyboard.down('Alt');
  await page.mouse.move(rect.x+rect.width/2+dx,rect.y+rect.height/2+dy,{steps:5});
  await page.mouse.up();if(alt)await page.keyboard.up('Alt');await page.waitForTimeout(80);
}
test('real CM6 widget drag persists width, undo and rerender',async()=>{
  await setup('![[附件/交易图.png]]');
  await drag('img',80,0);
  assert.equal(await page.evaluate(()=>fixture.text()),'![[附件/交易图.png|280]]');
  assert.equal(await page.locator('img').getAttribute('width'),'280');
  await page.evaluate(()=>fixture.undo());assert.equal(await page.evaluate(()=>fixture.text()),'![[附件/交易图.png]]');
});
test('native image wrapper receives click when child image disables pointer events',async()=>{
  await setup('![[图.png]]');
  await page.locator('img').evaluate(n=>{n.style.pointerEvents='none';n.parentElement.style.display='inline-block';});
  const image=await page.locator('img').boundingBox();await page.mouse.click(image.x+image.width/2,image.y+image.height/2);
  await page.waitForSelector('.tet-resize-overlay');
  const h=await page.locator('.tet-se').boundingBox();await page.mouse.move(h.x+7,h.y+7);await page.mouse.down();await page.mouse.move(h.x+57,h.y+7);await page.mouse.up();await page.waitForTimeout(80);
  assert.equal(await page.evaluate(()=>fixture.text()),'![[图.png|250]]');
});
test('CM6 table image drag is stable during movement and persists escaped pipe',async()=>{
  await setup('| 场景 | 图 |\n| --- | --- |\n| 普通 | ![[图.png]] |\n| 绘图 | ![[绘图.excalidraw]] |');
  await page.locator('img').click();await page.waitForSelector('.tet-se');
  const tableBefore=await page.locator('table').boundingBox(),handle=await page.locator('.tet-se').boundingBox();
  await page.mouse.move(handle.x+7,handle.y+7);await page.mouse.down();await page.mouse.move(handle.x+107,handle.y+7,{steps:4});
  assert.equal(await page.evaluate(()=>fixture.text().includes('\\|300')),false);
  const tableDuring=await page.locator('table').boundingBox();assert.equal(tableDuring.width,tableBefore.width);
  await page.screenshot({path:path.join(work,'table-drag-live-preview.png')});
  await page.mouse.up();await page.waitForTimeout(80);
  assert.ok((await page.evaluate(()=>fixture.text())).includes('![[图.png\\|300]]'));
  assert.equal(await page.locator('tbody tr').first().locator('td').count(),2);
});
test('Excalidraw table SVG supports free resize and keeps alignment',async()=>{
  await setup('| 名称 | 图 |\n| --- | --- |\n| A | ![[绘图.excalidraw\\|200\\|left]] |');
  await drag('svg.excalidraw-svg',80,25,true);
  assert.ok((await page.evaluate(()=>fixture.text())).includes('![[绘图.excalidraw\\|280x125\\|left]]'));
  assert.equal(await page.locator('tbody td').count(),2);
});
test('native Excalidraw filesource wrapper locates canonical path after async replacement',async()=>{
  await setup('| 名称 | 图 |\n| --- | --- |\n| A | ![[绘图.excalidraw\\|200]] |');
  await page.locator('span.internal-embed').evaluate(n=>{n.className='excalidraw-svg excalidraw-embedded-img';n.setAttribute('filesource','附件/绘图.excalidraw');n.removeAttribute('src');});
  await drag('svg.excalidraw-svg',80,0);
  assert.ok((await page.evaluate(()=>fixture.text())).includes('绘图.excalidraw\\|280'));
});
test('ordinary Markdown image and filename with spaces keep readable destination',async()=>{
  await setup('![图表](<附件/中文 图片 (1).png> "标题")');
  await drag('img',60,0);
  assert.equal(await page.evaluate(()=>fixture.text()),'![图表|260](<附件/中文 图片 (1).png> "标题")');
});

test('image size command prefills existing Markdown width and height, saves and undoes safely',async()=>{
  const source='![图|280x150](<附件/中文 图片.png> "标题")';await setup(source);
  await page.evaluate(()=>{fixture.cm.dispatch({selection:{anchor:5}});fixture.command('set-image-size');});
  const inputs=page.locator('.modal input[type=text]');
  assert.equal(await inputs.nth(0).inputValue(),'280');assert.equal(await inputs.nth(1).inputValue(),'150');
  await inputs.nth(0).fill('300');await page.getByRole('button',{name:'保存到笔记'}).click();
  assert.equal(await page.evaluate(()=>fixture.text()),'![图|300x150](<附件/中文 图片.png> "标题")');
  await page.evaluate(()=>fixture.undo());assert.equal(await page.evaluate(()=>fixture.text()),source);
});

test('stale format preview and text palette never overwrite a concurrent edit',async()=>{
  await setup('第一行\n第二行');await page.evaluate(()=>fixture.command('format-note'));
  await page.evaluate(()=>fixture.cm.dispatch({changes:{from:fixture.cm.state.doc.length,insert:'新'}}));
  await page.getByRole('button',{name:'应用格式化'}).click();
  assert.equal(await page.evaluate(()=>fixture.text()),'第一行\n第二行新');assert.equal(await page.evaluate(()=>fixture.backups.length),0);
  await setup('风险预算');await page.evaluate(()=>{fixture.cm.dispatch({selection:{anchor:0,head:4}});fixture.command('style-color');});
  await page.evaluate(()=>fixture.cm.dispatch({changes:{from:fixture.cm.state.doc.length,insert:'新'}}));
  await page.getByRole('button',{name:'风险红'}).click();assert.equal(await page.evaluate(()=>fixture.text()),'风险预算新');
});
test('duplicate images resize only clicked occurrence in reading table',async()=>{
  await setup('| 项 | 图 |\n| --- | --- |\n| A | ![[图.png]] |\n| B | ![[图.png]] |','reading');
  await page.locator('img').nth(1).click();await page.waitForSelector('.tet-se');
  const h=await page.locator('.tet-se').boundingBox();await page.mouse.move(h.x+7,h.y+7);await page.mouse.down();await page.mouse.move(h.x+87,h.y+7);await page.mouse.up();await page.waitForTimeout(80);
  const text=await page.evaluate(()=>fixture.text());assert.ok(text.includes('| A | ![[图.png]] |'));assert.ok(text.includes('| B | ![[图.png\\|280]] |'));
  assert.equal(await page.evaluate(()=>fixture.backups.length),1);
});
test('Escape cancels drag and unload removes overlay and document listeners',async()=>{
  await setup('![[图.png]]');await page.locator('img').click();await page.waitForSelector('.tet-se');
  const h=await page.locator('.tet-se').boundingBox();await page.mouse.move(h.x+7,h.y+7);await page.mouse.down();await page.mouse.move(h.x+77,h.y+7);await page.keyboard.press('Escape');await page.mouse.up();
  assert.equal(await page.evaluate(()=>fixture.text()),'![[图.png]]');assert.equal(await page.locator('.tet-resize-overlay').count(),0);
  await page.evaluate(()=>fixture.plugin.onunload());await page.locator('img').click();assert.equal(await page.locator('.tet-resize-overlay').count(),0);
});
test('concurrent edit during drag aborts source mutation',async()=>{
  await setup('![[图.png]]');await page.locator('img').click();await page.waitForSelector('.tet-se');
  const h=await page.locator('.tet-se').boundingBox();await page.mouse.move(h.x+7,h.y+7);await page.mouse.down();await page.mouse.move(h.x+77,h.y+7);
  await page.evaluate(()=>fixture.cm.dispatch({changes:{from:fixture.cm.state.doc.length,insert:'\n新内容'}}));
  await page.mouse.up();await page.waitForTimeout(80);assert.equal(await page.evaluate(()=>fixture.text()),'![[图.png]]\n新内容');
});
test('format preview performs no writes until confirm; one undo restores original',async()=>{
  const text='# 交易计划\n风险预算\n执行纪律\n- 入场\n- 出场';await setup(text);
  await page.evaluate(()=>fixture.command('format-note'));
  assert.equal(await page.evaluate(()=>fixture.text()),text);assert.equal(await page.evaluate(()=>fixture.backups.length),0);
  await page.getByRole('button',{name:'应用格式化'}).click();await page.waitForTimeout(80);
  assert.ok((await page.evaluate(()=>fixture.text())).includes('风险预算\n\n执行纪律'));
  assert.equal(await page.evaluate(()=>fixture.backups.length),1);
  await page.evaluate(()=>fixture.undo());assert.equal(await page.evaluate(()=>fixture.text()),text);
});
test('color palette retains captured selection after modal focus',async()=>{
  await setup('风险预算');
  await page.evaluate(()=>{fixture.cm.dispatch({selection:{anchor:0,head:4}});fixture.command('style-color');fixture.cm.dispatch({selection:{anchor:0}});});
  await page.getByRole('button',{name:'风险红'}).click();
  assert.equal(await page.evaluate(()=>fixture.text()),'<span data-mengren-style="1" style="color: #d64545;">风险预算</span>');
});

test('color followed by highlight and underline retains the visible selected text color',async()=>{
  await setup('风险预算');
  await page.evaluate(()=>{fixture.cm.dispatch({selection:{anchor:0,head:4}});fixture.command('color-slot-1');fixture.command('highlight-slot-2');fixture.command('style-underline');});
  const text=await page.evaluate(()=>fixture.text());await setup(text,'reading');
  const span=page.locator('span[data-mengren-style]');assert.equal(await span.count(),1);
  assert.equal(await span.evaluate(n=>getComputedStyle(n).color),'rgb(214, 69, 69)');
  assert.equal(await span.evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(255, 225, 189)');
  assert.ok(await span.evaluate(n=>getComputedStyle(n).textDecorationLine.includes('underline')));
});

test('requested semantic style matrix renders in reading and print with independent clears',async()=>{
  for(const sample of styleCases()) {
    await setup(sample.markdown,'reading');
    const result=await page.locator('span[data-mengren-style],strong,em,del').evaluateAll(ns=>ns.map(n=>({tag:n.tagName,text:n.textContent,color:getComputedStyle(n).color,background:getComputedStyle(n).backgroundColor,underline:getComputedStyle(n).textDecorationLine})));
    if(sample.expected.bold)assert.ok(result.some(n=>n.tag==='STRONG'),sample.name);
    if(sample.expected.italic)assert.ok(result.some(n=>n.tag==='EM'),sample.name);
    if(sample.expected.strike)assert.ok(result.some(n=>n.tag==='DEL'),sample.name);
    if(sample.expected.link)assert.equal(await page.locator('a').getAttribute('href'),'https://example.com');
    const span=page.locator('span[data-mengren-style]');
    if(await span.count()) {
      const css=await span.first().evaluate(n=>({color:getComputedStyle(n).color,background:getComputedStyle(n).backgroundColor,underline:getComputedStyle(n).textDecorationLine}));
      if(sample.expected.color)assert.equal(css.color,sample.expected.color==='#d64545'?'rgb(214, 69, 69)':'rgb(54, 123, 214)',sample.name);
      if(sample.expected.background)assert.equal(css.background,'rgb(255, 225, 189)',sample.name);
      assert.equal(css.underline.includes('underline'),!!sample.expected.underline,sample.name);
      await page.emulateMedia({media:'print'});
      assert.deepEqual(await span.first().evaluate(n=>({color:getComputedStyle(n).color,background:getComputedStyle(n).backgroundColor,underline:getComputedStyle(n).textDecorationLine})),css);
      await page.emulateMedia({media:'screen'});
    }
  }
});

test('native-style command flow retains selected bold semantics, independent clearing and undo',async()=>{
  await setup('这里有 **重要内容** 和普通内容');
  await page.evaluate(()=>{const i=fixture.text().indexOf('重要内容');fixture.cm.dispatch({selection:{anchor:i,head:i+4}});fixture.command('color-slot-1');fixture.command('highlight-slot-2');fixture.command('style-underline');});
  const all=await page.evaluate(()=>fixture.text());assert.equal((all.match(/<span/g)||[]).length,1);assert.ok(all.includes('**<span'));
  await page.evaluate(()=>fixture.command('style-clear-color'));let text=await page.evaluate(()=>fixture.text());assert.ok(!text.includes('color: #d64545'));assert.ok(text.includes('background-color'));assert.ok(text.includes('underline'));
  await page.evaluate(()=>fixture.undo());assert.equal(await page.evaluate(()=>fixture.text()),all);
  await page.evaluate(()=>fixture.command('style-clear'));assert.equal(await page.evaluate(()=>fixture.text()),'这里有 **重要内容** 和普通内容');
});

test('real CM HTML widgets inherit derived Markdown semantics, refresh on edit and clean up',async()=>{
  for(const sample of styleCases()) {
    await setup(sample.markdown);
    const span=page.locator('.cm-content [data-mengren-style]');
    if(!(await span.count()))continue;
    await page.waitForTimeout(80);
    if(sample.expected.bold)assert.equal(await span.first().evaluate(n=>getComputedStyle(n).fontWeight),'600',sample.name);
    if(sample.expected.italic)assert.equal(await span.first().evaluate(n=>getComputedStyle(n).fontStyle),'italic',sample.name);
    if(sample.expected.strike)assert.ok(await span.first().evaluate(n=>getComputedStyle(n).textDecorationLine.includes('line-through')),sample.name);
    assert.equal(await page.evaluate(()=>fixture.text()),sample.markdown);
  }
  const span='<span data-mengren-style="1" style="text-decoration: underline;">重要内容</span>';
  await setup('~~**'+span+'**~~');await page.waitForTimeout(80);
  assert.equal(await page.locator('[data-mengren-style]').evaluate(n=>getComputedStyle(n).textDecorationLine),'underline line-through');
  await page.evaluate(()=>fixture.cm.dispatch({changes:[{from:0,to:4},{from:fixture.cm.state.doc.length-4,to:fixture.cm.state.doc.length}]}));
  await page.waitForFunction(()=>!document.querySelector('[data-mengren-style]').classList.contains('tet-s-b'));
  assert.equal(await page.locator('[data-mengren-style]').evaluate(n=>getComputedStyle(n).fontWeight),'400');
  assert.equal(await page.locator('[data-mengren-style]').evaluate(n=>getComputedStyle(n).textDecorationLine),'underline');
});
test('settings render without unsupported menu APIs; variables carry into print',async()=>{
  await setup('# 交易计划\n\n第一段自动折行时使用紧凑行距。\n\n第二段。\n\n- 入场\n\n- 出场\n\n| 场景 | 图片 |\n| --- | --- |\n| 风险 | ![[图.png\\|200]] |','reading');
  await page.evaluate(()=>{fixture.plugin.tab.display();document.body.appendChild(fixture.plugin.tab.containerEl);});
  assert.equal(await page.getByRole('slider').count(),10);
  // Every palette slot renders both pickers (Obsidian's ColorComponent exposes colorPickerEl).
  assert.deepEqual(await page.locator('input[type=color]').evaluateAll(ns=>ns.map(n=>n.getAttribute('aria-label'))),Array(6).fill(['文字颜色','背景色']).flat());
  await page.evaluate(()=>fixture.plugin.tab.containerEl.remove());
  const before=await page.locator('p').first().evaluate(el=>({line:getComputedStyle(el).lineHeight,gap:getComputedStyle(el).marginBottom,pad:getComputedStyle(el).paddingTop,bottom:getComputedStyle(el).paddingBottom}));
  await page.emulateMedia({media:'print'});
  const after=await page.locator('p').first().evaluate(el=>({line:getComputedStyle(el).lineHeight,gap:getComputedStyle(el).marginBottom,pad:getComputedStyle(el).paddingTop,bottom:getComputedStyle(el).paddingBottom}));assert.deepEqual(after,before);
  assert.equal(after.gap,'0px');assert.equal(after.pad,'7.2px');assert.equal(after.bottom,'7.2px');assert.equal(after.line,'25.92px');
  await page.screenshot({path:path.join(work,'reading-print-preview.png')});await page.emulateMedia({media:'screen'});
});
test('Excalidraw disabled does not disable normal images or text commands',async()=>{
  await setup('![[图.png]]\n\n![[绘图.excalidraw]]');await page.evaluate(()=>fixture.excalidraw(false));
  await drag('img',40,0);assert.ok((await page.evaluate(()=>fixture.text())).includes('图.png|240'));
  await page.locator('svg').click();await page.waitForTimeout(80);assert.equal(await page.locator('.tet-resize-overlay').count(),0);
});

test('verified WoLai baseline has identical four transitions and no visual blank lines',async()=>{
  const note='正文一\n\n正文二\n\n- 项目一\n\n- 项目二\n\n正文三';
  for(const mode of ['live','reading']) {
    await setup(note,mode);
    const values=await page.locator(mode==='live'?'.tet-block-start':'.markdown-preview-view > p,.markdown-preview-view li').evaluateAll(nodes=>nodes.map(n=>{
      const c=getComputedStyle(n),r=n.getBoundingClientRect();return {top:r.top,bottom:r.bottom,padTop:parseFloat(c.paddingTop),padBottom:parseFloat(c.paddingBottom),line:c.lineHeight,margin:c.marginBlock};
    }));
    assert.equal(values.length,5);
    for(const v of values) {assert.equal(v.padTop,7.2);assert.equal(v.padBottom,7.2);assert.equal(v.line,'25.92px');assert.equal(v.margin,'0px');}
    const gaps=values.slice(1).map((v,i)=>v.top+v.padTop-values[i].bottom+values[i].padBottom);
    for(const gap of gaps) assert.ok(Math.abs(gap-14.4)<0.1,`${mode}: ${gap}`);
    if(mode==='live') assert.deepEqual(await page.locator('.tet-gap').evaluateAll(ns=>ns.map(n=>n.getBoundingClientRect().height)),[0,0,0,0]);
  }
});

test('automatic wrapped lines get only one pair of block padding',async()=>{
  await setup('自动折行测试内容。'.repeat(90));
  const value=await page.locator('.tet-prose').evaluate(n=>({height:n.getBoundingClientRect().height,line:parseFloat(getComputedStyle(n).lineHeight),padding:parseFloat(getComputedStyle(n).paddingTop)+parseFloat(getComputedStyle(n).paddingBottom)}));
  assert.ok(value.height>value.line*3);assert.equal(value.padding,14.4);
  assert.ok(Math.abs((value.height-value.padding)/value.line-Math.round((value.height-value.padding)/value.line))<0.03);
});
test('quote, prose, list and standalone indented code have equal external block gaps',async()=>{
  const input='第一段\n\n第二段\n\n- A\n\n- B\n\n> 引用\n> 引用内软换行\n\n第三段\n\n    缩进代码\n    代码内换行\n\n第四段';
  for(const mode of ['live','reading']) {
    await setup(input,mode);
    const selector=mode==='live'?'.tet-block-start':'.markdown-preview-view > p,.markdown-preview-view > blockquote,.markdown-preview-view > pre,.markdown-preview-view > ul > li';
    const boxes=await page.locator(selector).evaluateAll(ns=>ns.map(n=>{let r=n.getBoundingClientRect(),c=getComputedStyle(n);return {top:r.top,bottom:r.bottom,padTop:parseFloat(c.paddingTop),padBottom:parseFloat(c.paddingBottom),margin:c.marginBlock};}));
    assert.equal(boxes.length,mode==='live'?9:8);
    if(mode==='live') {
      const endings=await page.locator('.tet-block-end').evaluateAll(ns=>ns.map(n=>n.getBoundingClientRect().bottom));
      for(let i=1;i<boxes.length;i++) assert.ok(Math.abs(boxes[i].top+boxes[i].padTop-endings[i-1]+7.2-14.4-(i===4||i===6?12.16:0))<0.1,JSON.stringify(boxes));
    } else {
      for(let i=1;i<boxes.length;i++) assert.ok(Math.abs(boxes[i].top+boxes[i].padTop-boxes[i-1].bottom+boxes[i-1].padBottom-14.4)<0.1,JSON.stringify(boxes));
    }
    for(const b of boxes) {assert.equal(b.padTop,7.2);assert.equal(b.margin,'0px');}
    if(mode==='reading') {
      const before=await page.locator(selector).evaluateAll(ns=>ns.map(n=>{const c=getComputedStyle(n);return [c.paddingTop,c.paddingBottom,c.marginBlock,c.lineHeight];}));
      await page.emulateMedia({media:'print'});
      const after=await page.locator(selector).evaluateAll(ns=>ns.map(n=>{const c=getComputedStyle(n);return [c.paddingTop,c.paddingBottom,c.marginBlock,c.lineHeight];}));
      assert.deepEqual(after,before);await page.emulateMedia({media:'screen'});
    }
    assert.equal(await page.evaluate(()=>fixture.text()),input);
  }
});
const VISIBLE_GAP=24.32;
test('Live Preview keeps one visible prose gap between text and code, quote, Callout, Tab row, table, rule and drawing paint',async()=>{
  const table='| 层次 | 职责 |\n| --- | --- |\n| 甲 | 职责说明 |';
  const input=['正文一','正文二\n```text\n贴着的代码\n```\n正文三','> 引用',table,'```text\n代码\n```','- 列表','> [!note] 提示\n> 内容','\t知识行',table,table,'---','![[绘图块.md]]','结尾'].join('\n\n');
  await setup(input);
  const measure=()=>page.evaluate(()=>{
    // Painted: code background rows, quote rows (bar covers their padding),
    // Tab knowledge rows (one background per run), table borders, the rule
    // line and a block drawing. Text: glyph box = content box minus half the
    // leading on each side.
    const boxes=[];
    for(const el of document.querySelector('.cm-content').children) {
      const r=el.getBoundingClientRect(),c=getComputedStyle(el);
      if(r.height<0.5||el.classList.contains('tet-gap'))continue;
      const inner=el.querySelector('table')||el.querySelector(':scope.hr > hr')||(el.matches('.internal-embed')&&el.querySelector('svg'));
      const kind=inner?inner.tagName.toLowerCase():el.matches('.HyperMD-codeblock')?'code':el.matches('.HyperMD-quote')?'quote':el.matches('.tet-tab-knowledge-line')?'tab':'text';
      let top=r.top,bottom=r.bottom;
      if(inner){const t=inner.getBoundingClientRect();top=t.top;bottom=t.bottom;}
      else if(kind!=='text'){top+=parseFloat(c.borderTopWidth);bottom-=parseFloat(c.borderBottomWidth);}
      else {
        const half=(parseFloat(c.lineHeight)-parseFloat(c.fontSize))/2;
        top+=parseFloat(c.borderTopWidth)+parseFloat(c.paddingTop)+half;
        bottom-=parseFloat(c.borderBottomWidth)+parseFloat(c.paddingBottom)+half;
      }
      const last=boxes.at(-1);
      // Consecutive rows of one code block or quote form one painted box.
      if(last && kind===last.kind && ['code','quote','tab'].includes(kind) && Math.abs(top-last.bottom)<0.5) {last.bottom=bottom;continue;}
      boxes.push({kind,top,bottom,text:el.textContent.slice(0,6)});
    }
    return boxes.slice(1).map((b,i)=>({pair:boxes[i].kind+'→'+b.kind,from:boxes[i].text,gap:b.top-boxes[i].bottom}));
  });
  const gaps=await measure();
  assert.equal(gaps.length,14,JSON.stringify(gaps));
  assert.deepEqual(gaps.slice(-6).map(g=>g.pair),['quote→tab','tab→table','table→table','table→hr','hr→svg','svg→text']);
  for(const g of gaps) assert.ok(Math.abs(g.gap-VISIBLE_GAP)<0.15,JSON.stringify(gaps));
  assert.deepEqual(await page.locator('.tet-paint-below,.tet-paint-above').count(),2);
  // The restored half is display only; a caret on that separator still gets a full input row.
  await page.locator('.tet-paint-gap').first().evaluate(n=>{const v=fixture.cm;v.focus();v.dispatch({selection:{anchor:v.posAtDOM(n)}});});
  await page.waitForTimeout(50);
  assert.ok(await page.locator('.cm-line.tet-input-gap').first().evaluate(n=>n.getBoundingClientRect().height)>20);
  assert.equal(await page.evaluate(()=>fixture.text()),input);
});

test('Reading and PDF print wrappers keep the same visible gap around code, quote, Callout, Tab row, table, image and rule paint',async()=>{
  await setup('','reading');
  const table='<table><thead><tr><th>层次</th><th>职责</th></tr></thead><tbody><tr><td>甲</td><td>职责说明</td></tr></tbody></table>';
  const image='<p><span class="internal-embed image-embed" src="图.png"><img src="https://fixture.invalid/图.png" width="200"></span></p>';
  const blocks=[['p','<p>正文一</p>'],['p','<p>正文二</p>'],['pre','<pre><code>代码</code></pre>'],['blockquote','<blockquote><p>引用</p></blockquote>'],['table',table],
    ['ul','<ul><li>列表</li></ul>'],['p',image],['div','<div class="callout" style="margin:16px 0;padding:12px">提示</div>'],['table',table],
    ['pre','<pre class="tet-tab-knowledge"><code class="tet-tab-code"><span class="tet-tab-row">知识行</span></code></pre>'],['p',image],['hr','<hr>'],['pre','<pre><code>代码</code></pre>'],['hr','<hr>'],['p','<p>结尾</p>']];
  const measure=()=>page.evaluate(()=>{
    const out={};
    for(const root of document.querySelectorAll('.markdown-preview-sizer,.print > .markdown-preview-view')) {
      const boxes=[...root.children].map(section=>{
        const paint=section.querySelector('table,img,pre,blockquote,.callout,hr');
        if(paint){const r=paint.getBoundingClientRect();return {top:r.top,bottom:r.bottom};}
        const text=[...section.querySelectorAll('p,li,.tet-tab-row')],first=text[0],lastEl=text.at(-1);
        const edge=(el,side)=>{const r=el.getBoundingClientRect(),c=getComputedStyle(el),half=(parseFloat(c.lineHeight)-parseFloat(c.fontSize))/2;
          return side==='top'?r.top+parseFloat(c.paddingTop)+half:r.bottom-parseFloat(c.paddingBottom)-half;};
        return {top:edge(first,'top'),bottom:edge(lastEl,'bottom')};
      });
      out[root.matches('.markdown-preview-sizer')?'reading':'pdf']=boxes.slice(1).map((b,i)=>Math.round((b.top-boxes[i].bottom)*100)/100);
    }
    const img=document.querySelector('.markdown-preview-sizer img'),p=img.closest('p');
    out.imageExtra=p.getBoundingClientRect().height-img.getBoundingClientRect().height;
    return out;
  });
  await page.evaluate(([blocks])=>{
    // Reading: one .el-* section per block. PDF export: plain divs under .print > .markdown-preview-view.
    const sections=cls=>blocks.map(([tag,html])=>`<div${cls?` class="el-${tag}"`:''}>${html}</div>`).join('');
    fixture.root.innerHTML=`<div class="markdown-preview-sizer markdown-preview-section">${sections(true)}</div>`;
    const print=document.body.appendChild(document.createElement('div'));print.className='print';
    print.innerHTML=`<div class="markdown-preview-view markdown-rendered">${sections(false)}</div>`;
  },[blocks]);
  await page.waitForFunction(()=>[...document.images].every(i=>i.complete&&i.naturalWidth));
  const screen=await measure();
  assert.equal(screen.reading.length,blocks.length-1);
  for(const gap of screen.reading) assert.ok(Math.abs(gap-VISIBLE_GAP)<0.15,JSON.stringify(screen));
  assert.deepEqual(screen.pdf,screen.reading);
  // No descender gap under a standalone image: only its two outside halves (9.44px each).
  assert.ok(Math.abs(screen.imageExtra-VISIBLE_GAP)<0.15,String(screen.imageExtra));
  await page.emulateMedia({media:'print'});
  assert.deepEqual(await measure(),screen);
  await page.emulateMedia({media:'screen'});
  // Separately tuned tables/images: 0.5em (8px) outside padding replaces the 9.44px half.
  await page.evaluate(async()=>{Object.assign(fixture.plugin.settings,{mediaFollowsBody:false,tablePadding:0.5,imagePadding:0.5});await fixture.plugin.saveSettings();});
  const custom=await measure();
  assert.ok(Math.abs(custom.reading[3]-(VISIBLE_GAP/2+8))<0.15,JSON.stringify(custom));
  assert.ok(Math.abs(custom.reading[7]-(VISIBLE_GAP/2+8))<0.15,JSON.stringify(custom));
  assert.ok(Math.abs(custom.imageExtra-16)<0.15,JSON.stringify(custom));
  await page.evaluate(async()=>{Object.assign(fixture.plugin.settings,{mediaFollowsBody:true});await fixture.plugin.saveSettings();document.querySelector('.print').remove();});
});

test('a closed popout window does not break plugin unload or later reloads',async()=>{
  await setup('正文');
  const result=await page.evaluate(()=>{
    // An iframe stands in for a popout: after removal its document has no window.
    const frame=document.body.appendChild(document.createElement('iframe'));
    const popout=frame.contentDocument;fixture.plugin.bindDocument(popout);
    const bound=fixture.plugin.images.bindings.has(popout);
    frame.remove();
    let error=null;try{fixture.plugin.onunload();}catch(e){error=String(e);}
    return {bound,closedWindow:popout.defaultView,error};
  });
  assert.deepEqual(result,{bound:true,closedWindow:null,error:null});
  // The host's window-close event also releases that document's listeners.
  await setup('正文');
  assert.ok(await page.evaluate(()=>{
    const frame=document.body.appendChild(document.createElement('iframe'));
    const popout=frame.contentDocument;fixture.plugin.bindDocument(popout);
    fixture.callbacks.get('window-close')(null,{document:popout});frame.remove();
    return !fixture.plugin.images.bindings.has(popout)&&!fixture.plugin.documents.has(popout);
  }));
});

test('list indented paragraphs use same block gaps without altering nesting',async()=>{
  const input='- A\n\n  child one\n\n  child two\n\n- B\n\n正文';
  await setup(input);
  const starts=await page.locator('.tet-block-start').evaluateAll(ns=>ns.map(n=>n.getBoundingClientRect().top+parseFloat(getComputedStyle(n).paddingTop)));
  const ends=await page.locator('.tet-block-end').evaluateAll(ns=>ns.map(n=>n.getBoundingClientRect().bottom-parseFloat(getComputedStyle(n).paddingBottom)));
  assert.equal(starts.length,5);assert.equal(ends.length,5);
  for(let i=1;i<starts.length;i++)assert.ok(Math.abs(starts[i]-ends[i-1]-14.4)<.1);
  await setup(input,'reading');
  assert.equal(await page.locator('li').count(),2);
  assert.equal(await page.locator('li').first().locator('p').count(),3);
  const paragraphs=await page.locator('li').first().locator('p').evaluateAll(ns=>ns.map(n=>({top:n.getBoundingClientRect().top,bottom:n.getBoundingClientRect().bottom,pad:parseFloat(getComputedStyle(n).paddingTop)})));
  for(let i=1;i<paragraphs.length;i++)assert.ok(Math.abs(paragraphs[i].top+paragraphs[i].pad-paragraphs[i-1].bottom-14.4)<.1);
});
test('Enter honors smartParagraphEnter toggle and ignores legacy paragraphEnter when disabled',async()=>{
  for(const text of ['正文','- list','> quote','>**quote**','\tcode','```js','line  ']) {
    await setup(text);await page.evaluate(()=>{fixture.plugin.settings.smartParagraphEnter=false;fixture.plugin.settings.paragraphEnter=true;fixture.cm.dispatch({selection:{anchor:fixture.text().length}});});
    await page.locator('.cm-content').focus();await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(()=>fixture.text()),text+'\n');
    const height=await page.locator('.cm-line').last().evaluate(n=>n.getBoundingClientRect().height);assert.ok(height>0,text);
    await page.evaluate(()=>fixture.undo());assert.equal(await page.evaluate(()=>fixture.text()),text);
  }
  await setup('正文');await page.evaluate(()=>{fixture.plugin.settings.smartParagraphEnter=false;fixture.cm.dispatch({selection:{anchor:1}});});await page.locator('.cm-content').focus();await page.keyboard.press('Enter');assert.equal(await page.evaluate(()=>fixture.text()),'正\n文');
});
test('caret blank, Tab-only and quote-prefix rows stay visible and editable without altering separators',async()=>{
  for(const prefix of ['','\t','\t\t','> ','> > ']) {
    const text='前文\n\n'+prefix+'\n\n后文';await setup(text);
    await page.evaluate(p=>fixture.cm.dispatch({selection:{anchor:fixture.cm.state.doc.line(3).from+p.length}}),prefix);await page.locator('.cm-content').focus();
    await page.waitForSelector('.tet-input-gap');
    const active=page.locator('.tet-input-gap');assert.equal(await active.count(),1);
    assert.ok(await active.evaluate(n=>n.getBoundingClientRect().height)>=25.9);
    assert.equal(await active.evaluate(n=>getComputedStyle(n).lineHeight),'25.92px');
    assert.equal(await page.evaluate(()=>fixture.text()),text);
    await page.keyboard.type('new');assert.equal(await page.evaluate(()=>fixture.text()),'前文\n\n'+prefix+'new\n\n后文');
    await page.evaluate(()=>fixture.undo());assert.equal(await page.evaluate(()=>fixture.text()),text);
    await page.evaluate(()=>fixture.cm.dispatch({selection:{anchor:fixture.cm.state.doc.length}}));
    assert.equal(await active.count(),0);
    const persistent=await page.locator('.cm-line').nth(2).evaluate(n=>n.getBoundingClientRect().height);
    if(!prefix.trim())assert.ok(persistent>25.9);else assert.equal(persistent,0);
  }
});
test('blank selections reveal input lines, blur collapses them and an empty document stays clickable',async()=>{
  await setup('前文\n\n\t\n\n后文');await page.locator('.cm-content').focus();
  await page.evaluate(()=>fixture.cm.dispatch({selection:{anchor:fixture.cm.state.doc.line(2).from,head:fixture.cm.state.doc.line(4).to}}));
  assert.equal(await page.locator('.tet-input-gap').count(),3);
  await page.evaluate(()=>fixture.cm.contentDOM.blur());
  await page.waitForFunction(()=>document.querySelectorAll('.tet-input-gap').length===0);
  assert.equal(await page.evaluate(()=>fixture.text()),'前文\n\n\t\n\n后文');
  await setup('');
  const empty=await page.locator('.cm-line').first().evaluate(n=>({height:n.getBoundingClientRect().height,html:n.outerHTML,line:getComputedStyle(n).lineHeight,font:getComputedStyle(n).fontSize,focus:fixture.cm.hasFocus}));
  // An empty CM document may have no visible ranges/decorations yet; its
  // native placeholder must remain clickable, not have a forced exact height.
  assert.ok(empty.height>0,JSON.stringify(empty));
  await page.locator('.cm-content').focus();await page.keyboard.type('new');assert.equal(await page.evaluate(()=>fixture.text()),'new');
  await setup('正文\n');await page.evaluate(()=>{fixture.info.getState=()=>({source:true});fixture.cm.dispatch({selection:{anchor:3}});});await page.locator('.cm-content').focus();
  assert.equal(await page.locator('.tet-input-gap').count(),0);assert.ok(await page.locator('.cm-line').last().evaluate(n=>n.getBoundingClientRect().height)>0);
});

test('multiple plain blanks retain exactly N-1 rows in live, reading and print',async()=>{
  for(let count=1;count<=4;count++) for(const mode of ['live','reading']) {
    const text='第一段'+ '\n'.repeat(count+1)+'第二段';await setup(text,mode);
    if(mode==='live') {
      assert.equal(await page.locator('.tet-extra-blank').count(),count-1);
      const heights=await page.locator('.tet-gap').evaluateAll(ns=>ns.map(n=>n.getBoundingClientRect().height));
      assert.ok(heights[0]===0);for(const h of heights.slice(1))assert.ok(Math.abs(h-25.92)<.05);
    } else {
      assert.equal(await page.locator('.tet-extra-gap').count(),count>1?1:0);
      if(count>1)assert.ok(Math.abs((await page.locator('.tet-extra-gap').evaluate(n=>n.getBoundingClientRect().height))-(count-1)*25.92)<.05);
      await page.emulateMedia({media:'print'});
      if(count>1)assert.ok(Math.abs((await page.locator('.tet-extra-gap').evaluate(n=>n.getBoundingClientRect().height))-(count-1)*25.92)<.05);
      await page.emulateMedia({media:'screen'});
    }
    assert.equal(await page.evaluate(()=>fixture.text()),text);
    assert.equal(await page.evaluate(()=>fixture.backups.length),0);
  }
});

test('extra spaces survive native Enter/undo, focus changes, toggle and unload',async()=>{
  await setup('正文');await page.evaluate(()=>{fixture.plugin.settings.smartParagraphEnter=false;fixture.cm.dispatch({selection:{anchor:fixture.text().length}});});
  await page.locator('.cm-content').focus();for(let n=0;n<4;n++)await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(()=>fixture.text()),'正文\n\n\n\n');
  assert.equal(await page.locator('.tet-extra-blank').count(),2);
  await page.keyboard.type('后文');await page.evaluate(()=>fixture.cm.contentDOM.blur());
  assert.equal(await page.locator('.tet-extra-blank').count(),2);
  await page.evaluate(async()=>{fixture.plugin.settings.preserveExtraBlankLines=false;await fixture.plugin.saveSettings();});
  assert.equal(await page.locator('.tet-extra-blank').count(),0);
  await setup('正文\n\n\n后文','reading');
  for(let i=0;i<3;i++)await page.evaluate(()=>fixture.plugin.saveSettings());
  assert.equal(await page.locator('.tet-extra-gap').count(),1);
  await page.evaluate(async()=>{fixture.plugin.settings.preserveExtraBlankLines=false;await fixture.plugin.saveSettings();});
  assert.equal(await page.locator('.tet-extra-gap').count(),0);
  await page.evaluate(async()=>{fixture.plugin.settings.preserveExtraBlankLines=true;await fixture.plugin.saveSettings();});
  assert.equal(await page.locator('.tet-extra-gap').count(),1);
  await page.evaluate(()=>fixture.plugin.onunload());assert.equal(await page.locator('.tet-extra-gap').count(),0);
  assert.equal(await page.evaluate(()=>fixture.text()),'正文\n\n\n后文');
});

test('reading gaps use source positions for repeated paragraphs, lists and protected code',async()=>{
  const text='相同\n\n\n相同\n\n- A\n\n- B\n\n\n相同\n\n```\n\n\n代码\n```';
  await setup(text,'reading');assert.equal(await page.locator('.tet-extra-gap').count(),2);
  assert.equal(await page.locator('pre .tet-extra-gap,li .tet-extra-gap').count(),0);
  assert.equal(await page.locator('li').count(),2);
  assert.equal(await page.evaluate(()=>fixture.text()),text);
});

test('leading/trailing extra whitespace matches reading, and formatting never removes it',async()=>{
  const text='\n\n前文\n\n\n后文\n\n\n';
  for(const mode of ['live','reading']) {
    await setup(text,mode);
    const heights=await page.locator(mode==='live'?'.tet-extra-blank':'.tet-extra-gap').evaluateAll(ns=>ns.map(n=>n.getBoundingClientRect().height));
    assert.ok(Math.abs(heights.reduce((a,b)=>a+b,0)-4*25.92)<.1);
    assert.equal(await page.evaluate(()=>formatNote(fixture.text()).text),text);
  }
});
test('quoted paragraph separators collapse and nested lists retain equal knowledge-block gaps',async()=>{
  for(const mode of ['live','reading']) {
    await setup('> 引用一\n>\n> 引用二\n\n正文\n\n- 父级\n  - 子级一\n  - 子级二\n- 另一个父级',mode);
    if(mode==='live') {
      assert.equal(await page.locator('.tet-quote-gap').evaluate(n=>n.getBoundingClientRect().height),0);
      const starts=await page.locator('.tet-block-start').evaluateAll(ns=>ns.map(n=>n.getBoundingClientRect().top+parseFloat(getComputedStyle(n).paddingTop)));
      const ends=await page.locator('.tet-block-end').evaluateAll(ns=>ns.map(n=>n.getBoundingClientRect().bottom-parseFloat(getComputedStyle(n).paddingBottom)));
      assert.equal(starts.length,7);for(let i=1;i<starts.length;i++)assert.ok(Math.abs(starts[i]-ends[i-1]-14.4-(i===2?12.16:0))<.1);
    } else {
      const ps=await page.locator('blockquote > p').evaluateAll(ns=>ns.map(n=>({top:n.getBoundingClientRect().top,bottom:n.getBoundingClientRect().bottom,pad:parseFloat(getComputedStyle(n).paddingTop)})));
      assert.ok(Math.abs(ps[1].top+ps[1].pad-ps[0].bottom-14.4)<.1);
      const lis=await page.locator('li').evaluateAll(ns=>ns.map(n=>({top:n.getBoundingClientRect().top,pad:parseFloat(getComputedStyle(n).paddingTop),bottom:n.getBoundingClientRect().bottom,child:!!n.querySelector('ul')})));
      assert.equal(lis.length,4);for(let i=0;i<lis.length;i++)assert.equal(lis[i].pad,7.2);
      assert.ok(Math.abs(lis[2].top+lis[2].pad-lis[1].bottom+7.2-14.4)<.1);
    }
  }
});
test('physical Tab knowledge rows match list spacing in live, reading and print; disable restores native code',async()=>{
  const input='正文\n\n\tTab 第一行。\n\tTab 第二行。\n\n正文二\n\n- A\n- B';
  for(const mode of ['live','reading']) {
    await setup(input,mode);
    const selector=mode==='live'?'.tet-tab-knowledge-line':'.tet-tab-row';
    assert.equal(await page.locator(selector).count(),2);
    const boxes=await page.locator(selector).evaluateAll(ns=>ns.map(n=>{const c=getComputedStyle(n),r=n.getBoundingClientRect();return {top:r.top+parseFloat(c.paddingTop),bottom:r.bottom-parseFloat(c.paddingBottom),padding:[c.paddingTop,c.paddingBottom],line:c.lineHeight};}));
    for(const box of boxes){assert.deepEqual(box.padding,['7.2px','7.2px']);assert.equal(box.line,'25.92px');}
    assert.ok(Math.abs(boxes[1].top-boxes[0].bottom-14.4)<.1);
    const allBoxes=await page.locator(mode==='live'?'.tet-block-start':'.markdown-preview-view > p,.tet-tab-row,li').evaluateAll(ns=>ns.map(n=>{const c=getComputedStyle(n),r=n.getBoundingClientRect();return {top:r.top+parseFloat(c.paddingTop),bottom:r.bottom-parseFloat(c.paddingBottom)};}));
    for(let i=1;i<allBoxes.length;i++)assert.ok(Math.abs(allBoxes[i].top-allBoxes[i-1].bottom-14.4-(mode==='live'&&(i===1||i===3)?12.16:0))<.1,mode+' Tab/prose/list boundary '+i);
    if(mode==='reading') {
      const original=await page.locator('pre code').textContent();assert.equal(original,'Tab 第一行。\nTab 第二行。\n');
      await page.emulateMedia({media:'print'});assert.equal(await page.locator('.tet-tab-row').first().evaluate(n=>getComputedStyle(n).paddingTop),'7.2px');await page.emulateMedia({media:'screen'});
      await page.evaluate(async()=>{fixture.plugin.settings.tabKnowledgeLines=false;await fixture.plugin.saveSettings();});
      assert.equal(await page.locator('.tet-tab-row').count(),0);assert.equal(await page.locator('pre code').textContent(),original);
      await page.evaluate(async()=>{fixture.plugin.settings.tabKnowledgeLines=true;await fixture.plugin.saveSettings();});assert.equal(await page.locator('.tet-tab-row').count(),2);
    }
    assert.equal(await page.evaluate(()=>fixture.text()),input);
  }
});
test('Tab knowledge wrapping gets padding once per physical line; fenced and space code are untouched',async()=>{
  const input='\t'+('很长的一条缩进知识行。'.repeat(70))+'\n\t短行。\n\n```\n真正围栏代码一\n真正围栏代码二\n```\n\n    空格缩进代码一\n    空格缩进代码二';
  for(const mode of ['live','reading']) {
    await setup(input,mode);
    const selector=mode==='live'?'.tet-tab-knowledge-line':'.tet-tab-row';
    assert.equal(await page.locator(selector).count(),2);
    const h=await page.locator(selector).first().evaluate(n=>{const c=getComputedStyle(n);return {height:n.getBoundingClientRect().height,padding:parseFloat(c.paddingTop)+parseFloat(c.paddingBottom),line:parseFloat(c.lineHeight)};});
    assert.equal(h.padding,14.4);assert.ok(h.height>h.line*3);
    if(mode==='reading'){assert.equal(await page.locator('pre:not(.tet-tab-knowledge)').count(),2);assert.equal(await page.locator('.tet-tab-row').count(),2);}
  }
  // Duplicate real code text is ambiguous: preserve native code everywhere.
  for(const mode of ['live','reading']) {
    await setup('\t相同内容\n\n```\n相同内容\n```\n\n    相同内容',mode);
    assert.equal(await page.locator(mode==='live'?'.tet-tab-knowledge-line':'.tet-tab-row').count(),0);
  }
});

test('headings keep symmetric specified em padding',async()=>{
  await setup('# 一\n\n## 二\n\n### 三\n\n#### 四\n\n##### 五\n\n###### 六','reading');
  const values=await page.locator('h1,h2,h3,h4,h5,h6').evaluateAll(ns=>ns.map(n=>{const c=getComputedStyle(n);return [parseFloat(c.paddingTop)/parseFloat(c.fontSize),parseFloat(c.paddingBottom)/parseFloat(c.fontSize),c.marginBlock];}));
  for(let i=0;i<6;i++) {assert.ok(Math.abs(values[i][0]-[.95,.82,.70,.58,.58,.58][i])<.001);assert.equal(values[i][0],values[i][1]);assert.equal(values[i][2],'0px');}
});

test('Tab-indented nested list items get the same Live Preview spacing as space-indented ones',async()=>{
  const pads=async input=>{await setup(input);return page.locator('.cm-line').evaluateAll(ns=>ns.map(n=>[n.className.includes('tet-list-line'),getComputedStyle(n).paddingTop,getComputedStyle(n).paddingBottom]));};
  const input='- 中继行情必须等：\n\t- 1.高位空消化\n\t- 2.归零轴\n\t- 3.两个原因';
  const tabs=await pads(input);
  assert.deepEqual(tabs.map(r=>r[0]),[true,true,true,true]);
  assert.ok(tabs.every(r=>r[1]==='7.2px'&&r[2]==='7.2px'));
  assert.deepEqual(tabs,await pads(input.replace(/\t/g,'    ')));
  await setup(input);
  assert.equal(await page.evaluate(()=>fixture.text()),input);
});

test('an unpaired ** does not remove Live Preview spacing from the lists after it',async()=>{
  const input='- **规律**——见后面的复盘**\n\t- 子项\n\n---\n\n- 第一条\n- 第二条**加粗**\n- 第三条';
  await setup(input);
  const rows=await page.locator('.cm-line').evaluateAll(ns=>ns.filter(n=>n.textContent.trim() && !/^[-—]+$/.test(n.textContent.trim())).map(n=>[n.className.includes('tet-list-line'),getComputedStyle(n).paddingTop]));
  assert.equal(rows.length,5);
  assert.ok(rows.every(r=>r[0]&&r[1]==='7.2px'),JSON.stringify(rows));
  assert.equal(await page.evaluate(()=>fixture.text()),input);
});

test('quote adjacent to heading and list does not swallow Live Preview layout',async()=>{
  const input='## 第一节\n> 第一段引用\n## 第二节\n> 第二段引用\n- 项目一\n- 项目二\n惰性续行';
  await setup(input);
  assert.equal(await page.locator('.tet-h2').count(),2);
  assert.equal(await page.locator('.tet-list-line').count(),2);
  assert.equal(await page.locator('.tet-list-continuation').count(),1);
  assert.equal(await page.locator('.tet-list-line').nth(1).evaluate(n=>getComputedStyle(n).paddingBottom),'7.2px');
  assert.equal(await page.locator('.tet-list-continuation').evaluate(n=>getComputedStyle(n).lineHeight),'25.92px');
  assert.equal(await page.locator('.tet-list-continuation').evaluate(n=>getComputedStyle(n).paddingTop),'7.2px');
  assert.equal(await page.locator('.tet-list-continuation').evaluate(n=>getComputedStyle(n).paddingBottom),'7.2px');
  assert.equal(await page.evaluate(()=>fixture.text()),input);
  assert.equal(await page.evaluate(()=>fixture.backups.length),0);
});

test('formatting repaired quote boundaries agrees with standard reading Markdown structure',async()=>{
  const text=await page.evaluate(()=>formatNote('## 第一节\n> 引用\n## 第二节\n> 另一引用\n- 项目一\n- 项目二\n后续正文').text);
  await setup(text,'reading');
  assert.equal(await page.locator('h2').count(),2);assert.equal(await page.locator('blockquote').count(),2);assert.equal(await page.locator('li').count(),2);
  assert.equal(await page.locator('blockquote h2,blockquote ul').count(),0);
  assert.equal(await page.locator('.markdown-preview-view > p').last().textContent(),'后续正文');
});

// A scripted speech engine: records utterances; tests end them on demand.
async function fakeSpeech() {
  await page.evaluate(()=>{
    window.spoken=[];
    const synth={speaking:false,pending:false,current:null,
      getVoices:()=>[{name:'中文甲',lang:'zh-CN',localService:true},{name:'中文乙',lang:'zh-TW',localService:true},{name:'English',lang:'en-US',localService:true}],
      speak(u){this.current=u;this.speaking=true;spoken.push({text:u.text,rate:u.rate,voice:u.voice?.name});setTimeout(()=>u.onstart?.(),0);},
      cancel(){const u=this.current;this.current=null;this.speaking=false;if(u)setTimeout(()=>u.onerror?.({error:'interrupted'}),0);},
      end(){const u=this.current;this.current=null;this.speaking=false;u?.onend?.();},
      addEventListener(){}};
    Object.defineProperty(window,'speechSynthesis',{value:synth,configurable:true});
    window.SpeechSynthesisUtterance=class{constructor(text){this.text=text;}};
  });
}
const said=()=>page.evaluate(()=>spoken.map(s=>s.text));
const endSentence=async()=>{await page.evaluate(()=>speechSynthesis.end());await page.waitForTimeout(120);};
test('listening reads sentences in order, highlights them, follows edits and remembers the position',async()=>{
  const input='# 标题\n\n第一句。第二句！\n\n```js\n代码\n```\n\n第三句[[笔记|别名]]。';
  await setup(input);await fakeSpeech();
  const action=page.locator('.view-action[data-icon=headphones]');
  assert.equal(await action.count(),1);
  await action.click();await page.waitForTimeout(120);
  assert.deepEqual(await said(),['标题']);
  assert.equal(await page.locator('.tet-speaking').textContent(),'标题');
  assert.equal(await page.locator('.tet-speech-bar').getAttribute('data-state'),'playing');
  await endSentence();
  assert.equal(await page.locator('.tet-speaking').textContent(),'第一句。');
  await page.locator('.tet-speech-btn[aria-label="下一句"]').click();await page.waitForTimeout(150);
  assert.equal((await said()).at(-1),'第二句！');
  // Pause and resume repeat the current sentence; nothing else is spoken meanwhile.
  await page.locator('.tet-speech-main').click();await page.waitForTimeout(80);
  assert.equal(await page.locator('.tet-speech-bar').getAttribute('data-state'),'paused');
  const count=(await said()).length;
  await page.locator('.tet-speech-main').click();await page.waitForTimeout(150);
  assert.equal((await said()).length,count+1);assert.equal((await said()).at(-1),'第二句！');
  // Text inserted above while listening: reading continues after the mapped sentence, skipping code.
  await page.evaluate(()=>fixture.cm.dispatch({changes:{from:0,insert:'新增一段。\n\n'}}));
  await endSentence();
  assert.equal((await said()).at(-1),'第三句别名。');
  assert.equal(await page.locator('.tet-speaking').textContent(),'第三句[[笔记|别名]]。');
  // Speed applies at once and is saved.
  await page.locator('.tet-speech-rate').click();
  await page.evaluate(()=>lastMenu.items.find(i=>i.title==='1.5×').run());await page.waitForTimeout(150);
  assert.equal(await page.evaluate(()=>spoken.at(-1).rate),1.5);
  assert.equal(await page.evaluate(()=>fixture.plugin.settings.speechRate),1.5);
  const progress=await page.evaluate(()=>fixture.plugin.settings.speechProgress['笔记/验收.md']);
  assert.equal(progress.t,'第三句别名。');assert.equal(progress.d,false);
  // Closing removes the bar and highlight; the button resumes at the saved sentence.
  await page.locator('.tet-speech-btn[aria-label="关闭听书"]').click();
  assert.equal(await page.locator('.tet-speech-bar').count(),0);assert.equal(await page.locator('.tet-speaking').count(),0);
  await action.click();await page.waitForTimeout(150);
  assert.equal((await said()).at(-1),'第三句别名。');
  await endSentence();
  assert.equal(await page.locator('.tet-speech-bar').getAttribute('data-state'),'ended');
  assert.equal(await page.evaluate(()=>fixture.plugin.settings.speechProgress['笔记/验收.md'].d),true);
  assert.equal(await page.evaluate(()=>fixture.text()),'新增一段。\n\n'+input);
  // A selection is read on its own and does not move the saved position.
  await page.locator('.tet-speech-btn[aria-label="关闭听书"]').click();
  await page.evaluate(()=>{const from=fixture.cm.state.doc.toString().indexOf('第一句');fixture.cm.dispatch({selection:{anchor:from,head:from+3}});});
  await action.click();await page.waitForTimeout(150);
  assert.equal((await said()).at(-1),'第一句');
  await endSentence();
  assert.equal(await page.locator('.tet-speech-bar').getAttribute('data-state'),'ended');
  assert.equal(await page.evaluate(()=>fixture.plugin.settings.speechProgress['笔记/验收.md'].d),true);
  // Unloading stops speech and removes the header button.
  await page.evaluate(()=>fixture.plugin.onunload());
  assert.equal(await action.count(),0);assert.equal(await page.locator('.tet-speech-bar').count(),0);
});
test('listening in Reading view highlights the rendered sentence and settings list Chinese voices',async()=>{
  await setup('第一段。\n\n| 层次 | 职责 |\n| --- | --- |\n| 甲 | 乙 |\n\n结尾。','reading');await fakeSpeech();
  await page.locator('.view-action[data-icon=headphones]').click();await page.waitForTimeout(120);
  const painted=()=>page.evaluate(()=>{const h=CSS.highlights.get('tet-speaking');return h?[...h][0].toString():null;});
  assert.equal(await painted(),'第一段。');
  await endSentence();
  assert.equal((await said()).at(-1),'层次 ， 职责');
  assert.equal((await painted()).replace(/\s/g,''),'层次职责');
  await endSentence();await endSentence();await endSentence();
  assert.equal(await painted(),null);
  await page.evaluate(()=>{fixture.plugin.tab.display();document.body.appendChild(fixture.plugin.tab.containerEl);});
  const options=await page.locator('select').nth(1).evaluate(s=>[...s.options].map(o=>o.textContent));
  assert.deepEqual(options,['自动（优先中文）','中文甲','中文乙']);
  assert.match(await page.getByText(/已记住 \d+ 篇笔记的位置/).textContent(),/已记住 1 篇/);
  await page.evaluate(()=>fixture.plugin.tab.containerEl.remove());
});
// No system engine (as in Obsidian for Android): automatic mode reads Baidu audio.
async function fakeOnline() {
  await page.evaluate(()=>{
    Object.defineProperty(window,'speechSynthesis',{value:undefined,configurable:true});
    window.requests=[];window.audios=[];window.onlineStatus=200;
    window.requestUrlMock=async options=>{requests.push(decodeURIComponent(new URL(options.url).searchParams.get('text')));
      return onlineStatus===200 ? {status:200,headers:{'Content-Type':'audio/mpeg'},arrayBuffer:new Uint8Array([255,251,0,0]).buffer} : {status:onlineStatus,headers:{'content-type':'text/html'},arrayBuffer:new ArrayBuffer(0)};};
    window.Audio=class{constructor(src){this.src=src;this.paused=true;this.playbackRate=1;}play(){this.paused=false;audios.push(this);return Promise.resolve();}pause(){this.paused=true;}end(){this.onended?.();}};
  });
}
test('without a system voice, listening reads Baidu audio with prefetch, mid-sentence pause and instant speed',async()=>{
  await setup('第一句。第二句。第三句。第四句。');await fakeOnline();
  await page.locator('.view-action[data-icon=headphones]').click();await page.waitForTimeout(120);
  // The current sentence plus the next two are requested once each.
  assert.deepEqual(await page.evaluate(()=>requests),['第一句。','第二句。','第三句。']);
  assert.equal(await page.evaluate(()=>audios.length),1);
  assert.equal(await page.locator('.tet-speaking').textContent(),'第一句。');
  // Speed changes the playing audio; nothing is downloaded again.
  await page.locator('.tet-speech-rate').click();
  await page.evaluate(()=>lastMenu.items.find(i=>i.title==='1.25×').run());await page.waitForTimeout(80);
  assert.equal(await page.evaluate(()=>audios.at(-1).playbackRate),1.25);
  // Pause keeps the position inside the sentence: resume plays the same audio.
  await page.locator('.tet-speech-main').click();await page.waitForTimeout(50);
  assert.equal(await page.evaluate(()=>audios.at(-1).paused),true);
  await page.locator('.tet-speech-main').click();await page.waitForTimeout(50);
  assert.equal(await page.evaluate(()=>audios.length===2 && audios[0]===audios[1] && !audios[1].paused),true);
  assert.equal(await page.evaluate(()=>requests.length),3);
  await page.evaluate(()=>audios.at(-1).end());await page.waitForTimeout(120);
  assert.equal(await page.locator('.tet-speaking').textContent(),'第二句。');
  assert.equal(await page.evaluate(()=>requests.at(-1)),'第四句。');
  // A failing service is retried twice, then reading pauses on that sentence;
  // the play button tries it again once the network is back.
  await page.evaluate(()=>{onlineStatus=500;fixture.plugin.speech.cache.clear();requests.length=0;audios.at(-1).end();});
  await page.waitForTimeout(2600);
  assert.equal(await page.evaluate(()=>requests.filter(t=>t==='第三句。').length),3);
  assert.equal(await page.locator('.tet-speech-bar').getAttribute('data-state'),'paused');
  assert.equal(await page.locator('.tet-speaking').textContent(),'第三句。');
  assert.ok((await page.evaluate(()=>fixture.notices.at(-1))).includes('已自动重试 2 次'));
  await page.evaluate(()=>{onlineStatus=200;});
  await page.locator('.tet-speech-main').click();await page.waitForTimeout(150);
  assert.equal(await page.locator('.tet-speech-bar').getAttribute('data-state'),'playing');
  assert.equal(await page.evaluate(()=>!audios.at(-1).paused),true);
  await page.locator('.tet-speech-btn[aria-label="关闭听书"]').click();
  assert.equal(await page.evaluate(()=>fixture.plugin.speech.cache.size),0);
  // Settings offer the reading source; system voices are hidden without a system engine.
  await page.evaluate(()=>{fixture.plugin.tab.display();document.body.appendChild(fixture.plugin.tab.containerEl);});
  assert.deepEqual(await page.locator('select').first().evaluate(s=>[...s.options].map(o=>o.textContent)),['自动（推荐）','系统声音（离线）','百度朗读（联网）']);
  assert.equal(await page.getByText('系统声音',{exact:true}).count(),0);
  await page.evaluate(()=>fixture.plugin.tab.containerEl.remove());
  // Choosing the system engine explicitly on such a device explains why it cannot read.
  await page.evaluate(()=>{fixture.plugin.settings.speechEngine='system';});
  await page.locator('.view-action[data-icon=headphones]').click();
  assert.ok((await page.evaluate(()=>fixture.notices.at(-1))).includes('没有提供系统朗读'));
  await page.evaluate(()=>{fixture.plugin.settings.speechEngine='auto';delete window.requestUrlMock;});
});

test('listening highlight colour, hand-scroll following and double-tap pause / resume',async()=>{
  await setup('第一句是一句比较长的话。第二句。第三句。');await fakeSpeech();
  await page.locator('.view-action[data-icon=headphones]').click();await page.waitForTimeout(120);
  // Preset colours reach the editor highlight through the layout variables.
  const bg=()=>page.locator('.tet-speaking').evaluate(n=>getComputedStyle(n).backgroundColor);
  assert.equal(await bg(),'rgba(255, 208, 0, 0.45)');
  await page.evaluate(async()=>{fixture.plugin.settings.speechHighlight='blue';await fixture.plugin.saveSettings();});
  assert.equal(await bg(),'rgba(64, 156, 255, 0.42)');
  // Touches: a tap that jitters a few pixels is not a scroll; a real drag is.
  const touch=(selector,dx,dy)=>page.evaluate(([sel,dx,dy])=>{
    const el=document.querySelector(sel),r=el.getBoundingClientRect(),x=r.left+5,y=r.top+5;
    const fire=(type,px,py)=>{const e=new Event(type,{bubbles:true});e.touches=[{clientX:px,clientY:py}];el.dispatchEvent(e);};
    fire('touchstart',x,y);fire('touchmove',x+dx,y+dy);
  },[selector,dx,dy]);
  const follow=()=>page.locator('.tet-speech-bar').getAttribute('data-follow');
  await touch('.tet-speech-main',3,4);assert.equal(await follow(),'true');
  await touch('.cm-content',2,3);assert.equal(await follow(),'true');
  await touch('.cm-content',0,40);assert.equal(await follow(),'false');
  // After a quiet pause the next sentence follows again by itself.
  await page.evaluate(()=>{fixture.plugin.speech.session.handScroll=Date.now()-7000;});
  await endSentence();
  assert.equal(await follow(),'true');
  assert.equal(await page.locator('.tet-speaking').textContent(),'第二句。');
  // Double-clicking the highlighted sentence pauses and resumes; no word stays selected.
  const box=await page.locator('.tet-speaking').boundingBox();
  const state=()=>page.locator('.tet-speech-bar').getAttribute('data-state');
  await page.mouse.dblclick(box.x+box.width/2,box.y+box.height/2);await page.waitForTimeout(80);
  assert.equal(await state(),'paused');
  assert.equal(await page.evaluate(()=>fixture.cm.state.selection.main.empty),true);
  const count=(await said()).length;
  await page.mouse.dblclick(box.x+box.width/2,box.y+box.height/2);await page.waitForTimeout(150);
  assert.equal(await state(),'playing');
  assert.equal((await said()).length,count+1);assert.equal((await said()).at(-1),'第二句。');
  // Double-clicking other text does nothing to playback.
  const other=await page.evaluate(()=>{const c=fixture.cm.coordsAtPos(fixture.cm.state.doc.toString().indexOf('第三句')+1);return {x:c.left+2,y:(c.top+c.bottom)/2};});
  await page.mouse.dblclick(other.x,other.y);await page.waitForTimeout(80);
  assert.equal(await state(),'playing');
  await page.evaluate(async()=>{fixture.plugin.settings.speechHighlight='yellow';await fixture.plugin.saveSettings();fixture.plugin.speech.stop();});
});
test('double-clicking the highlighted sentence in Reading view pauses listening',async()=>{
  await setup('第一句。第二句。','reading');await fakeSpeech();
  await page.locator('.view-action[data-icon=headphones]').click();await page.waitForTimeout(120);
  const rect=await page.evaluate(()=>{const r=[...CSS.highlights.get('tet-speaking')][0].getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};});
  await page.mouse.dblclick(rect.x,rect.y);await page.waitForTimeout(80);
  assert.equal(await page.locator('.tet-speech-bar').getAttribute('data-state'),'paused');
  assert.equal(await page.evaluate(()=>getSelection().isCollapsed),true);
  await page.evaluate(()=>fixture.plugin.speech.stop());
});

test('in the editor, sentences inside a drawn table widget are highlighted on the drawn text',async()=>{
  await setup('前文。\n\n| 层次 | 职责 |\n| --- | --- |\n| 甲 | 乙 |\n\n后文。');await fakeSpeech();
  await page.locator('.view-action[data-icon=headphones]').click();await page.waitForTimeout(120);
  const painted=()=>page.evaluate(()=>{const h=CSS.highlights.get('tet-speaking');return h?[...h][0].toString().replace(/\s/g,''):null;});
  assert.equal(await page.locator('.tet-speaking').textContent(),'前文。');
  assert.equal(await painted(),null);
  await endSentence();
  assert.equal((await said()).at(-1),'层次 ， 职责');
  assert.equal(await painted(),'层次职责');
  assert.ok(await page.evaluate(()=>!![...CSS.highlights.get('tet-speaking')][0].startContainer.parentElement.closest('.cm-table-widget')));
  // Double-tapping the drawn sentence pauses as well.
  const rect=await page.evaluate(()=>{const r=[...CSS.highlights.get('tet-speaking')][0].getClientRects()[0];return {x:r.left+r.width/2,y:r.top+r.height/2};});
  await page.mouse.dblclick(rect.x,rect.y);await page.waitForTimeout(80);
  assert.equal(await page.locator('.tet-speech-bar').getAttribute('data-state'),'paused');
  await page.locator('.tet-speech-main').click();await page.waitForTimeout(150);
  await endSentence();await endSentence();
  assert.equal(await page.locator('.tet-speaking').textContent(),'后文。');
  assert.equal(await painted(),null);
  await page.evaluate(()=>fixture.plugin.speech.stop());
});

// Older WebViews (seen on a Huawei phone) have no CSS Custom Highlight API.
// Reading: the Huawei case, API objects present but ::highlight() not painted.
// Editor table: no Highlight constructor at all.
test('without a working CSS Highlight API, the sentence is covered by translucent boxes that follow it',async()=>{
  for(const [text,mode,second] of [['第一段。\n\n第二段。','reading','第二段。'],['前文。\n\n| 层次 | 职责 |\n| --- | --- |\n| 甲 | 乙 |','live','层次 ， 职责']]) {
    await setup(text,mode);await fakeSpeech();
    await page.evaluate(mode=>{
      window.savedHighlight=window.Highlight;window.savedSupports=CSS.supports;
      if(mode==='reading') CSS.supports=(...a)=>/::highlight/.test(a[0])?false:window.savedSupports.apply(CSS,a);
      else window.Highlight=undefined;
    },mode);
    await page.locator('.view-action[data-icon=headphones]').click();await page.waitForTimeout(120);
    if(mode==='reading') {
      // The boxes sit exactly on the rendered sentence.
      const check=await page.evaluate(()=>{const r=fixture.plugin.speech.session.range.getClientRects()[0],b=document.querySelector('.tet-speech-box').getBoundingClientRect();return [Math.abs(r.left-b.left),Math.abs(r.top-b.top),Math.abs(r.width-b.width)];});
      for(const d of check) assert.ok(d<0.6,JSON.stringify(check));
    }
    await endSentence();
    assert.equal((await said()).at(-1),second);
    const boxes=await page.locator('.tet-speech-overlay .tet-speech-box').count();
    assert.ok(boxes>=1,String(boxes));
    // The diagnostics command reports the fallback and the found sentence.
    await page.evaluate(()=>fixture.plugin.commands.get('read-aloud-diagnostics').callback());
    const facts=await page.locator('.tet-diagnostics tr').evaluateAll(rows=>Object.fromEntries(rows.map(r=>[r.cells[0].textContent,r.cells[1].textContent])));
    assert.equal(facts['能画新式高亮'],'不能');assert.equal(facts['使用的高亮方式'],'覆盖色块');assert.equal(facts['在页面上找到这句'],'找到了');
    assert.ok(Number(facts['覆盖色块数量'])>=1);
    await page.evaluate(()=>document.querySelector('.modal')?.remove());
    // Boxes never catch taps: double-tapping the sentence still pauses.
    assert.equal(await page.locator('.tet-speech-overlay').evaluate(n=>getComputedStyle(n).pointerEvents),'none');
    const rect=await page.evaluate(()=>{const r=fixture.plugin.speech.session.range.getClientRects()[0];return {x:r.left+r.width/2,y:r.top+r.height/2};});
    await page.mouse.dblclick(rect.x,rect.y);await page.waitForTimeout(80);
    assert.equal(await page.locator('.tet-speech-bar').getAttribute('data-state'),'paused');
    // Stopping removes the layer and its listeners.
    await page.locator('.tet-speech-btn[aria-label="关闭听书"]').click();
    assert.equal(await page.locator('.tet-speech-overlay').count(),0);
    await page.evaluate(()=>{window.Highlight=window.savedHighlight;CSS.supports=window.savedSupports;});
  }
});

// Chromium 114 (an Android WebView) paints ::highlight() transparent when its
// colour comes from var(); the rule must carry a literal colour.
test('the read-aloud ::highlight rule uses a literal colour that follows the chosen preset',async()=>{
  await setup('第一句。第二句。','reading');await fakeSpeech();
  const rule=()=>page.evaluate(()=>document.getElementById('tet-layout-vars').textContent.split('\n').find(l=>l.includes('::highlight')));
  assert.equal(await rule(),'::highlight(tet-speaking) { background-color: rgba(255, 208, 0, .45); }');
  for(const sheet of await page.evaluate(()=>[...document.styleSheets].flatMap(s=>{try{return [...s.cssRules].map(r=>r.cssText);}catch{return [];}}).filter(t=>t.includes('::highlight'))))
    assert.ok(!sheet.includes('var('),sheet);
  await page.locator('.view-action[data-icon=headphones]').click();await page.waitForTimeout(120);
  const painted=()=>page.evaluate(()=>{const el=fixture.plugin.speech.session.range.startContainer.parentElement;return getComputedStyle(el,'::highlight(tet-speaking)').backgroundColor;});
  assert.equal(await painted(),'rgba(255, 208, 0, 0.45)');
  await page.evaluate(async()=>{fixture.plugin.settings.speechHighlight='green';await fixture.plugin.saveSettings();});
  assert.equal(await painted(),'rgba(46, 204, 113, 0.42)');
  // The diagnostics report the real colour of the painted sentence.
  await page.evaluate(()=>fixture.plugin.commands.get('read-aloud-diagnostics').callback());
  const facts=await page.locator('.tet-diagnostics tr').evaluateAll(rows=>Object.fromEntries(rows.map(r=>[r.cells[0].textContent,r.cells[1].textContent])));
  assert.equal(facts['高亮实际颜色'],'rgba(46, 204, 113, 0.42)');
  await page.evaluate(async()=>{document.querySelector('.modal')?.remove();fixture.plugin.settings.speechHighlight='yellow';await fixture.plugin.saveSettings();fixture.plugin.speech.stop();});
});

test('while the player is open, double-tapping another sentence reads from there',async()=>{
  // Editor: paragraphs, a drawn table, and a paused player.
  await setup('第一段。\n\n第二段。\n\n| 层次 | 职责 |\n| --- | --- |\n| 甲 | 乙 |\n\n第三段。');await fakeSpeech();
  await page.locator('.view-action[data-icon=headphones]').click();await page.waitForTimeout(120);
  const at=text=>page.evaluate(t=>{const c=fixture.cm.coordsAtPos(fixture.cm.state.doc.toString().indexOf(t)+1);return {x:c.left+2,y:(c.top+c.bottom)/2};},text);
  const state=()=>page.locator('.tet-speech-bar').getAttribute('data-state');
  let p=await at('第三段');
  await page.mouse.dblclick(p.x,p.y);await page.waitForTimeout(150);
  assert.equal((await said()).at(-1),'第三段。');
  assert.equal(await page.locator('.tet-speaking').textContent(),'第三段。');
  assert.equal(await page.evaluate(()=>fixture.cm.state.selection.main.empty),true);
  // Paused: a double-tap elsewhere starts playing from there.
  await page.locator('.tet-speech-main').click();await page.waitForTimeout(80);
  assert.equal(await state(),'paused');
  p=await at('第一段');
  await page.mouse.dblclick(p.x,p.y);await page.waitForTimeout(150);
  assert.equal(await state(),'playing');
  assert.equal((await said()).at(-1),'第一段。');
  // A cell of the drawn table jumps to that row.
  const cell=await page.locator('.cm-table-widget td').first().boundingBox();
  await page.mouse.dblclick(cell.x+8,cell.y+cell.height/2);await page.waitForTimeout(150);
  assert.equal((await said()).at(-1),'甲 ， 乙');
  // With the player closed, a double-click is just a word selection again.
  await page.locator('.tet-speech-btn[aria-label="关闭听书"]').click();
  const count=(await said()).length;
  p=await at('第二段');
  await page.mouse.dblclick(p.x,p.y);await page.waitForTimeout(150);
  assert.equal((await said()).length,count);
  assert.equal(await page.locator('.tet-speech-bar').count(),0);
  // Reading view: a double-tap on another paragraph reads from it.
  await setup('第一段。\n\n第二段。\n\n第三段。','reading');await fakeSpeech();
  await page.locator('.view-action[data-icon=headphones]').click();await page.waitForTimeout(120);
  const third=await page.locator('.markdown-preview-view p').nth(2).boundingBox();
  await page.mouse.dblclick(third.x+10,third.y+third.height/2);await page.waitForTimeout(150);
  assert.equal((await said()).at(-1),'第三段。');
  assert.equal(await page.evaluate(()=>[...CSS.highlights.get('tet-speaking')][0].toString()),'第三段。');
  assert.equal(await page.evaluate(()=>getSelection().isCollapsed),true);
  await page.evaluate(()=>fixture.plugin.speech.stop());
});

// Newer Obsidian draws a zoom button (.embed-actions) on images and opens an
// image viewer on double-click; resizing must not swallow either.
test('image resizing leaves Obsidian zoom button and double-click zoom working',async()=>{
  for(const mode of ['live','reading']) {
    await setup('![[图.png]]',mode);
    await page.waitForFunction(()=>[...document.images].every(i=>i.complete&&i.naturalWidth));
    await page.evaluate(()=>{
      window.zoomClicks=0;window.imageDblclicks=0;window.secondClicks=0;
      const embed=document.querySelector('.internal-embed');
      const actions=embed.appendChild(document.createElement('div'));actions.className='embed-actions';
      const zoom=actions.appendChild(document.createElement('div'));zoom.className='embed-action';zoom.setAttribute('aria-label','放大');zoom.textContent='+';
      Object.assign(actions.style,{position:'absolute',zIndex:'5'});embed.style.position='relative';
      zoom.addEventListener('click',()=>zoomClicks++);
      // The "edit this block" (</>) button sits on the embed as well.
      window.editClicks=0;
      const edit=actions.appendChild(document.createElement('div'));edit.className='edit-block-button clickable-icon';edit.setAttribute('aria-label','编辑这个区块');edit.textContent='</>';
      edit.addEventListener('click',()=>editClicks++);
      const img=embed.querySelector('img');
      img.addEventListener('dblclick',()=>imageDblclicks++);
      img.addEventListener('click',e=>{if(e.detail===2)secondClicks++;});
    });
    // The zoom button gets its click; no resize handles appear.
    await page.locator('.embed-action').click();await page.waitForTimeout(80);
    assert.equal(await page.evaluate(()=>zoomClicks),1,mode);
    assert.equal(await page.locator('.tet-resize-overlay').count(),0,mode);
    await page.locator('.edit-block-button').click();await page.waitForTimeout(80);
    assert.equal(await page.evaluate(()=>editClicks),1,mode);
    assert.equal(await page.locator('.tet-resize-overlay').count(),0,mode);
    // A single click still shows the resize handles.
    const box=await page.locator('img').boundingBox();
    await page.mouse.click(box.x+box.width/2,box.y+box.height/2);await page.waitForTimeout(120);
    assert.equal(await page.locator('.tet-resize-overlay').count(),1,mode);
    await page.keyboard.press('Escape');
    // A double-click reaches the image, including its second click, and closes the handles.
    await page.mouse.dblclick(box.x+box.width/2,box.y+box.height/2);await page.waitForTimeout(120);
    assert.equal(await page.evaluate(()=>imageDblclicks),1,mode);
    assert.equal(await page.evaluate(()=>secondClicks),1,mode);
    assert.equal(await page.locator('.tet-resize-overlay').count(),0,mode);
  }
});

// Drag-to-move blocks. Lines are 1-based like CodeMirror; the pointer aims at
// the top edge of the line the block should land before.
async function lineY(n,edge='top') {
  return page.evaluate(([n,edge])=>{const cm=fixture.cm,doc=cm.state.doc;const b=n>doc.lines?cm.lineBlockAt(doc.length):cm.lineBlockAt(doc.line(n).from);return cm.documentTop+(n>doc.lines||edge==='bottom'?b.bottom:b.top);},[n,edge]);
}
async function hoverLine(n) {
  const x=await page.evaluate(()=>fixture.cm.contentDOM.getBoundingClientRect().left+60);
  await page.mouse.move(x,(await lineY(n))+6);
  await page.waitForTimeout(30);
}
async function dragBlock(fromLine,toLine,{x=null,release=true}={}) {
  // Older Chromium drops mouse events below the window: keep the whole note visible.
  await page.setViewportSize({width:1200,height:1600});
  await page.waitForTimeout(50);
  await hoverLine(fromLine);
  const handle=await page.locator('.tet-drag-handle').boundingBox();
  assert.ok(handle,'handle visible');
  await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2);await page.mouse.down();
  const left=await page.evaluate(()=>fixture.cm.contentDOM.getBoundingClientRect().left);
  const y=(await lineY(toLine))+1;
  assert.ok(y<1600,`line ${toLine} at ${y} is inside the window`);
  await page.mouse.move(x??left+40,y,{steps:6});
  if(release){await page.mouse.up();await page.waitForTimeout(60);await page.setViewportSize({width:1200,height:900});}
}
const dragDoc=['# 一','','段落一','续行','','## 甲','','- a','\t- a1','\t- a2','- b','','![[图.png]]','','## 乙','','正文乙','','# 二','','尾段',''].join('\n');

test('drag handle appears beside headings, paragraphs, list items and images, not on blank lines',async()=>{
  await setup(dragDoc);
  for(const [line,kind] of [[1,'heading'],[3,'paragraph'],[8,'list'],[9,'list'],[13,'image']]) {
    await hoverLine(line);
    assert.equal(await page.locator('.tet-drag-handle').getAttribute('data-kind'),kind,`line ${line}`);
    assert.equal(await page.locator('.tet-drag-handle').isVisible(),true);
  }
  // The handle sits left of the text, vertically on the block's first row.
  await hoverLine(6);
  const handle=await page.locator('.tet-drag-handle').boundingBox(),top=await lineY(6),bottom=await lineY(6,'bottom');
  assert.ok(handle.y+handle.height/2>top && handle.y+handle.height/2<bottom);
  assert.ok(handle.x+handle.width<await page.evaluate(()=>fixture.cm.coordsAtPos(fixture.cm.state.doc.line(6).from).left));
  // A layout change above the block (an image growing) moves the handle with it.
  await page.evaluate(()=>{document.querySelector('.cm-content').style.paddingTop='120px';fixture.cm.requestMeasure();});
  await page.waitForTimeout(80);
  const moved=await page.locator('.tet-drag-handle').boundingBox();
  assert.equal(await page.locator('.tet-drag-handle').isVisible(),true);
  const top2=await lineY(6),bottom2=await lineY(6,'bottom');
  assert.ok(top2>top+90 && moved.y+moved.height/2>top2 && moved.y+moved.height/2<bottom2,`handle followed: ${handle.y} -> ${moved.y}, line ${top2}-${bottom2}`);
});

test('dragging a heading moves its whole section in one undo step',async()=>{
  await setup(dragDoc);
  await dragBlock(6,19);
  assert.equal(await page.evaluate(()=>fixture.text()),'# 一\n\n段落一\n续行\n\n## 乙\n\n正文乙\n\n## 甲\n\n- a\n\t- a1\n\t- a2\n- b\n\n![[图.png]]\n\n# 二\n\n尾段\n');
  assert.equal(await page.evaluate(()=>fixture.cm.state.doc.lineAt(fixture.cm.state.selection.main.head).text),'## 甲');
  await page.evaluate(()=>fixture.undo());
  assert.equal(await page.evaluate(()=>fixture.text()),dragDoc);
});

test('dragging list items, paragraphs and images',async()=>{
  await setup(dragDoc);
  // Tab child dragged before the next top-level item becomes its sibling.
  await dragBlock(9,11);
  assert.equal(await page.evaluate(()=>fixture.text()),dragDoc.replace('\t- a1\n\t- a2\n- b','\t- a2\n- a1\n- b'));
  await setup(dragDoc);
  await dragBlock(3,21);
  assert.equal(await page.evaluate(()=>fixture.text()),'# 一\n\n## 甲\n\n- a\n\t- a1\n\t- a2\n- b\n\n![[图.png]]\n\n## 乙\n\n正文乙\n\n# 二\n\n段落一\n续行\n\n尾段\n');
  await setup(dragDoc);
  await dragBlock(13,1);
  assert.equal(await page.evaluate(()=>fixture.text()),'![[图.png]]\n\n# 一\n\n段落一\n续行\n\n## 甲\n\n- a\n\t- a1\n\t- a2\n- b\n\n## 乙\n\n正文乙\n\n# 二\n\n尾段\n');
});

test('a drop indicator shows while dragging; Esc and the setting switch cancel',async()=>{
  await setup(dragDoc);
  await hoverLine(6);
  await page.screenshot({path:path.join(work,'block-drag-handle.png'),clip:{x:0,y:0,width:900,height:640}});
  await dragBlock(6,19,{release:false});
  await page.screenshot({path:path.join(work,'block-drag-dragging.png'),clip:{x:0,y:0,width:900,height:640}});
  assert.equal(await page.locator('.tet-drop-indicator').isVisible(),true);
  assert.equal(await page.locator('.tet-drag-source').count(),1);
  await page.keyboard.press('Escape');await page.mouse.up();await page.waitForTimeout(40);
  await page.setViewportSize({width:1200,height:900});
  assert.equal(await page.evaluate(()=>fixture.text()),dragDoc);
  assert.equal(await page.locator('.tet-drop-indicator').count(),0);
  await page.evaluate(()=>{fixture.plugin.settings.blockDrag=false;});
  await hoverLine(1);
  assert.equal(await page.locator('.tet-drag-handle').isVisible(),false);
});

test('a folded heading section moves whole and stays folded',async()=>{
  await setup(dragDoc);
  await page.evaluate(()=>fixture.fold(6,13));
  assert.deepEqual(await page.evaluate(()=>fixture.folds()),[[6,13]]);
  await dragBlock(6,19);
  assert.equal(await page.evaluate(()=>fixture.text()),'# 一\n\n段落一\n续行\n\n## 乙\n\n正文乙\n\n## 甲\n\n- a\n\t- a1\n\t- a2\n- b\n\n![[图.png]]\n\n# 二\n\n尾段\n');
  assert.deepEqual(await page.evaluate(()=>fixture.folds()),[[10,17]]);
});

test('every handle sits in one column, the heading handle\'s, whatever the block or its indent',async()=>{
  await setup('# 标题\n\n正文\n\n- 列表\n\t- 子列表\n\n![[图.png]]\n\n```\n代码\n```\n\n> 引用\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n\t知识行\n');
  const xs=[];
  for(const line of [1,3,5,6,8,11,14,16,20]) {
    await hoverLine(line);
    const h=await page.locator('.tet-drag-handle').boundingBox();
    assert.ok(h,`handle on line ${line}`);
    xs.push(Math.round(h.x));
  }
  assert.equal(new Set(xs).size,1,`one column: ${xs}`);
  const text=await page.evaluate(()=>fixture.cm.coordsAtPos(0).left);
  assert.ok(xs[0]+18<text,'left of the text');
});

test('code blocks, quotes and tables get a handle and drag whole',async()=>{
  const doc=['正文','','```js','let a=1','```','','> 引用一','> 续','','| a | b |','| --- | --- |','| 1 | 2 |','','尾',''].join('\n');
  await setup(doc);
  for(const [line,kind] of [[3,'code'],[4,'code'],[7,'quote'],[10,'table']]) {
    await hoverLine(line);
    assert.equal(await page.locator('.tet-drag-handle').getAttribute('data-kind'),kind,`line ${line}`);
  }
  await dragBlock(10,1);
  assert.equal(await page.evaluate(()=>fixture.text()),'| a | b |\n| --- | --- |\n| 1 | 2 |\n\n正文\n\n```js\nlet a=1\n```\n\n> 引用一\n> 续\n\n尾\n');
  await setup(doc);
  await dragBlock(3,14);
  assert.equal(await page.evaluate(()=>fixture.text()),'正文\n\n> 引用一\n> 续\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n```js\nlet a=1\n```\n\n尾\n');
  await setup(doc);
  await dragBlock(7,1);
  assert.equal(await page.evaluate(()=>fixture.text()),'> 引用一\n> 续\n\n正文\n\n```js\nlet a=1\n```\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n尾\n');
  // Tab knowledge row: handle outside its grey box, drags like a block.
  await setup('正文\n\n\t对我有用的就有价值\n\n尾\n');
  await hoverLine(3);
  assert.equal(await page.locator('.tet-drag-handle').getAttribute('data-kind'),'tab');
  const handle=await page.locator('.tet-drag-handle').boundingBox(),row=await page.locator('.tet-tab-knowledge-line').boundingBox();
  assert.ok(handle.x+handle.width<=row.x+2,`handle ${handle.x}+${handle.width} left of the box ${row.x}`);
  await dragBlock(3,1);
  assert.equal(await page.evaluate(()=>fixture.text()),'\t对我有用的就有价值\n\n正文\n\n尾\n');
  await setup(doc);
  await dragBlock(7,1);
  assert.equal(await page.evaluate(()=>fixture.text()),'> 引用一\n> 续\n\n正文\n\n```js\nlet a=1\n```\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n尾\n');
});

// Phones: a touch page with real touch events sent through the DevTools protocol.
async function touchPage() {
  const context=await browser.newContext({viewport:{width:420,height:1600},hasTouch:true,isMobile:true});
  const p=await context.newPage();
  await p.bringToFront();
  await p.route('https://fixture.invalid/**',route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#d8eaff"/></svg>'}));
  // Obsidian mobile lays out at device width, like any phone page with this tag.
  await p.setContent('<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body></body></html>');
  await p.addStyleTag({content:page.css+'body{padding:16px}.cm-editor{width:auto}'});
  await p.addScriptTag({content:page.bundle});
  const cdp=await context.newCDPSession(p);
  const touch=(type,x,y)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:[{x,y}]});
  const y=n=>p.evaluate(n=>{const cm=fixture.cm,doc=cm.state.doc;const b=n>doc.lines?cm.lineBlockAt(doc.length):cm.lineBlockAt(doc.line(n).from);return cm.documentTop+(n>doc.lines?b.bottom:b.top);},n);
  const x=()=>p.evaluate(()=>fixture.cm.contentDOM.getBoundingClientRect().left+40);
  return {p,context,touch,y,x};
}
test('touch: long-press lifts a block, it follows the finger and drops at the line',async()=>{
  const {p,context,touch,y,x}=await touchPage();
  try {
    await p.evaluate(t=>window.setup(t),dragDoc);
    // Let the image load first: it pushes the lines below it down.
    await p.waitForFunction(()=>[...document.images].every(i=>i.complete));await p.waitForTimeout(100);
    const x0=await x(),from=(await y(6))+6;
    await touch('touchStart',x0,from);await p.waitForTimeout(450);
    assert.equal(await p.locator('.tet-drag-ghost').count(),1,'block lifted');
    // Lifted: nothing selectable, so the system's long-press selection has nothing to grab.
    assert.equal(await p.evaluate(()=>fixture.cm.contentDOM.getAttribute('contenteditable')),'false');
    // Aim with the editor's measured heights (an image widget is measured lazily).
    const to=(await y(19))+1;
    // The card shows the whole block (heading, list, nested items) at text width.
    const card=await p.locator('.tet-drag-ghost').textContent();
    for(const part of ['甲','a1','a2','b']) assert.ok(card.includes(part),`card has ${part}: ${card}`);
    assert.ok((await p.locator('.tet-drag-ghost').boundingBox()).width>300);
    for(let i=1;i<=6;i++){await touch('touchMove',x0,from+(to-from)*i/6);await p.waitForTimeout(16);}
    assert.equal(await p.locator('.tet-drop-indicator').isVisible(),true);
    await p.screenshot({path:path.join(work,'block-drag-touch.png'),clip:{x:0,y:0,width:420,height:700}});
    const ghost=await p.locator('.tet-drag-ghost').boundingBox();
    assert.ok(ghost.y+ghost.height<=to-20 && ghost.y+ghost.height>to-60,`ghost floats just above the finger: ${ghost.y}+${ghost.height} vs ${to}`);
    await touch('touchEnd');await p.waitForTimeout(60);
    assert.equal(await p.evaluate(()=>fixture.text()),'# 一\n\n段落一\n续行\n\n## 乙\n\n正文乙\n\n## 甲\n\n- a\n\t- a1\n\t- a2\n- b\n\n![[图.png]]\n\n# 二\n\n尾段\n');
    assert.equal(await p.locator('.tet-drag-ghost').count(),0);
    // No keyboard: the editor is not focused by a drop, and it is editable again.
    assert.equal(await p.evaluate(()=>fixture.cm.contentDOM.getAttribute('contenteditable')),'true');
    assert.equal(await p.evaluate(()=>fixture.cm.hasFocus),false);
    await p.evaluate(()=>fixture.undo());
    assert.equal(await p.evaluate(()=>fixture.text()),dragDoc);
  } finally { await context.close(); }
});
test('touch: a quick swipe scrolls instead; long-press lifts while typing unless the setting keeps it for selection',async()=>{
  const {p,context,touch,y,x}=await touchPage();
  try {
    await p.evaluate(t=>window.setup(t),dragDoc);await p.waitForTimeout(100);
    const x0=await x(),from=(await y(3))+6;
    await touch('touchStart',x0,from);await p.waitForTimeout(60);
    await touch('touchMove',x0,from+40);await p.waitForTimeout(400);
    assert.equal(await p.locator('.tet-drag-ghost').count(),0,'moved before the long press: no lift');
    await touch('touchEnd');await p.waitForTimeout(40);
    assert.equal(await p.evaluate(()=>fixture.text()),dragDoc);
    await p.evaluate(()=>fixture.cm.focus());
    await touch('touchStart',x0,from);await p.waitForTimeout(450);
    assert.equal(await p.locator('.tet-drag-ghost').count(),1,'typing: long press lifts by default');
    await touch('touchEnd');await p.waitForTimeout(40);
    assert.equal(await p.evaluate(()=>fixture.text()),dragDoc,'dropped where it was: nothing changes');
    assert.equal(await p.evaluate(()=>fixture.cm.contentDOM.getAttribute('contenteditable')),'true');
    await p.evaluate(()=>{fixture.plugin.settings.touchSelectWhileTyping=true;fixture.cm.focus();});
    await touch('touchStart',x0,from);await p.waitForTimeout(450);
    assert.equal(await p.locator('.tet-drag-ghost').count(),0,'setting on: typing long press is left to the system');
    await touch('touchEnd');
    await p.evaluate(()=>{fixture.cm.contentDOM.blur();fixture.plugin.settings.blockDrag=false;});
    await touch('touchStart',x0,from);await p.waitForTimeout(450);
    assert.equal(await p.locator('.tet-drag-ghost').count(),0,'setting off');
    await touch('touchEnd');
  } finally { await context.close(); }
});

test('touch: a drop position off screen is never chosen; with none on screen, releasing cancels',async()=>{
  const {p,context,touch,y,x}=await touchPage();
  try {
    const doc=['# 一','','开头','','# 二',''].concat(...Array.from({length:80},(_,i)=>[`第${i}段`,''])).concat(['# 三','','尾','']).join('\n');
    // The editor scrolls inside its own pane, as in Obsidian.
    await p.addStyleTag({content:'.cm-editor{height:1200px}'});
    await p.evaluate(t=>window.setup(t),doc);await p.waitForTimeout(100);
    assert.equal(await p.evaluate(()=>innerHeight),1600,'phone page at device width');
    const x0=await x();
    await touch('touchStart',x0,(await y(5))+6);await p.waitForTimeout(450);
    assert.equal(await p.locator('.tet-drag-ghost').count(),1);
    // Scroll the pane: this heading is now above the screen, the next one far below.
    await p.evaluate(()=>{const cm=fixture.cm;cm.scrollDOM.scrollTop=cm.lineBlockAt(cm.state.doc.line(5).from).top+300;});
    await p.waitForTimeout(50);
    for(let i=1;i<=4;i++){await touch('touchMove',x0,500+i*40);await p.waitForTimeout(16);}
    assert.equal(await p.locator('.tet-drop-indicator').isHidden(),true,'no line drawn off screen');
    assert.equal(await p.locator('.tet-drag-ghost.is-cancel').count(),1,'card says release cancels');
    assert.ok((await p.locator('.tet-drag-ghost-hint').textContent()).includes('松手取消'));
    await touch('touchEnd');await p.waitForTimeout(60);
    assert.equal(await p.evaluate(()=>fixture.text()),doc);
    assert.equal(await p.locator('.tet-drag-ghost').count(),0);
  } finally { await context.close(); }
});
test('touch: tapping an image opens resizing, long-pressing it drags it',async()=>{
  const {p,context,touch,y,x}=await touchPage();
  try {
    const doc='段落一\n\n![[图.png]]\n\n段落二\n';
    await p.evaluate(t=>window.setup(t),doc);
    await p.waitForFunction(()=>[...document.images].every(i=>i.complete));await p.waitForTimeout(100);
    const img=await p.locator('img').boundingBox(),cx=img.x+img.width/2,cy=img.y+img.height/2;
    await touch('touchStart',cx,cy);await p.waitForTimeout(80);await touch('touchEnd');
    await p.waitForSelector('.tet-resize-overlay');
    assert.equal(await p.locator('.tet-drag-ghost').count(),0);
    await p.keyboard.press('Escape');await p.waitForTimeout(40);
    assert.equal(await p.locator('.tet-resize-overlay').count(),0);
    await touch('touchStart',cx,cy);await p.waitForTimeout(450);
    assert.equal(await p.locator('.tet-drag-ghost').count(),1,'long press lifts the image');
    assert.equal(await p.locator('.tet-resize-overlay').count(),0,'no resize handles on a long press');
    // Obsidian's own image menu listens for the long press's contextmenu: it must not get it.
    const menus=()=>p.evaluate(()=>{const img=document.querySelector('img');window.menus=window.menus||0;if(!img.dataset.listening){img.dataset.listening='1';img.addEventListener('contextmenu',()=>window.menus++);}return img.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))?window.menus:-window.menus-100;});
    assert.equal(await menus(),-100,'contextmenu stopped before Obsidian sees it');
    const to=(await y(5))+((await y(6))-(await y(5)))/2+1, x0=await x();
    for(let i=1;i<=5;i++){await touch('touchMove',x0,cy+(to-cy)*i/5);await p.waitForTimeout(16);}
    await touch('touchEnd');await p.waitForTimeout(60);
    assert.equal(await p.evaluate(()=>fixture.text()),'段落一\n\n段落二\n\n![[图.png]]\n');
    assert.equal(await p.locator('.tet-resize-overlay').count(),0);
    // Just after the drop, a late long-press menu is still stopped; later, menus work again.
    assert.equal(await menus(),-100);
    await p.waitForTimeout(700);
    assert.equal(await menus(),1);
  } finally { await context.close(); }
});

test('touch: long press and release in place opens Obsidian\'s long-press menu, moves nothing (wolai)',async()=>{
  const {p,context,touch,y,x}=await touchPage();
  try {
    const doc='段落一\n\n![[图.png]]\n\n段落二\n';
    await p.evaluate(t=>window.setup(t),doc);
    await p.waitForFunction(()=>[...document.images].every(i=>i.complete));await p.waitForTimeout(100);
    await p.evaluate(()=>{window.menuAt=[];document.querySelector('img').addEventListener('contextmenu',e=>menuAt.push(['img',e.clientX,e.clientY]));fixture.cm.contentDOM.addEventListener('contextmenu',e=>{if(e.target.tagName!=='IMG')menuAt.push(['text',e.clientX,e.clientY]);});});
    const img=await p.locator('img').boundingBox(),cx=Math.round(img.x+img.width/2),cy=Math.round(img.y+img.height/2);
    await touch('touchStart',cx,cy);await p.waitForSelector('.tet-drag-ghost');
    assert.equal(await p.locator('.tet-drag-ghost').count(),1);
    await touch('touchMove',cx+3,cy+2);await p.waitForTimeout(16);
    await touch('touchEnd');await p.waitForTimeout(60);
    assert.deepEqual(await p.evaluate(()=>menuAt),[['img',cx,cy]],'image menu opened once, at the finger');
    assert.equal(await p.locator('.tet-drag-ghost').count(),0);
    assert.equal(await p.evaluate(()=>fixture.text()),doc);
    assert.equal(await p.evaluate(()=>fixture.cm.contentDOM.getAttribute('contenteditable')),'true');
    // Same on text: the editor gets the long-press menu.
    const x0=await x(),ty=Math.round((await y(1))+6);
    await touch('touchStart',x0,ty);await p.waitForTimeout(450);await touch('touchEnd');await p.waitForTimeout(60);
    assert.deepEqual((await p.evaluate(()=>menuAt)).at(-1),['text',x0,ty]);
    assert.equal(await p.evaluate(()=>fixture.text()),doc);
  } finally { await context.close(); }
});

test('wolai: the dragged block shows as a card by the pointer, fades in place, and flashes where it lands',async()=>{
  await setup(dragDoc);
  await dragBlock(3,21,{release:false});
  assert.equal(await page.locator('.tet-drag-ghost').count(),1,'card follows the mouse');
  assert.ok((await page.locator('.tet-drag-ghost').textContent()).includes('续行'));
  const card=await page.locator('.tet-drag-ghost').boundingBox(),line=await page.locator('.tet-drop-indicator').boundingBox();
  assert.ok(card.y>line.y,'card hangs below the pointer, not over the line');
  await page.screenshot({path:path.join(work,'block-drag-desktop-card.png'),clip:{x:0,y:0,width:900,height:700}});
  await page.mouse.up();await page.waitForTimeout(80);
  assert.equal(await page.locator('.tet-drag-ghost').count(),0);
  assert.equal(await page.locator('.tet-drop-flash').count(),1,'landed block highlighted');
  await page.waitForTimeout(1000);
  assert.equal(await page.locator('.tet-drop-flash').count(),0);
  await page.setViewportSize({width:1200,height:900});
});

test('wolai: clicking the handle opens the block\'s menu (an image\'s own menu for an image) and moves nothing',async()=>{
  await setup(dragDoc);
  await page.evaluate(()=>{window.menuAt=[];document.addEventListener('contextmenu',e=>{menuAt.push(e.target.tagName==='IMG'?'img':e.target.closest('.cm-line')?.textContent);e.preventDefault();});});
  for(const [line,expect] of [[3,'段落一'],[6,'## 甲'],[13,'img']]) {
    await hoverLine(line);
    const h=await page.locator('.tet-drag-handle').boundingBox();
    await page.mouse.click(h.x+h.width/2,h.y+h.height/2);await page.waitForTimeout(40);
    assert.equal(await page.evaluate(()=>menuAt.at(-1)),expect,`line ${line}`);
    assert.equal(await page.locator('.tet-drag-ghost').count(),0);
  }
  assert.equal(await page.evaluate(()=>fixture.text()),dragDoc);
});

// ---- image editing (browser) ---------------------------------------------
const IMAGE='附件/图.png';
async function openEditor(data='![[附件/图.png]]'){
  await setup(data);
  await page.evaluate(p=>fixture.setImage(p,'image/png',400,300),IMAGE);
  await page.locator('img').first().click();
  await page.waitForSelector('.tet-resize-overlay');
  await page.locator('.tet-resize-edit').click();
  await page.waitForSelector('.tet-image-edit-modal');
  await page.waitForFunction(()=>{const c=document.querySelector('.tet-image-edit-canvas');return c&&c.getBoundingClientRect().width>0;});
}
async function canvasBox(){return page.locator('.tet-image-edit-canvas').boundingBox();}
async function dragCanvas(from,to,steps=6){
  const box=await canvasBox();
  const at=([fx,fy])=>[box.x+box.width*fx,box.y+box.height*fy];
  await page.mouse.move(...at(from));await page.mouse.down();
  await page.mouse.move(...at(to),{steps});await page.mouse.up();
}
async function chooseTool(tool){await page.locator('.tet-image-edit-bar [data-tool="'+tool+'"]').click();}
async function saveAndConfirm(){
  await page.locator('.tet-image-edit-ok').click();
  await page.waitForSelector('.tet-confirm-modal .tet-confirm-ok',{timeout:4000});
  await page.locator('.tet-confirm-modal .tet-confirm-ok').click();
  await page.waitForFunction(()=>!document.querySelector('.tet-image-edit-modal'),null,{timeout:4000});
}
async function writtenImage(){
  return page.evaluate(async()=>{
    const record=fixture.images.get(fixture.writes[fixture.writes.length-1].path);
    const bitmap=await createImageBitmap(new Blob([record.buffer],{type:'image/png'}));
    const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
    const ctx=canvas.getContext('2d');ctx.drawImage(bitmap,0,0);
    return {width:bitmap.width,height:bitmap.height,pixels:[...ctx.getImageData(0,0,bitmap.width,bitmap.height).data]};
  });
}

test('image editing window opens from the resize frame with the picture loaded',async()=>{
  await openEditor();
  assert.equal(await page.locator('.tet-image-edit-modal').count(),1);
  assert.equal(await page.locator('.tet-resize-overlay').count(),0);
  assert.deepEqual(await page.evaluate(()=>{const c=document.querySelector('.tet-image-edit-canvas');return [c.width,c.height];}),[400,300]);
  assert.equal(await page.locator('.tet-image-edit-bar button').count(),18);   // tools, menus, undo, copy, save — no translate
  await page.screenshot({path:path.join(work,'image-edit-open.png')});
});

test('image editing: arrow and pen are drawn into the file that is overwritten',async()=>{
  await openEditor();
  await chooseTool('arrow');
  await dragCanvas([0.2,0.2],[0.6,0.2]);
  await chooseTool('pen');
  await dragCanvas([0.2,0.5],[0.6,0.5],10);
  await saveAndConfirm();
  assert.equal(await page.evaluate(()=>fixture.writes.length),1);
  assert.equal(await page.evaluate(()=>fixture.created.size),0);   // no backup copy anywhere
  const image=await writtenImage();
  assert.deepEqual([image.width,image.height],[400,300]);
  const at=(x,y)=>{const i=(y*image.width+x)*4;return image.pixels.slice(i,i+4);};
  const red=at(160,60);            // the arrow shaft
  assert.ok(red[0]>200&&red[1]<120, 'arrow pixel '+red);
  const pen=at(160,150);           // the pen stroke
  assert.ok(pen[0]>200&&pen[1]<120, 'pen pixel '+pen);
  const clean=at(20,280);
  assert.ok(clean[0]>200&&clean[1]>200, 'untouched pixel '+clean);
});

test('image editing: cropping saves only the kept part',async()=>{
  await openEditor();
  await chooseTool('crop');
  await dragCanvas([0.1,0.2],[0.6,0.7]);
  await saveAndConfirm();
  const image=await writtenImage();
  assert.deepEqual([image.width,image.height],[200,150]);
});

test('image editing: mirroring swaps left and right in the saved pixels',async()=>{
  await openEditor();
  await page.locator('.tet-image-edit-bar [data-act="mirror"]').click();
  await saveAndConfirm();
  const image=await writtenImage();
  assert.deepEqual([image.width,image.height],[400,300]);
  const at=(x,y)=>{const i=(y*image.width+x)*4;return image.pixels.slice(i,i+4);};
  assert.ok(at(300,75)[0]<60, 'dark block moved to the right: '+at(300,75));
  assert.ok(at(100,75)[0]>200, 'left side is now light: '+at(100,75));
});

async function changedPixels(x0,y0,x1,y1){
  const image=await writtenImage();
  let count=0;
  for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){
    const i=(y*image.width+x)*4;
    if(Math.abs(image.pixels[i]-216)+Math.abs(image.pixels[i+1]-234)+Math.abs(image.pixels[i+2]-255)>80)count++;
  }
  return count;
}

test('image editing: typed text is burnt into the picture and Enter finishes it',async()=>{
  await openEditor();
  await chooseTool('text');
  await dragCanvas([0.15,0.15],[0.15,0.15],1);
  await page.waitForSelector('.tet-image-edit-text:not([hidden])');
  await page.keyboard.type('AB');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('.tet-image-edit-text').isHidden(),true);
  await saveAndConfirm();
  assert.ok(await changedPixels(56,32,130,62)>10,'text pixels were drawn');
});

test('image editing: Ctrl+Z undoes, Ctrl+Y restores, right-click undoes',async()=>{
  await openEditor();
  await chooseTool('arrow');
  await dragCanvas([0.2,0.2],[0.6,0.2]);
  await page.keyboard.press('Control+z');
  await page.locator('.tet-image-edit-ok').click();
  await page.waitForFunction(()=>!document.querySelector('.tet-image-edit-modal'),null,{timeout:3000});
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(()=>fixture.writes.length),0,'undo left nothing to save');
  assert.equal(await page.locator('.tet-confirm-modal').count(),0,'nothing to confirm');

  await openEditor();
  await chooseTool('arrow');
  await dragCanvas([0.2,0.2],[0.6,0.2]);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+y');
  await saveAndConfirm();
  assert.equal(await page.evaluate(()=>fixture.writes.length),1);

  await openEditor();
  await chooseTool('arrow');
  await dragCanvas([0.2,0.2],[0.6,0.2]);
  const box=await canvasBox();
  await page.mouse.click(box.x+box.width*0.5,box.y+box.height*0.5,{button:'right'});
  await page.locator('.tet-image-edit-ok').click();
  await page.waitForFunction(()=>!document.querySelector('.tet-image-edit-modal'),null,{timeout:3000});
  assert.equal(await page.evaluate(()=>fixture.writes.length),0,'right-click undid the mark');
});

test('image editing: Escape while typing cancels only that text',async()=>{
  await openEditor();
  await chooseTool('text');
  await dragCanvas([0.15,0.15],[0.15,0.15],1);
  await page.waitForSelector('.tet-image-edit-text:not([hidden])');
  await page.keyboard.type('AB');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.tet-image-edit-text').isHidden(),true);
  assert.equal(await page.locator('.tet-image-edit-modal').count(),1,'window stays open');
  await page.locator('.tet-image-edit-ok').click();
  await page.waitForFunction(()=>!document.querySelector('.tet-image-edit-modal'),null,{timeout:3000});
  assert.equal(await page.evaluate(()=>fixture.writes.length),0);
});

test('image editing: the confirmation can be declined, and then nothing is written',async()=>{
  await openEditor();
  await chooseTool('arrow');
  await dragCanvas([0.2,0.2],[0.6,0.2]);
  await page.locator('.tet-image-edit-ok').click();
  await page.waitForSelector('.tet-confirm-modal .tet-confirm-cancel');
  const text=await page.locator('.tet-confirm-modal').innerText();
  assert.ok(text.includes('直接覆盖原图'),'says the original cannot be recovered: '+text);
  assert.ok(text.includes('不能找回'));
  await page.locator('.tet-confirm-modal .tet-confirm-cancel').click();
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.tet-image-edit-modal').count(),1,'window stays open');
  assert.equal(await page.evaluate(()=>fixture.writes.length),0);
});

test('image editing: a file changed during editing is never overwritten',async()=>{
  await openEditor();
  await chooseTool('arrow');
  await dragCanvas([0.2,0.2],[0.6,0.2]);
  await page.evaluate(p=>fixture.touch(p),IMAGE);
  await page.locator('.tet-image-edit-ok').click();
  await page.waitForSelector('.tet-confirm-modal .tet-confirm-ok');
  await page.locator('.tet-confirm-modal .tet-confirm-ok').click();
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(()=>fixture.writes.length),0);
  assert.equal(await page.locator('.tet-image-edit-modal').count(),1);
  assert.ok((await page.locator('.tet-image-edit-info').innerText()).includes('被改过'));
});

test('image editing: a device that cannot save the original format writes nothing',async()=>{
  await setup('![[附件/照片.jpg]]');
  await page.evaluate(()=>fixture.setImage('附件/照片.jpg','image/jpeg',320,240));
  await page.locator('img').first().click();
  await page.waitForSelector('.tet-resize-overlay');
  await page.locator('.tet-resize-edit').click();
  await page.waitForSelector('.tet-image-edit-modal');
  await chooseTool('arrow');
  await dragCanvas([0.2,0.2],[0.6,0.2]);
  // Pretend the device silently encodes PNG although the file is a JPG.
  await page.evaluate(()=>{
    const original=HTMLCanvasElement.prototype.toBlob;
    window.__restoreToBlob=()=>{HTMLCanvasElement.prototype.toBlob=original;};
    HTMLCanvasElement.prototype.toBlob=function(callback){return original.call(this,callback,'image/png');};
  });
  await page.locator('.tet-image-edit-ok').click();
  await page.waitForSelector('.tet-confirm-modal .tet-confirm-ok');
  await page.locator('.tet-confirm-modal .tet-confirm-ok').click();
  await page.waitForTimeout(200);
  await page.evaluate(()=>window.__restoreToBlob&&window.__restoreToBlob());
  assert.equal(await page.evaluate(()=>fixture.writes.length),0);
  assert.ok((await page.locator('.tet-image-edit-info').innerText()).includes('不能按原格式保存'));
  assert.equal(await page.locator('.tet-image-edit-modal').count(),1);
});

test('image editing: copy puts a PNG on the clipboard and reports it',async()=>{
  await openEditor();
  // Headless Chromium serves this page from an opaque origin, so the real
  // ClipboardItem / clipboard are stubbed here; the plugin still builds a real
  // PNG blob and calls clipboard.write with it.
  await page.evaluate(()=>{
    window.__copied=null;
    window.__realClipboardItem=window.ClipboardItem;
    window.ClipboardItem=class { constructor(items){this.items=items;} };
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{write:async items=>{window.__copied=Object.keys(items[0].items);}}});
  });
  await chooseTool('arrow');
  await dragCanvas([0.2,0.2],[0.6,0.2]);
  await page.locator('.tet-image-edit-bar [data-act="copy"]').click();
  await page.waitForFunction(()=>document.querySelector('.tet-image-edit-info').textContent.includes('已复制'),null,{timeout:5000});
  assert.deepEqual(await page.evaluate(()=>window.__copied),['image/png']);
  assert.equal(await page.evaluate(()=>fixture.writes.length),0,'copy writes nothing');
  // A device without clipboard images (many phones) says so instead of failing silently.
  await page.evaluate(()=>{
    delete window.ClipboardItem;
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{write:async()=>{throw new Error('not supported');}}});
  });
  await page.locator('.tet-image-edit-bar [data-act="copy"]').click();
  await page.waitForFunction(()=>document.querySelector('.tet-image-edit-info').textContent.includes('不支持复制图片'),null,{timeout:5000});
  await page.evaluate(()=>{window.ClipboardItem=window.__realClipboardItem;});
  await page.locator('.tet-image-edit-ok').click();
  await page.waitForSelector('.tet-confirm-modal .tet-confirm-cancel');
  await page.locator('.tet-confirm-modal .tet-confirm-cancel').click();
});

test('image editing: saving a copy leaves the original untouched',async()=>{
  await openEditor();
  await chooseTool('arrow');
  await dragCanvas([0.2,0.2],[0.6,0.2]);
  await page.locator('.tet-image-edit-bar [data-act="save"]').click();
  await page.waitForFunction(()=>document.querySelector('.tet-image-edit-info').textContent.includes('已另存为'));
  const info=await page.locator('.tet-image-edit-info').innerText();
  assert.match(info,/附件\/图 编辑 \d{8}-\d{6}\.png/);
  assert.equal(await page.evaluate(()=>fixture.created.size),1);
  assert.equal(await page.evaluate(()=>fixture.writes.length),0,'the original file is not written');
  assert.equal(await page.locator('.tet-image-edit-modal').count(),1,'the window stays open');
});

test('image editing: the command and the file menu open the same window',async()=>{
  await setup('![[附件/图.png]]');
  await page.evaluate(()=>fixture.setImage('附件/图.png','image/png',400,300));
  await page.evaluate(()=>{fixture.cm.dispatch({selection:{anchor:5}});fixture.command('edit-image');});
  await page.waitForSelector('.tet-image-edit-modal');
  assert.equal(await page.locator('.tet-image-edit-modal').count(),1);
  await page.locator('.tet-image-edit-cancel').click();
  await page.waitForFunction(()=>!document.querySelector('.tet-image-edit-modal'));

  assert.deepEqual(await page.evaluate(()=>fixture.fileMenu('附件/图.png')),['猛人编辑：编辑图片']);
  assert.deepEqual(await page.evaluate(()=>fixture.fileMenu('附件/动图.gif')),[]);
  assert.deepEqual(await page.evaluate(()=>fixture.fileMenu('笔记/验收.md')),[]);
  await page.evaluate(()=>fixture.plugin.imageEdit.openFile({path:'附件/图.png',basename:'图',extension:'png',parent:{path:'附件'}}));
  await page.waitForSelector('.tet-image-edit-modal');
});

test('image editing: images that cannot be saved back are refused with a reason',async()=>{
  await setup('![[附件/动图.gif]]');
  await page.locator('img').first().click();
  await page.waitForSelector('.tet-resize-overlay');
  await page.locator('.tet-resize-edit').click();
  await page.waitForTimeout(200);
  assert.equal(await page.locator('.tet-image-edit-modal').count(),0);
  const notice=await page.evaluate(()=>fixture.notices.at(-1));
  assert.ok(String(notice).includes('GIF'),'notice explains why: '+notice);

  await setup('![[https://example.invalid/a.png]]');
  await page.locator('img').first().click();
  await page.waitForSelector('.tet-resize-overlay');
  await page.locator('.tet-resize-edit').click();
  await page.waitForTimeout(200);
  assert.equal(await page.locator('.tet-image-edit-modal').count(),0);
  assert.ok(String(await page.evaluate(()=>fixture.notices.at(-1))).includes('网络图片'));
});

test('image editing: nothing changed means no confirmation and no write',async()=>{
  await openEditor();
  await page.locator('.tet-image-edit-ok').click();
  await page.waitForFunction(()=>!document.querySelector('.tet-image-edit-modal'),null,{timeout:3000});
  assert.equal(await page.locator('.tet-confirm-modal').count(),0);
  assert.equal(await page.evaluate(()=>fixture.writes.length),0);

  // Drawing and then restoring the original also counts as unchanged.
  await openEditor();
  await chooseTool('arrow');
  await dragCanvas([0.2,0.2],[0.6,0.2]);
  await page.locator('.tet-image-edit-reset').click();
  await page.locator('.tet-image-edit-ok').click();
  await page.waitForFunction(()=>!document.querySelector('.tet-image-edit-modal'),null,{timeout:3000});
  assert.equal(await page.evaluate(()=>fixture.writes.length),0);
});

test('image editing: the editor keys never reach Obsidian or the page',async()=>{
  await openEditor();
  await page.evaluate(()=>{
    window.__leaked=[];
    // Modifier presses themselves are not shortcuts; only the real keys matter.
    document.addEventListener('keydown',event=>{if(['Control','Shift','Alt','Meta'].includes(event.key))return;window.__leaked.push(event.key);});
  });
  await chooseTool('arrow');
  await dragCanvas([0.2,0.2],[0.6,0.2]);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+y');
  await page.keyboard.press('Delete');
  await page.keyboard.press('Control+c');
  await page.waitForTimeout(120);
  assert.deepEqual(await page.evaluate(()=>window.__leaked),[],'no key escaped the window');
  assert.equal(await page.locator('.tet-image-edit-modal').count(),1);
});

test('image editing on a phone: bigger buttons, no scrolling while drawing, finger strokes save',async()=>{
  const {p,context,touch}=await touchPage();
  try {
    await p.evaluate(t=>window.setup(t),'![[附件/图.png]]');
    await p.evaluate(()=>fixture.setImage('附件/图.png','image/png',400,300));
    await p.evaluate(()=>fixture.setMobile(true));
    await p.waitForFunction(()=>[...document.images].every(i=>i.complete));
    const box=await p.locator('img').first().boundingBox();
    await touch('touchStart',box.x+box.width/2,box.y+box.height/2);await p.waitForTimeout(80);await touch('touchEnd');
    await p.waitForSelector('.tet-resize-overlay');
    await touch('touchStart',box.x+box.width-20,box.y+10);await p.waitForTimeout(60);await touch('touchEnd');
    await p.waitForSelector('.tet-image-edit-modal');
    assert.equal(await p.locator('.tet-image-edit-modal.is-mobile').count(),1);
    const size=await p.locator('.tet-image-edit-bar [data-tool="arrow"]').evaluate(el=>el.getBoundingClientRect().width);
    assert.ok(size>=36,'tool buttons are finger sized: '+size);
    assert.equal(await p.locator('.tet-image-edit-stage').evaluate(el=>getComputedStyle(el).touchAction),'none');

    const canvas=await p.locator('.tet-image-edit-canvas').boundingBox();
    const x0=canvas.x+canvas.width*0.2,y0=canvas.y+canvas.height*0.5;
    await p.locator('.tet-image-edit-bar [data-tool="arrow"]').tap();
    await touch('touchStart',x0,y0);
    for(let i=1;i<=5;i++){await touch('touchMove',x0+(canvas.width*0.4)*i/5,y0);await p.waitForTimeout(16);}
    await touch('touchEnd');
    // Chromium swallows a tap that lands within its double-tap window right
    // after a touch gesture; a person naturally pauses before pressing 完成.
    await p.waitForTimeout(700);
    await p.locator('.tet-image-edit-ok').tap();
    await p.waitForSelector('.tet-confirm-modal .tet-confirm-ok');
    await p.locator('.tet-confirm-modal .tet-confirm-ok').tap();
    await p.waitForFunction(()=>!document.querySelector('.tet-image-edit-modal'),null,{timeout:4000});
    const drawn=await p.evaluate(async()=>{
      const record=fixture.images.get(fixture.writes[0].path);
      const bitmap=await createImageBitmap(new Blob([record.buffer],{type:'image/png'}));
      const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
      const ctx=canvas.getContext('2d');ctx.drawImage(bitmap,0,0);
      const data=ctx.getImageData(0,0,canvas.width,canvas.height).data;
      let count=0;
      for(let y=140;y<160;y++)for(let x=100;x<200;x++){const i=(y*canvas.width+x)*4;if(data[i]>200&&data[i+1]<120)count++;}
      return count;
    });
    assert.ok(drawn>20,'a finger stroke drew the arrow: '+drawn);
  } finally { await context.close(); }
});

test('image editing: saving repoints the picture already on screen at the new file',async()=>{
  await openEditor();
  // Stand in for Obsidian's rendered embed: the same resource URL, but with the
  // timestamp from when it was first drawn, which is what the browser caches by.
  const before=await page.evaluate(()=>{
    const image=document.querySelector('img');
    image.setAttribute('src','app://vault/'+encodeURI('附件/图.png')+'?1600000000000');
    return image.getAttribute('src');
  });
  assert.ok(before.endsWith('?1600000000000'));
  await chooseTool('arrow');
  await dragCanvas([0.2,0.2],[0.6,0.2]);
  await saveAndConfirm();
  const after=await page.evaluate(()=>document.querySelector('img').getAttribute('src'));
  assert.ok(after.startsWith('app://vault/'),after);
  assert.notEqual(after.split('?')[1],'1600000000000','the old timestamp is gone');
  assert.ok(Number(after.split('?')[1])>1600000000000,'a fresh timestamp forces a reload');
});

test('image editing: a stroke looks the same on a tall phone screenshot as on a wide chart',async()=>{
  const measured=async(width,height)=>{
    await setup('![[附件/图.png]]');
    await page.evaluate(([w,h])=>fixture.setImage('附件/图.png','image/png',w,h),[width,height]);
    await page.locator('img').first().click();
    await page.waitForSelector('.tet-resize-overlay');
    await page.locator('.tet-resize-edit').click();
    await page.waitForSelector('.tet-image-edit-modal');
    await chooseTool('arrow');
    await dragCanvas([0.2,0.5],[0.6,0.5]);
    return page.evaluate(()=>{
      const canvas=document.querySelector('.tet-image-edit-canvas');
      const ctx=canvas.getContext('2d');
      const x=Math.round(canvas.width*0.4), y=Math.round(canvas.height*0.5);
      const data=ctx.getImageData(x,y-30,1,60).data;
      let run=0;
      for(let i=0;i<60;i++){const r=data[i*4],g=data[i*4+1],b=data[i*4+2];if(r>170&&g<150&&b<150)run++;}
      const scale=canvas.getBoundingClientRect().width/canvas.width;
      return {run,scale,screen:run*scale};
    });
  };
  const wide=await measured(400,300);     // wide: enlarged to 2.5×
  const tall=await measured(400,1400);    // tall: shrunk to fit the window height
  assert.ok(tall.scale<wide.scale*0.5,'the tall picture is shrunk much more: '+tall.scale+' vs '+wide.scale);
  // The stroke in picture pixels must differ by the same ratio as the shrink,
  // so what the eye sees while drawing stays the same.
  assert.ok(tall.run>wide.run*2,'the tall picture gets thicker strokes in picture pixels: '+tall.run+' vs '+wide.run);
  assert.ok(Math.abs(wide.screen-tall.screen)/Math.max(wide.screen,tall.screen)<0.5,
    'on-screen thickness is about the same: '+wide.screen.toFixed(1)+' vs '+tall.screen.toFixed(1)+' screen px');
});

test('I7 & Bug #4: Live Preview hides style HTML, strips emptied shells on Backspace, and shows floating toolbar',async()=>{
  await page.bringToFront();
  await setup('前文 **<span data-mengren-style="1" style="color: #d64545;">重点</span>** 后文');
  await page.locator('.cm-content').focus();
  await page.evaluate(()=>{
    const cm=fixture.cm,idx=cm.state.doc.toString().indexOf('重点')+1;
    cm.dispatch({selection:{anchor:idx}});
  });
  await page.waitForTimeout(40);
  const view=await page.evaluate(()=>({
    text:fixture.cm.contentDOM.textContent,
    hasBold:!!fixture.cm.contentDOM.querySelector('.tet-styled.tet-s-b'),
    color:fixture.cm.contentDOM.querySelector('.tet-styled')?.style.color||'',
  }));
  assert.equal(view.text.includes('<span'),false);
  assert.equal(view.text.includes('data-mengren-style'),false);
  assert.equal(view.hasBold,true);
  assert.ok(view.color.length>0);

  await setup('<span data-mengren-style="1" style="color: #d64545;">中</span>');
  await page.locator('.cm-content').focus();
  await page.evaluate(()=>{
    const cm=fixture.cm,pos=cm.state.doc.toString().indexOf('中')+1;
    cm.dispatch({selection:{anchor:pos}});
  });
  await page.keyboard.press('Backspace');
  assert.equal(await page.evaluate(()=>fixture.cm.state.doc.toString()),'');
  await page.evaluate(()=>fixture.undo(fixture.cm));
  assert.equal(await page.evaluate(()=>fixture.cm.state.doc.toString()),'<span data-mengren-style="1" style="color: #d64545;">中</span>');

  await setup('选中这段文字');
  await page.locator('.cm-content').focus();
  await page.evaluate(()=>{
    const cm=fixture.cm; cm.dispatch({selection:{anchor:2,head:4}});
    document.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
  });
  await page.waitForSelector('.tet-float-bar:not([hidden])');
  await page.click('.tet-float-bar .tet-fb-dot');
  assert.ok((await page.evaluate(()=>fixture.cm.state.doc.toString())).includes('<span data-mengren-style="1"'));
  await page.locator('.cm-content').focus();
  await page.evaluate(()=>{
    const cm=fixture.cm; cm.dispatch({selection:{anchor:0,head:1}});
    document.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
  });
  await page.waitForSelector('.tet-float-bar:not([hidden])');
  await page.click('.tet-float-bar .tet-fb-btn[data-kind="bullet"]');
  assert.ok((await page.evaluate(()=>fixture.cm.state.doc.toString())).startsWith('- '));

  // 多行选区浮动条：批量上色 + 单步撤销 + 批量转无序列表 + 动态配色更新
  await setup('第一行文字\n第二行文字\n第三行文字');
  await page.locator('.cm-content').focus();
  await page.evaluate(()=>{
    const cm=fixture.cm;
    cm.dispatch({selection:{anchor:1,head:cm.state.doc.length-1}});
    document.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
  });
  await page.waitForSelector('.tet-float-bar:not([hidden])');
  await page.click('.tet-float-bar .tet-fb-dot');
  const coloredMulti=await page.evaluate(()=>fixture.cm.state.doc.toString());
  assert.equal((coloredMulti.match(/<span data-mengren-style="1"/g)||[]).length,3);
  await page.evaluate(()=>fixture.undo(fixture.cm));
  assert.equal(await page.evaluate(()=>fixture.cm.state.doc.toString()),'第一行文字\n第二行文字\n第三行文字');

  await page.evaluate(()=>{
    const cm=fixture.cm;
    fixture.plugin.settings.colors=[{name:'新色',text:'#123456',background:'#abcdef'},...fixture.plugin.settings.colors.slice(1)];
    cm.contentDOM.focus();
    cm.dispatch({selection:{anchor:1,head:cm.state.doc.length-1}});
    document.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
  });
  await page.waitForFunction(()=>document.querySelector('.tet-float-bar:not([hidden]) .tet-fb-dot')?.dataset.val==='#123456');
  await page.click('.tet-float-bar .tet-fb-btn[data-kind="bullet"]');
  assert.equal(await page.evaluate(()=>fixture.cm.state.doc.toString()),'- 第一行文字\n- 第二行文字\n- 第三行文字');
});

test('I8 & Bug #3: selected image Delete/Backspace/Enter keeps scrollTop unchanged and preserves table columns',async()=>{
  await page.bringToFront();
  const lines=Array.from({length:90},(_,i)=>i===0?'顶部文字不能被删':i===44?'![图](https://fixture.invalid/a.png)':`第 ${i+1} 行正文内容`);
  await setup(lines.join('\n'));
  await page.waitForFunction(()=>[...document.images].every(i=>i.complete));
  await page.evaluate(()=>{
    const sc=fixture.cm.scrollDOM;
    sc.style.height='260px'; sc.style.overflowY='auto';
    const pos=fixture.cm.state.doc.line(45).from;
    sc.scrollTop=Math.max(360,fixture.cm.lineBlockAt(pos).top-40);
  });
  await page.waitForTimeout(80);
  const top0=await page.evaluate(()=>fixture.cm.scrollDOM.scrollTop);
  assert.ok(top0>300,'scrollTop must be > 300, got '+top0);
  const headBefore=await page.evaluate(()=>{
    fixture.cm.dispatch({selection:{anchor:0}});
    fixture.cm.contentDOM.blur();
    return fixture.cm.state.selection.main.head;
  });
  await page.locator('.cm-content img').first().click();
  await page.waitForSelector('.tet-resize-overlay');
  const overlayCheck=await page.evaluate(()=>({
    head:fixture.cm.state.selection.main.head,
    focused:document.activeElement?.classList?.contains('tet-resize-overlay'),
  }));
  assert.equal(overlayCheck.head,headBefore,'clicking image must NOT move CM6 cursor into image source');
  assert.equal(overlayCheck.focused,true,'.tet-resize-overlay must hold focus');
  await page.keyboard.press('Delete');
  assert.equal(await page.locator('.tet-resize-overlay').count(),0);
  const afterDel=await page.evaluate(()=>({
    text:fixture.cm.state.doc.toString(),
    top:fixture.cm.scrollDOM.scrollTop,
    editorFocused:fixture.cm.contentDOM.contains(document.activeElement),
  }));
  assert.equal(afterDel.top,top0);
  assert.equal(afterDel.editorFocused,true);
  assert.ok(afterDel.text.startsWith('顶部文字不能被删\n'));
  assert.equal(afterDel.text.includes('![图]'),false);
  await page.evaluate(()=>fixture.undo(fixture.cm));
  assert.ok((await page.evaluate(()=>fixture.cm.state.doc.toString())).includes('![图](https://fixture.invalid/a.png)'));
  await page.waitForTimeout(80);
  await page.evaluate(t=>{ fixture.cm.scrollDOM.scrollTop=t; fixture.cm.scrollDOM.dispatchEvent(new Event('scroll')); },top0);
  await page.waitForSelector('.cm-content img');
  const top1=await page.evaluate(()=>fixture.cm.scrollDOM.scrollTop);
  const box2=await page.locator('.cm-content img').first().boundingBox();
  await page.mouse.click(box2.x+box2.width/2,box2.y+box2.height/2);
  await page.waitForSelector('.tet-resize-overlay');
  await page.keyboard.press('Enter');
  const afterEnter=await page.evaluate(()=>({line46:fixture.cm.state.doc.line(46).text,top:fixture.cm.scrollDOM.scrollTop}));
  assert.equal(afterEnter.line46,'');
  assert.equal(afterEnter.top,top1);
  await page.evaluate(()=>{ fixture.cm.scrollDOM.style.height=''; fixture.cm.scrollDOM.style.overflowY=''; });

  await setup('| 列A | 列B |\n| --- | --- |\n| ![图](https://fixture.invalid/a.png) | 说明 |');
  const tImg=await page.locator('.cm-table-widget img').first().boundingBox();
  await page.mouse.click(tImg.x+tImg.width/2,tImg.y+tImg.height/2);
  await page.waitForSelector('.tet-resize-overlay');
  await page.keyboard.press('Backspace');
  const row3=await page.evaluate(()=>fixture.cm.state.doc.line(3).text);
  assert.equal(row3.includes('![图]'),false);
  assert.equal((row3.match(/\|/g)||[]).length,3);
});

test('Bug #8: image editor safe Delete/Backspace and text cancel blur race',async()=>{
  await setup('![图](https://fixture.invalid/a.png)');
  await openEditor();
  await chooseTool('text');
  await dragCanvas([0.3,0.3],[0.3,0.3],1);
  await page.waitForSelector('.tet-image-edit-text:not([hidden])');
  await page.keyboard.type('草稿不保存');
  await page.click('.tet-image-edit-cancel');
  assert.equal(await page.locator('.tet-confirm-modal').count(),0);
  assert.equal(await page.locator('.tet-image-edit-modal').count(),0);

  await openEditor();
  await chooseTool('arrow');
  await dragCanvas([0.2,0.2],[0.6,0.2]);
  await page.keyboard.press('Delete');
  assert.ok((await page.textContent('.tet-image-edit-info')).includes('垃圾桶'));
  await page.keyboard.press('Backspace');
  assert.ok((await page.textContent('.tet-image-edit-info')).includes('垃圾桶'));

  await chooseTool('text');
  await dragCanvas([0.2,0.6],[0.2,0.6],1);
  await page.waitForSelector('.tet-image-edit-text:not([hidden])');
  await page.keyboard.type('临时文字');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Backspace');
  await saveAndConfirm();
  assert.ok((await page.evaluate(()=>fixture.writes.length))>0);
});

test('clicking .cm-html-embed colored text places caret inside visible text and preserves span on typing',async()=>{
  const spanSrc='<span data-mengren-style="1" style="color: #d64545; background-color: #ffd9dc;">带红字粉底的重点内容</span>';
  await setup('前面正文\n'+spanSrc);
  const {spFrom,spTo,openTo,closeFrom}=await page.evaluate(()=>{
    const cm=fixture.cm,{StateEffect,StateField,Decoration,EditorView,InlineHTMLWidget}=fixture.cmMod;
    const l2=cm.state.doc.line(2),raw=l2.text,oTo=l2.from+raw.indexOf('>')+1,cFrom=l2.from+raw.lastIndexOf('</span>');
    const build=s=>{
      const ln=s.doc.line(2),h=s.selection.main.head;
      if(h>=ln.from&&h<=ln.to) return Decoration.none;
      return Decoration.set([Decoration.replace({widget:new InlineHTMLWidget(ln.text)}).range(ln.from,ln.to)]);
    };
    const hostField=StateField.define({create:build,update:(_,tr)=>build(tr.state),provide:f=>EditorView.decorations.from(f)});
    cm.dispatch({effects:StateEffect.appendConfig.of(hostField),selection:{anchor:0}});
    cm.dom.addEventListener('mousedown',e=>{
      if(!e.defaultPrevented&&e.target?.closest?.('.cm-html-embed')){
        const ln=cm.state.doc.line(2);cm.dispatch({selection:{anchor:ln.from,head:ln.to}});
      }
    });
    return {spFrom:l2.from,spTo:l2.to,openTo:oTo,closeFrom:cFrom};
  });
  await page.waitForSelector('.cm-html-embed');
  const box=await page.locator('.cm-html-embed').boundingBox();
  await page.mouse.click(box.x+box.width*0.5,box.y+box.height/2);
  await page.waitForTimeout(40);
  const sel=await page.evaluate(()=>({
    embedCount:document.querySelectorAll('.cm-html-embed').length,
    anchor:fixture.cm.state.selection.main.anchor,
    head:fixture.cm.state.selection.main.head,
  }));
  assert.equal(sel.embedCount,0);
  assert.equal(sel.anchor,sel.head);
  assert.ok(sel.anchor>openTo&&sel.anchor<closeFrom,`caret ${sel.anchor} should be inside (${openTo}, ${closeFrom})`);
  await page.keyboard.type('OK');
  const textAfterType=await page.evaluate(()=>fixture.cm.state.doc.line(2).text);
  assert.ok(textAfterType.startsWith('<span data-mengren-style="1" style="color: #d64545; background-color: #ffd9dc;">'));
  assert.ok(textAfterType.endsWith('</span>'));
  assert.ok(textAfterType.includes('OK'));
  assert.ok(textAfterType.includes('带红字粉底')&&textAfterType.includes('重点内容'));

  // 兜底保护：若任何方式整段选中 [sp.from, sp.to]，transactionFilter 自动收缩至内部可见文字
  const clamped=await page.evaluate(()=>{
    const ln=fixture.cm.state.doc.line(2),oTo=ln.from+ln.text.indexOf('>')+1,cFrom=ln.from+ln.text.lastIndexOf('</span>');
    fixture.cm.dispatch({selection:{anchor:ln.from,head:ln.to}});
    return {from:fixture.cm.state.selection.main.from,to:fixture.cm.state.selection.main.to,oTo,cFrom};
  });
  assert.equal(clamped.from,clamped.oTo);
  assert.equal(clamped.to,clamped.cFrom);
});

test('0.2.1 A1 & A2: ordered list command, floating bar button, narrow viewport wrap and top flip',async()=>{
  await page.bringToFront();
  await setup('第一项\n  子项一\n  子项二\n第二项');
  const cmd=await page.evaluate(()=>fixture.plugin.commands.get('toggle-ordered-list'));
  assert.ok(cmd,'toggle-ordered-list command must exist');
  assert.deepEqual(cmd.hotkeys,[{modifiers:['Mod','Shift'],key:'7'}]);
  await page.evaluate(()=>{fixture.cm.dispatch({selection:{anchor:0,head:fixture.text().length}});fixture.command('toggle-ordered-list');});
  assert.equal(await page.evaluate(()=>fixture.text()),'1. 第一项\n  1. 子项一\n  2. 子项二\n2. 第二项');
  await page.evaluate(()=>fixture.command('toggle-ordered-list'));
  assert.equal(await page.evaluate(()=>fixture.text()),'第一项\n  子项一\n  子项二\n第二项');

  await page.locator('.cm-content').focus();
  await page.evaluate(()=>{
    const cm=fixture.cm;
    cm.dispatch({selection:{anchor:0,head:cm.state.doc.length}});
    document.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
  });
  await page.waitForSelector('.tet-float-bar:not([hidden]) .tet-fb-btn[data-kind="ordered"]');
  await page.click('.tet-float-bar .tet-fb-btn[data-kind="ordered"]');
  assert.equal(await page.evaluate(()=>fixture.text()),'1. 第一项\n  1. 子项一\n  2. 子项二\n2. 第二项');
  await page.evaluate(()=>fixture.undo());
  assert.equal(await page.evaluate(()=>fixture.text()),'第一项\n  子项一\n  子项二\n第二项');

  // 窄视口 360px 不溢出，顶部选区自动向下翻转
  await page.setViewportSize({width:360,height:640});
  await setup('顶部第一行文字用于测试窄屏与翻转');
  await page.evaluate(()=>{document.body.style.padding='4px';document.querySelector('.cm-editor').style.width='340px';});
  await page.locator('.cm-content').focus();
  await page.evaluate(()=>{
    const cm=fixture.cm;
    cm.dispatch({selection:{anchor:0,head:8}});
    document.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
  });
  await page.waitForSelector('.tet-float-bar:not([hidden])');
  const barBox=await page.locator('.tet-float-bar').boundingBox();
  const selBottom=await page.evaluate(()=>fixture.cm.coordsAtPos(0).bottom);
  assert.ok(barBox.x>=0 && barBox.x+barBox.width<=360,`float bar must fit 360px viewport: ${JSON.stringify(barBox)}`);
  assert.ok(barBox.y>=selBottom,`top-edge selection must flip float bar below: barY=${barBox.y}, selBottom=${selBottom}`);
  await page.evaluate(()=>{document.body.style.padding='';});
  await page.setViewportSize({width:1200,height:900});
});

test('0.2.1 B1 & B2: drag handle works on colored prose, hides on bottom/blank immediately, clamps in narrow pane & tall scrolled block',async()=>{
  await page.bringToFront();
  const colored='<span data-mengren-style="1" style="color: #d64545;">整行红字段落</span>\n\n<span style="color: #367bd6;">跨行红字\n第二行</span>\n\n普通尾段';
  await setup(colored);
  await hoverLine(1);
  assert.equal(await page.locator('.tet-drag-handle').isVisible(),true);
  assert.equal(await page.locator('.tet-drag-handle').getAttribute('data-kind'),'paragraph');
  await hoverLine(3);
  assert.equal(await page.locator('.tet-drag-handle').isVisible(),true);
  assert.equal(await page.locator('.tet-drag-handle').getAttribute('data-kind'),'paragraph');
  await dragBlock(3,1);
  assert.equal(await page.evaluate(()=>fixture.text()),'<span style="color: #367bd6;">跨行红字\n第二行</span>\n\n<span data-mengren-style="1" style="color: #d64545;">整行红字段落</span>\n\n普通尾段');
  await setup(colored);

  // 文档下方空白区 0ms 立即隐藏，不残留尾块把手
  await hoverLine(6);
  assert.equal(await page.locator('.tet-drag-handle').isVisible(),true);
  const bottomY=await lineY(6,'bottom');
  await page.evaluate(()=>{fixture.cm.dom.style.height='420px';fixture.cm.scrollDOM.style.height='420px';});
  const xMid=await page.evaluate(()=>fixture.cm.contentDOM.getBoundingClientRect().left+80);
  await page.mouse.move(xMid,bottomY+80);
  assert.equal(await page.locator('.tet-drag-handle').isVisible(),false,'handle must hide immediately below doc bottom');

  // 窄栏（padding 0）水平钳制不裁切并标记 data-clamped="1"
  await setup('窄栏第一段\n\n窄栏第二段');
  await page.evaluate(()=>{
    const ed=document.querySelector('.cm-editor');
    ed.style.overflow='hidden'; ed.style.width='320px';
    fixture.cm.contentDOM.style.paddingLeft='8px';
    fixture.cm.requestMeasure();
  });
  await page.waitForTimeout(40);
  await hoverLine(1);
  const clampedHandle=await page.locator('.tet-drag-handle').boundingBox();
  const scrollerRect=await page.evaluate(()=>fixture.cm.scrollDOM.getBoundingClientRect().toJSON());
  assert.equal(await page.locator('.tet-drag-handle').getAttribute('data-clamped'),'1');
  assert.ok(clampedHandle.x>=scrollerRect.left && clampedHandle.x+clampedHandle.width<=scrollerRect.right,`clamped handle inside scroller: ${JSON.stringify(clampedHandle)} vs ${JSON.stringify(scrollerRect)}`);

  // 安全走廊容错：从正文左缘斜移向把手 160ms 内不闪灭；正文内部空行 0ms 立即隐藏
  await setup('第一段文字\n\n\n第二段文字');
  await page.evaluate(()=>{fixture.cm.contentDOM.style.paddingLeft='72px';fixture.cm.requestMeasure();});
  await page.waitForTimeout(40);
  await hoverLine(1);
  const h1=await page.locator('.tet-drag-handle').boundingBox();
  await page.mouse.move(h1.x+h1.width+14,h1.y+h1.height/2);
  assert.equal(await page.locator('.tet-drag-handle').isVisible(),true,'safe corridor keeps handle visible within grace period');
  await page.mouse.move(h1.x+h1.width/2,h1.y+h1.height/2);
  await page.waitForTimeout(200);
  assert.equal(await page.locator('.tet-drag-handle').isVisible(),true,'hovering handle cancels hide timer');
  const blankY=(await lineY(3))+6;
  const proseMidX=await page.evaluate(()=>fixture.cm.contentDOM.getBoundingClientRect().left+140);
  await page.mouse.move(proseMidX,blankY);
  assert.equal(await page.locator('.tet-drag-handle').isVisible(),false,'prose blank line hides handle synchronously');

  // 超长代码块首行滚出视口上方后，把手垂直钳制在视口顶部安全区，且单击触发块菜单命中可见元素
  const tallCode=['```js',...Array.from({length:45},(_,i)=>`const line_${i} = ${i};`),'```','','结尾'].join('\n');
  await setup(tallCode);
  await page.evaluate(()=>{
    const ed=fixture.cm.dom, sc=fixture.cm.scrollDOM;
    ed.style.height='260px'; sc.style.height='260px'; sc.style.overflowY='auto';
    sc.scrollTop=320;
    window.__menuHits=[];
    document.addEventListener('contextmenu',e=>{window.__menuHits.push(e.target.closest('.cm-line')?.textContent||'');e.preventDefault();});
  });
  await page.waitForTimeout(60);
  const scBox=await page.evaluate(()=>fixture.cm.scrollDOM.getBoundingClientRect().toJSON());
  await page.mouse.move(scBox.left+120,scBox.top+100);
  await page.waitForTimeout(40);
  assert.equal(await page.locator('.tet-drag-handle').isVisible(),true);
  assert.equal(await page.locator('.tet-drag-handle').getAttribute('data-kind'),'code');
  const tallHandle=await page.locator('.tet-drag-handle').boundingBox();
  assert.ok(tallHandle.y>=scBox.top && tallHandle.y+tallHandle.height<=scBox.bottom,`clamped tall handle inside viewport: ${JSON.stringify(tallHandle)} vs ${JSON.stringify(scBox)}`);
  await page.mouse.click(tallHandle.x+tallHandle.width/2,tallHandle.y+tallHandle.height/2);
  await page.waitForTimeout(40);
  assert.ok((await page.evaluate(()=>window.__menuHits.at(-1))).includes('const line_'));

  // 存在 .cm-gutters 行号栏时，把手避让到行号栏左侧且不遮挡行号
  await setup('带行号栏的第一段\n\n第二段');
  await page.evaluate(()=>{
    const sc=fixture.cm.scrollDOM;
    sc.style.display='flex'; sc.style.paddingLeft='60px';
    const g=document.createElement('div'); g.className='cm-gutters'; g.style.width='32px'; g.style.flexShrink='0';
    sc.prepend(g);
    fixture.cm.requestMeasure();
  });
  await page.waitForTimeout(40);
  await hoverLine(1);
  const gHandle=await page.locator('.tet-drag-handle').boundingBox();
  const gRect=await page.evaluate(()=>document.querySelector('.cm-gutters').getBoundingClientRect().toJSON());
  assert.ok(gHandle.x+gHandle.width<=gRect.left-4,`handle must sit left of gutter: handle=${JSON.stringify(gHandle)} vs gutter=${JSON.stringify(gRect)}`);
});

test('0.2.1 C: smartParagraphEnter inserts blank line on Enter, Shift+Enter soft break, Backspace unwraps & guards spans/structures',async()=>{
  await page.bringToFront();
  await setup('第一段内容');
  await page.locator('.cm-content').focus();
  await page.evaluate(()=>fixture.cm.dispatch({selection:{anchor:5}}));
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(()=>fixture.text()),'第一段内容\n\n');
  await page.keyboard.press('Backspace');
  assert.equal(await page.evaluate(()=>fixture.text()),'第一段内容');

  await page.keyboard.press('Enter');
  await page.keyboard.type('第二段内容');
  assert.equal(await page.evaluate(()=>fixture.text()),'第一段内容\n\n第二段内容');
  await page.evaluate(()=>fixture.cm.dispatch({selection:{anchor:7}}));
  await page.keyboard.press('Backspace');
  assert.equal(await page.evaluate(()=>fixture.text()),'第一段内容第二段内容');
  await page.evaluate(()=>fixture.undo());
  assert.equal(await page.evaluate(()=>fixture.text()),'第一段内容\n\n第二段内容');

  // Shift+Enter 块内单换行
  await setup('第一行');
  await page.locator('.cm-content').focus();
  await page.evaluate(()=>fixture.cm.dispatch({selection:{anchor:3}}));
  await page.keyboard.press('Shift+Enter');
  assert.equal(await page.evaluate(()=>fixture.text()),'第一行\n');

  // 彩色文字闭合标签内侧按 Enter 自动外吸附到 </span> 后；彩色文字中间按 Enter 不插双换行
  const spSrc='<span data-mengren-style="1" style="color: #d64545;">重点</span>';
  await setup(spSrc);
  await page.locator('.cm-content').focus();
  await page.evaluate(()=>fixture.cm.dispatch({selection:{anchor:fixture.text().indexOf('</span>')}}));
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(()=>fixture.text()),spSrc+'\n\n');

  await setup(spSrc);
  await page.locator('.cm-content').focus();
  await page.evaluate(()=>fixture.cm.dispatch({selection:{anchor:fixture.text().indexOf('重')+1}}));
  await page.keyboard.press('Enter');
  assert.equal((await page.evaluate(()=>fixture.text())).includes('\n\n'),false,'must not insert double newline inside styled span');

  // 输入法组合输入中（composing）不触发智能双换行
  await setup('输入法测试');
  await page.locator('.cm-content').focus();
  await page.evaluate(()=>{
    fixture.cm.dispatch({selection:{anchor:5}});
    fixture.cm.contentDOM.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:'a'}));
  });
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(()=>fixture.text()),'输入法测试\n');
  await page.evaluate(()=>fixture.cm.contentDOM.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'a'})));

  // 设置页包含「正文按 Enter 自动空行分段」开关与新快捷键说明
  await setup('正文');
  const settingInfo=await page.evaluate(()=>{
    fixture.plugin.tab.display();
    const txt=fixture.plugin.tab.containerEl.textContent;
    fixture.plugin.tab.containerEl.empty();
    return txt;
  });
  assert.ok(settingInfo.includes('正文按 Enter 自动空行分段'));
  assert.ok(settingInfo.includes('Ctrl/Cmd+Shift+7'));

  // 非普通正文（列表/引用/代码/硬换行/源码模式）保持单换行
  for(const text of ['- list','> quote','\tcode','```js','line  ']){
    await setup(text);
    await page.locator('.cm-content').focus();
    await page.evaluate(()=>fixture.cm.dispatch({selection:{anchor:fixture.text().length}}));
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(()=>fixture.text()),text+'\n',text);
  }
  await setup('源码模式正文');
  await page.locator('.cm-content').focus();
  await page.evaluate(()=>{fixture.info.getState=()=>({source:true});fixture.cm.dispatch({selection:{anchor:6}});});
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(()=>fixture.text()),'源码模式正文\n');

  // 防误粘连：第一段\n\n|\n第二段 按 Backspace 只删 1 个 \n
  await setup('第一段\n\n\n第二段');
  await page.locator('.cm-content').focus();
  await page.evaluate(()=>fixture.cm.dispatch({selection:{anchor:5}}));
  await page.keyboard.press('Backspace');
  assert.equal(await page.evaluate(()=>fixture.text()),'第一段\n\n第二段');
});

test('0.2.2 A: singleEnterBlockGap gives 14.4px block spacing in LP, Reading & Print while protecting hard breaks, wrapping & speech',async()=>{
  await page.bringToFront();
  const sample='单回车第一行\n单回车第二行\n硬换行空格  \n硬换行续行\n硬换行斜杠\\\n斜杠续行\n\n> 引用第一行\n> 引用第二行\n\n- 列表第一行\n  列表续行\n\n| 甲 | 乙 |\n| --- | --- |\n| 一 | 二 |';

  await setup(sample,'live');
  assert.equal(await page.evaluate(()=>document.body.classList.contains('tet-single-enter-gap')),true);
  const lpGap=await page.evaluate(()=>{
    const ls=[...document.querySelectorAll('.cm-line')];
    const p=el=>({top:parseFloat(getComputedStyle(el).paddingTop),bot:parseFloat(getComputedStyle(el).paddingBottom),cls:el.className});
    return {l1:p(ls[0]),l2:p(ls[1]),hard1:p(ls[2]),hard1Next:p(ls[3]),hard2:p(ls[4]),hard2Next:p(ls[5])};
  });
  assert.equal(lpGap.l1.bot,7.2);
  assert.equal(lpGap.l2.top,7.2);
  assert.equal(lpGap.hard1.bot,0);
  assert.equal(lpGap.hard1Next.top,0);
  assert.equal(lpGap.hard2.bot,0);
  assert.equal(lpGap.hard2Next.top,0);

  await page.evaluate(async()=>{fixture.plugin.settings.singleEnterBlockGap=false;await fixture.plugin.saveSettings();});
  assert.equal(await page.evaluate(()=>document.body.classList.contains('tet-single-enter-gap')),false);
  const lpOff=await page.evaluate(()=>{
    const ls=[...document.querySelectorAll('.cm-line')];
    return {l1Bot:parseFloat(getComputedStyle(ls[0]).paddingBottom),l2Top:parseFloat(getComputedStyle(ls[1]).paddingTop)};
  });
  assert.deepEqual(lpOff,{l1Bot:0,l2Top:0});
  await page.evaluate(async()=>{fixture.plugin.settings.singleEnterBlockGap=true;await fixture.plugin.saveSettings();});

  await setup(sample,'reading');
  const rdCheck=await page.evaluate(()=>{
    const topP=document.querySelector('.markdown-preview-view > p');
    const gaps=[...topP.querySelectorAll('.tet-br-gap')];
    const softBrs=[...topP.querySelectorAll('br.tet-soft-br')];
    const plainBrs=[...topP.querySelectorAll('br:not(.tet-soft-br)')];
    const quoteGaps=document.querySelectorAll('blockquote .tet-br-gap').length;
    const listGaps=document.querySelectorAll('li .tet-br-gap').length;
    const forbiddenGaps=document.querySelectorAll('table .tet-br-gap, pre .tet-br-gap, code .tet-br-gap, .callout .tet-br-gap').length;
    return {
      gapCount:gaps.length,
      gapHeights:gaps.map(g=>+g.getBoundingClientRect().height.toFixed(2)),
      softBrCount:softBrs.length,
      softBrHidden:softBrs.every(b=>getComputedStyle(b).display==='none'),
      plainBrCount:plainBrs.length,
      quoteGaps,
      listGaps,
      forbiddenGaps,
    };
  });
  assert.equal(rdCheck.gapCount,3,JSON.stringify(rdCheck));
  for(const h of rdCheck.gapHeights) assert.ok(Math.abs(h-14.4)<0.1,JSON.stringify(rdCheck));
  assert.equal(rdCheck.softBrHidden,true);
  assert.equal(rdCheck.plainBrCount,2,'two hard breaks must stay native <br>');
  assert.equal(rdCheck.quoteGaps,1);
  assert.equal(rdCheck.listGaps,1);
  assert.equal(rdCheck.forbiddenGaps,0);

  await page.emulateMedia({media:'print'});
  const printHeight=await page.locator('.tet-br-gap').first().evaluate(g=>+g.getBoundingClientRect().height.toFixed(2));
  assert.ok(Math.abs(printHeight-14.4)<0.1,String(printHeight));
  await page.emulateMedia({media:'screen'});

  await page.evaluate(async()=>{for(let i=0;i<3;i++) await fixture.plugin.saveSettings();});
  assert.equal(await page.locator('.tet-br-gap').count(),5);
  const tabText=await page.evaluate(()=>{fixture.plugin.tab.display();const t=fixture.plugin.tab.containerEl.textContent;fixture.plugin.tab.containerEl.empty();return t;});
  assert.ok(tabText.includes('单回车正文行按独立块间距显示'));

  // Speech reading mode findRendered skips .tet-br-gap cleanly
  await fakeSpeech();
  await page.locator('.view-action[data-icon=headphones]').click();await page.waitForTimeout(120);
  const spokenRange=await page.evaluate(()=>[...CSS.highlights.get('tet-speaking')][0]?.toString()||'');
  assert.ok(spokenRange.includes('单回车第一行'),spokenRange);
  await page.evaluate(()=>fixture.plugin.speech.stop());

  await page.evaluate(()=>fixture.plugin.onunload());
  assert.equal(await page.locator('.tet-br-gap').count(),0);
  assert.equal(await page.locator('br.tet-soft-br').count(),0);
  assert.equal(await page.evaluate(()=>document.body.classList.contains('tet-single-enter-gap')),false);
  assert.equal(await page.evaluate(()=>fixture.text()),sample);
});

test('0.2.2 B: all 17 wolai-style edit commands register, execute atomically & support single-step undo',async()=>{
  await page.bringToFront();
  await setup('交易复盘核心正文');
  const reg=await page.evaluate(()=>{
    const ids=['toggle-paragraph','toggle-heading-1','toggle-heading-2','toggle-heading-3','toggle-heading-4','toggle-heading-5','toggle-heading-6','toggle-bullet-list','toggle-ordered-list','toggle-task-list','toggle-quote','insert-callout','toggle-code-block','insert-hr','insert-table','toggle-inline-code','toggle-strikethrough'];
    return ids.map(id=>{const c=fixture.plugin.commands.get(id);return c?{id,hk:c.hotkeys}:null;});
  });
  assert.equal(reg.every(Boolean),true,JSON.stringify(reg));

  await page.evaluate(()=>{fixture.cm.dispatch({selection:{anchor:0}});fixture.command('toggle-heading-2');});
  assert.equal(await page.evaluate(()=>fixture.text()),'## 交易复盘核心正文');
  await page.evaluate(()=>fixture.command('toggle-task-list'));
  assert.equal(await page.evaluate(()=>fixture.text()),'- [ ] 交易复盘核心正文');
  await page.evaluate(()=>fixture.command('toggle-bullet-list'));
  assert.equal(await page.evaluate(()=>fixture.text()),'- 交易复盘核心正文');
  await page.evaluate(()=>fixture.command('toggle-paragraph'));
  assert.equal(await page.evaluate(()=>fixture.text()),'交易复盘核心正文');
  await page.evaluate(()=>fixture.command('toggle-quote'));
  assert.equal(await page.evaluate(()=>fixture.text()),'> 交易复盘核心正文');
  await page.evaluate(()=>fixture.command('toggle-quote'));
  assert.equal(await page.evaluate(()=>fixture.text()),'交易复盘核心正文');
  await page.evaluate(()=>fixture.command('insert-callout'));
  assert.equal(await page.evaluate(()=>fixture.text()),'> [!note]\n> 交易复盘核心正文');
  await page.evaluate(()=>fixture.command('insert-callout'));
  assert.equal(await page.evaluate(()=>fixture.text()),'交易复盘核心正文');
  await page.evaluate(()=>fixture.command('toggle-code-block'));
  assert.equal(await page.evaluate(()=>fixture.text()),'```\n交易复盘核心正文\n```');
  await page.evaluate(()=>fixture.undo());
  assert.equal(await page.evaluate(()=>fixture.text()),'交易复盘核心正文');

  // Inline commands coexist safely with colored <span> and undo cleanly
  const colored='<span data-mengren-style="1" style="color: #d64545;">关键风控</span>';
  await setup(colored);
  await page.evaluate(()=>{
    const s=fixture.text();
    fixture.cm.dispatch({selection:{anchor:s.indexOf('关键'),head:s.indexOf('</span>')}});
    fixture.command('toggle-inline-code');
  });
  assert.equal(await page.evaluate(()=>fixture.text()),'<span data-mengren-style="1" style="color: #d64545;">`关键风控`</span>');
  await page.evaluate(()=>fixture.undo());
  assert.equal(await page.evaluate(()=>fixture.text()),colored);
  await page.evaluate(()=>{
    const s=fixture.text();
    fixture.cm.dispatch({selection:{anchor:0,head:s.length}});
    fixture.command('toggle-strikethrough');
  });
  assert.equal(await page.evaluate(()=>fixture.text()),'<span data-mengren-style="1" style="color: #d64545;">~~关键风控~~</span>');
  await page.evaluate(()=>fixture.undo());
  assert.equal(await page.evaluate(()=>fixture.text()),colored);
  await setup(`前文${colored}后文`);
  await page.evaluate(()=>{
    const s=fixture.text();
    fixture.cm.dispatch({selection:{anchor:0,head:s.length}});
    fixture.command('toggle-strikethrough');
  });
  assert.equal(await page.evaluate(()=>fixture.text()),`~~前文${colored}后文~~`);
  await page.evaluate(()=>fixture.undo());
  assert.equal(await page.evaluate(()=>fixture.text()),`前文${colored}后文`);

  // insert-table selects 列1 and insert-hr avoids Setext H2
  await setup('上文\n下文');
  await page.evaluate(()=>{fixture.cm.dispatch({selection:{anchor:2}});fixture.command('insert-hr');});
  assert.equal(await page.evaluate(()=>fixture.text()),'上文\n\n---\n\n下文');
  await setup('');
  await page.evaluate(()=>fixture.command('insert-table'));
  const tblSel=await page.evaluate(()=>({text:fixture.text(),sel:fixture.cm.state.sliceDoc(fixture.cm.state.selection.main.from,fixture.cm.state.selection.main.to)}));
  assert.equal(tblSel.sel,'列1');
  assert.ok(tblSel.text.startsWith('| 列1 | 列2 | 列3 |'));
});

test('0.2.2 rev2 1: mixed block sample maintains exact 24.32px visible gaps across all blocks in LP, Reading & Print',async()=>{
  await page.bringToFront();
  const sample='---\n`code1`\n\n> `code2` 引用文字\n\n\n- `code3`\n\t- \n示例第一行\n示例第二行\n\t缩进文字\n\n段落末\n\n> 引用末``';
  await setup(sample,'live');
  const lpGaps=await page.evaluate(()=>{
    const boxes=[];
    for(const el of document.querySelector('.cm-content').children){
      const r=el.getBoundingClientRect(), c=getComputedStyle(el);
      if(r.height<0.5||el.classList.contains('tet-gap')) continue;
      const hr=el.querySelector(':scope.hr > hr');
      const kind=hr?'hr':el.matches('.HyperMD-quote')?'quote':el.matches('.tet-tab-knowledge-line')?'tab':'text';
      let top=r.top, bottom=r.bottom;
      if(hr){const tr=hr.getBoundingClientRect();top=tr.top;bottom=tr.bottom;}
      else if(kind!=='text'){top+=parseFloat(c.borderTopWidth);bottom-=parseFloat(c.borderBottomWidth);}
      else{
        const half=(parseFloat(c.lineHeight)-parseFloat(c.fontSize))/2;
        top+=parseFloat(c.borderTopWidth)+parseFloat(c.paddingTop)+half;
        bottom-=parseFloat(c.borderBottomWidth)+parseFloat(c.paddingBottom)+half;
      }
      boxes.push({kind,top,bottom,text:el.textContent.replace(/\s+/g,' ').trim()});
    }
    return boxes.slice(1).map((b,i)=>({pair:`${boxes[i].kind}(${boxes[i].text})->${b.kind}(${b.text})`,gap:+(b.top-boxes[i].bottom).toFixed(2)}));
  });
  assert.equal(lpGaps.length,9,JSON.stringify(lpGaps));
  const expected=[24.32,24.32,24.32+25.92,24.32,24.32,24.32,24.32,24.32,24.32];
  lpGaps.forEach((g,i)=>assert.ok(Math.abs(g.gap-expected[i])<0.25,`pair #${i} ${g.pair}: got ${g.gap}, want ${expected[i]}`));

  await setup(sample,'reading');
  const checkReadingSample=()=>page.evaluate(()=>{
    const li=document.querySelector('.markdown-preview-view > ul > li');
    const gaps=[...(li?.querySelectorAll(':scope > .tet-br-gap')||[])].map(g=>+g.getBoundingClientRect().height.toFixed(2));
    return {gaps,text:li?.textContent||''};
  });
  const rdSample=await checkReadingSample();
  assert.ok(rdSample.text.includes('示例第一行')&&rdSample.text.includes('示例第二行'),JSON.stringify(rdSample));
  assert.ok(rdSample.gaps.length>=1&&rdSample.gaps.every(h=>Math.abs(h-14.4)<0.15),JSON.stringify(rdSample));
  await page.emulateMedia({media:'print'});
  assert.deepEqual(await checkReadingSample(),rdSample);
  await page.emulateMedia({media:'screen'});

  const nestedSample='- `code3`\n\t- 子项\n示例第一行\n示例第二行';
  await setup(nestedSample,'reading');
  const checkNested=()=>page.evaluate(()=>{
    const outerLi=document.querySelector('.markdown-preview-view > ul > li');
    const subUl=outerLi?.querySelector(':scope > ul');
    const innerLi=subUl?.querySelector(':scope > li');
    const outerDirectGaps=[...(outerLi?.children||[])].filter(n=>n.classList.contains('tet-br-gap')).length;
    const innerGaps=[...(innerLi?.querySelectorAll(':scope > .tet-br-gap')||[])].map(g=>+g.getBoundingClientRect().height.toFixed(2));
    const subUlPadTop=subUl?parseFloat(getComputedStyle(subUl).paddingTop):0;
    const innerLiPadTop=innerLi?parseFloat(getComputedStyle(innerLi).paddingTop):0;
    return {outerDirectGaps,innerGaps,parentToSubUlGap:+(subUlPadTop+innerLiPadTop).toFixed(2)};
  });
  const rdNested=await checkNested();
  assert.equal(rdNested.outerDirectGaps,0,JSON.stringify(rdNested));
  assert.equal(rdNested.innerGaps.length,2,JSON.stringify(rdNested));
  assert.ok(rdNested.innerGaps.every(h=>Math.abs(h-14.4)<0.15),JSON.stringify(rdNested));
  assert.ok(Math.abs(rdNested.parentToSubUlGap-14.4)<0.15,JSON.stringify(rdNested));
  await page.emulateMedia({media:'print'});
  assert.deepEqual(await checkNested(),rdNested);
  await page.emulateMedia({media:'screen'});
});

test('0.2.2 rev2 2: lazy prose under blockquote gets 24.32px gaps and hot-toggles cleanly',async()=>{
  await page.bringToFront();
  const sample='> 引用一\n> 引用二\n紧贴正文一\n紧贴正文二\n\n普通正文';
  await setup(sample,'live');
  const measure=()=>page.evaluate(()=>{
    const ls=[...document.querySelectorAll('.cm-line')].filter(el=>!el.classList.contains('tet-gap'));
    const edge=(el,asPaint)=>{
      const r=el.getBoundingClientRect(), c=getComputedStyle(el);
      if(asPaint) return {top:r.top+parseFloat(c.borderTopWidth),bottom:r.bottom-parseFloat(c.borderBottomWidth)};
      const half=(parseFloat(c.lineHeight)-parseFloat(c.fontSize))/2;
      return {top:r.top+parseFloat(c.borderTopWidth)+parseFloat(c.paddingTop)+half,bottom:r.bottom-parseFloat(c.borderBottomWidth)-parseFloat(c.paddingBottom)-half};
    };
    const [q1,q2,l1,l2,p]=ls;
    return {
      q1ToQ2:+(edge(q2,false).top-edge(q1,false).bottom).toFixed(2),
      q2BarToL1:+(edge(l1,false).top-edge(q2,true).bottom).toFixed(2),
      l1ToL2:+(edge(l2,false).top-edge(l1,false).bottom).toFixed(2),
      l2ToP:+(edge(p,false).top-edge(l2,false).bottom).toFixed(2),
      l1HasPaintAbove:l1.classList.contains('tet-paint-above'),
    };
  });
  const on=await measure();
  assert.equal(on.l1HasPaintAbove,true,JSON.stringify(on));
  for(const k of ['q1ToQ2','q2BarToL1','l1ToL2','l2ToP']) assert.ok(Math.abs(on[k]-24.32)<0.25,`${k}=${on[k]}`);

  await setup('> 引用  \n紧贴正文','live');
  const hardBoundary=await page.evaluate(()=>{
    const [q,l]=[...document.querySelectorAll('.cm-line')];
    const qr=q.getBoundingClientRect(), qc=getComputedStyle(q);
    const lr=l.getBoundingClientRect(), lc=getComputedStyle(l);
    const half=(parseFloat(lc.lineHeight)-parseFloat(lc.fontSize))/2;
    return {gap:+((lr.top+parseFloat(lc.paddingTop)+half)-(qr.bottom-parseFloat(qc.borderBottomWidth))).toFixed(2),paintAbove:l.classList.contains('tet-paint-above')};
  });
  assert.equal(hardBoundary.paintAbove,true);
  assert.ok(Math.abs(hardBoundary.gap-24.32)<0.25,JSON.stringify(hardBoundary));

  await setup(sample,'live');
  await page.evaluate(async()=>{fixture.plugin.settings.singleEnterBlockGap=false;await fixture.plugin.saveSettings();});
  const off=await page.evaluate(()=>{
    const ls=[...document.querySelectorAll('.cm-line')];
    return {
      q1Bot:parseFloat(getComputedStyle(ls[0]).paddingBottom),
      q2Top:parseFloat(getComputedStyle(ls[1]).paddingTop),
      l1Top:parseFloat(getComputedStyle(ls[2]).paddingTop),
      l1PaintAbove:ls[2].classList.contains('tet-paint-above'),
    };
  });
  assert.deepEqual(off,{q1Bot:0,q2Top:0,l1Top:0,l1PaintAbove:false});
  await page.evaluate(async()=>{fixture.plugin.settings.singleEnterBlockGap=true;await fixture.plugin.saveSettings();});
});

test('0.2.2 rev2 3: empty list item with trailing spaces does not trigger false hard break',async()=>{
  await page.bringToFront();
  await setup('- 项一\n\t-  \n紧贴正文','live');
  const padGap=await page.evaluate(()=>{
    const ls=[...document.querySelectorAll('.cm-line')];
    return +(parseFloat(getComputedStyle(ls[1]).paddingBottom)+parseFloat(getComputedStyle(ls[2]).paddingTop)).toFixed(2);
  });
  assert.ok(Math.abs(padGap-14.4)<0.15,String(padGap));
});

test('0.2.2 rev2 4: Reading & Print decorate blockquote/li soft breaks while guarding all 5 forbidden zones',async()=>{
  await page.bringToFront();
  const md=[
    '> 引用首行',
    '> 引用硬换行  ',
    '> 引用硬续行',
    '>',
    '> 引用二段首行',
    '> 引用二段续行',
    '',
    '- 宽松一首行',
    '  宽松一续行',
    '',
    '- 宽松二',
    '',
    '列表分隔正文',
    '',
    '- 紧凑首行',
    '  紧凑硬换行  ',
    '  紧凑硬续行',
    '  连续手写<br><br>双换行',
    '  **跨行',
    '  加粗**',
    '  `跨行',
    '  行内代码`',
    '  <span style="color:#d64545;">跨行<br>红字</span>',
    '  - 嵌套子首行',
    '    嵌套子续行',
    '',
    '| 甲 | 乙 |',
    '| --- | --- |',
    '| 表内<br>换行 | 格 |',
    '',
    '```js',
    'const a = 1;',
    'const b = 2;',
    '```',
  ].join('\n');
  await setup(md,'reading');
  await page.evaluate(()=>{
    const callout=document.createElement('div');
    callout.className='callout';
    callout.innerHTML='<p>提示首行<br>提示续行</p>';
    fixture.root.appendChild(callout);
    const ctx={getSectionInfo:()=>({text:'> [!note]\n> 提示首行\n> 提示续行',lineStart:0,lineEnd:2})};
    for(const fn of fixture.plugin.post) fn(callout,ctx);
  });
  const inspect=()=>page.evaluate(()=>{
    const bqGaps=[...document.querySelectorAll('blockquote:not(.callout) p > .tet-br-gap')].map(g=>+g.getBoundingClientRect().height.toFixed(2));
    const looseLiGaps=[...document.querySelectorAll('li > p > .tet-br-gap')].map(g=>+g.getBoundingClientRect().height.toFixed(2));
    const compactLiGaps=[...document.querySelectorAll('li > .tet-br-gap')].map(g=>+g.getBoundingClientRect().height.toFixed(2));
    const forbidden=document.querySelectorAll('td .tet-br-gap, th .tet-br-gap, pre .tet-br-gap, code .tet-br-gap, .callout .tet-br-gap, strong .tet-br-gap, span .tet-br-gap').length;
    const ulAdjGaps=[...document.querySelectorAll('li > .tet-br-gap')].filter(g=>{
      const prev=g.previousElementSibling, next=g.nextElementSibling;
      return prev?.nodeName==='UL'||next?.nodeName==='UL'||prev?.nodeName==='OL'||next?.nodeName==='OL';
    }).length;
    const dblBrGaps=[...document.querySelectorAll('br')].filter(b=>b.nextSibling?.nodeName==='BR'&&b.classList.contains('tet-soft-br')).length;
    return {bqGaps,looseLiGaps,compactLiGaps,forbidden,ulAdjGaps,dblBrGaps};
  });
  const res=await inspect();
  assert.equal(res.bqGaps.length,2,JSON.stringify(res));
  assert.equal(res.looseLiGaps.length,1,JSON.stringify(res));
  assert.ok(res.compactLiGaps.length>=3,JSON.stringify(res));
  for(const h of [...res.bqGaps,...res.looseLiGaps,...res.compactLiGaps]) assert.ok(Math.abs(h-14.4)<0.15,String(h));
  assert.equal(res.forbidden,0,JSON.stringify(res));
  assert.equal(res.ulAdjGaps,0,JSON.stringify(res));
  assert.equal(res.dblBrGaps,0,JSON.stringify(res));

  await page.emulateMedia({media:'print'});
  assert.deepEqual(await inspect(),res);
  await page.emulateMedia({media:'screen'});

  await page.evaluate(async()=>{fixture.plugin.settings.singleEnterBlockGap=false;await fixture.plugin.saveSettings();});
  assert.equal(await page.locator('.tet-br-gap').count(),0);
  await page.evaluate(async()=>{fixture.plugin.settings.singleEnterBlockGap=true;await fixture.plugin.saveSettings();});
  assert.ok(await page.locator('.tet-br-gap').count()>=6);
  await page.evaluate(()=>fixture.plugin.onunload());
  assert.equal(await page.locator('.tet-br-gap').count(),0);
});

test('0.2.2 rev2 5: Live Preview Enter/Backspace works on flush-left lazy prose and guards indented/special lines',async()=>{
  await page.bringToFront();
  for(const doc of ['- 列表\n紧贴正文','- `code3`\n\t- \n示例第一行','> 引用\n紧贴正文']){
    await setup(doc,'live');
    await page.locator('.cm-content').focus();
    await page.evaluate(()=>fixture.cm.dispatch({selection:{anchor:fixture.text().length}}));
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(()=>fixture.text()),doc+'\n\n',doc);
    await page.keyboard.press('Backspace');
    assert.equal(await page.evaluate(()=>fixture.text()),doc,doc);
  }
  for(const doc of ['- 列表\n  缩进续行','- 列表\n\t缩进续行','- 列表\n![[图.png]]','> 引用\n2. 惰性有序','> 引用\n<span style="color:#d64545;">跨行']){
    await setup(doc,'live');
    await page.locator('.cm-content').focus();
    await page.evaluate(()=>fixture.cm.dispatch({selection:{anchor:fixture.text().length}}));
    await page.keyboard.press('Enter');
    assert.equal((await page.evaluate(()=>fixture.text())).endsWith('\n\n'),false,doc);
  }
  for(const doc of ['- 列表\n\n正文','> 引用\n\n正文','- 列表\n  缩进续行\n\n正文','- 列表\n紧贴正文']){
    await setup(doc,'live');
    await page.locator('.cm-content').focus();
    await page.evaluate(()=>{const l=fixture.cm.state.doc.line(fixture.cm.state.doc.lines);fixture.cm.dispatch({selection:{anchor:l.from}});});
    await page.keyboard.press('Backspace');
    assert.equal(await page.evaluate(()=>fixture.text()),doc.slice(0,doc.lastIndexOf('\n'))+doc.slice(doc.lastIndexOf('\n')+1),doc);
  }
});

test('0.2.2 rev2 6: default 0.45em baseline, reset button, and loadValidated layoutVersion 2 compatibility',async()=>{
  await page.bringToFront();
  await setup('正文');
  const defaults=await page.evaluate(()=>({
    blockPadding:fixture.plugin.settings.blockPadding,
    imagePadding:fixture.plugin.settings.imagePadding,
    tablePadding:fixture.plugin.settings.tablePadding,
  }));
  assert.deepEqual(defaults,{blockPadding:0.45,imagePadding:0.45,tablePadding:0.45});

  const afterReset=await page.evaluate(async()=>{
    Object.assign(fixture.plugin.settings,{blockPadding:0.33,imagePadding:0.61,tablePadding:0.72});
    await fixture.plugin.saveSettings();
    fixture.plugin.tab.display();
    const desc=fixture.plugin.tab.containerEl.textContent;
    const btn=[...fixture.plugin.tab.containerEl.querySelectorAll('button')].find(b=>b.textContent==='恢复基准');
    btn.click();
    await new Promise(r=>setTimeout(r,30));
    fixture.plugin.tab.containerEl.empty();
    return {
      descHas045:desc.includes('0.45em'),
      blockPadding:fixture.plugin.settings.blockPadding,
      imagePadding:fixture.plugin.settings.imagePadding,
      tablePadding:fixture.plugin.settings.tablePadding,
    };
  });
  assert.deepEqual(afterReset,{descHas045:true,blockPadding:0.45,imagePadding:0.45,tablePadding:0.45});

  const preserved=await page.evaluate(async()=>{
    const Cls=fixture.plugin.constructor;
    const p2=new Cls(fixture.app,{id:'trader-editor-tools'});
    p2.loadData=async()=>({layoutVersion:2,blockPadding:0.31,imagePadding:0.6,tablePadding:0.7});
    await p2.onload();
    const savedV2={blockPadding:p2.settings.blockPadding,imagePadding:p2.settings.imagePadding,tablePadding:p2.settings.tablePadding};
    p2.onunload();
    const p1=new Cls(fixture.app,{id:'trader-editor-tools'});
    p1.loadData=async()=>({layoutVersion:1,blockPadding:0.28,imagePadding:0.28,tablePadding:0.28});
    await p1.onload();
    const migratedV1={blockPadding:p1.settings.blockPadding,imagePadding:p1.settings.imagePadding,tablePadding:p1.settings.tablePadding};
    p1.onunload();
    return {savedV2,migratedV1};
  });
  assert.deepEqual(preserved.savedV2,{blockPadding:0.31,imagePadding:0.6,tablePadding:0.7});
  assert.deepEqual(preserved.migratedV1,{blockPadding:0.45,imagePadding:0.45,tablePadding:0.45});
});
