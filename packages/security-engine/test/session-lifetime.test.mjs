import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SecurityScanner, setCookieStringsFrom } from '../src/engine.mjs';
import { checkSessionLifetime } from '../src/checks-auth.mjs';

/**
 * The session-lifetime check signs in the way the application signs in.
 *
 * It posted JSON to a hard-coded `/api/session` and reported `Sign-in failed (404)` on every
 * application that signs in through a form, which is most of them. Read in a report that is
 * an accusation against the application, and it was the check's own assumption. Nothing
 * covered it, which is how it survived: this file is the first test of it.
 *
 * Third time this shape has cost a check, and the pattern is worth naming. The lockout
 * probe's positive control was never given a password, so it never ran and a heuristic read
 * every correctly-behaving sign-in as an endpoint that was not listening. The sign-out check
 * read its witness from `/`, which answers 302 with an empty body to a signed-in caller. All
 * three are a check doing its own sign-in by convention rather than asking the engine, which
 * establishes the sign-in instead of assuming it.
 *
 * The other half is where a declared lifetime is read from. `credentialFrom` keeps only the
 * `name=value` pair of a Set-Cookie, so `Max-Age` — which is the only place most applications
 * state a lifetime at all — was being thrown away before the check could see it.
 */
function scannerThat(handler) {
  const scanner = new SecurityScanner({
    profile: 'standard',
    scope: {
      enabled: true, allowedDomains: ['host'], allowedApiDomains: ['host'],
      allowActiveTesting: true, allowDestructiveTesting: false,
      authorizationNote: 'A stub, for a unit test. No request leaves this process.'
    }
  });
  const sent = [];
  scanner.request = async (options) => {
    sent.push(options);
    return { allowed: true, responseHeaders: {}, ...handler(options) };
  };
  return { scanner, sent };
}

const headers = (map = {}) => ({
  get: (name) => map[name.toLowerCase()] ?? null,
  getSetCookie: () => (map['set-cookie'] ? [].concat(map['set-cookie']) : [])
});

const SIGN_IN_FORM = `<!doctype html><form method="post" action="/sign-in">
  <label for="u">Username</label><input id="u" name="username" />
  <label for="p">Password</label><input id="p" type="password" name="password" />
  <button type="submit">Sign in</button></form>`;

/** A form-login application, which is what the hard-coded JSON sign-in could never reach. */
const formLogin = (cookie) => (options) => {
  const page = (html) => ({ status: 200, responseBody: html, responseText: html,
                            headers: headers({}), responseHeaders: {} });

  if (options.method === 'POST' && options.url.endsWith('/sign-in')) {
    const map = { location: '/', 'set-cookie': cookie };
    return { status: 302, responseBody: '', responseText: '',
             headers: headers(map), responseHeaders: map };
  }
  // Every other POST is a 404, exactly as /api/session was on these applications.
  if (options.method === 'POST') {
    return { status: 404, responseBody: '', responseText: '', headers: headers({}), responseHeaders: {} };
  }
  if (options.url.endsWith('/sign-in')) return page(SIGN_IN_FORM);
  return page('<!doctype html><h1>Registry</h1>');
};

const CREDENTIALS = { username: 'l.chen', password: 'secret' };

test('a form-login application is signed in to rather than reported as a 404', async () => {
  const { scanner } = scannerThat(formLogin('sid=s1; Path=/; Max-Age=600'));
  const result = await checkSessionLifetime(scanner,
    { baseUrl: 'http://host', credentials: CREDENTIALS, signInPath: '/sign-in' });

  assert.notEqual(result.reason, 'Sign-in failed (404).');
  assert.equal(result.ok, true, 'a 600-second lifetime is inside the threshold');
  assert.match(result.detail, /600/);
});

