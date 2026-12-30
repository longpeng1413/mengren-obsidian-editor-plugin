const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const PLUGIN_ID = 'trader-editor-tools';
const DEFAULT_OPTS = { splitProseLines: true, looseLists: true, splitIndentedListParagraphs: true };
// ignoreBOM: true 防止 TextDecoder 剥离原文件 UTF-8 BOM
const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');
const normReal = p => path.resolve(p).toLowerCase();
const isUnderRoot = (realRoot, realPath) => {
  const r = normReal(realRoot), p = normReal(realPath);
  return p === r || p.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
};

function formatStamp(now = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

const hasExcalidrawFrontmatter = text => {
  const m = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text.slice(0, 8192));
  return !!m && /^excalidraw-plugin[ \t]*:/m.test(m[1]);
};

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
      if (/\.excalidraw\.md$/i.test(entry.name)) { skipped.push({ relPath, reason: 'excalidraw-ext' }); continue; }
      if (/\.sync-conflict-/i.test(entry.name)) { skipped.push({ relPath, reason: 'sync-conflict' }); continue; }
      const buf = fs.readFileSync(real);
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

function batchFormatVault(vaultRoot, { apply = false, formatNote, now = new Date() } = {}) {
  if (typeof formatNote !== 'function') throw new Error('formatNote function is required');
  const options = loadVaultFormatOptions(vaultRoot);
  const { realRoot, files, skipped } = collectVaultMarkdownFiles(vaultRoot);
  const entries = [];
  let changed = 0, unchanged = 0, totalInserted = 0, backupDir = null;

  const ensureBackupDir = () => {
    if (backupDir) return backupDir;
    const base = path.join(realRoot, '.obsidian', 'plugins', PLUGIN_ID, 'backups');
    let dir = path.join(base, `batch-format-${formatStamp(now)}`);
    let suffix = 1;
    while (fs.existsSync(dir)) dir = path.join(base, `batch-format-${formatStamp(now)}-${suffix++}`);
    fs.mkdirSync(dir, { recursive: true });
    backupDir = dir;
    return backupDir;
  };

  let failed = false;
  try {
    for (const f of files) {
      const res = formatNote(f.text, options);
      if (res.inserted === 0 && res.text === f.text) {
        unchanged++;
        continue;
      }
      verifyByteConservation(f.text, res.text, res.inserted, formatNote, options);
      const beforeHash = sha256(f.buf);
      const afterBuf = Buffer.from(res.text, 'utf8');
      const afterHash = sha256(afterBuf);
      const entry = { relPath: f.relPath, sha256Before: beforeHash, sha256After: afterHash, inserted: res.inserted };

      if (apply) {
        const bRoot = ensureBackupDir();
        const backupFile = path.join(bRoot, ...f.relPath.split('/'));
        fs.mkdirSync(path.dirname(backupFile), { recursive: true });
        fs.writeFileSync(backupFile, f.buf);
        if (sha256(fs.readFileSync(backupFile)) !== beforeHash) {
          throw new Error(`Backup integrity failed for ${f.relPath}`);
        }
        const tmpPath = `${f.absPath}.tet-tmp-${process.pid}`;
        try {
          fs.writeFileSync(tmpPath, afterBuf);
          fs.renameSync(tmpPath, f.absPath);
        } catch (err) {
          if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true });
          throw err;
        }
        const diskBuf = fs.readFileSync(f.absPath);
        const diskText = UTF8_FATAL.decode(diskBuf);
        if (sha256(diskBuf) !== afterHash) {
          fs.writeFileSync(f.absPath, f.buf);
          throw new Error(`Post-write hash mismatch for ${f.relPath}; rolled back`);
        }
        try {
          verifyByteConservation(f.text, diskText, res.inserted, formatNote, options);
        } catch (err) {
          fs.writeFileSync(f.absPath, f.buf);
          throw err;
        }
      }

      changed++;
      totalInserted += res.inserted;
      entries.push(entry);
    }
  } catch (err) {
    failed = true;
    throw err;
  } finally {
    if (apply && backupDir && entries.length) {
      const manifest = {
        schema: 1,
        vaultRoot: realRoot,
        createdAt: now.toISOString(),
        options,
        ...(failed ? { incomplete: true } : {}),
        files: entries,
      };
      fs.writeFileSync(path.join(backupDir, '_manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    }
  }

  return {
    vaultRoot: realRoot,
    mode: apply ? 'apply' : 'dry-run',
    options,
    scanned: files.length,
    skipped: skipped.length,
    skippedDetails: skipped,
    unchanged,
    changed,
    totalInserted,
    backupDir,
    entries,
  };
}

function rollbackBackup(backupDir) {
  const realBackup = fs.realpathSync(backupDir);
  const manifestPath = path.join(realBackup, '_manifest.json');
  if (!fs.existsSync(manifestPath)) throw new Error(`Missing _manifest.json in ${backupDir}`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const realVault = fs.realpathSync(manifest.vaultRoot);
  let restored = 0;
  for (const item of manifest.files || []) {
    const src = path.join(realBackup, ...item.relPath.split('/'));
    const dst = path.join(realVault, ...item.relPath.split('/'));
    const dstParent = fs.realpathSync(path.dirname(dst));
    if (!isUnderRoot(realVault, dstParent)) throw new Error(`Refusing rollback outside vault: ${item.relPath}`);
    const origBuf = fs.readFileSync(src);
    if (sha256(origBuf) !== item.sha256Before) throw new Error(`Backup checksum mismatch for ${item.relPath}`);
    fs.writeFileSync(dst, origBuf);
    if (sha256(fs.readFileSync(dst)) !== item.sha256Before) throw new Error(`Rollback verify failed for ${item.relPath}`);
    restored++;
  }
  return { restored, vaultRoot: realVault, backupDir: realBackup };
}

async function main() {
  const args = process.argv.slice(2);
  const hasFlag = f => args.includes(f);
  const argVal = f => { const i = args.indexOf(f), v = i >= 0 ? args[i + 1] : null; return v && !v.startsWith('--') ? v : null; };

  const rollbackDir = argVal('--rollback');
  if (rollbackDir) {
    const res = rollbackBackup(rollbackDir);
    console.log(hasFlag('--json') ? JSON.stringify(res, null, 2) : `Rolled back ${res.restored} files to ${res.vaultRoot}`);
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
  for (const v of vaults) {
    if (!fs.existsSync(v.path)) {
      reports.push({ name: v.name, vaultRoot: v.path, error: 'vault path not found' });
      continue;
    }
    const r = batchFormatVault(v.path, { apply, formatNote });
    reports.push({ name: v.name, ...r });
  }

  if (hasFlag('--json')) {
    console.log(JSON.stringify(reports, null, 2));
  } else {
    for (const r of reports) {
      if (r.error) { console.log(`[SKIP] ${r.name}: ${r.error}`); continue; }
      console.log(`[${r.mode.toUpperCase()}] ${r.name} (${r.vaultRoot}): scanned=${r.scanned} changed=${r.changed} unchanged=${r.unchanged} skipped=${r.skipped} insertedBlankLines=${r.totalInserted}${r.backupDir ? ' backup=' + r.backupDir : ''}`);
    }
  }
}

if (require.main === module) {
  main().catch(err => {
    console.error('[BATCH-FORMAT ERROR]', err.message || err);
    process.exitCode = 1;
  });
}

module.exports = { collectVaultMarkdownFiles, verifyByteConservation, batchFormatVault, rollbackBackup, loadVaultFormatOptions };
