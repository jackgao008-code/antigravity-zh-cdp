'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const {
  extractLiteralHint,
  createTranslator,
  isProtectedElementSelf,
  shouldSkipElement
} = require('../overlay.js');

const {
  isHubTarget,
  parseArgs,
  buildInjectionPayload
} = require('../cdp-injector.js');

const baseDir = path.resolve(__dirname, '..');
const dict = JSON.parse(fs.readFileSync(path.join(baseDir, 'dict.json'), 'utf8'));

function makeMockEl({
  tagName = 'DIV',
  classes = [],
  attrs = {},
  isContentEditable = false,
  parentElement = null,
  childNodes = []
} = {}) {
  return {
    nodeType: 1,
    tagName,
    isContentEditable,
    parentElement,
    childNodes,
    classList: {
      contains(name) {
        return classes.includes(name);
      }
    },
    hasAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name);
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    }
  };
}

function encodeServerWsText(str) {
  const payload = Buffer.from(str, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len <= 65535) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeUInt32BE(Math.floor(len / 0x100000000), 2);
    header.writeUInt32BE(len >>> 0, 6);
  }
  return Buffer.concat([header, payload]);
}

function createMockCdpServer({ isHubPage = true } = {}) {
  const receivedCalls = [];
  const sockets = new Set();
  let port = 0;

  const server = http.createServer((req, res) => {
    if (req.url === '/json/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([
        {
          id: 'hub-1',
          type: 'page',
          url: `http://127.0.0.1:54321/`,
          webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/hub-1`
        },
        {
          id: 'ext-1',
          type: 'page',
          url: 'https://example.com/',
          webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/ext-1`
        }
      ]));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.on('upgrade', (req, socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    const key = req.headers['sec-websocket-key'];
    const accept = crypto
      .createHash('sha1')
      .update(String(key) + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );

    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const b0 = buf[0];
        const b1 = buf[1];
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = buf.readUInt32BE(2) * 0x100000000 + buf.readUInt32BE(6);
          off = 10;
        }
        const need = off + (masked ? 4 : 0) + len;
        if (buf.length < need) return;
        const mask = masked ? buf.slice(off, off + 4) : null;
        const payload = Buffer.from(buf.slice(off + (masked ? 4 : 0), need));
        buf = buf.slice(need);
        if (mask) {
          for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
        }
        if (opcode === 0x8) {
          socket.end();
          return;
        }
        let msg;
        try {
          msg = JSON.parse(payload.toString('utf8'));
        } catch {
          continue;
        }
        receivedCalls.push(msg);
        if (msg.method === 'Runtime.evaluate') {
          const expr = String((msg.params && msg.params.expression) || '');
          const value = expr.includes('window.electronNative') && expr.length < 200
            ? isHubPage
            : { status: 'installed' };
          socket.write(encodeServerWsText(JSON.stringify({
            id: msg.id,
            result: { result: { value } }
          })));
        } else {
          socket.write(encodeServerWsText(JSON.stringify({ id: msg.id, result: {} })));
        }
      }
    });
  });

  return {
    receivedCalls,
    async start() {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      port = server.address().port;
      return port;
    },
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

function runCli(cmd, args) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('dict.json 结构完整且无高风险未锚定正则', () => {
  assert.ok(Object.keys(dict.exact).length > 10000);
  assert.ok(dict.patterns.length > 1000);
  for (const p of dict.patterns) {
    assert.ok(p.source.startsWith('^') && p.source.endsWith('$'), `unanchored pattern: ${p.source}`);
    assert.doesNotThrow(() => new RegExp(p.source, p.flags || 'u'));
  }
});

test('translator 精确词条、模型强度、倒计时与动态正则均正确命中', () => {
  const { translateText } = createTranslator(dict);
  assert.equal(translateText('  Settings  '), '  设置  ');
  assert.equal(translateText('Gemini 4 Hydrogen · High'), 'Gemini 4 Hydrogen · 高');
  assert.equal(translateText('Resets in 2h 15m'), '将在 2 小时 15 分钟后重置');
  assert.equal(translateText('3/5 steps'), '3/5 步骤');
  assert.equal(translateText('/Users/demo/Desktop'), '/Users/demo/Desktop');
  assert.equal(translateText('已经翻译好的文本'), '已经翻译好的文本');
});

test('extractLiteralHint 正确处理顶层分支与可选项', () => {
  assert.equal(extractLiteralHint('^(\\d+)\\/(\\d+)\\s+steps?$'), null);
  assert.equal(extractLiteralHint('^foo|bar$'), null);
  assert.equal(extractLiteralHint('^Load\\s+older\\s+messages$'), 'messages');
});

test('DOM 隔离守卫严格保护代码区、终端、输入框、Markdown 正文与思考链', () => {
  const normalBtn = makeMockEl({ tagName: 'BUTTON' });
  assert.equal(shouldSkipElement(normalBtn), false);

  const codeEl = makeMockEl({ tagName: 'CODE' });
  const spanInCode = makeMockEl({ tagName: 'SPAN', parentElement: codeEl });
  assert.equal(shouldSkipElement(spanInCode), true);

  const monaco = makeMockEl({ tagName: 'DIV', classes: ['monaco-editor'] });
  const monacoSpan = makeMockEl({ tagName: 'SPAN', parentElement: monaco });
  assert.equal(shouldSkipElement(monacoSpan), true);

  const mdRoot = makeMockEl({ tagName: 'DIV', attrs: { 'data-markdown-root': '' } });
  const mdText = makeMockEl({ tagName: 'P', parentElement: mdRoot });
  assert.equal(shouldSkipElement(mdText), true);

  const toast = makeMockEl({ tagName: 'DIV', attrs: { 'data-testid': 'toast-notification' } });
  const mdInToast = makeMockEl({ tagName: 'DIV', attrs: { 'data-markdown-root': '' }, parentElement: toast });
  assert.equal(isProtectedElementSelf(mdInToast), false);

  const triggerBtn = makeMockEl({ tagName: 'BUTTON', attrs: { 'data-testid': 'thinking-collapsible-trigger' } });
  const thoughtBody = makeMockEl({ tagName: 'DIV' });
  const thinkingBox = makeMockEl({ tagName: 'DIV', childNodes: [triggerBtn, thoughtBody] });
  triggerBtn.parentElement = thinkingBox;
  thoughtBody.parentElement = thinkingBox;
  assert.equal(shouldSkipElement(triggerBtn), false);
  assert.equal(shouldSkipElement(thoughtBody), true);
});

test('isHubTarget 严格过滤外部网页与伪造回环域名', () => {
  assert.equal(
    isHubTarget({
      type: 'page',
      url: 'http://127.0.0.1:54321/',
      webSocketDebuggerUrl: 'ws://127.0.0.1:19222/devtools/page/1'
    }, 19222),
    true
  );
  assert.equal(
    isHubTarget({
      type: 'page',
      url: 'https://github.com/',
      webSocketDebuggerUrl: 'ws://127.0.0.1:19222/devtools/page/2'
    }, 19222),
    false
  );
  assert.equal(
    isHubTarget({
      type: 'page',
      url: 'http://127.0.0.1.evil.test:54321/',
      webSocketDebuggerUrl: 'ws://127.0.0.1:19222/devtools/page/3'
    }, 19222),
    false
  );
  assert.equal(
    isHubTarget({
      type: 'background_page',
      url: 'http://127.0.0.1:54321/',
      webSocketDebuggerUrl: 'ws://127.0.0.1:19222/devtools/page/4'
    }, 19222),
    false
  );
});

test('parseArgs 与 buildInjectionPayload 输出合法可执行代码', () => {
  const args = parseArgs(['--port', '19333', '--once']);
  assert.deepEqual(args, { port: 19333, once: true, collect: false, waitSeconds: 30 });

  const overlaySrc = fs.readFileSync(path.join(baseDir, 'overlay.js'), 'utf8');
  const payload = buildInjectionPayload(overlaySrc, '{"exact":{},"patterns":[]}');
  assert.ok(payload.includes('window.electronNative'));
  assert.doesNotThrow(() => new Function(payload));
});

test('Node CDP 注入器可完成 WebSocket 握手并传输 2.4MB 词库载荷', async () => {
  const mock = createMockCdpServer({ isHubPage: true });
  const port = await mock.start();
  try {
    const res = await runCli(process.execPath, [
      path.join(baseDir, 'cdp-injector.js'),
      '--port', String(port),
      '--wait', '3',
      '--once'
    ]);
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /已挂载 Hub 页面.*installed/);
    const evalCalls = mock.receivedCalls.filter((c) => c.method === 'Runtime.evaluate');
    assert.ok(evalCalls.length >= 2);
    const expr = evalCalls[1].params.expression;
    assert.ok(expr.length > 1_800_000);
    assert.ok(expr.includes('"Settings": "设置"'), '中文词条应保持正确 UTF-8 编码，无双重编码乱码');
  } finally {
    await mock.close();
  }
});

test('macOS Perl 兜底注入器可完成 WebSocket 握手并传输 2.4MB 词库载荷', async () => {
  const mock = createMockCdpServer({ isHubPage: true });
  const port = await mock.start();
  try {
    const res = await runCli('/usr/bin/perl', [
      path.join(baseDir, 'scripts', 'cdp-injector.pl'),
      '--port', String(port),
      '--wait', '3',
      '--once'
    ]);
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /已挂载 Hub 页面.*installed/);
    const evalCalls = mock.receivedCalls.filter((c) => c.method === 'Runtime.evaluate');
    assert.ok(evalCalls.length >= 2);
    const expr = evalCalls[1].params.expression;
    assert.ok(expr.length > 1_800_000);
    assert.ok(expr.includes('"Settings": "设置"'), '中文词条应保持正确 UTF-8 编码，无双重编码乱码');
  } finally {
    await mock.close();
  }
});
