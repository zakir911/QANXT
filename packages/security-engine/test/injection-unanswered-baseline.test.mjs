import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import {
  checkCommandInjection, checkLdapXpathInjection, checkTemplateInjection, checkPathTraversal, unansweredBaseline
} from '../src/checks-injection.mjs';

/**
 * Defect 229. Every lab answered 404 at `/search`, and command, LDAP/XPath and template
 * injection each called the parameter clean. A probe that reaches nothing proves nothing.
 */
function server(handler) {
  const s = http.createServer((req, res) => {
    const q = new URL(req.url, 'http://x').searchParams.get('q') ?? '';
    const [status, body] = handler(q);
    res.writeHead(status, { 'content-type': 'text/html' }); res.end(body);
  });
  return new Promise(r => s.listen(0, '127.0.0.1', () => r(s)));
}

async function run(check, handler, extra = {}) {
  const s = await server(handler);
  const scanner = new SecurityScanner({ profile: 'standard', scope: {
    enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
    allowActiveTesting: true, allowDestructiveTesting: false, authorizationNote: 'A local server started by this test.' } });
  try { return await check(scanner, { baseUrl: `http://127.0.0.1:${s.address().port}`, path: '/search', parameter: 'q', ...extra }); }
  finally { s.close(); }
}

const CHECKS = [
  ['command', checkCommandInjection],
  ['ldap/xpath', checkLdapXpathInjection],
  ['template', checkTemplateInjection]
];

for (const [name, check] of CHECKS) {
  test(`${name}: an address that answers 404 is not testable, not clean`, async () => {
    const result = await run(check, () => [404, '<h1>Not found</h1>']);
    assert.equal(result.inconclusive, true);
    assert.notEqual(result.ok, true);
    assert.match(result.reason, /404: there is nothing at that address/);
  });

  test(`${name}: a plain value refused to this caller is not testable, not clean`, async () => {
    const result = await run(check, () => [403, '<h1>Forbidden</h1>']);
    assert.equal(result.inconclusive, true);
    assert.match(result.reason, /refused \(403\)/);
  });

  test(`${name}: a client-rendered shell served at every address is not testable, not clean`, async () => {
    const shell = '<!doctype html><div id="root"></div><script src="/app.js"></script>';
    const result = await run(check, () => [200, shell]);
    assert.equal(result.inconclusive, true);
    assert.match(result.reason, /catch-all/);
  });

  test(`${name}: a search page that ignores the value but differs from a missing address is still clean`, async () => {
    const s = http.createServer((req, res) => {
      const known = req.url.startsWith('/search');
      res.writeHead(known ? 200 : 404, { 'content-type': 'text/html' });
      res.end(known ? '<p>Search is temporarily limited to exact names.</p>' : 'not found');
    });
    await new Promise(r => s.listen(0, '127.0.0.1', r));
    const scanner = new SecurityScanner({ profile: 'standard', scope: {
      enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
      allowActiveTesting: true, allowDestructiveTesting: false, authorizationNote: 'A local server started by this test.' } });
    try {
      const result = await check(scanner, { baseUrl: `http://127.0.0.1:${s.address().port}`, path: '/search', parameter: 'q' });
      assert.equal(result.ok, true);
    } finally { s.close(); }
  });

  test(`${name}: a real route whose page matches the site's 404 page is not mistaken for a catch-all`, async () => {
    const page = '<main>Nothing to show yet.</main>';
    const s = http.createServer((req, res) => {
      res.writeHead(req.url.startsWith('/search') ? 200 : 404, { 'content-type': 'text/html' }); res.end(page);
    });
    await new Promise(r => s.listen(0, '127.0.0.1', r));
    const scanner = new SecurityScanner({ profile: 'standard', scope: {
      enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
      allowActiveTesting: true, allowDestructiveTesting: false, authorizationNote: 'A local server started by this test.' } });
    try {
      const result = await check(scanner, { baseUrl: `http://127.0.0.1:${s.address().port}`, path: '/search', parameter: 'q' });
      assert.equal(result.ok, true);
    } finally { s.close(); }
  });

  test(`${name}: a working search that handles the value safely is still clean (paired control)`, async () => {
    const result = await run(check, q => [200, `<p>0 results for ${q.replace(/[<>&'"]/g, '')}</p>`]);
    assert.equal(result.ok, true);
    assert.equal(result.inconclusive, undefined);
  });
}

test('405 and 410 are read as nothing there; 0 as no response; 200 and 500 as answers', () => {
  assert.match(unansweredBaseline({ status: 405 }), /405: there is nothing/);
  assert.match(unansweredBaseline({ status: 410 }), /410: there is nothing/);
  assert.match(unansweredBaseline({ status: 401 }), /refused \(401\)/);
  assert.match(unansweredBaseline({ status: 0 }), /no response/);
  assert.match(unansweredBaseline({}), /no response/);
  assert.equal(unansweredBaseline({ status: 200 }), null);
  assert.equal(unansweredBaseline({ status: 500 }), null);
  assert.equal(unansweredBaseline({ status: 400 }), null);
});

test('a signature is still a finding when the plain value was answered 404', async () => {
  // A route that 404s on an unknown name yet passes it to a shell first.
  const result = await run(checkCommandInjection,
    q => q.includes(';') ? [500, 'sh: 1: Syntax error: end of file unexpected'] : [404, 'no such host']);
  assert.deepEqual(result.findings.map(f => f.cwe), ['CWE-78']);
});

test('path traversal is not asked this: a file reader 404s on a file that does not exist', async () => {
  const result = await run(checkPathTraversal,
    q => q.includes('passwd') ? [200, 'root:x:0:0:root:/root:/bin/bash\n'] : [404, 'no such file'],
    { parameter: 'q' });
  assert.deepEqual(result.findings.map(f => f.category), ['PathTraversal']);
});
