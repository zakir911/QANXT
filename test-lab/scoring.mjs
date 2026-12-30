/**
 * How a planted defect is joined to what the product reported.
 *
 * Lifted out of `run-target.mjs` so it can be tested. It had no tests at all, and it has
 * been wrong **seven** times — each fault found by eye, while reading a run's output and
 * disbelieving a number:
 *
 *   104, 105  the join that scores detections was wrong in three ways at once, two of them
 *             inflating the rate and one deflating it.
 *   127       four false credits on the banking target from the four "no error message is
 *             shown" clauses every refused-submission failure ends with, identically.
 *   131/133   NB_D04, the FX rate applied upside down, credited to a whitespace-validation
 *             failure because the form it was on submits a field called `currency`.
 *   the rest  a defect about sequential reset tokens credited to a finding that the reset
 *             form accepts any username (same route, different subject); a percent-encoded
 *             `{id}` not matching a ground truth written `{id}`; and `?step=2&payeeId=pay-8`
 *             left in the text so NB_D12 matched the word "payee" out of an address.
 *
 * A measurement that has been wrong seven times cannot be read without tests, and every
 * number in `verification/` rests on this file. The rule it exists to enforce: **counting a
 * non-detection as a detection is the worst direction to be wrong in**, because nothing
 * downstream questions a success.
 */

function decodeRoute(route) {
  try { return decodeURIComponent(String(route)); } catch { return String(route); }
}

/**
 * Does a failure or finding describe this planted defect?
 *
 * Route first, because a route is a fact and prose is an opinion — the freight run spent
 * two rounds crediting defects from keyword matches that turned out to be about a
 * different screen. A keyword match alone is recorded as weak and shown as such rather
 * than counted silently.
 */
