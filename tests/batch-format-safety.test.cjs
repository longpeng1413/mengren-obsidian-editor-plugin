const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const SCRIPT_PATH = path.resolve(__dirname, '../scripts/batch-format-vaults.cjs');
const {
  collectVaultMarkdownFiles,
  batchFormatVault,
  rollbackBackup,
} = require(SCRIPT_PATH);

let formatNote;
test.before(async () => {
  ({ formatNote } = await import(pathToFileURL(path.resolve(__dirname, '../src/doc-model.mjs')).href));
});

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');

function assertBytesEqual(filePath, expectedBuf, msg) {
  assert.ok(fs.existsSync(filePath), `${msg || filePath}: expected file to exist`);
  const actual = fs.readFileSync(filePath);
  assert.equal(
    Buffer.compare(actual, expectedBuf),
    0,
    `${msg || filePath}: byte mismatch (actual=${actual.length}B sha=${sha256(actual).slice(0, 12)}, expected=${expectedBuf.length}B sha=${sha256(expectedBuf).slice(0, 12)})`,
  );
}

function withTempVault(fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tet-safety-'));
  const vault = path.join(base, 'vault');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(path.join(vault, '.obsidian', 'plugins', 'trader-editor-tools'), { recursive: true });
  fs.mkdirSync(path.join(vault, 'notes'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(
    path.join(vault, '.obsidian', 'plugins', 'trader-editor-tools', 'data.json'),
    JSON.stringify({ splitProseLines: true, looseLists: true, splitIndentedListParagraphs: true }),
    'utf8',
  );
  try {
    return fn({ base, vault, outside });
  } finally {
    // 安全卸载可能存在的 Windows 目录联接/符号链接后再清理临时目录
    const unlinkLinks = dir => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        let lst;
        try { lst = fs.lstatSync(full); } catch { continue; }
        if (lst.isSymbolicLink()) {
          try { fs.unlinkSync(full); } catch { fs.rmdirSync(full); }
        } else if (lst.isDirectory()) {
          unlinkLinks(full);
        }
      }
    };
    unlinkLinks(base);
    fs.rmSync(base, { recursive: true, force: true });
  }
}

function runCli(args) {
  return spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    encoding: 'utf8',
    windowsHide: true,
  });
}

test('① 正常格式化后回滚：逐字节恢复为原始内容（含 CLI --json 与退出码 0）', () => {
  withTempVault(({ vault }) => {
    const p1 = path.join(vault, 'notes', 'alpha.md');
    const p2 = path.join(vault, 'notes', 'unchanged.md');
    const orig1 = Buffer.from('# 交易计划\n第一段入场逻辑\n第二段风控止损\n- 条件甲\n- 条件乙\n', 'utf8');
    const orig2 = Buffer.from('# 已规范笔记\n\n无需插入空行的独立段落。\n', 'utf8');
    fs.writeFileSync(p1, orig1);
    fs.writeFileSync(p2, orig2);

    const applied = batchFormatVault(vault, { apply: true, formatNote });
    assert.equal(applied.ok, true);
    assert.equal(applied.changed, 1);
    assert.equal(applied.unchanged, 1);
    assert.ok(applied.backupDir);
    assert.notEqual(Buffer.compare(fs.readFileSync(p1), orig1), 0);
    assertBytesEqual(p2, orig2, 'unchanged file untouched');

    const cli = runCli(['--rollback', applied.backupDir, '--json']);
    assert.equal(cli.status, 0, `expected exit 0, stderr=${cli.stderr}`);
    const rb = JSON.parse(cli.stdout);
    assert.equal(rb.ok, true);
    assert.equal(rb.restored, 1);
    assert.equal(rb.alreadyRestored, 0);
    assert.equal(rb.conflicts, 0);
    assert.equal(rb.missing, 0);
    assert.equal(rb.failed, 0);

    assertBytesEqual(p1, orig1, 'alpha.md restored byte-for-byte');
    assertBytesEqual(p2, orig2, 'unchanged.md remains byte-for-byte');
  });
});

test('② 格式化后手动添加中文批注：回滚时完整保留批注、报告冲突、备份保留且退出码非 0', () => {
  withTempVault(({ vault }) => {
    const notePath = path.join(vault, 'notes', 'review.md');
    const origBuf = Buffer.from('第一行观察\n第二行结论\n', 'utf8');
    fs.writeFileSync(notePath, origBuf);

    const applied = batchFormatVault(vault, { apply: true, formatNote });
    assert.equal(applied.changed, 1);
    const backupFile = path.join(applied.backupDir, 'notes', 'review.md');
    assertBytesEqual(backupFile, origBuf, 'backup holds exact original bytes');

    // 用户在批量格式化之后手动添加中文批注
    const annotatedBuf = Buffer.concat([
      fs.readFileSync(notePath),
      Buffer.from('\n> 【猛人盘后中文批注】此处缩量回踩峰级线不破，严禁盲目追空！\n', 'utf8'),
    ]);
    fs.writeFileSync(notePath, annotatedBuf);

    const rb = rollbackBackup(applied.backupDir);
    // 核心第一断言：用户批注逐字节完整保留，备份文件也逐字节完整保留
    assertBytesEqual(notePath, annotatedBuf, 'user Chinese annotation must NEVER be overwritten');
    assertBytesEqual(backupFile, origBuf, 'original backup must remain intact for manual diff');
    assert.equal(rb.ok, false);
    assert.equal(rb.restored, 0);
    assert.equal(rb.conflicts, 1);
    assert.equal(rb.conflictFiles[0].relPath, 'notes/review.md');

    // CLI 文本输出与退出状态码验证
    const cli = runCli(['--rollback', applied.backupDir]);
    assert.notEqual(cli.status, 0, 'CLI must exit non-zero when conflicts exist');
    assert.match(cli.stdout, /CONFLICT/i);
    assert.match(cli.stdout, /notes\/review\.md/);
    assertBytesEqual(notePath, annotatedBuf, 'CLI rollback also preserves user annotation');
  });
});

