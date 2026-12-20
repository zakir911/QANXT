import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { SecurityScanner } from '../src/engine.mjs';
import { checkHeaderInjection, INJECTED_HEADER } from '../src/checks-request.mjs';

/**
 * Response splitting, against real sockets: Node's own HTTP server refuses a header value with
 * a line break, which is the correct behaviour and exactly why the flawed server here writes
 * its response by hand, the way a legacy application does.
 */
function legacy({ splitsOn = /\r\n|\n/, alwaysSends = false, refusesCarriageReturn = false } = {}) {
  return net.createServer(socket => {
    socket.once('data', chunk => {
      const line = chunk.toString('latin1').split('\r\n')[0];
      const target = decodeURIComponent((/next=([^ ]*)/.exec(line) ?? [])[1] ?? '/');
      if (refusesCarriageReturn && target.includes('\r')) {
        return socket.end('HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      }
      const location = target.split(splitsOn).join('\r\n');
      socket.end(`HTTP/1.1 302 Found\r\nLocation: ${location}\r\n`
        + (alwaysSends ? `${INJECTED_HEADER}: always\r\n` : '')
        + 'Content-Length: 0\r\nConnection: close\r\n\r\n');
    });
  });
}

function modern() {
  return http.createServer((req, res) => {
    const target = new URL(req.url, 'http://x').searchParams.get('next') ?? '/';
    try { res.writeHead(302, { location: target }); } catch { res.writeHead(400); }
    res.end();
  });
}

async function run(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const scanner = new SecurityScanner({ profile: 'standard', scope: {
    enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
    allowActiveTesting: true, allowDestructiveTesting: false, authorizationNote: 'A local server started by this test.' } });
  try {
    return await checkHeaderInjection(scanner, { baseUrl: `http://127.0.0.1:${server.address().port}`, path: '/go', parameter: 'next' });
  } finally { server.close(); }
}

test('a destination copied into Location with its line breaks is reported', async () => {
  const result = await run(legacy());
  assert.equal(result.findings.length, 1);
  const [f] = result.findings;
  assert.equal(f.cwe, 'CWE-113');
  assert.match(f.description, /carriage return and line feed/);
  assert.equal(f.exchanges.length, 2);
});

test('a server that splits only on a bare line feed is found by the second attempt', async () => {
  const result = await run(legacy({ splitsOn: /\n/, refusesCarriageReturn: true }));
  assert.equal(result.findings.length, 1);
  assert.match(result.findings[0].description, /bare line feed/);
});

test('a framework that refuses the line break is clean', async () => {
  const result = await run(modern());
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
});

test('a header the application always sends is not read as injected', async () => {
  const result = await run(legacy({ splitsOn: /^$/, alwaysSends: true }));
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
});

test('an application that echoes the value into that header anyway cannot answer, and says so', async () => {
  // It refuses line breaks — nothing is split — but copies the tail of the value into a debug
  // header, so the marker comes back with or without one. Only the control can tell.
  const echoing = http.createServer((req, res) => {
    const value = new URL(req.url, 'http://x').searchParams.get('next') ?? '';
    const tail = value.split(/[-:]/).pop().replace(/[\r\n]/g, '').trim();
    res.writeHead(302, { location: '/', [INJECTED_HEADER]: tail });
    res.end();
  });
  const result = await run(echoing);
  assert.deepEqual(result.findings, []);
  assert.equal(result.inconclusive, true);
});
