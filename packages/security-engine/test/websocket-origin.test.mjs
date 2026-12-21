import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { SecurityScanner } from '../src/engine.mjs';
import { checkWebSocketOrigin, socketAddressesIn, WEBSOCKET_PATHS } from '../src/checks-websocket.mjs';

const SESSION = 'sid=lab-session-1';
/** A live-updates socket at /live, named in the page's script; `checksOrigin` is the fix. */
function lab({ checksOrigin = false, needsSession = true, page = '<script src="/app.js"></script>', socketPath = '/live' } = {}) {
  const upgrades = [];
  const server = http.createServer((req, res) => {
    if (req.url === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(page); }
    if (req.url === '/app.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(`const s = new WebSocket("${socketPath}");`); }
    res.writeHead(404); res.end();
  });
  server.on('upgrade', (req, socket) => {
    upgrades.push({ path: req.url, origin: req.headers.origin, cookie: req.headers.cookie ?? null });
    const refuse = code => { socket.write(`HTTP/1.1 ${code} Refused\r\nContent-Length: 0\r\n\r\n`); socket.destroy(); };
    if (req.url !== socketPath) return refuse(404);
    if (needsSession && req.headers.cookie !== SESSION) return refuse(401);
    if (checksOrigin && req.headers.origin !== `http://${req.headers.host}`) return refuse(403);
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on('error', () => {}); setTimeout(() => socket.destroy(), 50);
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, upgrades })));
}
async function run(options, actor = { label: 'customer test', cookie: SESSION }, observed = undefined) {
  const { server, upgrades } = await lab(options);
  const scanner = new SecurityScanner({ profile: 'standard', scope: {
    enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
    allowActiveTesting: true, allowDestructiveTesting: false, authorizationNote: 'A local server started by this test.' } });
  try { return { result: await checkWebSocketOrigin(scanner, { baseUrl: `http://127.0.0.1:${server.address().port}`, actor, observed }), upgrades }; }
  finally { server.close(); }
}

test('a signed-in socket accepting any origin is reported, with the three handshakes as evidence', async () => {
  const { result, upgrades } = await run({});
  assert.deepEqual(result.findings.map(f => [f.endpoint, f.cwe]), [['/live', 'CWE-1385']]);
  assert.equal(result.findings[0].exchanges.length, 3);
  assert.deepEqual(upgrades.filter(u => u.path === '/live').map(u => [u.origin.includes('invalid'), u.cookie !== null]),
    [[false, true], [false, false], [true, true]]);
});

test('the same socket checking the origin is clean, and says what it found', async () => {
  const { result } = await run({ checksOrigin: true });
  assert.equal(result.ok, true);
  assert.match(result.detail, /\/live \(foreign origin refused, 403\)/);
});

test('a public socket that needs no session is not a hijacking', async () => {
  const { result } = await run({ needsSession: false });
  assert.deepEqual(result.findings, []);
  assert.match(result.detail, /open without a session/);
});

test('no socket anywhere is not testable, and names what was tried', async () => {
  const { result } = await run({ page: '<p>static</p>', socketPath: '/never' });
  assert.equal(result.inconclusive, true);
  for (const path of WEBSOCKET_PATHS.slice(0, 3)) assert.ok(result.reason.includes(path), path);
});

test('a conventional path is found when the page names nothing', async () => {
  const { result } = await run({ page: '<p>static</p>', socketPath: '/ws' });
  assert.deepEqual(result.findings.map(f => f.endpoint), ['/ws']);
});

test('no account means not testable, and nothing is sent', async () => {
  const { result, upgrades } = await run({}, null);
  assert.equal(result.inconclusive, true);
  assert.equal(upgrades.length, 0);
});

test('without active testing authorised no handshake is made', async () => {
  const { server, upgrades } = await lab({});
  const scanner = new SecurityScanner({ profile: 'passive', scope: { enabled: true, allowedDomains: ['127.0.0.1'],
    allowedApiDomains: ['127.0.0.1'], allowActiveTesting: false, allowDestructiveTesting: false, authorizationNote: 'test' } });
  try {
    const result = await checkWebSocketOrigin(scanner, { baseUrl: `http://127.0.0.1:${server.address().port}`, actor: { label: 'a', cookie: SESSION } });
    assert.equal(result.skipped, true);
    assert.equal(upgrades.length, 0);
  } finally { server.close(); }
});

test('socket addresses are read from markup and scripts, on this host only', () => {
  const page = 'http://app.test/';
  assert.deepEqual(socketAddressesIn('new WebSocket("wss://app.test/feed?x=1"); new WebSocket(\'/chat\'); "ws://other.test/x"', page),
    ['/feed?x=1', '/chat']);
  assert.deepEqual(socketAddressesIn('new WebSocket(`${base}/dyn`)', page), [], 'a built address is not guessed');
});

// Defect 234: a socket whose address is built at run time is named in no page and no script and
// sits on no conventional path. Only the browser, during discovery, saw it opened.
test('a socket only the browser saw opened is asked about, and found', async () => {
  const { result } = await run({ page: '<p>static</p>', socketPath: '/rt/feed-7' }, undefined, ['/rt/feed-7']);
  assert.deepEqual(result.findings.map(f => f.endpoint), ['/rt/feed-7']);
});

test('the same socket, not observed, is not found and the reason says discovery saw none', async () => {
  const { result } = await run({ page: '<p>static</p>', socketPath: '/rt/feed-7' });
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /Discovery saw the browser open no socket/);
});

test('an observed socket is tried before any conventional path', async () => {
  const { upgrades } = await run({ page: '<p>static</p>', socketPath: '/rt/feed-7' }, undefined, ['/rt/feed-7']);
  assert.equal(upgrades[0].path, '/rt/feed-7');
});

test('an observed entry that is not a path on this application is not used', async () => {
  const { result, upgrades } = await run({ page: '<p>static</p>', socketPath: '/never' }, undefined,
    ['//elsewhere.test/ws', 'ws://elsewhere.test/live', 42]);
  assert.equal(result.inconclusive, true);
  assert.ok(upgrades.every(u => u.path.startsWith('/') && !u.path.startsWith('//')));
  assert.ok(!result.reason.includes('elsewhere'));
});