test('③ 格式化后修改或删除正文：不得覆盖用户修改（含单字修改、删段与清空正文）', () => {
  withTempVault(({ vault }) => {
    const editedPath = path.join(vault, 'notes', 'edited.md');
    const truncatedPath = path.join(vault, 'notes', 'cleared.md');
    const origEdited = Buffer.from('原始观点甲\n原始观点乙\n原始观点丙\n', 'utf8');
    const origTruncated = Buffer.from('旧段落一\n旧段落二\n', 'utf8');
    fs.writeFileSync(editedPath, origEdited);
    fs.writeFileSync(truncatedPath, origTruncated);

    const applied = batchFormatVault(vault, { apply: true, formatNote });
    assert.equal(applied.changed, 2);

    // 修改其中一处文字并删除一段
    const userModifiedBuf = Buffer.from('原始观点甲（已修正参数为 0.45）\n', 'utf8');
    // 用户主动清空整篇正文
    const userClearedBuf = Buffer.alloc(0);
    fs.writeFileSync(editedPath, userModifiedBuf);
    fs.writeFileSync(truncatedPath, userClearedBuf);

    const rb = rollbackBackup(applied.backupDir);
    assert.equal(rb.ok, false);
    assert.equal(rb.restored, 0);
    assert.equal(rb.conflicts, 2);

    assertBytesEqual(editedPath, userModifiedBuf, 'modified/deleted body preserved');
    assertBytesEqual(truncatedPath, userClearedBuf, 'emptied note preserved without overwrite');
  });
});

test('④ 重复执行回滚：第二次及后续回滚安全跳过、不重复写盘，结果严格幂等', () => {
  withTempVault(({ vault }) => {
    const p = path.join(vault, 'notes', 'idempotent.md');
    const origBuf = Buffer.from('段落一\n段落二\n- 列表一\n- 列表二\n', 'utf8');
    fs.writeFileSync(p, origBuf);

    const applied = batchFormatVault(vault, { apply: true, formatNote });
    const rb1 = rollbackBackup(applied.backupDir);
    assert.equal(rb1.ok, true);
    assert.equal(rb1.restored, 1);
    assert.equal(rb1.alreadyRestored, 0);
    assertBytesEqual(p, origBuf);

    // 将文件时间戳拨回过去，验证第二次回滚不会执行任何无谓重写
    const pastTime = new Date('2025-05-01T00:00:00Z');
    fs.utimesSync(p, pastTime, pastTime);
    const statBeforeSecond = fs.statSync(p);

    const rb2 = rollbackBackup(applied.backupDir);
    assert.equal(rb2.ok, true);
    assert.equal(rb2.restored, 0);
    assert.equal(rb2.alreadyRestored, 1);
    assert.equal(rb2.conflicts, 0);
    assert.equal(rb2.missing, 0);
    assert.equal(rb2.failed, 0);
    assertBytesEqual(p, origBuf);

    const statAfterSecond = fs.statSync(p);
    assert.equal(statAfterSecond.mtimeMs, statBeforeSecond.mtimeMs, 'already-restored file must not be rewritten');

    const cli3 = runCli(['--rollback', applied.backupDir, '--json']);
    assert.equal(cli3.status, 0);
    const rb3 = JSON.parse(cli3.stdout);
    assert.equal(rb3.ok, true);
    assert.equal(rb3.alreadyRestored, 1);
    assert.equal(rb3.restored, 0);
  });
});

