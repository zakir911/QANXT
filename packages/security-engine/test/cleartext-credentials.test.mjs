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
