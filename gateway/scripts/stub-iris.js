'use strict';

// Test-only stub of the Iris HTTP surface. It records what the gateway sends
// so tests can prove the server-side bearer replaced the client header.
// Never used against a real Iris instance.

const http = require('node:http');

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function createStubIris() {
  const requests = [];

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://stub.invalid');

    if (url.pathname === '/__stats') {
      json(res, 200, { count: requests.length, requests });
      return;
    }

    const record = {
      method: req.method,
      url: req.url,
      authorization: req.headers.authorization || null,
      headers: req.headers,
      body: '',
    };
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      record.body = Buffer.concat(chunks).toString('utf8');
      requests.push(record);

      if (url.pathname === '/threads') {
        json(res, 200, {
          ok: true,
          method: req.method,
          url: req.url,
          hasAuthorization: Boolean(req.headers.authorization),
        });
        return;
      }

      if (url.pathname === '/v1/events') {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        let tick = 0;
        const timer = setInterval(() => {
          tick += 1;
          res.write(`event: tick\ndata: ${JSON.stringify({ tick })}\n\n`);
          if (tick >= 5) {
            clearInterval(timer);
            res.end();
          }
        }, 60);
        res.on('close', () => clearInterval(timer));
        return;
      }

      json(res, 200, { ok: true, path: url.pathname });
    });
  });

  return { server, requests };
}

module.exports = { createStubIris };

if (require.main === module) {
  const port = Number(process.env.PORT || 9100);
  const { server } = createStubIris();
  server.listen(port, '0.0.0.0', () => {
    console.log(`stub iris listening on ${port}`);
  });
}
