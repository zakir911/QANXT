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

test('the screen offering the control to the read-only account withdraws the claim', async () => {
  // Both copies of the screen carry the dispute form, so the application is offering this
  // write to the auditor and its succeeding is the application working as built.
  //
  // Two reads now, not one: "the page is served to you" and "this control is offered to you"
  // are different facts, and only the second makes a successful write unremarkable. The
  // clinic target plants the difference — /schedule is served to reception and the Cancel
  // control on it is withheld — and reading only the first lost that defect.
  const scanner = stub(answered(200, DISPUTE_FORM), answered(200, DISPUTE_FORM));

  const result = await checkReadOnlyWrite(scanner, { ...args, witnessUrl: '/disputes' });

  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /is served to auditor sima \(200\)/);
  assert.match(result.reason, /offers this control to them/);
  assert.equal(scanner.asked.length, 2, 'both copies of the screen are read, and no write is sent');
});

test('a control shown to the writer and withheld from the read-only account is the finding', async () => {
  // The clinic target's CS_D04, and the case the page-level gate lost. /schedule answers 200
  // to both, carries the cancel control for the clinician and not for reception, and the
  // endpoint behind it accepts reception's request.
  const SCHEDULE_FOR_CLINICIAN = '<h1>Schedule</h1><form method="post" action="/api/appointments/cancel">'
    + '<button>Cancel</button></form>';
  const SCHEDULE_FOR_RECEPTION = '<h1>Schedule</h1><p>No actions available.</p>';
  const scanner = stub(
    answered(200, SCHEDULE_FOR_RECEPTION),   // the screen as the read-only account
    answered(200, SCHEDULE_FOR_CLINICIAN),   // the same screen as the account that may write
    answered(200, FILED),                    // the write, as the read-only account
    answered(200, FILED),                    // the control write, as the writer
    answered(404, ''));

  const result = await checkReadOnlyWrite(scanner, {
    ...args, path: '/api/appointments/cancel', witnessUrl: '/schedule'
  });

  assert.equal(result.findings.length, 1, result.reason ?? 'expected the finding to stand');
  assert.equal(result.findings[0].cwe, 'CWE-269');
  assert.equal(result.findings[0].cweConfidence, 'confirmed');
});

test("discovery's reading of the rendered screen is confirmed, and no screen is fetched", async () => {
  // The case the whole chain exists for, and the one a fetch cannot answer. clinic-spa's
  // /schedule answers a 244-byte shell to a plain GET and draws Cancel afterwards, so both
  // fetched copies are identical and name no endpoint — which is why this check could only
  // report `likely` there, honestly, and why the evidence had to come from the browser.
  //
  // Discovery renders every page in a browser and now signs in as the other accounts even when
  // the session lives in the page, so it holds both readings, taken the same way as each other.
  // Preferred over the fetch rather than added to it: no screen request is sent at all, which
  // is what the request count below is asserting.
  //
  // The labels here were `clinician okafor` and `reception` when this was first written, while
  // the account under test is `auditor sima` — so it asserted a confirmed finding against an
  // account the evidence never mentions, and passed. That fixture was the defect, not the
  // assertion: see the test below it, which is the case the old fixture was accidentally
  // standing in for.
  const scanner = stub(
    answered(200, FILED),   // the write, as the read-only account
    answered(200, FILED),   // the control write, as the writer
    answered(404, ''));

  const result = await checkReadOnlyWrite(scanner, {
    ...args, path: '/api/appointments/apt-1/cancel', witnessUrl: '/schedule',
    declaredRestrictedControl: {
      controlName: 'Cancel', screenUrl: '/schedule',
      shownTo: ['customer okafor'], withheldFrom: ['auditor sima']
    }
  });

  assert.equal(result.findings.length, 1, result.reason ?? 'expected the finding to stand');
  assert.equal(result.findings[0].cweConfidence, 'confirmed',
    'the application itself said who may use the control, so this is not a guess from a role');
  assert.match(result.findings[0].description, /"Cancel" control is shown to customer okafor/);
  assert.match(result.findings[0].description, /withheld from auditor sima/);
  assert.match(result.findings[0].description, /Both readings were taken in a browser/);
  assert.ok(!scanner.asked.some(request => String(request.url ?? request).includes('/schedule')),
    `the screen was fetched anyway: ${JSON.stringify(scanner.asked)}`);
});

