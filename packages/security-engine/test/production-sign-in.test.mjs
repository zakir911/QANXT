import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SecurityScanner } from '../src/engine.mjs';
import { DENIAL, SECURITY_PROFILE, SECURITY_RISK, evaluateScope, labScope } from '../src/scope-guard.mjs';

/**
 * Signing in to a production environment, and the line that must hold around it.
 *
 * Production refuses every state-changing request, and a sign-in is a POST. Measured on the
 * lab: seven requests refused, the sign-in among them, so a production scan held no identity
 * at all and every check needing one reported inconclusive. That is safe and it is nearly
 * useless — broken access control is the largest category there is and none of it can be
 * examined anonymously.
 *
 * So an environment's owner may authorize authentication, and only authentication. These tests
 * hold both halves of that: with the authorization a sign-in goes through, without it nothing
 * does, and no authorization anywhere lets a probe submit a password the application did not
 * declare. The lockout check deliberately submits wrong ones, and a scan that locked a real
 * person out of a real system would be the worst thing this engine could do.
 */
const production = (signInAuthorized) => ({
  isProductionEnvironment: true,
  productionTestingAuthorized: true,
  productionSignInAuthorized: signInAuthorized
});

function scannerThat(handler, context) {
  const scanner = new SecurityScanner({
    scope: labScope({ allowProduction: true }),
    profile: SECURITY_PROFILE.STANDARD,
    context
  });
  const sent = [];
  scanner.request = async (options) => {
    // The guard still decides; only the network is replaced. A stub that skipped the guard
    // would make every test below assert nothing.
    const { allowed, decision } = await scanner.authorize(options);
    sent.push({ ...options, allowed });
    if (!allowed) return { allowed: false, decision };
    return { allowed: true, responseHeaders: {}, ...handler(options) };
  };
  return { scanner, sent };
}

test('a sign-in is refused against production when the environment has not authorized it', () => {
  const decision = evaluateScope(labScope({ allowProduction: true }), {
    url: 'http://127.0.0.1/api/session', method: 'POST',
    risk: SECURITY_RISK.STATE_CHANGING, profile: SECURITY_PROFILE.STANDARD,
    isAuthentication: true
  }, production(false));

  assert.equal(decision.allowed, false);
  assert.equal(decision.reason, DENIAL.PRODUCTION_NOT_AUTHORIZED);
  // The reason says which authorization is missing, not just that something is.
  assert.match(decision.explanation, /Signing in to this production environment has not been authorized/);
  assert.match(decision.explanation, /examines only what an anonymous caller can reach/);
});

test('a sign-in is allowed against production when the environment has authorized it', () => {
  const decision = evaluateScope(labScope({ allowProduction: true }), {
    url: 'http://127.0.0.1/api/session', method: 'POST',
    risk: SECURITY_RISK.STATE_CHANGING, profile: SECURITY_PROFILE.STANDARD,
    isAuthentication: true
  }, production(true));

  assert.equal(decision.allowed, true, decision.explanation);
  assert.ok(decision.checksPassed.includes('environment'));
});

test('authorizing the sign-in authorizes nothing else', () => {
  // The whole point of the flag being about authentication rather than about state changes.
  for (const risk of [SECURITY_RISK.STATE_CHANGING, SECURITY_RISK.DESTRUCTIVE]) {
    const decision = evaluateScope(
      labScope({ allowProduction: true, allowDestructiveTesting: true }), {
        url: 'http://127.0.0.1/api/transfer', method: 'POST', risk,
        profile: SECURITY_PROFILE.DEEP, isAuthentication: false
      }, { ...production(true), callerMayRunDestructiveScans: true });

    assert.equal(decision.allowed, false, `risk ${risk} reached production`);
    assert.equal(decision.reason, DENIAL.PRODUCTION_NOT_AUTHORIZED);
    assert.match(decision.explanation, /never run against production/);
  }
});

test('a destructive request is refused against production even if it claims to be a sign-in', () => {
  // Belt and braces. Nothing in the engine marks a destructive request as authentication, and
  // if anything ever did, this is the rung that refuses it anyway.
  const decision = evaluateScope(
    labScope({ allowProduction: true, allowDestructiveTesting: true }), {
      url: 'http://127.0.0.1/api/users/1', method: 'DELETE',
      risk: SECURITY_RISK.DESTRUCTIVE, profile: SECURITY_PROFILE.DEEP,
      isAuthentication: true
    }, { ...production(true), callerMayRunDestructiveScans: true });

  assert.equal(decision.allowed, false);
  assert.equal(decision.reason, DENIAL.PRODUCTION_NOT_AUTHORIZED);
  assert.match(decision.explanation, /Destructive security tests are never run against production/);
});

