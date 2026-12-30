import { Plugin, PluginSettingTab, Setting, Modal, Menu, Notice, MarkdownView, Platform, editorInfoField, requestUrl, setIcon, normalizePath } from 'obsidian';
import { docModelField, formatNote, scanImages, imageDimensions, isImageTarget, isExcalidraw, cleanTarget } from './doc-model.mjs';
import { captureSelection, commitStyle, textStyleExtension, HEX } from './text-style.mjs';
import { layoutExtension, applyLayout, decorateTabKnowledge, refreshTabKnowledge, decorateExtraBlankLines, refreshExtraBlankLines, decorateSingleEnterGaps, refreshSingleEnterGaps } from './layout.mjs';
import { EDIT_COMMANDS } from './edit-commands.mjs';
import { createImageTools } from './image-tools.mjs'; import { DEFAULT_PREFS as IMAGE_EDIT_PREFS, sanitizePrefs } from './image-editor.mjs';
import { blockDragExtension } from './block-drag.mjs'; import { createSpeechReader, speechExtension, pruneProgress, RATES, ENGINES, HIGHLIGHTS } from './speech.mjs';
const { ImageResizeManager, ImageEditManager } = createImageTools({ Modal, Notice, MarkdownView, Platform, editorInfoField, normalizePath });
const SpeechReader = createSpeechReader({ MarkdownView, Menu, Notice, requestUrl, setIcon }); const DEFAULTS = {
  layoutVersion: 2, layoutEnabled: true, lineHeight: 1.62, blockPadding: 0.45,
  headingH1: 0.95, headingH2: 0.82, headingH3: 0.70, headingH4: 0.58,
  listIndent: 1.8, mediaFollowsBody: true, imagePadding: 0.45, tablePadding: 0.45,
  splitProseLines: true, looseLists: true, splitIndentedListParagraphs: true, tabKnowledgeLines: true, preserveExtraBlankLines: true, smartParagraphEnter: true, singleEnterBlockGap: true,
  blockDrag: true, touchSelectWhileTyping: false, backupEnabled: true, imageResize: true, readingResize: true, freeResize: false, maxImageWidth: 4096,
  imageEdit: true, imageEditPrefs: { ...IMAGE_EDIT_PREFS },
  speechRemember: true, speechRate: 1, speechVoice: '', speechEngine: 'auto', speechHighlight: 'yellow', speechProgress: {},
  colors: [
    { name: '风险红', text: '#d64545', background: '#ffd9dc' }, { name: '重点橙', text: '#cb6c13', background: '#ffe1bd' },
    { name: '概念蓝', text: '#367bd6', background: '#d8eaff' }, { name: '确认绿', text: '#278653', background: '#d7f3df' },
    { name: '提示紫', text: '#8e5ad7', background: '#ebddff' }, { name: '补充灰', text: '#7a7f87', background: '#e4e6e9' },
  ], }; const SLIDERS = [
  ['正文内部行距（倍）', 'lineHeight', 1, 2.4, 0.01], ['正文 / 顶层列表每侧留白（em）', 'blockPadding', 0, 2, 0.01],
  ['H1 上下每侧留白（em）', 'headingH1', 0, 3, 0.01], ['H2 上下每侧留白（em）', 'headingH2', 0, 3, 0.01],
  ['H3 上下每侧留白（em）', 'headingH3', 0, 3, 0.01], ['H4–H6 上下每侧留白（em）', 'headingH4', 0, 3, 0.01],
  ['列表缩进（em）', 'listIndent', 1, 4, 0.1],
]; const EXTRA_NUMS = [['imagePadding', 0, 3], ['tablePadding', 0, 3], ['maxImageWidth', 100, 8192]]; function loadValidated(saved) {
  const result = JSON.parse(JSON.stringify(DEFAULTS)); if (!saved || typeof saved !== 'object') return result;
  for (const [k, v] of Object.entries(result)) if (typeof v === 'boolean' && typeof saved[k] === 'boolean') result[k] = saved[k];
  for (const [, k, min, max] of [...SLIDERS, ...EXTRA_NUMS.map(([k, min, max]) => ['', k, min, max])]) {
    if ((k === 'maxImageWidth' || saved.layoutVersion === 2) && typeof saved[k] === 'number' && Number.isFinite(saved[k])) result[k] = Math.max(min, Math.min(max, saved[k])); }
  if (Array.isArray(saved.colors)) { const colors = saved.colors.slice(0, 12).filter(c => c && HEX.test(c.text) && HEX.test(c.background)).map((c,
      i) => ({ name: String(c.name || `颜色 ${i + 1}`).slice(0, 40), text: c.text, background: c.background })); if (colors.length) result.colors = colors; }
  result.imageEditPrefs = sanitizePrefs(saved.imageEditPrefs, IMAGE_EDIT_PREFS); if (RATES.includes(saved.speechRate)) result.speechRate = saved.speechRate;
  if (typeof saved.speechVoice === 'string') result.speechVoice = saved.speechVoice.slice(0, 200);
  if (Object.prototype.hasOwnProperty.call(ENGINES, saved.speechEngine)) result.speechEngine = saved.speechEngine;
  if (Object.prototype.hasOwnProperty.call(HIGHLIGHTS, saved.speechHighlight)) result.speechHighlight = saved.speechHighlight;
  result.speechProgress = pruneProgress(saved.speechProgress); return result; } const notifyError = err => new Notice(err.message || String(err), 7000);
