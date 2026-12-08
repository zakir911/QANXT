import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkReadOnlyWrite } from '../src/checks-authz.mjs';

/**
 * "A read-only account can perform a write" is a claim about the application, not about a label.
 *
 * The check's gate was: the account is configured with a read-only role, and the write
 * succeeded. Measured on a retail banking target with five accounts, that produced three
 * findings at CWE-269 'confirmed' against endpoints the application openly offers the account.
 * Verified by hand against the running application:
 *
 *   GET /disputes as the auditor -> 200, carrying the dispute form
 *   GET /payees   as the auditor -> 200, carrying the payee form
 *   POST /disputes as the auditor -> 201
 *
 * The write succeeding there is the application working the way it is built. The one genuine
 * read-only violation on that application is a freeze control the auditor is *not* shown.
 *
 * `checkVerticalEscalation` settled this question on a university registry: a control one role
 * is shown and another is refused is the application declaring the function restricted, in its
 * own interface, where a role in a configuration file is a statement of intent. These tests use
 * the banking target's own numbers.
 */
const headers = (map = {}) => ({ get: (name) => map[name.toLowerCase()] ?? null });
const answered = (status, body, map) => ({
  allowed: true, status, headers: headers(map), responseBody: body
});

const writer = { label: 'customer okafor', cookie: 'session=a', headers: { cookie: 'session=a' } };
const auditor = { label: 'auditor sima', cookie: 'session=b', headers: { cookie: 'session=b' } };

/** A scanner that answers each request from a script, in order, recording what it was asked. */
function stub(...responses) {
  const asked = [];
  return {
    asked,
    async request({ url, method = 'GET', testId }) {
      asked.push(`${method} ${url} [${testId}]`);
      return responses[asked.length - 1] ?? answered(404, '');
    }
  };
}

const DISPUTE_FORM = '<h1>Disputes</h1><form method="post" action="/disputes">'
  + '<input name="txn"><button>Raise</button></form>';
const FILED = JSON.stringify({ id: 'dsp-9', status: 'open' });
const args = {
  baseUrl: 'http://bank.test', path: '/disputes', writer, readonly: auditor,
  body: { txn: 'txn-1' }
};

test('the screen being served to the read-only account withdraws the claim', async () => {
  // One request only: the witness read settles it before either write is sent.
  const scanner = stub(answered(200, DISPUTE_FORM));

  const result = await checkReadOnlyWrite(scanner, { ...args, witnessUrl: '/disputes' });

  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /is served to auditor sima \(200\)/);
  assert.equal(scanner.asked.length, 1, 'no write is sent once the screen answers');
});

test('the screen being refused to it, and the endpoint accepting, is the finding', async () => {
  // The freeze control: /admin is 403 to the auditor and the endpoint behind it accepts.
  const scanner = stub(
    answered(403, 'Forbidden'),
    answered(200, FILED),
    answered(200, FILED),
    answered(404, ''));

  const result = await checkReadOnlyWrite(scanner, {
    ...args, path: '/admin/freeze', witnessUrl: '/admin'
  });

  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].cwe, 'CWE-269');
  assert.equal(result.findings[0].cweConfidence, 'confirmed');
  assert.match(result.findings[0].description, /is refused to auditor sima \(403\)/);
});

test('with no screen known it still reports, and does not claim the CWE as confirmed', async () => {
  const scanner = stub(answered(200, FILED), answered(200, FILED), answered(404, ''));

  const result = await checkReadOnlyWrite(scanner, args);

  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].cweConfidence, 'likely');
  assert.match(result.findings[0].description, /No screen carrying this control was identified/);
});
