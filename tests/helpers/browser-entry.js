// ESM imports, like src/: one instance of each CodeMirror package in the bundle.
import {EditorState,StateField} from '@codemirror/state';
import {EditorView,Decoration,WidgetType} from '@codemirror/view';
import {history,undo,redo,isolateHistory} from '@codemirror/commands';
import {codeFolding,foldEffect,foldedRanges} from '@codemirror/language';
import {marked} from 'marked';
import {editorInfoField,MarkdownView,notices,Menu,Platform} from './obsidian-mock';
import Trader from '../../src/main.mjs';
import {scanImages,isExcalidraw,formatNote} from '../../src/markdown.mjs';

for(const proto of [HTMLElement.prototype,DocumentFragment.prototype]) {
  proto.createEl=function(tag,options={}){const el=document.createElement(tag);if(options.text)el.textContent=options.text;if(options.cls)el.className=options.cls;for(const [k,v] of Object.entries(options.attr||{}))el.setAttribute(k,v);this.appendChild(el);return el;};
  proto.createDiv=function(options={}){return this.createEl('div',options);};proto.createSpan=function(options={}){return this.createEl('span',options);};
  proto.empty=function(){this.replaceChildren();};
  proto.setText=function(text){this.textContent=text;};
  proto.addClass=function(...c){this.classList?.add(...c);};proto.removeClass=function(...c){this.classList?.remove(...c);};
  proto.toggleClass=function(c,on){this.classList?.toggle(c,on);};
}

