import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkPageSizeLimit, checkPayloadLimit, checkGuessedFiles, neighbour, looksLikeFile, bodyOfSize } from '../src/checks-limits.mjs';

function serve(handler) {
  return new Promise(resolve => {
    const server = http.createServer(async (req, res) => {
      let size = 0; let body = '';
      for await (const c of req) { size += c.length; if (body.length < 4096) body += c; }
      handler(req, res, { size, body });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}
const scanner = (destructive = false) => new SecurityScanner({ profile: 'deep', context: { callerMayRunDestructiveScans: destructive }, scope: {
  enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'], allowActiveTesting: true,
  allowDestructiveTesting: destructive, authorizationNote: 'A local server started by this test.' } });
async function against(handler, fn) { const lab = await serve(handler); try { return await fn(lab.base); } finally { lab.server.close(); } }

// ---- page size ------------------------------------------------------------------------

const ORDERS = Array.from({ length: 400 }, (_, i) => ({ id: i + 1 }));
const listing = ({ cap }) => (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname !== '/api/orders') { res.writeHead(404); return res.end(); }
  const asked = Number(u.searchParams.get('pageSize') ?? 25);
  const n = Math.min(asked, cap ?? Infinity);
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ items: ORDERS.slice(0, n) }));
};

test('a listing that returns 400 rows when asked for 5,000 is reported against the parameter that did it', async () => {
  const r = await against(listing({ cap: null }), base => checkPageSizeLimit(scanner(), { baseUrl: base, path: '/api/orders' }));
  assert.equal(r.findings.length, 1);
  assert.equal(r.findings[0].parameter, 'pageSize');
  assert.match(r.findings[0].description, /25 rows by default, 1 when asked for a page of 1, and 400/);
});

test('the twin that caps the page at its default is sound, and says the parameter was read', async () => {
  const r = await against(listing({ cap: 25 }), base => checkPageSizeLimit(scanner(), { baseUrl: base, path: '/api/orders' }));
  assert.deepEqual(r.findings, []);
  assert.equal(r.ok, true);
  assert.match(r.detail, /'pageSize' is read \(a page of 1 gave 1\)/);
});

test('a listing that reads no page-size parameter is not tested, rather than sound', async () => {
  const r = await against((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ items: ORDERS.slice(0, 25) })); },
    base => checkPageSizeLimit(scanner(), { baseUrl: base, path: '/api/orders' }));
  assert.equal(r.inconclusive, true);
});

// ---- payload --------------------------------------------------------------------------

const writer = ({ limit }) => (req, res, { size }) => {
  if (limit && size > limit) { res.writeHead(413); return res.end('too large'); }
  res.writeHead(201, { 'content-type': 'application/json' }); res.end('{"ok":true}');
};

test('a write that accepts a 12 MB body is reported', async () => {
  const r = await against(writer({ limit: null }), base => checkPayloadLimit(scanner(true), { baseUrl: base, path: '/api/notes' }));
  assert.equal(r.findings.length, 1);
  assert.equal(r.findings[0].category, 'NoPayloadLimit');
});

test('the twin with a 1 MB limit is sound', async () => {
  const r = await against(writer({ limit: 1024 * 1024 }), base => checkPayloadLimit(scanner(true), { baseUrl: base, path: '/api/notes' }));
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /refused \(413\)/);
});

// API-009: against a stated limit, the pair either side of it.
test('a write accepting a body above the stated limit is reported; one refusing it is sound', async () => {
  const stated = 256 * 1024;
  const sizes = [];
  const loose = await against((req, res, { size }) => { sizes.push(size); writer({ limit: 2 * stated })(req, res, { size }); },
    base => checkPayloadLimit(scanner(true), { baseUrl: base, path: '/api/notes', sample: { title: 'a note' }, statedLimitBytes: stated }));
  assert.deepEqual(sizes, [stated - 1024, stated + 1024], 'one body 1 KB under, one 1 KB over, and nothing else');
  assert.equal(loose.findings[0].category, 'PayloadAboveStatedLimit');
  assert.equal(loose.findings[0].description, 'The business rules state a request limit of 256 KB. A body 1 KB under it was accepted (201), and so was one 1 KB over it (201).');
  const strict = await against(writer({ limit: stated }), base => checkPayloadLimit(scanner(true), { baseUrl: base, path: '/api/notes', statedLimitBytes: stated }));
  assert.deepEqual(strict.findings, []);
  assert.equal(strict.detail, 'a body 1 KB under the stated 256 KB was accepted (201) and one 1 KB over it was refused (413)');
  const other = await against((req, res, { size }) => { res.writeHead(size > stated ? 400 : 201); res.end(); }, base => checkPayloadLimit(scanner(true), { baseUrl: base, path: '/api/notes', statedLimitBytes: stated }));
  assert.match(other.detail, /was refused \(400, not the 413 that names the reason\)$/);
});

test('a body refused under the stated limit, or a limit too small to straddle, reaches no verdict', async () => {
  const tight = await against(writer({ limit: 1000 }), base => checkPayloadLimit(scanner(true), { baseUrl: base, path: '/api/notes', statedLimitBytes: 64 * 1024 }));
  assert.equal(tight.inconclusive, true);
  assert.match(tight.reason, /refused a body 1 KB under the stated 64 KB \(413\)/);
  const tiny = await against(writer({ limit: null }), base => checkPayloadLimit(scanner(true), { baseUrl: base, path: '/api/notes', statedLimitBytes: 1024 }));
  assert.match(tiny.reason, /smaller than the ordinary body plus a 1 KB margin/);
  assert.equal(JSON.stringify(bodyOfSize({ a: 'b' }, 100)).length, 100);
  assert.equal(bodyOfSize({ a: 'b' }, 10), null);
});

