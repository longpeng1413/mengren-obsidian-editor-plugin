const {StateField}=require('@codemirror/state');
const editorInfoField=StateField.define({create:()=>null,update:value=>value});
const notices=[];
class Notice {constructor(message){notices.push(message);}}
class Plugin {
  constructor(app,manifest){this.app=app;this.manifest=manifest;this.commands=new Map();this.ext=[];this.post=[];this.cleanup=[];}
  async loadData(){return null;}
  async saveData(data){this.saved=data;}
  registerEvent(){}
  register(fn){this.cleanup.push(fn);}
  registerEditorExtension(ext){this.ext.push(ext);}
  registerMarkdownPostProcessor(fn){this.post.push(fn);}
  addCommand(command){this.commands.set(command.id,command);}
  addSettingTab(tab){this.tab=tab;}
}
class PluginSettingTab {constructor(app,plugin){this.app=app;this.plugin=plugin;this.containerEl=document.createElement('div');}}
class MarkdownView {
  addAction(icon,title,run){const el=document.createElement('button');el.className='view-action';el.dataset.icon=icon;el.setAttribute('aria-label',title);el.addEventListener('click',run);(this.actionsEl||document.body).appendChild(el);return el;}
}
// Menus record their items on window.lastMenu so tests can pick one.
class Menu {
  constructor(){this.items=[];}
  addItem(fn){const item={title:'',checked:false,disabled:false,run:null};const api={setTitle:t=>{item.title=t;return api;},setIcon:()=>api,setChecked:c=>{item.checked=!!c;return api;},setDisabled:d=>{item.disabled=!!d;return api;},onClick:f=>{item.run=f;return api;}};fn(api);this.items.push(item);return this;}
  addSeparator(){return this;}
  showAtPosition(){window.lastMenu=this;return this;}
}
const setIcon=(el,icon)=>{el.dataset.icon=icon;};
// Scopes and their key handling, as Obsidian's Modal gives them: the topmost
// open modal receives the key first and can stop Obsidian's own commands.
class Scope {
  constructor(parent){this.parent=parent||null;this.keys=[];}
  register(modifiers,key,func){const entry={modifiers:(modifiers||[]).map(m=>String(m).toLowerCase()),key:String(key).toLowerCase(),func};this.keys.push(entry);return entry;}
  unregister(entry){const index=this.keys.indexOf(entry);if(index>=0)this.keys.splice(index,1);return this;}
}
const openModals=[];
const modifiersMatch=(modifiers,event)=>{
  const want=new Set(modifiers);
  const ctrl=!!(event.ctrlKey||event.metaKey);
  if(want.has('mod')||want.has('ctrl')||want.has('meta')){ if(!ctrl) return false; }
  else if(ctrl) return false;
  if(want.has('shift')!==!!event.shiftKey) return false;
  if(want.has('alt')!==!!event.altKey) return false;
  return true;
};
// Capture phase, like Obsidian's keymap: the scope therefore sees the key
// before a modal's own listener can.
document.addEventListener('keydown',event=>{
  const modal=openModals[openModals.length-1];
  if(!modal)return;
  const key=String(event.key||'').toLowerCase();
  for(const entry of [...modal.scope.keys].reverse()){
    if(entry.key!==key||!modifiersMatch(entry.modifiers,event))continue;
    if(entry.func(event)===false){event.preventDefault();event.stopPropagation();return;}
  }
},true);
// Network goes through window.requestUrlMock, which each test scripts.
const requestUrl=options=>window.requestUrlMock ? window.requestUrlMock(options) : Promise.reject(new Error('offline'));
class Modal {
  constructor(app){this.app=app;this.scope=new Scope();this.modalEl=document.createElement('div');this.modalEl.className='modal';this.titleEl=document.createElement('div');this.titleEl.className='modal-title';this.contentEl=document.createElement('div');this.contentEl.className='modal-content';this.modalEl.append(this.titleEl,this.contentEl);}
  // Obsidian exposes doc as a getter; assigning to it throws.
  get doc(){return document;}
  open(){document.body.appendChild(this.modalEl);openModals.push(this);this.onOpen();}
  close(){const index=openModals.indexOf(this);if(index>=0)openModals.splice(index,1);this.onClose?.();this.modalEl.remove();}
}
const Platform={isMobile:false,isDesktop:true,isPhone:false,isTablet:false};
class Setting {
  constructor(el){this.settingEl=el.createDiv({cls:'setting-item'});this.info=this.settingEl.createDiv();this.controlEl=this.settingEl.createDiv();}
  setName(name){this.info.createDiv({text:name});return this;}
  setDesc(desc){this.info.createDiv({text:desc,cls:'tet-muted'});return this;}
  setHeading(){this.settingEl.classList.add('setting-item-heading');return this;}
  setDisabled(disabled){this.settingEl.classList.toggle('is-disabled',disabled);for(const input of this.controlEl.querySelectorAll('input,button,select'))input.disabled=disabled;return this;}
  make(tag,type){const inputEl=document.createElement(tag);if(type)inputEl.type=type;this.controlEl.appendChild(inputEl);const c={inputEl};for(const method of ['setValue','setButtonText','setTooltip','setIcon','setPlaceholder','setLimits','setDynamicTooltip','setCta','setWarning','setDisabled']) c[method]=(...args)=>{
    if(method==='setValue'){inputEl.value=String(args[0]);if(type==='checkbox')inputEl.checked=args[0];}
    if(method==='setButtonText')inputEl.textContent=args[0];
    if(method==='setDisabled')inputEl.disabled=args[0];
    if(method==='setLimits'){inputEl.min=args[0];inputEl.max=args[1];inputEl.step=args[2];}
    return c;
  };
  c.onClick=fn=>{inputEl.addEventListener('click',fn);return c;};
  c.onChange=fn=>{inputEl.addEventListener(type==='checkbox'?'change':'input',()=>fn(type==='checkbox'?inputEl.checked:type==='range'?Number(inputEl.value):inputEl.value));return c;};return c;}
  addButton(fn){fn(this.make('button'));return this;}
  addExtraButton(fn){fn(this.make('button'));return this;}
  addText(fn){fn(this.make('input','text'));return this;}
  addColorPicker(fn){const c=this.make('input','color');c.colorPickerEl=c.inputEl;delete c.inputEl;fn(c);return this;}
  addToggle(fn){fn(this.make('input','checkbox'));return this;}
  addSlider(fn){fn(this.make('input','range'));return this;}
  addDropdown(fn){const c=this.make('select');c.addOption=(value,label)=>{const o=document.createElement('option');o.value=value;o.textContent=label;c.inputEl.appendChild(o);return c;};c.onChange=f=>{c.inputEl.addEventListener('change',()=>f(c.inputEl.value));return c;};fn(c);return this;}
}
const normalizePath=p=>p.replace(/\\/g,'/').replace(/\/{2,}/g,'/');
class Component {load(){this.loaded=true;}unload(){this.loaded=false;window.unloadedComponents=(window.unloadedComponents||0)+1;}addChild(c){return c;}register(){}}
// Rendering like Reading view: marked stands in for Obsidian's renderer.
const MarkdownRenderer={render:async(app,markdown,el)=>{el.innerHTML=require('marked').marked.parse(markdown);}};
module.exports={Component,MarkdownRenderer,Plugin,PluginSettingTab,Setting,Modal,Notice,MarkdownView,Menu,Scope,Platform,setIcon,requestUrl,editorInfoField,normalizePath,notices};
