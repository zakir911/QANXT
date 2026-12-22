import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';
import { checkSerialisedObjects, checkStorageListing, serialisedFormat, storageBucketsIn } from '../src/checks-passive.mjs';

function serve(handler) {
  return new Promise(resolve => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}
const scanner = (domains = ['127.0.0.1']) => new SecurityScanner({ profile: 'standard', scope: {
  enabled: true, allowedDomains: domains, allowedApiDomains: domains, authorizationNote: 'A local server started by this test.' } });
async function withServer(handler, fn) { const lab = await serve(handler); try { return await fn(lab); } finally { lab.server.close(); } }

const java = Buffer.from([0xac, 0xed, 0x00, 0x05, 0x73, 0x72, 0x00, 0x10]).toString('base64');
const dotnet = Buffer.from([0x00, 0x01, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0x01]).toString('base64');
const pickle = Buffer.from([0x80, 0x04, 0x95, 0x10, 0x00, 0x7d, 0x94, 0x2e]).toString('base64');
const marshal = Buffer.from([0x04, 0x08, 0x7b, 0x06, 0x49, 0x22, 0x06, 0x61]).toString('base64');

test('each format is recognised by its own header, and ordinary tokens are not', () => {
  assert.equal(serialisedFormat(java), 'Java');
  assert.equal(serialisedFormat(dotnet), '.NET BinaryFormatter');
  assert.equal(serialisedFormat(pickle), 'Python pickle');
  assert.equal(serialisedFormat(`${marshal}--0123abcd`), 'Ruby Marshal');
  assert.equal(serialisedFormat(encodeURIComponent('O:4:"User":1:{s:4:"role";s:5:"admin";}')), 'PHP');
  assert.equal(serialisedFormat(Buffer.from('O:4:"User":1:{s:1:"a";i:1;}').toString('base64')), 'PHP');
  for (const ordinary of ['abc123', 'eyJhbGciOiJub25lIn0', 'gAJhbmRvbXRva2VudmFsdWU', 'BAhyYW5kb20', 'a:b', '0123456789abcdef0123456789abcdef']) {
    assert.equal(serialisedFormat(ordinary), null, ordinary);
  }
});

test('a page that puts a Java object in a cookie and a PHP object in a hidden field is reported for both', () => withServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': [`state=${java}; Path=/`, 'theme=dark; Path=/'] });
  res.end(`<form><input type="hidden" name="cart" value="${'O:4:"Cart":1:{s:5:"items";a:0:{}}'.replace(/"/g, '&quot;')}">
    <input type="hidden" name="__VIEWSTATE" value="${dotnet}"></form><a href="/next?page=2">Next</a>`);
}, async ({ base }) => {
  const result = await checkSerialisedObjects(scanner(), `${base}/`);
  assert.deepEqual(result.findings.map(f => f.subject).sort(), ['serialised:the cookie state', 'serialised:the form field cart']);
  assert.equal(result.findings[0].cwe, 'CWE-502');
  assert.match(result.findings[0].description, /was not tested: no altered value was sent/);
}));

test('the twin keeping state on the server passes', () => withServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': ['sid=8f3a9c2e7b1d4f60a5e2c9b7d3f1a6e4; Path=/; HttpOnly'] });
  res.end('<form><input type="hidden" name="cartId" value="c-1042"></form><a href="/next?page=2&amp;sort=date">Next</a>'
    + `<a href="https://partner.example/track?d=${encodeURIComponent(java)}">Partner</a>`);
}, async ({ base }) => {
  const result = await checkSerialisedObjects(scanner(), `${base}/`);
  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
}));

test('bucket addresses of the three providers are read from a page', () => {
  const found = storageBucketsIn(`<img src="https://acme-uploads.s3.eu-west-2.amazonaws.com/a.png">
    <a href="https://storage.googleapis.com/acme-exports/x.csv">x</a><img src="https://acmeprod.blob.core.windows.net/media/b.png">`);
  assert.deepEqual(found.map(b => b.kind), ['s3', 'gcs', 'azure']);
  assert.equal(found[0].listing, 'https://acme-uploads.s3.amazonaws.com/');
});

test('a bucket that lists its contents is reported, and its private twin is not', () => withServer((req, res) => {
  if (req.url === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<img src="https://open.s3.amazonaws.com/logo.png"><img src="https://shut.s3.amazonaws.com/logo.png">'); return; }
  if (req.url === '/bucket/open/') { res.writeHead(200, { 'content-type': 'application/xml' }); res.end('<ListBucketResult><Contents><Key>exports/customers.csv</Key></Contents></ListBucketResult>'); return; }
  res.writeHead(403, { 'content-type': 'application/xml' }); res.end('<Error><Code>AccessDenied</Code></Error>');
}, async ({ base }) => {
  const rewrite = u => `${base}/bucket/${new URL(u).hostname.split('.')[0]}/`;
  const result = await checkStorageListing(scanner(), `${base}/`, 'T', { rewrite });
  assert.equal(result.findings.length, 1);
  assert.match(result.findings[0].description, /exports\/customers\.csv/);
  assert.match(result.findings[0].subject, /bucket\/open/);
}));

test('a bucket outside the scope is not asked and is never called private', () => withServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' }); res.end('<img src="https://open.s3.amazonaws.com/logo.png">');
}, async ({ base }) => {
  const result = await checkStorageListing(scanner(), `${base}/`);
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /outside the scan's scope/);
}));
