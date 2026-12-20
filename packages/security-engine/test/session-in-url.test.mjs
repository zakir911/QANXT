import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSessionInUrl, addressesCarryingSession } from '../src/checks-passive.mjs';

const SID = 'a8f3c2d19e7b4f60';
const actor = { label: 'ana', headers: { cookie: `lang=en; sid=${SID}` } };
const serve = (html, status = 200) => ({ sent: 0, async request() { this.sent += 1; return { allowed: true, status, responseText: html, responseHeaders: {} }; } });
const ask = (s, over = {}) => checkSessionInUrl(s, 'http://app.test/account', { actor, ...over });

test('the account\'s own cookie value in a link is reported, and the value is not repeated', async () => {
  const result = await ask(serve(`<a href="/statement?sid=${SID}&page=2">Statement</a>`));
  assert.equal(result.findings.length, 1);
  const [f] = result.findings;
  assert.equal(f.cwe, 'CWE-598');
  assert.equal(f.parameter, 'sid');
  assert.doesNotMatch(f.description, new RegExp(SID));
  assert.match(f.description, /<session>/);
});

test('a jsessionid path parameter is reported whatever its value', async () => {
  const result = await ask(serve('<form action="/save;jsessionid=XYZ123?x=1"></form>'));
  assert.equal(result.findings[0]?.parameter, 'jsessionid');
});

test('an encoded value is still the value', () => {
  // Base64-shaped, so encoding actually changes it: a hex value encodes to itself and would
  // prove nothing.
  const value = 'k9+Zq/8xT2w=Lm4R';
  const found = addressesCarryingSession(`<a href="/x?s=${encodeURIComponent(value)}">x</a>`, [{ name: 'sid', value }]);
  assert.equal(found.length, 1);
});

test('a short cookie value, which could be anything, is not looked for', async () => {
  const result = await ask(serve('<a href="/x?lang=en">x</a>'), { actor: { label: 'ana', headers: { cookie: 'lang=en' } } });
  assert.deepEqual(result.findings, []);
});

test('links without the session are clean', async () => {
  const result = await ask(serve('<a href="/statement?page=2">Statement</a><img src="/logo.png">'));
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
});

test('the value in visible text, not an address, is not this', async () => {
  const result = await ask(serve(`<p>Support code ${SID}</p>`));
  assert.deepEqual(result.findings, []);
});

test('without an account nothing is sent', async () => {
  const s = serve('');
  const result = await ask(s, { actor: null });
  assert.equal(result.inconclusive, true);
  assert.equal(s.sent, 0);
});

test('a page the account is refused is not read', async () => {
  const result = await ask(serve(`<a href="/x?sid=${SID}">x</a>`, 403));
  assert.equal(result.inconclusive, true);
  assert.deepEqual(result.findings, []);
});
