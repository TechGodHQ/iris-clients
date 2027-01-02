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
//   POST /__fixture/emit             {thread_id, body?, message?} -> SSE message
//   GET  /__fixture/sse-clients      active SSE subscriptions (thread filter)

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { THREADS_ALL, pageThreads, parseLimit } = require('./thread-paging');
const { MESSAGES_BY_THREAD, pageMessages } = require('./message-fixtures');
const { CONTACTS_ALL, pageContacts } = require('./contact-fixtures');
const {
  SOURCES,
  ALL_THREADS,
  MESSAGES_BY_SOURCE_THREAD,
  messagesFor,
} = require('./source-fixtures');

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
let sendScenario = null; // {status} when POST /api/messages/<thread_id> must fail
let providersScenario = null; // {status} when GET /api/providers must fail
let requests = [];
const SENT_MESSAGES = new Map();
let sendCounter = 0;

// Dataset selector (IRISC-40): 'default' keeps the original thread fixture;
// 'sources' serves the multi-mailbox dataset from source-fixtures.js.
let datasetMode = 'default';

const DEFAULT_SOURCES = [
  {
    id: 'pilot@example.invalid',
    name: 'Pilot mail',
    provider_type: 'email',
    capabilities: ['send'],
  },
];

function datasetSources() {
  return datasetMode === 'sources' ? SOURCES : DEFAULT_SOURCES;
}

function datasetThreads() {
  return datasetMode === 'sources' ? ALL_THREADS : THREADS_ALL;
}

/** Messages for one (instance, thread) pair; null when the thread is unknown. */
function datasetMessages(threadId, providerInstance) {
  if (datasetMode === 'sources') {
    if (typeof providerInstance === 'string' && providerInstance.length > 0) {
      return messagesFor(providerInstance, threadId);
    }
    for (const source of SOURCES) {
      const messages = MESSAGES_BY_SOURCE_THREAD.get(`${source.id}|${threadId}`);
      if (messages) return messages;
    }
    return null;
  }
  return MESSAGES_BY_THREAD.get(threadId) || null;
}

function sentKey(threadId, providerInstance) {
  return `${providerInstance || 'pilot@example.invalid'}|${threadId}`;
}

// Synthetic SSE stream (IRISC-10): one retained entry per open
// `GET /api/v1/events` response plus a broker-style event counter. Each
// message frame carries `id: evt-<n>` as its opaque replay cursor.
const SSE_CLIENTS = new Set();
let sseCounter = 0;

const FIXTURE_SENDER_ID = '8b1d4a40-1b0e-4c1e-9c3b-4d2e5f607182';