test('⑤ 文件被移动或删除（含父子目录整体删除）：不得恢复到原路径或生成重复笔记', () => {
  withTempVault(({ vault }) => {
    fs.mkdirSync(path.join(vault, 'notes', 'sub'), { recursive: true });
    fs.mkdirSync(path.join(vault, 'archive'), { recursive: true });
    const delPath = path.join(vault, 'notes', 'deleted.md');
    const moveSrc = path.join(vault, 'notes', 'moved.md');
    const moveDst = path.join(vault, 'archive', 'moved-renamed.md');
    const subDelPath = path.join(vault, 'notes', 'sub', 'gone-with-folder.md');

    const b1 = Buffer.from('待删除甲\n待删除乙\n', 'utf8');
    const b2 = Buffer.from('待移动甲\n待移动乙\n', 'utf8');
    const b3 = Buffer.from('随目录删除甲\n随目录删除乙\n', 'utf8');
    fs.writeFileSync(delPath, b1);
    fs.writeFileSync(moveSrc, b2);
    fs.writeFileSync(subDelPath, b3);

    const applied = batchFormatVault(vault, { apply: true, formatNote });
    assert.equal(applied.changed, 3);

    // 删除文件 1、移动文件 2、连同子文件夹删除文件 3
    fs.unlinkSync(delPath);
    const movedFormattedBuf = fs.readFileSync(moveSrc);
    fs.renameSync(moveSrc, moveDst);
    fs.rmSync(path.join(vault, 'notes', 'sub'), { recursive: true, force: true });

    const rb = rollbackBackup(applied.backupDir);
    assert.equal(rb.ok, false);
    assert.equal(rb.restored, 0);
    assert.equal(rb.missing, 3);

    assert.equal(fs.existsSync(delPath), false, 'deleted file must not be recreated');
    assert.equal(fs.existsSync(moveSrc), false, 'moved file must not be recreated at old path');
    assert.equal(fs.existsSync(path.join(vault, 'notes', 'sub')), false, 'deleted parent directory must not be recreated');
    assertBytesEqual(moveDst, movedFormattedBuf, 'moved file at new location remains untouched');
    assert.deepEqual(collectVaultMarkdownFiles(vault).files.map(f => f.relPath), ['archive/moved-renamed.md']);
  });
});

test('⑥ 备份损坏、清单缺失或无效（及已有 schema 1 清单兼容）：拒绝不安全写入', () => {
  // 6a–6e: 各类清单缺失、JSON损坏、schema不支持、重复条目、缺哈希、备份字节篡改
  withTempVault(({ vault }) => {
    const p = path.join(vault, 'notes', 'safe.md');
    const origBuf = Buffer.from('安全行一\n安全行二\n', 'utf8');
    fs.writeFileSync(p, origBuf);

    const applied = batchFormatVault(vault, { apply: true, formatNote });
    const formattedBuf = fs.readFileSync(p);

    // 6a: 清单缺失
    const emptyBk = path.join(vault, '.obsidian', 'plugins', 'trader-editor-tools', 'backups', 'missing-manifest');
    fs.mkdirSync(emptyBk, { recursive: true });
    assert.throws(() => rollbackBackup(emptyBk), /manifest/i);
    assertBytesEqual(p, formattedBuf);

    // 6b: 非法 JSON
    const badJsonBk = path.join(vault, '.obsidian', 'plugins', 'trader-editor-tools', 'backups', 'bad-json');
    fs.mkdirSync(badJsonBk, { recursive: true });
    fs.writeFileSync(path.join(badJsonBk, '_manifest.json'), '{broken-json', 'utf8');
    assert.throws(() => rollbackBackup(badJsonBk), /manifest|JSON/i);
    assertBytesEqual(p, formattedBuf);

    // 6c: 不支持的 schema 版本 & 重复条目（含大小写冲突）
    const badSchemaBk = path.join(vault, '.obsidian', 'plugins', 'trader-editor-tools', 'backups', 'bad-schema');
    fs.mkdirSync(badSchemaBk, { recursive: true });
    fs.writeFileSync(
      path.join(badSchemaBk, '_manifest.json'),
      JSON.stringify({ schema: 99, vaultRoot: vault, files: [] }),
      'utf8',
    );
    assert.throws(() => rollbackBackup(badSchemaBk), /schema/i);

    const dupEntryBk = path.join(vault, '.obsidian', 'plugins', 'trader-editor-tools', 'backups', 'dup-entry');
    fs.mkdirSync(dupEntryBk, { recursive: true });
    const realManifest = JSON.parse(fs.readFileSync(path.join(applied.backupDir, '_manifest.json'), 'utf8'));
    fs.writeFileSync(
      path.join(dupEntryBk, '_manifest.json'),
      JSON.stringify({
        schema: 1,
        vaultRoot: vault,
        files: [
          realManifest.files[0],
          { ...realManifest.files[0], relPath: 'NOTES/SAFE.MD' },
        ],
      }),
      'utf8',
    );
    assert.throws(() => rollbackBackup(dupEntryBk), /duplicate/i);
    assertBytesEqual(p, formattedBuf);

    // 6d: 缺少 sha256After 的旧/残缺条目只能人工恢复，拒绝自动覆写
    const noAfterBk = path.join(vault, '.obsidian', 'plugins', 'trader-editor-tools', 'backups', 'no-after-hash');
    fs.mkdirSync(path.join(noAfterBk, 'notes'), { recursive: true });
    fs.writeFileSync(path.join(noAfterBk, 'notes', 'safe.md'), origBuf);
    fs.writeFileSync(
      path.join(noAfterBk, '_manifest.json'),
      JSON.stringify({
        schema: 1,
        vaultRoot: vault,
        files: [{ relPath: 'notes/safe.md', sha256Before: sha256(origBuf) }],
      }),
      'utf8',
    );
    const resNoAfter = rollbackBackup(noAfterBk);
    assert.equal(resNoAfter.ok, false);
    assert.equal(resNoAfter.restored, 0);
    assert.equal(resNoAfter.failed, 1);
    assertBytesEqual(p, formattedBuf, 'entry missing sha256After must not overwrite');

    // 6e: 备份文件字节损坏（与 sha256Before 不一致）
    const corruptBk = path.join(vault, '.obsidian', 'plugins', 'trader-editor-tools', 'backups', 'corrupt-file');
    fs.mkdirSync(path.join(corruptBk, 'notes'), { recursive: true });
    fs.writeFileSync(path.join(corruptBk, 'notes', 'safe.md'), Buffer.from('corrupted backup bytes!', 'utf8'));
    fs.writeFileSync(path.join(corruptBk, '_manifest.json'), JSON.stringify(realManifest), 'utf8');
    const resCorrupt = rollbackBackup(corruptBk);
    assert.equal(resCorrupt.ok, false);
    assert.equal(resCorrupt.restored, 0);
    assert.equal(resCorrupt.failed, 1);
    assertBytesEqual(p, formattedBuf, 'corrupted backup must never be written to vault');

    // 6f: 严格兼容已有的 v0.2.2 schema 1 备份清单，无需重新格式化即可安全回滚
    const legacyBk = path.join(vault, '.obsidian', 'plugins', 'trader-editor-tools', 'backups', 'legacy-v022-schema1');
    fs.mkdirSync(path.join(legacyBk, 'notes'), { recursive: true });
    fs.writeFileSync(path.join(legacyBk, 'notes', 'safe.md'), origBuf);
    const legacyManifest = {
      schema: 1,
      vaultRoot: fs.realpathSync(vault),
      createdAt: '2026-12-30T10:00:00.000Z',
      options: { splitProseLines: true, looseLists: true, splitIndentedListParagraphs: true },
      files: [
        {
          relPath: 'notes/safe.md',
          sha256Before: sha256(origBuf),
          sha256After: sha256(formattedBuf),
          inserted: 1,
        },
      ],
    };
    fs.writeFileSync(path.join(legacyBk, '_manifest.json'), JSON.stringify(legacyManifest, null, 2) + '\n', 'utf8');
    const resLegacy = rollbackBackup(legacyBk);
    assert.equal(resLegacy.ok, true);
    assert.equal(resLegacy.restored, 1);
    assertBytesEqual(p, origBuf, 'legacy schema 1 manifest rolls back safely');
  });
});

