const { app, BrowserWindow, Menu, dialog, ipcMain, shell, nativeImage, clipboard, powerMonitor } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, spawnSync } = require('child_process');
const iconv = require('iconv-lite');
const shortcutConfig = require('./shortcuts');
const { createSessionStore } = require('./session-store');
const mcpBridgeModule = require('./mcp/bridge-server');
const mcpTools = require('./mcp/tools');

const MCP_MODE = process.argv.includes('--mcp') || process.env.NP_MCP_MODE === '1';

// 用户数据目录隔离：测试/自动化可通过 NP_USER_DATA_DIR 指定独立目录；
// 冒烟测试未指定时默认使用临时目录，避免污染真实配置与会话快照。
let autoSmokeUserData = false;
if (process.env.NP_USER_DATA_DIR) {
  try { app.setPath('userData', path.resolve(process.env.NP_USER_DATA_DIR)); } catch (_) { /* ignore */ }
} else if (process.env.NP_SMOKE_TEST) {
  try {
    const tmpUserData = path.join(os.tmpdir(), `np-smoke-ud-${process.pid}`);
    fs.mkdirSync(tmpUserData, { recursive: true });
    app.setPath('userData', tmpUserData);
    autoSmokeUserData = true;
  } catch (_) { /* ignore */ }
}

let mainWindow = null;
let allowClose = false;
let shortcutRecording = false;
let mcpBridge = null;
let sessionStore = null;
let shuttingDown = false;
let quitRequested = false;

// 应用设置（userData/settings.json）
const DEFAULT_SETTINGS = { autoPreserveOnExit: true };
let appSettings = { ...DEFAULT_SETTINGS };

function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function loadSettings() {
  try {
    const data = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
    if (data && typeof data === 'object' && !Array.isArray(data)) appSettings = { ...DEFAULT_SETTINGS, ...data };
  } catch (_) { appSettings = { ...DEFAULT_SETTINGS }; }
  return appSettings;
}

function saveSettings() {
  try { fs.writeFileSync(settingsPath(), JSON.stringify(appSettings, null, 2), 'utf8'); } catch (_) { /* ignore */ }
}

function getAutoPreserve() {
  return appSettings.autoPreserveOnExit !== false;
}
const pendingMcpRequests = new Map();
let mcpRequestSeq = 1;
let rendererReady = false;
const pendingOpenPaths = [];

// ---------- 系统级「用本应用打开文件」支持（Finder 双击 / 打开方式 / 拖到 Dock / 命令行） ----------
function resolveOpenTargets(rawPaths) {
  const out = [];
  for (const raw of rawPaths || []) {
    if (!raw) continue;
    let resolved;
    try { resolved = path.resolve(String(raw)); } catch (_) { continue; }
    if (out.includes(resolved)) continue;
    try {
      const st = fs.statSync(resolved);
      if (st.isFile() || st.isDirectory()) out.push(resolved);
    } catch (_) { /* 路径不存在则忽略 */ }
  }
  return out;
}

function queueOpenTargets(paths) {
  if (MCP_MODE || !paths || !paths.length) return;
  for (const p of paths) {
    if (!pendingOpenPaths.includes(p)) pendingOpenPaths.push(p);
  }
  if (!app.isReady()) return; // 等 whenReady 创建窗口后由渲染进程取走
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  flushOpenPaths();
}

function flushOpenPaths() {
  if (!rendererReady || !pendingOpenPaths.length) return;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const paths = pendingOpenPaths.splice(0, pendingOpenPaths.length);
  mainWindow.webContents.send('app:openFiles', paths);
}

function pathsFromArgv(argv) {
  const args = Array.isArray(argv) ? argv.slice(1) : [];
  // 开发模式（electron .）argv[1] 是应用目录，打包后从 argv[1] 起都是用户参数
  const start = app.isPackaged ? 0 : 1;
  const list = [];
  for (let i = start; i < args.length; i++) {
    const a = args[i];
    if (!a || a === '--' || a.startsWith('-')) continue;
    list.push(a);
  }
  return resolveOpenTargets(list);
}

// macOS：Finder 双击 / open -a / 拖到 Dock 等都会通过 open-file 事件把文件交给应用；
// 必须在 app ready 之前注册，否则启动时打开文件的事件会丢失。
app.on('open-file', (event, filePath) => {
  event.preventDefault();
  queueOpenTargets(resolveOpenTargets([filePath]));
});

if (!MCP_MODE) {
  const cliTargets = pathsFromArgv(process.argv);
  if (cliTargets.length) queueOpenTargets(cliTargets);
}

const SUPPORTED_ENCODINGS = [
  'UTF-8', 'UTF-8 BOM', 'GB18030', 'GBK', 'UTF-16LE', 'UTF-16BE', 'Big5', 'ISO-8859-1', 'Windows-1252'
];

const SUPPORTED_LANGUAGES = [
  ['auto', '自动检测（按扩展名）'],
  ['text', '纯文本'],
  ['javascript', 'JavaScript'], ['typescript', 'TypeScript'], ['jsx', 'JSX'], ['tsx', 'TSX'],
  ['python', 'Python'], ['html', 'HTML'], ['css', 'CSS'], ['json', 'JSON'], ['markdown', 'Markdown'],
  ['cpp', 'C / C++'], ['java', 'Java'], ['csharp', 'C#'], ['objectivec', 'Objective-C'],
  ['go', 'Go'], ['rust', 'Rust'], ['php', 'PHP'], ['swift', 'Swift'], ['kotlin', 'Kotlin'],
  ['scala', 'Scala'], ['dart', 'Dart'], ['ruby', 'Ruby'], ['lua', 'Lua'], ['perl', 'Perl'],
  ['sql', 'SQL'], ['xml', 'XML'], ['yaml', 'YAML'], ['toml', 'TOML'], ['ini', 'INI / Properties'],
  ['shell', 'Shell'], ['powershell', 'PowerShell'], ['dockerfile', 'Dockerfile'], ['diff', 'Diff']
];

function iconvName(encoding) {
  switch (encoding) {
    case 'UTF-8': case 'UTF-8 BOM': return 'utf8';
    case 'UTF-16LE': return 'utf16le';
    case 'UTF-16BE': return 'utf16be';
    case 'GBK': return 'gbk';
    case 'GB18030': return 'gb18030';
    case 'Big5': return 'big5';
    case 'ISO-8859-1': return 'latin1';
    case 'Windows-1252': return 'win1252';
    default: return 'utf8';
  }
}

function detectEncoding(buf) {
  if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) return 'UTF-8 BOM';
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) return 'UTF-16LE';
  if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) return 'UTF-16BE';
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return 'UTF-8';
  } catch (_) {
    // Fall through to Chinese / legacy encodings
  }
  for (const candidate of ['GB18030', 'Big5', 'Windows-1252', 'ISO-8859-1']) {
    try {
      const text = iconv.decode(buf, iconvName(candidate));
      const ratio = (text.match(/[\uFFFD]/g) || []).length / Math.max(text.length, 1);
      if (ratio < 0.01) return candidate;
    } catch (_) { /* ignore */ }
  }
  return 'UTF-8';
}

function decodeBuffer(buf, encoding) {
  const enc = encoding || detectEncoding(buf);
  if (enc === 'UTF-8' || enc === 'UTF-8 BOM') {
    return buf.toString('utf8').replace(/^\uFEFF/, '');
  }
  if (enc === 'UTF-16LE') {
    return iconv.decode(buf, 'utf16le').replace(/^\uFEFF/, '');
  }
  return iconv.decode(buf, iconvName(enc)).replace(/^\uFEFF/, '');
}

function encodeContent(content, encoding, eol) {
  const normalized = eol === 'CRLF' ? content.replace(/\r?\n/g, '\r\n')
    : eol === 'CR' ? content.replace(/\r?\n/g, '\r')
    : content.replace(/\r\n/g, '\n');
  const enc = encoding || 'UTF-8';
  let body;
  if (enc === 'UTF-8' || enc === 'UTF-8 BOM') {
    body = Buffer.from(normalized, 'utf8');
    return enc === 'UTF-8 BOM' ? Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), body]) : body;
  }
  if (enc === 'UTF-16LE') {
    return Buffer.concat([Buffer.from([0xFF, 0xFE]), iconv.encode(normalized, 'utf16le')]);
  }
  return iconv.encode(normalized, iconvName(enc));
}

function detectEOL(text) {
  const crlf = (text.match(/\r\n/g) || []).length;
  const lf = (text.match(/(?<!\r)\n/g) || []).length;
  const cr = (text.match(/\r(?!\n)/g) || []).length;
  if (crlf === 0 && lf === 0) return 'LF';
  if (crlf >= lf && crlf >= cr) return 'CRLF';
  if (cr > lf) return 'CR';
  return 'LF';
}

function readDocument(filePath, forcedEncoding) {
  const buf = fs.readFileSync(filePath);
  const encoding = forcedEncoding || detectEncoding(buf);
  const raw = decodeBuffer(buf, encoding);
  const eol = detectEOL(raw);
  const content = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const stat = fs.statSync(filePath);
  return {
    path: filePath,
    name: path.basename(filePath),
    content,
    encoding,
    eol,
    size: stat.size,
    mtime: stat.mtimeMs
  };
}

function recentPath() {
  return path.join(app.getPath('userData'), 'recent-files.json');
}

function loadRecent() {
  try {
    const data = JSON.parse(fs.readFileSync(recentPath(), 'utf8'));
    return Array.isArray(data) ? data.filter(p => fs.existsSync(p)).slice(0, 12) : [];
  } catch (_) {
    return [];
  }
}

function saveRecent(list) {
  try {
    fs.writeFileSync(recentPath(), JSON.stringify(list.slice(0, 12), null, 2), 'utf8');
  } catch (_) { /* ignore */ }
  updateApplicationMenu();
}

function addRecent(filePath) {
  const list = loadRecent().filter(p => p !== filePath);
  list.unshift(filePath);
  saveRecent(list);
}

function sendAction(action, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('menu:action', action, payload || {});
  }
}

// ---------- MCP 集成（本地桥接，供外部 Agent 调用） ----------

function forwardMcpRequest(method, params) {
  return new Promise((resolve, reject) => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      reject(new Error('编辑器窗口尚未就绪，请稍后重试'));
      return;
    }
    const id = mcpRequestSeq++;
    const timer = setTimeout(() => {
      if (pendingMcpRequests.has(id)) {
        pendingMcpRequests.delete(id);
        reject(new Error(`请求超时：${method}`));
      }
    }, 90000);
    pendingMcpRequests.set(id, { resolve, reject, timer });
    mainWindow.webContents.send('mcp:request', id, method, params || {});
  });
}

