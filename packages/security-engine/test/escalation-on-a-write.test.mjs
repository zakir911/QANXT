import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SecurityScanner } from '../src/engine.mjs';
import { checkVerticalEscalation } from '../src/checks-authz.mjs';

/**
 * A privileged function is a write, and the application's own interface says which writes.
 *
 * This check could only ever read: it asked whether two roles could GET a route. That answers
 * the wrong question for an endpoint that *does* something, and it is where broken
 * function-level authorization actually lives.
 *
 * Its second limit was the evidence. Whether a route was meant to be restricted was read from
 * the route's name, which the function's own notes call a convention rather than proof — and
 * which cannot be stretched, because widening that word list once produced seven false
 * positives on a freight platform ("operations reaches /billing/payments, which names itself
 * administrative", about a page a finance team uses all day).
 *
 * Both are fixed by the same evidence, which the check's own comment asked for: the screen the
 * form lives on. An application that shows a control to one role and refuses the screen to
 * another has declared the function restricted, in its own words.
 *
 * Measured on a university registry: `/grades/override` answers 200 to a registrar and 403 to
 * a lecturer, `POST /api/grades/override` accepts the lecturer anyway, and the route reads as
 * ordinary by name.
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

const REGISTRAR = { label: 'registrar dlamini', cookie: 'sid=r', headers: { cookie: 'sid=r' }, csrf: 'tok-r' };
const LECTURER = { label: 'lecturer chen', cookie: 'sid=l', headers: { cookie: 'sid=l' }, csrf: 'tok-l' };

const ASK = {
  baseUrl: 'http://host', path: '/api/grades/override',
  privileged: REGISTRAR, lesser: LECTURER,
  witnessUrl: '/grades/override', method: 'POST',
  body: { studentId: 'stu-1001', points: 99 }, contentType: 'application/json'
};

/**
 * The registry's shape: the screen is registrar-only, the endpoint is not.
 *
 * `screenRefuses` and `endpointRefuses` make the three other combinations reachable, which is
 * what keeps the test from passing for the wrong reason.
 */
const registry = ({ screenRefuses = true, endpointRefuses = false } = {}) => (options) => {
  const forLecturer = options.headers?.cookie === 'sid=l';

  // The endpoint first: `/api/grades/override` also ends with `/grades/override`, and
  // matching the screen first sent the write into the screen's branch. The fixture then
  // reported the endpoint refusing the lecturer when the application under test accepts it,
  // and the check looked wrong while behaving correctly.
  if (options.url.endsWith('/api/grades/override')) {
    return forLecturer && endpointRefuses
      ? { status: 403, responseBody: { error: 'forbidden' } }
      : { status: 200, responseBody: { overridden: true, by: forLecturer ? 'l.chen' : 'r.dlamini' } };
  }
  if (options.url.endsWith('/grades/override')) {
    return forLecturer && screenRefuses
      ? { status: 403, responseBody: 'Forbidden' }
      : { status: 200, responseBody: '<h1>Override a grade</h1><form>...</form>' };
  }
  return { status: 404, responseBody: '' };
};

test('a control offered to one role and accepted from another is reported', async () => {
  const { scanner } = scannerThat(registry());
  const result = await checkVerticalEscalation(scanner, ASK);

  assert.equal(result.findings.length, 1);
  const finding = result.findings[0];
  assert.equal(finding.cwe, 'CWE-285');
  assert.equal(finding.cweConfidence, 'confirmed');
  assert.equal(finding.httpMethod, 'POST');
  assert.equal(finding.endpoint, '/api/grades/override');
  assert.match(finding.description, /refuses \/grades\/override to lecturer chen \(403\)/);
  assert.equal(finding.exchanges.length, 3, 'the screen twice and the write once');
});

test('the endpoint enforcing its own gate is a pass, not a finding', async () => {
  const { scanner } = scannerThat(registry({ endpointRefuses: true }));
  const result = await checkVerticalEscalation(scanner, ASK);

  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
  assert.match(result.detail, /the gate is on the endpoint/);
});

test('a screen both roles can open is not a restricted function', async () => {
  // Most screens are open to every role. Without this the check would report one finding per
  // ordinary form on the application.
  const { scanner } = scannerThat(registry({ screenRefuses: false }));
  const result = await checkVerticalEscalation(scanner, ASK);

  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
  assert.equal(result.ok, undefined);
  assert.match(result.reason, /not declaring this function restricted/);
});

test('a screen the privileged role cannot open either establishes nothing', async () => {
  const { scanner } = scannerThat(() => ({ status: 404, responseBody: '' }));
  const result = await checkVerticalEscalation(scanner, ASK);

  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /could not open \/grades\/override either/);
});

test('the write carries the lesser role\'s own anti-forgery token', async () => {
  const { scanner, sent } = scannerThat(registry());
  await checkVerticalEscalation(scanner, { ...ASK, tokenField: 'csrf' });

  const write = sent.find(s => s.method === 'POST');
  assert.equal(write.headers['x-csrf-token'], 'tok-l',
    'without it the endpoint refuses for a reason that is not about permission');
  // A JSON body stays an object; `encodeBody` only serialises form-encoded ones.
  assert.equal(write.body.csrf, 'tok-l');
  assert.equal(write.body.studentId, 'stu-1001', 'and the form\'s own fields are still there');
});

test('a form-encoded endpoint gets its token in a form-encoded body', async () => {
  const { scanner, sent } = scannerThat(registry());
  await checkVerticalEscalation(scanner, {
    ...ASK, tokenField: 'csrf', contentType: 'application/x-www-form-urlencoded'
  });

  const write = sent.find(s => s.method === 'POST');
  assert.equal(typeof write.body, 'string', 'a form endpoint is sent a form body');
  assert.match(write.body, /csrf=tok-l/);
  assert.match(write.body, /studentId=stu-1001/);
});

test('with no witness screen it stays the read comparison it always was', async () => {
  // The GET path is unchanged, so every application already scanned reports what it did.
  const { scanner, sent } = scannerThat(() => ({ status: 200, responseBody: 'ok' }));
  const result = await checkVerticalEscalation(scanner, {
    baseUrl: 'http://host', path: '/students', privileged: REGISTRAR, lesser: LECTURER
  });

  assert.equal(sent.every(s => (s.method ?? 'GET') === 'GET'), true, 'nothing is written');
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /nothing about the route says it was meant to be restricted/);
});

test('a GET target with a witness is still the read comparison', async () => {
  const { scanner, sent } = scannerThat(() => ({ status: 200, responseBody: 'ok' }));
  await checkVerticalEscalation(scanner, {
    baseUrl: 'http://host', path: '/reports', privileged: REGISTRAR, lesser: LECTURER,
    witnessUrl: '/reports', method: 'GET'
  });

  assert.equal(sent.every(s => (s.method ?? 'GET') === 'GET'), true);
});

test('comparing an identity with itself is refused before any request', async () => {
  const { scanner, sent } = scannerThat(registry());
  const result = await checkVerticalEscalation(scanner, { ...ASK, lesser: { ...REGISTRAR } });

  assert.equal(result.inconclusive, true);
  assert.equal(sent.length, 0, 'a comparison that cannot fail must not be performed');
});
