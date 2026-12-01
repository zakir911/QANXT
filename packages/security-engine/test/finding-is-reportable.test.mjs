import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { SecurityScanner } from '../src/engine.mjs';
import { checkSessionInvalidation, checkResetTokenPredictable } from '../src/checks-auth.mjs';

/**
 * Whether a finding a check produces can actually be reported.
 *
 * ## Why this exists, and what it cost not to have it
 *
 * Two checks were written and unit-tested against a stub scanner. Their tests asserted the
 * category, the CWE and the wording, all of which passed — and the findings were unreportable,
 * because they carried `severity: 'High'` where the worker requires a `severityFactors` object
 * it can read a severity off and serialise.
 *
 * Nothing caught it, because a stub scanner never runs the worker's `toReport`. The live run
 * did: `TypeError: Cannot read properties of undefined (reading 'severity')`, the security job
 * failed and retried five times, and the scan that had been executing 23 of 28 checks executed
 * **none** of 29. A detection count of 5 of 11 became 0 of 11, and the cause was not in any
 * check's logic but in the shape of two objects.
 *
 * So the contract is asserted here, against the fields the worker's reporter actually
 * dereferences without a default. The required list is derived from that source file rather
 * than copied into this one, so a reporter that starts needing another field fails this test
 * instead of failing a scan.
 */
const here = dirname(fileURLToPath(import.meta.url));
const HANDLER = join(here, '../../../apps/browser-worker/src/security/security-handler.ts');

/**
 * The fields the reporter reads off a finding with no `??` fallback.
 *
 * `finding.x ?? null` is optional by construction; `finding.x.y` and a bare `finding.x` in a
 * position that must hold a value are not. Read from the source so the two cannot drift.
 */
function requiredByTheReporter() {
  const source = readFileSync(HANDLER, 'utf8');
  const required = new Set();
  for (const match of source.matchAll(/finding\.([a-zA-Z]+)(\s*\?\?)?/g)) {
    const [, field, hasFallback] = match;
    if (!hasFallback) required.add(field);
  }
  // `reproductionSteps` is read through a helper that tolerates its absence, and `category`
  // is used to look up a title rather than to build the row.
  required.delete('reproductionSteps');
  return required;
}

function assertReportable(finding, where) {
  for (const field of requiredByTheReporter()) {
    assert.ok(finding[field] !== undefined && finding[field] !== null,
      `${where}: a finding must carry ${field} — the worker reads it with no fallback`);
  }

  // The two that are objects rather than strings, and the two ways they are used.
  assert.equal(typeof finding.severityFactors.severity, 'string',
    `${where}: severityFactors must expose a severity`);
  assert.equal(typeof finding.severityFactors.toJSON, 'function',
    `${where}: severityFactors must serialise`);
  assert.ok(Array.isArray(finding.exchanges) && finding.exchanges.length > 0,
    `${where}: a finding with no exchange behind it is refused by the gate and the control plane`);
  // An exchange is a request that happened, not a string naming one.
  for (const exchange of finding.exchanges) {
    assert.equal(typeof exchange, 'object',
      `${where}: an exchange must be the request that was made, not its address`);
  }
}

function scannerThat(handler) {
  const scanner = new SecurityScanner({
    profile: 'standard',
    scope: {
      enabled: true, allowedDomains: ['host'], allowedApiDomains: ['host'],
      allowActiveTesting: true, allowDestructiveTesting: true,
      authorizationNote: 'A stub, for a unit test. No request leaves this process.'
    }
  });
  scanner.request = async (options) => ({ allowed: true, status: 200, responseHeaders: {}, ...handler(options) });
  scanner.signIn = async () => ({ cookie: 'sid=abc', headers: { cookie: 'sid=abc' } });
  return scanner;
}

const signedIn = options => String(options.headers?.cookie ?? '').includes('sid=abc');

test('the required-field list is derived, not guessed', () => {
  // If this ever reads empty the test above it would pass vacuously, which is the failure
  // mode this whole file exists to prevent.
  const required = requiredByTheReporter();
  assert.ok(required.size >= 5, `expected several required fields, got ${[...required].join(', ')}`);
  assert.ok(required.has('severityFactors'));
  assert.ok(required.has('confidence'));
  assert.ok(required.has('title'));
});

test('a session that survives sign-out produces a reportable finding', async () => {
  const scanner = scannerThat(options => {
    const path = new URL(options.url).pathname;
    if (path === '/sign-out') return { status: 302, responseHeaders: { location: '/sign-in' } };
    if (path === '/students') {
      return signedIn(options)
        ? { status: 200, responseText: '<a href="/sign-out">Sign out</a>' + 'x'.repeat(400) }
        : { status: 302, responseHeaders: { location: '/sign-in' }, responseText: '' };
    }
    return { status: 404, responseText: '' };
  });

  const result = await checkSessionInvalidation(scanner, {
    baseUrl: 'http://host', probeCandidates: ['/students'],
    credentials: { username: 'u', password: 'p' }
  });

  assert.equal(result.findings.length, 1);
  assertReportable(result.findings[0], 'SessionNotInvalidatedOnLogout');
});

test('a sequential reset reference produces a reportable finding', async () => {
  let issued = 0;
  const references = ['reset-4', 'reset-5', 'reset-6'];
  const resetPage = '<h1>Reset your password</h1><form method="post" action="/account/reset">'
    + '<input name="username"><button>Request a reset</button></form>';

  const scanner = scannerThat(options => {
    const path = new URL(options.url).pathname;
    if (options.method === 'POST' && path === '/account/reset') {
      return { responseText: `<p>Your reset reference is <strong>${references[issued++ % 3]}</strong>.</p>` };
    }
    if (path === '/sign-in') {
      return { responseText: '<form method="post" action="/sign-in"><input name="username">'
        + '<input name="password" type="password"></form><a href="/account/reset">Forgot?</a>' };
    }
    if (path === '/account/reset') return { responseText: resetPage };
    return { status: 404, responseText: '' };
  });

  const result = await checkResetTokenPredictable(scanner, {
    baseUrl: 'http://host', knownUser: 'alice'
  });

  assert.equal(result.findings.length, 1);
  assertReportable(result.findings[0], 'PredictableResetToken');
});