test('⑦ 读取后、实际写入前（T1/T2/T3 及同步临时文件）模拟第三方修改文件：保留最新内容', () => {
  // 7a: 扫描读取（T0）后、写备份/写盘前（T1）第三方修改了文件
  withTempVault(({ vault }) => {
    const p1 = path.join(vault, 'notes', 'concurrent-t1.md');
    const p2 = path.join(vault, 'notes', 'normal.md');
    const orig1 = Buffer.from('旧行甲\n旧行乙\n', 'utf8');
    const orig2 = Buffer.from('正常行甲\n正常行乙\n', 'utf8');
    const thirdParty1 = Buffer.from('旧行甲\n旧行乙\n\n第三方编辑器在扫描后立刻保存的新段落！\n', 'utf8');
    fs.writeFileSync(p1, orig1);
    fs.writeFileSync(p2, orig2);

    const res = batchFormatVault(vault, {
      apply: true,
      formatNote,
      hooks: {
        afterScan() {
          fs.writeFileSync(p1, thirdParty1);
        },
      },
    });
    assert.equal(res.ok, false);
    assert.equal(res.changed, 1);
    assert.equal(res.conflicts, 1);
    assertBytesEqual(p1, thirdParty1, 'T1 concurrent modification preserved byte-for-byte');
  });

  // 7b: 临时文件写完后、原子 rename 前最后一刻（T2）第三方修改了文件
  withTempVault(({ vault }) => {
    const p = path.join(vault, 'notes', 'concurrent-t2.md');
    const orig = Buffer.from('初稿第一行\n初稿第二行\n', 'utf8');
    const thirdParty2 = Buffer.from('Obsidian 在 rename 前最后一毫秒保存的用户最新笔记！\n', 'utf8');
    fs.writeFileSync(p, orig);

    const res = batchFormatVault(vault, {
      apply: true,
      formatNote,
      hooks: {
        beforeRename({ relPath }) {
          if (relPath === 'notes/concurrent-t2.md') {
            fs.writeFileSync(p, thirdParty2);
          }
        },
      },
    });
    assert.equal(res.ok, false);
    assert.equal(res.changed, 0);
    assert.equal(res.conflicts, 1);
    assertBytesEqual(p, thirdParty2, 'T2 pre-rename concurrent modification preserved byte-for-byte');
  });

  // 7c: 写后校验时（T3）第三方刚刚写入未知新内容 —— 严禁像旧版那样盲写回 f.buf 抹杀新数据！
  withTempVault(({ vault }) => {
    const p = path.join(vault, 'notes', 'concurrent-t3.md');
    const orig = Buffer.from('写前第一行\n写前第二行\n', 'utf8');
    const thirdParty3 = Buffer.from('同步软件在 rename 刚结束瞬间落盘的最新版本（绝不可被旧 f.buf 回写覆盖）！\n', 'utf8');
    fs.writeFileSync(p, orig);

    const res = batchFormatVault(vault, {
      apply: true,
      formatNote,
      hooks: {
        afterRenameBeforeVerify() {
          fs.writeFileSync(p, thirdParty3);
        },
      },
    });
    assert.equal(res.ok, false);
    assertBytesEqual(p, thirdParty3, 'T3 post-write mismatch must NEVER blindly write back old f.buf');
  });

  // 7d: 同目录存在活跃同步临时文件（.syncthing.<name>.tmp）时拒绝原地替换
  withTempVault(({ vault }) => {
    const p = path.join(vault, 'notes', 'syncing.md');
    const syncTmp = path.join(vault, 'notes', '.syncthing.syncing.md.tmp');
    const orig = Buffer.from('同步中第一行\n同步中第二行\n', 'utf8');
    fs.writeFileSync(p, orig);
    fs.writeFileSync(syncTmp, 'partial sync stream', 'utf8');

    const res = batchFormatVault(vault, { apply: true, formatNote });
    assert.equal(res.ok, false);
    assert.equal(res.changed, 0);
    assertBytesEqual(p, orig, 'file with active syncthing temp file must not be replaced');
  });
});

