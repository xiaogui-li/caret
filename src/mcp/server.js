// caret MCP stdio 服务端（纯 Node，无第三方依赖）
// 启动方式：
//   1) macOS: /Applications/caret.app/Contents/MacOS/caret --mcp
//   2) Windows: ELECTRON_RUN_AS_NODE=1 "<安装目录>\caret.exe" "<安装目录>\resources\app\src\mcp\server.js"
//   3) 开发调试: node src/mcp/server.js
// stdout 仅输出换行分隔的 JSON-RPC 消息，日志只写 stderr（NP_MCP_DEBUG=1 时）。
const readline = require('readline');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');
const { TOOLS, TOOL_NAMES } = require('./tools');
const { BRIDGE_FILE } = require('./bridge-server');

const SERVER_NAME = 'caret';
const DEFAULT_PROTOCOL = '2025-03-26';
const LAUNCH_TIMEOUT_MS = 20000;

function debug(...args) {
  if (!process.env.NP_MCP_DEBUG) return;
  try { process.stderr.write(`[caret-mcp] ${args.join(' ')}\n`); } catch (_) { /* ignore */ }
}

function readPackageVersion() {
  try { return require('../../package.json').version || '0.0.0'; } catch (_) { return '0.0.0'; }
}

function resolveUserDataDir() {
  if (process.env.NP_BRIDGE_DIR) return process.env.NP_BRIDGE_DIR;
  const appName = 'caret';
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', appName);
  }
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), appName);
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), appName);
}

function bridgeFilePath() {
  return path.join(resolveUserDataDir(), BRIDGE_FILE);
}

function readBridgeInfo() {
  try {
    const data = JSON.parse(fs.readFileSync(bridgeFilePath(), 'utf8'));
    if (!data || !Number.isInteger(data.port) || !data.token) return null;
    return data;
  } catch (_) {
    return null;
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function removeStaleBridgeFile() {
  try { fs.unlinkSync(bridgeFilePath()); } catch (_) { /* ignore */ }
}

function httpRequest(info, method, params, timeoutMs) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify({ method, params: params || {} }), 'utf8');
    const req = http.request({
      host: '127.0.0.1',
      port: info.port,
      path: '/rpc',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': body.length,
        'x-np-token': info.token
      }
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        let data = null;
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { data = null; }
        if (res.statusCode === 401) {
          const err = new Error('访问令牌已失效（应用可能已重启）');
          err.code = 'BRIDGE_AUTH';
          reject(err);
          return;
        }
        if (!data) {
          const err = new Error(`本地桥接返回无效响应（HTTP ${res.statusCode}）`);
          err.code = 'BRIDGE_INVALID';
          reject(err);
          return;
        }
        if (data.ok === false) {
          const err = new Error(data.error || '未知错误');
          err.code = data.code || 'MCP_TOOL_ERROR';
          reject(err);
          return;
        }
        resolve(data.result);
      });
    });
    req.setTimeout(timeoutMs || 120000, () => {
      const err = new Error('请求超时');
      err.code = 'BRIDGE_TIMEOUT';
      req.destroy(err);
    });
    req.on('error', (err) => reject(err));
    req.end(body);
  });
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function findBundleFromPath(p) {
  const s = String(p || '').replace(/\\/g, '/');
  const macos = s.match(/^(.+\.app)\/Contents\/MacOS\/(?:[^/]+)\/?$/);
  if (macos) return macos[1];
  const nested = s.match(/^(.+\.app)(?:\/|$)/);
  return nested ? nested[1] : null;
}

