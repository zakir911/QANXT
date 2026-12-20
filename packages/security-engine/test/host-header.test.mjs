import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkHostHeaderInjection, addressesNaming, FORGED_HOST } from '../src/checks-request.mjs';

/**
 * An address built from the forged host is the finding; the header printed back as text is not,
 * and neither is a page that already names the host before anything is forged.
 */
const app = (render) => {
  const sent = [];
  return {
    sent,
    async request({ url, headers = {} }) {
      sent.push({ url, headers });
      const host = headers['x-forwarded-host'] ?? 'app.test';
      return { allowed: true, ...render(host) };
    }
  };
};
const ask = (s, over = {}) => checkHostHeaderInjection(s, { baseUrl: 'http://app.test', path: '/login', ...over });

test('a redirect built on the forwarded host is reported', async () => {
  const result = await ask(app(host => ({ status: 302, responseHeaders: { location: `http://${host}/sign-in?next=%2F` }, responseText: '' })));
  assert.equal(result.findings.length, 1);
  const [f] = result.findings;
  assert.equal(f.parameter, 'X-Forwarded-Host');
  assert.match(f.description, /Location: http:\/\/qanxt-host-probe\.invalid\/sign-in/);
  assert.equal(f.severityFactors.impact, 'serious');
});

test('a canonical link built on the forwarded host is reported, at lower impact', async () => {
  const result = await ask(app(host => ({ status: 200, responseHeaders: {},
    responseText: `<link rel="canonical" href="https://${host}/login"><h1>Sign in</h1>` })));
  assert.equal(result.findings.length, 1);
  assert.match(result.findings[0].description, /href="https:\/\/qanxt-host-probe\.invalid\/login"/);
  assert.equal(result.findings[0].severityFactors.impact, 'limited');
});

test('the header printed back as text is not a finding', async () => {
  const result = await ask(app(host => ({ status: 200, responseHeaders: {},
    responseText: `<p>Request received for ${host}</p><a href="/help">Help</a>` })));
  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
  assert.match(result.detail, /printed back as text/);
});

test('an application that ignores the header is not a finding', async () => {
  const result = await ask(app(() => ({ status: 302, responseHeaders: { location: 'http://app.test/sign-in' }, responseText: '' })));
  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
});

test('a page that names the host before anything is forged is inconclusive', async () => {
  const result = await ask(app(() => ({ status: 200, responseHeaders: {},
    responseText: `<a href="https://${FORGED_HOST}/docs">Docs</a>` })));
  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
});

test('only the second request carries the forged header, and both carry the session', async () => {
  const s = app(() => ({ status: 200, responseHeaders: {}, responseText: '' }));
  await ask(s, { actor: { label: 'ana', headers: { cookie: 'sid=a' } } });
  assert.equal(s.sent.length, 2);
  assert.equal(s.sent[0].headers['x-forwarded-host'], undefined);
  assert.equal(s.sent[1].headers['x-forwarded-host'], FORGED_HOST);
  assert.ok(s.sent.every(r => r.headers.cookie === 'sid=a'));
});

test('a host that merely contains the forged one is not it', () => {
  const r = { responseHeaders: { location: `http://${FORGED_HOST}.attacker.test/` }, responseText: `<a href="//x${FORGED_HOST}/">` };
  assert.deepEqual(addressesNaming(r, FORGED_HOST), []);
  assert.equal(addressesNaming({ responseHeaders: { location: `//${FORGED_HOST}:8080/x` } }, FORGED_HOST).length, 1);
  // In running text too: a longer host is a different host.
  assert.deepEqual(addressesNaming({ responseText: `see https://${FORGED_HOST}.attacker.test/x` }, FORGED_HOST), []);
  assert.equal(addressesNaming({ responseText: `see https://${FORGED_HOST}/reset?t=1 now` }, FORGED_HOST).length, 1);
});