test('⑧ 模拟写入失败、中途崩溃和重新执行：WAL 备份仍完整，已处理文件可识别、可安全恢复', () => {
  withTempVault(({ vault }) => {
    const f1 = path.join(vault, 'notes', '01-first.md');
    const f2 = path.join(vault, 'notes', '02-crash.md');
    const f3 = path.join(vault, 'notes', '03-third.md');
    const orig1 = Buffer.from('第一篇行甲\n第一篇行乙\n', 'utf8');
    const orig2 = Buffer.from('第二篇行甲\n第二篇行乙\n', 'utf8');
    const orig3 = Buffer.from('第三篇行甲\n第三篇行乙\n', 'utf8');
    fs.writeFileSync(f1, orig1);
    fs.writeFileSync(f2, orig2);
    fs.writeFileSync(f3, orig3);

    let crashedBackupDir = null;
    assert.throws(() => {
      batchFormatVault(vault, {
        apply: true,
        formatNote,
        hooks: {
          beforeRename({ relPath, backupDir }) {
            crashedBackupDir = backupDir;
            if (relPath === 'notes/02-crash.md') {
              // 模拟进程突然崩溃，并留下一个已死 PID 的孤儿临时文件
              fs.writeFileSync(path.join(vault, 'notes', '.02-crash.md.tet-tmp-999999-dead.tmp'), 'half-written', 'utf8');
              const err = new Error('SIMULATED_PROCESS_CRASH');
              err.code = 'SIMULATED_CRASH';
              throw err;
            }
          },
        },
      });
    }, /SIMULATED_PROCESS_CRASH/);

    // 关键验证：即使在第 2 篇重命名前崩溃，第 1 篇（已修改）的备份与 _manifest.json 早已完整落盘！
    assert.ok(crashedBackupDir && fs.existsSync(path.join(crashedBackupDir, '_manifest.json')));
    const crashManifest = JSON.parse(fs.readFileSync(path.join(crashedBackupDir, '_manifest.json'), 'utf8'));
    assert.equal(crashManifest.incomplete, true);
    assertBytesEqual(path.join(crashedBackupDir, 'notes', '01-first.md'), orig1, 'f1 backup intact');
    // f2 与 f3 原文件绝无半写入或截断
    assertBytesEqual(f2, orig2, 'f2 untouched before rename crash');
    assertBytesEqual(f3, orig3, 'f3 untouched after crash');

    // 重新执行批量格式化：f1 已格式化（unchanged），孤儿 .tmp 不被误扫，f2 与 f3 正常完成备份与格式化
    const rerun = batchFormatVault(vault, { apply: true, formatNote });
    assert.equal(rerun.ok, true);
    assert.equal(rerun.unchanged, 1);
    assert.equal(rerun.changed, 2);
    assert.ok(rerun.backupDir && rerun.backupDir !== crashedBackupDir);

    // 依次回滚第二次和第一次（incomplete）备份：3 篇文件全部 100% 无损恢复为最初原文
    const rbSecond = rollbackBackup(rerun.backupDir);
    assert.equal(rbSecond.ok, true);
    assert.equal(rbSecond.restored, 2);

    const rbFirst = rollbackBackup(crashedBackupDir);
    assert.equal(rbFirst.ok, true);
    assert.equal(rbFirst.restored, 1);

    assertBytesEqual(f1, orig1, 'f1 fully restored after crash & rerun');
    assertBytesEqual(f2, orig2, 'f2 fully restored after crash & rerun');
    assertBytesEqual(f3, orig3, 'f3 fully restored after crash & rerun');
  });
});

