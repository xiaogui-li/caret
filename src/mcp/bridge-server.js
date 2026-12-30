// 运行中的 caret 主进程内的本地桥接服务：
// 仅监听 127.0.0.1 随机端口，使用随机令牌鉴权，把 MCP 请求转交给渲染进程执行。
// 发现文件保存在 userData/mcp-bridge.json（权限 0600），供 MCP stdio 进程读取。
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const BRIDGE_FILE = 'mcp-bridge.json';
const MAX_BODY = 8 * 1024 * 1024;

function createBridge(options) {
  const { userDataDir, version, name = 'caret', requestHandler } = options;
  const bridgePath = path.join(userDataDir, BRIDGE_FILE);
  const token = crypto.randomBytes(24).toString('hex');
  let server = null;
  let port = 0;
  let startPromise = null;
  let exitHookInstalled = false;

  function writeInfo() {
    fs.mkdirSync(userDataDir, { recursive: true });
    const info = {
      port,
      token,
      pid: process.pid,
      name,
      version,
      startedAt: Date.now()
    };
    const tmp = `${bridgePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(info, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, bridgePath);
    try { fs.chmodSync(bridgePath, 0o600); } catch (_) { /* ignore */ }
  }

  function removeInfo() {
    try {
      const data = JSON.parse(fs.readFileSync(bridgePath, 'utf8'));
      if (data && data.pid === process.pid && data.token === token) fs.unlinkSync(bridgePath);
    } catch (_) { /* ignore */ }
  }

  function send(res, status, payload) {
    res.statusCode = status;
    res.end(JSON.stringify(payload));
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY) {
          reject(new Error('请求体过大'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  async function handleHttp(req, res) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    const urlPath = String(req.url || '').split('?')[0];

    if (req.method === 'GET' && urlPath === '/health') {
      // 仅用于存活探测，不暴露任何文件内容或令牌
      send(res, 200, { ok: true, name, version, pid: process.pid });
      return;
    }
    if (req.method !== 'POST' || urlPath !== '/rpc') {
      send(res, 404, { ok: false, error: 'Not found' });
      return;
    }
    if (req.headers['x-np-token'] !== token) {
      send(res, 401, { ok: false, error: '访问令牌无效' });
      return;
    }
    let payload;
    try {
      payload = JSON.parse(await readBody(req) || '{}');
    } catch (err) {
      send(res, 400, { ok: false, error: `请求格式错误：${err.message}` });
      return;
    }
    const method = payload && payload.method;
    const params = (payload && payload.params) || {};
    if (typeof method !== 'string' || !method) {
      send(res, 400, { ok: false, error: '缺少 method' });
      return;
    }
    try {
      const result = await requestHandler(method, params);
      send(res, 200, { ok: true, result });
    } catch (err) {
      send(res, 200, {
        ok: false,
        error: (err && err.message) ? err.message : String(err),
        code: (err && err.code) || 'MCP_TOOL_ERROR'
      });
    }
  }

  function start() {
    if (startPromise) return startPromise;
    startPromise = new Promise((resolve, reject) => {
      server = http.createServer((req, res) => {
        handleHttp(req, res).catch((err) => {
          try { send(res, 500, { ok: false, error: err.message }); } catch (_) { /* ignore */ }
        });
      });
      server.on('error', (err) => {
        startPromise = null;
        reject(err);
      });
      server.listen(0, '127.0.0.1', () => {
        try {
          port = server.address().port;
          writeInfo();
          if (!exitHookInstalled) {
            exitHookInstalled = true;
            process.on('exit', removeInfo);
          }
          resolve({ port, pid: process.pid });
        } catch (err) {
          reject(err);
        }
      });
    });
    return startPromise;
  }

  function stop() {
    removeInfo();
    if (server) {
      try { server.close(); } catch (_) { /* ignore */ }
      server = null;
    }
    port = 0;
    startPromise = null;
  }

  function getInfo() {
    return {
      running: !!server && port > 0,
      host: '127.0.0.1',
      port,
      pid: process.pid,
      version,
      bridgePath
    };
  }

  return { start, stop, getInfo, bridgePath };
}

module.exports = { createBridge, BRIDGE_FILE };