function startMcpBridge() {
  try {
    mcpBridge = mcpBridgeModule.createBridge({
      userDataDir: app.getPath('userData'),
      version: app.getVersion(),
      name: 'caret',
      requestHandler: forwardMcpRequest
    });
    mcpBridge.start().catch((err) => {
      console.error('MCP bridge start failed:', err.message);
    });
  } catch (err) {
    console.error('MCP bridge init failed:', err.message);
  }
}

function mcpClientConfig() {
  // 使用 ELECTRON_RUN_AS_NODE 以纯 Node 方式运行内置 MCP 服务：
  // 不依赖 GUI 模式、不受调用方环境变量影响，启动更快，也不会闪现 Dock 图标
  const command = process.execPath;
  const serverScript = path.join(__dirname, 'mcp', 'server.js');
  return { command, args: [serverScript], env: { ELECTRON_RUN_AS_NODE: '1' } };
}

function resolveUserPath(input) {
  let s = String(input == null ? '' : input).trim();
  if (!s) return s;
  if (s === '~') s = os.homedir();
  else if (s.startsWith('~/')) s = path.join(os.homedir(), s.slice(2));
  return path.resolve(s);
}

/**
 * 以 STA 模式执行 PowerShell 剪贴板脚本，EncodedCommand 使用 UTF-16LE 以兼容中文路径。
 * @author xiaogui
 * @since 2026-12-30 09:45:02
 */
function runWindowsClipboardPs(script) {
  try {
    const b64 = Buffer.from(script, 'utf16le').toString('base64');
    const res = spawnSync('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', b64],
      { encoding: 'utf8', timeout: 8000, windowsHide: true });
    return { ok: res.status === 0, stdout: String(res.stdout || '').trim(), error: res.error };
  } catch (err) {
    return { ok: false, stdout: '', error: err };
  }
}

/**
 * 将文件路径写入 Windows 标准 CF_HDROP 文件剪贴板，供资源管理器 Ctrl+V 粘贴。
 * @author xiaogui
 * @since 2026-12-30 09:45:05
 */
