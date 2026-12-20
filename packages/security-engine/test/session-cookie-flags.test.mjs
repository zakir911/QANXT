import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCookies, cookieLifetimeSeconds, broaderDomain } from '../src/checks-passive.mjs';
import { readSignInForm } from '../src/engine.mjs';

/**
 * Which response's cookies the cookie check judges.
 *
 * The check used to read the Set-Cookie headers of a passive GET of the page under test. A
 * page GET is close to the only request that issues no session cookie, so it reported no
 * finding from having looked at the wrong exchange — indistinguishable, to a reader, from a
 * session cookie that is correctly configured.
 *
 * These tests are mostly about the two things that make the difference real: the cookies come
 * from the authentication response, and a form offering a second way to authenticate gets
 * both ways examined. The shape under test is the common one — an ordinary sign-in that sets
 * HttpOnly and a "keep me signed in" branch that assembles its header by hand and loses it.
 */

/** Headers as fetch presents them, which is where getSetCookie() comes from. */
const headers = (...setCookie) => ({ getSetCookie: () => setCookie });

const SIGN_IN_PAGE = `
  <form method="post" action="/auth/sign-in">
    <input type="hidden" name="_csrf" value="t0ken" />
    <input name="username" />
    <input type="password" name="password" />
    <input type="checkbox" name="remember" />
    <button type="submit">Sign in</button>
  </form>`;

const GOOD = 'lab_session=abc; Path=/; HttpOnly; SameSite=Lax';
const NO_HTTPONLY = 'lab_session=abc; Path=/; Max-Age=2592000; SameSite=Lax';

/**
 * A scanner whose sign-in exchanges are scripted per control, which is what the real engine
 * method returns. The page under test answers with no cookies, like most pages.
 */
function stub({ page = headers(), byControl = {}, noForm = false, forgetUrl = false } = {}) {
  const calls = [];
  return {
    calls,
    async request({ url, testId }) {
      calls.push({ url, testId });
      return { allowed: true, status: 200, headers: page, responseBody: '' };
    },
    async signInExchanges(baseUrl, username) {
      calls.push({ signInAs: username });
      if (noForm) return { exchanges: [], form: null };
      return {
        exchanges: Object.entries(byControl).map(([control, setCookie]) => ({
          label: control === 'default' ? 'the form as it stands' : `with "${control}" enabled`,
          control: control === 'default' ? null : control,
          // The engine records the address it used on every exchange, and the finding is
          // addressed from it.
          result: { allowed: true, status: 302, headers: headers(setCookie), responseBody: '',
                    ...(forgetUrl ? {} : { url: 'http://app.test/auth/sign-in' }) }
        })),
        form: { action: '/auth/sign-in', method: 'POST', options: [{ name: 'remember', value: 'on' }] }
      };
    }
  };
}

const run = (scanner, options) => checkCookies(
  scanner, 'http://app.test/dashboard', 'passive.cookies',
  { baseUrl: 'http://app.test', credentials: { username: 'ops.lead', password: 'pw' }, ...options });

test('the remember-me branch losing HttpOnly is a finding', async () => {
  const result = await run(stub({ byControl: { default: GOOD, remember: NO_HTTPONLY } }));

  assert.equal(result.findings.length, 1);
  const finding = result.findings[0];
  assert.equal(finding.category, 'InsecureCookieAttributes');
  assert.equal(finding.cwe, 'CWE-1004');
  assert.match(finding.title, /missing HttpOnly when "remember" is enabled/);
  assert.match(finding.description, /fault in the "remember" branch specifically/);
});

test('the default sign-in path is judged on its own terms', async () => {
  const result = await run(stub({ byControl: { default: NO_HTTPONLY, remember: NO_HTTPONLY } }));

  // Both branches are broken, and they are two fixes in two places, not one finding.
  assert.equal(result.findings.length, 2);
  assert.equal(result.findings.filter(f => /when "remember"/.test(f.title)).length, 1);
});

test('a correctly configured session cookie on every path is a clean result', async () => {
  const result = await run(stub({ byControl: { default: GOOD, remember: GOOD } }));

  assert.deepEqual(result.findings, []);
  assert.notEqual(result.inconclusive, true);
  assert.ok(result.observations.some(o => o.looksLikeSession && o.httpOnly));
});

