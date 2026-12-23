'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createGateway, loadConfig } = require('../server.js');
const { createStubIris } = require('../scripts/stub-iris.js');

const TOKEN = 'test-only-server-token-4f6f6c61';
const ALLOWED = 'shiv@example.com,ops@example.com';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  });
}

function httpRequest(port, requestPath, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: requestPath, method, headers, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function readEventStream(port, requestPath, headers) {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: requestPath, headers, agent: false }, (res) => {
      const chunks = [];
      const times = [];
      res.on('data', (chunk) => {
        chunks.push(chunk.toString('utf8'));
        times.push(Date.now());
      });
      res.on('end', () =>
        resolve({ status: res.statusCode, headers: res.headers, body: chunks.join(''), times }),
      );
      res.on('error', reject);
    });
    req.on('error', reject);
  });
}

function makeStaticDir() {
  const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iris-gateway-static-'));
  fs.writeFileSync(
    path.join(staticDir, 'index.html'),
    '<!doctype html><html><body><script src="/assets/app.js"></script>index</body></html>',
  );
  fs.mkdirSync(path.join(staticDir, 'assets'));
  fs.writeFileSync(path.join(staticDir, 'assets', 'app.js'), 'console.log("app");');
  return staticDir;
}

function baseEnv(stubPort, staticDir) {
  return {
    IRIS_BASE_URL: `http://127.0.0.1:${stubPort}`,
    IRIS_API_TOKEN: TOKEN,
    GATEWAY_ALLOWED_LOGINS: ALLOWED,
    STATIC_DIR: staticDir,
  };
}

async function startGateway(env) {
  const logs = [];
  const config = loadConfig(env);
  config.logger = (line) => logs.push(line);
  const server = createGateway(config);
  const port = await listen(server);
  return { server, port, logs };
}

