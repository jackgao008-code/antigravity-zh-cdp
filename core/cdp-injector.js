#!/usr/bin/env node
'use strict';

/**
 * Antigravity 本地无损 CDP 汉化注入器（纯 Node.js 标准库实现，兼容 Node 14 ~ 22+）。
 * 仅连接 Antigravity Hub 本地渲染页面（http://127.0.0.1:<port> 或 http://localhost:<port>，
 * 且页面内存在 preload 注入的 window.electronNative && window.nativeStorage 标识），
 * 绝不触碰内置浏览器中的外部网页或本地开发预览服务器。
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const crypto = require('crypto');

const DEFAULT_PORT = 19222;
const POLL_INTERVAL_MS = 1200;

/**
 * 严格校验目标页面 URL 与调试 WebSocket 地址是否属于本地回环服务。
 */
function isHubTarget(target, cdpPort) {
  if (!target || !target.webSocketDebuggerUrl) return false;
  if (target.type !== 'page' && target.type !== 'webview') return false;

  try {
    const pageUrl = new URL(String(target.url || ''));
    if (pageUrl.protocol !== 'http:') return false;
    if (pageUrl.hostname !== '127.0.0.1' && pageUrl.hostname !== 'localhost') return false;
    if (!pageUrl.port || pageUrl.username || pageUrl.password) return false;

    const wsUrl = new URL(String(target.webSocketDebuggerUrl));
    if (wsUrl.protocol !== 'ws:') return false;
    if (wsUrl.hostname !== '127.0.0.1' && wsUrl.hostname !== 'localhost') return false;
    if (cdpPort !== undefined && Number(wsUrl.port) !== Number(cdpPort)) return false;
    if (!wsUrl.pathname.startsWith('/devtools/')) return false;

    return true;
  } catch {
    return false;
  }
}

/**
 * 解析命令行参数。
 */
function parseArgs(argv) {
  const opts = {
    port: DEFAULT_PORT,
    once: false,
    collect: false,
    waitSeconds: 30
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' && argv[i + 1]) {
      opts.port = Number(argv[++i]) || DEFAULT_PORT;
    } else if (arg === '--wait' && argv[i + 1]) {
      opts.waitSeconds = Number(argv[++i]) || 30;
    } else if (arg === '--once') {
      opts.once = true;
    } else if (arg === '--collect') {
      opts.collect = true;
    }
  }
  return opts;
}

/**
 * 构造注入页面的自执行脚本载荷。
 */
function buildInjectionPayload(overlaySource, dictJsonString) {
  return `(function(){
    if (!window.electronNative || !window.nativeStorage) {
      return { status: 'skipped-non-hub' };
    }
    var __mod = { exports: {} };
    (function(module, exports){
      ${overlaySource}
    })(__mod, __mod.exports);
    if (__mod.exports && typeof __mod.exports.installInBrowser === 'function') {
      return __mod.exports.installInBrowser(${dictJsonString});
    }
    return { status: 'missing-installer' };
  })();`;
}

const HUB_PREFLIGHT_EXPR = 'Boolean(typeof window !== "undefined" && window.electronNative && window.nativeStorage)';

/**
 * 编码 RFC 6455 客户端掩码帧（支持任意长度文本/Pong 载荷）。
 */
function encodeWsFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let headerLen = 2;
  if (len >= 126 && len <= 65535) headerLen = 4;
  else if (len > 65535) headerLen = 10;

  const frame = Buffer.allocUnsafe(headerLen + 4 + len);
  frame[0] = 0x80 | (opcode & 0x0f);

  if (len < 126) {
    frame[1] = 0x80 | len;
  } else if (len <= 65535) {
    frame[1] = 0x80 | 126;
    frame.writeUInt16BE(len, 2);
  } else {
    frame[1] = 0x80 | 127;
    frame.writeUInt32BE(Math.floor(len / 0x100000000), 2);
    frame.writeUInt32BE(len >>> 0, 6);
  }

  const mask = crypto.randomBytes(4);
  mask.copy(frame, headerLen);
  const bodyOffset = headerLen + 4;
  for (let i = 0; i < len; i++) {
    frame[bodyOffset + i] = payloadBuf[i] ^ mask[i & 3];
  }
  return frame;
}

/**
 * 基于 Node 原生 net/http/crypto 的轻量 CDP WebSocket 客户端（兼容 Node 14+）。
 */