function openModal(app, title, render, cls = 'tet-modal') { const m = new class extends Modal {
    onOpen() { this.contentEl.classList.add(cls); this.titleEl.setText(title); render(this.contentEl, () => this.close()); } onClose() { this.contentEl.empty(); } }(app);
  m.open(); return m; } function openPalette(plugin, snapshot, kind) { openModal(plugin.app, kind === 'color' ? '选择文字颜色' : '选择背景高亮', (el, close) => {
    el.createEl('p', { text: '点击颜色应用到打开面板前选中的文字。', cls: 'tet-muted' }); const grid = el.createDiv({ cls: 'tet-palette' }); for (const c of plugin.settings.colors) {
      const val = kind === 'color' ? c.text : c.background, btn = grid.createEl('button', { cls: 'tet-swatch' });
      btn.createSpan({ cls: 'tet-dot' }).style.backgroundColor = val; btn.createSpan({ text: c.name }); btn.title = val;
      btn.addEventListener('click', () => { try { commitStyle(snapshot, kind, val); close(); } catch (e) { notifyError(e); } }); } }); }
function openFormatPreview(plugin, editor, info) { const original = editor.getValue(), result = formatNote(original, plugin.settings), filePath = info.file?.path;
  openModal(plugin.app, '格式化当前笔记 · 预览', (el, close) => { el.createEl('p', { text: `将插入 ${result.inserted} 个空行；保护 ${result.protectedLines} 行特殊结构。不会修改文字、图片链接或尺寸。` });
    el.createEl('p', { text: plugin.settings.splitProseLines ? '当前模式：把连续普通正文的物理换行分成独立段落。若原笔记用换行手工折行，请关闭设置中的“逐行分段”后再运行。' : '当前模式：保留正文手工换行，只分隔标题、图片、列表和表格。', cls: 'tet-muted' });
    const cols = el.createDiv({ cls: 'tet-format-preview' }); for (const [label, value] of [['原文', original], ['格式化后', result.text]]) {
      const col = cols.createDiv(); col.createEl('h3', { text: label });
      const area = col.createEl('textarea'); area.value = value; area.readOnly = true; area.setAttribute('aria-label', label); }
    new Setting(el).setName('确认执行').setDesc(plugin.settings.backupEnabled ? '默认先保存原文备份，再以一次编辑替换全文；可 Ctrl+Z 撤销。' : '原文备份已关闭；可 Ctrl+Z 撤销。')
      .addButton(b => b.setButtonText('取消').onClick(close))
      .addButton(b => b.setButtonText('应用格式化').setCta().setDisabled(result.inserted === 0).onClick(async () => { b.setDisabled(true); try {
          if (editor.getValue() !== original || info.file?.path !== filePath) throw new Error('预览期间笔记已变化，请重新运行格式化'); await plugin.backup(info.file, original, 'format');
          if (editor.getValue() !== original || info.file?.path !== filePath) throw new Error('笔记已变化，未执行格式化'); const last = editor.lastLine();
          editor.transaction({ changes: [{ from: { line: 0, ch: 0 }, to: { line: last, ch: editor.getLine(last).length }, text: result.text }] });
          close(); new Notice(`已插入 ${result.inserted} 个空行，可 Ctrl+Z 撤销`); } catch (e) { notifyError(e); b.setDisabled(false); } })); }); } function openSizeModal(plugin, source) {
  openModal(plugin.app, '设置图片尺寸', (el, close) => { el.createEl('p', { text: source.token.target, cls: 'tet-muted' });
    const cur = imageDimensions(source.token); let width = String(cur?.width ?? 320), height = cur?.height == null ? '' : String(cur.height);
    new Setting(el).setName('宽度（px）').addText(t => t.setValue(width).onChange(v => { width = v; }));
    new Setting(el).setName('高度（px）').setDesc('留空则保持原比例；输入高度则保存宽×高。').addText(t => t.setValue(height).onChange(v => { height = v; }));
    new Setting(el).addButton(b => b.setButtonText('保存到笔记').setCta().onClick(async () => {
      try { await plugin.images.commit(source, Number(width), height.trim() ? Number(height) : null); close(); } catch (e) { notifyError(e); } })); }); }
