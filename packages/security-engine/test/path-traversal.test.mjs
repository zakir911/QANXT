import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPathTraversal, FILE_PARAMETER } from '../src/checks-injection.mjs';

/**
 * Path traversal is a finding only when the file comes back. The paired cases are the ones that
 * would fool a status check: an application that answers every value with its own page, and one
 * that strips '../' once and is beaten by '....//'.
 */
const PASSWD = 'root:x:0:0:root:/root:/bin/bash\ndaemon:x:1:1:daemon:/usr/sbin:/usr/sbin/nologin\n';
const page = text => ({ allowed: true, status: 200, responseText: text, responseHeaders: { 'content-type': 'text/plain' } });

/** A document reader: `serve(value)` decides what the application returns for one value. */
const reader = serve => {
  const asked = [];
  return {
    asked,
    async request({ url }) {
      const value = decodeURIComponent(new URL(url).searchParams.get('file') ?? '');
      asked.push(value);
      return page(serve(value));
    }
  };
};
const ask = scanner => checkPathTraversal(scanner, { baseUrl: 'http://docs.test', path: '/download', parameter: 'file' });

test('a reader that joins the value to its folder hands back /etc/passwd, and it is reported', async () => {
  const result = await ask(reader(v => (v.includes('etc/passwd') ? PASSWD : 'No such document')));
  assert.equal(result.findings.length, 1);
  const [f] = result.findings;
  assert.equal(f.cwe, 'CWE-22');
  assert.equal(f.parameter, 'file');
  assert.match(f.description, /returned the contents of \/etc\/passwd/);
});

test('a reader that strips ../ once is beaten by ....// and reported', async () => {
  const result = await ask(reader(v => {
    const stripped = v.replaceAll('../', '');
    return stripped.includes('../') && stripped.endsWith('etc/passwd') ? PASSWD : 'No such document';
  }));
  assert.equal(result.findings.length, 1);
});

test('a Windows server handing back win.ini is reported', async () => {
  const result = await ask(reader(v => (v.endsWith('win.ini') ? '; for 16-bit app support\n[fonts]\n[extensions]\n' : 'Not found')));
  assert.equal(result.findings.length, 1);
  assert.match(result.findings[0].description, /win\.ini/);
});

test('an application answering every value with its own page is not a finding', async () => {
  const result = await ask(reader(() => '<h1>Documents</h1><p>Choose a document.</p>'));
  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
});

test('a page that already shows the signature is inconclusive, not a finding', async () => {
  // A security training page quoting /etc/passwd for every value.
  const result = await ask(reader(() => `Example: ${PASSWD}`));
  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
});

test('only parameters that carry a file name are worth probing', () => {
  for (const name of ['file', 'FileName', 'path', 'template', 'download', 'lang']) assert.match(name, FILE_PARAMETER);
  for (const name of ['q', 'search', 'amount', 'profile', 'filed']) assert.doesNotMatch(name, FILE_PARAMETER);
});

test('an application that echoes the requested path in its error is not a finding', async () => {
  // The echo carries "root" and "etc/passwd" and "win.ini", but no file content.
  const result = await ask(reader(v => `Not found: /srv/root/docs/${v}`));
  assert.equal(result.findings.length, 0);
});

test('a refusal that mentions the document root is not a finding', async () => {
  // Only traversal values are refused, so the baseline is clean and the refusal text is what is read.
  const result = await ask(reader(v => (v.includes('..') ? 'Refused: that path escapes the document root:/srv' : 'Quarterly report')));
  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
});

test('a target discovered with its parameter as a placeholder is probed in that parameter, not beside it', async () => {
  // Measured on the document-vault lab: `/download?file={v}` was sent `file={v}&file=<probe>`, the
  // application read the first, and the traversal it plants was reported clean.
  const http = await import('node:http');
  const { SecurityScanner } = await import('../src/engine.mjs');
  const seen = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'); seen.push(u.search);
    const file = u.searchParams.get('file') ?? '';
    // A reader that decodes once more only for the lowercase escape the raw probe carries.
    if (process.env.QANXT_ONLY_RAW ? u.search.includes('..%2f..%2f') : file.includes('etc/passwd')) { res.writeHead(200); return res.end('root:x:0:0:root:/root:/bin/bash\n'); }
    res.writeHead(404); res.end('no such document');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const scanner = new SecurityScanner({ profile: 'standard', scope: { enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'], allowActiveTesting: true, authorizationNote: 'A local server started by this test.' } });
    const r = await checkPathTraversal(scanner, { baseUrl: `http://127.0.0.1:${server.address().port}`, path: '/download?file={v}', parameter: 'file' });
    assert.deepEqual(r.findings.map(f => f.category), ['PathTraversal']);
    assert.ok(seen.every(q => !q.includes('{v}') && !q.includes('%7Bv%7D')), 'the placeholder is never sent');
  } finally { server.close(); }
});

test('the probe meant to arrive unencoded still does, in the placeholder\'s parameter', async () => {
  process.env.QANXT_ONLY_RAW = '1';
  try {
    const http = await import('node:http');
    const { SecurityScanner } = await import('../src/engine.mjs');
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://x');
      if (/[?&]file=\.\.%2f\.\.%2f/.test(u.search)) { res.writeHead(200); return res.end('root:x:0:0:root:/root:/bin/bash\n'); }
      res.writeHead(404); res.end('no such document');
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
      const scanner = new SecurityScanner({ profile: 'standard', scope: { enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'], allowActiveTesting: true, authorizationNote: 'A local server started by this test.' } });
      const r = await checkPathTraversal(scanner, { baseUrl: `http://127.0.0.1:${server.address().port}`, path: '/download?file={v}', parameter: 'file' });
      assert.deepEqual(r.findings.map(f => f.category), ['PathTraversal']);
    } finally { server.close(); }
  } finally { delete process.env.QANXT_ONLY_RAW; }
});