class CdpClient {
  constructor(wsUrl, onEvent) {
    this.wsUrl = new URL(wsUrl);
    this.onEvent = onEvent;
    this.nextId = 1;
    this.pending = new Map();
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.fragChunks = [];
    this.fragOpcode = 0;
    this.closed = false;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const host = this.wsUrl.hostname;
      const port = Number(this.wsUrl.port);
      const reqPath = this.wsUrl.pathname + this.wsUrl.search;
      const key = crypto.randomBytes(16).toString('base64');

      const socket = net.createConnection({ host, port });
      this.socket = socket;
      let handshakeDone = false;
      let handshakeBuf = Buffer.alloc(0);

      const fail = (err) => {
        if (!handshakeDone) {
          handshakeDone = true;
          socket.destroy();
          reject(err);
        }
      };

      socket.once('error', fail);
      socket.once('connect', () => {
        const req = [
          `GET ${reqPath} HTTP/1.1`,
          `Host: ${host}:${port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`,
          'Sec-WebSocket-Version: 13',
          '\r\n'
        ].join('\r\n');
        socket.write(req);
      });

      const onData = (chunk) => {
        if (!handshakeDone) {
          handshakeBuf = Buffer.concat([handshakeBuf, chunk]);
          const sepIdx = handshakeBuf.indexOf('\r\n\r\n');
          if (sepIdx === -1) return;

          const head = handshakeBuf.slice(0, sepIdx).toString('latin1');
          const rest = handshakeBuf.slice(sepIdx + 4);
          if (!/^HTTP\/1\.[01]\s+101\b/i.test(head)) {
            fail(new Error('WebSocket handshake rejected'));
            return;
          }
          handshakeDone = true;
          this.buffer = rest;
          this.drainFrames();
          resolve();
          return;
        }
        this.buffer = Buffer.concat([this.buffer, chunk]);
        this.drainFrames();
      };

      socket.on('data', onData);
      socket.on('close', () => {
        this.closed = true;
        for (const { reject: rej } of this.pending.values()) {
          rej(new Error('WebSocket closed'));
        }
        this.pending.clear();
        if (this.onEvent) this.onEvent('__closed__', {});
      });
    });
  }

  drainFrames() {
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const hi = this.buffer.readUInt32BE(2);
        const lo = this.buffer.readUInt32BE(6);
        payloadLen = hi * 0x100000000 + lo;
        offset = 10;
      }

      const maskOffset = offset;
      if (masked) offset += 4;
      if (this.buffer.length < offset + payloadLen) return;

      let payload = this.buffer.slice(offset, offset + payloadLen);
      if (masked) {
        const mask = this.buffer.slice(maskOffset, maskOffset + 4);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      }
      this.buffer = this.buffer.slice(offset + payloadLen);

      if (opcode === 0x8) {
        this.close();
        return;
      }
      if (opcode === 0x9) {
        // Ping -> Pong
        if (!this.closed && this.socket && !this.socket.destroyed) {
          this.socket.write(encodeWsFrame(0xA, payload));
        }
        continue;
      }
      if (opcode === 0xA) continue;

      if (opcode !== 0x0) {
        this.fragOpcode = opcode;
        this.fragChunks = [payload];
      } else {
        this.fragChunks.push(payload);
      }

      if (fin) {
        const fullBuf = Buffer.concat(this.fragChunks);
        const finalOpcode = this.fragOpcode;
        this.fragChunks = [];
        if (finalOpcode === 0x1) {
          this.handleMessage(fullBuf.toString('utf8'));
        }
      }
    }
  }

  handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.id && this.pending.has(msg.id)) {
      const { resolve: res, reject: rej } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) rej(new Error(msg.error.message || 'CDP error'));
      else res(msg.result);
    } else if (msg.method && this.onEvent) {
      this.onEvent(msg.method, msg.params);
    }
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (this.closed || !this.socket || this.socket.destroyed) {
        reject(new Error('WebSocket not open'));
        return;
      }
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      const body = Buffer.from(JSON.stringify({ id, method, params }), 'utf8');
      this.socket.write(encodeWsFrame(0x1, body));
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      if (this.socket && !this.socket.destroyed) {
        this.socket.write(encodeWsFrame(0x8, Buffer.alloc(0)));
        this.socket.end();
      }
    } catch {
      // ignore
    }
  }
}

function fetchTargets(port) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/json/list', timeout: 1500 },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('HTTP timeout'));
    });
    req.on('error', reject);
  });
}

async function isGenuineHubClient(client) {
  const check = await client.send('Runtime.evaluate', {
    expression: HUB_PREFLIGHT_EXPR,
    returnByValue: true
  });
  return Boolean(check && check.result && check.result.value === true);
}