function setWindowsFileClipboard(filePath) {
  const safe = String(filePath).replace(/'/g, "''");
  return runWindowsClipboardPs([
    'Add-Type -AssemblyName System.Windows.Forms',
    '$c = New-Object System.Collections.Specialized.StringCollection',
    `$c.Add('${safe}')`,
    '[System.Windows.Forms.Clipboard]::SetFileDropList($c)',
    'exit 0'
  ].join('\n')).ok;
}

/**
 * 判断 Windows 剪贴板是否包含文件拖放列表。
 * @author xiaogui
 * @since 2026-12-30 09:45:08
 */
function hasWindowsFileClipboard() {
  return runWindowsClipboardPs([
    'Add-Type -AssemblyName System.Windows.Forms',
    'if ([System.Windows.Forms.Clipboard]::ContainsFileDropList()) { exit 0 } else { exit 1 }'
  ].join('\n')).ok;
}

/**
 * 读取 Windows 文件剪贴板列表（仅冒烟测试使用）。
 * @author xiaogui
 * @since 2026-12-30 09:45:11
 */
function readWindowsFileClipboard() {
  const res = runWindowsClipboardPs([
    'Add-Type -AssemblyName System.Windows.Forms',
    '[System.Windows.Forms.Clipboard]::GetFileDropList() | ForEach-Object { Write-Output $_ }'
  ].join('\n'));
  return res.ok ? res.stdout : '';
}

function acc(id) {
  if (shortcutRecording) return '';
  return shortcutConfig.getAccelerator(app.getPath('userData'), id);
}

function menuItem(id, extra = {}) {
  const def = shortcutConfig.DEFAULTS.find(d => d.id === id);
  const item = { label: def.label, click: () => sendAction(def.action, def.payload || {}) };
  const a = acc(id);
  if (a) item.accelerator = a;
  return Object.assign(item, extra);
}

function roleMenuItem(id, role, extra = {}) {
  const def = shortcutConfig.DEFAULTS.find(d => d.id === id);
  const item = { label: def.label, role };
  const a = acc(id);
  if (a) item.accelerator = a;
  return Object.assign(item, extra);
}

/**
 * 构建应用主菜单，并按当前平台裁剪平台专属菜单项。
 * @author xiaogui
 * @since 2026-12-30 09:45:32
 */
function buildMenu() {
  const recent = loadRecent();
  const isMac = process.platform === 'darwin';
  const appSubmenu = [
    { role: 'about', label: '关于 caret' },
    { type: 'separator' }
  ];
  if (isMac) {
    appSubmenu.push(
      { role: 'services', label: '服务' },
      { type: 'separator' },
      { role: 'hide', label: '隐藏 caret' },
      { role: 'hideOthers', label: '隐藏其他' },
      { role: 'unhide', label: '显示全部' },
      { type: 'separator' }
    );
  }
  appSubmenu.push({ role: 'quit', label: '退出 caret' });
  const template = [
    ...(isMac ? [{ label: app.name, submenu: appSubmenu }] : []),
    {
      label: '文件',
      submenu: [
        menuItem('file:new'),
        menuItem('file:newFolder'),
        menuItem('file:open'),
        menuItem('file:openFolder'),
        { type: 'separator' },
        menuItem('file:save'),
        menuItem('file:saveAs'),
        menuItem('file:saveAll'),
        { type: 'separator' },
        {
          label: '退出时保留未保存内容（会话快照）',
          type: 'checkbox',
          checked: getAutoPreserve(),
          click: (item) => {
            appSettings.autoPreserveOnExit = !!item.checked;
            saveSettings();
            sendAction('session:setAutoPreserve', { enabled: !!item.checked });
          }
        },
        { type: 'separator' },
        {
          label: '最近打开',
          submenu: recent.length ? recent.map((p, i) => ({
            label: `${i + 1}. ${p}`,
            click: () => sendAction('file:openPath', { path: p })
          })) : [{ label: '（无）', enabled: false }]
        },
        { type: 'separator' },
        menuItem('file:closeTab'),
        menuItem('file:closeOther'),
        menuItem('file:closeLeft'),
        menuItem('file:closeRight'),
        menuItem('file:closeAll'),
        { type: 'separator' },
        menuItem('file:closeFolder'),
        menuItem('file:removeRoot'),
        { type: 'separator' },
        menuItem('file:copySelected'),
        menuItem('file:copySelectedTo')
      ]
    },
    {
      label: '编辑',
      submenu: [
        menuItem('edit:undo'),
        menuItem('edit:redo'),
        { type: 'separator' },
        menuItem('edit:cut'),
        menuItem('edit:copy'),
        menuItem('edit:copyAll'),
        roleMenuItem('edit:paste', 'paste'),
        menuItem('edit:selectAll'),
        { type: 'separator' },
        menuItem('edit:duplicateLine'),
        menuItem('edit:deleteLine'),
        menuItem('edit:moveLineUp'),
        menuItem('edit:moveLineDown'),
        menuItem('edit:toggleComment'),
        { type: 'separator' },
        menuItem('edit:indent'),
        menuItem('edit:unindent')
      ]
    },
    {
      label: '搜索',
      submenu: [
        menuItem('search:find'),
        menuItem('search:replace'),
        { type: 'separator' },
        menuItem('search:findNext'),
        menuItem('search:findPrev'),
        menuItem('search:gotoLine')
      ]
    },
    {
      label: '视图',
      submenu: [
        menuItem('view:toggleSidebar'),
        menuItem('view:expandAllTree'),
        menuItem('view:collapseAllTree'),
        menuItem('view:toggleWrap'),
        menuItem('view:togglePreview'),
        menuItem('view:toggleTheme'),
        { type: 'separator' },
        menuItem('view:zoomIn'),
        menuItem('view:zoomOut'),
        menuItem('view:zoomReset'),
        { type: 'separator' },
        roleMenuItem('view:toggleFullscreen', 'togglefullscreen'),
        menuItem('view:toggleDevTools', { click: () => mainWindow && mainWindow.webContents.toggleDevTools() })
      ]
    },
    {
      label: '语言',
      submenu: SUPPORTED_LANGUAGES.map(([key, label]) => ({
        label,
        click: () => sendAction('view:setLanguage', { language: key })
      }))
    },
    {
      label: '编码',
      submenu: [
        ...SUPPORTED_ENCODINGS.map(enc => ({
          label: `以 ${enc} 重新加载`,
          click: () => sendAction('encoding:reload', { encoding: enc })
        })),
        { type: 'separator' },
        ...SUPPORTED_ENCODINGS.map(enc => ({
          label: `以 ${enc} 保存`,
          click: () => sendAction('encoding:saveAs', { encoding: enc })
        })),
        { type: 'separator' },
        { label: '行尾：LF (Unix)', click: () => sendAction('eol:set', { eol: 'LF' }) },
        { label: '行尾：CRLF (Windows)', click: () => sendAction('eol:set', { eol: 'CRLF' }) },
        { label: '行尾：CR (Mac)', click: () => sendAction('eol:set', { eol: 'CR' }) }
      ]
    },
    {
      label: '帮助',
      submenu: [
        menuItem('help:mcp'),
        menuItem('help:shortcutSettings'),
        menuItem('help:shortcuts'),
        { type: 'separator' },
        { label: '访问项目目录', click: () => shell.showItemInFolder(path.join(__dirname, '..', 'package.json')) }
      ]
    }
  ];
  if (!isMac) {
    const help = template.find(m => m.label === '帮助');
    if (help) {
      help.submenu.push(
        { type: 'separator' },
        { role: 'about', label: '关于 caret' },
        { role: 'quit', label: '退出 caret' }
      );
    }
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function updateApplicationMenu() {
  buildMenu();
}

/**
 * 创建主窗口并按平台选择标题栏样式（Windows 保留自绘暗色标题栏）。
 * @author xiaogui
 * @since 2026-12-30 09:45:45
 */
function createWindow() {
  rendererReady = false;
  const iconPath = process.platform === 'win32'
    ? path.join(__dirname, '..', 'assets', 'icon.ico')
    : path.join(__dirname, '..', 'assets', 'icon.png');
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 760,
    minHeight: 520,
    title: 'caret',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    backgroundColor: '#1e222b',
    show: false,
    icon: fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());

  if (process.env.NP_SMOKE_TEST) {
    mainWindow.webContents.on('did-finish-load', async () => {
      await new Promise(r => setTimeout(r, 600));
      try {
        const typed = '这是保存测试内容\n第二行 hello';
        const tag = `np-smoke-${process.pid}`;
        const tmp = os.tmpdir();
        const fileToCopy = path.join(tmp, `${tag}-copy-target.txt`);
        const savePath = path.join(tmp, `${tag}-save.txt`);
        const encodingPath = path.join(tmp, `${tag}-encoding.txt`);
        fs.writeFileSync(fileToCopy, 'copy me', 'utf8');
        const treeRootA = path.join(tmp, `${tag}-tree-a`);
        const treeRootB = path.join(tmp, `${tag}-tree-b`);
        fs.mkdirSync(path.join(treeRootA, 'sub1', 'sub2'), { recursive: true });
        fs.writeFileSync(path.join(treeRootA, 'sub1', 'sub2', 'file.txt'), 'deep file', 'utf8');
        fs.mkdirSync(treeRootB, { recursive: true });
        fs.writeFileSync(path.join(treeRootB, 'readme.txt'), 'root b', 'utf8');
        const tabDir = path.join(tmp, `${tag}-tabs`);
        fs.rmSync(tabDir, { recursive: true, force: true });
        fs.mkdirSync(tabDir, { recursive: true });
        const tabPaths = ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt'].map(n => path.join(tabDir, n));
        tabPaths.forEach((p, i) => fs.writeFileSync(p, `file ${i}`, 'utf8'));
        // Markdown 预览测试素材：1x1 透明 PNG 与相对链接目标
        fs.writeFileSync(path.join(tabDir, 'pic.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
        fs.writeFileSync(path.join(tabDir, 'linked.md'), '# 链接目标\n\nlinked ok\n', 'utf8');
        const result = await mainWindow.webContents.executeJavaScript(`(async () => {
          const typed = ${JSON.stringify(typed)};
          const out = {
            editor: !!document.querySelector('.cm-editor'),
            tabs: document.querySelectorAll('.tab').length,
            status: document.getElementById('statusPos').textContent,
            theme: document.getElementById('app').dataset.theme,
            title: document.title
          };
          // Save / copy regression
          window.__npTest.state.view.dispatch({ changes: { from: 0, insert: typed } });
          const t = window.__npTest.activeTab();
          out.typedDoc = window.__npTest.tabDoc(t);
          out.dirtyBeforeSave = window.__npTest.isDirty(t);
          t.path = ${JSON.stringify(savePath)};
          t.name = ${JSON.stringify(path.basename(savePath))};
          out.saveOk = await window.__npTest.saveTab(t);
          out.dirtyAfterSave = window.__npTest.isDirty(t);
          out.docAfterSave = window.__npTest.tabDoc(t);
          out.focusedAfterSave = !!document.activeElement && document.activeElement.classList.contains('cm-content');
          await window.__npTest.handleAction('edit:copyAll');
          out.clipboardAll = await window.notepad.pasteText();
          window.__npTest.state.treeActive = false;
          await window.__npTest.handleAction('edit:selectAll');
          await window.__npTest.handleAction('edit:copy');
          out.clipboardSelection = await window.notepad.pasteText();
          // File copy via sidebar selection
          window.__npTest.state.selectedTreePath = ${JSON.stringify(fileToCopy)};
          window.__npTest.state.treeActive = true;
          await window.__npTest.handleAction('edit:copy');
          out.clipboardHasFile = await window.notepad.hasFileInClipboard();
          // Shortcut settings
          await window.__npTest.handleAction('help:shortcutSettings');
          out.shortcutModalVisible = !document.getElementById('shortcutsModal').hidden;
          out.shortcutRows = document.querySelectorAll('#shortcutList .shortcut-row').length;
          document.getElementById('shortcutSearch').value = '保存';
          window.__npTest.renderShortcutList();
          out.shortcutFilteredRows = document.querySelectorAll('#shortcutList .shortcut-row').length;
          document.getElementById('shortcutSearch').value = '';
          window.__npTest.renderShortcutList();
          out.setShortcutOk = await window.__npTest.applyShortcut('file:save', 'CmdOrCtrl+Shift+Y');
          out.conflictRejected = !(await window.__npTest.applyShortcut('file:open', 'CmdOrCtrl+Shift+Y'));
          out.customDisplay = window.__npTest.formatAccelerator('CmdOrCtrl+Shift+Y');
          out.recordedAcc = window.__npTest.eventToAccelerator({ key: 'k', metaKey: true, shiftKey: true, altKey: false, ctrlKey: false });
          document.getElementById('shortcutsClose').click();
          // Switch to a fresh empty tab for language sample / hover checks
          await window.__npTest.handleAction('file:new');
          out.newTabEmpty = window.__npTest.tabDoc(window.__npTest.activeTab()) === '';
          // Theme toggle
          document.querySelector('[data-action="view:toggleTheme"]').click();
          out.themeAfterToggle = document.getElementById('app').dataset.theme;
          // Find/replace panel
          document.querySelector('[data-action="search:find"]').click();
          const find = document.getElementById('findInput');
          find.value = '未命名';
          find.dispatchEvent(new Event('input'));
          out.searchPanelVisible = !document.getElementById('searchPanel').hidden;
          out.matchCount = document.getElementById('matchCount').textContent;
          document.getElementById('searchClose').click();
          // UI tooltip on hover
          const btn = document.querySelector('[data-action="view:toggleTheme"]');
          const tip = document.getElementById('uiTooltip');
          out.uiTooltip = false;
          for (let k = 0; k < 6 && !out.uiTooltip; k++) {
            btn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
            await new Promise(r => setTimeout(r, 320));
            out.uiTooltip = !tip.hidden && tip.textContent.includes('切换深色 / 浅色主题')
              && tip.textContent.includes(process.platform === 'win32' ? 'Ctrl+Shift+T' : '⇧⌘T');
          }
          btn.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));

          // Language switch + sample insertion + syntax highlighting
          document.querySelector('[data-action="view:openLanguage"]').click();
          out.langMenuVisible = !document.getElementById('dropdown').hidden;
          const jsItem = Array.from(document.querySelectorAll('.dropdown-item')).find(el => el.textContent.trim().startsWith('JavaScript'));
          if (jsItem) jsItem.click();
          out.langStatus = document.getElementById('statusLang').textContent;
          out.sampleLoaded = document.querySelector('.cm-content').textContent.includes('JavaScript 示例');
          out.highlightSpans = document.querySelectorAll('.cm-content span[class*="ͼ"]').length;
          out.htmlSample = document.querySelector('.cm-content').innerHTML.slice(0, 420);

          // Editor hover Quick Info on a keyword
          const spans = Array.from(document.querySelectorAll('.cm-content span'));
          const kwSpan = spans.find(el => el.textContent.trim() === 'function') || spans.find(el => el.textContent.includes('const'));
          out.kwFound = !!kwSpan;
          if (kwSpan) {
            const r = kwSpan.getBoundingClientRect();
            const hi = document.getElementById('hoverInfo');
            out.hoverInfo = false;
            for (let k = 0; k < 4 && !out.hoverInfo; k++) {
              kwSpan.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
              await new Promise(res => setTimeout(res, 240));
              out.hoverInfo = !hi.hidden && hi.textContent.includes('函数') && hi.textContent.includes('声明一个函数');
            }
          } else {
            out.hoverInfo = false;
          }

          // Encoding round-trip via IPC
          const tmp = ${JSON.stringify(encodingPath)};
          const sample = '你好，caret\\nline 2\\n';
          const encodings = ['UTF-8', 'UTF-8 BOM', 'GB18030', 'UTF-16LE'];
          out.encodings = {};
          for (const enc of encodings) {
            const w = await window.notepad.writeFile({ filePath: tmp, content: sample, encoding: enc, eol: 'CRLF' });
            const r = await window.notepad.readFile(tmp);
            out.encodings[enc] = w.ok && r.content === sample && r.eol === 'CRLF' && r.encoding === enc;
          }

          // Multi-root, nested folder tree, and folder creation
          const rootA = ${JSON.stringify(treeRootA)};
          const rootB = ${JSON.stringify(treeRootB)};
          const deepFile = ${JSON.stringify(path.join(treeRootA, 'sub1', 'sub2', 'file.txt'))};
          const createdDir = ${JSON.stringify(path.join(treeRootA, 'deep', 'nested', 'newdir'))};
          window.__npTest.addRootFolder(rootA);
          window.__npTest.addRootFolder(rootB);
          out.rootCount = window.__npTest.state.roots.length;
          out.rootRows = document.querySelectorAll('#fileTree .tree-root').length;
          await window.__npTest.expandAllTree();
          out.deepFileVisible = !!document.querySelector('[data-path="' + deepFile + '"]');
          out.treeGuideCount = document.querySelectorAll('#fileTree .tree-guide').length;
          out.rootActionButtons = document.querySelectorAll('#fileTree .tree-root-btn').length;
          window.__npTest.openMkdirDialog(rootA);
          out.mkdirModalVisible = !document.getElementById('mkdirModal').hidden;
          document.getElementById('mkdirInput').value = 'deep/nested/newdir';
          await window.__npTest.commitMkdir();
          out.createdDirVisible = !!document.querySelector('[data-path="' + createdDir + '"]');
          const filter = document.getElementById('treeFilter');
          filter.value = 'file.txt';
          filter.dispatchEvent(new Event('input'));
          await new Promise(r => setTimeout(r, 120));
          out.filterDeepMatch = !!document.querySelector('[data-path="' + deepFile + '"]');
          filter.value = '';
          filter.dispatchEvent(new Event('input'));

          // ---- Tab batch operations & save prompts ----
          const tabFiles = ${JSON.stringify(tabPaths)};
          const T = window.__npTest;
          let promptReply = 1;
          const prompts = [];
          T.setMessageHandler(async (opts) => {
            prompts.push({ buttons: opts.buttons, message: opts.message, detail: opts.detail });
            return promptReply;
          });
          const tabNames = () => T.state.tabs.map(t => t.name);
          const addTabByIndex = (i) => T.addTab({
            name: tabFiles[i].split('/').pop(), path: tabFiles[i], content: 'file ' + i
          }, true, false);

          // 关闭全部（未保存标签先提示，此处选“不保存”）
          promptReply = 1;
          await T.handleAction('file:closeAll');
          out.closeAllCleared = T.state.tabs.length === 0;
          out.emptyWelcomeVisible = !!document.querySelector('.editor-welcome');

          // 关闭左侧
          for (let i = 0; i < 5; i++) addTabByIndex(i);
          T.activateTab(T.state.tabs[2], false);
          T.showTabMenu(T.state.tabs[2], { left: 100, top: 100 });
          out.tabMenuVisible = !document.getElementById('dropdown').hidden;
          out.tabMenuLabels = Array.from(document.querySelectorAll('#dropdown .dropdown-item')).map(el => el.querySelector('span').textContent);
          document.getElementById('dropdown').hidden = true;
          await T.handleAction('file:closeLeft');
          out.afterCloseLeft = tabNames();

          // 关闭右侧
          await T.handleAction('file:closeAll');
          for (let i = 0; i < 5; i++) addTabByIndex(i);
          T.activateTab(T.state.tabs[2], false);
          await T.handleAction('file:closeRight');
          out.afterCloseRight = tabNames();

          // 关闭其他
          await T.handleAction('file:closeAll');
          for (let i = 0; i < 5; i++) addTabByIndex(i);
          T.activateTab(T.state.tabs[2], false);
          await T.handleAction('file:closeOther');
          out.afterCloseOther = tabNames();

          // 批量关闭未保存标签：先取消，再全部保存
          await T.handleAction('file:closeAll');
          addTabByIndex(0);
          addTabByIndex(1);
          T.activateTab(T.state.tabs[0], false);
          T.state.view.dispatch({ changes: { from: 0, insert: 'X' } });
          T.activateTab(T.state.tabs[1], false);
          T.state.view.dispatch({ changes: { from: 0, insert: 'Y' } });
          prompts.length = 0;
          promptReply = 2;
          await T.handleAction('file:closeAll');
          out.cancelKeepsTabs = tabNames();
          out.batchPromptCount = prompts.length;
          out.batchPrompt = prompts[0] || null;
          promptReply = 0;
          await T.handleAction('file:closeAll');
          out.tabsAfterSaveAllClose = tabNames();
          out.savedTabA = (await window.notepad.readFile(tabFiles[0])).content;
          out.savedTabB = (await window.notepad.readFile(tabFiles[1])).content;

          // 单个未保存标签：取消后保留，再选不保存关闭
          addTabByIndex(2);
          T.state.view.dispatch({ changes: { from: 0, insert: 'Z' } });
          prompts.length = 0;
          promptReply = 2;
          await T.handleAction('file:closeTab');
          out.singleCancelKeeps = tabNames();
          out.singlePrompt = prompts[0] || null;
          promptReply = 1;
          await T.handleAction('file:closeTab');
          out.singleCloseResult = tabNames();
          T.setMessageHandler(null);

          // ---- Markdown 预览 ----
          const mdPath = ${JSON.stringify(path.join(tabDir, 'preview.md'))};
          const mdSource = [
            '# 项目标题',
            '',
            '这是 **加粗** 与 \`行内代码\`，还有 [外部链接](https://example.com) 与 [跳到小节](#小节标题)。',
            '',
            '## 小节标题',
            '',
            '- [ ] 待办一',
            '- [x] 待办二',
            '',
            '1. 第一项',
            '2. 第二项',
            '',
            '| 列A | 列B |',
            '| --- | --- |',
            '| 1 | 2 |',
            '',
            '> 引用文本',
            '',
            '~~~js',
            'const x = 1;',
            '~~~',
            '',
            '![本地图](pic.png)',
            '',
            '<scr' + 'ipt>window.__xss = 1</scr' + 'ipt>',
            '<img src="x" onerror="window.__xss=2">',
            '[危险](javascript:alert(1))'
          ].join('\\n');
          const mdTab = T.addTab({ name: 'preview.md', path: mdPath, content: mdSource }, true, false);
          const previewPane = document.getElementById('previewPane');
          const previewContent = document.getElementById('previewContent');
          const previewBody = document.getElementById('previewBody');
          const previewToggleBtn = document.getElementById('previewToggleBtn');
          await T.handleAction('view:togglePreview');
          out.mdPreviewVisible = !previewPane.hidden && document.getElementById('editorSplit').classList.contains('preview-open');
          out.mdToggleActive = previewToggleBtn.classList.contains('active');
          out.mdHeading = previewContent.querySelector('h1') && previewContent.querySelector('h1').textContent;
          out.mdHeadingId = previewContent.querySelector('h2') && previewContent.querySelector('h2').id;
          out.mdStrong = previewContent.querySelector('strong') && previewContent.querySelector('strong').textContent;
          out.mdTable = previewContent.querySelectorAll('table').length;
          out.mdQuote = previewContent.querySelectorAll('blockquote').length;
          out.mdCodeLang = previewContent.querySelector('.md-code-lang') && previewContent.querySelector('.md-code-lang').textContent;
          out.mdCodeCopyBtn = !!previewContent.querySelector('.md-code-copy');
          const mdBoxes = Array.from(previewContent.querySelectorAll('input.md-task-checkbox'));
          out.mdTaskCount = mdBoxes.length;
          out.mdTaskInitial = mdBoxes.length === 2 && mdBoxes[0].checked === false && mdBoxes[1].checked === true;
          out.mdTaskDoneClass = previewContent.querySelectorAll('li.task-item.task-done').length;
          const mdImg = previewContent.querySelector('img.md-img');
          out.mdImageSrc = mdImg ? mdImg.getAttribute('src') : '';
          out.mdXss = window.__xss === undefined && previewContent.querySelectorAll('script').length === 0
            && !previewContent.querySelector('[onerror]') && !previewContent.querySelector('a[href^="javascript"]');
          out.mdStats = document.getElementById('previewStats').textContent;
          out.mdStatsHeadings = T.state.preview.lastStats && T.state.preview.lastStats.headings;

          // 代码复制按钮
          previewContent.querySelector('.md-code-copy').click();
          await new Promise(r => setTimeout(r, 80));
          out.mdCodeCopy = (await window.notepad.pasteText()).trim() === 'const x = 1;';
          // 恢复文件剪贴板（供主进程后续断言）
          T.state.selectedTreePath = ${JSON.stringify(fileToCopy)};
          T.state.treeActive = true;
          await T.handleAction('edit:copy');
          T.state.treeActive = false;

          // 任务勾选回写源码
          mdBoxes[0].checked = true;
          mdBoxes[0].dispatchEvent(new Event('change', { bubbles: true }));
          out.mdTaskToggleOn = T.tabDoc(mdTab).includes('- [x] 待办一') && T.tabDoc(mdTab).includes('- [x] 待办二');
          const mdBoxes2 = Array.from(previewContent.querySelectorAll('input.md-task-checkbox'));
          out.mdTaskRecheck = mdBoxes2.length === 2 && mdBoxes2[0].checked === true;
          mdBoxes2[0].checked = false;
          mdBoxes2[0].dispatchEvent(new Event('change', { bubbles: true }));
          out.mdTaskToggleOff = T.tabDoc(mdTab).includes('- [ ] 待办一');

          // 实时更新（防抖 140ms）
          T.state.view.dispatch({ changes: { from: T.state.view.state.doc.length, insert: '\\n\\n### 实时新增\\n' } });
          await new Promise(r => setTimeout(r, 300));
          out.mdLiveUpdate = !!Array.from(previewContent.querySelectorAll('h3')).find(el => el.textContent === '实时新增');
          out.mdStatsAfterLive = T.state.preview.lastStats && T.state.preview.lastStats.headings;

          // 仅预览模式
          await T.handleAction('view:previewMode', { mode: 'only' });
          out.mdOnlyMode = document.getElementById('editorSplit').classList.contains('preview-only')
            && getComputedStyle(document.getElementById('editorHost')).display === 'none';
          await T.handleAction('view:previewMode', { mode: 'split' });
          out.mdSplitMode = !document.getElementById('editorSplit').classList.contains('preview-only')
            && getComputedStyle(document.getElementById('editorHost')).display !== 'none';

          // 相对链接打开同目录 Markdown
          await T.handlePreviewLink('linked.md');
          const linkedTab = T.activeTab();
          out.mdLinkOpened = !!linkedTab && linkedTab.name === 'linked.md' && T.tabDoc(linkedTab).includes('链接目标');
          out.mdPreviewStays = !previewPane.hidden && !!previewContent.querySelector('h1') && previewContent.querySelector('h1').textContent === '链接目标';
          T.activateTab(mdTab, false);
          out.mdPreviewRestored = !previewPane.hidden && !!previewContent.querySelector('h1') && previewContent.querySelector('h1').textContent === '项目标题';

          // 非 Markdown 标签：预览自动隐藏，切换命令给出提示
          const plainTab = T.addTab({ name: 'plain.txt', content: 'plain text' }, true, false);
          out.mdHiddenOnPlain = previewPane.hidden === true && !document.getElementById('editorSplit').classList.contains('preview-open');
          out.mdToggleStillActivePref = T.state.preview.open === true;
          await T.handleAction('view:togglePreview');
          out.mdPlainRejected = T.state.preview.open === true && document.getElementById('toast').textContent.includes('Markdown');

          // 关闭预览
          T.activateTab(mdTab, false);
          out.mdPreviewBack = !previewPane.hidden;
          await T.handleAction('view:closePreview');
          out.mdPreviewClosed = previewPane.hidden === true && T.state.preview.open === false && !previewToggleBtn.classList.contains('active');

          // 清理预览测试标签
          T.removeTabs([mdTab, linkedTab, plainTab]);
          previewBody.scrollTop = 0;

          // MCP 集成弹窗（工具列表、状态、配置）
          await T.openMcpModal();
          out.mcpModalVisible = !document.getElementById('mcpModal').hidden;
          out.mcpStatusText = document.getElementById('mcpStatus').textContent;
          out.mcpConfigText = document.getElementById('mcpConfig').textContent;
          out.mcpToolCount = document.querySelectorAll('#mcpToolList .mcp-tool-chip').length;
          document.getElementById('mcpClose').click();
          out.mcpModalClosed = document.getElementById('mcpModal').hidden;
          return out;
        })()`);
        try {
          const saved = fs.readFileSync(savePath, 'utf8');
          result.savedFileSize = Buffer.byteLength(saved, 'utf8');
          result.savedFileMatches = saved === typed;
          result.savedFilePreview = saved;
          result.fileClipboard = process.platform === 'win32'
            ? readWindowsFileClipboard()
            : clipboard.readBuffer('public.file-url').toString();
          const editMenu = Menu.getApplicationMenu().items.find(i => i.label === '编辑');
          result.copyMenuBound = !!editMenu && editMenu.submenu.items.some(i => i.accelerator === 'CmdOrCtrl+C' && typeof i.click === 'function');
          const fileMenu = Menu.getApplicationMenu().items.find(i => i.label === '文件');
          const saveItem = fileMenu && fileMenu.submenu.items.find(i => i.label === '保存');
          result.customMenuAccelerator = saveItem && saveItem.accelerator;
          await mainWindow.webContents.executeJavaScript('window.notepad.resetShortcuts()');
          const fileMenuAfter = Menu.getApplicationMenu().items.find(i => i.label === '文件');
          const saveItemAfter = fileMenuAfter && fileMenuAfter.submenu.items.find(i => i.label === '保存');
          result.resetMenuAccelerator = saveItemAfter && saveItemAfter.accelerator;
          result.createdDirOnDisk = fs.existsSync(path.join(treeRootA, 'deep', 'nested', 'newdir'));
          const fileMenuItems = fileMenu ? fileMenu.submenu.items.map(i => i.label) : [];
          result.menuTabItems = ['关闭其他标签页', '关闭左侧标签页', '关闭右侧标签页', '关闭全部标签页'].every(l => fileMenuItems.includes(l));
          const autoPreserveItem = fileMenu && fileMenu.submenu.items.find(i => i.label === '退出时保留未保存内容（会话快照）');
          result.autoPreserveMenu = !!autoPreserveItem && autoPreserveItem.type === 'checkbox' && autoPreserveItem.checked === true;
          const closeAllItem = fileMenu && fileMenu.submenu.items.find(i => i.label === '关闭全部标签页');
          result.closeAllAccelerator = closeAllItem && closeAllItem.accelerator;
          const viewMenu = Menu.getApplicationMenu().items.find(i => i.label === '视图');
          const previewItem = viewMenu && viewMenu.submenu.items.find(i => i.label === 'Markdown 预览');
          result.previewMenuAccelerator = previewItem && previewItem.accelerator;
          const helpMenu = Menu.getApplicationMenu().items.find(i => i.label === '帮助');
          result.mcpMenuBound = !!helpMenu && helpMenu.submenu.items.some(i => i.label === 'MCP 集成…');
        } catch (err) {
          result.savedFileError = err.message;
        }
        try {
          result.mcp = await runMcpSmokeTest();
        } catch (err) {
          result.mcp = { error: err.message };
        }
        // 系统「用本应用打开文件」：open-file 事件 → 排队 → 渲染进程打开标签 / 添加根目录
        try {
          const sysOpenFile = path.join(tabDir, 'system-open.txt');
          const sysOpenContent = '由系统打开的文件\nsystem open line';
          fs.writeFileSync(sysOpenFile, sysOpenContent, 'utf8');
          app.emit('open-file', { preventDefault() {} }, sysOpenFile);
          let openedTab = null;
          for (let i = 0; i < 25 && !openedTab; i++) {
            await new Promise(r => setTimeout(r, 100));
            openedTab = await mainWindow.webContents.executeJavaScript(`(() => {
              const T = window.__npTest;
              const t = T.state.tabs.find(x => x.path === ${JSON.stringify(sysOpenFile)});
              return t ? { name: t.name, active: T.state.activeId === t.id, content: T.tabDoc(t), path: t.path } : null;
            })()`);
          }
          result.openFileEvent = !!openedTab && openedTab.active && openedTab.content === sysOpenContent;
          result.openFileEventName = openedTab && openedTab.name;
          result.openFileEventPath = openedTab && openedTab.path;
          result.openFileEventActive = openedTab && openedTab.active;

          const sysOpenDir = path.join(os.tmpdir(), `${tag}-sysdir`);
          fs.rmSync(sysOpenDir, { recursive: true, force: true });
          fs.mkdirSync(sysOpenDir, { recursive: true });
          fs.writeFileSync(path.join(sysOpenDir, 'inside.txt'), 'inside dir', 'utf8');
          app.emit('open-file', { preventDefault() {} }, sysOpenDir);
          let dirRootAdded = false;
          for (let i = 0; i < 25 && !dirRootAdded; i++) {
            await new Promise(r => setTimeout(r, 100));
            dirRootAdded = await mainWindow.webContents.executeJavaScript(`window.__npTest.state.roots.includes(${JSON.stringify(sysOpenDir)})`);
          }
          result.openDirEvent = dirRootAdded;

          const blankResult = await mainWindow.webContents.executeJavaScript(`(async () => {
            const T = window.__npTest;
            T.removeTabs(T.state.tabs.slice());
            T.addTab({ name: '未命名', content: '' });
            const blankBefore = T.state.tabs.length;
            await T.openSystemPaths([${JSON.stringify(sysOpenFile)}]);
            return { blankBefore, names: T.state.tabs.map(t => t.name), paths: T.state.tabs.map(t => t.path) };
          })()`);
          result.blankTabReplaced = blankResult.blankBefore === 1 && blankResult.names.length === 1 && blankResult.paths[0] === sysOpenFile;
          const dirBlankResult = await mainWindow.webContents.executeJavaScript(`(async () => {
            const T = window.__npTest;
            T.removeTabs(T.state.tabs.slice());
            T.addTab({ name: '未命名', content: '' });
            await T.openSystemPaths([${JSON.stringify(sysOpenDir)}]);
            return { tabs: T.state.tabs.length, hasView: !!T.state.view, roots: T.state.roots.includes(${JSON.stringify(sysOpenDir)}) };
          })()`);
          result.dirOpenKeepsBlankTab = dirBlankResult.tabs === 1 && dirBlankResult.hasView && dirBlankResult.roots;
        } catch (err) {
          result.openFileError = err.message;
        }
        // 会话快照与恢复：写入快照 → 校验磁盘 → 模拟重启恢复 → 校验脏内容/根目录/丢弃语义
        try {
          const sessionFile = path.join(tabDir, 'session-note.txt');
          fs.writeFileSync(sessionFile, '原始磁盘内容', 'utf8');
          const sessionRes = await mainWindow.webContents.executeJavaScript(`(async () => {
            const T = window.__npTest;
            const out = {};
            T.setSessionAuto(false);
            T.removeTabs(T.state.tabs.slice());
            T.setDiscardOnExit(false);
            T.state.roots = [];
            T.state.expanded.clear();
            const fileTab = T.addTab({ name: 'session-note.txt', path: ${JSON.stringify(sessionFile)}, content: '原始磁盘内容', encoding: 'UTF-8', eol: 'LF' });
            T.activateTab(fileTab, false);
            T.state.view.dispatch({ changes: { from: T.state.view.state.doc.length, insert: '\\n未保存的修改行' } });
            const untitled = T.addTab({ name: '未命名', content: '' });
            T.activateTab(untitled, false);
            T.state.view.dispatch({ changes: { from: 0, insert: '临时草稿内容' } });
            T.addRootFolder(${JSON.stringify(treeRootB)});
            await new Promise(r => setTimeout(r, 80));
            const saved = await T.flushSession('smoke');
            out.saved = !!(saved && saved.ok);
            out.savedBackups = saved && saved.backups;
            out.savedTabs = saved && saved.tabs;
            // 模拟重新启动：清空内存状态后从磁盘恢复
            T.removeTabs(T.state.tabs.slice());
            T.state.roots = [];
            T.state.expanded.clear();
            const restored = await T.restoreSession();
            out.restored = !!(restored && restored.restored);
            out.restoredTabs = restored && restored.tabs;
            out.restoredDirty = restored && restored.dirty;
            out.restoredRoots = restored && restored.roots;
            out.tabs = T.state.tabs.map(t => ({ name: t.name, path: t.path, doc: T.tabDoc(t), dirty: T.isDirty(t), active: t.id === T.state.activeId }));
            out.hasRoot = T.state.roots.includes(${JSON.stringify(treeRootB)});
            out.toast = document.getElementById('toast').textContent;
            out.rootShown = document.getElementById('fileTree').textContent.includes('readme.txt');
            // 丢弃语义：退出选择「不保存」时，脏内容不进入快照
            T.setDiscardOnExit(true);
            const discardSnap = T.buildSessionSnapshot('quit-discard');
            out.discardTabCount = discardSnap.tabs.length;
            out.discardHasContent = discardSnap.tabs.some(t => typeof t.content === 'string');
            out.discardUntitledDropped = !discardSnap.tabs.some(t => !t.path);
            T.setDiscardOnExit(false);
            const settings = await window.notepad.getSettings();
            out.autoPreserveDefault = !!settings && settings.autoPreserveOnExit === true;
            T.removeTabs(T.state.tabs.slice());
            T.state.roots = [];
            T.state.expanded.clear();
            T.renderTree();
            T.setSessionAuto(true);
            return out;
          })()`);
          result.session = sessionRes;
          const sessJson = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'session', 'session.json'), 'utf8'));
          result.sessionDiskTabs = sessJson.tabs.map(t => ({ name: t.name, dirty: t.dirty, backup: !!t.backup, hasContent: typeof t.content === 'string' }));
          const backupsDir = path.join(app.getPath('userData'), 'session', 'backups');
          const backupFiles = fs.readdirSync(backupsDir).filter(f => !f.endsWith('.tmp'));
          result.sessionBackupFiles = backupFiles.length;
          result.sessionBackupContents = backupFiles.map(f => fs.readFileSync(path.join(backupsDir, f), 'utf8'));
          result.sessionDiskUntouched = fs.readFileSync(sessionFile, 'utf8') === '原始磁盘内容';
          await mainWindow.webContents.executeJavaScript('window.notepad.clearSession()');
        } catch (err) {
          result.sessionError = err.message;
        }
        console.log('SMOKE_RESULT', JSON.stringify(result));
        for (const f of [fileToCopy, savePath, encodingPath]) fs.rmSync(f, { force: true });
        fs.rmSync(treeRootA, { recursive: true, force: true });
        fs.rmSync(treeRootB, { recursive: true, force: true });
        fs.rmSync(tabDir, { recursive: true, force: true });
        fs.rmSync(path.join(os.tmpdir(), `${tag}-sysdir`), { recursive: true, force: true });
        allowClose = true;
        app.quit();
      } catch (err) {
        console.log('SMOKE_ERROR', err.message);
        allowClose = true;
        app.quit();
      }
    });
  }

  // 跨进程会话恢复端到端测试（NP_E2E_SESSION=write|verify|closeprompt，配合 NP_USER_DATA_DIR 使用）
  if (process.env.NP_E2E_SESSION && !process.env.NP_SMOKE_TEST) {
    mainWindow.webContents.on('did-finish-load', async () => {
      await new Promise(r => setTimeout(r, 1500));
      const phase = process.env.NP_E2E_SESSION;
      const file = process.env.NP_E2E_SESSION_FILE || '';
      const rootDir = process.env.NP_E2E_SESSION_DIR || '';
      if (phase === 'closeprompt') {
        // 关闭询问（关闭「退出时保留未保存内容」）：先选择「取消」窗口保持打开，再选择「不保存」→ 关闭且快照不保留未保存内容
        appSettings.autoPreserveOnExit = false;
        try {
          await mainWindow.webContents.executeJavaScript(`(() => {
            const T = window.__npTest;
            T.state.view.dispatch({ changes: { from: 0, insert: '退出测试草稿' } });
            window.__lastPrompt = null;
            T.setMessageHandler(async (opts) => { window.__lastPrompt = opts.message; return 2; });
          })()`);
          mainWindow.webContents.send('app:request-close', { autoPreserve: false });
          await new Promise(r => setTimeout(r, 500));
          const cancelState = {
            windowAlive: !!mainWindow && !mainWindow.isDestroyed(),
            prompt: await mainWindow.webContents.executeJavaScript('window.__lastPrompt')
          };
          await mainWindow.webContents.executeJavaScript(`window.__npTest.setMessageHandler(async () => 1)`);
          mainWindow.webContents.send('app:request-close', { autoPreserve: false });
          await new Promise(r => setTimeout(r, 700));
          const closed = !mainWindow || mainWindow.isDestroyed();
          const sess = sessionStore.load();
          console.log('E2E_CLOSE', JSON.stringify({
            cancelState,
            closed,
            reason: sess && sess.reason,
            tabs: sess ? sess.tabs.map(t => ({ name: t.name, path: t.path, dirty: t.dirty, hasContent: typeof t.content === 'string' })) : null
          }));
        } catch (err) {
          console.log('E2E_CLOSE_ERROR', err.message);
        }
        allowClose = true;
        app.quit();
        return;
      }
      if (phase === 'term') {
        // 模拟系统关机 / 注销向进程发送 SIGTERM：关闭防抖快照，仅依赖终止信号触发同步落盘
        try {
          const out = await mainWindow.webContents.executeJavaScript(`(async () => {
            try {
              const T = window.__npTest;
              if (!T) return { error: '__npTest missing' };
              T.setSessionAuto(false);
              T.state.view.dispatch({ changes: { from: 0, insert: 'SIGTERM 未保存内容' } });
              return { ok: true, tabs: T.state.tabs.length, dirty: T.state.tabs.map(t => T.isDirty(t)) };
            } catch (err) { return { error: err.message }; }
          })()`);
          console.log('E2E_READY', JSON.stringify(out));
        } catch (err) {
          console.log('E2E_TERM_ERROR', err.message);
        }
        return;
      }
      if (phase === 'autopreservequit') {
        // 默认「退出时保留未保存内容」：Cmd+Q 不弹询问，未保存内容随会话保留并退出
        try {
          await mainWindow.webContents.executeJavaScript(`(() => {
            const T = window.__npTest;
            T.state.view.dispatch({ changes: { from: 0, insert: '自动保留的草稿' } });
          })()`);
          const t0 = Date.now();
          const guard = setTimeout(() => {
            console.log('E2E_AP_QUIT', JSON.stringify({ quit: false, aliveAfterMs: Date.now() - t0 }));
            app.exit(1);
          }, 3000);
          if (guard.unref) guard.unref();
          app.once('will-quit', () => {
            console.log('E2E_AP_QUIT', JSON.stringify({ quit: true, elapsed: Date.now() - t0 }));
          });
          app.quit();
        } catch (err) {
          console.log('E2E_AP_ERROR', err.message);
        }
        return;
      }
      if (phase === 'quitprompt') {
        // Cmd+Q 流程（关闭「退出时保留未保存内容」）：before-quit → 渲染进程询问 → 按 NP_E2E_CHOICE 选择（0 全部保存 / 1 不保存）→ 应真正退出
        appSettings.autoPreserveOnExit = false;
        try {
          const choice = Number(process.env.NP_E2E_CHOICE || '1');
          const quitFile = process.env.NP_E2E_SESSION_FILE || '';
          await mainWindow.webContents.executeJavaScript(`(async () => {
            const T = window.__npTest;
            const file = ${JSON.stringify(quitFile)};
            T.setMessageHandler(async () => ${Number.isFinite(choice) ? choice : 1});
            if (file) {
              await T.openFilePath(file);
              T.state.view.dispatch({ changes: { from: T.state.view.state.doc.length, insert: '\\n退出前保存的行' } });
            } else {
              T.state.view.dispatch({ changes: { from: 0, insert: '退出测试草稿' } });
            }
          })()`);
          const t0 = Date.now();
          const guard = setTimeout(() => {
            console.log('E2E_QUIT', JSON.stringify({ quit: false, aliveAfterMs: Date.now() - t0 }));
            app.exit(1);
          }, 3000);
          if (guard.unref) guard.unref();
          app.once('will-quit', () => {
            console.log('E2E_QUIT', JSON.stringify({ quit: true, elapsed: Date.now() - t0 }));
          });
          app.quit();
        } catch (err) {
          console.log('E2E_QUIT_ERROR', err.message);
        }
        return;
      }
      try {
        const out = await mainWindow.webContents.executeJavaScript(`(async () => {
          const T = window.__npTest;
          const phase = ${JSON.stringify(phase)};
          const file = ${JSON.stringify(file)};
          const rootDir = ${JSON.stringify(rootDir)};
          if (phase === 'write') {
            T.state.view.dispatch({ changes: { from: 0, insert: '关机前未保存的临时内容\\n第二行' } });
            await T.openFilePath(file);
            T.state.view.dispatch({ changes: { from: T.state.view.state.doc.length, insert: '\\n未保存的追加行' } });
            if (rootDir) T.addRootFolder(rootDir);
            const saved = await T.flushSession('shutdown');
            return {
              saved: !!(saved && saved.ok),
              tabs: T.state.tabs.map(t => ({ name: t.name, path: t.path, dirty: T.isDirty(t), doc: T.tabDoc(t), active: t.id === T.state.activeId }))
            };
          }
          return {
            tabs: T.state.tabs.map(t => ({ name: t.name, path: t.path, dirty: T.isDirty(t), doc: T.tabDoc(t), active: t.id === T.state.activeId })),
            activeName: T.activeTab() && T.activeTab().name,
            roots: T.state.roots.slice(),
            toast: document.getElementById('toast').textContent
          };
        })()`);
        if (file) {
          try { out.diskFile = fs.readFileSync(file, 'utf8'); } catch (_) { out.diskFile = null; }
        }
        console.log('E2E_SESSION', JSON.stringify(out));
      } catch (err) {
        console.log('E2E_SESSION_ERROR', err.message);
      }
      if (phase === 'write') app.exit(0);
      else { allowClose = true; app.quit(); }
    });
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('close', (event) => {
    // 系统关机/注销或已确认关闭时直接放行，由渲染进程 beforeunload 同步写入会话快照
    if (allowClose || shuttingDown) return;
    event.preventDefault();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('app:request-close', { autoPreserve: getAutoPreserve() });
    }
  });

  mainWindow.on('closed', () => { mainWindow = null; });
}

// 系统即将关机 / 注销 / 进程收到终止信号：不再弹出保存询问，立即同步落盘会话快照后退出。
// 渲染进程 beforeunload 中会通过同步 IPC 写入最新快照；此外编辑期间也会持续做防抖快照。
function handleSystemTermination() {
  if (shuttingDown) return;
  shuttingDown = true;
  allowClose = true;
  if (mainWindow && !mainWindow.isDestroyed()) {
    try { mainWindow.webContents.send('app:system-shutdown'); } catch (_) { /* ignore */ }
  }
  app.quit();
  const timer = setTimeout(() => app.exit(0), 2500);
  if (timer.unref) timer.unref();
}

function setupShutdownProtection() {
  try {
    powerMonitor.on('shutdown', (event) => {
      if (event && typeof event.preventDefault === 'function') {
        try { event.preventDefault(); } catch (_) { /* ignore */ }
      }
      handleSystemTermination();
    });
  } catch (_) { /* ignore */ }
}

for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(sig, () => {
    if (MCP_MODE) { app.exit(0); return; }
    handleSystemTermination();
  });
}