test('without destructive authorisation nothing is sent', async () => {
  let hits = 0;
  const r = await against((req, res) => { hits++; res.writeHead(201); res.end(); }, base => checkPayloadLimit(scanner(false), { baseUrl: base, path: '/api/notes' }));
  assert.equal(r.skipped, true);
  assert.equal(hits, 0);
});

// ---- guessed files --------------------------------------------------------------------

const statements = ({ checksOwner }) => (req, res) => {
  const m = /^\/files\/statement-(\d{4})\.pdf$/.exec(new URL(req.url, 'http://x').pathname);
  if (!m || Number(m[1]) < 1000 || Number(m[1]) > 1100) { res.writeHead(404, { 'content-type': 'text/html' }); return res.end('<h1>Not found</h1>'); }
  // The twin serves only the file the link was issued for, by a signed token on the link.
  if (checksOwner && m[1] !== '1042') { res.writeHead(403, { 'content-type': 'text/html' }); return res.end('<h1>Forbidden</h1>'); }
  res.writeHead(200, { 'content-type': 'application/pdf' }); res.end(`%PDF-1.4 statement ${m[1]}`);
};

test('a statement served signed out whose neighbours are served too is reported, with the series named', async () => {
  const r = await against(statements({ checksOwner: false }), base => checkGuessedFiles(scanner(), base, { fileUrls: ['/files/statement-1042.pdf', '/about'] }));
  assert.equal(r.findings.length, 1);
  assert.equal(r.findings[0].endpoint, '/files/statement-{n}.pdf');
  assert.match(r.findings[0].description, /statement-1041\.pdf and \/files\/statement-1043\.pdf/);
});

test('the twin that serves only the linked file is sound', async () => {
  const r = await against(statements({ checksOwner: true }), base => checkGuessedFiles(scanner(), base, { fileUrls: ['/files/statement-1042.pdf'] }));
  assert.deepEqual(r.findings, []);
  assert.match(r.detail, /its neighbours are not/);
});

test('an application answering every address with one page is not read as serving the neighbours', async () => {
  const r = await against((req, res) => { res.writeHead(200, { 'content-type': 'application/pdf' }); res.end(req.url === '/files/statement-1042.pdf' ? '%PDF a' : '%PDF same'); },
    base => checkGuessedFiles(scanner(), base, { fileUrls: ['/files/statement-1042.pdf'] }));
  assert.deepEqual(r.findings, []);
});

test('neighbours keep padding and query numbers, and only file-like addresses count', () => {
  assert.equal(neighbour('/files/statement-0099.pdf', 1), '/files/statement-0100.pdf');
  assert.equal(neighbour('/download?id=42&v=a', -1), '/download?id=41&v=a');
  assert.equal(neighbour('/about', 1), null);
  assert.equal(looksLikeFile('/reports/2026.csv'), true);
  assert.equal(looksLikeFile('/accounts/12'), false);
  assert.equal(looksLikeFile('/download?id=4'), true);
});

test('a write that refuses an ordinary body says nothing about its limit', async () => {
  const r = await against((req, res) => { res.writeHead(400); res.end('{"error":"title required"}'); },
    base => checkPayloadLimit(scanner(true), { baseUrl: base, path: '/api/notes' }));
  assert.equal(r.inconclusive, true);
});

test('the same file for every number is one file, not a series', async () => {
  const r = await against((req, res) => {
    const m = /statement-(\d+)\.pdf$/.exec(req.url);
    if (!m || Number(m[1]) > 2000) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': 'application/pdf' }); res.end('%PDF-1.4 the only statement');
  }, base => checkGuessedFiles(scanner(), base, { fileUrls: ['/files/statement-1042.pdf'] }));
  assert.deepEqual(r.findings, []);
});

test('a neighbour answered with a 200 error page is not a file', async () => {
  const r = await against((req, res) => {
    if (req.url === '/files/statement-1042.pdf') { res.writeHead(200, { 'content-type': 'application/pdf' }); return res.end('%PDF mine'); }
    if (/statement-104[13]\.pdf$/.test(req.url)) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(`<h1>No such statement ${req.url}</h1>`); }
    res.writeHead(404); res.end();
  }, base => checkGuessedFiles(scanner(), base, { fileUrls: ['/files/statement-1042.pdf'] }));
  assert.deepEqual(r.findings, []);
});

test('a file refused signed out is not counted from', async () => {
  const sent = [];
  const r = await against((req, res) => { sent.push(req.url); res.writeHead(req.url.endsWith('1042.pdf') ? 302 : 200, { 'content-type': 'application/pdf', location: '/login' }); res.end(`%PDF ${req.url}`); },
    base => checkGuessedFiles(scanner(), base, { fileUrls: ['/files/statement-1042.pdf'] }));
  assert.deepEqual(r.findings, []);
  assert.deepEqual(sent, ['/files/statement-1042.pdf']);
  assert.match(r.detail, /refused signed out \(302\)/);
});