test('iris tailnet gateway integration', async (t) => {
  const stub = createStubIris();
  const stubPort = await listen(stub.server);
  const staticDir = makeStaticDir();
  const gateway = await startGateway(baseEnv(stubPort, staticDir));

  t.after(async () => {
    await closeServer(gateway.server);
    await closeServer(stub.server);
    fs.rmSync(staticDir, { recursive: true, force: true });
  });

  await t.test('health is open without a tailscale identity', async () => {
    const response = await httpRequest(gateway.port, '/health');
    assert.equal(response.status, 200);
    assert.match(response.body, /"status":"ok"/);
    assert.equal(stub.requests.length, 0);
  });

  await t.test('missing or non-allowlisted login is rejected before Iris', async () => {
    const noHeader = await httpRequest(gateway.port, '/api/threads');
    assert.equal(noHeader.status, 403);
    assert.ok(!noHeader.body.includes(TOKEN));

    const wrongLogin = await httpRequest(gateway.port, '/api/threads', {
      headers: { 'tailscale-user-login': 'eve@example.com' },
    });
    assert.equal(wrongLogin.status, 403);

    const staticMiss = await httpRequest(gateway.port, '/');
    assert.equal(staticMiss.status, 403);

    assert.equal(stub.requests.length, 0, 'no upstream request may happen before authorization');
  });

  await t.test('static export is served for an allowlisted login', async () => {
    const headers = { 'tailscale-user-login': 'shiv@example.com' };
    const index = await httpRequest(gateway.port, '/', { headers });
    assert.equal(index.status, 200);
    assert.match(index.headers['content-type'], /text\/html/);
    assert.match(index.body, /<script src="\/assets\/app\.js">/);

    const asset = await httpRequest(gateway.port, '/assets/app.js', { headers });
    assert.equal(asset.status, 200);
    assert.match(asset.headers['content-type'], /text\/javascript/);
    assert.equal(asset.body, 'console.log("app");');

    const spaRoute = await httpRequest(gateway.port, '/threads/some-id', { headers });
    assert.equal(spaRoute.status, 200);
    assert.match(spaRoute.body, /index/);
  });

  await t.test('api proxy strips /api, adds the server bearer and drops the client header', async () => {
    const response = await httpRequest(gateway.port, '/api/threads', {
      headers: {
        'tailscale-user-login': 'shiv@example.com',
        authorization: 'Bearer client-supplied-token',
      },
    });
    assert.equal(response.status, 200);
    const payload = JSON.parse(response.body);
    assert.equal(payload.url, '/threads');
    assert.equal(payload.hasAuthorization, true);
    assert.ok(!response.body.includes(TOKEN), 'token must not be reflected in a response');

    assert.equal(stub.requests.length, 1);
    assert.equal(stub.requests[0].authorization, `Bearer ${TOKEN}`);
    assert.equal(stub.requests[0].headers['tailscale-user-login'], undefined);
  });

  await t.test('api proxy preserves method, body and query string', async () => {
    const response = await httpRequest(gateway.port, '/api/threads?limit=5&cursor=abc', {
      method: 'POST',
      headers: {
        'tailscale-user-login': 'shiv@example.com',
        'content-type': 'application/json',
      },
      body: '{"note":true}',
    });
    assert.equal(response.status, 200);
    const last = stub.requests[stub.requests.length - 1];
    assert.equal(last.method, 'POST');
    assert.equal(last.url, '/threads?limit=5&cursor=abc');
    assert.equal(last.body, '{"note":true}');
  });

  await t.test('SSE response streams through without buffering', async () => {
    const response = await readEventStream(gateway.port, '/api/v1/events', {
      'tailscale-user-login': 'shiv@example.com',
    });
    assert.equal(response.status, 200);
    assert.match(response.headers['content-type'], /text\/event-stream/);

    const events = response.body.match(/data: /g) || [];
    assert.ok(events.length >= 3, `expected at least 3 streamed events, got ${events.length}`);
    assert.ok(
      response.times[response.times.length - 1] - response.times[0] >= 100,
      'events must arrive over time, not in one buffered chunk',
    );
    assert.ok(!response.body.includes(TOKEN));
    assert.ok(stub.requests.some((request) => request.url === '/v1/events'));
  });

  await t.test('upstream failures are generic and never leak the token', async () => {
    const closed = http.createServer();
    const closedPort = await listen(closed);
    await closeServer(closed);

    const failing = await startGateway({
      IRIS_BASE_URL: `http://127.0.0.1:${closedPort}`,
      IRIS_API_TOKEN: TOKEN,
      GATEWAY_ALLOWED_LOGINS: ALLOWED,
      STATIC_DIR: staticDir,
    });

    try {
      const response = await httpRequest(failing.port, '/api/threads', {
        headers: { 'tailscale-user-login': 'shiv@example.com' },
      });
      assert.equal(response.status, 502);
      assert.ok(!response.body.includes(TOKEN));
      for (const line of failing.logs) assert.ok(!line.includes(TOKEN));
    } finally {
      await closeServer(failing.server);
    }
  });

  await t.test('static path traversal is refused', async () => {
    const encoded = await httpRequest(gateway.port, '/%2e%2e/%2e%2e/package.json', {
      headers: { 'tailscale-user-login': 'shiv@example.com' },
    });
    assert.ok([403, 404].includes(encoded.status), `unexpected status ${encoded.status}`);
    assert.ok(!encoded.body.includes('"name": "iris-clients"'));

    const encodedSlash = await httpRequest(gateway.port, '/..%2f..%2fpackage.json', {
      headers: { 'tailscale-user-login': 'shiv@example.com' },
    });
    assert.ok([403, 404].includes(encodedSlash.status));
  });

  await t.test('logs never contain the token', async () => {
    assert.ok(gateway.logs.length > 0);
    for (const line of gateway.logs) assert.ok(!line.includes(TOKEN), `log leaked token: ${line}`);
  });
});
