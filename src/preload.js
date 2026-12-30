const { contextBridge, ipcRenderer, webUtils } = require('electron');
const path = require('path');
const os = require('os');

function resolveUserPath(input) {
  let s = String(input == null ? '' : input).trim();
  if (!s) return '';
  if (s === '~') s = os.homedir();
  else if (s.startsWith('~/')) s = path.join(os.homedir(), s.slice(2));
  return path.resolve(s);
}

/**
 * 统一把主进程返回的原生路径转换为 POSIX 分隔符，供渲染层目录树与标签页使用。
 * @author xiaogui
 * @since 2026-12-30 09:44:10
 */
function normPath(p) {
  return typeof p === 'string' ? p.replace(/\\/g, '/') : p;
}

/**
 * 对包含 path 字段的文件信息对象做路径归一化。
 * @author xiaogui
 * @since 2026-12-30 09:44:12
 */
function normDoc(doc) {
  if (!doc || typeof doc !== 'object') return doc;
  return { ...doc, path: normPath(doc.path) };
}

contextBridge.exposeInMainWorld('notepad', {
  platform: process.platform,
  openFiles: async () => (await ipcRenderer.invoke('dialog:openFiles')).map(normDoc),
  openFolder: async () => (await ipcRenderer.invoke('dialog:openFolder')).map(normPath),
  saveAs: (defaultPath) => ipcRenderer.invoke('dialog:saveAs', defaultPath),
  message: (options) => ipcRenderer.invoke('dialog:message', options),
  readFile: async (filePath, encoding) => normDoc(await ipcRenderer.invoke('fs:readFile', filePath, encoding)),
  writeFile: (payload) => ipcRenderer.invoke('fs:writeFile', payload),
  listDir: async (dirPath, options) => {
    const list = await ipcRenderer.invoke('fs:listDir', dirPath, options);
    return Array.isArray(list) ? list.map(e => ({ ...e, path: normPath(e.path) })) : list;
  },
  mkdir: async (parentDir, name) => {
    const res = await ipcRenderer.invoke('fs:mkdir', { parentDir, name });
    return res && res.path ? { ...res, path: normPath(res.path), relative: normPath(res.relative) } : res;
  },
  ensureDir: async (dirPath) => {
    const res = await ipcRenderer.invoke('fs:ensureDir', dirPath);
    return res && res.path ? { ...res, path: normPath(res.path) } : res;
  },
  exists: (p) => ipcRenderer.invoke('fs:exists', p),
  isDir: (p) => ipcRenderer.invoke('fs:isDir', p),
  resolvePath: (p) => resolveUserPath(p),
  getPendingOpenFiles: async () => (await ipcRenderer.invoke('app:getPendingOpenFiles')).map(normPath),
  onOpenFiles: (handler) => {
    ipcRenderer.on('app:openFiles', (_, paths) => handler((Array.isArray(paths) ? paths : []).map(normPath)));
  },
  getRecent: () => ipcRenderer.invoke('app:getRecent'),
  addRecent: (p) => ipcRenderer.invoke('app:addRecent', p),
  confirmClose: () => ipcRenderer.send('app:close-confirmed'),
  cancelClose: () => ipcRenderer.send('app:close-cancelled'),
  minimizeWindow: () => ipcRenderer.send('window:minimize'),
  maximizeWindow: () => ipcRenderer.send('window:maximize'),
  closeWindow: () => ipcRenderer.send('window:close'),
  onSystemShutdown: (handler) => {
    ipcRenderer.on('app:system-shutdown', () => handler());
  },
  saveSession: (snapshot) => ipcRenderer.invoke('session:save', snapshot),
  saveSessionSync: (snapshot) => ipcRenderer.sendSync('session:save-sync', snapshot),
  loadSession: async () => {
    const snap = await ipcRenderer.invoke('session:load');
    if (!snap) return null;
    return {
      ...snap,
      roots: (Array.isArray(snap.roots) ? snap.roots : []).map(normPath),
      expanded: (Array.isArray(snap.expanded) ? snap.expanded : []).map(normPath),
      tabs: (Array.isArray(snap.tabs) ? snap.tabs : []).map(t => ({ ...t, path: normPath(t.path) }))
    };
  },
  clearSession: () => ipcRenderer.invoke('session:clear'),
  onMenuAction: (handler) => {
    ipcRenderer.on('menu:action', (_, action, payload) => handler(action, payload));
  },
  onCloseRequest: (handler) => {
    ipcRenderer.on('app:request-close', (_, opts) => handler(opts || {}));
  },
  getSettings: () => ipcRenderer.invoke('app:getSettings'),
  pathForFile: (file) => normPath(webUtils.getPathForFile(file)),
  copyText: (text) => ipcRenderer.invoke('clipboard:writeText', text),
  pasteText: () => ipcRenderer.invoke('clipboard:readText'),
  copyFile: (filePath) => ipcRenderer.invoke('clipboard:writeFile', filePath),
  hasFileInClipboard: () => ipcRenderer.invoke('clipboard:hasFile'),
  copyFileTo: (filePath) => ipcRenderer.invoke('file:copyTo', filePath),
  showInFolder: (filePath) => ipcRenderer.invoke('shell:showInFolder', filePath),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  startDragFile: (filePath) => ipcRenderer.send('drag:startFile', filePath),
  getShortcuts: () => ipcRenderer.invoke('shortcuts:get'),
  setShortcut: (id, accelerator) => ipcRenderer.invoke('shortcuts:set', { id, accelerator }),
  resetShortcuts: () => ipcRenderer.invoke('shortcuts:reset'),
  setRecordingShortcut: (active) => ipcRenderer.send('shortcuts:recording', active),
  mcpInfo: () => ipcRenderer.invoke('mcp:info'),
  onMcpRequest: (handler) => {
    ipcRenderer.on('mcp:request', async (_, id, method, params) => {
      try {
        const result = await handler(method, params);
        ipcRenderer.send('mcp:reply', id, { ok: true, result });
      } catch (err) {
        ipcRenderer.send('mcp:reply', id, {
          ok: false,
          error: (err && err.message) ? err.message : String(err),
          code: (err && err.code) || 'MCP_TOOL_ERROR'
        });
      }
    });
  },
  isSmokeTest: !!process.env.NP_SMOKE_TEST || !!process.env.NP_E2E_SESSION
});
