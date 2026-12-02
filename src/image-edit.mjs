/* Where image editing starts and ends: find the file behind an image link,
   read it, open the window, and — only after one confirmation — overwrite the
   original file. No backup of the picture is kept anywhere: the user asked for
   that, and a saved edit cannot be undone.

   Every write is user initiated. Before writing, the file's mtime and size are
   compared with what they were when the window opened, and the encoded blob
   must still be the same format as the file. */

import { Notice, Platform, normalizePath } from 'obsidian';
import { imageDimensions, isExcalidraw } from './markdown.mjs';
import { cleanTarget } from './image-resize.mjs';
import { ImageEditModal, ConfirmModal } from './image-edit-modal.mjs';
import { exportBlob } from './image-edit-render.mjs';
import {
  DEFAULT_PREFS, EDITABLE_EXT, MAX_PIXELS_MOBILE, sanitizePrefs, refusalFor,
  sizeWarning, mimeFor, normalizedMime, hasChanges, aspectChanged,
} from './image-edit-core.mjs';

const stamp = () => {
  const now = new Date(), pad = n => String(n).padStart(2, '0');
  return now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + '-' +
    pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds());
};

class ImageEditManager {
  constructor(plugin) {
    this.plugin = plugin;
    this.sessions = new Set();
  }

  prefs() {
    return sanitizePrefs(this.plugin.settings.imageEditPrefs, DEFAULT_PREFS);
  }

  async savePrefs(prefs) {
    // Remembering a tool must not re-run the layout pass that saveSettings does.
    this.plugin.settings.imageEditPrefs = prefs;
    await this.plugin.saveData(this.plugin.settings);
  }

  reasonFor(file) {
    if (!file) return '找不到这张图片的文件';
    if (isExcalidraw({ target: file.path })) return 'Excalidraw 绘图请用绘图插件编辑';
    if (file.extension === 'gif') return 'GIF 会丢动画，暂不支持编辑';
    if (!EDITABLE_EXT.includes(file.extension)) return '只能编辑 PNG、JPG 和 WEBP 图片';
    return null;
  }

  // Entry from the note (the ✏ button on the resize frame, or the command):
  // source is what ImageResizeManager.locate() returns.
  async openFromSource(source) {
    try {
      if (!this.plugin.settings.imageEdit) throw new Error('图片编辑已关闭，请在设置里打开“图片编辑”');
      const token = source.token, target = token?.target || '';
      if (/^https?:/i.test(target) || /^data:/i.test(target)) throw new Error('网络图片没有对应文件，不能覆盖保存');
      if (isExcalidraw(token)) throw new Error('Excalidraw 绘图请用绘图插件编辑');
      const vault = this.plugin.app.vault;
      let file = source.resolvedPath ? vault.getAbstractFileByPath(source.resolvedPath) : null;
      if (!file) file = this.plugin.app.metadataCache.getFirstLinkpathDest(cleanTarget(target), source.notePath || '');
      const refusal = refusalFor({ target, extension: file ? file.extension : '', resolved: file, isMobile: Platform.isMobile });
      if (refusal) throw new Error(refusal);
      await this.open(file, source);
    } catch (error) {
      new Notice(error.message || String(error), 6000);
    }
  }

  // Entry from the file explorer: no note context, so no fixed-size correction.
  async openFile(file) {
    try {
      if (!this.plugin.settings.imageEdit) throw new Error('图片编辑已关闭，请在设置里打开“图片编辑”');
      const reason = this.reasonFor(file);
      if (reason) throw new Error(reason);
      await this.open(file, null);
    } catch (error) {
      new Notice(error.message || String(error), 6000);
    }
  }

  async stat(file) {
    try {
      const stat = await this.plugin.app.vault.adapter.stat(file.path);
      if (stat) return { mtime: stat.mtime, size: stat.size };
    } catch { /* adapter.stat is not available everywhere; fall back to the cached stat */ }
    return { mtime: file.stat?.mtime ?? 0, size: file.stat?.size ?? 0 };
  }