test('a cookie records which response set it, and never its value', async () => {
  const result = await run(stub({ byControl: { default: GOOD, remember: NO_HTTPONLY } }));

  const seen = result.observations.filter(o => o.looksLikeSession);
  assert.ok(seen.length >= 2);
  assert.ok(seen.every(o => typeof o.setBy === 'string' && o.setBy.length > 0));
  assert.ok(seen.every(o => !JSON.stringify(o).includes('abc')),
    'the cookie value must never be recorded, only its shape');
});

test('no session cookie anywhere is inconclusive, not clean', async () => {
  // The fault this closes: a check that saw nothing returned what a check that saw good
  // cookies returned, so "correct" and "never looked at" read identically.
  const result = await run(stub({ byControl: { default: 'theme=dark; Path=/' } }));

  assert.equal(result.inconclusive, true);
  assert.equal(result.findings.length, 0);
  assert.match(result.reason, /^Not evaluated:/);
  assert.match(result.reason, /signing in was examined/);
});

test('no credentials says so, rather than reporting on a page GET', async () => {
  const result = await checkCookies(
    stub(), 'http://app.test/dashboard', 'passive.cookies', { baseUrl: 'http://app.test' });

  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /no credentials were supplied/);
  assert.match(result.reason, /issued by signing in/);
});

test('credentials with no sign-in form to use them on is distinguished from having none', async () => {
  const result = await run(stub({ noForm: true }));

  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /no sign-in form could be found/);
});

test('a page that sets its own session cookie is still judged', async () => {
  // An application that mints a session on first visit: the page GET is the right exchange
  // for it, and dropping the old behaviour entirely would have lost that case.
  const result = await checkCookies(
    stub({ page: headers(NO_HTTPONLY) }), 'http://app.test/dashboard', 'passive.cookies', {});

  assert.equal(result.findings.length, 1);
  assert.match(result.findings[0].description, /set by the page under test/);
});

test('the sign-in form reports an unticked box as an alternative path', () => {
  const form = readSignInForm(SIGN_IN_PAGE, 'ops.lead', 'pw');

  assert.deepEqual(form.options, [{ name: 'remember', value: 'on', type: 'checkbox' }]);
  // The box stays unticked in the default submission: a scan authenticates the way the form
  // does, not the way it could be made to.
  assert.equal(form.fields.remember, undefined);
  assert.equal(form.fields._csrf, 't0ken');
});

test('a box the form ticks for you is part of the default submission', () => {
  const form = readSignInForm(
    SIGN_IN_PAGE.replace('name="remember" />', 'name="remember" checked />'), 'ops.lead', 'pw');

  assert.equal(form.fields.remember, 'on');
  assert.deepEqual(form.options, []);
});

/**
 * Where a cookie finding is addressed, which has to be where the cookie was issued.
 *
 * The check runs once per page target and the session cookie comes from the sign-in exchange,
 * so `endpoint` was whichever page the check happened to be invoked for. Measured across four
 * consecutive runs of one unchanged banking application, the identical finding was filed at
 * `/`, `/payments/transfer`, `/api/statements/stm-2001-11/download` and `/password-reset`. The
 * fact was found every time.
 *
 * Two costs. A reader sent to `/password-reset` to understand a session cookie finds nothing
 * there to understand. And anything tracking findings by address sees four, so the same flaw
 * reads as new on every run.
 *
 * The principle was already written beside the code and already used by `subject`, which is
 * what deduplicates: a cookie's attributes are set where it is issued, once, whatever page the
 * scan happened to observe it on. Only `endpoint` disagreed.
 */
test('a cookie finding is addressed where the cookie was issued, not at the page under test', async () => {
  const scanner = stub({ byControl: { default: 'session=abc; Path=/' } });

  const result = await checkCookies(scanner, 'http://app.test/password-reset', 'SECP-COOKIES',
    { credentials: { username: 'a.okafor', password: 'pw' }, baseUrl: 'http://app.test' });

  const finding = result.findings.find(f => f.parameter === 'session');
  assert.ok(finding, 'the session cookie is judged');
  assert.equal(finding.endpoint, '/auth/sign-in');
});