function openSpeechDiagnostics(plugin) { openModal(plugin.app, '听书诊断信息', el => { el.createEl('p', { text: '请在正在朗读时打开本窗口并截图发给开发者。这里的信息只显示在本机，不会发送到任何地方。', cls: 'tet-muted' });
    const table = el.createEl('table', { cls: 'tet-diagnostics' });
    for (const [k, v] of plugin.speech.diagnostics()) { const tr = table.createEl('tr'); tr.createEl('th', { text: k }); tr.createEl('td', { text: v }); } }); }
class TraderSettings extends PluginSettingTab { constructor(app, plugin) { super(app, plugin); this.plugin = plugin; } display() {
    const p = this.plugin, s = p.settings, el = this.containerEl; el.empty();
    el.createEl('p', { text: '格式化只在主动运行命令并确认预览后修改笔记。内置仿 wolai 快捷键：正文/标题（Ctrl/Cmd+Alt+0–6）、无序/有序/待办列表（Ctrl/Cmd+Shift+8、Ctrl/Cmd+Shift+7、Ctrl/Cmd+Shift+9）、引用、提示框、代码块、分割线、表格、行内代码、删除线及选中文本浮动样式条。', cls: 'tet-muted' });
    const toggle = (name, desc, key) => new Setting(el).setName(name).setDesc(desc).addToggle(t => t.setValue(s[key]).onChange(async v => { s[key] = v; await p.saveSettings(); }));
    const slider = (name, key, min, max, step = 1) => new Setting(el).setName(name).addSlider(t => t.setLimits(min, max,
      step).setValue(s[key]).setDynamicTooltip().onChange(async v => { s[key] = v; await p.saveSettings(); })); new Setting(el).setName('段落与排版').setHeading();
    for (const [n, d, k] of [
      ['启用统一排版', '影响 Live Preview、阅读模式和 PDF；不改写笔记源码。', 'layoutEnabled'],
      ['正文按 Enter 自动空行分段', '普通正文按 Enter 自动新开标准段落块（Shift+Enter 块内换行，新段首 Backspace 一步退回）；不影响列表、引用、代码、表格与输入法选词。', 'smartParagraphEnter'],
      ['单回车正文行按独立块间距显示', '旧笔记或粘贴内容的单回车正文、列表续行与引用块也按独立块间距显示（支持 Live Preview、阅读模式与 PDF），不改写笔记源码；自动折行与行尾硬换行保持紧凑行距。', 'singleEnterBlockGap'],
    ]) toggle(n, d, k); for (const item of SLIDERS) slider(...item); new Setting(el).setName('表格、图片间距跟随正文')
      .setDesc('代码块、引用、提示框、表格、图片外侧留半份正文空白。关闭后可单独设置图片与表格留白。')
      .addToggle(t => t.setValue(s.mediaFollowsBody).onChange(async v => { s.mediaFollowsBody = v; await p.saveSettings(); this.display(); }));
    slider('图片上下每侧留白（em）', 'imagePadding', 0, 3, 0.01).setDisabled(s.mediaFollowsBody); slider('表格上下每侧留白（em）', 'tablePadding', 0, 3, 0.01).setDisabled(s.mediaFollowsBody);
    new Setting(el).setName('恢复已验证 wolai 基准')
      .setDesc('正文行距 1.62；正文和顶层列表每侧 0.45em；标题上下对称。不会修改笔记。')
      .addButton(b => b.setButtonText('恢复基准').onClick(async () => { for (const k of ['layoutVersion', 'mediaFollowsBody', 'imagePadding', 'tablePadding',
          ...SLIDERS.map(x => x[1])]) s[k] = DEFAULTS[k]; await p.saveSettings(); this.display(); })); for (const [n, d, k] of [
      ['格式化：逐行分段', '普通正文物理换行独立成段；顶层列表后未缩进正文独立成段。', 'splitProseLines'],
      ['格式化：分隔顶层列表项', '为顶层兄弟列表项增加空行；嵌套列表内容保持原样。', 'looseLists'],
      ['格式化：分隔列表内缩进正文', '为列表项后的普通缩进正文补空行，保留原缩进。', 'splitIndentedListParagraphs'],
      ['保留连续空行的额外留白', '每多一个普通空行额外保留一行高度（代码与引用内除外）。', 'preserveExtraBlankLines'],
      ['Tab 缩进按知识行显示', '独立 Tab 缩进块按知识行整块灰底显示；若 Tab 表示程序代码请关闭。', 'tabKnowledgeLines'],
      ['保存原文备份', '格式化或阅读模式图片写回前保存原文到 backups 目录。', 'backupEnabled'],
    ]) toggle(n, d, k); new Setting(el).setName('备份位置').setDesc(`${p.app.vault.configDir}/plugins/${p.manifest.id}/backups/`); new Setting(el).setName('拖动移动块').setHeading();
    toggle('启用拖动移动块', '编辑模式左列六点把手拖动块（手机长按 300ms 浮起拖动，原地松手弹菜单）。', 'blockDrag'); toggle('手机上正在打字时长按选字', '开启后打字时长按保持选字；默认关闭：长按一律拖动。', 'touchSelectWhileTyping');
    new Setting(el).setName('图片拖拽缩放与编辑').setHeading(); toggle('启用图片拖拽', '点击图片四角缩放（Alt 自由宽高）；选中后可按 Del/Backspace 删除、Enter 换行。', 'imageResize');
    toggle('允许阅读模式调整', '阅读模式调整也会写回 Markdown，并在无编辑窗格时先备份。', 'readingResize'); toggle('默认自由宽高', '开启后直接拖动保存宽×高；关闭时按 Alt 临时自由调整。', 'freeResize');
    slider('拖拽最大宽度（px）', 'maxImageWidth', 100, 8192, 10); toggle('启用图片编辑', '支持裁剪、镜像、画笔、箭头、图形、文字、橡皮、复制、另存；保存直接覆盖原图不留备份。', 'imageEdit'); new Setting(el).setName('Excalidraw 检测')
      .setDesc(p.excalidrawAvailable() ? '已检测到启用的 Excalidraw；使用原生嵌入尺寸语法。' : '未检测到启用的 Excalidraw。'); this.speechSettings(el); new Setting(el).setName('常用颜色').setHeading();
    s.colors.forEach((c, idx) => { const pick = (lbl, key) => t => { t.colorPickerEl.setAttribute('aria-label', lbl); t.colorPickerEl.title = lbl;
        t.setValue(c[key]).onChange(async v => { c[key] = v; await p.saveSettings(); }); }; new Setting(el).setName(`槽位 ${idx + 1}`)
        .addText(t => t.setValue(c.name).onChange(async v => { c.name = v.trim().slice(0, 40) || `颜色 ${idx + 1}`; await p.saveSettings(); }))
        .addColorPicker(pick('文字颜色', 'text')).addColorPicker(pick('背景色', 'background'))
        .addExtraButton(b => b.setIcon('trash-2').setTooltip('删除颜色').onClick(async () => { if (s.colors.length === 1) return new Notice('请至少保留一个颜色');
          s.colors.splice(idx, 1); await p.saveSettings(); this.display(); })); }); new Setting(el).setName('添加颜色').addButton(b => b.setButtonText('添加')
      .setDisabled(s.colors.length >= 12).onClick(async () => { s.colors.push({ name: `颜色 ${s.colors.length + 1}`, text: '#367bd6', background: '#d8eaff' });
        await p.saveSettings(); this.display(); })); new Setting(el).setName('恢复默认配色').addButton(b => b.setButtonText('恢复').onClick(async () => {
      s.colors = JSON.parse(JSON.stringify(DEFAULTS.colors)); await p.saveSettings(); this.display(); })); } speechSettings(el) {
    const p = this.plugin, s = p.settings, speech = p.speech, sys = speech.available(); new Setting(el).setName('听书').setHeading();
    new Setting(el).setName('朗读来源').setDesc(`系统声音离线免费${sys ? '' : '（当前设备不提供）'}；百度朗读需联网。`)
      .addDropdown(d => { for (const [k, l] of Object.entries(ENGINES)) d.addOption(k, l); d.setValue(s.speechEngine).onChange(async v => { await speech.setEngine(v); this.display();
        }); }); if (sys && speech.engine() === 'system') { const voices = speech.synth.getVoices(), zh = voices.filter(v => /^zh/i.test(v.lang)), shown = zh.length ? zh : voices;
      if (!voices.length && !this.waitedForVoices) { this.waitedForVoices = true; void speech.voices().then(l => { if (l.length) this.display(); }); }
      new Setting(el).setName('系统声音').addDropdown(d => { d.addOption('', '自动（优先中文）'); for (const v of shown) d.addOption(v.name, v.name);
        if (s.speechVoice && !shown.some(v => v.name === s.speechVoice)) d.addOption(s.speechVoice, `${s.speechVoice}（当前设备没有）`);
        d.setValue(s.speechVoice).onChange(v => void speech.setVoice(v)); }); }
    new Setting(el).setName('语速').addDropdown(d => { for (const r of RATES) d.addOption(String(r), `${r}×`);
      d.setValue(String(s.speechRate)).onChange(v => void speech.setRate(Number(v))); }).addButton(b => b.setButtonText('试听').onClick(() => void speech.preview()));
    new Setting(el).setName('朗读高亮颜色').addDropdown(d => { for (const [k, [l]] of Object.entries(HIGHLIGHTS)) d.addOption(k, l);
      d.setValue(s.speechHighlight).onChange(async v => { s.speechHighlight = v; await p.saveSettings(); }); });
    new Setting(el).setName('记住每篇笔记读到的位置').addToggle(t => t.setValue(s.speechRemember).onChange(async v => { s.speechRemember = v; await p.saveData(s); }));
    const count = Object.keys(s.speechProgress).length; new Setting(el).setName('朗读位置记录')
      .setDesc(`已记住 ${count} 篇笔记的位置。最多保留 200 篇、180 天，更旧的自动删除；笔记改名或删除时同步更新。`)
      .addButton(b => b.setButtonText('清除记录').setDisabled(!count).onClick(async () => { await speech.clearProgress(); this.display(); })); } }
