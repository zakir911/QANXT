/**
 * The join between a planted defect and what the product reported.
 *
 * This code has been wrong seven times and had no tests. Each case below is named for the
 * fault it would have caught, with the run that found it, because the value of this file is
 * not coverage: it is that the next person changing the join has to decide, out loud, which
 * of these it is willing to break.
 *
 * The rule every case serves: **counting a non-detection as a detection is the worst
 * direction to be wrong in**, because nothing downstream questions a success.
 *
 *   node --test test-lab/scoring.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { matches, pathOf, firstPathIn, routeFromName, scoreDefects } from './scoring.mjs';

const defect = (over = {}) => ({
  id: 'D01', class: 'validation', severity: 'high', statement: 'a statement',
  routes: ['/account/reset'], keywords: ['token', 'sequential'], ...over
});

// ---------------------------------------------------------------- route matching

test('a route and a keyword together is a detection', () => {
  const m = matches(defect(), { route: '/account/reset', message: 'the reset token is sequential' });
  assert.equal(m.strength, 'route and wording');
});

test('a route alone is not a detection, and says which it is', () => {
  // The first run of this driver credited an unescaped-search-term defect to a finding that
  // said "term has no label tied to it" — true, same form, not that defect.
  const m = matches(defect(), { route: '/account/reset', message: 'nothing in this sentence' });
  assert.equal(m.strength, 'same screen, different subject');
});

test('wording with no route needs two keywords, not one', () => {
  assert.equal(matches(defect(), { route: '', message: 'the token' }), null);
  assert.equal(
    matches(defect(), { route: '', message: 'the token is sequential' }).strength,
    'wording only, no route');
});

test('a percent-encoded placeholder matches a ground truth written in braces', () => {
  // Measured: the product reported object-level authorization on /api/students/%7Bid%7D and
  // the ground truth said /api/students/{id}. A true detection went uncounted.
  const d = defect({ routes: ['/api/students/{id}'], keywords: ['owned by'] });
  const m = matches(d, { route: '/api/students/%7Bid%7D', message: 'a record owned by another' });
  assert.equal(m.strength, 'route and wording');
});

test('a percent-encoded character in a literal route segment still matches', () => {
  // The case above does not isolate the decoding, which is how it was written first: a brace
  // placeholder compiles to [^/]+, and %7bid%7d is a single non-slash segment, so it matched
  // with the decoding deleted. Mutation found that; reading it did not.
  //
  // A literal segment is where decoding is the only thing that can help.
  const d = defect({ routes: ['/reports/quarter one'], keywords: ['totals'] });
  assert.equal(
    matches(d, { route: '/reports/quarter%20one', message: 'the totals disagree' }).strength,
    'route and wording');
});

test('a colon placeholder and a brace placeholder are the same route', () => {
  const d = defect({ routes: ['/api/appointments/:id/cancel'], keywords: ['cancel'] });
  const m = matches(d, { route: '/api/appointments/{id}/cancel', message: 'reception may cancel' });
  assert.equal(m.strength, 'route and wording');
});

// -------------------------------------------------- the address is not evidence wording

test('a keyword matched out of the address in the message does not count', () => {
  // A defect about sequential reset tokens was credited to a finding that the reset form
  // accepts any username. Both are about /account/reset; only one is the defect. The word
  // "reset" was matching the quoted URL, so the route match and the keyword match were the
  // same fact counted twice.
  const d = defect({ routes: ['/elsewhere'], keywords: ['reset', 'account'] });
  assert.equal(matches(d, {
    route: '/elsewhere',
    message: 'POST http://host/account/reset accepted the submission'
  }).strength, 'same screen, different subject');
});

test('a keyword inside a credentialled address does not count either', () => {
  // The case above does not isolate the URL strip, and nor does the obvious fix of putting
  // the keyword in the host. Deleting the URL strip leaves both green, because the path
  // strip's character class contains `/` and `.`, so it already eats `//host/path` whole.
  // The two clauses overlap almost completely and the URL strip's only unique contribution
  // is the scheme and anything before the first character the path class excludes.
  //
  // Saying that plainly rather than contriving a test around it: the URL strip is kept
  // because it states the intent where a reader looks for it, and this is the shape that
  // genuinely needs it — `:` and `@` are outside the path class, so `secret@host` survives
  // path-stripping. A finding quoting a URL with credentials in it is not exotic.
  //
  // Found by mutation. Two readings of the same code missed it.
  const d = defect({ routes: ['/elsewhere'], keywords: ['billing', 'tokenstore'] });
  assert.equal(matches(d, {
    route: '/elsewhere',
    message: 'POST http://admin:billing@tokenstore.example/x accepted the submission'
  }).strength, 'same screen, different subject');
});

test('a query string in the address is stripped along with the path', () => {
  // The path strip stopped at the '?', so ?step=2&payeeId=pay-8 stayed in the text and
  // NB_D12 claimed a state-loss finding on the word "payee" out of an address.
  const d = defect({ routes: ['/somewhere'], keywords: ['payee', 'step'] });
  assert.equal(matches(d, {
    route: '/somewhere',
    message: 'opened /payments/transfer?step=2&payeeId=pay-8 and the field was empty'
  }).strength, 'same screen, different subject');
});

// ------------------------------------------- the oracle's own words are not the application's

test("the four absent-signal clauses carry nothing and are not matched", () => {
  // Defect 127. Every refused-submission failure ends with these four, verbatim, because one
  // function builds them. They describe what the page did NOT do and are identical across
  // every such failure, so they distinguish nothing — four false credits on the bank came
  // from exactly this, including "a rejected transfer still shows the success screen"
  // credited on the word `confirmation` inside "no confirmation is shown".
  const d = defect({ routes: ['/transfers'], keywords: ['confirmation', 'invalid'] });
  assert.equal(matches(d, {
    route: '/transfers',
    message: 'Expected the submission to be refused: the form is still shown; no field is '
      + 'marked invalid; no error message is shown; no confirmation is shown.'
  }).strength, 'same screen, different subject');
});

test("the application's own positive wording IS matched", () => {
  // The negative clauses are the oracle's; a message the application itself produced is
  // exactly what a keyword list should be read against.
  const d = defect({ routes: ['/transfers'], keywords: ['must be positive'] });
  assert.equal(matches(d, {
    route: '/transfers', message: 'messages: "Amount must be positive"'
  }).strength, 'route and wording');
});

test('the submitted-values clause is the test input, not the product on the defect', () => {
  // Defect 133. NB_D04 is the FX rate applied upside down; its keywords include `currency`,
  // and it was credited to a whitespace-validation failure because that form submits a field
  // called `currency`. A false detection created by making the product's message better.
  const d = defect({ routes: ['/payments/international'], keywords: ['currency', 'rate'] });
  assert.equal(matches(d, {
    route: '/payments/international',
    message: 'Expected a refusal. The submission: it sent GET with amount="   ", currency="EUR"'
  }).strength, 'same screen, different subject');
});

test('the submitted-values clause is stripped to the end, not to the next full stop', () => {
  // A submitted value contains full stops — amount="-250.00" — so stopping at the first would
  // leave `00", currency="eur"` behind with the keyword still in it.
  const d = defect({ routes: ['/x'], keywords: ['currency'] });
  assert.equal(matches(d, {
    route: '/x', message: 'Expected a refusal. The submission: it sent amount="-250.00", currency="EUR"'
  }).strength, 'same screen, different subject');
});

// ------------------------------------------------------------------ a stated weakness

test('a defect naming a CWE is only credited by evidence carrying it', () => {
  // A register serving national insurance numbers to everyone and a search field that does
  // not declare autocomplete are both "personal data" on /students, and the second was
  // credited as the first.
  const d = defect({ routes: ['/students'], keywords: ['personal data'], expectCwe: ['CWE-359'] });
  assert.equal(matches(d, {
    route: '/students', message: 'personal data is served here — CWE-359'
  }).strength, 'route and wording');
  assert.equal(matches(d, {
    route: '/students', message: 'personal data field has no autocomplete — CWE-1021'
  }).strength, 'same screen, different weakness');
});

test('a stated CWE with no route needs the weakness and two keywords', () => {
  const d = defect({ routes: ['/nope'], keywords: ['personal data', 'served'], expectCwe: ['CWE-359'] });
  assert.equal(matches(d, {
    route: '', message: 'personal data is served — CWE-359'
  }).strength, 'wording only, no route');
  assert.equal(matches(d, { route: '', message: 'personal data — CWE-359' }), null);
});

// ------------------------------------------------------- one finding, one defect

test('two defects resting on one finding are both voided, each naming the other', () => {
  // Defect 105's half. On the bank, a rule failing on /accounts/{id}/interest — "Credit
  // interest accrues on a 360-day year, not 365" — was credited to NB_D01, which is that
  // defect, AND to NB_D02, which is interest accruing on the pending balance. The day basis
  // says nothing about which balance was used.
  const one = { kind: 'defect', route: '/accounts/a-1/interest',
                message: 'credit interest accrues on a 360-day year, not 365' };
  const verdicts = scoreDefects([
    defect({ id: 'NB_D01', routes: ['/accounts/{id}/interest'], keywords: ['360-day', 'interest'] }),
    defect({ id: 'NB_D02', routes: ['/accounts/{id}/interest'], keywords: ['interest'] })
  ], [one], []);

  assert.deepEqual(verdicts.map(v => v.detected), [false, false]);
  assert.deepEqual(verdicts[0].contestedWith, ['NB_D02']);
  assert.deepEqual(verdicts[1].contestedWith, ['NB_D01']);
});

test('a defect takes its best-worded finding, whatever order the scan listed them in', () => {
  // The bank: NB_D26 matches the nickname reflection on /payees (two of its keywords) and the
  // reference reflection on /payments/transfer (one); NB_D27 matches only the reference.
  // Taking whichever came first voided both whenever the reference was listed first.
  const nickname = { kind: 'security finding', route: '/payees', message: "a payee's 'nickname' is reflected without encoding" };
  const reference = { kind: 'security finding', route: '/payments/transfer', message: "'reference' is reflected without encoding" };
  const d26 = defect({ id: 'NB_D26', routes: ['/payees', '/payments/transfer'], keywords: ['reflected', 'payee'] });
  const d27 = defect({ id: 'NB_D27', routes: ['/payments/transfer'], keywords: ['reflected'] });
  for (const order of [[nickname, reference], [reference, nickname]]) {
    const verdicts = scoreDefects([d26, d27], order, []);
    assert.deepEqual(verdicts.map(v => v.detected), [true, true]);
    assert.equal(verdicts[0].evidence.route, '/payees');
    assert.equal(verdicts[1].evidence.route, '/payments/transfer');
  }
});

test('a defect does not step sideways off shared evidence onto another equally weak match', () => {
  // Defect 207's first version chose the finding fewest other defects needed, and on the next
  // bank run NB_D14 (concurrent transfers overdrawing) was credited on a page that scrolls
  // sideways on a phone, matched on its route and the one generic word "check", because the
  // finding it shared with another defect was contested and the layout failure was not.
  const shared = { kind: 'test failure', route: '/pay', message: 'the balance check let a second payment through' };
  const layout = { kind: 'test failure', route: '/pay', message: 'fits a mobile screen: check failed, scrolls sideways' };
  const race = defect({ id: 'RACE', routes: ['/pay'], keywords: ['balance', 'check', 'overdraw'] });
  const other = defect({ id: 'OTHER', routes: ['/pay'], keywords: ['balance', 'second'] });
  for (const order of [[shared, layout], [layout, shared]]) {
    const verdicts = scoreDefects([race, other], order, []);
    const raceVerdict = verdicts.find(v => v.id === 'RACE');
    // Either it rests on the balance finding and the guard decides, or it is not credited:
    // never on the layout failure.
    if (raceVerdict.detected) assert.doesNotMatch(raceVerdict.evidence.message, /sideways/);
  }
});

test('between equally worded findings the first listed stands', () => {
  const first = { kind: 'test failure', route: '/x', message: 'the total is wrong' };
  const second = { kind: 'test failure', route: '/x', message: 'a total does not add up' };
  const verdicts = scoreDefects([defect({ id: 'T', routes: ['/x'], keywords: ['total'] })], [first, second], []);
  assert.equal(verdicts[0].evidence.message, first.message);
});

test('two defects on two different findings both stand', () => {
  // The paired acceptance case, per defect 92: a guard that voids everything is not a guard.
  const verdicts = scoreDefects([
    defect({ id: 'A', routes: ['/one'], keywords: ['first'] }),
    defect({ id: 'B', routes: ['/two'], keywords: ['second'] })
  ], [
    { kind: 'defect', route: '/one', message: 'the first thing is wrong' },
    { kind: 'defect', route: '/two', message: 'the second thing is wrong' }
  ], []);
  assert.deepEqual(verdicts.map(v => v.detected), [true, true]);
});

// ----------------------------------------------------------------- gaps are not detections

test('a gap is reported as surfaced and never counted as detected', () => {
  const verdicts = scoreDefects(
    [defect({ id: 'G', routes: ['/adjust'], keywords: ['adjustment'] })],
    [],
    [{ kind: 'coverage gap', route: '/adjust', message: 'the adjustment screen was not reached' }]);
  assert.equal(verdicts[0].detected, false);
  assert.equal(verdicts[0].surfacedAsGap, true);
  assert.match(verdicts[0].gap, /adjustment/);
});

test('a gap is not consulted once real evidence establishes the defect', () => {
  const verdicts = scoreDefects(
    [defect({ id: 'G', routes: ['/adjust'], keywords: ['adjustment'] })],
    [{ kind: 'defect', route: '/adjust', message: 'the adjustment is wrong' }],
    [{ kind: 'coverage gap', route: '/adjust', message: 'the adjustment screen was not reached' }]);
  assert.equal(verdicts[0].detected, true);
  assert.equal(verdicts[0].surfacedAsGap, false);
});

test('a weak-only match is flagged weak and not detected', () => {
  const verdicts = scoreDefects(
    [defect({ id: 'W', routes: ['/w'], keywords: ['nothing here'] })],
    [{ kind: 'defect', route: '/w', message: 'something else entirely' }], []);
  assert.equal(verdicts[0].detected, false);
  assert.equal(verdicts[0].weakOnly, true);
  assert.equal(verdicts[0].evidence.strength, 'same screen, different subject');
});

test('a strong match is preferred over a weak one for the reported evidence', () => {
  const verdicts = scoreDefects(
    [defect({ id: 'S', routes: ['/s'], keywords: ['the real thing'] })],
    [
      { kind: 'defect', route: '/s', message: 'something else' },
      { kind: 'defect', route: '/s', message: 'the real thing is broken' }
    ], []);
  assert.equal(verdicts[0].detected, true);
  assert.match(verdicts[0].evidence.message, /the real thing/);
});

test('a defect nothing matched is missed, with no evidence attached', () => {
  const verdicts = scoreDefects([defect({ id: 'M' })], [], []);
  assert.deepEqual(
    { detected: verdicts[0].detected, weakOnly: verdicts[0].weakOnly, evidence: verdicts[0].evidence },
    { detected: false, weakOnly: false, evidence: null });
});

// -------------------------------------------------------------------- the small helpers

test('pathOf reads a path out of an endpoint however it was written', () => {
  assert.equal(pathOf('POST https://host/api/pay?x=1'), '/api/pay');
  assert.equal(pathOf('/api/pay?x=1'), '/api/pay');
  assert.equal(pathOf('GET /api/pay'), '/api/pay');
  assert.equal(pathOf('not-a-path'), null);
  assert.equal(pathOf(null), null);
});

test('firstPathIn finds the first path in a sentence', () => {
  assert.equal(firstPathIn('the screen /schedule was not reached'), '/schedule');
  assert.equal(firstPathIn('nothing path-like'), null);
});

test('routeFromName reads the screen out of the product naming convention', () => {
  const forms = [{ name: 'Book', route: '/schedule' }];
  assert.equal(routeFromName('Page /patients: headings', forms), '/patients');
  assert.equal(routeFromName('Book: refuses End before Start', forms), '/schedule');
  assert.equal(routeFromName('Unknown: whatever', forms), null);
});

test('a screen whose own name holds a colon is still the route of its tests', () => {
  // The long journey's pages are named "Onboarding: References" and so on. Reading up to the
  // first colon found no screen called "Onboarding", and every failure on them went routeless.
  const forms = [
    { name: 'Onboarding', route: '/onboard' },
    { name: 'Onboarding: References', route: '/onboard/references' },
    { name: 'Onboarding: Referees', route: '/onboard/referees' }
  ];
  assert.equal(routeFromName('Onboarding: References: refuses an address with no @ in Referee email', forms), '/onboard/references');
  assert.equal(routeFromName('Onboarding: opens', forms), '/onboard', 'the shorter name still answers for its own tests');
  assert.equal(routeFromName('Onboarding: References', forms), '/onboard/references');
  assert.equal(routeFromName('Onboarding: Referencesx: whatever', forms), '/onboard', 'a name is matched whole, never as a prefix of a word');
});

test('an accessibility finding credits only an accessibility defect', () => {
  const validation = { id: 'CS_D01', class: 'validation', routes: ['/schedule'], keywords: ['end', 'start', 'before'] };
  const screenReader = { kind: 'test failure', route: '/schedule', name: 'Schedule: announces what it says after a submission (WCAG 4.1.3)',
    message: '1 of 1 message shown after submitting reaches no screen reader: "patient, start and end are required".' };
  const theDefect = { kind: 'defect', route: '/schedule', message: 'Schedule: accepts an invalid end (a cross-field rule)' };
  assert.equal(matches(validation, screenReader), null, 'the quoted labels are not evidence of a validation defect');
  const [verdict] = scoreDefects([validation], [screenReader, theDefect], []);
  assert.equal(verdict.detected, true);
  assert.equal(verdict.evidence.message, theDefect.message);

  // The paired control: the same finding still credits the defect it is about.
  const announced = { id: 'NB_D32', class: 'accessibility', routes: ['/schedule'], keywords: ['screen reader', 'announce'] };
  assert.equal(matches(announced, screenReader)?.strength, 'route and wording');
});

test('a failure is read by its test name as well as its message, and the screen name is not a subject', () => {
  const term = { id: 'LJ_D01', class: 'validation', routes: ['/loan'], keywords: ['term', '361', 'maximum'] };
  const failure = { kind: 'test failure', route: '/loan', screen: 'Loan application: Term',
    name: 'Loan application: Term: refuses 361 (one step above the maximum of 360) in Repayment term (months)',
    message: 'GET http://127.0.0.1:4980/loan accepted the submission: it answered 302 and redirected with nothing that reads as a rejection.' };
  assert.deepEqual(matches(term, failure).keywordHits, ['term', '361', 'maximum'], '"accepted the submission:" does not swallow the name');

  const inputs = { kind: 'test failure', route: '/loan', message: 'Expected it to be refused. The submission: it sent GET with term="361", maximum="x".' };
  assert.equal(matches(term, inputs).strength, 'same screen, different subject', 'the clause naming what was sent is still not evidence');

  const consent = { id: 'LJ_D05', class: 'validation', routes: ['/onboard/consents'], keywords: ['consent', 'without'] };
  const csrf = { kind: 'test failure', route: '/onboard/consents', screen: 'Onboarding: Consents',
    name: 'Onboarding: Consents: carries an anti-forgery token', message: 'Expected the element to exist on the page, but it does not.' };
  assert.deepEqual(matches(consent, csrf).keywordHits, [], 'the word came from the screen name');
  const titled = { kind: 'test failure', route: '/payments/confirm', name: 'Payment confirmation · Bank (/payments/confirm): has a site icon', message: 'the site icon answers 404.' };
  assert.deepEqual(matches({ id: 'X', class: 'false-success', routes: ['/payments/confirm'], keywords: ['confirmation'] }, titled).keywordHits, []);
});

test('a page test named by its title and address carries that address as its route', () => {
  assert.equal(routeFromName('Payment — confirm · Northwind Retail Bank (/payments/transfer): obeys PAYMENT_AMOUNT_MUST_BE_POSITIVE', []), '/payments/transfer');
});

test('a keyword is found from the start of a word, and a category is read as words', () => {
  const race = { id: 'NB_D14', class: 'state', routes: ['/t'], keywords: ['race', 'chronolog'] };
  assert.deepEqual(matches(race, { route: '/t', message: 'A malformed value returns a stack trace' }).keywordHits, []);
  assert.deepEqual(matches(race, { route: '/t', message: 'not chronological, a race' }).keywordHits, ['race', 'chronolog'], 'a stem still finds its word');
  const authz = { id: 'NB_D19', class: 'authorization', routes: ['/admin/freeze'], keywords: ['authoriz'] };
  assert.deepEqual(matches(authz, { route: '/admin/freeze', checkId: 'BrokenFunctionLevelAuthorization', message: 'okafor can POST it' }).keywordHits, ['authoriz']);
});

test('an oracle sentence that says where a check was made is not evidence of what it saw', () => {
  const d = { id: 'NB_D15', class: 'integrity', routes: ['/t'], keywords: ['order', 'confirmation'] };
  assert.deepEqual(matches(d, { route: '/t', message: 'which is where the flow goes when this step is completed in order, so the step' }).keywordHits, []);
  assert.deepEqual(matches(d, { route: '/t', message: 'after the confirmation step it led to was submitted the screen shows 37.41' }).keywordHits, []);
  assert.deepEqual(matches(d, { route: '/t', message: 'the order was taken twice' }).keywordHits, ['order'], 'the word itself still counts');
});

test('the product\'s own words after "accepted the submission:" are evidence', () => {
  const d = { id: 'LJ_D04', class: 'validation', routes: ['/onboard/references'], keywords: ['referee', 'email'] };
  const failure = { kind: 'test failure', route: '/onboard/references', name: 'refuses an address with no @',
    message: 'POST /onboard/references accepted the submission: it answered 303 with nothing that reads as a rejection. The browser refused it because Referee email is not an email address.' };
  assert.deepEqual(matches(d, failure).keywordHits, ['referee', 'email']);
});