test('and is addressed at the page when that is genuinely where it was seen', async () => {
  // No credentials: the only response available is the page under test, and it really is
  // where the cookie was observed.
  const scanner = stub({ page: headers('session=abc; Path=/') });

  const result = await checkCookies(scanner, 'http://app.test/accounts');

  const finding = result.findings.find(f => f.parameter === 'session');
  assert.ok(finding);
  assert.equal(finding.endpoint, '/accounts');
});

test('an exchange that recorded no address falls back to the page rather than failing', async () => {
  const scanner = stub({ byControl: { default: 'session=abc; Path=/' }, forgetUrl: true });

  const result = await checkCookies(scanner, 'http://app.test/accounts', 'SECP-COOKIES',
    { credentials: { username: 'a.okafor', password: 'pw' }, baseUrl: 'http://app.test' });

  assert.equal(result.findings.find(f => f.parameter === 'session')?.endpoint, '/accounts');
});

// ---------------------------------------------------------------- where and how long it lives


test('a session cookie scoped to a parent domain is reported, once per branch', async () => {
  const result = await run(stub({ byControl: { default: `${GOOD}; Domain=.test` } }));
  const broad = result.findings.filter(f => f.category === 'SessionCookieDomainTooBroad');
  assert.equal(broad.length, 1);
  assert.equal(broad[0].cwe, 'CWE-1275');
  assert.match(broad[0].title, /every host under test/);
  assert.match(broad[0].description, /a parent of app\.test/);
});

test('a Domain naming the host itself, or no Domain, is not broad', async () => {
  for (const cookie of [`${GOOD}; Domain=app.test`, `${GOOD}; Domain=.APP.test`, GOOD]) {
    const result = await run(stub({ byControl: { default: cookie } }));
    assert.deepEqual(result.findings.filter(f => f.category === 'SessionCookieDomainTooBroad'), [], cookie);
  }
});

test('broaderDomain reads only a real parent', () => {
  assert.equal(broaderDomain(['domain=.example.com'], 'app.example.com'), 'example.com');
  assert.equal(broaderDomain(['domain=example.com'], 'example.com'), null);
  assert.equal(broaderDomain(['domain=ample.com'], 'example.com'), null);
  assert.equal(broaderDomain(['domain=other.org'], 'app.example.com'), null);
  assert.equal(broaderDomain([], 'app.example.com'), null);
});

test('a session cookie kept for months on the ordinary sign-in is reported', async () => {
  const result = await run(stub({ byControl: { default: `${GOOD}; Max-Age=31536000` } }));
  const long = result.findings.filter(f => f.category === 'LongLivedSessionCookie');
  assert.equal(long.length, 1);
  assert.equal(long[0].cwe, 'CWE-613');
  assert.match(long[0].title, /kept for 365 days/);
});

test('thirty days exactly, a cookie ending with the browser, and the remember-me branch are not', async () => {
  for (const byControl of [
    { default: `${GOOD}; Max-Age=2592000` },
    { default: GOOD },
    { default: GOOD, remember: `${GOOD}; Max-Age=31536000` }
  ]) {
    const result = await run(stub({ byControl }));
    assert.deepEqual(result.findings.filter(f => f.category === 'LongLivedSessionCookie'), [], JSON.stringify(byControl));
  }
});

test('an Expires date is read when there is no Max-Age, and Max-Age wins when both are set', () => {
  const now = Date.parse('2026-12-20T00:00:00Z');
  assert.equal(cookieLifetimeSeconds(['expires=Mon, 20 Dec 2027 00:00:00 GMT'], now), 365 * 86400);
  assert.equal(cookieLifetimeSeconds(['expires=Mon, 20 Dec 2027 00:00:00 GMT', 'max-age=60'], now), 60);
  assert.equal(cookieLifetimeSeconds(['path=/'], now), null);
  assert.equal(cookieLifetimeSeconds(['expires=not a date'], now), null);
});

test('a preference cookie kept for a year on a parent domain is not judged at all', async () => {
  const result = await run(stub({ byControl: { default: `${GOOD}`, remember: GOOD },
    page: headers('theme=dark; Domain=.test; Max-Age=31536000') }));
  assert.deepEqual(result.findings, []);
});