/**
 * 冒烟测试：启动真实 MCP stdio 服务子进程，通过 JSON-RPC 调用全部工具并核对编辑器状态与磁盘结果。
 * @author xiaogui
 * @since 2026-12-30 09:27:47
 */
function runMcpSmokeTest() {
  return new Promise((resolve) => {
    const out = {};
    const dir = path.join(os.tmpdir(), `np-smoke-mcp-${process.pid}`);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    delete env.NP_SMOKE_TEST;
    delete env.NP_MCP_DEBUG;
    // 冒烟测试使用隔离的 userData 时，让 MCP stdio 子进程读取同一目录下的桥接发现文件
    env.NP_BRIDGE_DIR = app.getPath('userData');
    const child = spawn(process.execPath, [path.join(__dirname, 'mcp', 'server.js')], {
      env,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let stdoutBuf = '';
    let stderrBuf = '';
    let seq = 1;
    const pending = new Map();
    const notifications = [];
    let finished = false;

    const finish = () => {
      if (finished) return;
      finished = true;
      try { child.stdin.end(); } catch (_) { /* ignore */ }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) { /* ignore */ } }, 300);
      fs.rmSync(dir, { recursive: true, force: true });
      resolve(out);
    };

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      let idx;
      while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, idx).trim();
        stdoutBuf = stdoutBuf.slice(idx + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); }
        catch (_) { out.badStdoutLine = line.slice(0, 160); continue; }
        if (msg.id != null && pending.has(msg.id)) {
          const p = pending.get(msg.id);
          pending.delete(msg.id);
          p(msg);
        } else {
          notifications.push(msg);
        }
      }
    });
    child.stderr.on('data', (chunk) => { stderrBuf += chunk.toString('utf8'); });
    child.on('error', (err) => { out.spawnError = err.message; finish(); });

    const rpc = (method, params) => new Promise((resolve, reject) => {
      const id = seq++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`RPC 超时：${method}`));
      }, 20000);
      pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }) + '\n');
    });

    const callTool = async (name, args) => {
      const res = await rpc('tools/call', { name, arguments: args || {} });
      if (!res.result) throw new Error(`${name} 无 result：${JSON.stringify(res.error)}`);
      const text = res.result.content && res.result.content[0] ? res.result.content[0].text : '';
      let data = null;
      if (!res.result.isError) {
        try { data = JSON.parse(text); } catch (_) { data = text; }
      }
      return { isError: !!res.result.isError, text, data };
    };

    (async () => {
      const init = await rpc('initialize', {
        protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'np-smoke', version: '1.0' }
      });
      out.initialize = init.result && init.result.serverInfo;
      out.protocol = init.result && init.result.protocolVersion;
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
      const ping = await rpc('ping', {});
      out.ping = !!ping.result;
      const listed = await rpc('tools/list', {});
      out.toolNames = (listed.result.tools || []).map(t => t.name);
      out.toolSchemaOk = (listed.result.tools || []).every(t => t.name && t.description && t.inputSchema && t.inputSchema.type === 'object');

      const st = await callTool('get_state');
      out.stateOk = !st.isError && Array.isArray(st.data.tabs) && Array.isArray(st.data.available_languages);
      out.initialTabs = st.data.tabs.map(t => t.id);

      // 新建标签页并编辑
      const created = await callTool('new_file', {
        name: 'mcp-demo.js',
        content: '// 头部\nconst a = 1;\nconst b = 2;\nfunction add(x, y) { return x + y; }\n',
        language: 'javascript'
      });
      out.newFileOk = !created.isError && created.data.tab.name === 'mcp-demo.js';
      const tabId = created.data.tab.id;
      out.newFileLang = created.data.tab.language;
      out.newFileDirty = created.data.tab.dirty;

      const read1 = await callTool('read_content', { tab_id: tabId });
      out.readOk = !read1.isError && read1.data.content.includes('function add') && read1.data.total_lines === 5;
      const ranged = await callTool('read_content', { tab_id: tabId, start_line: 2, end_line: 3 });
      out.readRangeOk = ranged.data.content === 'const a = 1;\nconst b = 2;';

      const rep1 = await callTool('replace_text', { tab_id: tabId, search: 'const', replace: 'let' });
      out.replaceAll = !rep1.isError && rep1.data.replaced === 2;
      const rep2 = await callTool('replace_text', { tab_id: tabId, search: 'let (\\w+) = (\\d+)', replace: 'let $1 = $2 + 10', regex: true });
      out.replaceRegex = rep2.data.replaced === 2;
      const rep3 = await callTool('replace_text', { tab_id: tabId, search: 'x', replace: 'X', all: false, case_sensitive: true });
      out.replaceFirst = !rep3.isError && rep3.data.replaced === 1;
      const rep0 = await callTool('replace_text', { tab_id: tabId, search: 'NOT_PRESENT_ANYWHERE', replace: 'x' });
      out.replaceNone = !rep0.isError && rep0.data.replaced === 0;

      const rl1 = await callTool('replace_lines', { tab_id: tabId, start_line: 3, end_line: 3, text: 'let b = 10 + 20; // replaced', expected_text: 'let b = 2 + 10;' });
      out.replaceLinesOk = !rl1.isError && rl1.data.replaced_lines[0] === 3;
      const rl2 = await callTool('replace_lines', { tab_id: tabId, start_line: 3, end_line: 3, text: 'NOPE', expected_text: 'wrong' });
      out.replaceLinesGuard = rl2.isError;

      const ins1 = await callTool('insert_text', { tab_id: tabId, line: 1, column: 1, text: '/* header */\n' });
      out.insertLineOk = !ins1.isError && ins1.data.total_lines === 6;
      const ins2 = await callTool('insert_text', { tab_id: tabId, text: '\n// footer' });
      out.insertAppendOk = !ins2.isError;
      const read2 = await callTool('read_content', { tab_id: tabId });
      out.afterEdits = read2.data.content;
      out.dirtyAfterEdits = read2.data.dirty;

      const goto = await callTool('goto_line', { tab_id: tabId, line: 2 });
      out.gotoOk = !goto.isError && goto.data.cursor.line === 2 && goto.data.line_text === '// 头部';
      const sel = await callTool('set_selection', { tab_id: tabId, from_line: 1, from_column: 1, to_line: 1 });
      out.selectionOk = !sel.isError && sel.data.selection && sel.data.selection.text === '/* header */';

      const found = await callTool('find', { tab_id: tabId, scope: 'tab', query: 'let' });
      out.findCount = found.data.returned;
      const foundAll = await callTool('find', { query: 'function', scope: 'all_tabs' });
      out.findAllOk = !foundAll.isError && foundAll.data.returned >= 1;

      // 保存（自动创建父目录）
      const savePath = `${dir}/nested/demo.js`;
      const saved = await callTool('save_file', { tab_id: tabId, path: savePath });
      out.saveOk = !saved.isError && saved.data.saved === true && saved.data.tab.dirty === false;
      out.saveOnDisk = fs.existsSync(savePath) && fs.readFileSync(savePath, 'utf8') === read2.data.content;

      // 编码与行尾：GBK + CRLF
      await callTool('set_format', { tab_id: tabId, encoding: 'GBK', eol: 'CRLF' });
      await callTool('save_file', { tab_id: tabId });
      const gbkBuf = fs.readFileSync(savePath);
      out.gbkCrlf = gbkBuf.includes(Buffer.from([0xCD, 0xB7, 0xB2, 0xBF]))
        && gbkBuf.includes(Buffer.from('\r\n')) && !gbkBuf.includes(Buffer.from('头部', 'utf8'));
      await callTool('set_format', { tab_id: tabId, encoding: 'UTF-8', eol: 'LF' });
      await callTool('save_file', { tab_id: tabId });
      out.backUtf8 = fs.readFileSync(savePath, 'utf8') === read2.data.content;

      // 语言切换
      const setPy = await callTool('set_language', { tab_id: tabId, language: 'Python' });
      out.setLangLabel = !setPy.isError && setPy.data.tab.language === 'python';
      const setAuto = await callTool('set_language', { tab_id: tabId, language: 'auto' });
      out.setLangAuto = setAuto.data.tab.language === 'javascript';
      const badLang = await callTool('set_language', { tab_id: tabId, language: 'brainfuck' });
      out.badLangError = badLang.isError;

      // 文件夹搜索
      const fif = await callTool('find_in_files', { path: dir, query: 'function add', file_glob: '*.js' });
      const samePath = (a, b) => String(a || '').replace(/\\/g, '/') === String(b || '').replace(/\\/g, '/');
      out.findInFiles = !fif.isError && fif.data.returned === 1 && samePath(fif.data.matches[0].path, savePath) && fif.data.matches[0].line === 5;

      // 新建文件夹 + 添加根目录 + 列目录
      const cf = await callTool('create_folder', { parent: dir, name: 'deep/nested/newdir' });
      out.createFolder = !cf.isError && fs.existsSync(`${dir}/deep/nested/newdir`);
      const af = await callTool('add_folder', { path: dir });
      out.addFolder = !af.isError && af.data.roots.includes(dir);
      const ld = await callTool('list_dir', { path: dir, recursive: true });
      const rels = (ld.data.entries || []).map(e => e.relative);
      out.listDirOk = rels.includes('nested/demo.js') && rels.includes('deep/nested/newdir');
      const rootsNow = await callTool('get_state');
      out.rootsHasDir = rootsNow.data.roots.includes(dir);

      // 内置命令
      const ra = await callTool('run_action', { action: 'view:zoomIn' });
      await callTool('run_action', { action: 'view:zoomReset' });
      out.runActionOk = !ra.isError;
      const badAction = await callTool('run_action', { action: 'file:open' });
      out.badActionRejected = badAction.isError;

      // 资源
      const rl = await rpc('resources/list', {});
      const tabUri = `caret://tab/${tabId}`;
      out.resourceListed = (rl.result.resources || []).some(r => r.uri === tabUri);
      const rr = await rpc('resources/read', { uri: tabUri });
      out.resourceReadOk = rr.result && rr.result.contents && rr.result.contents[0].text === read2.data.content;

      // 全部保存
      await callTool('insert_text', { tab_id: tabId, text: '// dirty' });
      const sa = await callTool('save_all');
      out.saveAllOk = !sa.isError && sa.data.saved_count >= 1 && fs.readFileSync(savePath, 'utf8').endsWith('// dirty');

      // 关闭保护
      await callTool('insert_text', { tab_id: tabId, text: '!' });
      const close1 = await callTool('close_tab', { tab_id: tabId });
      out.closeDirtyRejected = close1.isError && close1.text.includes('save');
      const close2 = await callTool('close_tab', { tab_id: tabId, discard: true });
      out.closeDiscardOk = !close2.isError && close2.data.closed.id === tabId;

      // 重新打开 & 激活 & 关闭
      const opened = await callTool('open_file', { path: savePath, line: 2 });
      out.openFileOk = !opened.isError && opened.data.tab.name === 'demo.js'
        && opened.data.tab.language === 'javascript' && opened.data.tab.cursor.line === 2;
      out.openFileFormat = `${opened.data.tab.encoding}/${opened.data.tab.eol}`;
      out.openFileTruncated = opened.data.truncated;

      // Markdown 预览工具
      const previewOnJs = await callTool('set_preview', { mode: 'split' });
      out.previewRejectsNonMarkdown = previewOnJs.isError;
      const mdTab = await callTool('new_file', { name: 'preview-test.md', content: '# 预览标题\n\n- [ ] 任务\n', language: 'markdown' });
      const mdId = mdTab.data.tab.id;
      const pv1 = await callTool('set_preview', { mode: 'split' });
      out.previewSplitOk = !pv1.isError && pv1.data.preview.visible === true && pv1.data.preview.mode === 'split'
        && !!pv1.data.preview.stats && pv1.data.preview.stats.headings === 1;
      const pvState = await callTool('get_state');
      out.previewInState = !!(pvState.data.preview && pvState.data.preview.visible === true);
      const pv2 = await callTool('set_preview', { mode: 'only' });
      out.previewOnlyOk = !pv2.isError && pv2.data.preview.mode === 'only' && pv2.data.preview.visible === true;
      const pv3 = await callTool('set_preview', { mode: 'off' });
      out.previewOffOk = !pv3.isError && pv3.data.preview.visible === false && pv3.data.preview.open === false;
      await callTool('close_tab', { tab_id: mdId, discard: true });

      const second = await callTool('new_file', { name: 'other.md', content: '# Title\n', activate: false });
      const act = await callTool('activate_tab', { tab_id: second.data.tab.id });
      out.activateOk = !act.isError && act.data.active_tab_id === second.data.tab.id;
      const closeThird = await callTool('close_tab', { tab_id: second.data.tab.id, discard: true });
      out.closeCleanOk = !closeThird.isError;

      const badTab = await callTool('read_content', { tab_id: 999999 });
      out.badTabError = badTab.isError;
      const unknown = await rpc('foo/bar', {});
      out.unknownMethod = unknown.error && unknown.error.code === -32601;
      out.notifications = notifications.length;
      out.stderr = stderrBuf.slice(0, 300);
      finish();
    })().catch((err) => {
      out.testError = err.message;
      finish();
    });
  });
}

