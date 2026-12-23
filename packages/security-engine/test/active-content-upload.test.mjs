import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkActiveContentUpload, readUploadForm, EICAR } from '../src/checks-request.mjs';

/**
 * A documents screen with a real multipart upload form, in a flawed version and its corrected
 * twin. The flawed one keeps anything and serves it back inline by extension; the twin refuses
 * the test file and macro types, and serves what it keeps as an attachment of a fixed type.
 */
function documentsApp({ flawed, attachment = !flawed, plainText = false, uploadsOrigin = null }) {
  const stored = new Map();
  return (req, res, body) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/uploads/') && uploadsOrigin) req.headers.cookie = 'sid=ok';
    if (req.headers.cookie !== 'sid=ok') { res.writeHead(302, { location: '/login' }); return res.end(); }
    if (url.pathname === '/documents' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(`<h1>Documents</h1><form action="/documents/upload" method="post" enctype="multipart/form-data">
        <input type="hidden" name="_token" value="t0k3n"><input type="file" name="doc"><button>Upload</button></form>
        <ul>${[...stored.keys()].map(n => `<li><a href="${uploadsOrigin ? uploadsOrigin(req) : ''}/uploads/${n}">${n}</a></li>`).join('')}</ul>`);
    }
    if (url.pathname === '/documents/upload' && req.method === 'POST') {
      if (!body.includes('name="_token"\r\n\r\nt0k3n')) { res.writeHead(403); return res.end('bad token'); }
      const name = /filename="([^"]+)"/.exec(body)?.[1] ?? '';
      const content = /\r\n\r\n([\s\S]*?)\r\n--[^\r\n]*--\r\n$/.exec(body)?.[1] ?? '';
      if (!flawed && (content.includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE') || /\.(docm|html|svg)$/i.test(name))) {
        res.writeHead(422, { 'content-type': 'text/html' }); return res.end('That file type is not allowed.');
      }
      stored.set(name, content);
      res.writeHead(303, { location: '/documents' }); return res.end();
    }
    if (url.pathname.startsWith('/uploads/')) {
      const name = decodeURIComponent(url.pathname.slice('/uploads/'.length));
      if (!stored.has(name)) { res.writeHead(404); return res.end(); }
      const type = plainText ? 'text/plain' : flawed ? ({ svg: 'image/svg+xml', html: 'text/html' }[name.split('.').pop()] ?? 'text/plain') : 'application/octet-stream';
      res.writeHead(200, { 'content-type': type, ...(attachment ? { 'content-disposition': `attachment; filename="${name}"` } : {}) });
      return res.end(stored.get(name));
    }
    res.writeHead(404); res.end();
  };
}
function serve(handler) {
  return new Promise(resolve => {
    const server = http.createServer(async (req, res) => { let b = ''; for await (const c of req) b += c; handler(req, res, b); });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}
const scanner = () => new SecurityScanner({ profile: 'deep', context: { callerMayRunDestructiveScans: true }, scope: {
  enabled: true, allowedDomains: ['127.0.0.1', 'localhost'], allowedApiDomains: ['127.0.0.1', 'localhost'],
  allowActiveTesting: true, allowDestructiveTesting: true, authorizationNote: 'A local server started by this test.' } });
const actor = { label: 'clerk', cookie: 'sid=ok' };
async function run(flawed) {
  const lab = await serve(documentsApp({ flawed }));
  // Given the page only, as the worker offers it: the form's own action is where files go.
  try { return await checkActiveContentUpload(scanner(), { baseUrl: lab.base, path: null, witnessPath: '/documents', actor }); }
  finally { lab.server.close(); }
}

test('the flawed documents screen: test file and macro type accepted, SVG and HTML served inline from its own origin', async () => {
  const r = await run(true);
  assert.deepEqual(r.findings.map(f => f.category).sort(), ['MalwareNotScanned', 'StoredXSS', 'StoredXSS', 'UnrestrictedFileUpload']);
  assert.ok(r.findings.filter(f => f.category === 'StoredXSS').every(f => f.cwe === 'CWE-79' && /served inline/.test(f.title)));
});

test('the twin that refuses them reports nothing, and says each was refused', async () => {
  const r = await run(false);
  assert.deepEqual(r.findings, []);
  assert.equal(r.ok, true);
  assert.equal((r.detail.match(/refused/g) ?? []).length, 4, r.detail);
});

test('keeping SVG and HTML but serving them as attachments is not stored scripting, and is said so', async () => {
  const lab = await serve(documentsApp({ flawed: true, attachment: true }));
  try {
    const r = await checkActiveContentUpload(scanner(), { baseUrl: lab.base, path: '/documents/upload', witnessPath: '/documents', actor });
    assert.deepEqual(r.findings.map(f => f.category).sort(), ['MalwareNotScanned', 'UnrestrictedFileUpload']);
    assert.equal((r.notes.join(' ').match(/as an attachment/g) ?? []).length, 2, r.notes.join(' | '));
  } finally { lab.server.close(); }
});

test('served inline from a separate origin is the right design, and is said so', async () => {
  // The same server, reached as localhost rather than 127.0.0.1: a different origin to a browser.
  const lab = await serve(documentsApp({ flawed: true, attachment: false, uploadsOrigin: req => `http://localhost:${req.socket.localPort}` }));
  try {
    const r = await checkActiveContentUpload(scanner(), { baseUrl: lab.base, path: '/documents/upload', witnessPath: '/documents', actor });
    assert.deepEqual(r.findings.filter(f => f.category === 'StoredXSS'), []);
    assert.equal((r.notes.join(' ').match(/from another origin/g) ?? []).length, 2, r.notes.join(' | '));
  } finally { lab.server.close(); }
});

test('served inline as plain text is not rendered, so not stored scripting', async () => {
  const lab = await serve(documentsApp({ flawed: true, attachment: false, plainText: true }));
  try {
    const r = await checkActiveContentUpload(scanner(), { baseUrl: lab.base, path: '/documents/upload', witnessPath: '/documents', actor });
    assert.deepEqual(r.findings.filter(f => f.category === 'StoredXSS'), []);
    assert.equal((r.notes.join(' ').match(/as text\/plain/g) ?? []).length, 2, r.notes.join(' | '));
  } finally { lab.server.close(); }
});

test('the form reader takes the file field and the hidden fields of the form posting to the path', () => {
  const form = readUploadForm('<form action="/a"><input type=file name=x></form><form action="/documents/upload" method=post><input type="hidden" name="_token" value="abc"><input type="file" name="doc"></form>',
    '/documents/upload', 'http://app.test');
  assert.deepEqual(form, { field: 'doc', hidden: { _token: 'abc' }, method: 'POST', action: '/documents/upload' });
  assert.equal(readUploadForm('<form action="upload" method=post><input type=file name=f></form>', null, 'http://app.test', '/documents/').action,
    '/documents/upload', 'given only the page, the form\'s own action, resolved against the page');
  assert.equal(EICAR.length, 68);
});

test('no page carrying the form is unanswerable, not clean', async () => {
  const r = await checkActiveContentUpload(scanner(), { baseUrl: 'http://127.0.0.1:9', path: '/documents/upload', witnessPath: null, actor });
  assert.equal(r.inconclusive, true);
});