  loadImage(doc, url) {
    const ImageCtor = doc?.defaultView?.Image || window.Image;
    return new Promise((resolve, reject) => {
      const image = new ImageCtor();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('这张图片读不出来'));
      image.src = url;
    });
  }

  async open(file, source) {
    const app = this.plugin.app, vault = app.vault;
    const stat = await this.stat(file);
    const buffer = await vault.readBinary(file);
    const mime = mimeFor(file.path);
    const doc = app.workspace.containerEl.ownerDocument;
    const url = (doc.defaultView || window).URL.createObjectURL(new Blob([buffer], { type: mime }));
    let modal;
    try {
      const image = await this.loadImage(doc, url);
      const width = image.naturalWidth, height = image.naturalHeight;
      if (Platform.isMobile && width * height > MAX_PIXELS_MOBILE) throw new Error('这张图太大（超过 1600 万像素），手机上的画布装不下，请在电脑上编辑');
      const warning = sizeWarning(width, height, false);
      if (warning) new Notice(warning, 8000);
      const context = { file, image, source, stat, mime, doc };
      modal = new ImageEditModal(this.plugin, {
        image, width, height, prefs: this.prefs(), isMobile: Platform.isMobile,
        commit: state => this.commit(context, state),
        confirmDiscard: () => new ConfirmModal(app, {
          title: '放弃这次的修改？', lines: ['这次画的东西、裁剪和镜像都不会保存。'],
          okText: '放弃修改', cancelText: '继续编辑',
        }).ask(),
        saveCopy: blob => this.saveCopy(file, blob),
        savePrefs: prefs => this.savePrefs(prefs),
        onClosed: () => { (doc.defaultView || window).URL.revokeObjectURL(url); this.sessions.delete(modal); },
      });
      this.sessions.add(modal);
      modal.open();
    } catch (error) {
      (doc.defaultView || window).URL.revokeObjectURL(url);
      throw error;
    }
  }

  // How many notes embed this picture: the confirmation says all of them change.
  notesUsing(path) {
    const links = this.plugin.app.metadataCache.resolvedLinks || {};
    let count = 0;
    for (const targets of Object.values(links)) {
      if (targets && Object.prototype.hasOwnProperty.call(targets, path)) count++;
    }
    return count;
  }

  async commit(context, state) {
    const { file, image, source, stat, mime, doc } = context;
    if (!hasChanges(state)) return 'unchanged';
    const others = this.notesUsing(file.path) - 1;
    const lines = [
      '保存会直接覆盖原图，原图不能找回。',
      '画上去的箭头、文字、裁剪会“烧进”图片，下次再编辑时不能再拖动或修改。',
    ];
    if (others > 0) lines.push('这张图还被另外 ' + others + ' 篇笔记使用，保存后它们都会一起变。');
    const proceed = await new ConfirmModal(this.plugin.app, {
      title: '保存图片', lines, okText: '保存（覆盖原图）', cancelText: '取消',
    }).ask();
    if (!proceed) return 'cancelled';
    const now = await this.stat(file);
    if (now.mtime !== stat.mtime || now.size !== stat.size) throw new Error('图片在编辑期间被改过，未保存');
    const blob = await exportBlob(doc, image, state, mime);
    if (normalizedMime(blob.type) !== normalizedMime(mime)) throw new Error('这台设备不能按原格式保存这张图');
    await this.plugin.app.vault.modifyBinary(file, await blob.arrayBuffer());
    this.refreshShownImages(file);
    new Notice('图片已保存');
    void this.fixNoteSize(source, state);
    return 'saved';
  }

  // A note that pins both width and height would squash a re-shaped crop, so
  // drop the height and keep the width. Failure only means a notice.
  async fixNoteSize(source, state) {
    try {
      if (!source || !source.token) return;
      const dims = imageDimensions(source.token);
      if (!dims || dims.height === null) return;
      if (!aspectChanged(state.width, state.height, state.crop)) return;
      await this.plugin.images.commit(source, dims.width, null);
    } catch (error) {
      new Notice('图片已保存，但笔记里的宽高没能改掉：' + (error.message || String(error)), 8000);
    }
  }

  // Obsidian caches the picture in the browser under its resource URL, whose
  // query is the picture's timestamp: "…/图.png?1793413262929". Writing the file
  // updates the vault and the TFile stat, but an <img> that is already on screen
  // keeps the old URL, so the note goes on showing the old picture until it is
  // reopened. Point every matching <img> at the fresh URL — no note reload.
  refreshShownImages(file) {
    try {
      const adapter = this.plugin.app.vault.adapter;
      const resource = adapter.getResourcePath?.(file.path);
      if (!resource) return;
      const bare = String(resource).split('?')[0];
      const fresh = bare + '?' + Date.now();
      const docs = new Set(this.plugin.documents || []);
      docs.add(this.plugin.app.workspace.containerEl.ownerDocument);
      for (const doc of docs) {
        if (!doc?.querySelectorAll) continue;
        for (const image of doc.querySelectorAll('img')) {
          const src = image.getAttribute('src') || '';
          if (src.startsWith('app://') && src.split('?')[0] === bare) image.setAttribute('src', fresh);
        }
      }
    } catch { /* a failed refresh must never undo or block a successful save */ }
  }

  // A copy is only made when the user asks for one; the original is untouched.
  async saveCopy(file, blob) {
    const folder = file.parent && file.parent.path && file.parent.path !== '/' ? file.parent.path + '/' : '';
    const name = file.basename.replace(/[\\/:*?"<>|]/g, '_') + ' 编辑 ' + stamp();
    let path = normalizePath(folder + name + '.png'), n = 1;
    // Bounded: a vault that claims every name exists must not hang the window.
    while (this.plugin.app.vault.getAbstractFileByPath(path) && n < 50) path = normalizePath(folder + name + ' (' + ++n + ').png');
    await this.plugin.app.vault.createBinary(path, await blob.arrayBuffer());
    return path;
  }

  destroy() {
    for (const modal of [...this.sessions]) { try { modal.destroy(); } catch { /* already gone */ } }
    this.sessions.clear();
  }
}

export { ImageEditManager, stamp };
