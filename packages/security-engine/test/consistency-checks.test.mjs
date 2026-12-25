import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkErrorShape, checkStaleWrite } from '../src/checks-consistency.mjs';

function serve(handler) {
  return new Promise(resolve => {
    const server = http.createServer(async (req, res) => { let body = ''; for await (const c of req) body += c; handler(req, res, body); });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}
const scannerFor = () => new SecurityScanner({ profile: 'deep', context: { callerMayRunDestructiveScans: true }, scope: {
  enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
  allowActiveTesting: true, allowDestructiveTesting: true, authorizationNote: 'A local server started by this test.' } });
async function withServer(handler, fn) { const lab = await serve(handler); try { return await fn(lab); } finally { lab.server.close(); } }
const json = (res, status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
const PATHS = ['/api/orders', '/api/customers/{id}', '/api/invoices', '/api/products', '/api/payments', '/about'];

test('an API whose endpoints answer errors one way passes; one that answers differently is named', async () => {
  await withServer((req, res) => json(res, 404, { error: 'not_found', message: 'No such record' }), async ({ base }) => {
    const r = await checkErrorShape(scannerFor(), { baseUrl: base, paths: PATHS });
    assert.equal(r.ok, true);
    assert.equal(r.detail, '5 endpoints answered a missing record in one structure, {error, message}.');
  });
  await withServer((req, res) => (req.url.startsWith('/api/invoices')
    ? (res.writeHead(404, { 'content-type': 'text/html' }), res.end('<h1>Not Found</h1>'))
    : req.url.startsWith('/api/products') ? json(res, 404, { detail: 'missing' }) : json(res, 404, { error: 'not_found', message: 'No such record' })), async ({ base }) => {
    const [f] = (await checkErrorShape(scannerFor(), { baseUrl: base, paths: PATHS })).findings;
    assert.equal(f.title, '2 endpoints answer errors in a different structure from the rest');
    assert.match(f.description, /^3 of 5 endpoints answered a missing record as \{error, message\}; \/api\/invoices answered 404 as an HTML page; \/api\/products answered 404 as \{detail\}\.$/);
  });
});

test('no shared structure at all is reported as that, and too few answers are not evaluated', async () => {
  let i = 0;
  await withServer((req, res) => json(res, 404, { [`k${i++}`]: 1 }), async ({ base }) => {
    const [f] = (await checkErrorShape(scannerFor(), { baseUrl: base, paths: PATHS })).findings;
    assert.equal(f.title, 'API errors come in no common structure');
  });
  await withServer((req, res) => json(res, 200, { ok: true }), async ({ base }) => {
    const r = await checkErrorShape(scannerFor(), { baseUrl: base, paths: PATHS });
    assert.match(r.reason, /only 0 of 5 API addresses answered a missing record with an error/);
  });
  const r = await checkErrorShape(scannerFor(), { baseUrl: 'http://127.0.0.1:9', paths: ['/api/a', '/about'] });
  assert.match(r.reason, /1 API address was mapped/);
});

/** A profile at /api/me with an ETag that changes on every write. `strict` honours If-Match. */
function profile({ strict = true, tags = true, refuse = null, staleStatus = 412, once = false } = {}) {
  let rec = { id: 'u1', name: 'Dana Ruiz', city: 'Leeds' }; let version = 1; let writes = 0;
  const handler = (req, res, body) => {
    const tag = `"v${version}"`;
    if (req.method === 'GET') return json(res, 200, rec, tags ? { etag: tag } : {});
    if (refuse) return json(res, refuse, { error: 'no' });
    if (once && writes > 0) return json(res, 412, { error: 'locked' });
    if (strict && req.headers['if-match'] && req.headers['if-match'] !== tag) return json(res, staleStatus, { error: 'stale' });
    writes++;
    rec = { ...rec, ...JSON.parse(body) }; version++;
    return json(res, 200, rec, { etag: `"v${version}"` });
  };
  return { handler, now: () => rec };
}

test('a write with a stale ETag must be refused, and the record ends as it began either way', async () => {
  const good = profile();
  await withServer(good.handler, async ({ base }) => {
    const r = await checkStaleWrite(scannerFor(), { baseUrl: base, path: '/api/me', actor: { label: 'customer', cookie: 'sid=1' } });
    assert.equal(r.ok, true);
    assert.equal(r.detail, "A write with the current ETag was accepted and the same write with the stale one was refused (412). 'name' was written back to what it was and read back.");
    assert.equal(good.now().name, 'Dana Ruiz');
  });
  const loose = profile({ strict: false });
  await withServer(loose.handler, async ({ base }) => {
    const [f] = (await checkStaleWrite(scannerFor(), { baseUrl: base, path: '/api/me', actor: { label: 'customer', cookie: 'sid=1' } })).findings;
    assert.equal(f.category, 'StaleWriteAccepted');
    assert.match(f.description, /^customer changed 'name' with the record's ETag \(200\), then wrote it again with that same, now stale, ETag, and it was accepted \(200\).*'name' was written back to what it was and read back\.$/);
    assert.equal(loose.now().name, 'Dana Ruiz');
  });
});

test('no ETag, a refused first write, or no account is not evaluated', async () => {
  await withServer(profile({ tags: false }).handler, async ({ base }) => {
    assert.match((await checkStaleWrite(scannerFor(), { baseUrl: base, path: '/api/me', actor: { label: 'c', cookie: 's' } })).reason, /hands out no ETag/);
  });
  await withServer(profile({ refuse: 403 }).handler, async ({ base }) => {
    assert.match((await checkStaleWrite(scannerFor(), { baseUrl: base, path: '/api/me', actor: { label: 'c', cookie: 's' } })).reason, /write with the record's own current ETag answered 403/);
  });
  assert.match((await checkStaleWrite(scannerFor(), { baseUrl: 'http://127.0.0.1:9', path: '/api/me' })).reason, /a signed-in account/);
  // A stale write refused without saying why is a refusal, not the answer the check asks for.
  await withServer(profile({ staleStatus: 400 }).handler, async ({ base }) => {
    assert.match((await checkStaleWrite(scannerFor(), { baseUrl: base, path: '/api/me', actor: { label: 'c', cookie: 's' } })).reason, /stale ETag answered 400, which is a refusal but not the 409 or 412/);
  });
});

test('a record that could not be put back is said to be so, not claimed restored', async () => {
  await withServer(profile({ once: true }).handler, async ({ base }) => {
    const r = await checkStaleWrite(scannerFor(), { baseUrl: base, path: '/api/me', actor: { label: 'c', cookie: 's' } });
    assert.match(r.detail, /'name' could not be confirmed restored: it reads "Dana Ruiz \(QA NXT [0-9a-f]{4}\)"\.$/);
  });
});