function resetFixture() {
  scenario = { status: 200, body: null, malformed: false };
  sendScenario = null;
  providersScenario = null;
  datasetMode = 'default';
  requests = [];
  SENT_MESSAGES.clear();
  sendCounter = 0;
  sseCounter = 0;
  // End any subscription left over from a previous page; its client is gone
  // by the time the next test starts, so a fresh stream is the only client.
  for (const client of SSE_CLIENTS) {
    try {
      client.res.end();
    } catch {
      // already closed
    }
  }
  SSE_CLIENTS.clear();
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

// Synthetic record returned by POST /api/messages/<thread_id>. Timestamps are
// fixed after the fixture windows so an appended send is always the newest.
function sourceTypeFor(providerInstance) {
  if (datasetMode === 'sources') {
    const found = SOURCES.find((source) => source.id === providerInstance);
    return found ? found.provider_type : 'email';
  }
  return 'gmail';
}

function makeSentMessage(threadId, body, providerInstance) {
  sendCounter += 1;
  const suffix = sendCounter.toString(16).padStart(12, '0');
  const provider = providerInstance || 'pilot@example.invalid';
  return {
    id: `9b2c3d4e-5f60-4711-8a9b-${suffix}`,
    thread_id: threadId,
    source: sourceTypeFor(provider),
    source_id: `synthetic-sent-${sendCounter}`,
    sender: {
      id: FIXTURE_SENDER_ID,
      source: sourceTypeFor(provider),
      provider_instance: provider,
      source_id: provider,
      display_name: 'Pilot Example',
      avatar_url: null,
      metadata: null,
    },
    kind: 'text',
    body,
    attachments: [],
    timestamp: new Date(
      Date.UTC(2026, 11, 25, 5, 0, 0) + sendCounter * 1000
    ).toISOString(),
    is_outbound: true,
    metadata: null,
  };
}

// Synthetic inbound message for the SSE fixture. Timestamps sit after every
// paged fixture window so a live event always sorts as the newest message.
// Attribution lives on the embedded sender Contact (`provider_instance`), the
// only owning-instance field the contract declares; the Message record itself
// carries none.
function makeLiveMessage(threadId, body, providerInstance) {
  sseCounter += 1;
  const suffix = sseCounter.toString(16).padStart(12, '0');
  const provider = providerInstance || 'pilot@example.invalid';
  return {
    id: `3d4e5f60-7182-4a9b-8c1d-${suffix}`,
    thread_id: threadId,
    source: sourceTypeFor(provider),
    source_id: `synthetic-live-${sseCounter}`,
    sender: {
      id: FIXTURE_SENDER_ID,
      source: sourceTypeFor(provider),
      provider_instance: provider,
      source_id: provider,
      display_name: 'Pilot Example',
      avatar_url: null,
      metadata: null,
    },
    kind: 'text',
    body: body || `Live message ${sseCounter}`,
    attachments: [],
    timestamp: new Date(
      Date.UTC(2026, 11, 25, 6, 0, 0) + sseCounter * 1000
    ).toISOString(),
    is_outbound: false,
    metadata: null,
  };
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

  if (url.pathname === '/__fixture/send-scenario' && req.method === 'POST') {
    try {
      const payload = JSON.parse((await readBody(req)) || '{}');
      sendScenario = Number.isInteger(payload.status)
        ? { status: payload.status }
        : null;
      sendJson(res, 200, { ok: true, sendScenario });
    } catch {
      sendJson(res, 400, { error: 'invalid send scenario payload' });
    }
    return;
  }

  // Test-only: force GET /api/providers to fail (IRISC-40).
  if (url.pathname === '/__fixture/providers-scenario' && req.method === 'POST') {
    try {
      const payload = JSON.parse((await readBody(req)) || '{}');
      providersScenario = Number.isInteger(payload.status)
        ? { status: payload.status }
        : null;
      sendJson(res, 200, { ok: true, providersScenario });
    } catch {
      sendJson(res, 400, { error: 'invalid providers scenario payload' });
    }
    return;
  }

  // Test-only: choose the thread/provider dataset (IRISC-40). Reset returns to
  // 'default' so every other suite keeps its original fixture.
  if (url.pathname === '/__fixture/dataset' && req.method === 'POST') {
    try {
      const payload = JSON.parse((await readBody(req)) || '{}');
      datasetMode = payload.mode === 'sources' ? 'sources' : 'default';
      sendJson(res, 200, { ok: true, mode: datasetMode });
    } catch {
      sendJson(res, 400, { error: 'invalid dataset payload' });
    }
    return;
  }

  if (url.pathname === '/__fixture/requests' && req.method === 'GET') {
    sendJson(res, 200, { requests });
    return;
  }

  // Test-only: broadcast one synthetic Message over every matching open SSE
  // subscription (no thread filter or the message's own thread). Returns the
  // message and cursor so tests can assert against the exact frame content.
  if (url.pathname === '/__fixture/emit' && req.method === 'POST') {
    try {
      const payload = JSON.parse((await readBody(req)) || '{}');
      const threadId = typeof payload.thread_id === 'string' ? payload.thread_id : '';
      if (!threadId) {
        sendJson(res, 400, { error: 'thread_id is required' });
        return;
      }
      let message;
      if (payload.message && typeof payload.message === 'object') {
        sseCounter += 1;
        message = payload.message;
      } else {
        message = makeLiveMessage(
          threadId,
          typeof payload.body === 'string' ? payload.body : undefined,
          typeof payload.provider_instance === 'string'
            ? payload.provider_instance
            : undefined
        );
      }
      if (message.thread_id !== threadId) {
        sendJson(res, 400, { error: 'message.thread_id must match thread_id' });
        return;
      }
      const cursor = `evt-${sseCounter}`;
      const frame = `event: message\nid: ${cursor}\ndata: ${JSON.stringify(message)}\n\n`;
      let delivered = 0;
      for (const client of SSE_CLIENTS) {
        if (client.threadId === null || client.threadId === message.thread_id) {
          client.res.write(frame);
          delivered += 1;
        }
      }
      sendJson(res, 200, { ok: true, delivered, cursor, message });
    } catch {
      sendJson(res, 400, { error: 'invalid emit payload' });
    }
    return;
  }

  // Test-only: how many SSE subscriptions are open, and their filters. Lets
  // Playwright await the subscription before emitting so no event is missed.
  if (url.pathname === '/__fixture/sse-clients' && req.method === 'GET') {
    sendJson(res, 200, {
      count: SSE_CLIENTS.size,
      clients: [...SSE_CLIENTS].map((client) => ({
        threadId: client.threadId,
        cursor: client.cursor,
      })),
    });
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
      const providerInstance = url.searchParams.get('provider_instance');
      let threads = datasetThreads();
      if (providerInstance !== null) {
        if (!datasetSources().some((source) => source.id === providerInstance)) {
          sendJson(res, 400, { error: 'unknown provider_instance' });
          return;
        }
        threads = threads.filter(
          (thread) => thread.provider_instance === providerInstance
        );
      }
      const result = pageThreads(threads, cursor, limit);
      if (result.status === 400) {
        sendJson(res, 400, { error: result.error });
        return;
      }
      sendJson(res, 200, result.threads);
      return;
    }

    // Configured provider instances for the source picker (IRISC-40).
    if (url.pathname === '/api/providers' && req.method === 'GET') {
      if (providersScenario) {
        sendJson(res, providersScenario.status, { error: 'fixture providers scenario' });
        return;
      }
      sendJson(res, 200, datasetSources());
      return;
    }

    // /api/contacts pages exactly like Iris `list_contacts`: display_name
    // (nulls first), source, source_id, id order with a contact-UUID cursor.
    if (url.pathname === '/api/contacts' && req.method === 'GET') {
      const cursor = url.searchParams.get('cursor');
      const limit = parseLimit(url.searchParams.get('limit'));
      if (limit === 'invalid') {
        sendJson(res, 400, { error: 'limit must be an unsigned integer' });
        return;
      }
      const result = pageContacts(CONTACTS_ALL, cursor, limit);
      if (result.status === 400) {
        sendJson(res, 400, { error: result.error });
        return;
      }
      sendJson(res, 200, result.contacts);
      return;
    }

    // Synthetic SSE stream (IRISC-10), shaped like Iris `subscribe_events`
    // reached through the gateway: GET /api/v1/events with an optional
    // exact-match thread_id filter and opaque cursor. Message frames carry the
    // unchanged Message JSON with the broker cursor as the SSE `id`.
    if (url.pathname === '/api/v1/events' && req.method === 'GET') {
      const threadId = url.searchParams.get('thread_id');
      const cursor = url.searchParams.get('cursor');
      if (cursor === 'expired') {
        sendJson(res, 409, { error: 'replay_cursor_expired', oldest_cursor: 'evt-0' });
        return;
      }
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      if (typeof res.flushHeaders === 'function') res.flushHeaders();
      const client = { res, threadId: threadId || null, cursor: cursor || null };
      SSE_CLIENTS.add(client);
      res.write(
        `event: control\ndata: ${JSON.stringify({ kind: 'ready', registration_generation: sseCounter })}\n\n`
      );
      req.on('close', () => {
        SSE_CLIENTS.delete(client);
      });
      return;
    }

    if (url.pathname.startsWith('/api/messages/')) {
      let threadId;
      try {
        threadId = decodeURIComponent(url.pathname.slice('/api/messages/'.length));
      } catch {
        sendJson(res, 400, { error: 'bad request' });
        return;
      }
      const providerParam = url.searchParams.get('provider_instance');

      if (req.method === 'GET') {
        // Two mailboxes can hold one thread id: the query selects which
        // instance's messages are read (IRISC-40).
        const baseMessages = datasetMessages(
          threadId,
          providerParam === null ? undefined : providerParam
        );
        if (!baseMessages) {
          sendJson(res, 404, { error: 'unknown thread' });
          return;
        }
        const sent = SENT_MESSAGES.get(sentKey(threadId, providerParam)) || [];
        const result = pageMessages(
          [...baseMessages, ...sent],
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

      if (req.method === 'POST') {
        const rawBody = await readBody(req);
        // Keep the request log free of credentials while exposing the text body
        // for assertions (message text is synthetic test data).
        requests[requests.length - 1].body = rawBody;
        if (sendScenario) {
          sendJson(res, sendScenario.status, { error: 'fixture send scenario' });
          return;
        }
        let payload;
        try {
          payload = JSON.parse(rawBody || '{}');
        } catch {
          sendJson(res, 400, { error: 'invalid json' });
          return;
        }
        if (typeof payload.body !== 'string' || payload.body.trim().length === 0) {
          sendJson(res, 400, { error: 'body is required' });
          return;
        }
        if (payload.attachments !== undefined) {
          sendJson(res, 400, { error: 'text-only fixture' });
          return;
        }
        // The reply names its owning instance (IRISC-40). It must be a
        // configured source that owns this thread; absence keeps the legacy
        // id-only behaviour of the default dataset.
        const provider =
          typeof payload.provider === 'string' ? payload.provider : undefined;
        if (
          provider !== undefined &&
          !datasetSources().some((source) => source.id === provider)
        ) {
          sendJson(res, 400, { error: 'unknown provider' });
          return;
        }
        if (!datasetMessages(threadId, provider)) {
          sendJson(res, 404, { error: 'unknown thread' });
          return;
        }
        const sent = makeSentMessage(threadId, payload.body, provider);
        const key = sentKey(threadId, provider);
        const list = SENT_MESSAGES.get(key) || [];
        list.push(sent);
        SENT_MESSAGES.set(key, list);
        sendJson(res, 200, sent);
        return;
      }

      sendJson(res, 405, { error: 'method not allowed' });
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
