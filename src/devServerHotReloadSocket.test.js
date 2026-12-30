/**
 * @jest-environment node
 *
 * The development server opened by `npm start` accepts WebSocket clients for
 * hot reload. An incomplete fragmented message must not keep each small
 * fragment's socket read buffer alive: retained memory has to stay in line
 * with the fragment bytes, which are what the payload limit counts.
 */
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const webpack = require('webpack');
const WebpackDevServer = require('webpack-dev-server');
const { prepareProxy } = require('react-dev-utils/WebpackDevServerUtils');
const paths = require('react-scripts/config/paths');
const createDevServerConfig = require('react-scripts/config/webpackDevServer.config');

const OPEN = 1;
const BURSTS = 4;
const READ_FILL = 60 * 1024;

function maskedFrame(fin, opcode, payload) {
  const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
  const body = Buffer.from(payload);
  for (let i = 0; i < body.length; i += 1) body[i] ^= mask[i & 3];
  const header = Buffer.from([(fin ? 0x80 : 0x00) | opcode, 0x80 | body.length]);
  return Buffer.concat([header, mask, body]);
}

function fragmentBurst(opcode) {
  const parts = [maskedFrame(false, opcode, Buffer.from([0x41]))];
  const ping = maskedFrame(true, 0x9, Buffer.alloc(125, 0x58));
  let size = parts[0].length;
  while (size < READ_FILL) {
    parts.push(ping);
    size += ping.length;
  }
  return Buffer.concat(parts);
}

function retainedBackingBytes(receiver) {
  const views = [];
  if (receiver._fragments) views.push(...receiver._fragments);
  if (receiver._mask) views.push(receiver._mask);
  if (receiver._buffers) views.push(...receiver._buffers);
  const seen = new Set();
  let total = 0;
  views.forEach((view) => {
    const backing = view && view.buffer;
    if (!backing || seen.has(backing)) return;
    seen.add(backing);
    total += backing.byteLength;
  });
  return total;
}

function waitFor(predicate, timeoutMs) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (predicate()) {
        resolve();
        return;
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error('timed out waiting for the hot-reload socket'));
        return;
      }
      setTimeout(tick, 10);
    };
    tick();
  });
}

test('hot reload socket does not retain read buffers for an incomplete fragmented message', async () => {
  const pkg = require(paths.appPackageJson);
  const proxyConfig = prepareProxy(
    pkg.proxy,
    paths.appPublic,
    paths.publicUrlOrPath
  );
  const serverConfig = {
    ...createDevServerConfig(proxyConfig, 'localhost'),
    host: '127.0.0.1',
    port: 0,
    open: false,
    bonjour: false,
  };

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spinner-wds-'));
  fs.writeFileSync(path.join(tmp, 'index.js'), 'module.exports = {};\n');
  const compiler = webpack({
    mode: 'development',
    context: tmp,
    entry: './index.js',
    output: { path: path.join(tmp, 'dist'), filename: 'bundle.js' },
    infrastructureLogging: { level: 'error' },
  });
  const devServer = new WebpackDevServer(serverConfig, compiler);
  let client;

  try {
    await devServer.start();
    const address = devServer.server.address();

    const key = crypto.randomBytes(16).toString('base64');
    client = net.connect({ host: '127.0.0.1', port: address.port });
    client.setNoDelay(true);
    await new Promise((resolve, reject) => {
      client.once('error', reject);
      client.once('connect', resolve);
    });
    client.write(
      'GET /ws HTTP/1.1\r\n' +
        `Host: 127.0.0.1:${address.port}\r\n` +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Key: ${key}\r\n` +
        'Sec-WebSocket-Version: 13\r\n' +
        `Origin: http://127.0.0.1:${address.port}\r\n\r\n`
    );

    let header = Buffer.alloc(0);
    await new Promise((resolve, reject) => {
      const onData = (chunk) => {
        header = Buffer.concat([header, chunk]);
        if (header.indexOf('\r\n\r\n') === -1) return;
        client.off('data', onData);
        resolve();
      };
      client.on('data', onData);
      client.once('error', reject);
    });
    expect(header.toString('latin1')).toContain('101');
    client.on('data', () => {});

    await waitFor(() => devServer.webSocketServer.clients.length > 0, 5000);
    const socket = devServer.webSocketServer.clients[0];
    const receiver = socket._receiver;

    for (let i = 0; i < BURSTS; i += 1) {
      const before = receiver._fragments.length;
      client.write(fragmentBurst(i === 0 ? 0x1 : 0x0));
      // Each burst has to be its own socket read. Waiting until this fragment
      // is parsed, or the server refuses the message, keeps the reads apart.
      // eslint-disable-next-line no-await-in-loop
      await waitFor(
        () =>
          receiver._errored ||
          socket.readyState !== OPEN ||
          receiver._fragments.length > before,
        5000
      );
      if (receiver._errored || socket.readyState !== OPEN) break;
    }

    const logical = receiver._fragments.reduce((sum, view) => sum + view.length, 0);
    const retained = retainedBackingBytes(receiver);
    const refused = receiver._errored || socket.readyState !== OPEN;
    expect(refused || logical === BURSTS).toBe(true);
    // Fragment bytes are the payload the limit accounts for. Retained backing
    // storage may be a little larger than that, but not a read-buffer slab per fragment.
    expect(retained).toBeLessThanOrEqual(Math.max(logical, 1) * 8 + 1024);
  } finally {
    if (client) client.destroy();
    await devServer.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}, 60000);
