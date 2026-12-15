import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkResetTokenReuse } from '../src/checks-auth.mjs';

/**
 * Whether a password-reset reference survives being used, asked of an application that renders
 * its reset flow rather than exposing it as JSON.
 *
 * This check posted JSON to a hard-coded `/api/password-reset` and read `resetToken` out of the
 * answer. On every form-login application that address answers 404 or hands back HTML, so no
 * reference was ever found and the check reported:
 *
 *   "The reset token is not returned in the response, which is correct behaviour for a real
 *    application."
 *
 * Its own convention, read as the application behaving well. The demo bank plants a reusable
 * reset token — NB_D22 — and this check has never once been in a position to see it.
 *
 * `checkResetTokenPredictable` was fixed for the same fault (defect 55) and so was
 * `auth.session-lifetime` (defect 109). This is the third check in that family, and the engine
 * already knows how to find the application's own reset form.
 */
const RESET_PAGE_1 = '<h1>Reset your password</h1><p>Use reference <code>reset-1</code>.</p>'
  + '<a href="/password-reset/confirm?ref=reset-1">Continue</a>';
const RESET_PAGE_2 = '<h1>Reset your password</h1><p>Use reference <code>reset-2</code>.</p>'
  + '<a href="/password-reset/confirm?ref=reset-2">Continue</a>';

function scannerThat(responses, form = {
  url: 'http://bank.test/password-reset', method: 'POST', fields: { username: 'a.okafor' }
}) {
  const asked = [];
  return {
    asked,
    async findPasswordResetForm() { return form; },
    async request({ url, method = 'GET', testId }) {
      asked.push(`${method} ${url} [${testId}]`);
      return responses[asked.length - 1] ?? { allowed: true, status: 404, responseBody: '' };
    }
  };
}
const answered = (status, body) => ({ allowed: true, status, responseBody: body });

test("the reference is read from the application's own reset screen", async () => {
  const scanner = scannerThat([
    answered(200, RESET_PAGE_1),  // first reset request
    answered(200, RESET_PAGE_2),  // second, so the reference can be told from the page
    answered(200, 'Password changed'),  // the confirm, once
    answered(200, 'Password changed')   // and again
  ]);

  const result = await checkResetTokenReuse(scanner, {
    baseUrl: 'http://bank.test', confirmPath: '/password-reset/confirm', knownUser: 'a.okafor'
  });

  assert.equal(result.findings.length, 1, result.reason ?? 'expected the reuse finding');
  assert.equal(result.findings[0].cwe, 'CWE-640');
  assert.ok(scanner.asked[0].includes('http://bank.test/password-reset'),
    `the reset form was not used: ${JSON.stringify(scanner.asked)}`);
  assert.ok(!scanner.asked.some(request => request.includes('/api/password-reset')),
    'nothing should be asked of the conventional address the check used to assume');
});

test('a token refused the second time is a pass', async () => {
  // The paired acceptance case. Without it a check that always reported would satisfy the test
  // above, and this is the behaviour most applications have.
  const scanner = scannerThat([
    answered(200, RESET_PAGE_1), answered(200, RESET_PAGE_2),
    answered(200, 'Password changed'), answered(400, 'That link has already been used')
  ]);

  const result = await checkResetTokenReuse(scanner, {
    baseUrl: 'http://bank.test', confirmPath: '/password-reset/confirm', knownUser: 'a.okafor'
  });

  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
  assert.match(result.detail, /accepted once \(200\) and the second use answered 400/);
  assert.match(result.detail, /single-use/);
});

test('a reference the application never shows is not testable, and not a pass', async () => {
  // Correct behaviour: the reference goes to the account's email and never to the caller. The
  // two pages are identical, so nothing varies and nothing can be concluded.
  const SAME = '<h1>Reset your password</h1><p>If that account exists we have sent a link.</p>';
  const scanner = scannerThat([answered(200, SAME), answered(200, SAME)]);

  const result = await checkResetTokenReuse(scanner, {
    baseUrl: 'http://bank.test', confirmPath: '/password-reset/confirm', knownUser: 'a.okafor'
  });

  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
  assert.equal(result.ok, undefined, 'not testable is not a pass');
  assert.match(result.reason, /no reference that differed between them/);
});

