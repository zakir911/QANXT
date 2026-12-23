import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCacheablePrivatePage, checkVersionDisclosure } from '../src/checks-passive.mjs';

const actor = { label: 'ana', headers: { cookie: 'sid=a' } };
/** A page: `mine` answers the account, `stranger` a request with no session. */
const app = ({ mine, stranger }) => {
  const sent = [];
  return { sent, async request(o) {
    sent.push(o);
    return { allowed: true, ...(o.headers?.cookie ? mine : stranger) };
  } };
};
const PRIVATE = { status: 200, responseText: '<h1>Ana\'s statement</h1>', responseHeaders: {} };
const REFUSED = { status: 302, responseText: '', responseHeaders: { location: '/sign-in' } };
const ask = (s, over = {}) => checkCacheablePrivatePage(s, 'http://app.test/statement', { actor, ...over });

test('a private page with no cache directive is reported, once per header', async () => {
  const result = await ask(app({ mine: PRIVATE, stranger: REFUSED }));
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].cwe, 'CWE-525');
  assert.equal(result.findings[0].subject, 'header:cache-control');
  assert.match(result.findings[0].description, /no Cache-Control header/);
});

test('max-age alone still lets a shared cache keep it', async () => {
  const result = await ask(app({ mine: { ...PRIVATE, responseHeaders: { 'cache-control': 'max-age=600' } }, stranger: REFUSED }));
  assert.equal(result.findings.length, 1);
});

test('no-store or private is enough', async () => {
  for (const cc of ['no-store', 'private, max-age=0', 'No-Store']) {
    const result = await ask(app({ mine: { ...PRIVATE, responseHeaders: { 'cache-control': cc } }, stranger: REFUSED }));
    assert.equal(result.findings.length, 0, cc);
    assert.equal(result.ok, true, cc);
  }
});

test('a page served identically with no session is not private, and not this question', async () => {
  const result = await ask(app({ mine: PRIVATE, stranger: PRIVATE }));
  assert.equal(result.findings.length, 0);
  assert.match(result.detail, /served identically/);
});

test('a page the account is not shown is not judged', async () => {
  const result = await ask(app({ mine: REFUSED, stranger: REFUSED }));
  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
});

test('without an account nothing is sent', async () => {
  const s = app({ mine: PRIVATE, stranger: REFUSED });
  const result = await ask(s, { actor: null });
  assert.equal(result.inconclusive, true);
  assert.equal(s.sent.length, 0);
});

const headersOnly = (h) => ({ async request() { return { allowed: true, status: 200, responseHeaders: h, responseText: '' }; } });

test('a version number in Server or X-Powered-By is reported', async () => {
  const result = await checkVersionDisclosure(headersOnly({ server: 'Apache/2.4.49 (Unix)', 'x-powered-by': 'PHP/7.4.3' }), 'http://app.test/');
  const disclosed = result.findings.filter(f => f.category === 'VersionDisclosure');
  assert.deepEqual(disclosed.map(f => f.parameter).sort(), ['server', 'x-powered-by']);
  assert.equal(disclosed[0].cwe, 'CWE-497');
  // Apache 2.4.49 is the release CVE-2021-41773 affects, so the version is matched to it too.
  assert.deepEqual(result.findings.filter(f => f.category === 'KnownVulnerableComponent').map(f => f.subject), ['advisory:CVE-2021-41773']);
});

test('a product name with no version is not reported', async () => {
  const result = await checkVersionDisclosure(headersOnly({ server: 'nginx', 'x-powered-by': 'Express' }), 'http://app.test/');
  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
});
