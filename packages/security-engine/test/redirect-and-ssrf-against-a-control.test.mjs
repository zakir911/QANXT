import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkOpenRedirect, checkSsrf } from '../src/checks-request.mjs';
import { withQuery } from '../src/target-url.mjs';

/**
 * Defect 240. Freight reported SSRF on `/api/view?path=` and on the sign-in page's `next`, and an
 * open redirect on `/api/view`, and all three were false. The probe went to
 * `/api/view?path={v}?path=<value>`; a sign-in wall's 302 to `/auth/sign-in?next=<the probe>` was
 * read as a redirect to the probe's host; and SSRF called every answer but 400 or 403 an accepted
 * destination, so a page that renders whatever `next` holds was a fetch.
 */
const app = (answer) => {
  const sent = [];
  return {
    sent,
    async request({ url }) {
      sent.push(url);
      const value = new URL(url).searchParams;
      return { allowed: true, url, ...answer(value, url) };
    }
  };
};
const text = (status, body, headers = {}) => ({ status, responseText: body, responseBody: body, responseHeaders: headers });

test('a probe sets the parameter on the query the address already carries', () => {
  assert.equal(withQuery('http://a.test', 'http://a.test/api/view?path={v}', 'path', 'http://x/'),
    'http://a.test/api/view?path=http%3A%2F%2Fx%2F');
  assert.equal(withQuery('http://a.test', '/search?q={v}&page=2', 'q', 'a b'), 'http://a.test/search?page=2&q=a%20b');
  assert.equal(withQuery('http://a.test', '/search?q=%7Bv%7D&sort={v}', 'q', '1'), 'http://a.test/search?sort=&q=1');
  assert.equal(withQuery('http://a.test', '/redirect', 'next', '/x'), 'http://a.test/redirect?next=%2Fx');
});

test('the SSRF probe reaches a templated query as the value, not after the placeholder', async () => {
  const s = app(() => text(400, '{"error":"no"}'));
  await checkSsrf(s, { baseUrl: 'http://a.test', path: 'http://a.test/api/view?path={v}', parameter: 'path' });
  for (const url of s.sent) {
    assert.doesNotMatch(url, /\{v\}|%7Bv%7D/i, url);
    assert.equal(new URL(url).searchParams.getAll('path').length, 1, url);
  }
});

test('a sign-in wall redirecting to itself with the probe in next is not an open redirect', async () => {
  const s = app((q, url) => text(302, '', { location: `/auth/sign-in?next=${encodeURIComponent(new URL(url).pathname + new URL(url).search)}` }));
  const result = await checkOpenRedirect(s, { baseUrl: 'http://a.test', path: '/api/view', parameter: 'path' });
  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
});

test('a Location on the probe host is an open redirect, absolute or scheme-relative', async () => {
  for (const shape of [v => v, v => v.replace(/^https:/, '')]) {
    const s = app(q => text(302, '', { location: shape(q.get('next')) }));
    const result = await checkOpenRedirect(s, { baseUrl: 'http://a.test', path: '/redirect' });
    assert.equal(result.findings.length, 1, shape.toString());
  }
});

test('a page that renders whatever the parameter holds is not SSRF', async () => {
  const s = app(q => text(200, `<form><input type="hidden" name="next" value="${(q.get('next') ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"><input name="password"></form>`));
  const result = await checkSsrf(s, { baseUrl: 'http://a.test', path: '/auth/sign-in', parameter: 'next' });
  assert.equal(result.findings.length, 0);
  assert.match(result.detail, /answered exactly as a value that is not an address/);
});

test('an endpoint behind a sign-in wall answering every value the same way is not SSRF', async () => {
  const s = app(() => text(302, '', { location: '/auth/sign-in' }));
  const result = await checkSsrf(s, { baseUrl: 'http://a.test', path: '/api/view', parameter: 'path' });
  assert.equal(result.findings.length, 0);
});

test('an endpoint that refuses a word and attempts an address is SSRF', async () => {
  const s = app(q => {
    const v = q.get('url');
    try { const u = new URL(v); return text(502, JSON.stringify({ error: 'fetch_failed', message: `connect ECONNREFUSED ${u.hostname}` })); }
    catch { return text(400, JSON.stringify({ error: 'invalid_url', url: v })); }
  });
  const result = await checkSsrf(s, { baseUrl: 'http://a.test', path: '/api/fetch', parameter: 'url' });
  assert.equal(result.findings.length, 1);
  assert.match(result.findings[0].description, /not an address was answered 400/);
});

test('an endpoint that refuses every destination is not SSRF', async () => {
  const s = app(q => text(400, JSON.stringify({ error: 'url_not_allowed', url: q.get('url') })));
  const result = await checkSsrf(s, { baseUrl: 'http://a.test', path: '/api/fetch', parameter: 'url' });
  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
});

test('a word refused as malformed and an address refused as forbidden is still a refusal', async () => {
  const s = app(q => {
    const v = q.get('url');
    try { new URL(v); return text(403, JSON.stringify({ error: 'destination_not_allowed' })); }
    catch { return text(400, JSON.stringify({ error: 'invalid_url' })); }
  });
  const result = await checkSsrf(s, { baseUrl: 'http://a.test', path: '/api/fetch', parameter: 'url' });
  assert.equal(result.findings.length, 0);
});