function resolveLaunch() {
  const projectRoot = path.resolve(__dirname, '..', '..');
  if (process.env.NP_MCP_LAUNCH_CMD) {
    let args = [];
    if (process.env.NP_MCP_LAUNCH_ARGS) {
      try {
        const parsed = JSON.parse(process.env.NP_MCP_LAUNCH_ARGS);
        args = Array.isArray(parsed) ? parsed.map(String) : [String(parsed)];
      } catch (_) {
        args = process.env.NP_MCP_LAUNCH_ARGS.split(/\s+/).filter(Boolean);
      }
    }
    return { command: process.env.NP_MCP_LAUNCH_CMD, args };
  }
  if (process.versions.electron) {
    const bundle = findBundleFromPath(process.execPath);
    if (bundle && path.basename(bundle) === 'caret.app') {
      return { command: process.execPath, args: [] };
    }
    // Windows 安装版直接启动 caret.exe（不带项目目录参数）
    if (process.platform === 'win32') {
      return { command: process.execPath, args: [] };
    }
    // 开发模式：Electron 二进制 + 项目目录
    return { command: process.execPath, args: [projectRoot] };
  }
  const bundle = findBundleFromPath(__dirname);
  if (bundle && path.basename(bundle) === 'caret.app') {
    return { command: path.join(bundle, 'Contents', 'MacOS', 'caret'), args: [] };
  }
  try {
    const electronPath = require('electron');
    if (typeof electronPath === 'string') return { command: electronPath, args: [projectRoot] };
  } catch (_) { /* ignore */ }
  return null;
}

let launchPromise = null;

function ensureAppRunning() {
  if (launchPromise) return launchPromise;
  launchPromise = (async () => {
    const launch = resolveLaunch();
    if (!launch) {
      debug('无法确定应用启动方式');
      return false;
    }
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE; // 确保子进程作为 GUI 应用启动而不是 Node
    try {
      debug('启动应用：', launch.command, launch.args.join(' '));
      const child = spawn(launch.command, launch.args, { detached: true, stdio: 'ignore', env });
      child.on('error', (err) => debug('spawn error:', err.message));
      child.unref();
    } catch (err) {
      debug('启动失败：', err.message);
      return false;
    }
    const deadline = Date.now() + LAUNCH_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await sleep(200);
      const info = readBridgeInfo();
      if (!info) continue;
      try {
        await httpRequest(info, 'ping', {}, 1200);
        debug('应用已就绪，端口', info.port);
        return true;
      } catch (_) { /* 继续等待窗口与桥接就绪 */ }
    }
    debug('等待应用启动超时');
    return false;
  })();
  return launchPromise.finally(() => { launchPromise = null; });
}

async function callBridge(method, params) {
  const info = readBridgeInfo();
  let lastErr = null;
  if (info) {
    try {
      return await httpRequest(info, method, params);
    } catch (err) {
      lastErr = err;
      // 应用层错误（工具执行失败）直接抛出，不触发重启应用
      if (err.code === 'MCP_TOOL_ERROR' || err.code === 'TOOL_ERROR') throw err;
      debug('连接现有桥接失败：', err.code || err.message);
      if (!isPidAlive(info.pid)) removeStaleBridgeFile();
    }
  }
  const ready = await ensureAppRunning();
  const next = readBridgeInfo();
  if (!next) {
    const hint = ready ? '' : '请先手动打开 caret 应用。';
    throw new Error(`无法连接到 caret：编辑器未运行或尚未就绪。${hint}`);
  }
  try {
    return await httpRequest(next, method, params);
  } catch (err) {
    if (err.code === 'MCP_TOOL_ERROR' || err.code === 'TOOL_ERROR') throw err;
    throw new Error(`与 caret 通信失败：${lastErr ? lastErr.message : err.message}`);
  }
}