export function matches(defect, evidence) {
  // Decoded, because a template in an address arrives percent-encoded.
  //
  // The product reported an object-level authorization failure on
  // `/api/students/%7Bid%7D` and the ground truth names `/api/students/{id}`. Those are the
  // same route and the join called it wording-only, so a true detection went uncounted for a
  // third distinct reason after the two in the commit before this one. Braces are also read
  // as a placeholder here, the way `:id` already was: a ground truth written in either
  // notation has to match evidence written in either.
  const route = decodeRoute(evidence.route ?? '').toLowerCase();
  const raw = [evidence.message, evidence.asserts, evidence.name, evidence.code, evidence.checkId]
    .filter(Boolean).join(' ').toLowerCase();
  // The screen's own name, which the route already answers for. "Onboarding: Consents: carries
  // an anti-forgery token" read "consent" out of the screen's name and credited a consent
  // defect to an anti-forgery check that could not even run, for the reason addresses are
  // stripped below: a word naming where the evidence is is not a word about what it says.
  const screen = evidence.screen ? `${String(evidence.screen).toLowerCase()}:` : null;
  const ownWords = (part) => {
    // A category is words run together — "BrokenFunctionLevelAuthorization" — and NB_D19's
    // credit rested on finding "authoriz" inside it. Split, it is found at the start of a word.
    const lower = String(part).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().trim();
    if (screen && lower.startsWith(screen)) return lower.slice(screen.length);
    // A page's own tests open with its title and address, "Payment confirmation · Northwind
    // Retail Bank (/payments/confirm): …", which is the screen's name in another form: NB_D33,
    // a rejected payment shown as a success, read "confirmation" out of it on a favicon test.
    return lower.replace(/^[^:]*\(\/[^)\s]*\)\s*:/, ' ').replace(/^page\s+\/[^\s:]*\s*:/, ' ');
  };

  // Addresses are removed before the words are read.
  //
  // Evidence quotes the address it is about — "POST http://host/account/reset accepted the
  // submission" — and a defect's keyword list naturally contains words from its own route.
  // So "reset" matched the URL rather than the finding's subject, and the route match and
  // the keyword match were the same fact counted twice.
  //
  // Measured: a defect about password-reset tokens being sequential was credited to a
  // finding that the reset form accepts any username. Both are about /account/reset, only
  // one is the defect, and the run reported it as detected. Counting a non-detection as a
  // detection is the worst direction for this measurement to be wrong in, because nothing
  // downstream questions a success.
  //
  // The same argument reaches one clause further. A failure now ends with what the submission
  // actually carried — "The submission: it sent GET with amount=\"   \", currency=\"EUR\"" —
  // which is defect 131 and is right: a refusal that does not name the value it should have
  // refused cannot be acted on, and three defects claimed one message without it.
  //
  // Those are the test's **inputs**, not the product's words about a defect, and a defect's
  // keyword list naturally contains the names of the fields on its own form exactly as it
  // contains words from its own route. Measured the first run after 131 landed: NB_D04 is the
  // FX rate applied upside down, its keywords include `currency`, and it was credited to a
  // whitespace-validation failure on the international payment form because that form submits
  // a field called `currency`. A false detection created by making the product's own message
  // better, which is the worst way to earn one.
  // Each field is cleaned on its own and only then joined. The strips below run to the end of
  // what they are given, and run over the joined text they ran past the message into the test's
  // own name: "accepted the submission: it answered 302" took "Term: refuses 361 (one step above
  // the maximum of 360)" with it, and the failure that is LJ_D01 scored no keyword at all.
  const clean = (part) => ownWords(part)
    .replace(/https?:\/\/[^\s"']+/g, ' ')
    // The path and its query together. The path strip stopped at the '?', so
    // `/payments/transfer?step=2&payeeId=pay-8` left `?step=2&payeeId=pay-8` in the text and
    // NB_D12 claimed a state-loss finding on the word "payee" out of an address. An address
    // is not evidence wording, and this is neutral about which defect wins: it removes a
    // keyword's chance of matching, never adds one.
    .replace(/\/[a-z0-9._~\-/{}]+(\?[^\s"']*)?/g, ' ')
    // To the end of the string, not to the next full stop: a submitted value contains them
    // — `amount="-250.00"` — and stopping at the first would leave `00", currency="eur"`
    // behind with the keyword still in it. The clause is always last.
    // Only the clause that opens a sentence — ". The submission: it sent GET with amount=…" —
    // which is the test's inputs. "accepted the submission: it answered 303" is the product's
    // words about what happened and stays.
    .replace(/(^|[.!?]\s+)the submission:.*$/s, ' ')
    // And the signal clauses that say a signal was *absent*.
    //
    // Every refused-submission failure ends with the same four, verbatim, because one function
    // builds them: whether the form is still there, and that no field was marked invalid, no
    // error message was shown, no confirmation was shown. They describe what the page did
    // *not* do, they are identical across every such failure, and they therefore carry nothing
    // that distinguishes one defect from another — which is the only thing a keyword match is
    // for.
    //
    // Four false credits on the banking target came from exactly this, and each read as a
    // detection: NB_D02 and NB_D34 (defect 127), NB_D04 (defect 133), and NB_D33, which is
    // "a rejected transfer still shows the success screen" credited to a whitespace-validation
    // failure because "no confirmation is shown" contains the word `confirmation`.
    //
    // The *positive* forms are left alone and matched, because they are the application's own
    // words rather than the oracle's: `messages: "Amount must be positive"` is exactly the
    // evidence a keyword list should be read against.
    .replace(/the form is (still shown|present but hidden|gone)/g, ' ')
    .replace(/no field is marked invalid/g, ' ')
    .replace(/no error message is shown/g, ' ')
    .replace(/no confirmation is shown/g, ' ')
    // Where a wizard's check was made, not what it saw: "after the confirmation step it led to
    // was submitted the screen shows 37.41" is NB_D11's truncation, and NB_D33 — a rejected
    // payment that still shows its success screen — claimed it on "confirmation".
    .replace(/(after )?the confirmation step it led to/g, ' ')
    // The skipped-step oracle's own sentence, the same on every wizard: "which is where the flow
    // goes when this step is completed in order". NB_D15, a debit taken before the payee is
    // validated, was credited to it on "order".
    .replace(/when this step is completed in order/g, ' ');
  const text = [evidence.message, evidence.asserts, evidence.name, evidence.code, evidence.checkId]
    .filter(Boolean).map(clean).join(' ');
  // A defect names every route its evidence can legitimately appear on: the screen a user
  // meets it through as well as the endpoint behind it. Recording only the endpoint hid a
  // true detection — "Schedule: refuses End before Start" is about /schedule, and the
  // planted route said /api/appointments.
  const routeHit = route !== '' && defect.routes.some(candidate => {
    const pattern = candidate.toLowerCase()
      // Placeholders first, in both notations, then everything left is literal.
      .replace(/\{[a-z0-9_]+\}/gi, '\u0000')
      .replace(/:[a-z0-9_]+/gi, '\u0000')
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\u0000/g, '[^/]+');
    return new RegExp(`^${pattern}$`).test(route.split('?')[0]);
  });
  // An accessibility finding is a claim about accessibility, and credits only an accessibility
  // defect. It quotes what the screen showed — clinic-spa's "patient, start and end are
  // required", carried by a failure saying that message reaches no screen reader — and those
  // quoted labels are exactly a validation defect's keywords. CS_D01, an end time accepted
  // before the start, was credited to that screen-reader failure on "start" and "end" over the
  // finding that is CS_D01, "Schedule: accepts an invalid end", which names one of them. This
  // can only take a credit away, never give one.
  if (defect.class !== 'accessibility' && /\bwcag\b|screen reader|assistive technolog/.test(raw)) return null;
  // From the start of a word. Keywords are stems — "chronolog" is meant to find chronological —
  // but a substring found anywhere let NB_D14's "race" (two transfers racing past the balance
  // check) match "stack trace", and the concurrency defect claimed the stack-trace finding that
  // is NB_D30, voiding both.
  const keywordHits = defect.keywords.filter(k => new RegExp(`(^|[^a-z0-9])${k.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(text));

  // A defect may name the weakness its evidence has to carry, and when it does that is the
  // join rather than the prose.
  //
  // Keywords cannot tell two subjects apart when both are about the same thing on the same
  // screen. A register that serves national insurance numbers to everyone and a search field
  // that does not declare `autocomplete` are both "personal data" on /students, and the
  // second was credited as the first. A CWE is a claim about which weakness this is, so a
  // defect that states one is only credited by evidence that carries it.
  //
  // Optional on purpose: the other targets' ground truth does not state one, and adding this
  // must not silently restate their scores. Where a defect names a CWE and the evidence
  // carries a different one, the match is downgraded rather than dropped, so the report still
  // shows that something was found on that screen.
  const expected = (defect.expectCwe ?? []).map(c => String(c).toLowerCase());
  if (expected.length > 0) {
    const carries = expected.some(cwe => raw.includes(cwe));
    if (routeHit && carries && keywordHits.length) {
      return { strength: 'route and wording', keywordHits };
    }
    if (routeHit) return { strength: 'same screen, different weakness', keywordHits };
    if (carries && keywordHits.length >= 2) return { strength: 'wording only, no route', keywordHits };
    return null;
  }

  if (routeHit && keywordHits.length) return { strength: 'route and wording', keywordHits };
  // Route alone is not a detection. On an application with two forms, every piece of
  // evidence about either of them matches the route of whatever was planted there: the
  // first run of this driver credited an unescaped-search-term defect to a finding that
  // said "term has no label tied to it", which is true, is about the same form, and is
  // not that defect.
  if (routeHit) return { strength: 'same screen, different subject', keywordHits };
  if (keywordHits.length >= 2) return { strength: 'wording only, no route', keywordHits };
  return null;
}


/**
 * Which screen a piece of evidence is about.
 *
 * A test case is named "<form name>: <what it checks>" and a page test "Page <route>: ...",
 * so the name carries the screen. That is a convention of the product's own naming rather
 * than a field, which is worth saying plainly: when it changes, this stops working and the
 * verdicts fall back to wording, which is visible in the report rather than silent.
 */
/** The first thing in `text` that looks like a path, without its query string. */
export function firstPathIn(text) {
  const match = /(\/[A-Za-z0-9._~\-/]*)/.exec(String(text ?? ''));
  return match ? match[1] : null;
}

/** The path of an endpoint, however it was written down. */
export function pathOf(endpoint) {
  if (!endpoint) return null;
  const text = String(endpoint).replace(/^[A-Z]+\s+/, '');
  try { return new URL(text).pathname; } catch { /* not absolute */ }
  const path = text.split('?')[0];
  return path.startsWith('/') ? path : null;
}

export function routeFromName(name, forms) {
  const text = String(name ?? '').trim();
  const page = /^Page\s+([^\s:]+)/.exec(text);
  if (page) return page[1];
  // A page's own tests are named by its title and its address: "Payment — confirm · Northwind
  // Retail Bank (/payments/transfer): obeys PAYMENT_AMOUNT_MUST_BE_POSITIVE". The address was not
  // read, so every page-level business rule failure was routeless and could never be credited,
  // and NB_D10's negative amount went to a required-field failure on the word "amount" instead.
  const titled = /^[^:]*\((\/[^)\s]*)\)\s*:/.exec(text);
  if (titled) return titled[1];
  return screenFromName(text, forms)?.route ?? null;
}

/** The screen a test or defect is named after, by the longest screen name it starts with. */
export function screenFromName(name, forms) {
  const text = String(name ?? '').trim();
  // The longest screen name the test's name starts with. A screen's own name can hold a colon
  // — a journey's pages are "Onboarding: References", "Onboarding: Consents" — and reading up
  // to the first colon looked for a screen called "Onboarding", found none, and left every
  // failure on those pages without a route. A failure without a route can never be a
  // detection, so the long journey's two server-side validation defects were credited to an
  // autocomplete note and an anti-forgery finding instead, while the failures that are those
  // defects sat unread.
  const form = forms
    .filter(f => f.name && (text === f.name || text.startsWith(`${f.name}:`)))
    .sort((a, b) => b.name.length - a.name.length)[0];
  return form ?? null;
}

/**
 * Every planted defect's verdict, and the shared-evidence guard over the lot.
 *
 * `evidence` is what the product reported and may be credited. `gapEvidence` is what it
 * named as seen-but-unjudged, kept separate so a gap can never be read as a detection by
 * accident.
 */
export function scoreDefects(defects, evidence, gapEvidence) {
  const target = { defects };
  const hitsOf = target.defects.map(defect => evidence
    .map(item => ({ item, match: matches(defect, item) }))
    .filter(entry => entry.match));
  // Among a defect's matches, the best-worded one: the most of its keywords.
  //
  // `strong[0]` was the choice, which is whichever matching finding the scan happened to list
  // first. On the bank NB_D26 — a nickname reflected on the payment screens — matches both the
  // nickname reflection on /payees and the reference reflection on /payments/transfer, because
  // its routes include that page. In one run the nickname came first and both NB_D26 and NB_D27
  // were credited; in the next the reference came first, NB_D26 took the finding NB_D27 also
  // rests on, and the guard below voided both. The nickname finding names two of NB_D26's
  // keywords and the reference finding one, so preferring the better-worded match settles it
  // whatever the order.
  //
  // Not "the finding fewest other defects need", which was the first version of this fix and was
  // wrong: it let a defect step sideways off a shared finding onto any other equally weak one,
  // and on the next bank run NB_D14 — concurrent transfers overdrawing an account — was credited
  // on a page that scrolls sideways on a phone, and NB_D12 on a duplicate-submission failure that
  // is NB_D13's evidence. Both matched on the route and one generic keyword. A defect now moves
  // off its first-listed match only to strictly better-worded evidence; between equally worded
  // matches the old choice stands, and so does the guard's verdict on it.
  const verdicts = target.defects.map((defect, index) => {
    const hits = hitsOf[index];
    const strong = hits.filter(h => h.match.strength === 'route and wording');
    const bestWorded = strong.reduce((best, h) =>
      best === undefined || h.match.keywordHits.length > best.match.keywordHits.length ? h : best, undefined);
    const chosen = (bestWorded ?? hits[0]);
    const surfaced = strong.length > 0 ? null : gapEvidence
      .map(item => ({ item, match: matches(defect, item) }))
      .find(entry => entry.match?.strength === 'route and wording');
    return {
      id: defect.id, class: defect.class, severity: defect.severity, routes: defect.routes,
      statement: defect.statement,
      detected: strong.length > 0,
      // Named by the product as something it saw and could not judge, with the reason.
      surfacedAsGap: Boolean(surfaced),
      gap: surfaced ? surfaced.item.message : null,
      weakOnly: strong.length === 0 && hits.length > 0,
      evidence: chosen ? {
        kind: chosen.item.kind, strength: chosen.match.strength,
        route: chosen.item.route ?? null,
        message: (chosen.item.message ?? '').slice(0, 220)
      } : null
    };
  });
  // One piece of evidence establishes one defect.
  //
  // Nothing stopped a single finding being the sole support for two, and on the banking target
  // it was: a rule failing on /accounts/{id}/interest — "Credit interest accrues on a 360-day
  // year, as the product terms state, not on 365" — was credited to NB_D01, which is that
  // defect, and to NB_D02, which is interest accruing on the pending balance rather than the
  // cleared one. The day basis says nothing about which balance was used. Same route, and
  // NB_D02's keyword list contains "interest", so route and wording both matched.
  //
  // Where two defects rest on one finding the measurement cannot say which it is about, so
  // **neither is counted** and both are reported as contested, naming the other. That is the
  // conservative direction, and this file's own rule is that counting a non-detection as a
  // detection is the worst direction to be wrong in: nothing downstream questions a success.
  // A reader seeing two defects claim one finding can judge it; a reader seeing two detections
  // cannot.
  const evidenceKey = (v) => v.evidence
    ? `${v.evidence.kind}|${v.evidence.route ?? ''}|${v.evidence.message}` : null;
  const claimants = new Map();
  for (const v of verdicts) {
    if (!v.detected) continue;
    const key = evidenceKey(v);
    if (key === null) continue;
    claimants.set(key, [...(claimants.get(key) ?? []), v.id]);
  }
  for (const v of verdicts) {
    if (!v.detected) continue;
    const others = (claimants.get(evidenceKey(v)) ?? []).filter(id => id !== v.id);
    if (others.length === 0) continue;
    v.detected = false;
    v.contestedWith = others;
  }
  return verdicts;
}

/**
 * What the product concluded, in the shape the join reads: its defects, structural findings,
 * security findings and coverage gaps, as the API returned them. One copy, used by the driver
 * after a run and by `rescore.mjs` over a run already finished, so a change to how evidence is
 * read can be measured against every saved run before it is trusted.
 */
export function conclusionsFrom({ defectList, findingList, securityList, gapList, screens }) {
return {
  // A defect carries the form it was correlated to, which is the route it is about.
  // Reading a `route` field it does not have left every defect routeless, and the two
  // reflected-input defects the engine had correctly raised as critical went uncredited.
  defects: defectList.map(d => ({
    severity: d.severity,
    route: screens.find(f => f.id === d.applicationFormId)?.route
      ?? routeFromName(d.title, screens),
    screen: screenFromName(d.title, screens)?.name ?? null,
    message: (d.title ?? d.summary ?? d.message ?? '').slice(0, 300)
  })),
  structural: findingList.map(f => ({ code: f.code, severity: f.severity, route: f.route ?? null,
    message: (f.message ?? '').slice(0, 300) })),
  // A security finding names its endpoint and the parameter it was found on; the route
  // is the endpoint's path.
  security: securityList.map(s => ({
    severity: s.severity,
    checkId: s.category ?? s.checkId ?? s.code,
    route: pathOf(s.endpoint),
    parameter: s.parameter ?? null,
    message: [s.title, s.parameter ? `parameter "${s.parameter}"` : null, s.cwe]
      .filter(Boolean).join(' — ').slice(0, 300)
  })),
  gaps: gapList.map(g => ({
    category: g.category, status: g.status,
    // A gap names what is missing in prose, and a gap about a route carries the path in
    // that prose rather than in a field of its own.
    route: firstPathIn(g.missing) ?? firstPathIn(g.reason) ?? routeFromName(g.formName, screens),
    message: [g.missing, g.reason].filter(Boolean).join(' — ').slice(0, 400)
  }))
};
}

/** The run's failures and the conclusions as evidence, and the gaps kept apart from it. */
export function evidenceOf(failures, conclusions) {
  return {
    evidence: [
      ...failures.map(f => ({ ...f, kind: 'test failure' })),
      ...conclusions.defects.map(d => ({ ...d, kind: 'defect' })),
      ...conclusions.structural.map(f => ({ ...f, kind: 'structural finding' })),
      ...conclusions.security.map(s => ({ ...s, kind: 'security finding' }))
    ],
    // Gaps are matched separately and never mixed in with evidence, so a gap can never be
    // read as a detection by accident.
    gapEvidence: conclusions.gaps.map(g => ({ ...g, kind: 'coverage gap' }))
  };
}
