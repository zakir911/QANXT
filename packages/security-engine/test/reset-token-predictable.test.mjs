import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SecurityScanner, readPasswordResetForm } from '../src/engine.mjs';
import { checkResetTokenPredictable, countingFamily, tokensIn } from '../src/checks-auth.mjs';

/**
 * Whether a password-reset reference can be guessed from one you were given.
 *
 * A different question from reuse, and the one a counter fails. `auth.reset-reuse` asks
 * whether a reference survives being spent and single-use enforcement answers it; nothing
 * asked whether the next one is predictable, which single-use enforcement does not help with
 * at all — each guessed reference is still unspent.
 *
 * Measured on a registry issuing `reset-4`, `reset-5`, `reset-6`: reuse correctly reported
 * that it could not test, because the reference is printed on the page rather than returned as
 * JSON, and the sequential references went unexamined. Two separate causes, one miss.
 */
function scannerThat(handler) {
  const scanner = new SecurityScanner({
    profile: 'standard',
    scope: {
      enabled: true, allowedDomains: ['host'], allowedApiDomains: ['host'],
      allowActiveTesting: true, allowDestructiveTesting: true,
      authorizationNote: 'A stub, for a unit test. No request leaves this process.'
    }
  });
  const sent = [];
  scanner.request = async (options) => {
    sent.push(options);
    return { allowed: true, status: 200, responseHeaders: {}, ...handler(options) };
  };
  return { scanner, sent };
}

const RESET_PAGE = `<h1>Reset your password</h1>
  <form method="post" action="/account/reset">
    <label for="u">Username</label><input id="u" name="username">
    <button type="submit">Request a reset</button>
  </form>`;

/** A registry whose reference is printed on the page and comes from a counter. */
function registry({ references }) {
  let issued = 0;
  return options => {
    const path = new URL(options.url).pathname;
    if (options.method === 'POST' && path === '/account/reset') {
      const reference = references[issued++ % references.length];
      return { responseText: `<h1>Reset requested</h1><p>Your reset reference is `
        + `<strong>${reference}</strong>.</p><form action="/account/reset/confirm">`
        + `<input name="reference" value="${reference}"></form>` };
    }
    if (path === '/sign-in') {
      return { responseText: '<form method="post" action="/sign-in"><input name="username">'
        + '<input name="password" type="password"><button>Sign in</button></form>'
        + '<a href="/account/reset">Forgotten your password?</a>' };
    }
    if (path === '/account/reset') return { responseText: RESET_PAGE };
    return { status: 404, responseText: 'not found' };
  };
}

test('references issued in sequence are reported, read from the page', async () => {
  const { scanner } = scannerThat(registry({ references: ['reset-4', 'reset-5', 'reset-6'] }));

  const result = await checkResetTokenPredictable(scanner, {
    baseUrl: 'http://host', knownUser: 'alice'
  });

  assert.equal(result.findings.length, 1);
  const finding = result.findings[0];
  assert.equal(finding.category, 'PredictableResetToken');
  assert.equal(finding.cwe, 'CWE-340');
  assert.match(finding.description, /reset-4, reset-5, reset-6/);
  // The reference was never returned as JSON; it was read out of the rendered page.
  assert.match(finding.description, /advancing by 1/);
});

test('random references pass, and the check says what it did not assess', async () => {
  // The other direction. Without this the check could report a counter unconditionally.
  const { scanner } = scannerThat(registry({
    references: ['9f2e8a1b4c7d', 'q7m4pz1x8k2v', 'zz81xa9fk2bb']
  }));

  const result = await checkResetTokenPredictable(scanner, {
    baseUrl: 'http://host', knownUser: 'alice'
  });

  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
  // And it is explicit that entropy is not what it measured, rather than implying a clean bill.
  assert.match(result.detail, /does not assess the entropy/);
});

test('a reference that never changes is not called a sequence', async () => {
  // An application that reissues the same reference has a different problem, and calling it a
  // counter would be a wrong description of a real fault.
  const { scanner } = scannerThat(registry({ references: ['reset-4'] }));

  const result = await checkResetTokenPredictable(scanner, {
    baseUrl: 'http://host', knownUser: 'alice'
  });

  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /no value that differed between them/);
});

test('an application that discloses no reference is reported as not testable, not as a pass', async () => {
  const { scanner } = scannerThat(options => {
    const path = new URL(options.url).pathname;
    if (options.method === 'POST' && path === '/account/reset') {
      return { responseText: '<h1>Check your email</h1><p>If that account exists we have sent a link.</p>' };
    }
    if (path === '/sign-in') {
      return { responseText: '<form method="post" action="/sign-in"><input name="username">'
        + '<input name="password" type="password"></form><a href="/account/reset">Forgot?</a>' };
    }
    if (path === '/account/reset') return { responseText: RESET_PAGE };
    return { status: 404, responseText: '' };
  });

  const result = await checkResetTokenPredictable(scanner, {
    baseUrl: 'http://host', knownUser: 'alice'
  });

  assert.equal(result.inconclusive, true);
  assert.equal(result.findings.length, 0);
  assert.match(result.reason, /correct behaviour/);
});

test('an application with no reset form at all is reported as such', async () => {
  const { scanner } = scannerThat(() => ({ status: 404, responseText: 'not found' }));

  const result = await checkResetTokenPredictable(scanner, {
    baseUrl: 'http://host', knownUser: 'alice'
  });

  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /No password-reset form was found/);
});

test('what counts as a counter', () => {
  assert.deepEqual(countingFamily(['reset-4', 'reset-5', 'reset-6']).numbers, [4, 5, 6]);
  assert.deepEqual(countingFamily(['tok1001', 'tok1002', 'tok1004']).numbers, [1001, 1002, 1004]);

  // Not counters: random, a timestamp that jumps, the same value, and fewer than three.
  assert.equal(countingFamily(['a9fk2', 'zz81x', 'q7m4p']), null);
  assert.equal(countingFamily(['t1733011200', 't1733011999', 't1733012500']), null);
  assert.equal(countingFamily(['reset-4', 'reset-4', 'reset-4']), null);
  assert.equal(countingFamily(['reset-4', 'reset-5']), null);
  // Descending is not a sequence this reports: it is not what a counter does.
  assert.equal(countingFamily(['reset-6', 'reset-5', 'reset-4']), null);
  // A different prefix each time is not one family.
  assert.equal(countingFamily(['a-1', 'b-2', 'c-3']), null);
});

test('the reset form is told apart from a sign-in and a change-password form', () => {
  const url = 'http://host/account/reset';
  assert.deepEqual(readPasswordResetForm(RESET_PAGE, url, 'alice'),
    { url: 'http://host/account/reset', method: 'POST', fields: { username: 'alice' } });

  // A password field means sign-in or change-password, not a request for a reference.
  assert.equal(readPasswordResetForm(
    '<form action="/reset"><input name="username"><input name="password" type="password"></form>',
    url, 'alice'), null);

  // The words have to say so.
  assert.equal(readPasswordResetForm(
    '<form action="/search"><input name="q"></form>', 'http://host/search', 'alice'), null);
});

test('tokens are read from a body however it arrived', () => {
  assert.ok(tokensIn({ responseText: 'reference is reset-4 here' }).has('reset-4'));
  assert.ok(tokensIn({ responseBody: { resetToken: 'reset-9' } }).has('reset-9'));
  assert.ok(tokensIn({ responseBody: 'plain reset-7 text' }).has('reset-7'));
});
