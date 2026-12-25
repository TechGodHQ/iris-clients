'use strict';

// Loopback fixture that mimics the tailnet gateway shape for Playwright:
// it serves the exported static bundle and answers the same-origin /api
// surface, requiring a Tailscale-User-Login header (as `tailscale serve`
// injects in production). The client never sends an Authorization header;
// this fixture records whether one arrived so tests can prove its absence.
//
// Static files are served without the login header so the app shell can test
// the gateway's 403 answer; /api requests enforce the allowlist.
//
// `/api/threads` pages exactly the way Iris documents `list_threads`; the
// cursor contract lives in tests/browser/thread-paging.js and is shared with
// the unit tests.
//
// Control endpoints (test-only, same origin):
//   POST /__fixture/reset            reset scenario and request log
//   POST /__fixture/scenario         {status, body, malformed} for /api/threads
//   GET  /__fixture/requests         recorded /api requests (no credential values)

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { THREADS_ALL, pageThreads, parseLimit } = require('./thread-paging');
const { MESSAGES_BY_THREAD, pageMessages } = require('./message-fixtures');

const PORT = Number(process.env.PORT || 8090);
const DIST_DIR = path.resolve(process.env.DIST_DIR || 'dist');
const ALLOWED_LOGIN = process.env.FIXTURE_ALLOWED_LOGIN || 'shiv@example.invalid';

const CONTENT_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.map', 'application/json; charset=utf-8'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.svg', 'image/svg+xml'],
  ['.webp', 'image/webp'],
  ['.ico', 'image/x-icon'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.ttf', 'font/ttf'],
  ['.otf', 'font/otf'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.wasm', 'application/wasm'],
]);

let scenario = { status: 200, body: null, malformed: false };
let requests = [];

function resetFixture() {
  scenario = { status: 200, body: null, malformed: false };
  requests = [];
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function serveStatic(res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400);
    res.end('bad request');
    return;
  }
  if (decoded.includes('\0')) {
    res.writeHead(400);
    res.end('bad request');
    return;
  }
  let candidate = path.resolve(DIST_DIR, `.${decoded === '/' ? '/index.html' : decoded}`);
  if (!candidate.startsWith(DIST_DIR + path.sep) && candidate !== DIST_DIR) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }
  if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
    candidate = path.join(candidate, 'index.html');
  }
  if (!fs.existsSync(candidate) && !path.extname(decoded)) {
    candidate = path.join(DIST_DIR, 'index.html'); // SPA fallback
  }
  if (!fs.existsSync(candidate)) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  const type = CONTENT_TYPES.get(path.extname(candidate)) || 'application/octet-stream';
  res.writeHead(200, {
    'content-type': type,
    'cache-control': type.startsWith('text/html') || type.startsWith('text/javascript') ? 'no-store' : 'public, max-age=60',
  });
  res.end(fs.readFileSync(candidate));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://fixture.invalid');

  if (url.pathname === '/health') {
    sendJson(res, 200, { status: 'ok' });
    return;
  }

  if (url.pathname === '/__fixture/reset' && req.method === 'POST') {
    resetFixture();
    sendJson(res, 200, { ok: true });
    return;
  }

  if (url.pathname === '/__fixture/scenario' && req.method === 'POST') {
    try {
      const payload = JSON.parse((await readBody(req)) || '{}');
      scenario = {
        status: Number.isInteger(payload.status) ? payload.status : 200,
        body: payload.body === undefined ? null : payload.body,
        malformed: payload.malformed === true,
      };
      sendJson(res, 200, { ok: true, scenario });
    } catch {
      sendJson(res, 400, { error: 'invalid scenario payload' });
    }
    return;
  }

  if (url.pathname === '/__fixture/requests' && req.method === 'GET') {
    sendJson(res, 200, { requests });
    return;
  }

  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    const login = req.headers['tailscale-user-login'];
    const authorized = typeof login === 'string' && login.trim() === ALLOWED_LOGIN;
    requests.push({
      method: req.method,
      url: req.url,
      authorized,
      hasAuthorization: Boolean(req.headers.authorization),
      hasTailscaleLogin: typeof login === 'string',
    });

    if (!authorized) {
      sendJson(res, 403, { error: 'forbidden' });
      return;
    }

    if (url.pathname === '/api/threads' && req.method === 'GET') {
      if (scenario.malformed) {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end('not-json{{{');
        return;
      }
      if (scenario.body !== null) {
        sendJson(res, scenario.status || 200, scenario.body);
        return;
      }
      if (scenario.status && scenario.status !== 200) {
        sendJson(res, scenario.status, { error: 'fixture scenario' });
        return;
      }
      const cursor = url.searchParams.get('cursor');
      const limit = parseLimit(url.searchParams.get('limit'));
      if (limit === 'invalid') {
        sendJson(res, 400, { error: 'limit must be an unsigned integer' });
        return;
      }
      const result = pageThreads(THREADS_ALL, cursor, limit);
      if (result.status === 400) {
        sendJson(res, 400, { error: result.error });
        return;
      }
      sendJson(res, 200, result.threads);
      return;
    }

    if (url.pathname.startsWith('/api/messages/') && req.method === 'GET') {
      let threadId;
      try {
        threadId = decodeURIComponent(url.pathname.slice('/api/messages/'.length));
      } catch {
        sendJson(res, 400, { error: 'bad request' });
        return;
      }
      const messages = MESSAGES_BY_THREAD.get(threadId);
      if (!messages) {
        sendJson(res, 404, { error: 'unknown thread' });
        return;
      }
      const result = pageMessages(
        messages,
        url.searchParams.get('before'),
        url.searchParams.get('limit')
      );
      if (result.status === 400) {
        sendJson(res, 400, { error: result.error });
        return;
      }
      sendJson(res, 200, result.messages);
      return;
    }

    sendJson(res, 404, { error: 'not found' });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    res.end('method not allowed');
    return;
  }
  serveStatic(res, url.pathname);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`gateway fixture listening on http://127.0.0.1:${PORT} (dist: ${DIST_DIR})`);
});
