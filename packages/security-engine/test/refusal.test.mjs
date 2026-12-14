import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refusal } from '../src/checks-authz.mjs';

/**
 * Whether a response refused to hand over a resource.
 *
 * This exists because the authorization checks recognised only 401, 403 and 404, and most
 * web applications protect a page by redirecting to the sign-in form. Meridian Freight
 * answers 302 with an empty body for every protected route, so the scan reported 67
 * Critical "protected data is served to an unauthenticated caller" findings against an
 * application that served nothing at all. Sixty-seven phantom criticals are worse than
 * none: they bury whatever is real and teach a team to stop reading the report.
 */

const response = (status, { location, body } = {}) => ({
  status,
  headers: new Headers(location ? { location } : {}),
  responseBody: body
});

test('a redirect to the sign-in form is a refusal', () => {
  // The exact shape that produced 67 false criticals.
  const verdict = refusal(response(302, { location: '/auth/sign-in?next=/shipments' }), '/shipments');

  assert.equal(verdict.refused, true);
  assert.match(verdict.how, /asks for credentials/);
});

test('a bare redirect with no body is a refusal, wherever it points', () => {
  // A 3xx carries no body, so nothing protected can have been disclosed by it.
  assert.equal(refusal(response(302, { location: '/somewhere-else' }), '/shipments').refused, true);
  assert.equal(refusal(response(303), '/shipments').refused, true);
});

test('a redirect to the same path is undecided, not a refusal', () => {
  // Canonicalisation — a trailing slash, a case fix — is not the application saying no,
  // and calling it one would hide a real hole behind a redirect.
  const verdict = refusal(response(301, { location: '/shipments' }), '/shipments');

  assert.equal(verdict.refused, false);
  assert.equal(verdict.undecided, true);
});

test('a 200 that renders the sign-in form is a refusal', () => {
  // Plenty of applications answer 200 and show the login page.
  const verdict = refusal(response(200, {
    body: '<form action="/login" method="post"><input type="password" name="pw"></form>'
  }), '/shipments');

  assert.equal(verdict.refused, true);
  assert.match(verdict.how, /sign-in form/);
});

test('the statuses that say no in words are still refusals', () => {
  for (const status of [401, 403, 404]) {
    assert.equal(refusal(response(status), '/x').refused, true, `status ${status}`);
  }
});

test('a 200 serving the resource is not a refusal', () => {
  // The case the check exists to find: data came back to a caller with no credentials.
  const verdict = refusal(response(200, {
    body: '<h1>Shipment MF-1000</h1><table><tr><td>Declared value</td><td>£4,000</td></tr></table>'
  }), '/shipments/shp-1');

  assert.equal(verdict.refused, false);
});

test('a 500 is not a refusal', () => {
  // Crashing is not declining, and the two need different reports.
  assert.equal(refusal(response(500, { body: 'NullReferenceException' }), '/x').refused, false);
});

test('a plain-object header bag works as well as Headers', () => {
  // Different call sites hand this different shapes; reading one and not the other is how
  // a fix passes its test and does nothing in production.
  const verdict = refusal(
    { status: 302, headers: { location: '/auth/sign-in' }, responseBody: '' }, '/shipments');

  assert.equal(verdict.refused, true);
});

test('a missing or malformed response is not read as a refusal', () => {
  assert.equal(refusal(undefined, '/x').refused, false);
  assert.equal(refusal({}, '/x').refused, false);
});

/**
 * The one address where a password field is the resource.
 *
 * `refusal` reads a body carrying a password input as the application asking for credentials,
 * which is right on every address but one. The scan's own surface includes the sign-in page, so
 * every check that calls this was told the sign-in page had been refused — and on the demo bank
 * `authz.vertical` recorded *"http://127.0.0.1:4900/sign-in is refused to customer okafor (200)
 * and shown to supervisor vance (200)"*. A 200 described as a refusal, about the one screen in
 * an application that is unauthenticated by design.
 *
 * No finding came of it: the POST was refused and the check passed. It is reported and fixed
 * because it is the shape this codebase keeps finding — a check reading its own premise as the
 * application's answer, and publishing a sentence that cannot be true.
 */
const SIGN_IN_FORM = '<form method="post"><input name="username">'
  + '<input name="password" type="password"><button>Sign in</button></form>';

test('a sign-in form at the sign-in address is the resource, not a refusal', () => {
  for (const path of ['/sign-in', '/signin', '/login', '/log-in', '/auth', '/session',
                      '/sign-in/', '/login.php', 'http://bank.test/sign-in?next=%2Faccounts']) {
    const verdict = refusal({ status: 200, responseBody: SIGN_IN_FORM }, path);
    assert.equal(verdict.refused, false, `${path} was read as a refusal`);
    assert.match(verdict.how, /which is what this address is/);
  }
});

test('a sign-in form anywhere else is still a refusal', () => {
  // The paired case, and the one that matters more: an application that answers a protected
  // page with its login screen at 200 is refusing, and reading that as "served" would report
  // every such page as a leak.
  for (const path of ['/admin', '/accounts/acc-1001', '/account/login-history',
                      '/reports/session-audit', '/api/sessions/stm-1']) {
    const verdict = refusal({ status: 200, responseBody: SIGN_IN_FORM }, path);
    assert.equal(verdict.refused, true, `${path} was read as served`);
    assert.match(verdict.how, /with a sign-in form rather than the resource/);
  }
});

test('the sign-in address answering with something else is judged on that', () => {
  // Not a blanket exemption for the address. A sign-in route answering 403, or answering 200
  // with a page carrying no password field, is read exactly as it would be anywhere.
  assert.equal(refusal({ status: 403, responseBody: '' }, '/sign-in').refused, true);
  assert.equal(refusal({ status: 200, responseBody: '<h1>Welcome back</h1>' }, '/sign-in').refused,
    false);
});

test('the sign-in page is not turned into an exposure by no longer being a refusal', async () => {
  // The fault this fix could have caused, asked directly. `authz.missing` reports when an
  // anonymous caller was not refused, and the sign-in page is now not a refusal — so the only
  // thing between that and "Protected data is served to an unauthenticated caller" about a
  // login form is the requirement that something was actually served.
  //
  // Two guards hold it and both are asserted: the body carries almost no visible text, and
  // discovery's own credential-free probe (defect 108) stops a public page being marked as
  // requiring authentication in the first place, so this address is normally not even a target.
  const { carriesData, checkMissingAuthorization } = await import('../src/checks-authz.mjs');

  const verdict = carriesData({ status: 200, responseBody: SIGN_IN_FORM,
                                headers: { get: () => 'text/html' } });
  assert.equal(verdict.hasData, false, verdict.why);

  const scanner = {
    async request() {
      return { allowed: true, status: 200, responseBody: SIGN_IN_FORM,
               headers: { get: () => 'text/html' } };
    }
  };
  const result = await checkMissingAuthorization(scanner, {
    baseUrl: 'http://bank.test', path: '/sign-in',
    owner: { label: 'customer okafor', headers: { cookie: 'session=a' }, resourceId: 'acc-1001' }
  });

  assert.equal(result.findings.length, 0, JSON.stringify(result.findings));
  assert.equal(result.inconclusive, true);
});