const STYLE_OPS = [['color', '文字颜色…', 'palette'], ['highlight', '背景高亮…', 'highlighter'], ['underline', '切换下划线', 'underline'], ['clear-color', '清除文字颜色', 'eraser'], ['clear-highlight',
  '清除背景高亮', 'eraser'], ['clear-underline', '清除下划线', 'eraser'], ['clear', '清除全部插件样式（保留 Markdown）', 'eraser']]; export default class TraderEditorTools extends Plugin {
  async onload() { this.settings = loadValidated(await this.loadData()); this.cmViews = new Set(); this.documents = new Set();
    this.images = new ImageResizeManager(this); this.imageEdit = new ImageEditManager(this); this.speech = new SpeechReader(this);
    this.bindDocument(this.app.workspace.containerEl.ownerDocument); this.app.workspace.iterateAllLeaves(leaf => this.bindDocument(leaf.view.containerEl.ownerDocument));
    this.registerEvent(this.app.workspace.on('window-open', (_, w) => this.bindDocument(w.document)));
    this.registerEvent(this.app.workspace.on('window-close', (_, w) => { this.documents.delete(w.document); this.images.unbind(w.document); }));
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.images.close()));
    this.registerEvent(this.app.workspace.on('file-open', () => { this.images.resolveId++; this.images.close(); this.speech.check(); }));
    this.registerEditorExtension([docModelField, ...layoutExtension(this), ...textStyleExtension(this, editorInfoField), ...speechExtension(), blockDragExtension(this)]);
    this.app.workspace.onLayoutReady(() => this.speech.attachAll());
    this.registerEvent(this.app.workspace.on('layout-change', () => { this.speech.attachAll(); this.speech.check(); }));
    this.registerEvent(this.app.vault.on('rename', (f, old) => this.speech.renameProgress(f, old)));
    this.registerEvent(this.app.vault.on('delete', f => this.speech.deleteProgress(f)));
    const listen = how => checking => { const v = this.app.workspace.getActiveViewOfType(MarkdownView); if (!v) return false;
      if (!checking) { if (how === 'toggle') this.speech.toggleFor(v); else void this.speech.start(v, how); } return true; };
    this.addCommand({ id: 'read-aloud', name: '听书：朗读 / 暂停当前笔记', checkCallback: listen('toggle') });
    this.addCommand({ id: 'read-aloud-from-start', name: '听书：从头朗读当前笔记', checkCallback: listen('start') });
    this.addCommand({ id: 'read-aloud-diagnostics', name: '听书：显示诊断信息', callback: () => openSpeechDiagnostics(this) });
    this.addCommand({ id: 'read-aloud-stop', name: '听书：停止朗读', checkCallback: c => { if (!this.speech.session) return false; if (!c) this.speech.stop(); return true; } });
    this.registerMarkdownPostProcessor((el, ctx) => { this.images.annotate(el, ctx); decorateTabKnowledge(el, ctx, this.settings); decorateExtraBlankLines(el, ctx, this.settings); decorateSingleEnterGaps(el, ctx, this.settings); });
    this.addSettingTab(new TraderSettings(this.app, this));
    const runEditorCommand = (ed, cmd) => {
      const text = ed.getValue(), res = cmd.run(text, ed.posToOffset(ed.getCursor('from')), ed.posToOffset(ed.getCursor('to'))); if (res.text === text) return;
      if (ed.cm) ed.cm.dispatch({ changes: res.changes, selection: { anchor: res.selectFrom, head: res.selectTo }, scrollIntoView: true, userEvent: cmd.userEvent || 'input.block' }); else {
        const pos = o => { const ps = res.text.slice(0, o).split('\n'); return { line: ps.length - 1, ch: ps.at(-1).length }; }; ed.transaction({
          changes: res.changes.map(c => ({ from: ed.offsetToPos(c.from), to: ed.offsetToPos(c.to), text: c.insert })),
          selection: { from: pos(res.selectFrom), to: pos(res.selectTo) }, }); } };
    for (const cmd of EDIT_COMMANDS) this.addCommand({ id: cmd.id, name: cmd.name, hotkeys: cmd.hotkeys, editorCallback: ed => runEditorCommand(ed, cmd) });
    this.addCommand({ id: 'format-note', name: '格式化当前笔记（预览 / 备份）', editorCallback: (ed, info) => { if (!info.file) return new Notice('请先保存笔记');
      const fm = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(ed.getValue().slice(0, 8192));
      if (/\.excalidraw(?:\.md)?$/i.test(info.file.path) || (fm && /^excalidraw-plugin[ \t]*:/m.test(fm[1]))) return new Notice('不格式化 Excalidraw 绘图文件，请在普通 Markdown 笔记中使用');
      openFormatPreview(this, ed, info); } }); const imgCtx = (ed, info) => {
      const text = ed.getValue(), pos = ed.posToOffset(ed.getCursor()), tokens = this.imageTokens(text, info.file?.path || '').filter(t => pos >= t.start && pos <= t.end);
      if (tokens.length !== 1) throw new Error('请把光标放到图片的 Markdown 语法内部（可切换源码模式定位）');
      const token = tokens[0], res = this.app.metadataCache.getFirstLinkpathDest(cleanTarget(token.target), info.file?.path || '');
      return { file: info.file, editor: ed, info, text, token, resolvedPath: res?.path, notePath: info.file?.path || '', hitDoc: ed.cm?.dom?.ownerDocument }; };
    this.addCommand({ id: 'set-image-size', name: '设置光标处图片尺寸', editorCallback: (ed, info) => { try { openSizeModal(this, imgCtx(ed, info)); } catch (e) { notifyError(e); } } });
    this.addCommand({ id: 'edit-image', name: '编辑光标处图片（裁剪 / 标注 / 复制）', editorCallback: (ed, info) => { try { const s = imgCtx(ed, info); void this.imageEdit.openFromSource(s, s.hitDoc);
      } catch (e) { notifyError(e); } } }); this.registerEvent(this.app.workspace.on('file-menu', (menu, file) => { if (file && !file.children && ['png', 'jpeg', 'jpg',
        'webp'].includes(String(file.extension || '').toLowerCase())) menu.addItem(i => i.setTitle('猛人编辑：编辑图片').setIcon('pencil').onClick(() => void this.imageEdit.openFile(file)));
    })); const style = (kind, ed, info, val) => { try { const snap = captureSelection(ed, info.file); snap.info = info;
      if ((kind === 'color' || kind === 'highlight') && !val) openPalette(this, snap, kind); else commitStyle(snap, kind, val); } catch (e) { notifyError(e); } };
    for (const [k, l] of STYLE_OPS) this.addCommand({ id: 'style-' + k, name: k === 'color' || k === 'highlight' ? '设置' + l : l, editorCallback: (ed, info) => style(k, ed, info) });
    for (let i = 0; i < 9; i++) for (const [k, l] of [['color', '文字颜色'], ['highlight', '背景高亮']]) {
      this.addCommand({ id: `${k}-slot-${i + 1}`, name: `${l}：槽位 ${i + 1}`, editorCallback: (ed, info) => { const c = this.settings.colors[i]; if (!c) return new Notice('此颜色槽位尚未设置');
        style(k, ed, info, k === 'color' ? c.text : c.background); } }); } this.registerEvent(this.app.workspace.on('editor-menu', (menu, ed, info) => {
      if (!ed.getSelection()) return; let snap; try { snap = captureSelection(ed, info.file); snap.info = info; } catch { return; } menu.addSeparator(); for (const [k, l,
        icon] of STYLE_OPS) menu.addItem(i => i.setTitle('猛人编辑：' + l).setIcon(icon).onClick(() => { try { if (k === 'color' || k === 'highlight') openPalette(this, snap, k);
        else commitStyle(snap, k); } catch (e) { notifyError(e); } })); })); }
  bindDocument(doc) { this.documents.add(doc); applyLayout(doc, this.settings); this.images.bind(doc); }
  async saveSettings() { await this.saveData(this.settings); for (const doc of this.documents) { applyLayout(doc, this.settings); refreshTabKnowledge(doc, this.settings);
    refreshExtraBlankLines(doc, this.settings); refreshSingleEnterGaps(doc, this.settings); } for (const v of this.cmViews) v.dispatch({}); }
  openSettings() { try { this.app.setting.open(); this.app.setting.openTabById(this.manifest.id); } catch { new Notice('请在设置的第三方插件列表里打开本插件的设置，调整听书选项'); } }
  excalidrawAvailable() { try { return !!this.app.plugins?.getPlugin?.('obsidian-excalidraw-plugin'); } catch { return false; } } imageTokens(text, notePath) {
    return scanImages(text).map(t => { const f = this.app.metadataCache.getFirstLinkpathDest(cleanTarget(t.target), notePath),
      fm = f ? this.app.metadataCache.getFileCache(f)?.frontmatter : null; if (fm && Object.prototype.hasOwnProperty.call(fm, 'excalidraw-plugin')) t.isDrawing = true; return t;
      }).filter(t => isImageTarget(t.target) || isExcalidraw(t)); } async backup(file, text, reason) { if (!this.settings.backupEnabled || !file) return;
    const folder = normalizePath(`${this.app.vault.configDir}/plugins/${this.manifest.id}/backups`), adapter = this.app.vault.adapter;
    if (!(await adapter.exists(folder))) { try { await adapter.mkdir(folder); } catch (e) { if (!(await adapter.exists(folder))) throw e; } }
    const stamp = `${file.basename.replace(/[\\/:*?"<>|]/g, '_')}-${new Date().toISOString().replace(/[:.]/g, '-')}-${reason}`;
    await adapter.write(normalizePath(`${folder}/${stamp}-${Math.random().toString(36).slice(2, 7)}.md`), text); } onunload() {
    this.images?.destroy(); this.imageEdit?.destroy(); this.speech?.destroy();
    for (const doc of this.documents || []) { refreshTabKnowledge(doc, null); refreshExtraBlankLines(doc, null); refreshSingleEnterGaps(doc, null); doc.body.classList.remove('tet-enabled', 'tet-single-enter-gap');
      doc.getElementById('tet-layout-vars')?.remove(); } this.cmViews?.clear(); } }