test('a JSON API that names its token is still read directly', async () => {
  // The case the old code handled, kept. An API that answers `{ resetToken }` says plainly what
  // the reference is, and reading it from the field beats inferring it.
  const scanner = scannerThat([
    { allowed: true, status: 200, responseBody: { resetToken: 'rst_9f3a' } },
    { allowed: true, status: 200, responseBody: { resetToken: 'rst_9f3a' } },
    answered(200, 'ok'), answered(200, 'ok')
  ]);

  const result = await checkResetTokenReuse(scanner, {
    baseUrl: 'http://bank.test', confirmPath: '/api/password-reset/confirm', knownUser: 'a.okafor'
  });

  assert.equal(result.findings.length, 1, result.reason ?? 'expected the reuse finding');
});

test('no reset form falls back to the conventional address, and says so', async () => {
  // This test asserted that nothing was probed at all, which encoded the regression it was
  // written alongside: removing the convention rather than adding the form to it traded the API
  // shape for the form shape. `verify-security` came back 241 passed and 3 failed, with this
  // check reporting "no password-reset form was found" against the auth lab, whose reset is
  // `POST /api/password-reset` with no HTML form anywhere.
  //
  // So the conventional address is asked when there is no form, and the result names which was
  // used — an address that was observed and one that was assumed are different evidence.
  const scanner = scannerThat([], null);

  const result = await checkResetTokenReuse(scanner, {
    baseUrl: 'http://bank.test', knownUser: 'a.okafor'
  });

  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /no password-reset form was found, so the conventional \/api\/password-reset was asked/i);
  assert.ok(scanner.asked.some(request => request.includes('/api/password-reset')),
    `the conventional address was not asked: ${JSON.stringify(scanner.asked)}`);
});

test('an API-shaped reset with no form is tested through the conventional address', async () => {
  // The auth lab's own shape, and the case the regression lost: `POST /api/password-reset`
  // answering with the token in its body, then a confirm that accepts it twice.
  const scanner = scannerThat([
    { allowed: true, status: 200, responseBody: { resetToken: 'rst_7c1' } },
    { allowed: true, status: 200, responseBody: { resetToken: 'rst_7c1' } },
    answered(200, 'ok'), answered(200, 'ok')
  ], null);

  const result = await checkResetTokenReuse(scanner, {
    baseUrl: 'http://lab.test', confirmPath: '/api/password-reset/confirm', knownUser: 'alice'
  });

  assert.equal(result.findings.length, 1, result.reason ?? 'expected the reuse finding');
  assert.equal(result.findings[0].cwe, 'CWE-640');
});

test('a token refused even once establishes nothing', async () => {
  const scanner = scannerThat([
    answered(200, RESET_PAGE_1), answered(200, RESET_PAGE_2), answered(404, '')
  ]);

  const result = await checkResetTokenReuse(scanner, {
    baseUrl: 'http://bank.test', confirmPath: '/password-reset/confirm', knownUser: 'a.okafor'
  });

  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /not accepted even once — it answered 404/);
});

test('a 202 on the confirm step is an acceptance, not a refusal', async () => {
  // The bank's own answer, and what this check used to call a refusal. `status !== 200` read
  // every other success as "the token was not accepted even once (202)" while the application
  // had accepted it — so the one question this check exists to ask was never reached.
  for (const accepted of [201, 202, 204]) {
    const scanner = scannerThat([
      answered(200, RESET_PAGE_1), answered(200, RESET_PAGE_2),
      answered(accepted, ''), answered(accepted, '')
    ]);

    const result = await checkResetTokenReuse(scanner, {
      baseUrl: 'http://bank.test', confirmPath: '/password-reset/confirm', knownUser: 'a.okafor'
    });

    assert.equal(result.findings.length, 1,
      `${accepted}: ${result.reason ?? 'expected the reuse finding'}`);
  }
});

test('a confirm that redirects back to its own form is a refusal', async () => {
  // POST-redirect-GET is how a server-rendered application answers a write, and the redirect
  // that means *refused* is the one back to the form the request came from. Reading that as
  // acceptance would report every correctly single-use reference as reusable.
  const toItself = {
    allowed: true, status: 302, responseBody: '',
    headers: { get: (name) => (name.toLowerCase() === 'location' ? '/password-reset/confirm' : null) }
  };
  const scanner = scannerThat([
    answered(200, RESET_PAGE_1), answered(200, RESET_PAGE_2), toItself
  ]);

  const result = await checkResetTokenReuse(scanner, {
    baseUrl: 'http://bank.test', confirmPath: '/password-reset/confirm', knownUser: 'a.okafor'
  });

  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /not accepted even once/);
});