test('⑨ 多文件混合场景：正常文件恢复、已恢复文件跳过、冲突文件与损坏备份文件均不得被修改', () => {
  withTempVault(({ vault }) => {
    const pNormal1 = path.join(vault, 'notes', 'normal-1.md');
    const pNormal2 = path.join(vault, 'notes', 'normal-2.md');
    const pAlready = path.join(vault, 'notes', 'already.md');
    const pConflict = path.join(vault, 'notes', 'conflict.md');
    const pDeleted = path.join(vault, 'notes', 'deleted.md');
    const pBadBk = path.join(vault, 'notes', 'bad-backup.md');

    const bNormal1 = Buffer.from('正常一甲\n正常一乙\n', 'utf8');
    const bNormal2 = Buffer.from('正常二甲\n正常二乙\n', 'utf8');
    const bAlready = Buffer.from('已恢复甲\n已恢复乙\n', 'utf8');
    const bConflict = Buffer.from('冲突前甲\n冲突前乙\n', 'utf8');
    const bDeleted = Buffer.from('将删除甲\n将删除乙\n', 'utf8');
    const bBadBk = Buffer.from('坏备份甲\n坏备份乙\n', 'utf8');

    fs.writeFileSync(pNormal1, bNormal1);
    fs.writeFileSync(pNormal2, bNormal2);
    fs.writeFileSync(pAlready, bAlready);
    fs.writeFileSync(pConflict, bConflict);
    fs.writeFileSync(pDeleted, bDeleted);
    fs.writeFileSync(pBadBk, bBadBk);

    const applied = batchFormatVault(vault, { apply: true, formatNote });
    assert.equal(applied.changed, 6);
    const badBkFormatted = fs.readFileSync(pBadBk);

    // 构造 5 种混合状态
    fs.writeFileSync(pAlready, bAlready); // 已恢复为原文
    const userConflictBuf = Buffer.from('冲突前甲\n\n用户新增的重要复盘总结，绝不能丢！\n', 'utf8');
    fs.writeFileSync(pConflict, userConflictBuf); // 冲突修改
    fs.unlinkSync(pDeleted); // 已删除
    fs.writeFileSync(path.join(applied.backupDir, 'notes', 'bad-backup.md'), Buffer.from('tampered!', 'utf8')); // 备份损坏

    const cli = runCli(['--rollback', applied.backupDir, '--json']);
    assert.notEqual(cli.status, 0, 'mixed rollback with issues must exit non-zero');
    const rb = JSON.parse(cli.stdout);

    assert.equal(rb.ok, false);
    assert.equal(rb.restored, 2);
    assert.equal(rb.alreadyRestored, 1);
    assert.equal(rb.conflicts, 1);
    assert.equal(rb.missing, 1);
    assert.equal(rb.failed, 1);

    assertBytesEqual(pNormal1, bNormal1, 'normal-1 restored');
    assertBytesEqual(pNormal2, bNormal2, 'normal-2 restored');
    assertBytesEqual(pAlready, bAlready, 'already restored untouched');
    assertBytesEqual(pConflict, userConflictBuf, 'conflict file preserved byte-for-byte');
    assert.equal(fs.existsSync(pDeleted), false, 'deleted file not recreated');
    assertBytesEqual(pBadBk, badBkFormatted, 'file with corrupted backup untouched');
  });
});