test('a lifetime stated only in the cookie is read, attributes and all', async () => {
  // 30 days, well past the default 24-hour threshold.
  const { scanner } = scannerThat(formLogin('sid=s1; Path=/; HttpOnly; Max-Age=2592000'));
  const result = await checkSessionLifetime(scanner,
    { baseUrl: 'http://host', credentials: CREDENTIALS, signInPath: '/sign-in' });

  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].cwe, 'CWE-613');
  assert.match(result.findings[0].title, /30 day/);
});

test('a lifetime stated in the body is read too', async () => {
  const withBody = (options) => {
    if (options.method === 'POST' && options.url.endsWith('/sign-in')) {
      const map = { location: '/', 'set-cookie': 'sid=s1; Path=/' };
      return { status: 302, responseBody: { expiresInSeconds: 1_209_600 },
               headers: headers(map), responseHeaders: map };
    }
    return formLogin('sid=s1; Path=/')(options);
  };
  const { scanner } = scannerThat(withBody);
  const result = await checkSessionLifetime(scanner,
    { baseUrl: 'http://host', credentials: CREDENTIALS, signInPath: '/sign-in' });

  assert.equal(result.findings.length, 1, '14 days is above the threshold');
  assert.match(result.findings[0].description, /1209600/);
});

test('an application stating no lifetime is reported as not measured, not as acceptable', async () => {
  const { scanner } = scannerThat(formLogin('sid=s1; Path=/'));
  const result = await checkSessionLifetime(scanner,
    { baseUrl: 'http://host', credentials: CREDENTIALS, signInPath: '/sign-in' });

  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
  assert.equal(result.ok, undefined, 'silence must never read as "checked, and safe"');
  assert.match(result.reason, /does not state a session lifetime/);
});

test('a sign-in that genuinely fails says so without blaming a made-up endpoint', async () => {
  const refuses = (options) => {
    if (options.method === 'POST') {
      return { status: 200, responseBody: SIGN_IN_FORM, responseText: SIGN_IN_FORM,
               headers: headers({}), responseHeaders: {} };
    }
    return { status: 200, responseBody: SIGN_IN_FORM, responseText: SIGN_IN_FORM,
             headers: headers({}), responseHeaders: {} };
  };
  const { scanner } = scannerThat(refuses);
  const result = await checkSessionLifetime(scanner,
    { baseUrl: 'http://host', credentials: CREDENTIALS, signInPath: '/sign-in' });

  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /Could not sign in as l\.chen/);
  assert.doesNotMatch(result.reason, /api\/session/);
});

test('a JSON sign-in endpoint still works, which is what it used to assume', async () => {
  const jsonLogin = (options) => {
    if (options.method === 'POST' && options.url.endsWith('/api/session')) {
      const map = { 'set-cookie': 'sid=s1; Path=/; Max-Age=90000' };
      return { status: 200, responseBody: { token: 't-1' },
               headers: headers(map), responseHeaders: map };
    }
    if (options.method === 'POST') {
      return { status: 404, responseBody: '', headers: headers({}), responseHeaders: {} };
    }
    return { status: 404, responseBody: '', responseText: '', headers: headers({}), responseHeaders: {} };
  };
  const { scanner } = scannerThat(jsonLogin);
  const result = await checkSessionLifetime(scanner,
    { baseUrl: 'http://host', credentials: CREDENTIALS });

  // 90000s is just over 24 hours, so this is a finding rather than a pass.
  assert.equal(result.findings.length, 1);
  assert.match(result.findings[0].description, /90000/);
});

test('setCookieStringsFrom keeps every line whole, from either header shape', () => {
  assert.deepEqual(
    setCookieStringsFrom({ headers: headers({ 'set-cookie': ['a=1; Max-Age=60', 'b=2'] }) }),
    ['a=1; Max-Age=60', 'b=2']);
  assert.deepEqual(
    setCookieStringsFrom({ responseHeaders: { 'set-cookie': 'a=1; Max-Age=60' } }),
    ['a=1; Max-Age=60']);
  assert.deepEqual(setCookieStringsFrom({ responseHeaders: {} }), []);
  assert.deepEqual(setCookieStringsFrom(undefined), []);
});