test('signIn marks its own submission as authentication, so it goes through', async () => {
  const { scanner, sent } = scannerThat(options => {
    const path = new URL(options.url).pathname;
    if (path === '/api/session' && options.method === 'POST') {
      return { status: 200, responseHeaders: { 'set-cookie': 'sid=live; Path=/' },
               responseBody: { ok: true } };
    }
    return { status: 404, responseText: '', responseBody: '' };
  }, production(true));

  const session = await scanner.signIn('http://127.0.0.1', 'alice', 'declared-password');
  assert.ok(session, 'an identity was obtained against an authorized production environment');
  const signIn = sent.find(o => o.method === 'POST' && o.url.endsWith('/api/session'));
  assert.equal(signIn.isAuthentication, true, 'the submission was marked as authentication');
  assert.equal(signIn.allowed, true);
});

test('submitSignIn does NOT mark what it sends, so a wrong-password probe stays refused', async () => {
  // The property that matters, asserted where it lives rather than through a check that bails
  // before it gets there. `checkAccountLockout` hands submitSignIn deliberately wrong
  // passwords; it reaches this method by the same route a real sign-in does, and the
  // difference between the two is exactly this flag.
  //
  // Measured the other way round first: a mutation that marked everything submitSignIn sends
  // was NOT caught by driving the lockout check, because that check is refused at its positive
  // control and never reaches its attempts. A test that cannot observe the thing it names
  // passes for the wrong reason.
  const { scanner, sent } = scannerThat(options => {
    const path = new URL(options.url).pathname;
    if (path === '/api/session') return { status: 401, responseBody: { error: 'bad' } };
    return { status: 404, responseText: '', responseBody: '' };
  }, production(true));

  const attempt = await scanner.submitSignIn(
    'http://127.0.0.1', 'alice', 'definitely-not-the-password', { testId: 'lockout-probe' });

  assert.equal(attempt.allowed, false, 'a wrong-password submission reached production');
  assert.equal(attempt.decision.reason, DENIAL.PRODUCTION_NOT_AUTHORIZED);
  assert.match(attempt.decision.explanation, /never run against production/);

  const submitted = sent.filter(o => o.method === 'POST');
  assert.ok(submitted.length > 0, 'something was submitted');
  for (const one of submitted) {
    assert.notEqual(one.isAuthentication, true,
      `submitSignIn marked ${one.method} ${one.url} as authentication`);
  }
});

test('submitSignIn does not mark its FORM path either', async () => {
  // Found by mutation. The test above drives the JSON path, because its fixture serves no
  // sign-in form — so marking the form branch as authentication was not caught, and that
  // branch is the one every form-login application takes. Two branches, two tests.
  const page = '<form method="post" action="/session">'
    + '<label for="u">Username</label><input id="u" name="username">'
    + '<label for="p">Password</label><input id="p" name="password" type="password">'
    + '<button type="submit">Sign in</button></form>';

  const { scanner, sent } = scannerThat(options => {
    const path = new URL(options.url).pathname;
    if (options.method === 'GET' && (path === '/login' || path === '/')) {
      return { status: 200, responseText: page, responseBody: page };
    }
    if (path === '/session' && options.method === 'POST') {
      return { status: 401, responseText: 'no', responseBody: 'no' };
    }
    return { status: 404, responseText: '', responseBody: '' };
  }, production(true));

  const attempt = await scanner.submitSignIn(
    'http://127.0.0.1', 'alice', 'definitely-not-the-password', { testId: 'lockout-probe' });

  assert.equal(attempt.allowed, false, 'a wrong-password form submission reached production');
  assert.equal(attempt.decision.reason, DENIAL.PRODUCTION_NOT_AUTHORIZED);

  const posted = sent.filter(o => o.method === 'POST' || o.method === 'post');
  assert.ok(posted.length > 0, 'the form was submitted, so the form branch was the one taken');
  for (const one of posted) {
    assert.notEqual(one.isAuthentication, true,
      `submitSignIn marked ${one.method} ${one.url} as authentication`);
  }
});