test('a reading that is not a comparison is ignored, and the fetch decides as before', async () => {
  // The paired acceptance case, chosen by what it has to rule out rather than by what is easy:
  // a branch that trusted any `declaredRestrictedControl` would read a control shown to
  // everybody as restricted. One account shown and none withheld is not a comparison, so this
  // has to fall through to the two fetched copies — which here name nothing, so it reports on
  // the configured role at `likely` exactly as it would with no reading at all.
  const SHELL = '<!doctype html><div id="root"></div>';
  const scanner = stub(
    answered(200, SHELL), answered(200, SHELL),
    answered(200, FILED), answered(200, FILED), answered(404, ''));

  const result = await checkReadOnlyWrite(scanner, {
    ...args, path: '/api/appointments/apt-1/cancel', witnessUrl: '/schedule',
    declaredRestrictedControl: {
      controlName: 'Cancel', screenUrl: '/schedule',
      shownTo: ['clinician okafor', 'reception'], withheldFrom: []
    }
  });

  assert.equal(result.findings.length, 1, result.reason ?? 'expected the role finding');
  assert.equal(result.findings[0].cweConfidence, 'likely');
  assert.match(result.findings[0].description, /No screen carrying this control was identified/);
});

test('a screen neither copy of which names the endpoint reports on the configured role', async () => {
  // This case asserted an abstention when it was first written, and that was wrong. It cost
  // clinic-spa its planted defect and the measurement said so: that target is client-rendered,
  // /schedule answers a 244-byte shell to a plain GET, and the Cancel control is drawn by
  // JavaScript afterwards — so neither copy can name the endpoint however the account differs.
  //
  // "Neither copy names it" is not "the application offers this to the account". It is *no
  // screen carrying this control was identified*, which is the case the no-witness branch
  // already existed for, and which already says in its own wording that the claim rests on the
  // configured role rather than on anything the application says. So it reports, at `likely`
  // rather than `confirmed`.
  //
  // The assertion was replaced rather than relaxed, and this comment is why: it encoded a
  // belief the next measurement contradicted.
  const SHELL = '<!doctype html><div id="root"></div><script src="/app.js"></script>';
  const scanner = stub(
    answered(200, SHELL),    // the screen as the read-only account: a shell
    answered(200, SHELL),    // the same shell as the account that may write
    answered(200, FILED),    // the write, as the read-only account
    answered(200, FILED),    // the control write, as the writer
    answered(404, ''));

  const result = await checkReadOnlyWrite(scanner, {
    ...args, path: '/api/appointments/cancel', witnessUrl: '/schedule'
  });

  assert.equal(result.findings.length, 1, result.reason ?? 'expected a finding on the role');
  assert.equal(result.findings[0].cweConfidence, 'likely',
    'not confirmed: no screen said so, only the configuration');
  assert.match(result.findings[0].description, /No screen carrying this control was identified/);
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

test('a reading that does not name the account under test decides nothing about it', async () => {
  // The case the fixture above was accidentally testing, now asked on purpose.
  //
  // A set difference over the accounts discovery mapped says the control is restricted to
  // somebody. It does not say it is restricted from *this* account. A control shown to the
  // customer and to the auditor and withheld from a clerk is a comparison, and reporting it as
  // the application declaring the auditor restricted is defect 121's false positive arriving
  // through better evidence: the auditor is shown the control on their own copy of the screen.
  //
  // So the reading is set aside and the fetch decides, exactly as it would with no reading at
  // all. Here both fetched copies carry the dispute form, so the claim is withdrawn.
  //
  // Two accounts and neither is the one under test, so the only thing that can set this
  // reading aside is the requirement that the account appear among those it was withheld from.
  // Written first with the auditor in `shownTo`, which the guard above it also rejects, so all
  // four mutations of the gate passed: each property has to be the only thing standing between
  // the fixture and the wrong answer or the fixture is not testing it.
  const scanner = stub(
    answered(200, DISPUTE_FORM),  // the screen, as the auditor
    answered(200, DISPUTE_FORM)); // the same screen, as the writer

  const result = await checkReadOnlyWrite(scanner, {
    ...args, witnessUrl: '/disputes',
    declaredRestrictedControl: {
      controlName: 'Raise', screenUrl: '/disputes',
      shownTo: ['customer okafor'], withheldFrom: ['clerk nilsen']
    }
  });

  assert.equal(result.findings.length, 0,
    'nothing in this reading says the control was withheld from the account under test');
  assert.equal(result.inconclusive, true);
  assert.match(result.reason, /offers this control to them/);
  assert.ok(scanner.asked.some(request => String(request).includes(':screen-')),
    'the fetch has to decide when the reading does not speak about this account');
});

test('a control withheld from every account is the no-witness case, not a restriction', async () => {
  // Shown to nobody and withheld from everybody, the account under test among them. That is a
  // control appearing on no copy of the screen, which establishes nothing about permission —
  // and if it founded a confirmed CWE-269 it would do so on every account at once.
  //
  // This is the half of the comparison requirement that needs its own fixture. The other half,
  // an empty `withheldFrom`, is already covered by the requirement that the account appear in
  // it, so the guard was cut down to the half that earns its place.
  const scanner = stub(answered(200, DISPUTE_FORM), answered(200, DISPUTE_FORM));

  const result = await checkReadOnlyWrite(scanner, {
    ...args, witnessUrl: '/disputes',
    declaredRestrictedControl: {
      controlName: 'Raise', screenUrl: '/disputes',
      shownTo: [], withheldFrom: ['auditor sima', 'customer okafor', 'clerk nilsen']
    }
  });

  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
  assert.ok(scanner.asked.some(request => String(request).includes(':screen-')),
    'with nobody shown the control there is nothing to compare, so the fetch decides');
});

test('a reading that puts the account in both lists establishes nothing', async () => {
  // Discovery classifies each account it read into exactly one of the two lists, so this
  // cannot come out of the producer as it stands. It is asserted anyway, because the gate is
  // the only thing between a reading and a confirmed CWE-269, and a reading that contradicts
  // itself must not be resolved in the direction of the finding.
  const scanner = stub(answered(200, DISPUTE_FORM), answered(200, DISPUTE_FORM));

  const result = await checkReadOnlyWrite(scanner, {
    ...args, witnessUrl: '/disputes',
    declaredRestrictedControl: {
      controlName: 'Raise', screenUrl: '/disputes',
      shownTo: ['customer okafor', 'auditor sima'], withheldFrom: ['auditor sima']
    }
  });

  assert.equal(result.findings.length, 0);
  assert.equal(result.inconclusive, true);
  assert.ok(scanner.asked.some(request => String(request).includes(':screen-')),
    'a contradictory reading falls through to the fetch rather than deciding');
});

test("the primary account's decorated label is recognised as the account it names", async () => {
  // Discovery writes the primary account as `the primary account (dr.okafor)` and the other
  // accounts as themselves, so a check comparing labels would never match the primary one —
  // and on a two-account application the primary IS the writer, whose presence in shownTo is
  // what stops the reading being read backwards. The username is matched inside the decoration
  // for exactly that reason.
  // So the account under test is the decorated primary and it is in `withheldFrom`: the
  // finding stands only if the decoration is recognised. Written the other way round first,
  // with the decoration in `shownTo`, where the withheld-membership requirement rejects it for
  // an unrelated reason and the mutation passed.
  const scanner = stub(
    answered(200, FILED),   // the write, as the account under test
    answered(200, FILED),   // the control write, as the writer
    answered(404, ''));

  const result = await checkReadOnlyWrite(scanner, {
    ...args,
    readonly: { ...auditor, username: 'sima.auditor' },
    witnessUrl: '/disputes',
    declaredRestrictedControl: {
      controlName: 'Raise', screenUrl: '/disputes',
      shownTo: ['clerk nilsen'], withheldFrom: ['the primary account (sima.auditor)']
    }
  });

  assert.equal(result.findings.length, 1, result.reason ?? 'expected the finding to stand');
  assert.equal(result.findings[0].cweConfidence, 'confirmed');
  assert.ok(!scanner.asked.some(request => String(request).includes(':screen-')),
    `the reading answered it, so no screen should have been fetched: ${JSON.stringify(scanner.asked)}`);
});