function registerIPC() {
  ipcMain.handle('dialog:openFiles', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '打开文件',
      properties: ['openFile', 'multiSelections']
    });
    if (result.canceled) return [];
    return result.filePaths.map(p => {
      try { return readDocument(p); } catch (err) { return { error: err.message, path: p }; }
    });
  });

  ipcMain.handle('dialog:openFolder', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '打开 / 添加文件夹（可多选）',
      properties: ['openDirectory', 'multiSelections']
    });
    if (result.canceled) return [];
    return result.filePaths;
  });

  ipcMain.handle('dialog:saveAs', async (_, defaultPath) => {
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '另存为',
      defaultPath: defaultPath || 'Untitled.txt'
    });
    return result.canceled ? null : result.filePath;
  });

  ipcMain.handle('dialog:message', async (_, options) => {
    const result = await dialog.showMessageBox(mainWindow, {
      type: options.type || 'question',
      buttons: options.buttons || ['确定'],
      defaultId: options.defaultId ?? 0,
      cancelId: options.cancelId ?? 1,
      title: options.title || 'caret',
      message: options.message || '',
      detail: options.detail || ''
    });
    return result.response;
  });

  ipcMain.handle('fs:readFile', (_, filePath, encoding) => {
    const target = resolveUserPath(filePath);
    try { return readDocument(target, encoding); }
    catch (err) { return { error: err.message, path: target || filePath }; }
  });

  ipcMain.handle('fs:writeFile', (_, { filePath, content, encoding, eol }) => {
    const target = resolveUserPath(filePath);
    try {
      if (!target) return { ok: false, error: '文件路径为空' };
      const buf = encodeContent(content, encoding, eol);
      fs.writeFileSync(target, buf);
      const stat = fs.statSync(target);
      return { ok: true, path: target, size: stat.size, mtime: stat.mtimeMs, encoding, eol };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('fs:listDir', (_, dirPath, options = {}) => {
    const target = resolveUserPath(dirPath);
    try {
      const stat = fs.statSync(target);
      if (!stat.isDirectory()) return { error: '不是目录', path: target };
      const includeHidden = !!(options && options.includeHidden);
      const entries = fs.readdirSync(target, { withFileTypes: true });
      return entries
        .filter(e => includeHidden || !e.name.startsWith('.'))
        .map(e => ({
          name: e.name,
          path: path.join(target, e.name),
          isDir: e.isDirectory(),
          size: e.isFile() ? fs.statSync(path.join(target, e.name)).size : 0
        }))
        .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name, 'zh-CN') : a.isDir ? -1 : 1));
    } catch (err) {
      return { error: err.message, path: target || dirPath };
    }
  });

  ipcMain.handle('fs:ensureDir', (_, dirPath) => {
    try {
      const target = resolveUserPath(dirPath);
      if (!target) return { ok: false, error: '目录路径为空' };
      fs.mkdirSync(target, { recursive: true });
      if (!fs.statSync(target).isDirectory()) return { ok: false, error: '目标不是目录' };
      return { ok: true, path: target };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('fs:exists', (_, p) => {
    const target = resolveUserPath(p);
    return !!target && fs.existsSync(target);
  });

  ipcMain.handle('fs:isDir', (_, p) => {
    try { return fs.statSync(resolveUserPath(p)).isDirectory(); } catch (_) { return false; }
  });

  // 渲染进程初始化完成：取走启动阶段（open-file / 命令行参数）排队等待打开的文件，
  // 此后新到的请求改由 app:openFiles 事件推送
  ipcMain.handle('app:getPendingOpenFiles', () => {
    rendererReady = true;
    return pendingOpenPaths.splice(0, pendingOpenPaths.length);
  });

  ipcMain.handle('fs:mkdir', (_, { parentDir, name }) => {
    try {
      const raw = String(name == null ? '' : name).trim();
      if (!raw) return { ok: false, error: '请输入文件夹名称' };
      if (raw.includes('\0')) return { ok: false, error: '名称包含非法字符' };
      if (path.isAbsolute(raw)) return { ok: false, error: '请输入相对当前目录的名称' };
      const base = resolveUserPath(parentDir);
      const target = path.resolve(base, raw);
      if (target === base || !target.startsWith(base + path.sep)) {
        return { ok: false, error: '名称不能跳出当前目录' };
      }
      const existed = fs.existsSync(target);
      if (existed && !fs.statSync(target).isDirectory()) {
        return { ok: false, error: '同名文件已存在' };
      }
      fs.mkdirSync(target, { recursive: true });
      return { ok: true, path: target, name: path.basename(target), relative: path.relative(base, target), existed };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('clipboard:writeText', (_, text) => {
    clipboard.clear();
    clipboard.writeText(String(text == null ? '' : text));
    return true;
  });
  ipcMain.handle('clipboard:readText', () => clipboard.readText());
  ipcMain.handle('clipboard:writeFile', (_, filePath) => {
    try {
      const resolved = path.resolve(filePath);
      if (!fs.existsSync(resolved)) return { ok: false, error: '文件不存在' };
      clipboard.clear();
      if (process.platform === 'win32') {
        return setWindowsFileClipboard(resolved)
          ? { ok: true, path: resolved }
          : { ok: false, error: '无法写入 Windows 文件剪贴板' };
      }
      clipboard.writeBuffer('public.file-url', Buffer.from('file://' + encodeURI(resolved)));
      return { ok: true, path: resolved };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
  ipcMain.handle('clipboard:hasFile', () => {
    try {
      if (process.platform === 'win32') return hasWindowsFileClipboard();
      return clipboard.availableFormats().includes('public.file-url')
        || clipboard.availableFormats().includes('text/uri-list');
    } catch (_) { return false; }
  });
  ipcMain.handle('file:copyTo', async (_, filePath) => {
    const src = path.resolve(filePath);
    if (!fs.existsSync(src)) return { ok: false, error: '文件不存在' };
    const result = await dialog.showOpenDialog(mainWindow, {
      title: `复制 ${path.basename(src)} 到…`,
      properties: ['openDirectory', 'createDirectory']
    });
    if (result.canceled) return { canceled: true };
    const dest = path.join(result.filePaths[0], path.basename(src));
    if (path.resolve(dest) === src) return { ok: false, error: '目标目录与源文件相同' };
    try {
      fs.copyFileSync(src, dest);
      return { ok: true, path: dest };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
  ipcMain.handle('shell:showInFolder', (_, p) => {
    shell.showItemInFolder(path.resolve(p));
    return true;
  });
  ipcMain.handle('shell:openExternal', (_, url) => {
    try {
      const u = new URL(String(url || ''));
      if (!['http:', 'https:', 'mailto:'].includes(u.protocol)) return false;
      shell.openExternal(u.toString());
      return true;
    } catch (_) {
      return false;
    }
  });
  ipcMain.on('drag:startFile', (event, filePath) => {
    try {
      const resolved = path.resolve(filePath);
      if (!fs.existsSync(resolved)) return;
      const iconPath = path.join(__dirname, '..', 'assets', 'icon.png');
      event.sender.startDrag({
        file: resolved,
        icon: fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty()
      });
    } catch (_) { /* ignore drag errors */ }
  });
  ipcMain.on('shortcuts:recording', (_, active) => {
    shortcutRecording = !!active;
    buildMenu();
  });
  ipcMain.handle('shortcuts:get', () => shortcutConfig.getShortcuts(app.getPath('userData')));
  ipcMain.handle('shortcuts:set', (_, { id, accelerator }) => {
    const res = shortcutConfig.setShortcut(app.getPath('userData'), id, accelerator);
    if (res.ok) updateApplicationMenu();
    return res;
  });
  ipcMain.handle('shortcuts:reset', () => {
    const list = shortcutConfig.resetShortcuts(app.getPath('userData'));
    updateApplicationMenu();
    return list;
  });
  ipcMain.handle('app:getRecent', () => loadRecent());
  ipcMain.handle('app:addRecent', (_, p) => addRecent(p));
  ipcMain.handle('app:getSettings', () => ({ ...appSettings }));
  ipcMain.on('app:close-confirmed', () => {
    allowClose = true;
    // Cmd+Q 触发的关闭：窗口关闭后继续完成应用退出（macOS 默认关窗不退出）
    if (quitRequested) app.quit();
    else if (mainWindow) mainWindow.close();
  });
  ipcMain.on('app:close-cancelled', () => {
    quitRequested = false;
  });
  ipcMain.on('window:minimize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
  });
  ipcMain.on('window:maximize', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.on('window:close', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
  });

  // ---------- 会话快照（关机 / 退出保护） ----------
  ipcMain.handle('session:save', (_, snapshot) => {
    try {
      return sessionStore ? sessionStore.save(snapshot) : { ok: false, error: '会话存储未初始化' };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
  ipcMain.on('session:save-sync', (event, snapshot) => {
    try {
      event.returnValue = sessionStore ? sessionStore.save(snapshot) : { ok: false, error: '会话存储未初始化' };
    } catch (err) {
      event.returnValue = { ok: false, error: err.message };
    }
  });
  ipcMain.handle('session:load', () => {
    try { return sessionStore ? sessionStore.load() : null; } catch (_) { return null; }
  });
  ipcMain.handle('session:clear', () => {
    try {
      if (sessionStore) sessionStore.clear();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
  ipcMain.on('mcp:reply', (_, id, reply) => {
    const pending = pendingMcpRequests.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingMcpRequests.delete(id);
    if (reply && reply.ok) {
      pending.resolve(reply.result);
    } else {
      const err = new Error((reply && reply.error) || 'MCP 请求失败');
      err.code = (reply && reply.code) || 'MCP_TOOL_ERROR';
      pending.reject(err);
    }
  });
  ipcMain.handle('mcp:info', () => {
    const bridgeInfo = mcpBridge ? mcpBridge.getInfo() : { running: false, host: '127.0.0.1', port: 0, bridgePath: '' };
    const config = mcpClientConfig();
    return {
      running: !!bridgeInfo.running,
      host: bridgeInfo.host || '127.0.0.1',
      port: bridgeInfo.port || 0,
      pid: process.pid,
      version: app.getVersion(),
      bridgePath: bridgeInfo.bridgePath || '',
      config,
      configText: JSON.stringify({ mcpServers: { 'caret': config } }, null, 2),
      tools: mcpTools.TOOLS.map(t => ({ name: t.name, title: t.title || t.name, description: t.description }))
    };
  });
}

if (MCP_MODE) {
  // 作为 MCP stdio 服务运行：不创建窗口、不显示 Dock 图标，stdout 仅用于 MCP 协议消息
  app.whenReady().then(() => {
    if (app.dock && typeof app.dock.hide === 'function') app.dock.hide();
  });
  require('./mcp/server').run({
    version: app.getVersion(),
    onClose: () => app.exit(0)
  });
} else {
  app.whenReady().then(() => {
    sessionStore = createSessionStore(app.getPath('userData'));
    loadSettings();
    registerIPC();
    buildMenu();
    startMcpBridge();
    setupShutdownProtection();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
      else if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
    });
  });

  app.on('before-quit', () => {
    quitRequested = true;
  });

  app.on('will-quit', () => {
    if (mcpBridge) mcpBridge.stop();
    for (const pending of pendingMcpRequests.values()) clearTimeout(pending.timer);
    pendingMcpRequests.clear();
    if (autoSmokeUserData) {
      try { fs.rmSync(app.getPath('userData'), { recursive: true, force: true }); } catch (_) { /* ignore */ }
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
