// 会话快照存储：把打开的标签页、未保存内容与界面状态落盘到 userData/session/。
// - session.json 记录会话元数据（原子写入：先写临时文件再 rename）
// - backups/tab-N.txt 保存未保存（脏）标签页的文本内容
// 目标：关机、注销、崩溃或强制结束时，下次启动可还原未保存内容（类似 Notepad++ 的会话快照）。
const fs = require('fs');
const path = require('path');

const SESSION_VERSION = 1;

function createSessionStore(userDataDir) {
  const baseDir = path.join(userDataDir, 'session');
  const backupDir = path.join(baseDir, 'backups');
  const sessionPath = path.join(baseDir, 'session.json');

  function ensureDirs() {
    fs.mkdirSync(backupDir, { recursive: true });
  }

  function writeAtomic(file, data) {
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, data, 'utf8');
    fs.renameSync(tmp, file);
  }

  // snapshot: 渲染进程传入的会话快照（tabs[i].content 仅脏标签页携带）
  function save(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return { ok: false, error: '无效的会话快照' };
    ensureDirs();
    const tabs = Array.isArray(snapshot.tabs) ? snapshot.tabs : [];
    const used = new Set();
    const storedTabs = tabs.map((tab, index) => {
      const copy = { ...tab };
      delete copy.content;
      if (typeof tab.content === 'string') {
        const name = `tab-${index}.txt`;
        writeAtomic(path.join(backupDir, name), tab.content);
        copy.backup = name;
        used.add(name);
      }
      return copy;
    });
    const record = {
      ...snapshot,
      version: SESSION_VERSION,
      reason: snapshot.reason || 'auto',
      savedAt: Date.now(),
      tabs: storedTabs
    };
    writeAtomic(sessionPath, JSON.stringify(record));
    // 清理不再被引用的旧备份文件
    try {
      for (const name of fs.readdirSync(backupDir)) {
        if (name.endsWith('.tmp')) {
          fs.rmSync(path.join(backupDir, name), { force: true });
          continue;
        }
        if (!used.has(name)) fs.rmSync(path.join(backupDir, name), { force: true });
      }
    } catch (_) { /* ignore cleanup errors */ }
    return {
      ok: true,
      savedAt: record.savedAt,
      path: sessionPath,
      tabs: storedTabs.length,
      backups: used.size
    };
  }

  function load() {
    try {
      const raw = fs.readFileSync(sessionPath, 'utf8');
      const record = JSON.parse(raw);
      if (!record || typeof record !== 'object') return null;
      if (record.version !== SESSION_VERSION || !Array.isArray(record.tabs)) return null;
      for (const tab of record.tabs) {
        if (tab && typeof tab.backup === 'string') {
          try {
            tab.content = fs.readFileSync(path.join(backupDir, tab.backup), 'utf8');
          } catch (_) {
            delete tab.content;
          }
          delete tab.backup;
        }
      }
      return record;
    } catch (_) {
      return null;
    }
  }

  function clear() {
    try {
      fs.rmSync(baseDir, { recursive: true, force: true });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  return { save, load, clear, sessionPath, backupDir };
}

module.exports = { createSessionStore, SESSION_VERSION };