async function attachAndInject(target, payload, activeClients, ignoredTargetIds) {
  if (activeClients.has(target.id) || ignoredTargetIds.has(target.id)) return;

  const client = new CdpClient(target.webSocketDebuggerUrl, async (method) => {
    if (method === '__closed__') {
      activeClients.delete(target.id);
      return;
    }
    if (method === 'Page.frameNavigated' || method === 'Runtime.executionContextCreated') {
      try {
        if (!(await isGenuineHubClient(client))) return;
        await client.send('Runtime.evaluate', {
          expression: payload,
          returnByValue: true
        });
      } catch {
        // 页面切换期间忽略瞬时上下文销毁错误
      }
    }
  });

  activeClients.set(target.id, client);
  try {
    await client.connect();
    if (!(await isGenuineHubClient(client))) {
      ignoredTargetIds.add(target.id);
      activeClients.delete(target.id);
      client.close();
      return;
    }
    await client.send('Page.enable');
    await client.send('Runtime.enable');
    const res = await client.send('Runtime.evaluate', {
      expression: payload,
      returnByValue: true
    });
    const status = res && res.result && res.result.value && res.result.value.status;
    console.log(`[cdp-zh] 已挂载 Hub 页面 (${target.url}): ${status || 'ok'}`);
  } catch (err) {
    activeClients.delete(target.id);
    client.close();
    console.warn(`[cdp-zh] 挂载失败 (${target.url}): ${err.message}`);
  }
}

async function collectFromTargets(targets, payload) {
  const allMissed = new Set();
  for (const t of targets) {
    const client = new CdpClient(t.webSocketDebuggerUrl);
    try {
      await client.connect();
      if (!(await isGenuineHubClient(client))) continue;
      await client.send('Runtime.evaluate', { expression: payload, returnByValue: true });
      const res = await client.send('Runtime.evaluate', {
        expression: 'window.__agyZhControl ? window.__agyZhControl.collectUntranslated() : []',
        returnByValue: true
      });
      const list = (res && res.result && res.result.value) || [];
      for (const item of list) allMissed.add(item);
    } finally {
      client.close();
    }
  }
  return Array.from(allMissed).sort();
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const baseDir = __dirname;
  const overlaySource = fs.readFileSync(path.join(baseDir, 'overlay.js'), 'utf8');
  const dictJsonString = fs.readFileSync(path.join(baseDir, 'dict.json'), 'utf8');
  const payload = buildInjectionPayload(overlaySource, dictJsonString);

  console.log(`[cdp-zh] 等待 Antigravity CDP 端口 127.0.0.1:${opts.port} ...`);

  const deadline = Date.now() + opts.waitSeconds * 1000;
  let everConnected = false;
  let consecutiveFailures = 0;
  const activeClients = new Map();
  const ignoredTargetIds = new Set();

  const cleanup = () => {
    for (const c of activeClients.values()) c.close();
    activeClients.clear();
  };
  process.on('SIGINT', () => { cleanup(); process.exit(0); });
  process.on('SIGTERM', () => { cleanup(); process.exit(0); });

  while (true) {
    try {
      const targets = await fetchTargets(opts.port);
      everConnected = true;
      consecutiveFailures = 0;
      const candidateTargets = targets.filter((t) => isHubTarget(t, opts.port));

      if (opts.collect) {
        if (candidateTargets.length === 0) {
          console.log('[cdp-zh] 暂未发现 Hub 页面，等待中...');
        } else {
          const missed = await collectFromTargets(candidateTargets, payload);
          const outPath = path.join(baseDir, 'untranslated.json');
          fs.writeFileSync(outPath, JSON.stringify(missed, null, 2), 'utf8');
          console.log(`[cdp-zh] 已导出 ${missed.length} 条未翻译 UI 文案至: ${outPath}`);
          return;
        }
      } else {
        for (const t of candidateTargets) {
          await attachAndInject(t, payload, activeClients, ignoredTargetIds);
        }
        if (opts.once && candidateTargets.length > 0) {
          cleanup();
          return;
        }
      }
    } catch {
      if (!everConnected) {
        if (Date.now() > deadline) {
          console.error(`[cdp-zh] 超时：未检测到 127.0.0.1:${opts.port} 上的 Antigravity CDP 接口。`);
          process.exit(1);
        }
      } else {
        consecutiveFailures++;
        if (consecutiveFailures >= 3 && activeClients.size === 0) {
          console.log('[cdp-zh] 检测到 Antigravity 已关闭，注入器自动退出。');
          return;
        }
      }
    }

    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[cdp-zh] 运行异常:', err);
    process.exit(1);
  });
}

module.exports = {
  isHubTarget,
  parseArgs,
  buildInjectionPayload,
  encodeWsFrame,
  CdpClient
};
