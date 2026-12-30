/**
 * @jest-environment node
 *
 * `react-scripts start` exposes webpack-dev-server's WebSocket server on the
 * network. A peer that delivers one WebSocket frame as many one-byte TLS
 * records must not freeze that process's event loop.
 */
const crypto = require('crypto');
const https = require('https');
const path = require('path');

const PAYLOAD_BYTES = 50000;
const MAX_PARSE_STALL_MS = 150;

function requireFromWebpackDevServer(id) {
  const serverDir = path.dirname(
    require.resolve('webpack-dev-server/package.json')
  );
  return require(require.resolve(id, { paths: [serverDir] }));
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve(server.address().port);
    });
  });
}

function sendOneByteTlsRecords(port, byteLength) {
  return new Promise((resolve, reject) => {
    const request = https.request({
      host: '127.0.0.1',
      port,
      path: '/ws',
      rejectUnauthorized: false,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'),
        'Sec-WebSocket-Version': '13',
      },
    });

    request.once('error', reject);
    request.once('upgrade', (_response, socket) => {
      socket.resume();
      socket.once('error', reject);

      const header = Buffer.alloc(14);
      header[0] = 0x82;
      header[1] = 0xff;
      header.writeUInt32BE(byteLength, 6);

      const byte = Buffer.from('a');
      let sent = 0;

      const writeNext = () => {
        if (sent === byteLength) {
          socket.end();
          resolve();
          return;
        }
        sent += 1;
        socket.write(byte, writeNext);
      };

      socket.write(header, writeNext);
    });
    request.end();
  });
}

async function deliverTinyTlsFrame() {
  const selfsigned = requireFromWebpackDevServer('selfsigned');
  const certificate = selfsigned.generate(
    [{ name: 'commonName', value: 'localhost' }],
    { days: 1, keySize: 2048, algorithm: 'sha256' }
  );
  const httpsServer = https.createServer({
    key: certificate.private,
    cert: certificate.cert,
  });
  const openSockets = new Set();
  httpsServer.on('connection', (socket) => {
    openSockets.add(socket);
    socket.on('close', () => openSockets.delete(socket));
  });

  let oneByteChunks = 0;
  let chunkCount = 0;
  let parsingStarted;

  httpsServer.on('upgrade', (_request, socket) => {
    socket.on('data', (chunk) => {
      chunkCount += 1;
      if (chunk.length === 1) oneByteChunks += 1;
      if (chunkCount === PAYLOAD_BYTES + 1) {
        parsingStarted = process.hrtime.bigint();
      }
    });
  });

  const WebsocketServer = require('webpack-dev-server/lib/servers/WebsocketServer');
  const devSockets = new WebsocketServer({
    options: {
      webSocketServer: {
        options: { path: '/ws' },
      },
    },
    server: httpsServer,
    logger: { error() {} },
  });

  const outcome = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('timed out waiting for the dev server websocket'));
    }, 15000);

    const finish = (receivedMessage) => {
      clearTimeout(timer);
      const parseStallMs = parsingStarted
        ? Number(process.hrtime.bigint() - parsingStarted) / 1e6
        : 0;
      resolve({ receivedMessage, parseStallMs, oneByteChunks });
    };

    devSockets.implementation.on('connection', (ws) => {
      ws.on('error', () => finish(false));
      ws.on('close', () => finish(false));
      ws.on('message', () => finish(true));
    });
  });

  try {
    const port = await listen(httpsServer);
    const sending = sendOneByteTlsRecords(port, PAYLOAD_BYTES);
    sending.catch(() => {});
    return await outcome;
  } finally {
    for (const client of devSockets.clients) client.terminate();
    devSockets.implementation.close();
    for (const socket of openSockets) socket.destroy();
    if (typeof httpsServer.closeAllConnections === 'function') {
      httpsServer.closeAllConnections();
    }
    await new Promise((resolve) => httpsServer.close(resolve));
  }
}

test('dev server websocket frame parsing stays responsive under one-byte TLS records', async () => {
  const result = await deliverTinyTlsFrame();

  expect(result.receivedMessage).toBe(true);
  expect(result.oneByteChunks).toBeGreaterThan(PAYLOAD_BYTES * 0.9);
  expect(result.parseStallMs).toBeLessThan(MAX_PARSE_STALL_MS);
}, 20000);
