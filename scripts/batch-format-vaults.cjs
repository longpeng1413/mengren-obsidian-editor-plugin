const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const PLUGIN_ID = 'trader-editor-tools';
const SUPPORTED_MANIFEST_SCHEMA = 1;
const DEFAULT_OPTS = { splitProseLines: true, looseLists: true, splitIndentedListParagraphs: true };
// ignoreBOM: true 防止 TextDecoder 剥离原文件 UTF-8 BOM
const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const HEX64_RE = /^[0-9a-f]{64}$/i;
const WIN_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const TET_TMP_RE = /^\..+\.tet-tmp-(\d+)-[0-9a-f]+\.tmp$/i;

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');
const isValidSha256 = val => typeof val === 'string' && HEX64_RE.test(val);

function isUnderRoot(realRoot, realPath) {
  const rel = path.relative(path.resolve(realRoot), path.resolve(realPath));
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

function isStrictlyUnderRoot(realRoot, realPath) {
  const rel = path.relative(path.resolve(realRoot), path.resolve(realPath));
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

function formatStamp(now = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

const hasExcalidrawFrontmatter = text => {
  const m = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text.slice(0, 8192));
  return !!m && /^excalidraw-plugin[ \t]*:/m.test(m[1]);
};

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function validateVaultRelPath(relPath) {
  if (typeof relPath !== 'string' || relPath.length === 0 || relPath.length > 1024) {
    return { ok: false, reason: 'unsafe-relpath', detail: 'empty or oversized relPath' };
  }
  if (relPath.includes('\0') || relPath.includes('\\') || relPath.includes(':')) {
    return { ok: false, reason: 'unsafe-relpath', detail: `forbidden separator or character in "${relPath}"` };
  }
  if (path.isAbsolute(relPath) || path.posix.isAbsolute(relPath) || path.win32.isAbsolute(relPath)) {
    return { ok: false, reason: 'unsafe-relpath', detail: `absolute path rejected: "${relPath}"` };
  }
  const segments = relPath.split('/');
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (!seg || seg === '.' || seg === '..') {
      return { ok: false, reason: 'unsafe-relpath', detail: `invalid path segment in "${relPath}"` };
    }
    if (/[ .]$/.test(seg)) {
      return { ok: false, reason: 'unsafe-relpath', detail: `trailing dot or space rejected in "${relPath}"` };
    }
    if (WIN_RESERVED_RE.test(seg)) {
      return { ok: false, reason: 'unsafe-relpath', detail: `reserved device name rejected in "${relPath}"` };
    }
    const isDirSeg = i < segments.length - 1;
    if (isDirSeg && seg.startsWith('.')) {
      return { ok: false, reason: 'unsafe-relpath', detail: `hidden directory rejected in "${relPath}"` };
    }
  }
  const leaf = segments[segments.length - 1];
  if (!/\.md$/i.test(leaf) || leaf.startsWith('.tet-tmp-') || leaf.startsWith('.syncthing.') || leaf === '.batch-format.lock') {
    return { ok: false, reason: 'unsafe-relpath', detail: `non-markdown or internal file rejected: "${relPath}"` };
  }
  return { ok: true, segments };
}

function inspectDescendantPath(realRoot, segments) {
  let cur = realRoot;
  for (let i = 0; i < segments.length - 1; i++) {
    cur = path.join(cur, segments[i]);
    let lst;
    try {
      lst = fs.lstatSync(cur);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return { state: 'missing-parent', reason: 'missing-parent-dir', absPath: path.join(realRoot, ...segments) };
      }
      return { state: 'error', reason: 'lstat-failed', detail: err.message };
    }
    if (lst.isSymbolicLink()) return { state: 'unsafe', reason: 'symlink', detail: cur };
    if (!lst.isDirectory()) return { state: 'unsafe', reason: 'parent-not-directory', detail: cur };
    let realCur;
    try {
      realCur = fs.realpathSync(cur);
    } catch (err) {
      return { state: 'error', reason: 'realpath-failed', detail: err.message };
    }
    if (!isStrictlyUnderRoot(realRoot, realCur)) {
      return { state: 'unsafe', reason: 'outside-vault', detail: cur };
    }
  }

  let parentReal = realRoot;
  if (segments.length > 1) {
    try {
      parentReal = fs.realpathSync(cur);
    } catch (err) {
      return { state: 'error', reason: 'realpath-failed', detail: err.message };
    }
  }

  const leafPath = path.join(parentReal, segments[segments.length - 1]);
  let lst;
  try {
    lst = fs.lstatSync(leafPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { state: 'missing-file', reason: 'missing-file', absPath: leafPath, parentReal };
    }
    return { state: 'error', reason: 'lstat-failed', detail: err.message };
  }
  if (lst.isSymbolicLink()) return { state: 'unsafe', reason: 'symlink', detail: leafPath };
  if (!lst.isFile()) return { state: 'unsafe', reason: 'not-a-regular-file', detail: leafPath };
  let realLeaf;
  try {
    realLeaf = fs.realpathSync(leafPath);
  } catch (err) {
    return { state: 'error', reason: 'realpath-failed', detail: err.message };
  }
  if (!isStrictlyUnderRoot(realRoot, realLeaf)) {
    return { state: 'unsafe', reason: 'outside-vault', detail: leafPath };
  }
  return { state: 'file', absPath: realLeaf, parentReal, lstat: lst };
}

function ensureSafeSubdir(realBase, subSegments) {
  let cur = realBase;
  for (const seg of subSegments) {
    cur = path.join(cur, seg);
    if (!fs.existsSync(cur)) {
      fs.mkdirSync(cur);
    }
    const lst = fs.lstatSync(cur);
    if (lst.isSymbolicLink()) throw new Error(`Refusing symlink in internal directory: ${cur}`);
    if (!lst.isDirectory()) throw new Error(`Expected directory at internal path: ${cur}`);
    const realCur = fs.realpathSync(cur);
    if (!isStrictlyUnderRoot(realBase, realCur)) {
      throw new Error(`Internal directory escaped root: ${cur}`);
    }
  }
  return fs.realpathSync(cur);
}