const esc=s=>s.replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
function rendered(text) {
  let output=text;
  const tokens=scanImages(text);
  for(const t of [...tokens].reverse()) {
    const dimension=(t.type==='wiki'?t.parts.slice(1).find(p=>/^\d+(?:x\d+)?$/.test(p)):t.alt.match(/(?:\\?\|)?(\d+(?:x\d+)?)$/)?.[1]) || '200';
    const [w,h]=dimension.split('x').map(Number);
    const html=isExcalidraw(t) ? `<span class="internal-embed excalidraw-embedded-img" src="${esc(t.target)}"><svg class="excalidraw-svg" width="${w}" height="${h||w/2}" viewBox="0 0 200 100"><rect width="200" height="100" fill="#e7effb"/><path d="M10 85 L45 70 L85 75 L120 30 L190 15" stroke="#367bd6" stroke-width="5" fill="none"/></svg></span>` : `<span class="internal-embed image-embed" src="${esc(t.target)}"><img src="https://fixture.invalid/${encodeURI(t.target)}" width="${w}" ${h ? 'height="'+h+'"' : ''} alt="${esc(t.alt)}"></span>`;
    output=output.slice(0,t.start)+html+output.slice(t.end);
  }
  return marked.parse(output);
}
class PreviewWidget extends WidgetType {
  constructor(text,kind=''){super();this.text=text;this.kind=kind;}
  eq(other){return this.text===other.text&&this.kind===other.kind;}
  // Obsidian marks LP table widgets with cm-table-widget; layout CSS targets it.
  toDOM(){const div=document.createElement('div');div.className='cm-embed-block markdown-rendered'+(this.kind?' '+this.kind:'');div.innerHTML=rendered(this.text).trim();return div;}
}
// Obsidian's rendered rule (a .hr line holding <hr>) and an Excalidraw drawing,
// which LP shows as a block .internal-embed beside the source lines.
// The real rule line holds only <br><hr>: hide the inline buffers CM adds
// around this mock widget, which would otherwise add 1em line boxes.
document.head.appendChild(document.createElement('style')).textContent='.cm-line.hr > .cm-widgetBuffer { display: none; }';
class RuleWidget extends WidgetType {
  eq(){return true;}
  toDOM(){const hr=document.createElement('hr');hr.style.margin='0';return hr;}
}
class DrawingWidget extends WidgetType {
  eq(){return true;}
  toDOM(){const div=document.createElement('div');div.className='internal-embed is-loaded media-embed image-embed';div.innerHTML='<svg width="200" height="100" style="display:block"><rect width="200" height="100" fill="#e7effb"/></svg>';return div;}
}
class InlineHTMLWidget extends WidgetType {
  constructor(raw){super();this.raw=raw;}
  eq(other){return this.raw===other.raw;}
  toDOM(){const span=document.createElement('span');span.className='cm-html-embed';span.contentEditable='false';span.innerHTML=this.raw;return span;}
}
const widgetField=StateField.define({
  create:state=>widgets(state),update:(_,tr)=>widgets(tr.state),
  provide:field=>EditorView.decorations.from(field),
});
function widgets(state) {
  const text=state.doc.toString(),lines=text.split('\n');const marks=[];
  let offset=0,fence=null;
  for(let i=0;i<lines.length;i++) {
    // Mirror Obsidian's painted LP lines: fenced code background rows and quote rows.
    const opens=!fence&&/^(`{3,}|~{3,})/.exec(lines[i]);
    if(opens||fence) {
      const closes=!opens&&new RegExp('^'+fence[0]+'{'+fence.length+',}\\s*$').test(lines[i]);
      marks.push(Decoration.line({class:'HyperMD-codeblock HyperMD-codeblock-bg'+(opens?' HyperMD-codeblock-begin':'')+(closes?' HyperMD-codeblock-end':'')}).range(offset));
      fence=opens?opens[1]:closes?null:fence;
      offset+=lines[i].length+1;continue;
    }
    if(/^>/.test(lines[i]))marks.push(Decoration.line({class:'HyperMD-quote'}).range(offset));
    if(lines[i].startsWith('|') && i+1<lines.length && /---/.test(lines[i+1])) {
      let end=i;while(end+1<lines.length && lines[end+1].startsWith('|'))end++;
      const block=lines.slice(i,end+1).join('\n');
      marks.push(Decoration.replace({widget:new PreviewWidget(block,'cm-table-widget'),block:true}).range(offset,offset+block.length));
      offset+=block.length+1;i=end;continue;
    }
    if(/^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(lines[i]) && (i===0||!lines[i-1].trim())) {
      marks.push(Decoration.line({class:'hr'}).range(offset),Decoration.replace({widget:new RuleWidget()}).range(offset,offset+lines[i].length));
    }
    else if(lines[i]==='![[绘图块.md]]') marks.push(Decoration.replace({widget:new DrawingWidget(),block:true}).range(offset,offset+lines[i].length));
    else if(/^!\[/.test(lines[i])) marks.push(Decoration.replace({widget:new PreviewWidget(lines[i]),block:true}).range(offset,offset+lines[i].length));
    else {
      const regex=/<span data-mengren-style="1" style="[^"]*">[\s\S]*?<\/span>/g;let match;
      while((match=regex.exec(lines[i])))marks.push(Decoration.replace({widget:new InlineHTMLWidget(match[0])}).range(offset+match.index,offset+regex.lastIndex));
    }
    offset+=lines[i].length+1;
  }
  return Decoration.set(marks,true);
}

// A real PNG/JPEG the editor can decode: light background with a dark block
// in the top-left quarter, so a mirror or a drawn stroke is visible in pixels.
async function imageBytes(type,width,height) {
  const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#d8eaff';ctx.fillRect(0,0,width,height);
  ctx.fillStyle='#000000';ctx.fillRect(0,0,Math.round(width/2),Math.round(height/2));
  const blob=await new Promise(resolve=>canvas.toBlob(resolve,type));
  return blob.arrayBuffer();
}

async function setup(text,mode='live') {
  if(window.fixture) {window.fixture.plugin.onunload();window.fixture.cm?.destroy();}
  document.body.replaceChildren();
  const file={path:'笔记/验收.md',basename:'验收',extension:'md'};
  const store=new Map([[file.path,text]]),backups=[];
  // Binary images behind ![[…]] links, plus what was written to them.
  const images=new Map(),created=new Map(),writes=[];
  const ensureImage=async path=>{
    if(!images.has(path)){
      const type=/\.jpe?g$/i.test(path)?'image/jpeg':'image/png';
      const [w,h]=type==='image/jpeg'?[320,240]:[400,300];
      const buffer=await imageBytes(type,w,h);
      images.set(path,{buffer,type,width:w,height:h,mtime:1000,size:buffer.byteLength});
    }
    return images.get(path);
  };
  const imageFile=path=>({path,basename:path.split('/').at(-1).replace(/\.[^.]+$/,''),extension:path.split('.').at(-1),parent:{path:path.split('/').slice(0,-1).join('/')},stat:{mtime:images.get(path)?.mtime??0,size:images.get(path)?.size??0}});
  const callbacks=new Map();let excalidraw=true;
  const app={workspace:{containerEl:document.body,on:(name,fn)=>{callbacks.set(name,fn);return {};},iterateAllLeaves:fn=>fn({view:info}),onLayoutReady:fn=>fn(),getLeavesOfType:type=>type==='markdown'?[{view:info}]:[],getActiveViewOfType:()=>info},vault:{configDir:'.obsidian',on:()=>({}),cachedRead:async f=>store.get(f.path),getAbstractFileByPath:p=>p===file.path?file:(images.has(p)?imageFile(p):created.get(p)||null),read:async f=>store.get(f.path),process:async(f,fn)=>{store.set(f.path,fn(store.get(f.path)));return store.get(f.path);},
    readBinary:async f=>(await ensureImage(f.path)).buffer.slice(0),
    modifyBinary:async(f,data)=>{const record=await ensureImage(f.path);record.buffer=data;record.size=data.byteLength;record.mtime+=1;writes.push({path:f.path,bytes:data.byteLength});},
    createBinary:async(p,data)=>{const entry={path:p,basename:p.split('/').at(-1).replace(/\.[^.]+$/,''),extension:p.split('.').at(-1),data};created.set(p,entry);return entry;},
    adapter:{exists:async()=>true,mkdir:async()=>{},write:async(p,t)=>backups.push({p,t}),stat:async p=>images.has(p)?{type:'file',mtime:images.get(p).mtime,size:images.get(p).size}:null,getResourcePath:p=>'app://vault/'+encodeURI(p)}},metadataCache:{getFirstLinkpathDest:(p,base)=>/^https?:/.test(p)?null:{path:p.includes('/')?p:'附件/'+p,extension:p.split('.').at(-1)},getFileCache:f=>({frontmatter:f.path.includes('绘图')?{'excalidraw-plugin':'parsed'}:{}})},plugins:{getPlugin:()=>excalidraw?{}:null}};
  // A view's header actions and content wrapper, as in Obsidian's MarkdownView.
  const actionsEl=document.body.appendChild(document.createElement('div'));actionsEl.className='view-actions';
  const contentEl=document.body.appendChild(document.createElement('div'));contentEl.className='view-content';
  const root=document.createElement('div');root.className=mode==='live'?'markdown-source-view mod-cm6 is-live-preview':'markdown-preview-view markdown-rendered';contentEl.appendChild(root);
  const plugin=new Trader(app,{id:'trader-editor-tools'});let cm;
  const info=new MarkdownView();info.file=file;info.containerEl=root;info.getMode=()=>mode==='live'?'source':'preview';info.actionsEl=actionsEl;info.contentEl=contentEl;info.getState=()=>({source:false});
  await plugin.onload();
  if(mode==='live') {
    const editor={getValue:()=>cm.state.doc.toString(),getCursor:(which='head')=>editor.offsetToPos(which==='from'?cm.state.selection.main.from:which==='to'?cm.state.selection.main.to:cm.state.selection.main.head),posToOffset:p=>cm.state.doc.line(p.line+1).from+p.ch,offsetToPos:p=>{const l=cm.state.doc.lineAt(Math.min(p,cm.state.doc.length));return {line:l.number-1,ch:p-l.from};},getSelection:()=>cm.state.sliceDoc(cm.state.selection.main.from,cm.state.selection.main.to),setSelection:(from,to)=>cm.dispatch({selection:{anchor:editor.posToOffset(from),head:editor.posToOffset(to)}}),focus:()=>cm.focus(),lastLine:()=>cm.state.doc.lines-1,getLine:n=>cm.state.doc.line(n+1).text,transaction:tx=>{const changes=tx.changes.map(c=>({from:editor.posToOffset(c.from),to:editor.posToOffset(c.to),insert:c.text}));const next=cm.state.doc.toString();let nextText=next;for(const c of [...changes].reverse()) nextText=nextText.slice(0,c.from)+c.insert+nextText.slice(c.to);const pos=p=>{const ls=nextText.split('\n');return ls.slice(0,p.line).reduce((s,l)=>s+l.length+1,0)+p.ch;};cm.dispatch({changes,selection:tx.selection?{anchor:pos(tx.selection.from),head:pos(tx.selection.to)}:undefined,annotations:isolateHistory.of('full')});}};
    info.editor=editor;
    cm=new EditorView({parent:root,state:EditorState.create({doc:text,extensions:[editorInfoField.init(()=>info),history(),codeFolding(),widgetField,...plugin.ext,EditorView.lineWrapping]})});
    editor.cm=cm;
  } else {
    root.innerHTML=rendered(text);
    const sections=new WeakMap(),renderSections=[];let offset=0,index=0;
    for(const token of marked.lexer(text)) {
      if(token.type!=='space') {
        const node=root.children[index++];
        // Obsidian's renderer sections: the rendered element and its source offsets.
        if(node)renderSections.push({el:node,start:{offset},end:{offset:offset+token.raw.replace(/\n+$/,'').length}});
        if(node)sections.set(node,{lineStart:text.slice(0,offset).split('\n').length-1,lineEnd:text.slice(0,offset+token.raw.replace(/\n+$/,'').length).split('\n').length-1});
      }
      offset+=token.raw.length;
    }
    const ctx={sourcePath:file.path,getSectionInfo:node=>{
      let current=node;while(current&&current.parentElement!==root&&current!==root)current=current.parentElement;
      const section=sections.get(current);
      return section ? {text:store.get(file.path),...section} : {text:store.get(file.path),lineStart:0,lineEnd:store.get(file.path).split('\n').length-1};
    }};
    for(const fn of plugin.post) fn(root,ctx);
    info.previewMode={containerEl:root,getScroll:()=>0,applyScroll:()=>{},renderer:{sections:renderSections}};
  }
  window.fixture={plugin,app,file,info,root,cm,store,backups,notices,callbacks,images,writes,created,
    setImage:async(path,type='image/png',width=400,height=300)=>{const buffer=await imageBytes(type,width,height);images.set(path,{buffer,type,width,height,mtime:1000,size:buffer.byteLength});},
    touch:path=>{const record=images.get(path);if(record)record.mtime+=5000;},
    setMobile:value=>{Platform.isMobile=!!value;Platform.isDesktop=!value;},
    // Fires the plugin's file-menu handler, as Obsidian does on right click.
    fileMenu:path=>{const menu=new Menu();const handler=callbacks.get('file-menu');if(handler)handler(menu,{path,basename:path.split('/').at(-1).replace(/\.[^.]+$/,''),extension:path.split('.').at(-1)});return menu.items.map(item=>item.title);},
    imageInfo:path=>{const record=images.get(path);return record?{type:record.type,width:record.width,height:record.height,bytes:record.buffer.byteLength}:null;},
    text:()=>mode==='live'?cm.state.doc.toString():store.get(file.path),command:id=>plugin.commands.get(id).editorCallback(info.editor,info),undo:()=>undo(cm),redo:()=>redo(cm),excalidraw:value=>excalidraw=value,
    // Fold a heading's section the way Obsidian does: from the heading line end.
    fold:(a,b)=>cm.dispatch({effects:foldEffect.of({from:cm.state.doc.line(a).to,to:cm.state.doc.line(b).to})}),
    folds:()=>{const out=[];foldedRanges(cm.state).between(0,cm.state.doc.length,(f,t)=>{out.push([cm.state.doc.lineAt(f).number,cm.state.doc.lineAt(t).number]);});return out;}};
  return true;
}
window.setup=setup;window.rendered=rendered;window.formatNote=formatNote;