function run(options = {}) {
  const version = options.version || readPackageVersion();
  debug('MCP stdio 服务启动，版本', version, 'userData=', resolveUserDataDir());
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let queue = Promise.resolve();

  const send = (msg) => {
    try { process.stdout.write(`${JSON.stringify(msg)}\n`); }
    catch (err) { debug('写入 stdout 失败：', err.message); }
  };
  const sendResult = (id, result) => send({ jsonrpc: '2.0', id, result });
  const sendError = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

  async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    const hasId = Object.prototype.hasOwnProperty.call(msg, 'id');
    const { id, method, params } = msg;
    if (typeof method !== 'string') {
      if (hasId) sendError(id, -32600, 'Invalid Request');
      return;
    }

    if (method === 'initialize') {
      const requested = params && typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      const protocolVersion = requested || DEFAULT_PROTOCOL;
      sendResult(id, {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false }
        },
        serverInfo: { name: SERVER_NAME, title: 'caret', version },
        instructions: '这是 caret 文本编辑器的 MCP 服务。当前编辑器窗口中打开的标签页就是操作对象：可先调用 get_state 查看窗口状态，再用 open_file / read_content / replace_text / insert_text / replace_lines / save_file 等工具在界面中实时读写文件。所有编辑只改内存中的标签页，写入磁盘需调用 save_file 或 save_all。'
      });
      return;
    }
    if (method === 'notifications/initialized' || method.startsWith('notifications/')) return;
    if (method === 'ping') { if (hasId) sendResult(id, {}); return; }
    if (method === 'logging/setLevel') { if (hasId) sendResult(id, {}); return; }
    if (method === 'tools/list') {
      if (hasId) sendResult(id, { tools: TOOLS });
      return;
    }
    if (method === 'resources/templates/list') {
      if (hasId) sendResult(id, { resourceTemplates: [] });
      return;
    }
    if (method === 'prompts/list') {
      if (hasId) sendResult(id, { prompts: [] });
      return;
    }
    if (method === 'resources/list' || method === 'resources/read') {
      try {
        const result = await callBridge(method, params || {});
        if (hasId) sendResult(id, result);
      } catch (err) {
        if (hasId) sendError(id, -32603, err.message);
      }
      return;
    }
    if (method === 'tools/call') {
      const p = params || {};
      if (!TOOL_NAMES.includes(p.name)) {
        if (hasId) sendResult(id, { content: [{ type: 'text', text: `未知工具：${p.name}` }], isError: true });
        return;
      }
      try {
        const result = await callBridge('tools/call', { name: p.name, arguments: p.arguments || {} });
        const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
        if (hasId) sendResult(id, { content: [{ type: 'text', text }] });
      } catch (err) {
        debug('工具调用失败', p.name, err.message);
        if (hasId) sendResult(id, { content: [{ type: 'text', text: `错误：${err.message}` }], isError: true });
      }
      return;
    }
    if (hasId) sendError(id, -32601, `Method not found: ${method}`);
  }

  async function handleLine(line) {
    const trimmed = String(line || '').trim();
    if (!trimmed) return;
    let msg;
    try { msg = JSON.parse(trimmed); }
    catch (_) { sendError(null, -32700, 'Parse error'); return; }
    try { await handleMessage(msg); }
    catch (err) {
      debug('未捕获异常：', err && err.stack || err);
      if (msg && Object.prototype.hasOwnProperty.call(msg, 'id')) sendError(msg.id, -32603, err.message || String(err));
    }
  }

  rl.on('line', (line) => { queue = queue.then(() => handleLine(line)); });
  rl.on('close', () => {
    debug('stdin 关闭，退出 MCP 服务');
    queue.finally(() => {
      if (typeof options.onClose === 'function') {
        // Electron 模式下必须等 stdout 缓冲全部刷出后再退出，否则最后的响应会丢失
        const done = () => setTimeout(() => { try { options.onClose(); } catch (_) { /* ignore */ } }, 20);
        try { process.stdout.write('', done); } catch (_) { done(); }
      } else {
        // 纯 Node 模式：事件循环清空后自然退出，保证 stdout 完整刷出
        process.exitCode = 0;
      }
    });
  });

  const stop = () => {
    try { rl.close(); } catch (_) { /* ignore */ }
    if (typeof options.onClose !== 'function') process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

module.exports = { run, resolveUserDataDir, readBridgeInfo, callBridge, resolveLaunch };

if (require.main === module) run();
