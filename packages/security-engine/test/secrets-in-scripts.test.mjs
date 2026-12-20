import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkSensitiveData, sameSiteScripts } from '../src/checks-passive.mjs';

/**
 * Credentials written into front-end code: the page is clean, the bundle it loads is not. And the
 * shapes library code carries that must never read as one.
 */
// Built from parts so this file is not itself a secret-shaped string to any scanner reading it.
const AWS = 'AKIA' + 'Q3EGVP7LZ4XMN2TB';
const GITHUB = 'ghp_' + 'a'.repeat(20) + 'B'.repeat(16);
const PEM_BODY = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7' + 'x'.repeat(40);

function application(scripts, { page, shell = false } = {}) {
  const served = [];
  const server = http.createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    served.push(path);
    if (path === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(page ?? `<html><body><h1>Shop</h1>${Object.keys(scripts).map(s => `<script src="${s}"></script>`).join('')}</body></html>`);
    }
    if (shell) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<!doctype html><div id="root"></div>'); }
    if (scripts[path] !== undefined) { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(scripts[path]); }
    res.writeHead(404); res.end();
  });
  return { server, served };
}

async function run(app) {
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const scanner = new SecurityScanner({ profile: 'standard', scope: {
    enabled: true, allowedDomains: ['127.0.0.1'], allowActiveTesting: false, allowDestructiveTesting: false,
    authorizationNote: 'A local server started by this test.' } });
  try { return await checkSensitiveData(scanner, `http://127.0.0.1:${app.server.address().port}/`, 'passive.sensitive-data'); }
  finally { app.server.close(); }
}
const secrets = result => result.findings.filter(f => f.category === 'HardcodedCredential');

test('an AWS key in the bundle a clean page loads is reported against the script', async () => {
  const result = await run(application({ '/static/app.js': `const cfg={region:"eu-west-2",accessKeyId:"${AWS}"};` }));
  const [f, ...rest] = secrets(result);
  assert.equal(rest.length, 0);
  assert.equal(f.endpoint, '/static/app.js');
  assert.equal(f.cwe, 'CWE-798');
  assert.match(f.title, /AWS access key/);
  assert.match(f.description, /loaded by \//);
  assert.equal(f.subject, 'script-secret:AWS access key:/static/app.js');
  assert.doesNotMatch(JSON.stringify(f.description), new RegExp(AWS));
  assert.ok(result.observations.some(o => o.script === '/static/app.js' && o.read === true),
    'a script read is recorded, so read-and-clean is not confused with never read');
});

test('a GitHub token and a private key with its body are each reported', async () => {
  const result = await run(application({
    '/a.js': `fetch(u,{headers:{authorization:"token ${GITHUB}"}})`,
    '/b.js': `const k="-----BEGIN PRIVATE KEY-----\\n${PEM_BODY}\\n-----END PRIVATE KEY-----";`
  }));
  assert.deepEqual(secrets(result).map(f => f.title.match(/A (.+) is written/)[1]).sort(), ['GitHub token', 'private key']);
});

test('what library code carries reads as nothing', async () => {
  const result = await run(application({ '/vendor.js': [
    'var PEM_HEADER="-----BEGIN PRIVATE KEY-----";',          // a parser's constant, no body
    'var EX="http://user:pass@host.example";',                 // a URL library's documentation
    'var anon="eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.c2lnbmF0dXJlLXZhbHVl";', // a public client key
    'function sk_initialiseComponentRegistry(){}'              // an identifier
  ].join('\n') }));
  assert.deepEqual(secrets(result), []);
});

test("AWS's own documentation key is not a leak", async () => {
  const result = await run(application({ '/app.js': 'accessKeyId:"AKIAIOSFODNN7EXAMPLE"' }));
  assert.deepEqual(secrets(result), []);
});

test('a script from another site is not read, and an HTML shell at a script address is not a script', async () => {
  const third = await run(application({}, { page: '<html><script src="https://cdn.other.test/x.js"></script></html>' }));
  assert.deepEqual(secrets(third), []);
  const app = application({ '/app.js': `"${AWS}"` }, { shell: true });
  const result = await run(app);
  assert.deepEqual(secrets(result), []);
  assert.ok(result.observations.some(o => o.html === true));
});

test('no more than five scripts are read from one page', async () => {
  const scripts = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`/s${i}.js`, i === 7 ? `"${AWS}"` : '1']));
  const app = application(scripts);
  const result = await run(app);
  assert.equal(app.served.filter(p => p.endsWith('.js')).length, 5);
  assert.deepEqual(secrets(result), []);
});

test('sameSiteScripts reads src in every quoting, resolves relative paths and drops duplicates', () => {
  const html = `<script src="/a.js"></script><script src='b.js?v=2'></script><script defer src=/c.js></script>`
    + `<script src="/a.js"></script><script src="https://cdn.other.test/x.js"></script><script>inline()</script>`;
  assert.deepEqual(sameSiteScripts(html, 'http://app.test/shop/'),
    ['http://app.test/a.js', 'http://app.test/shop/b.js', 'http://app.test/c.js']);
});

test('an AWS key in the page itself is reported by the page patterns', async () => {
  const result = await run(application({}, { page: `<html><p>key: ${AWS}</p></html>` }));
  assert.ok(result.findings.some(f => /AWS access key appears in the response/.test(f.title)));
});