test('⑩ 边界情况：路径越界、符号链接/目录联接（Junction）、UTF-8 BOM、CRLF/LF 字节级守恒与篡改检测', () => {
  withTempVault(({ vault, outside }) => {
    // 10a: 外部诱饵文件 + 目录联接（Windows Junction / POSIX Symlink）与路径穿越拦截
    const outsideNote = path.join(outside, 'secret.md');
    const outsideOrig = Buffer.from('库外机密文件第一行\n库外机密文件第二行\n', 'utf8');
    fs.writeFileSync(outsideNote, outsideOrig);

    const linkedDir = path.join(vault, 'notes', 'linked-out');
    fs.symlinkSync(outside, linkedDir, process.platform === 'win32' ? 'junction' : 'dir');

    // 扫描与格式化必须自动跳过 linked-out 目录联接，绝不触碰库外 secret.md
    const bomCrlfPath = path.join(vault, 'notes', 'bom-crlf.md');
    const lfNoTrailPath = path.join(vault, 'notes', 'lf-emoji.md');
    const bomLfPath = path.join(vault, 'notes', 'bom-lf.md');

    const bomCrlfOrig = Buffer.from('\uFEFF标题段落\r\n紧接正文第一行\r\n紧接正文第二行\r\n- 列表甲\r\n- 列表乙\r\n', 'utf8');
    const lfNoTrailOrig = Buffer.from('无尾换行中文📈第一行\n第二行🧠多字节字符', 'utf8');
    const bomLfOrig = Buffer.from('\uFEFF纯LF带BOM首行\n纯LF带BOM次行\n', 'utf8');

    fs.writeFileSync(bomCrlfPath, bomCrlfOrig);
    fs.writeFileSync(lfNoTrailPath, lfNoTrailOrig);
    fs.writeFileSync(bomLfPath, bomLfOrig);

    const applied = batchFormatVault(vault, { apply: true, formatNote });
    assert.equal(applied.ok, true);
    assert.equal(applied.changed, 3);
    assertBytesEqual(outsideNote, outsideOrig, 'outside file untouched during batchFormatVault');

    // 验证格式化后的 BOM 与 CRLF/LF 风格严格保持
    const bomCrlfFormatted = fs.readFileSync(bomCrlfPath);
    assert.equal(bomCrlfFormatted.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), true, 'UTF-8 BOM preserved');
    assert.equal(bomCrlfFormatted.toString('utf8').includes('\r\n'), true);
    assert.equal(/(?<!\r)\n/.test(bomCrlfFormatted.toString('utf8')), false, 'pure CRLF preserved');

    const bomLfFormatted = fs.readFileSync(bomLfPath);
    assert.equal(bomLfFormatted.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), true, 'UTF-8 BOM on LF preserved');
    assert.equal(bomLfFormatted.toString('utf8').includes('\r\n'), false, 'pure LF preserved');

    // 正常回滚后，BOM、CRLF、LF、无尾换行与 4 字节 Emoji 均逐字节 100% 还原
    const rbClean = rollbackBackup(applied.backupDir);
    assert.equal(rbClean.ok, true);
    assert.equal(rbClean.restored, 3);
    assertBytesEqual(bomCrlfPath, bomCrlfOrig, 'BOM + CRLF byte-exact after rollback');
    assertBytesEqual(lfNoTrailPath, lfNoTrailOrig, 'LF + Emoji + no-trailing-newline byte-exact after rollback');
    assertBytesEqual(bomLfPath, bomLfOrig, 'BOM + LF byte-exact after rollback');

    // 再次格式化后，仅把 CRLF 改为 LF（文字不变但字节变了），回滚应识别为字节变化冲突而不盲目覆盖！
    const applied2 = batchFormatVault(vault, { apply: true, formatNote });
    const crlfConvertedToLf = Buffer.from(fs.readFileSync(bomCrlfPath, 'utf8').replace(/\r\n/g, '\n'), 'utf8');
    fs.writeFileSync(bomCrlfPath, crlfConvertedToLf);
    const rbEolChanged = rollbackBackup(applied2.backupDir);
    assert.equal(rbEolChanged.ok, false);
    assert.equal(rbEolChanged.conflicts, 1);
    assert.equal(rbEolChanged.restored, 2);
    assertBytesEqual(bomCrlfPath, crlfConvertedToLf, 'EOL modification detected by raw byte SHA-256 and preserved');

    // 10b: 恶意/越界清单条目（../outside/secret.md、绝对路径、通过库内目录联接穿透 linked-out/secret.md、隐藏配置区 .obsidian/data.json）
    const attackBk = path.join(vault, '.obsidian', 'plugins', 'trader-editor-tools', 'backups', 'attack-traversal');
    fs.mkdirSync(path.join(attackBk, 'notes', 'linked-out'), { recursive: true });
    const evilPayload = Buffer.from('EVIL_OVERWRITE_PAYLOAD', 'utf8');
    const evilSha = sha256(evilPayload);
    const secretSha = sha256(outsideOrig);

    fs.writeFileSync(path.join(attackBk, 'secret-copy.md'), evilPayload);
    fs.writeFileSync(path.join(attackBk, 'notes', 'linked-out', 'secret.md'), evilPayload);

    const attackPaths = [
      '../outside/secret.md',
      '..\\outside\\secret.md',
      outsideNote,
      'notes/linked-out/secret.md',
      '.obsidian/plugins/trader-editor-tools/data.json',
    ];

    for (const badRel of attackPaths) {
      const singleAttackBk = fs.mkdtempSync(path.join(attackBk, 'case-'));
      fs.mkdirSync(path.join(singleAttackBk, 'notes', 'linked-out'), { recursive: true });
      fs.writeFileSync(path.join(singleAttackBk, 'notes', 'linked-out', 'secret.md'), evilPayload);
      fs.writeFileSync(
        path.join(singleAttackBk, '_manifest.json'),
        JSON.stringify({
          schema: 1,
          vaultRoot: vault,
          files: [
            {
              relPath: badRel,
              sha256Before: evilSha,
              sha256After: secretSha,
              inserted: 1,
            },
          ],
        }),
        'utf8',
      );

      let threw = false;
      let res = null;
      try {
        res = rollbackBackup(singleAttackBk);
      } catch {
        threw = true;
      }
      assertBytesEqual(outsideNote, outsideOrig, `outside secret.md untouched for attack path: ${badRel}`);
      assert.ok(threw || (res && res.ok === false && res.restored === 0 && res.failed === 1), `must reject unsafe path: ${badRel}`);
    }
  });
});

