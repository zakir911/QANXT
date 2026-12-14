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
  // Reworded, not weakened: the sentence is now shared with the finding founded on discovery's
  // per-account reading of the rendered screen, so it states how the restriction was
  // established before stating what it was. Both identities and both statuses are still
  // asserted, which is what this line is for.
  assert.match(finding.description,
    /\/grades\/override is refused to lecturer chen \(403\) and shown to registrar dlamini \(200\)/);
  assert.match(finding.description, /declares this function restricted in its own interface/);
  assert.ok(!/taken in a browser/.test(finding.description),
    'this ground is two fetches, and must not claim the browser reading the other one has');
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

/**
 * The second ground: discovery's reading of the rendered screen, per account.
 *
 * The fetched comparison above can only see a screen *refused* to the lesser role. That is how
 * UR_D02 was detected on a university registry and it is a real shape, but it is not the only
 * one. An application that serves the same screen to both roles and draws the privileged
 * control for only one of them is declaring the function restricted just as plainly, and two
 * fetches of that screen come back identical — on a client-rendered application both come back
 * as a shell naming nothing at all.
 *
 * Discovery reads every page in a real browser, for each account configured, so it holds the
 * difference the fetch cannot see. These tests assert that the check uses it, that it uses it
 * only where the reading puts each of the two identities on the side the finding says they are
 * on, and that a finding founded this way says so rather than borrowing the other ground's
 * words.
 */
const REGISTRAR_LABEL = REGISTRAR.label;
const LECTURER_LABEL = LECTURER.label;
const RENDERED = {
  controlName: 'Override grade', screenUrl: '/grades/override',
  shownTo: [REGISTRAR_LABEL], withheldFrom: [LECTURER_LABEL]
};

test("discovery's per-account reading founds the finding, and no screen is fetched", async () => {
  const asked = [];
  const scanner = {
    async request({ url, method = 'GET', testId }) {
      asked.push(`${method} ${url} [${testId}]`);
      return { allowed: true, status: 200, headers: { get: () => null }, responseBody: '{"ok":true}' };
    }
  };

  const result = await checkVerticalEscalation(scanner, { ...ASK, declaredRestrictedControl: RENDERED });

  assert.equal(result.findings.length, 1, result.reason ?? 'expected the finding to stand');
  assert.equal(result.findings[0].cweConfidence, 'confirmed');
  assert.match(result.findings[0].description,
    /the "Override grade" control is shown to registrar dlamini and withheld from lecturer chen/);
  assert.match(result.findings[0].description, /Both readings were taken in a browser/);
  assert.ok(!asked.some(request => request.includes(':screen-')),
    `the screen was fetched anyway: ${JSON.stringify(asked)}`);
  assert.equal(result.findings[0].exchanges.length, 1, 'the write alone founded it');
});

test('the endpoint enforcing its own gate is still a pass on the rendered ground', async () => {
  // The paired acceptance case. Without it a branch that always reported would pass every
  // assertion above.
  const scanner = {
    async request() {
      return { allowed: true, status: 403, headers: { get: () => null }, responseBody: '' };
    }
  };

  const result = await checkVerticalEscalation(scanner, { ...ASK, declaredRestrictedControl: RENDERED });

  assert.equal(result.findings.length, 0);
  assert.equal(result.ok, true);
  assert.match(result.detail, /the gate is on the endpoint/);
  assert.match(result.detail, /the "Override grade" control is shown to/);
});

test('a reading that does not separate these two identities is not used', async () => {
  // Each case puts one of the two identities on the wrong side, or leaves it off the reading
  // altogether. None of them says the lecturer is refused a control the registrar is offered,
  // so none of them may found a finding at `confirmed` — the fetch decides instead, and here
  // the screen opens for both roles, so the claim is withdrawn.
  const readings = [
    { ...RENDERED, shownTo: [REGISTRAR_LABEL, LECTURER_LABEL] },          // offered to the lesser role too
    { ...RENDERED, withheldFrom: [REGISTRAR_LABEL] },               // withheld from the privileged one
    // The registrar on both sides at once. Written because removing LECTURER from the list, as
    // the case above does, is rejected by the membership requirement instead — so the guard
    // against a contradictory reading had nothing testing it and its mutation passed.
    { ...RENDERED, withheldFrom: [LECTURER_LABEL, REGISTRAR_LABEL] },
    { ...RENDERED, shownTo: ['bursar ahmed'] },               // says nothing about the registrar
    { ...RENDERED, withheldFrom: ['bursar ahmed'] },          // says nothing about the lecturer
    { ...RENDERED, shownTo: [], withheldFrom: [LECTURER_LABEL] }    // shown to nobody
  ];

  for (const reading of readings) {
    const { scanner } = scannerThat(registry({ screenRefuses: false }));
    const result = await checkVerticalEscalation(scanner, { ...ASK, declaredRestrictedControl: reading });

    assert.equal(result.findings.length, 0, `founded a finding on ${JSON.stringify(reading)}`);
    assert.equal(result.inconclusive, true, `did not fall through on ${JSON.stringify(reading)}`);
    assert.match(result.reason, /not declaring this function restricted/);
  }
});
