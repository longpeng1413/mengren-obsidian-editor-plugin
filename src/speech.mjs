import { StateEffect, StateField } from '@codemirror/state'; import { Decoration, EditorView } from '@codemirror/view';
import { HR, isTableRule, linesOf } from './doc-model.mjs'; const ENDERS = /[。！？!?；;…]/, CLOSERS = /[”’」』）)】》〉"'\]]/, SOFT_BREAKS = /[，,、：:—]/, SPEAKABLE = /[\p{L}\p{N}]/u;
const MAX_SENTENCE = 80, URL_RE = /^(?:https?:\/\/|www\.)[\x21-\x7e]+/, TAG_RE = /^<\/?[A-Za-z][^<>\n]*>/, PLAIN_FENCE = /^(?:|text|txt|plain|plaintext|md|markdown)$/i,
  BOX_DRAWING = /[─-▟]/; const TIME_PART = '(?:\\d{1,2}:)?\\d{1,2}:\\d{2}(?:[.,]\\d+)?';
const TIMESTAMP = new RegExp('^\\s*' + TIME_PART + '(?:\\s*[-–—~～至到]\\s*' + TIME_PART + ')?\\s*$'); function speechSegments(source, { start = 0, end = source.length } = {}) {
  const out = [], state = { comment: null }, lines = linesOf(source); let chars = [];
  const emit = (ch, idx) => { if (idx >= start && idx < end) chars.push([ch, idx]); }, flush = () => { if (chars.length) out.push(...split(chars)); chars = []; };
  let fence = null, math = false, fm = /^\uFEFF?---\s*$/.test(lines[0].text); for (let n = 0; n < lines.length; n++) {
    const { start: from, text } = lines[n], to = from + text.length, body = text.replace(/^(?:\s*>\s?)+/, '');
    if (fm) { if (n > 0 && /^(?:---|\.\.\.)\s*$/.test(text)) fm = false; continue; } if (state.comment) { inline(source, from, to, state, emit, false); flush(); continue; }
    if (fence) { if (new RegExp('^\\s*' + fence.mark[0] + '{' + fence.mark.length + ',}\\s*$').test(body)) { fence = null; continue;
      } if (fence.read) { for (let k = from + (text.length - body.length); k < to; k++) if (!BOX_DRAWING.test(source[k])) emit(source[k], k); flush(); } continue; }
    const open = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/.exec(body); if (open) { fence = { mark: open[1], read: PLAIN_FENCE.test(open[2]) }; continue; }
    if (math) { if (/\$\$\s*$/.test(body)) math = false; continue; } if (/^\s*\$\$/.test(body)) { if (!/^\s*\$\$.*\$\$\s*$/.test(body)) math = true; continue; }
    if (HR.test(body) || isTableRule(body)) { flush(); continue; }
    let i = from + (text.length - body.length) + /^(?:\s*(?:#{1,6}\s+|(?:[-+*]|\d+[.)])\s+(?:\[.\]\s+)?)|\s*)/.exec(body)[0].length;
    const callout = /^\[![^\]]+\][+-]?\s*/.exec(source.slice(i, to)); if (callout) i += callout[0].length; inline(source, i, to, state, emit, /^\s*\|/.test(body)); flush(); }
  return out; } function inline(source, i, to, state, emit, table) { while (i < to) {
    if (state.comment) { const close = source.indexOf(state.comment, i); if (close < 0 || close >= to) return; i = close + state.comment.length; state.comment = null; continue; }
    const rest = source.slice(i, to), ch = source[i]; if (rest.startsWith('%%')) { state.comment = '%%'; i += 2; continue; }
    if (rest.startsWith('<!--')) { state.comment = '-->'; i += 4; continue; }
    if (ch === '\\' && i + 1 < to && /[!-/:-@[-`{-~]/.test(source[i + 1])) { emit(source[i + 1], i + 1); i += 2; continue; }
    if (ch === '`') {
      const run = /^`+/.exec(rest)[0], close = rest.indexOf(run, run.length);
      if (close > 0) { for (let k = run.length; k < close; k++) emit(rest[k], i + k); i += close + run.length; }
      else i += run.length;
      continue;
    }
    if (ch === '$' && !rest.startsWith('$$')) { const m = /^\$(?!\s)[^$\n]*?[^\s$]\$/.exec(rest); if (m) { i += m[0].length; continue; } }
    if (rest.startsWith('![[')) { const c = rest.indexOf(']]'); i += c > 0 ? c + 2 : 3; continue; }
    if (rest.startsWith('![')) { const m = /^!\[[^\]]*\]\([^)]*\)/.exec(rest); i += m ? m[0].length : 2; continue; }
    if (rest.startsWith('[[')) { const c = rest.indexOf(']]'); if (c > 0) { wiki(source, i + 2, i + c, emit); i += c + 2; continue; } }
    if (ch === '[') {
      const foot = /^\[\^[^\]]+\]/.exec(rest); if (foot) { i += foot[0].length; continue; }
      const link = /^\[([^\]]*)\](?:\([^)]*\)|\[[^\]]*\])/.exec(rest);
      if (link && TIMESTAMP.test(link[1])) { i += link[0].length; continue; }
      if (link) { inline(source, i + 1, i + 1 + link[1].length, state, emit, false); i += link[0].length; continue; }
      const stamp = /^\[([^\]\n]*)\]/.exec(rest); if (stamp && TIMESTAMP.test(stamp[1])) { i += stamp[0].length; continue; }
      i++; continue; }
    if (ch === ']') { i++; continue; }
    const url = URL_RE.exec(rest); if (url && (i === 0 || !/[A-Za-z0-9]/.test(source[i - 1]))) { i += url[0].length; continue; }
    const tag = TAG_RE.exec(rest); if (ch === '<' && tag) { i += tag[0].length; continue; }
    if (ch === '#' && (i === 0 || /\s/.test(source[i - 1])) && /^#[^\s#]/.test(rest)) { i += /^#[^\s#]+/.exec(rest)[0].length; continue; }
    if (ch === '^' && /^\^[A-Za-z0-9-]+\s*$/.test(rest) && (i === 0 || /\s/.test(source[i - 1]))) return;
    if (ch === '*' || rest.startsWith('~~') || rest.startsWith('==')) { i += ch === '*' ? 1 : 2; continue; }
    if (ch === '_' && (rest.startsWith('__') || !/[\p{L}\p{N}]/u.test(source[i - 1] || '') || !/[\p{L}\p{N}]/u.test(source[i + 1] || ''))) { i++; continue; }
    if (table && ch === '|') { emit('，', i); i++; continue; }
    emit(ch, i); i++; } }
function wiki(source, from, to, emit) {
  const inner = source.slice(from, to), bar = inner.indexOf('|');
  if (bar >= 0) { for (let k = bar + 1; k < inner.length; k++) emit(inner[k], from + k); return; }
  const hash = inner.indexOf('#'), target = hash >= 0 ? inner.slice(0, hash) : inner, slash = target.lastIndexOf('/'), base = target.slice(slash + 1).replace(/\.md$/i, '');
  for (let k = 0; k < base.length; k++) emit(base[k], from + slash + 1 + k);
  if (hash >= 0) { const h = inner.slice(hash + 1).replace(/^\^.*/, ''); if (h) { emit(' ', from + hash); for (let k = 0; k < h.length; k++) emit(h[k], from + hash + 1 + k); } }
}
function split(chars) {
  const pieces = []; let cur = []; const close = () => { if (cur.length) pieces.push(cur); cur = []; };
  for (let k = 0; k < chars.length; k++) {
    cur.push(chars[k]); const ch = chars[k][0], en = ch === '.' && (k + 1 === chars.length || /\s/.test(chars[k + 1][0])) && /[A-Za-z]/.test(chars[k - 1]?.[0] || '');
    if (ENDERS.test(ch) || en) { while (k + 1 < chars.length && (CLOSERS.test(chars[k + 1][0]) || ENDERS.test(chars[k + 1][0]))) cur.push(chars[++k]); close(); }
  }
  close();
  const res = [];
  for (const piece of pieces) for (const part of limit(piece)) {
    let a = 0, b = part.length; while (a < b && /[\s，]/.test(part[a][0])) a++; while (b > a && /[\s，]/.test(part[b - 1][0])) b--;
    const kept = part.slice(a, b), text = kept.map(c => c[0]).join('').replace(/\s+/g, ' ');
    if (SPEAKABLE.test(text)) res.push({ from: kept[0][1], to: kept[kept.length - 1][1] + 1, text }); }
  return res; }
function limit(piece) {
  const parts = [];
  while (piece.length > MAX_SENTENCE) {
    let cut = -1; for (let k = MAX_SENTENCE - 1; k >= MAX_SENTENCE / 3; k--) if (SOFT_BREAKS.test(piece[k][0]) || piece[k][0] === ' ') { cut = k + 1; break; }
    let n = cut < 0 ? MAX_SENTENCE : cut;
    if (n > 1 && n < piece.length && /[\uD800-\uDBFF]/.test(piece[n - 1][0]) && /[\uDC00-\uDFFF]/.test(piece[n][0])) n--;
    parts.push(piece.slice(0, n)); piece = piece.slice(n); }
  if (piece.length) parts.push(piece);
  return parts; }
const segmentAt = (segs, offset) => { const idx = segs.findIndex(s => s.to > offset); return idx < 0 ? segs.length : idx; };
const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2], PROGRESS_LIMIT = 200, PROGRESS_DAYS = 180, REVISION = 18, CACHE_LIMIT = 6, RESUME_FOLLOW = 6000, RETRY_DELAYS = [600, 1500];
const UNAVAILABLE = '这台设备上的 Obsidian 没有提供系统朗读功能。请在听书设置里把“朗读来源”改为“自动”或“百度朗读”。';
const ONLINE_FAIL = '百度朗读这一句没取到声音（已自动重试 2 次），已暂停在这一句。网络恢复后点播放键继续；一直不行可在听书设置里改用系统声音。';
const SILENT = '系统朗读没有发出声音：这台设备的 Obsidian 可能调用不到朗读引擎。安卓手机请确认系统设置里已启用“文字转语音”引擎，或改用系统“随选朗读”。';
const ENGINES = { auto: '自动（推荐）', system: '系统声音（离线）', baidu: '百度朗读（联网）' };
const HIGHLIGHTS = { yellow: ['黄色', 'rgba(255, 208, 0, .45)'], green: ['绿色', 'rgba(46, 204, 113, .42)'], blue: ['蓝色', 'rgba(64, 156, 255, .42)'], orange: ['橙色',
  'rgba(255, 140, 0, .45)'], purple: ['紫色', 'rgba(170, 102, 255, .45)'], accent: ['跟随主题强调色', null] };
const supportsHighlight = win => { try { return !!(win.CSS?.highlights && win.Highlight && win.CSS.supports?.('selector(::highlight(tet-speaking))')); } catch { return false; } };
function highlightColor(s) {
  const el = s?.range?.startContainer?.parentElement; if (!el) return '—（读到表格或阅读模式的句子时才有）';
  try { const v = el.ownerDocument.defaultView.getComputedStyle(el, '::highlight(tet-speaking)').backgroundColor;
    return !v ? '无法读取' : /rgba\(0, 0, 0, 0\)|transparent/.test(v) ? `${v}（透明，看不见）` : v; } catch { return '无法读取'; }
}
function scrollParent(el) { for (let n = el; n && n.nodeType === 1;
  n = n.parentElement) if (/(auto|scroll)/.test(n.ownerDocument.defaultView.getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight + 1) return n; return null; }
const setSpeech = StateEffect.define();
const speechField = StateField.define({
  create: () => null,
  update(v, tr) {
    if (v && tr.docChanged) v = { from: tr.changes.mapPos(v.from, 1), to: tr.changes.mapPos(v.to, -1), end: tr.changes.mapPos(v.end, -1) };
    for (const e of tr.effects) if (e.is(setSpeech)) v = e.value;
    return v;
  },
  provide: f => EditorView.decorations.from(f, v => v?.show && v.to > v.from ? Decoration.set([Decoration.mark({ class: 'tet-speaking' }).range(v.from, v.to)]) : Decoration.none),
});
const speechExtension = () => [speechField];
function pruneProgress(saved, now = Date.now()) {
  if (!saved || typeof saved !== 'object') return {};
  return Object.fromEntries(Object.entries(saved)
    .filter(([p, v]) => typeof p === 'string' && p.length <= 1000 && v && Number.isInteger(v.o) && v.o >= 0 && typeof v.t === 'string' && typeof v.at === 'number'
      && now - v.at < PROGRESS_DAYS * 864e5)
    .sort((a, b) => b[1].at - a[1].at).slice(0, PROGRESS_LIMIT).map(([p, v]) => [p, { o: v.o, t: v.t.slice(0, 20), d: !!v.d, at: v.at }])); }
const lineOf = (text, off) => { let n = 0; for (let i = text.indexOf('\n'); i >= 0 && i < off; i = text.indexOf('\n', i + 1)) n++; return n; };
const lineStart = (text, line) => { let at = 0; for (let n = 0; n < line; n++) { const i = text.indexOf('\n', at); if (i < 0) return text.length; at = i + 1; } return at; };
const squeeze = s => s.replace(/\s+/g, '');
function findRendered(root, text) {
  const doc = root.ownerDocument, chars = [], walker = doc.createTreeWalker(root, 4,
    { acceptNode: n => n.parentElement?.closest('.tet-extra-gap,.tet-br-gap,.copy-code-button,.collapse-indicator,.frontmatter-container') ? 2 : 1 });
  for (let node; (node = walker.nextNode());) for (let i = 0; i < node.nodeValue.length; i++) if (!/\s/.test(node.nodeValue[i])) chars.push([node, i, node.nodeValue[i]]);
  const hay = chars.map(c => c[2]).join(''), exact = squeeze(text); let index = hay.indexOf(exact), length = exact.length;
  if (index < 0) {
    const kept = chars.map((c, i) => [c[2], i]).filter(c => c[0] !== '，'), plain = kept.map(c => c[0]).join(''),
      needle = exact.replace(/，/g, ''), at = needle ? plain.indexOf(needle) : -1;
    if (at >= 0) { index = kept[at][1]; length = kept[at + needle.length - 1][1] - index + 1; } }
  if (index < 0) { const head = exact.slice(0, 8); if (head.length >= 2 && (index = hay.indexOf(head)) >= 0) length = Math.min(exact.length, hay.length - index); }
  if (index < 0 || length <= 0) return null;
  const r = doc.createRange(); r.setStart(chars[index][0], chars[index][1]); r.setEnd(chars[index + length - 1][0], chars[index + length - 1][1] + 1); return r;
}
function createSpeechReader({ MarkdownView, Menu, Notice, requestUrl, setIcon }) {
  return class SpeechReader {
    constructor(plugin) { this.plugin = plugin; this.session = null; this.token = 0; this.actions = new Map(); this.saveTimer = null; this.verified = this.systemBroken = false;
      this.cache = new Map(); this.audio = null; }
    get settings() { return this.plugin.settings; }
    get synth() { return window.speechSynthesis; }
    available() { return !!window.speechSynthesis && typeof window.SpeechSynthesisUtterance === 'function'; }
    engine() { const c = this.settings.speechEngine; return (c === 'system' || c === 'baidu') ? c : (this.available() && !this.systemBroken ? 'system' : 'baidu'); }
    async voices() {
      if (!this.available()) return []; if (this.synth.getVoices().length) return this.synth.getVoices();
      await new Promise(res => { const t = window.setTimeout(res, 1500);
        this.synth.addEventListener?.('voiceschanged', () => { window.clearTimeout(t); res(); }, { once: true }); });
      return this.synth.getVoices();
    }
    pickVoice(vs) {
      const n = this.settings.speechVoice;
      return vs.find(v => v.name === n) || vs.find(v => /^zh/i.test(v.lang) && v.localService)
        || vs.find(v => /^zh/i.test(v.lang)) || null;
    }
    attachAll() {
      for (const l of this.plugin.app.workspace.getLeavesOfType('markdown')) {
        const v = l.view; if (!(v instanceof MarkdownView) || this.actions.get(v)?.isConnected) continue;
        const el = v.addAction('headphones', '听书', () => this.toggleFor(v)); el.addClass('tet-speech-action'); this.actions.set(v, el); }
      for (const [v, el] of this.actions) if (!el.isConnected) this.actions.delete(v);
      this.renderActions(); }
    renderActions() { for (const [v, el] of this.actions) el.toggleClass('is-active', this.session?.view === v && this.session.state === 'playing'); }
    toggleFor(v) { if (this.session?.view === v) this.toggle(); else void this.start(v, 'auto'); }
    selectionRange(view, text, preview) {
      if (!preview && view.editor) return view.editor.getSelection().trim() ? [view.editor.posToOffset(view.editor.getCursor('from')),
        view.editor.posToOffset(view.editor.getCursor('to'))] : null;
      const sel = view.containerEl.win?.getSelection?.() || window.getSelection();
      if (!sel || sel.isCollapsed || !view.contentEl.contains(sel.anchorNode)) return null;
      const picked = squeeze(sel.toString()).replace(/，/g, ''); if (!picked) return null;
      const all = speechSegments(text), flat = all.map(s => squeeze(s.text).replace(/，/g, '')), first = flat.findIndex(s => s.includes(picked.slice(0, 8)));
      if (first < 0) return null; let last = first; for (let i = first; i < flat.length; i++) if (flat[i].includes(picked.slice(-8))) { last = i; break; }
      return [all[first].from, all[last].to]; }
    herePosition(v, text, preview) { return (!preview && v.editor) ? v.editor.posToOffset(v.editor.getCursor()) : lineStart(text,
      Math.max(0, Math.floor(v.previewMode?.getScroll?.() || 0))); }
    resumeIndex(path, segs) {
      const saved = this.settings.speechRemember && this.settings.speechProgress[path]; if (!saved || saved.d) return -1;
      const exact = segs.findIndex(s => s.from === saved.o && s.text.startsWith(saved.t)); if (exact >= 0) return exact;
      let best = -1; segs.forEach((s, i) => { if (s.text.startsWith(saved.t) && (best < 0 || Math.abs(s.from - saved.o) < Math.abs(segs[best].from - saved.o))) best = i; });
        return best;
    }
    async start(view, how = 'auto') {
      if (this.engine() === 'system' && !this.available()) return new Notice(UNAVAILABLE, 10000);
      const file = view.file; if (!file) return;
      const text = view.editor ? view.editor.getValue() : await this.plugin.app.vault.cachedRead(file), preview = view.getMode?.() === 'preview';
      const selection = how !== 'start' ? this.selectionRange(view, text, preview) : null;
      const segments = selection ? speechSegments(text, { start: selection[0], end: selection[1] }) : speechSegments(text);
      if (!segments.length) return new Notice('没有可以朗读的文字');
      let index = 0;
      if (!selection) {
        const resumed = how === 'auto' ? this.resumeIndex(file.path, segments) : -1;
        index = how === 'start' ? 0 : resumed >= 0 ? resumed : segmentAt(segments, this.herePosition(view, text, preview));
        if (index >= segments.length) index = 0; }
      this.stop(); this.voice = this.pickVoice(await this.voices());
      const s = this.session = { view, path: file.path, text, segments, index, state: 'playing', selection: !!selection, end: selection ? selection[1] : text.length, follow: true,
        programmatic: 0, cleanup: [] };
      this.mount(s);
      let touch = null, lastTap = null;
      const handScroll = () => { s.handScroll = Date.now(); if (s.follow) { s.follow = false; this.render(); } };
      const onPlayer = ev => !!ev.target?.closest?.('.tet-speech-bar');
      const listen = (t, fn) => { view.contentEl.addEventListener(t, fn, { passive: true }); s.cleanup.push(() => view.contentEl.removeEventListener(t, fn)); };
      listen('wheel', ev => { if (!onPlayer(ev) && Date.now() - s.programmatic > 500) handScroll(); });
      listen('touchstart', ev => { const t = ev.touches?.[0]; touch = t && !onPlayer(ev) ? { x: t.clientX, y: t.clientY, moved: false } : null; });
      listen('touchmove', ev => { const t = ev.touches?.[0]; if (touch && t && (touch.moved || Math.hypot(t.clientX - touch.x, t.clientY - touch.y) > 12)) { touch.moved = true;
        handScroll(); } });
      listen('click', ev => {
        if (onPlayer(ev)) return; const now = Date.now(), here = { x: ev.clientX, y: ev.clientY };
        const pair = !!lastTap && now - lastTap.t < 350 && Math.hypot(here.x - lastTap.x, here.y - lastTap.y) < 24;
        lastTap = pair ? null : { ...here, t: now }; if (!pair) return;
        if (this.onSentence(s, here.x, here.y)) this.toggle();
        else { const off = this.offsetAtPoint(s, here.x, here.y, ev.target); if (off !== null) this.jumpTo(s, off); else return; }
        window.setTimeout(() => this.dropWordSelection(s), 30); });
      this.speak(); }
    speak() {
      const s = this.session; if (!s) return; this.sync(s);
      const seg = s.segments[s.index]; if (!seg) return this.finish();
      const token = ++this.token; s.state = 'playing'; this.stopAudio();
      if (this.engine() === 'baidu') { void this.speakOnline(s, seg, token); for (const n of s.segments.slice(s.index + 1, s.index + 3)) this.fetchOnline(n.text).catch(() => {}); }
      else this.speakSystem(s, seg, token);
      this.highlight(); this.render(); this.queueProgress(); }
    next(s, token) { if (token === this.token && this.session === s) { s.index++; window.setTimeout(() => { if (token === this.token) this.speak(); }, 0); } }
    makeUtterance(text, voice) { const u = new window.SpeechSynthesisUtterance(text); if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = 'zh-CN';
      u.rate = this.settings.speechRate; return u; }
    speakSystem(s, seg, token) {
      const synth = this.synth; if (!this.available()) return this.fail(UNAVAILABLE);
      const go = () => {
        if (token !== this.token) return;
        const u = this.makeUtterance(seg.text, this.voice); let started = false;
        u.onstart = () => { started = true; this.verified = true; }; u.onend = () => this.next(s, token);
        u.onerror = ev => { if (token === this.token && !['interrupted', 'canceled'].includes(ev.error)) this.fail('朗读出错：' + (ev.error || '未知原因')); };
        this.utterance = u; synth.speak(u);
        if (!this.verified) window.setTimeout(() => {
          if (token !== this.token || started || synth.speaking) return;
          if (this.settings.speechEngine === 'auto') { this.systemBroken = true; new Notice('系统朗读没有发出声音，已改用百度朗读。', 8000); this.speak(); } else this.fail(SILENT);
        }, 5000); };
      if (synth.speaking || synth.pending) { synth.cancel(); window.setTimeout(go, 60); } else go(); }
    fetchOnline(text) {
      if (this.cache.has(text)) return this.cache.get(text);
      const url = `https://fanyi.baidu.com/gettts?lan=${/[㐀-鿿]/.test(text) ? 'zh' : 'en'}&text=${encodeURIComponent(text)}&spd=5&source=web`;
      const job = (async () => {
        let last;
        for (let a = 0; a <= RETRY_DELAYS.length; a++) {
          if (a) await new Promise(r => window.setTimeout(r, RETRY_DELAYS[a - 1]));
          try {
            const res = await requestUrl({ url, method: 'GET', throw: false }), type = Object.entries(res.headers || {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1] || '';
            if (res.status === 200 && /audio|mpeg/i.test(type) && res.arrayBuffer?.byteLength) return res.arrayBuffer;
            last = new Error(`HTTP ${res.status} ${type}`);
          } catch (err) { last = err; } }
        throw last;
      })();
      this.cache.set(text, job); job.catch(() => this.cache.delete(text));
      while (this.cache.size > CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value);
      return job; }
    async playAudio(data, index, onEnd, onErr) {
      const url = URL.createObjectURL(new Blob([data], { type: 'audio/mpeg' })), audio = new window.Audio(url);
      audio.preservesPitch = true; audio.playbackRate = this.settings.speechRate; this.audio = { el: audio, url, index };
      audio.onended = onEnd; audio.onerror = onErr; await audio.play(); }
    async speakOnline(s, seg, token) {
      let data; try { data = await this.fetchOnline(seg.text); } catch { if (token === this.token) this.pauseOnError(s); return; }
      if (token !== this.token) return;
      const done = err => { if (token !== this.token) return; this.stopAudio(); if (err) this.pauseOnError(s); else this.next(s, token); };
      try { await this.playAudio(data, s.index, () => done(false), () => done(true)); }
      catch (err) { if (token === this.token && this.audio) this.fail('无法播放声音：' + (err?.message || err)); }
    }
    pauseOnError(s) { if (this.session === s) { this.token++; s.state = 'paused'; new Notice(ONLINE_FAIL, 10000); this.render(); this.flushProgress(); } }
    stopAudio() { const a = this.audio; if (!a) return; this.audio = null; a.el.onended = a.el.onerror = null; a.el.pause(); URL.revokeObjectURL(a.url); }
    sync(s) {
      const ed = s.view.editor; if (!ed || s.view.file?.path !== s.path) return;
      const text = ed.getValue(); if (text === s.text) return;
      const mapped = ed.cm?.state.field(speechField, false), done = s.index !== s.shown;
      const pos = mapped ? (done ? mapped.to : mapped.from) : Math.min(s.segments[s.index]?.from ?? 0, text.length);
      const end = s.selection ? (mapped ? mapped.end : Math.min(s.end, text.length)) : text.length;
      s.text = text; s.end = end; s.segments = s.selection ? speechSegments(text, { start: pos, end }) : speechSegments(text);
      s.index = s.selection ? 0 : segmentAt(s.segments, pos); s.shown = -1; this.stopAudio(); }
    toggle() {
      const s = this.session; if (!s) return; if (s.state === 'playing') return this.pause(); if (s.state === 'ended') s.index = 0;
      const a = this.audio;
      if (a && a.index === s.index && (!s.view.editor || s.view.editor.getValue() === s.text)) { s.state = 'playing'; a.el.playbackRate = this.settings.speechRate;
        a.el.play().catch(() => this.speak()); this.render(); } else this.speak();
    }
    pause() { const s = this.session; if (!s) return; if (this.audio) this.audio.el.pause(); else { this.token++; if (this.available()) this.synth.cancel(); } s.state = 'paused';
      this.render(); this.flushProgress(); }
    step(d) {
      const s = this.session; if (!s) return; this.sync(s); this.stopAudio(); s.index = Math.max(0, Math.min(s.segments.length - 1, s.index + d));
      if (s.state === 'playing') this.speak(); else { this.token++; if (s.state === 'ended') s.state = 'paused'; this.highlight(); this.render(); this.queueProgress(); }
    }
    finish() {
      const s = this.session; if (!s) return; this.token++; this.stopAudio(); s.state = 'ended'; s.index = Math.max(0, s.segments.length - 1);
      if (!s.selection && this.settings.speechRemember) { this.settings.speechProgress[s.path] = { o: 0, t: '', d: true, at: Date.now() }; this.flushProgress(true); }
      this.clearHighlight(s); this.render(); }
    fail(msg) { new Notice(msg, 10000); this.stop(); }
    stop() {
      const s = this.session; this.token++; this.stopAudio(); this.cache.clear(); if (this.available() && (this.synth.speaking || this.synth.pending)) this.synth.cancel();
      if (!s) return; this.flushProgress(); this.session = null; for (const fn of s.cleanup) fn(); this.clearHighlight(s); s.bar?.remove();
        s.view.contentEl.removeClass('tet-speech-host'); this.renderActions();
    }
    async setPref(key, val, action) {
      this.settings[key] = val; if (key === 'speechEngine') this.systemBroken = false;
      await this.plugin.saveData(this.settings); action(); }
    setRate(r) {
      return this.setPref('speechRate', r, () => {
        if (this.audio) this.audio.el.playbackRate = r; else if (this.session?.state === 'playing') this.speak(); this.render();
      });
    }
    setVoice(n) {
      return this.setPref('speechVoice', n, async () => {
        this.voice = this.pickVoice(await this.voices()); if (this.session?.state === 'playing' && this.engine() === 'system') this.speak();
      });
    }
    setEngine(e) {
      return this.setPref('speechEngine', e, async () => {
        this.voice = this.pickVoice(await this.voices()); if (this.session?.state === 'playing') this.speak(); else this.render();
      });
    }
    async preview() {
      if (this.session?.state === 'playing') this.pause(); const sample = '这是听书的试听效果，语速和声音可以随时调整。';
      this.token++; this.stopAudio(); if (this.available()) this.synth.cancel();
      if (this.engine() === 'baidu') {
        const t = this.token;
        try { const d = await this.fetchOnline(sample); if (t === this.token) await this.playAudio(d, -1, () => this.stopAudio(), () => this.stopAudio()); }
        catch { new Notice(ONLINE_FAIL, 10000); this.stopAudio(); }
        return; }
      if (!this.available()) return new Notice(UNAVAILABLE, 10000);
      const u = this.makeUtterance(sample, this.pickVoice(await this.voices())); this.utterance = u; this.synth.speak(u); }
    highlight() {
      const s = this.session, seg = s?.segments[s.index]; if (!seg) return;
      if (!s.follow && s.handScroll && Date.now() - s.handScroll > RESUME_FOLLOW) { s.follow = true; this.render(); }
      const cm = s.view.editor?.cm; s.shown = s.index; s.mode = s.view.getMode?.();
      cm?.dispatch({ effects: setSpeech.of({ from: seg.from, to: seg.to, end: s.end, show: true }) });
      if (s.view.getMode?.() === 'preview') return this.highlightPreview(s, seg, 0);
      const widget = cm ? this.widgetAt(cm, seg) : null, range = widget ? findRendered(widget, seg.text) : null;
      this.paint(s, range); if (cm && s.follow) { if (range) this.revealRange(s, range); else this.revealEditor(s, cm, seg); } }
    widgetAt(cm, seg) { for (const el of cm.contentDOM.children) { if (el.classList.contains('cm-line')) continue; try { const b = cm.lineBlockAt(cm.posAtDOM(el));
      if (b.from <= seg.from && seg.from <= b.to) return el; } catch { /* */ } } return null; }
    revealEditor(s, cm, seg) {
      const rect = cm.coordsAtPos(seg.from), box = cm.scrollDOM.getBoundingClientRect();
      if (rect && rect.top >= box.top + 40 && rect.bottom <= box.bottom - ((s.bar?.offsetHeight || 48) + 48)) return;
      s.programmatic = Date.now(); cm.dispatch({ effects: EditorView.scrollIntoView(seg.from, { y: 'start', yMargin: Math.round(box.height / 3) }) }); }
    highlightPreview(s, seg, attempt) {
      const preview = s.view.previewMode, line = lineOf(s.text, seg.from), sections = preview?.renderer?.sections;
      const holds = x => x.start && x.end ? x.start.offset < seg.to && x.end.offset >= seg.from : x.lineStart <= line && x.lineEnd >= line;
      const roots = Array.isArray(sections) ? sections.filter(x => x.el?.isConnected && holds(x)).map(x => x.el) : [preview?.containerEl].filter(Boolean);
      let range = null; for (const root of roots) if ((range = findRendered(root, seg.text))) break;
      this.paint(s, range); if (range) { if (s.follow) this.revealRange(s, range); return; }
      if (attempt < 2 && s.follow && preview) { s.programmatic = Date.now(); preview.applyScroll(Math.max(0, line - 1));
        window.setTimeout(() => { if (this.session === s && s.segments[s.index] === seg) this.highlightPreview(s, seg, attempt + 1); }, 200); }
    }
    revealRange(s, range) {
      const scroller = scrollParent(range.startContainer.parentElement) || s.view.previewMode?.containerEl; if (!scroller) return;
      const rect = range.getBoundingClientRect(), box = scroller.getBoundingClientRect();
      if (rect.top >= box.top + 40 && rect.bottom <= box.bottom - ((s.bar?.offsetHeight || 48) + 48)) return;
      s.programmatic = Date.now(); scroller.scrollBy({ top: rect.top - box.top - box.height / 3 }); }
    onSentence(s, x, y) {
      if (s.range?.startContainer.isConnected && [...s.range.getClientRects()].some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) return true;
      if (s.view.getMode?.() === 'preview') return false;
      const cm = s.view.editor?.cm, v = cm?.state.field(speechField, false); if (!v?.show) return false;
      const pos = cm.posAtCoords({ x, y }); return pos !== null && pos >= v.from && pos <= v.to; }
    offsetAtPoint(s, x, y, target) {
      const all = s.selection ? speechSegments(s.text) : s.segments;
      const hit = (root, from, to) => {
        const inside = all.filter(seg => seg.to > from && seg.from < to);
        for (const seg of inside) { const r = findRendered(root, seg.text);
          if (r && [...r.getClientRects()].some(c => x >= c.left && x <= c.right && y >= c.top && y <= c.bottom)) return seg.from; }
        return inside.length ? inside[0].from : null; };
      if (s.view.getMode?.() === 'preview') { const sec = s.view.previewMode?.renderer?.sections?.find?.(x => x.el?.contains(target) && x.start && x.end); return sec ? hit(sec.el,
        sec.start.offset, sec.end.offset + 1) : null; }
      const cm = s.view.editor?.cm; if (!cm || !cm.contentDOM.contains(target)) return null;
      const w = [...cm.contentDOM.children].find(el => !el.classList.contains('cm-line') && el.contains(target));
      if (w) { try { const b = cm.lineBlockAt(cm.posAtDOM(w)); return hit(w, b.from, b.to + 1); } catch { return null; } }
      return cm.posAtCoords({ x, y }); }
    jumpTo(s, offset) { this.sync(s); if (s.selection) { s.selection = false; s.end = s.text.length; s.segments = speechSegments(s.text); } const i = segmentAt(s.segments, offset);
      if (i < s.segments.length) { s.index = i; s.follow = true; s.handScroll = 0; this.speak(); } }
    dropWordSelection(s) { if (s.view.getMode?.() === 'preview') (s.view.containerEl.win || window).getSelection()?.removeAllRanges(); else { const cm = s.view.editor?.cm,
      m = cm?.state.selection.main; if (m && !m.empty) cm.dispatch({ selection: { anchor: m.head } }); } }
    paint(s, range) { s.range = range; const win = s.view.containerEl.win || window;
      if (supportsHighlight(win)) { if (range) win.CSS.highlights.set('tet-speaking', new win.Highlight(range)); else win.CSS.highlights.delete('tet-speaking');
      } else this.paintOverlay(s, range); }
    diagnostics() {
      const s = this.session, win = s?.view.containerEl.win || window, nav = win.navigator;
      const chrome = /Chrome\/(\d+)/.exec(nav.userAgent)?.[1], seg = s?.segments[s.index];
      const dev = /Android/i.test(nav.userAgent) ? '安卓' : /iPhone|iPad/i.test(nav.userAgent) ? '苹果' : '电脑';
      const sup = supportsHighlight(win);
      const found = !s ? '—' : s.range ? '找到了' : s.view.getMode?.() === 'preview' ? '没找到' : '没找到（普通段落用编辑器标记）';
      return [
        ['插件版本', `${this.plugin.manifest.version}（修订 ${REVISION}）`], ['设备', dev],
        ['网页内核版本', chrome ? `Chromium ${chrome}` : '未知'], ['系统朗读', this.available() ? '有' : '没有'],
        ['高亮功能入口', win.CSS?.highlights && win.Highlight ? '有' : '没有'], ['能画新式高亮', sup ? '能' : '不能'],
        ['使用的高亮方式', sup ? '新式高亮' : '覆盖色块'], ['朗读来源', this.engine() === 'baidu' ? '百度朗读' : '系统声音'],
        ['当前模式', !s ? '没有在朗读' : s.view.getMode?.() === 'preview' ? '阅读模式' : '编辑模式'],
        ['当前句子', seg ? seg.text.slice(0, 30) : '—'], ['在页面上找到这句', found],
        ['覆盖色块数量', s?.overlay ? String(s.overlay.layer.childElementCount) : '0'],
        ['高亮实际颜色', highlightColor(s)],
      ];
    }
    paintOverlay(s, range) {
      const old = s.overlay; if (old) { old.layer.remove(); old.stop(); s.overlay = null; }
      if (!range) return;
      const host = s.view.contentEl, doc = host.ownerDocument, win = doc.defaultView, layer = doc.createElement('div');
      layer.className = 'tet-speech-overlay'; layer.setAttribute('aria-hidden', 'true'); host.insertBefore(layer, s.bar || null);
      let frame = 0;
      const draw = () => {
        frame = 0; if (!range.startContainer.isConnected) { layer.replaceChildren(); return; }
        const base = host.getBoundingClientRect(), sc = scrollParent(range.startContainer.parentElement), view = sc ? sc.getBoundingClientRect() : base, boxes = [];
        for (const r of range.getClientRects()) {
          if (r.width < 1 || r.bottom < view.top || r.top > view.bottom) continue;
          const b = doc.createElement('div'); b.className = 'tet-speech-box';
          Object.assign(b.style, { left: `${r.left - base.left}px`, top: `${r.top - base.top}px`, width: `${r.width}px`, height: `${r.height}px` });
          boxes.push(b);
        }
        layer.replaceChildren(...boxes); };
      const later = () => { if (!frame) frame = win.requestAnimationFrame(draw); };
      host.addEventListener('scroll', later, { capture: true, passive: true }); win.addEventListener('resize', later);
      s.overlay = { layer, stop: () => { host.removeEventListener('scroll', later, { capture: true }); win.removeEventListener('resize', later);
        if (frame) win.cancelAnimationFrame(frame); } };
      draw(); }
    clearHighlight(s) { this.paint(s, null); s.view.editor?.cm?.dispatch({ effects: setSpeech.of(null) }); }
    queueProgress() {
      const s = this.session, seg = s?.segments[s.index]; if (!seg || s.selection || !this.settings.speechRemember) return;
      this.settings.speechProgress[s.path] = { o: seg.from, t: seg.text.slice(0, 20), d: false, at: Date.now() };
      if (!this.saveTimer) this.saveTimer = window.setTimeout(() => this.flushProgress(true), 2000); }
    flushProgress(force = false) { if (!this.saveTimer && !force) return; window.clearTimeout(this.saveTimer); this.saveTimer = null;
      this.settings.speechProgress = pruneProgress(this.settings.speechProgress); void this.plugin.saveData(this.settings); }
    async clearProgress() { this.settings.speechProgress = {}; await this.plugin.saveData(this.settings); }
    renameProgress(file, oldPath) { const st = this.settings.speechProgress; if (st[oldPath]) { st[file.path] = st[oldPath]; delete st[oldPath]; this.flushProgress(true);
      } if (this.session?.path === oldPath) this.session.path = file.path; }
    deleteProgress(file) { if (this.settings.speechProgress[file.path]) { delete this.settings.speechProgress[file.path]; this.flushProgress(true);
      } if (this.session?.path === file.path) this.stop(); }
    check() { const s = this.session; if (!s) return;
      if (!this.plugin.app.workspace.getLeavesOfType('markdown').some(l => l.view === s.view) || s.view.file?.path !== s.path) return this.stop();
      if (s.state !== 'ended' && s.view.getMode?.() !== s.mode) this.highlight(); }
    mount(s) {
      const host = s.view.contentEl; host.addClass('tet-speech-host');
      const bar = s.bar = host.createDiv({ cls: 'tet-speech-bar', attr: { role: 'toolbar', 'aria-label': '听书' } });
      const specs = [
        ['prev', 'skip-back', '上一句', () => this.step(-1), ''], ['play', 'pause', '暂停', () => this.toggle(), 'tet-speech-main'],
        ['next', 'skip-forward', '下一句', () => this.step(1), ''], ['rate', '', '语速', el => this.rateMenu(el), 'tet-speech-rate'],
        ['voice', 'volume-2', '声音', el => void this.voiceMenu(el), ''],
        ['locate', 'locate-fixed', '回到朗读位置', () => { s.follow = true; s.handScroll = 0; this.highlight(); this.render(); }, 'tet-speech-locate'],
        ['more', 'more-horizontal', '更多', el => this.moreMenu(el), ''], ['close', 'x', '关闭听书', () => this.stop(), ''],
      ];
      s.els = Object.fromEntries(specs.map(([id, icon, label, run, cls]) => {
        const el = bar.createEl('button', { cls: 'tet-speech-btn ' + cls, attr: { type: 'button', 'aria-label': label } });
        if (icon) setIcon(el, icon); el.addEventListener('click', ev => { ev.preventDefault(); run(el); }); return [id, el];
      }));
      s.els.progress = bar.createDiv({ cls: 'tet-speech-progress' });
    }
    render() {
      const s = this.session; this.renderActions(); if (!s?.bar) return;
      const { play, rate, progress } = s.els, icon = s.state === 'playing' ? 'pause' : s.state === 'ended' ? 'rotate-ccw' : 'play';
      if (play.dataset.icon !== icon) { play.empty(); setIcon(play, icon); play.dataset.icon = icon; }
      play.setAttribute('aria-label', s.state === 'playing' ? '暂停' : s.state === 'ended' ? '重新朗读' : '继续');
      rate.setText(`${this.settings.speechRate}×`); s.bar.dataset.state = s.state; s.bar.dataset.follow = String(s.follow);
      const total = s.segments.reduce((a, x) => a + x.text.length, 0) || 1, read = s.state === 'ended' ? total : s.segments.slice(0, s.index).reduce((a, x) => a + x.text.length, 0);
      progress.style.width = `${Math.round(read / total * 1000) / 10}%`; }
    show(menu, anchor) { const r = anchor.getBoundingClientRect(); menu.showAtPosition({ x: r.left, y: r.top }); }
    rateMenu(anchor) { const m = new Menu(); for (const r of RATES) m.addItem(i => i.setTitle(`${r}×`).setChecked(r === this.settings.speechRate).onClick(() => void this.setRate(r)));
      this.show(m, anchor); }
    async voiceMenu(anchor) {
      const vs = await this.voices(), zh = vs.filter(v => /^zh/i.test(v.lang)), m = new Menu();
      for (const [k, l] of Object.entries(ENGINES)) if (k !== 'system'
        || this.available()) m.addItem(i => i.setTitle(l).setChecked((this.settings.speechEngine || 'auto') === k).onClick(() => void this.setEngine(k)));
      if (this.engine() === 'system' && vs.length) { m.addSeparator();
        m.addItem(i => i.setTitle('自动选中文声音').setChecked(!this.settings.speechVoice).onClick(() => void this.setVoice('')));
        for (const v of zh.length ? zh : vs) m.addItem(i => i.setTitle(v.name).setChecked(v.name === this.settings.speechVoice).onClick(() => void this.setVoice(v.name))); }
      this.show(m, anchor); }
    moreMenu(anchor) {
      const s = this.session, m = new Menu(); if (!s) return;
      m.addItem(i => i.setTitle('从头朗读').setIcon('rotate-ccw').onClick(() => void this.start(s.view, 'start')));
      m.addItem(i => i.setTitle(s.view.getMode?.() === 'preview' ? '从当前屏幕开始朗读' : '从光标处开始朗读').setIcon('text-cursor-input').onClick(() => void this.start(s.view, 'here')));
      m.addItem(i => i.setTitle('听书设置').setIcon('settings').onClick(() => this.plugin.openSettings())); this.show(m, anchor); }
    destroy() { this.stop(); this.flushProgress(); for (const el of this.actions.values()) el.remove(); this.actions.clear(); } }; }
export { createSpeechReader, speechExtension, pruneProgress, findRendered, speechSegments, segmentAt, RATES, ENGINES, HIGHLIGHTS };