test('⑪ 红队深水区：只读文件保护、硬链接拦截、库级排他锁并发拒绝、回滚途中并发修改与 CLI 退出码契约', () => {
  // 11a: 只读文件与硬链接文件拒绝原地覆盖
  withTempVault(({ vault, outside }) => {
    const roPath = path.join(vault, 'notes', 'readonly.md');
    const hlPath = path.join(vault, 'notes', 'hardlinked.md');
    const origRo = Buffer.from('只读第一行\n只读第二行\n', 'utf8');
    const origHl = Buffer.from('硬链第一行\n硬链第二行\n', 'utf8');
    fs.writeFileSync(roPath, origRo);
    fs.writeFileSync(hlPath, origHl);

    const applied = batchFormatVault(vault, { apply: true, formatNote });
    assert.equal(applied.changed, 2);
    const formattedRo = fs.readFileSync(roPath);
    const formattedHl = fs.readFileSync(hlPath);

    fs.chmodSync(roPath, 0o444);
    const extHardlink = path.join(outside, 'hardlink-peer.md');
    fs.linkSync(hlPath, extHardlink);

    try {
      const rb = rollbackBackup(applied.backupDir);
      assertBytesEqual(roPath, formattedRo, 'read-only file must not be overwritten');
      assertBytesEqual(hlPath, formattedHl, 'hardlinked file must not be replaced in-place');
      assertBytesEqual(extHardlink, formattedHl, 'hardlink peer untouched');
      assert.equal(rb.ok, false);
      assert.equal(rb.restored, 0);
      assert.equal(rb.failed, 2);
      const reasons = rb.failedFiles.map(f => f.reason).sort();
      assert.deepEqual(reasons, ['hardlink-detected', 'readonly-target']);
    } finally {
      fs.chmodSync(roPath, 0o666);
      fs.unlinkSync(extHardlink);
    }

    // 解除只读和硬链接后，重试回滚即可 100% 安全恢复
    const rbRetry = rollbackBackup(applied.backupDir);
    assert.equal(rbRetry.ok, true);
    assert.equal(rbRetry.restored, 2);
    assertBytesEqual(roPath, origRo);
    assertBytesEqual(hlPath, origHl);
  });

  // 11b: 库级排他锁 .batch-format.lock 活跃进程拦截与已死进程陈旧锁自动清理
  withTempVault(({ vault }) => {
    const p = path.join(vault, 'notes', 'lock-test.md');
    const orig = Buffer.from('锁测试甲\n锁测试乙\n', 'utf8');
    fs.writeFileSync(p, orig);

    const lockPath = path.join(vault, '.obsidian', 'plugins', 'trader-editor-tools', '.batch-format.lock');
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: 'active-holder', operation: 'external' }), 'utf8');
    assert.throws(() => batchFormatVault(vault, { apply: true, formatNote }), /currently locked/i);
    assertBytesEqual(p, orig, 'active lock prevents any write');

    // 替换为不存在的已死进程 PID，应自动回收陈旧锁并成功执行
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999997, token: 'dead-holder', operation: 'crashed' }), 'utf8');
    const applied = batchFormatVault(vault, { apply: true, formatNote });
    assert.equal(applied.ok, true);
    assert.equal(applied.changed, 1);
    assert.equal(fs.existsSync(lockPath), false, 'lock cleaned up after completion');
  });

  // 11c: 回滚途中（T2 beforeRollbackRename）并发修改 & sha256Before === sha256After 退化条目幂等跳过 & CLI 退出码
  withTempVault(({ vault }) => {
    const p = path.join(vault, 'notes', 'race-rb.md');
    const orig = Buffer.from('回滚竞态甲\n回滚竞态乙\n', 'utf8');
    fs.writeFileSync(p, orig);
    const applied = batchFormatVault(vault, { apply: true, formatNote });

    const lateEdit = Buffer.from('用户在回滚重命名前最后一刻写入的中文内容！\n', 'utf8');
    const rbRace = rollbackBackup(applied.backupDir, {
      hooks: {
        beforeRollbackRename() {
          fs.writeFileSync(p, lateEdit);
        },
      },
    });
    assertBytesEqual(p, lateEdit, 'late edit during rollback preserved');
    assert.equal(rbRace.ok, false);
    assert.equal(rbRace.conflicts, 1);
    assert.equal(rbRace.restored, 0);

    // sha256Before === sha256After 退化清单条目应走 alreadyRestored 零写盘
    const degBk = path.join(vault, '.obsidian', 'plugins', 'trader-editor-tools', 'backups', 'degenerate');
    fs.mkdirSync(path.join(degBk, 'notes'), { recursive: true });
    fs.writeFileSync(path.join(degBk, 'notes', 'race-rb.md'), lateEdit);
    const sameSha = sha256(lateEdit);
    fs.writeFileSync(
      path.join(degBk, '_manifest.json'),
      JSON.stringify({
        schema: 1,
        vaultRoot: vault,
        files: [{ relPath: 'notes/race-rb.md', sha256Before: sameSha, sha256After: sameSha, inserted: 0 }],
      }),
      'utf8',
    );
    const rbDeg = rollbackBackup(degBk);
    assert.equal(rbDeg.ok, true);
    assert.equal(rbDeg.alreadyRestored, 1);
    assert.equal(rbDeg.restored, 0);

    // CLI 安全防护：--apply 不带 --confirm 必须拒绝且退出码为 1；不存在的 --vault 退出码为 1
    const noConfirm = runCli(['--vault', vault, '--apply']);
    assert.equal(noConfirm.status, 1);
    assert.match(noConfirm.stderr, /--confirm/);

    const missingVaultCli = runCli(['--vault', path.join(vault, 'non-existent-subvault'), '--json']);
    assert.equal(missingVaultCli.status, 1);
    const missingReport = JSON.parse(missingVaultCli.stdout);
    assert.equal(missingReport[0].ok, false);
  });
});

