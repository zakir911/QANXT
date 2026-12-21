import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCleartextCredentials, passwordFormsSubmittedInClear, isLoopback } from '../src/checks-passive.mjs';

const FORM = (action = '') => `<form method="post"${action ? ` action="${action}"` : ''}><input name="u"><input type="password" name="p"></form>`;
const serve = (html, status = 200) => ({ async request() { return { allowed: true, status, responseText: html, responseHeaders: {} }; } });

test('a sign-in page served over HTTP is reported', async () => {
  const result = await checkCleartextCredentials(serve(FORM()), 'http://staging.example.com/login');
  assert.equal(result.findings.length, 1);
  const [f] = result.findings;
  assert.equal(f.cwe, 'CWE-319');
  assert.equal(f.parameter, 'http://staging.example.com/login');
  assert.match(f.description, /itself served over plain HTTP/);
});

test('an HTTPS page posting to HTTP is reported as the downgrade it is', async () => {
  const result = await checkCleartextCredentials(serve(FORM('http://auth.example.com/session')), 'https://www.example.com/login');
  assert.equal(result.findings.length, 1);
  assert.match(result.findings[0].title, /on an HTTPS page submits over plain HTTP/);
});

test('an HTTPS page posting to itself is fine', async () => {
  const result = await checkCleartextCredentials(serve(FORM('/session')), 'https://www.example.com/login');
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
});

test('an HTTP page whose form posts to HTTPS is fine for this question', async () => {
  assert.deepEqual(passwordFormsSubmittedInClear(FORM('https://auth.example.com/s'), 'http://www.example.com/login'), []);
});

test('this machine is exempt, which is why the lab targets report nothing', async () => {
  for (const url of ['http://127.0.0.1:4900/sign-in', 'http://localhost:3000/login', 'http://app.localhost/login']) {
    const result = await checkCleartextCredentials(serve(FORM()), url);
    assert.deepEqual(result.findings, [], url);
  }
  assert.equal(isLoopback('[::1]'), true);
  assert.equal(isLoopback('127example.com'), false);
});

test('a form with no password field is not read', async () => {
  assert.deepEqual(passwordFormsSubmittedInClear('<form><input name="q"></form>', 'http://www.example.com/search'), []);
});

test('a page with no password field is not evaluated', async () => {
  const result = await checkCleartextCredentials(serve('<p>hello</p>'), 'http://www.example.com/');
  assert.equal(result.inconclusive, true);
});

test('an error page carrying a sign-in form is not evaluated', async () => {
  const result = await checkCleartextCredentials(serve(FORM(), 401), 'http://www.example.com/login');
  assert.equal(result.inconclusive, true);
  assert.deepEqual(result.findings, []);
});

// WSTG-CRYP-03: active content an HTTPS page pulls in over plain HTTP.
import { mixedActiveContent } from '../src/checks-passive.mjs';

test('an HTTPS page loading a script over HTTP is reported, with the address', async () => {
  const result = await checkCleartextCredentials(
    serve('<html><script src="http://cdn.example.net/lib.js"></script></html>'), 'https://www.example.com/home');
  assert.deepEqual(result.findings.map(f => [f.category, f.cwe, f.parameter]),
    [['MixedContent', 'CWE-319', 'http://cdn.example.net/lib.js']]);
  assert.match(result.findings[0].title, /loads a script over plain HTTP/);
});

test('frames, stylesheets, plugins and a plain form are each read', () => {
  const html = `<iframe src="http://a.example.net/f"></iframe><frame src='http://b.example.net/f'>
    <link href="http://c.example.net/s.css" rel="stylesheet"><link rel="icon" href="http://d.example.net/i.ico">
    <object data="http://e.example.net/o.swf"></object><embed src="http://f.example.net/e">
    <form action="http://g.example.net/search"><input name="q"></form>
    <img src="http://h.example.net/p.png"><script src="https://i.example.net/ok.js"></script>`;
  assert.deepEqual(mixedActiveContent(html, 'https://www.example.com/').map(m => m.kind),
    ['iframe', 'iframe', 'embed', 'object', 'stylesheet', 'form']);
});

test('the same address loaded twice is one finding', () => {
  const html = '<script src="http://x.example.net/a.js"></script><script src="http://x.example.net/a.js"></script>';
  assert.equal(mixedActiveContent(html, 'https://www.example.com/').length, 1);
});

test('an HTTP page has no mixed content: it is all in clear, and that is a different question', () => {
  assert.deepEqual(mixedActiveContent('<script src="http://x.example.net/a.js"></script>', 'http://www.example.com/'), []);
});

test('a script on this machine is exempt, and a relative script on an HTTPS page is HTTPS', () => {
  assert.deepEqual(mixedActiveContent('<script src="http://127.0.0.1:9000/a.js"></script><script src="/b.js"></script>',
    'https://www.example.com/'), []);
});

test('a password form posting to HTTP from an HTTPS page is one finding, not two', async () => {
  const result = await checkCleartextCredentials(serve(FORM('http://auth.example.com/session')), 'https://www.example.com/login');
  assert.deepEqual(result.findings.map(f => f.category), ['CleartextCredentials']);
});

test('a clean HTTPS page with no password field is a pass, and an HTTP one stays not evaluated', async () => {
  const clean = await checkCleartextCredentials(serve('<script src="/app.js"></script>'), 'https://www.example.com/home');
  assert.equal(clean.ok, true);
  const http = await checkCleartextCredentials(serve('<p>hi</p>'), 'http://www.example.com/home');
  assert.equal(http.inconclusive, true);
});

test('a refused HTTPS page is not evaluated, whatever its body', async () => {
  const result = await checkCleartextCredentials(serve('<script src="http://x.example.net/a.js"></script>', 403),
    'https://www.example.com/home');
  assert.deepEqual(result.findings, []);
  assert.equal(result.inconclusive, true);
});

test('mixed content beside a password form that is fine is still reported', async () => {
  const result = await checkCleartextCredentials(serve(`${FORM('/session')}<script src="http://x.example.net/a.js"></script>`),
    'https://www.example.com/login');
  assert.deepEqual(result.findings.map(f => f.category), ['MixedContent']);
});

test('mixed content beside a password form posting in clear is two facts, both reported', async () => {
  const result = await checkCleartextCredentials(
    serve(`${FORM('http://auth.example.com/session')}<script src="http://x.example.net/a.js"></script>`),
    'https://www.example.com/login');
  assert.deepEqual(result.findings.map(f => f.category).sort(), ['CleartextCredentials', 'MixedContent']);
});
