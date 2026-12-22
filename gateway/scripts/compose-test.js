'use strict';

// Container integration test for the gateway image. Runs inside the compose
// network next to the gateway and a stub Iris; no external network or token.

const assert = require('node:assert/strict');

const GATEWAY_URL = process.env.GATEWAY_URL || 'http://gateway:8080';
const STUB_URL = process.env.STUB_URL || 'http://stub:9100';
const TOKEN = process.env.IRIS_API_TOKEN;
const LOGIN = 'shiv@example.com';

if (!TOKEN) {
  console.error('IRIS_API_TOKEN must be set for the compose test');
  process.exit(1);
}

async function waitFor(url, attempts = 60) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // retry
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`timed out waiting for ${url}`);
}

async function getText(pathname, headers = {}) {
  const response = await fetch(`${GATEWAY_URL}${pathname}`, { headers });
  return { status: response.status, headers: response.headers, text: await response.text() };
}

async function stubStats() {
  const response = await fetch(`${STUB_URL}/__stats`);
  return response.json();
}

async function readEventStream(pathname) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(`${GATEWAY_URL}${pathname}`, {
      headers: { 'tailscale-user-login': LOGIN },
      signal: controller.signal,
    });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const events = [];
    const times = [];
    let buffered = '';
    while (events.length < 3) {
      const { value, done } = await reader.read();
      if (done) break;
      buffered += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = buffered.indexOf('\n\n')) !== -1) {
        const block = buffered.slice(0, boundary);
        buffered = buffered.slice(boundary + 2);
        if (block.includes('data:')) {
          events.push(block);
          times.push(Date.now());
        }
      }
    }
    reader.cancel().catch(() => {});
    return { status: response.status, contentType: response.headers.get('content-type'), events, times };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  await waitFor(`${GATEWAY_URL}/health`);
  await waitFor(`${STUB_URL}/__stats`);

  const health = await getText('/health');
  assert.equal(health.status, 200, '/health must be open');
  console.log('ok - /health open without a tailscale identity');

  const baseline = await stubStats();
  assert.equal(baseline.count, 0, 'stub must not be contacted before authorization');
  console.log('ok - upstream untouched at baseline');

  const noHeader = await getText('/api/threads');
  assert.equal(noHeader.status, 403);
  const wrongLogin = await getText('/api/threads', { 'tailscale-user-login': 'eve@example.com' });
  assert.equal(wrongLogin.status, 403);
  const staticNoHeader = await getText('/');
  assert.equal(staticNoHeader.status, 403);
  assert.ok(!noHeader.text.includes(TOKEN));
  console.log('ok - missing and non-allowlisted logins get 403 before Iris');

  const afterDenied = await stubStats();
  assert.equal(afterDenied.count, baseline.count, 'denied requests must not reach the stub');
  console.log('ok - denied requests never reached the stub');

  const index = await getText('/', { 'tailscale-user-login': LOGIN });
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-type'), /text\/html/);
  assert.ok(index.text.length > 0);
  assert.ok(!index.text.includes(TOKEN), 'static HTML must not contain the token');

  const scriptSources = [...index.text.matchAll(/<script[^>]+src="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(scriptSources.length > 0, 'exported HTML must reference its JS bundle');
  for (const source of scriptSources) {
    const asset = await getText(source, { 'tailscale-user-login': LOGIN });
    assert.equal(asset.status, 200, `asset ${source} must be served`);
    assert.ok(!asset.text.includes(TOKEN), `asset ${source} must not contain the token`);
  }
  console.log(`ok - static export served and ${scriptSources.length} bundle asset(s) token-free`);

  const proxied = await getText('/api/threads', {
    'tailscale-user-login': LOGIN,
    authorization: 'Bearer client-supplied-token',
  });
  assert.equal(proxied.status, 200);
  const payload = JSON.parse(proxied.text);
  assert.equal(payload.url, '/threads');
  assert.ok(!proxied.text.includes(TOKEN), 'the gateway must not reflect the upstream bearer');

  const stats = await stubStats();
  const last = stats.requests[stats.requests.length - 1];
  assert.equal(last.url, '/threads');
  assert.equal(last.authorization, `Bearer ${TOKEN}`);
  assert.equal(last.headers['tailscale-user-login'], undefined);
  console.log('ok - /api stripped and server-side bearer replaced the client Authorization header');

  const sse = await readEventStream('/api/v1/events');
  assert.equal(sse.status, 200);
  assert.match(sse.contentType, /text\/event-stream/);
  assert.ok(sse.events.length >= 3, `expected 3 SSE events, got ${sse.events.length}`);
  assert.ok(
    sse.times[sse.times.length - 1] - sse.times[0] >= 100,
    'SSE events must arrive over time (unbuffered)',
  );
  assert.ok(!sse.events.join('\n').includes(TOKEN));
  console.log(`ok - SSE streamed ${sse.events.length} events without buffering`);

  console.log('compose integration test passed');
}

main().catch((error) => {
  console.error('compose integration test failed:', error);
  process.exit(1);
});