function fsyncDirBestEffort(dirPath) {
  let fd = null;
  try {
    fd = fs.openSync(dirPath, 'r');
    fs.fsyncSync(fd);
  } catch {
    // Windows 及部分文件系统不支持对目录句柄执行 open/fsync，安全忽略
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function writeBufferAll(fd, buf) {
  let offset = 0;
  while (offset < buf.length) {
    const written = fs.writeSync(fd, buf, offset, buf.length - offset);
    if (written <= 0) throw new Error('Short write while flushing temporary file');
    offset += written;
  }
}

function readAllFromFd(fd, hintSize = 4096) {
  const chunks = [];
  const chunkSize = Math.max(4096, Math.min(65536, hintSize || 4096));
  let position = 0;
  while (true) {
    const buf = Buffer.allocUnsafe(chunkSize);
    const bytesRead = fs.readSync(fd, buf, 0, chunkSize, position);
    if (bytesRead <= 0) break;
    chunks.push(bytesRead === chunkSize ? buf : buf.subarray(0, bytesRead));
    position += bytesRead;
  }
  return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, position);
}

function makeTempSiblingPath(targetPath) {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const rand = crypto.randomBytes(6).toString('hex');
  return path.join(dir, `.${base}.tet-tmp-${process.pid}-${rand}.tmp`);
}

function atomicWriteBuffer(targetPath, buf, { mode = 0o666 } = {}) {
  const expectedSha = sha256(buf);
  const tmpPath = makeTempSiblingPath(targetPath);
  let fd = null;
  try {
    fd = fs.openSync(tmpPath, 'wx', mode);
    writeBufferAll(fd, buf);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    const verifyBuf = fs.readFileSync(tmpPath);
    if (verifyBuf.length !== buf.length || sha256(verifyBuf) !== expectedSha) {
      throw new Error(`Temporary file verification failed for ${targetPath}`);
    }
    fs.renameSync(tmpPath, targetPath);
    fsyncDirBestEffort(path.dirname(targetPath));
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

function detectActiveConcurrentTemp(parentReal, fileName) {
  let names;
  try {
    names = fs.readdirSync(parentReal);
  } catch (err) {
    return { active: true, detail: `unable to inspect parent directory: ${err.message}` };
  }
  const exactConflicts = new Set([
    `.syncthing.${fileName}.tmp`,
    `~syncthing~${fileName}.tmp`,
    `.${fileName}.swp`,
    `.#${fileName}`,
    `~$${fileName}`,
  ]);
  const tetPrefix = `.${fileName}.tet-tmp-`;
  for (const name of names) {
    if (exactConflicts.has(name)) {
      return { active: true, detail: `concurrent sync/editor temp file present: ${name}` };
    }
    if (name.startsWith(tetPrefix)) {
      const m = TET_TMP_RE.exec(name);
      const pid = m ? Number(m[1]) : NaN;
      if (Number.isInteger(pid) && pid !== process.pid && isProcessAlive(pid)) {
        return { active: true, detail: `active writer temp file present (pid=${pid}): ${name}` };
      }
    }
  }
  return { active: false };
}

function acquireVaultLock(realVault, operation) {
  const pluginDir = ensureSafeSubdir(realVault, ['.obsidian', 'plugins', PLUGIN_ID]);
  const lockPath = path.join(pluginDir, '.batch-format.lock');
  const token = crypto.randomBytes(12).toString('hex');
  const payload = Buffer.from(
    JSON.stringify({ pid: process.pid, token, operation, startedAt: new Date().toISOString() }) + '\n',
    'utf8',
  );

  const tryCreate = () => {
    let fd = null;
    try {
      fd = fs.openSync(lockPath, 'wx', 0o600);
      writeBufferAll(fd, payload);
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      return true;
    } catch (err) {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch {}
      }
      if (err && err.code === 'EEXIST') return false;
      throw err;
    }
  };

  if (!tryCreate()) {
    let lockLst = null;
    try {
      lockLst = fs.lstatSync(lockPath);
    } catch {}
    if (lockLst && lockLst.isSymbolicLink()) {
      throw new Error(`Refusing symlink lock file: ${lockPath}`);
    }
    let existing = null;
    try {
      existing = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    } catch {}
    if (existing && Number.isInteger(existing.pid) && !isProcessAlive(existing.pid)) {
      try { fs.unlinkSync(lockPath); } catch {}
      if (!tryCreate()) {
        throw new Error(`Vault is locked by another concurrent process (${lockPath})`);
      }
    } else {
      const holder = existing && existing.pid ? `pid=${existing.pid}` : 'unknown holder';
      throw new Error(`Vault is currently locked by another active batch operation (${holder}): ${lockPath}`);
    }
  }

  return () => {
    try {
      if (!fs.existsSync(lockPath)) return;
      const cur = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      if (cur && cur.token === token) fs.unlinkSync(lockPath);
    } catch {}
  };
}

function safeAtomicReplaceTarget({
  realVault,
  segments,
  relPath,
  expectedBeforeSha,
  newBuf,
  newSha,
  onBeforeRename = null,
  onAfterRenameBeforeVerify = null,
}) {
  const leafName = segments[segments.length - 1];
  const initialCheck = inspectDescendantPath(realVault, segments);
  if (initialCheck.state === 'missing-parent' || initialCheck.state === 'missing-file') {
    return { outcome: 'missing', reason: initialCheck.reason };
  }
  if (initialCheck.state !== 'file') {
    return { outcome: 'failed', reason: initialCheck.reason, detail: initialCheck.detail };
  }
  if ((initialCheck.lstat.mode & 0o222) === 0) {
    return { outcome: 'failed', reason: 'readonly-target', detail: 'target file is read-only' };
  }
  if (typeof initialCheck.lstat.nlink === 'number' && initialCheck.lstat.nlink > 1) {
    return { outcome: 'failed', reason: 'hardlink-detected', detail: `nlink=${initialCheck.lstat.nlink}` };
  }

  const active1 = detectActiveConcurrentTemp(initialCheck.parentReal, leafName);
  if (active1.active) {
    return { outcome: 'conflict', reason: 'active-concurrent-temp', detail: active1.detail };
  }

  const tmpPath = makeTempSiblingPath(initialCheck.absPath);
  let tmpFd = null;
  const cleanupTmp = () => {
    if (tmpFd !== null) {
      try { fs.closeSync(tmpFd); } catch {}
      tmpFd = null;
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
  };

  try {
    const fileMode = (initialCheck.lstat.mode & 0o777) || 0o666;
    tmpFd = fs.openSync(tmpPath, 'wx', fileMode);
    writeBufferAll(tmpFd, newBuf);
    fs.fsyncSync(tmpFd);
    fs.closeSync(tmpFd);
    tmpFd = null;

    const verifyTmpBuf = fs.readFileSync(tmpPath);
    if (verifyTmpBuf.length !== newBuf.length || sha256(verifyTmpBuf) !== newSha) {
      cleanupTmp();
      return { outcome: 'failed', reason: 'temp-verify-failed', detail: 'temporary file hash mismatch' };
    }

    if (typeof onBeforeRename === 'function') {
      onBeforeRename({ relPath, absPath: initialCheck.absPath, tmpPath });
    }

    // T2: 实际替换前最后一刻执行路径重检 + 活跃临时文件探测 + r+ 读写句柄重验哈希
    const active2 = detectActiveConcurrentTemp(initialCheck.parentReal, leafName);
    if (active2.active) {
      cleanupTmp();
      return { outcome: 'conflict', reason: 'active-concurrent-temp', detail: active2.detail };
    }

    const preRenameCheck = inspectDescendantPath(realVault, segments);
    if (preRenameCheck.state === 'missing-parent' || preRenameCheck.state === 'missing-file') {
      cleanupTmp();
      return { outcome: 'missing', reason: 'deleted-before-rename' };
    }
    if (preRenameCheck.state !== 'file') {
      cleanupTmp();
      return { outcome: 'failed', reason: preRenameCheck.reason, detail: preRenameCheck.detail };
    }
    if ((preRenameCheck.lstat.mode & 0o222) === 0) {
      cleanupTmp();
      return { outcome: 'failed', reason: 'readonly-target', detail: 'target file became read-only' };
    }
    if (typeof preRenameCheck.lstat.nlink === 'number' && preRenameCheck.lstat.nlink > 1) {
      cleanupTmp();
      return { outcome: 'failed', reason: 'hardlink-detected', detail: `nlink=${preRenameCheck.lstat.nlink}` };
    }

    let targetFd = null;
    let t2Buf;
    try {
      targetFd = fs.openSync(preRenameCheck.absPath, 'r+');
      const fst = fs.fstatSync(targetFd);
      if (!fst.isFile()) {
        cleanupTmp();
        return { outcome: 'failed', reason: 'not-a-regular-file', detail: 'fstat is not a regular file' };
      }
      if (typeof fst.nlink === 'number' && fst.nlink > 1) {
        cleanupTmp();
        return { outcome: 'failed', reason: 'hardlink-detected', detail: `nlink=${fst.nlink}` };
      }
      if (preRenameCheck.lstat.ino && fst.ino && (fst.ino !== preRenameCheck.lstat.ino || fst.dev !== preRenameCheck.lstat.dev)) {
        cleanupTmp();
        return { outcome: 'conflict', reason: 'inode-changed-before-rename', detail: 'file replaced concurrently' };
      }
      t2Buf = readAllFromFd(targetFd, fst.size);
    } catch (err) {
      cleanupTmp();
      return {
        outcome: 'failed',
        reason: 'target-locked-or-unwritable',
        detail: err instanceof Error ? err.message : String(err),
      };
    } finally {
      if (targetFd !== null) {
        try { fs.closeSync(targetFd); } catch {}
      }
    }

    const t2Sha = sha256(t2Buf);
    if (t2Sha !== expectedBeforeSha) {
      cleanupTmp();
      return {
        outcome: 'hash-changed',
        reason: 'modified-before-rename',
        currentSha256: t2Sha,
      };
    }

    try {
      fs.renameSync(tmpPath, preRenameCheck.absPath);
    } catch (err) {
      cleanupTmp();
      return {
        outcome: 'failed',
        reason: 'atomic-rename-failed',
        detail: err instanceof Error ? err.message : String(err),
      };
    }

    fsyncDirBestEffort(preRenameCheck.parentReal);

    if (typeof onAfterRenameBeforeVerify === 'function') {
      onAfterRenameBeforeVerify({ relPath, absPath: preRenameCheck.absPath });
    }

    // T3: 写后读回核对 —— 若不一致，绝不盲目写回旧备份覆盖外部新内容！
    let diskBuf;
    try {
      diskBuf = fs.readFileSync(preRenameCheck.absPath);
    } catch (err) {
      return {
        outcome: 'failed',
        reason: 'post-write-read-failed',
        detail: err instanceof Error ? err.message : String(err),
      };
    }
    const t3Sha = sha256(diskBuf);
    if (t3Sha !== newSha) {
      return {
        outcome: 'post-write-mismatch',
        reason: 'post-write-concurrent-modification',
        currentSha256: t3Sha,
        detail: 'file changed immediately after rename; kept current disk content without overwriting',
      };
    }

    return { outcome: 'replaced', absPath: preRenameCheck.absPath };
  } catch (err) {
    cleanupTmp();
    throw err;
  }
}

function loadVaultFormatOptions(vaultRoot) {
  const dataPath = path.join(vaultRoot, '.obsidian', 'plugins', PLUGIN_ID, 'data.json');
  const opts = { ...DEFAULT_OPTS };
  if (!fs.existsSync(dataPath)) return opts;
  let saved;
  try {
    saved = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
  } catch (err) {
    throw new Error(`Failed to read vault plugin settings (${dataPath}): ${err.message}`);
  }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
    throw new Error(`Invalid vault plugin settings (${dataPath}): expected JSON object`);
  }
  for (const k of Object.keys(DEFAULT_OPTS)) {
    if (typeof saved[k] === 'boolean') opts[k] = saved[k];
  }
  return opts;
}

function collectVaultMarkdownFiles(vaultRoot) {
  const realRoot = fs.realpathSync(vaultRoot);
  const files = [], skipped = [];
  const walk = dir => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch (err) { skipped.push({ relPath: path.relative(realRoot, dir), reason: `unreadable: ${err.message}` }); return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const relPath = path.relative(realRoot, full).replace(/\\/g, '/');
      let lst;
      try { lst = fs.lstatSync(full); } catch (err) { skipped.push({ relPath, reason: `lstat-failed: ${err.message}` }); continue; }
      if (lst.isSymbolicLink()) { skipped.push({ relPath, reason: 'symlink' }); continue; }
      let real;
      try { real = fs.realpathSync(full); } catch { skipped.push({ relPath, reason: 'unresolvable' }); continue; }
      if (!isUnderRoot(realRoot, real)) { skipped.push({ relPath, reason: 'outside-vault' }); continue; }
      if (lst.isDirectory()) {
        if (entry.name.startsWith('.')) { skipped.push({ relPath, reason: 'hidden-dir' }); continue; }
        walk(real);
        continue;
      }
      if (!lst.isFile() || !/\.md$/i.test(entry.name)) continue;
      if (entry.name.startsWith('.tet-tmp-') || entry.name.startsWith('.syncthing.')) {
        skipped.push({ relPath, reason: 'temp-file' });
        continue;
      }
      if (/\.excalidraw\.md$/i.test(entry.name)) { skipped.push({ relPath, reason: 'excalidraw-ext' }); continue; }
      if (/\.sync-conflict-/i.test(entry.name)) { skipped.push({ relPath, reason: 'sync-conflict' }); continue; }
      let buf;
      try { buf = fs.readFileSync(real); }
      catch (err) { skipped.push({ relPath, reason: `unreadable: ${err.message}` }); continue; }
      if (buf.includes(0)) { skipped.push({ relPath, reason: 'nul-byte' }); continue; }
      let text;
      try { text = UTF8_FATAL.decode(buf); }
      catch { skipped.push({ relPath, reason: 'invalid-utf8' }); continue; }
      if (hasExcalidrawFrontmatter(text)) { skipped.push({ relPath, reason: 'excalidraw-frontmatter' }); continue; }
      files.push({ relPath, absPath: real, buf, text });
    }
  };
  walk(realRoot);
  return { realRoot, files, skipped };
}

function verifyByteConservation(before, after, inserted, formatFn, opts) {
  if (before.startsWith('\uFEFF') !== after.startsWith('\uFEFF')) {
    throw new Error('BOM conservation violated');
  }
  const hasCRLF = /\r\n/.test(before), hasBareLF = /(?<!\r)\n/.test(before);
  if (hasCRLF && !hasBareLF && /(?<!\r)\n/.test(after)) {
    throw new Error('Pure CRLF style conservation violated');
  }
  if (!hasCRLF && hasBareLF && /\r\n/.test(after)) {
    throw new Error('Pure LF style conservation violated');
  }
  const bLines = before.replace(/\r\n/g, '\n').split('\n');
  const aLines = after.replace(/\r\n/g, '\n').split('\n');
  if (aLines.length - bLines.length !== inserted) {
    throw new Error(`Line delta mismatch: expected +${inserted}, got +${aLines.length - bLines.length}`);
  }
  const bNonEmpty = bLines.filter(l => l.length > 0);
  const aNonEmpty = aLines.filter(l => l.length > 0);
  if (bNonEmpty.length !== aNonEmpty.length) {
    throw new Error(`Non-empty line count mismatch: ${bNonEmpty.length} vs ${aNonEmpty.length}`);
  }
  for (let i = 0; i < bNonEmpty.length; i++) {
    if (bNonEmpty[i] !== aNonEmpty[i]) {
      throw new Error(`Non-empty line ${i} byte mismatch`);
    }
  }
  if (formatFn) {
    const second = formatFn(after, opts);
    if (second.inserted !== 0 || second.text !== after) {
      throw new Error(`Idempotence violated: second pass inserted=${second.inserted}`);
    }
  }
  return true;
}

function batchFormatVault(vaultRoot, { apply = false, formatNote, now = new Date(), hooks = null } = {}) {
  if (typeof formatNote !== 'function') throw new Error('formatNote function is required');
  if (!vaultRoot || typeof vaultRoot !== 'string' || !fs.existsSync(vaultRoot)) {
    throw new Error(`Vault directory not found: ${vaultRoot}`);
  }
  const rootLstat = fs.lstatSync(vaultRoot);
  if (rootLstat.isSymbolicLink()) throw new Error(`Refusing symlink vaultRoot: ${vaultRoot}`);
  if (!rootLstat.isDirectory()) throw new Error(`Vault path is not a directory: ${vaultRoot}`);

  const realRoot = fs.realpathSync(vaultRoot);
  const releaseLock = apply ? acquireVaultLock(realRoot, 'batch-format') : null;

  try {
    const options = loadVaultFormatOptions(realRoot);
    const { files, skipped } = collectVaultMarkdownFiles(realRoot);
    if (hooks && typeof hooks.afterScan === 'function') {
      hooks.afterScan({ realRoot, files });
    }

    const entries = [];
    const persistedEntries = [];
    const conflictFiles = [];
    const failedFiles = [];
    let changed = 0, unchanged = 0, totalInserted = 0, backupDir = null;

    const ensureBackupDir = () => {
      if (backupDir) return backupDir;
      const backupsBase = ensureSafeSubdir(realRoot, ['.obsidian', 'plugins', PLUGIN_ID, 'backups']);
      const stamp = formatStamp(now);
      let candidateName = `batch-format-${stamp}`;
      let dir = path.join(backupsBase, candidateName);
      let suffix = 1;
      while (fs.existsSync(dir)) {
        candidateName = `batch-format-${stamp}-${suffix++}`;
        dir = path.join(backupsBase, candidateName);
      }
      backupDir = ensureSafeSubdir(backupsBase, [candidateName]);
      return backupDir;
    };

    const persistManifest = incomplete => {
      if (!backupDir) return;
      const manifest = {
        schema: SUPPORTED_MANIFEST_SCHEMA,
        vaultRoot: realRoot,
        createdAt: now.toISOString(),
        options,
        ...(incomplete ? { incomplete: true } : {}),
        files: persistedEntries,
      };
      const manifestBuf = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
      atomicWriteBuffer(path.join(backupDir, '_manifest.json'), manifestBuf);
    };

    for (const f of files) {
      const relCheck = validateVaultRelPath(f.relPath);
      if (!relCheck.ok) {
        failedFiles.push({ relPath: f.relPath, reason: relCheck.reason, detail: relCheck.detail });
        continue;
      }

      const res = formatNote(f.text, options);
      if (res.inserted === 0 && res.text === f.text) {
        unchanged++;
        continue;
      }

      verifyByteConservation(f.text, res.text, res.inserted, formatNote, options);
      const beforeHash = sha256(f.buf);
      const afterBuf = Buffer.from(res.text, 'utf8');
      const decodedAfter = UTF8_FATAL.decode(afterBuf);
      if (decodedAfter !== res.text) {
        throw new Error(`UTF-8 roundtrip mismatch for ${f.relPath}`);
      }
      verifyByteConservation(f.text, decodedAfter, res.inserted, formatNote, options);
      const afterHash = sha256(afterBuf);
      const entry = { relPath: f.relPath, sha256Before: beforeHash, sha256After: afterHash, inserted: res.inserted };

      if (!apply) {
        changed++;
        totalInserted += res.inserted;
        entries.push(entry);
        continue;
      }

      const t1Check = inspectDescendantPath(realRoot, relCheck.segments);
      if (t1Check.state === 'missing-parent' || t1Check.state === 'missing-file') {
        conflictFiles.push({ relPath: f.relPath, reason: 'deleted-before-write', detail: 'file disappeared after scan' });
        continue;
      }
      if (t1Check.state !== 'file') {
        failedFiles.push({ relPath: f.relPath, reason: t1Check.reason, detail: t1Check.detail });
        continue;
      }
      const activeT1 = detectActiveConcurrentTemp(t1Check.parentReal, relCheck.segments[relCheck.segments.length - 1]);
      if (activeT1.active) {
        conflictFiles.push({ relPath: f.relPath, reason: 'active-concurrent-temp', detail: activeT1.detail });
        continue;
      }

      let t1Buf;
      try {
        t1Buf = fs.readFileSync(t1Check.absPath);
      } catch (err) {
        failedFiles.push({ relPath: f.relPath, reason: 'unreadable-before-write', detail: err.message });
        continue;
      }
      const t1Sha = sha256(t1Buf);
      if (t1Sha !== beforeHash) {
        conflictFiles.push({
          relPath: f.relPath,
          reason: 'modified-before-write',
          currentSha256: t1Sha,
          expectedSha256Before: beforeHash,
        });
        continue;
      }

      // WAL: 修改任何原文件前，必须先原子落盘校验备份文件并持久化 _manifest.json (incomplete: true)
      const bRoot = ensureBackupDir();
      const backupParent = relCheck.segments.length > 1
        ? ensureSafeSubdir(bRoot, relCheck.segments.slice(0, -1))
        : bRoot;
      const backupFile = path.join(backupParent, relCheck.segments[relCheck.segments.length - 1]);
      atomicWriteBuffer(backupFile, f.buf);
      if (sha256(fs.readFileSync(backupFile)) !== beforeHash) {
        failedFiles.push({ relPath: f.relPath, reason: 'backup-integrity-failed', backupPath: backupFile });
        continue;
      }

      persistedEntries.push(entry);
      persistManifest(true);

      const revertPreRegisteredWal = () => {
        const idx = persistedEntries.indexOf(entry);
        if (idx >= 0) persistedEntries.splice(idx, 1);
        try {
          if (fs.existsSync(backupFile)) fs.unlinkSync(backupFile);
        } catch {}
        if (persistedEntries.length > 0) {
          persistManifest(true);
        } else {
          try {
            const mf = path.join(bRoot, '_manifest.json');
            if (fs.existsSync(mf)) fs.unlinkSync(mf);
          } catch {}
        }
      };

      const rep = safeAtomicReplaceTarget({
        realVault: realRoot,
        segments: relCheck.segments,
        relPath: f.relPath,
        expectedBeforeSha: beforeHash,
        newBuf: afterBuf,
        newSha: afterHash,
        onBeforeRename: hooks && typeof hooks.beforeRename === 'function'
          ? ctx => hooks.beforeRename({ ...ctx, backupDir: bRoot, backupFile })
          : null,
        onAfterRenameBeforeVerify: hooks && typeof hooks.afterRenameBeforeVerify === 'function'
          ? ctx => hooks.afterRenameBeforeVerify({ ...ctx, backupDir: bRoot, backupFile })
          : null,
      });

      if (rep.outcome === 'replaced') {
        changed++;
        totalInserted += res.inserted;
        entries.push(entry);
      } else if (rep.outcome === 'hash-changed' || rep.outcome === 'missing' || rep.outcome === 'conflict') {
        revertPreRegisteredWal();
        conflictFiles.push({
          relPath: f.relPath,
          reason: rep.reason,
          ...(rep.currentSha256 ? { currentSha256: rep.currentSha256 } : {}),
          ...(rep.detail ? { detail: rep.detail } : {}),
        });
      } else if (rep.outcome === 'post-write-mismatch') {
        // rename 后检测到外部瞬间并发改写：严禁回写旧 f.buf，保留原始备份记录供人工比对
        conflictFiles.push({
          relPath: f.relPath,
          reason: rep.reason,
          currentSha256: rep.currentSha256,
          detail: rep.detail,
          backupPath: backupFile,
        });
      } else {
        revertPreRegisteredWal();
        failedFiles.push({
          relPath: f.relPath,
          reason: rep.reason,
          ...(rep.detail ? { detail: rep.detail } : {}),
        });
      }
    }

    if (apply && backupDir) {
      if (persistedEntries.length > 0) {
        persistManifest(false);
      } else {
        try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch {}
        backupDir = null;
      }
    }

    const ok = conflictFiles.length === 0 && failedFiles.length === 0;
    const status = ok ? 'ok' : (changed > 0 ? 'partial' : 'failed');
    return {
      ok,
      status,
      vaultRoot: realRoot,
      mode: apply ? 'apply' : 'dry-run',
      options,
      scanned: files.length,
      skipped: skipped.length,
      skippedDetails: skipped,
      unchanged,
      changed,
      totalInserted,
      conflicts: conflictFiles.length,
      failed: failedFiles.length,
      conflictFiles,
      failedFiles,
      issues: [...conflictFiles, ...failedFiles],
      backupDir,
      entries,
    };
  } finally {
    if (releaseLock) releaseLock();
  }
}

function loadAndValidateManifest(backupDir) {
  if (!backupDir || typeof backupDir !== 'string') {
    throw new Error('Backup directory path is required');
  }
  let bkLst;
  try {
    bkLst = fs.lstatSync(backupDir);
  } catch (err) {
    throw new Error(`Cannot access backup directory (${backupDir}): ${err.message}`);
  }
  if (bkLst.isSymbolicLink()) {
    throw new Error(`Refusing symlink backup directory: ${backupDir}`);
  }
  if (!bkLst.isDirectory()) {
    throw new Error(`Backup path is not a directory: ${backupDir}`);
  }
  const realBackup = fs.realpathSync(backupDir);
  const manifestPath = path.join(realBackup, '_manifest.json');

  let mfLst;
  try {
    mfLst = fs.lstatSync(manifestPath);
  } catch {
    throw new Error(`Missing _manifest.json in ${backupDir}`);
  }
  if (mfLst.isSymbolicLink() || !mfLst.isFile()) {
    throw new Error(`Invalid _manifest.json (not a regular file) in ${backupDir}`);
  }

  let manifest;
  try {
    const raw = UTF8_FATAL.decode(fs.readFileSync(manifestPath));
    manifest = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Failed to parse _manifest.json in ${backupDir}: ${err.message}`);
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error(`Invalid _manifest.json in ${backupDir}: expected JSON object`);
  }
  if (manifest.schema !== SUPPORTED_MANIFEST_SCHEMA) {
    throw new Error(
      `Unsupported manifest schema "${String(manifest.schema)}" in ${backupDir} (expected schema ${SUPPORTED_MANIFEST_SCHEMA})`,
    );
  }
  if (typeof manifest.vaultRoot !== 'string' || !manifest.vaultRoot.trim()) {
    throw new Error(`Invalid _manifest.json in ${backupDir}: missing vaultRoot`);
  }

  let vLst;
  try {
    vLst = fs.lstatSync(manifest.vaultRoot);
  } catch (err) {
    throw new Error(`Manifest vaultRoot unavailable (${manifest.vaultRoot}): ${err.message}`);
  }
  if (vLst.isSymbolicLink()) {
    throw new Error(`Refusing symlink vaultRoot in manifest: ${manifest.vaultRoot}`);
  }
  if (!vLst.isDirectory()) {
    throw new Error(`Manifest vaultRoot is not a directory: ${manifest.vaultRoot}`);
  }
  const realVault = fs.realpathSync(manifest.vaultRoot);

  if (!Array.isArray(manifest.files)) {
    throw new Error(`Invalid _manifest.json in ${backupDir}: files must be an array`);
  }

  const seenPaths = new Set();
  for (let i = 0; i < manifest.files.length; i++) {
    const item = manifest.files[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`Invalid manifest entry at index ${i}: expected object`);
    }
    if (typeof item.relPath !== 'string' || !item.relPath.trim()) {
      throw new Error(`Invalid manifest entry at index ${i}: missing relPath`);
    }
    const normKey = item.relPath.replace(/\\/g, '/').toLowerCase();
    if (seenPaths.has(normKey)) {
      throw new Error(`Invalid _manifest.json in ${backupDir}: duplicate file entry "${item.relPath}"`);
    }
    seenPaths.add(normKey);
  }

  return { realBackup, realVault, manifest };
}

function rollbackBackup(backupDir, { hooks = null } = {}) {
  const { realBackup, realVault, manifest } = loadAndValidateManifest(backupDir);
  const releaseLock = acquireVaultLock(realVault, 'rollback');

  try {
    const restoredFiles = [];
    const alreadyRestoredFiles = [];
    const conflictFiles = [];
    const missingFiles = [];
    const failedFiles = [];

    for (const item of manifest.files) {
      const relPath = item.relPath;
      const relCheck = validateVaultRelPath(relPath);
      if (!relCheck.ok) {
        failedFiles.push({
          category: 'failed',
          relPath,
          reason: relCheck.reason,
          detail: relCheck.detail,
        });
        continue;
      }

      if (!isValidSha256(item.sha256Before) || !isValidSha256(item.sha256After)) {
        failedFiles.push({
          category: 'failed',
          relPath,
          reason: 'missing-or-invalid-hash-metadata',
          detail: 'both sha256Before and sha256After (64-char hex) are required for safe automatic rollback; restore manually',
          backupPath: path.join(realBackup, ...relCheck.segments),
        });
        continue;
      }
      const shaBefore = item.sha256Before.toLowerCase();
      const shaAfter = item.sha256After.toLowerCase();

      // 前置校验备份源完整性，防止损坏备份被 alreadyRestored 吞掉或误写回库
      const srcCheck = inspectDescendantPath(realBackup, relCheck.segments);
      if (srcCheck.state === 'missing-parent' || srcCheck.state === 'missing-file') {
        failedFiles.push({
          category: 'failed',
          relPath,
          reason: 'backup-file-missing',
          detail: 'backup source file does not exist',
        });
        continue;
      }
      if (srcCheck.state !== 'file') {
        failedFiles.push({
          category: 'failed',
          relPath,
          reason: `backup-${srcCheck.reason}`,
          detail: srcCheck.detail,
        });
        continue;
      }

      let origBuf;
      try {
        origBuf = fs.readFileSync(srcCheck.absPath);
      } catch (err) {
        failedFiles.push({
          category: 'failed',
          relPath,
          reason: 'backup-unreadable',
          detail: err.message,
          backupPath: srcCheck.absPath,
        });
        continue;
      }
      if (sha256(origBuf) !== shaBefore) {
        failedFiles.push({
          category: 'failed',
          relPath,
          reason: 'backup-checksum-mismatch',
          detail: 'backup file bytes do not match manifest sha256Before',
          backupPath: srcCheck.absPath,
        });
        continue;
      }

      const dstCheck = inspectDescendantPath(realVault, relCheck.segments);
      if (dstCheck.state === 'missing-parent' || dstCheck.state === 'missing-file') {
        missingFiles.push({
          category: 'missing',
          relPath,
          reason: dstCheck.reason,
          detail: 'target file was deleted or moved; skipped without recreating',
          backupPath: srcCheck.absPath,
        });
        continue;
      }
      if (dstCheck.state !== 'file') {
        failedFiles.push({
          category: 'failed',
          relPath,
          reason: dstCheck.reason,
          detail: dstCheck.detail,
          backupPath: srcCheck.absPath,
        });
        continue;
      }

      let currentBuf;
      try {
        currentBuf = fs.readFileSync(dstCheck.absPath);
      } catch (err) {
        failedFiles.push({
          category: 'failed',
          relPath,
          reason: 'target-unreadable',
          detail: err.message,
          backupPath: srcCheck.absPath,
        });
        continue;
      }

      // 优先判 shaBefore，保证幂等跳过与 before===after 退化条目零写盘
      const currentSha = sha256(currentBuf);
      if (currentSha === shaBefore) {
        alreadyRestoredFiles.push({ relPath });
        continue;
      }

      if (currentSha !== shaAfter) {
        conflictFiles.push({
          category: 'conflict',
          relPath,
          reason: 'modified-after-format',
          detail: 'note was modified after batch formatting; kept current note untouched',
          currentSha256: currentSha,
          expectedSha256After: shaAfter,
          backupPath: srcCheck.absPath,
        });
        continue;
      }

      const rep = safeAtomicReplaceTarget({
        realVault,
        segments: relCheck.segments,
        relPath,
        expectedBeforeSha: shaAfter,
        newBuf: origBuf,
        newSha: shaBefore,
        onBeforeRename: hooks && typeof hooks.beforeRollbackRename === 'function'
          ? ctx => hooks.beforeRollbackRename({ ...ctx, backupPath: srcCheck.absPath })
          : null,
        onAfterRenameBeforeVerify: hooks && typeof hooks.afterRollbackRenameBeforeVerify === 'function'
          ? ctx => hooks.afterRollbackRenameBeforeVerify({ ...ctx, backupPath: srcCheck.absPath })
          : null,
      });

      if (rep.outcome === 'replaced') {
        restoredFiles.push({ relPath });
      } else if (rep.outcome === 'hash-changed') {
        if (rep.currentSha256 === shaBefore) {
          alreadyRestoredFiles.push({ relPath });
        } else {
          conflictFiles.push({
            category: 'conflict',
            relPath,
            reason: 'modified-during-rollback',
            detail: 'note changed concurrently before atomic replace; kept current note untouched',
            currentSha256: rep.currentSha256,
            expectedSha256After: shaAfter,
            backupPath: srcCheck.absPath,
          });
        }
      } else if (rep.outcome === 'missing') {
        missingFiles.push({
          category: 'missing',
          relPath,
          reason: rep.reason,
          detail: 'target file disappeared during rollback; not recreated',
          backupPath: srcCheck.absPath,
        });
      } else if (rep.outcome === 'conflict' || rep.outcome === 'post-write-mismatch') {
        conflictFiles.push({
          category: 'conflict',
          relPath,
          reason: rep.reason,
          detail: rep.detail || 'concurrent write activity detected; kept current note untouched',
          ...(rep.currentSha256 ? { currentSha256: rep.currentSha256 } : {}),
          backupPath: srcCheck.absPath,
        });
      } else {
        failedFiles.push({
          category: 'failed',
          relPath,
          reason: rep.reason,
          detail: rep.detail,
          backupPath: srcCheck.absPath,
        });
      }
    }

    const issues = [...conflictFiles, ...missingFiles, ...failedFiles];
    const ok = issues.length === 0;
    const status = ok
      ? 'ok'
      : (restoredFiles.length > 0 || alreadyRestoredFiles.length > 0 ? 'partial' : 'failed');

    return {
      ok,
      status,
      vaultRoot: realVault,
      backupDir: realBackup,
      incompleteManifest: Boolean(manifest.incomplete),
      total: manifest.files.length,
      restored: restoredFiles.length,
      alreadyRestored: alreadyRestoredFiles.length,
      conflicts: conflictFiles.length,
      missing: missingFiles.length,
      failed: failedFiles.length,
      restoredFiles,
      alreadyRestoredFiles,
      conflictFiles,
      missingFiles,
      failedFiles,
      issues,
    };
  } finally {
    releaseLock();
  }
}

function formatRollbackTextReport(res) {
  const tag = res.ok ? 'ROLLBACK OK' : (res.status === 'partial' ? 'ROLLBACK PARTIAL' : 'ROLLBACK FAILED');
  const lines = [
    `[${tag}] vault=${res.vaultRoot} backup=${res.backupDir}: total=${res.total} restored=${res.restored} alreadyRestored=${res.alreadyRestored} conflicts=${res.conflicts} missing=${res.missing} failed=${res.failed}${res.incompleteManifest ? ' (incomplete-manifest)' : ''}`,
  ];
  for (const item of res.conflictFiles) {
    lines.push(`  [CONFLICT] ${item.relPath}: ${item.reason}${item.backupPath ? ` (current file kept; backup at ${item.backupPath})` : ''}`);
  }
  for (const item of res.missingFiles) {
    lines.push(`  [MISSING] ${item.relPath}: ${item.reason}${item.backupPath ? ` (not recreated; backup at ${item.backupPath})` : ''}`);
  }
  for (const item of res.failedFiles) {
    lines.push(`  [FAILED] ${item.relPath}: ${item.reason}${item.detail ? ` - ${item.detail}` : ''}${item.backupPath ? ` (backup at ${item.backupPath})` : ''}`);
  }
  return lines.join('\n');
}

async function main() {
  const args = process.argv.slice(2);
  const hasFlag = f => args.includes(f);
  const argVal = f => {
    const i = args.indexOf(f);
    const v = i >= 0 ? args[i + 1] : null;
    return v && !v.startsWith('--') ? v : null;
  };
  const asJson = hasFlag('--json');

  if ( args.includes('--rollback') ) {
    const rollbackDir = argVal('--rollback');
    if (!rollbackDir) throw new Error('Missing backup directory argument after --rollback');
    try {
      const res = rollbackBackup(rollbackDir);
      console.log(asJson ? JSON.stringify(res, null, 2) : formatRollbackTextReport(res));
      if (!res.ok) {
        process.exitCode = res.failed > 0 ? 1 : 2;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (asJson) {
        console.log(JSON.stringify({ ok: false, status: 'failed', backupDir: rollbackDir, error: msg }, null, 2));
      } else {
        console.error(`[ROLLBACK ERROR] ${msg}`);
      }
      process.exitCode = 1;
    }
    return;
  }

  const apply = hasFlag('--apply');
  if (apply && !hasFlag('--confirm')) {
    throw new Error('Refusing --apply without explicit --confirm flag');
  }

  const { formatNote } = await import(pathToFileURL(path.resolve(__dirname, '../src/doc-model.mjs')).href);
  const explicitVault = argVal('--vault');
  let vaults = [];
  if (explicitVault) {
    vaults = [{ name: path.basename(explicitVault), path: path.resolve(explicitVault) }];
  } else {
    const cfgPath = path.resolve(__dirname, '../.local-vaults.json');
    if (!fs.existsSync(cfgPath)) throw new Error('Missing .local-vaults.json (or pass --vault <dir>)');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    vaults = cfg.vaults || [];
  }

  const reports = [];
  let anyError = false;
  let anyConflict = false;

  for (const v of vaults) {
    if (!fs.existsSync(v.path)) {
      anyError = true;
      reports.push({ ok: false, status: 'failed', name: v.name, vaultRoot: v.path, error: 'vault path not found' });
      continue;
    }
    try {
      const r = batchFormatVault(v.path, { apply, formatNote });
      if (r.failed > 0) anyError = true;
      if (r.conflicts > 0) anyConflict = true;
      reports.push({ name: v.name, ...r });
    } catch (err) {
      anyError = true;
      reports.push({
        ok: false,
        status: 'failed',
        name: v.name,
        vaultRoot: v.path,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (asJson) {
    console.log(JSON.stringify(reports, null, 2));
  } else {
    for (const r of reports) {
      if (r.error) {
        console.log(`[ERROR] ${r.name} (${r.vaultRoot}): ${r.error}`);
        continue;
      }
      const tag = r.ok ? r.mode.toUpperCase() : `${r.mode.toUpperCase()} ${r.status.toUpperCase()}`;
      console.log(
        `[${tag}] ${r.name} (${r.vaultRoot}): scanned=${r.scanned} changed=${r.changed} unchanged=${r.unchanged} skipped=${r.skipped} conflicts=${r.conflicts} failed=${r.failed} insertedBlankLines=${r.totalInserted}${r.backupDir ? ' backup=' + r.backupDir : ''}`,
      );
      for (const c of r.conflictFiles || []) {
        console.log(`  [CONFLICT] ${c.relPath}: ${c.reason}${c.detail ? ` - ${c.detail}` : ''}`);
      }
      for (const f of r.failedFiles || []) {
        console.log(`  [FAILED] ${f.relPath}: ${f.reason}${f.detail ? ` - ${f.detail}` : ''}`);
      }
    }
  }

  if (anyError) process.exitCode = 1;
  else if (anyConflict) process.exitCode = 2;
}

if (require.main === module) {
  main().catch(err => {
    console.error('[BATCH-FORMAT ERROR]', err.message || err);
    process.exitCode = 1;
  });
}

module.exports = {
  collectVaultMarkdownFiles,
  verifyByteConservation,
  batchFormatVault,
  rollbackBackup,
  loadVaultFormatOptions,
  validateVaultRelPath,
  loadAndValidateManifest,
};
