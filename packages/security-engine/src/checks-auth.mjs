/**
 * Authentication and session management.
 *
 * These are the checks most likely to be run against an application someone cares about,
 * and the ones most likely to be destructive if written carelessly. Two rules shape every
 * check below:
 *
 *   The credentials are synthetic. Nothing here tries a real password, a leaked-password
 *   list, or a name harvested from anywhere. The usernames are the lab's own, and the one
 *   check that submits wrong passwords submits a fixed, small number of them against a
 *   synthetic account.
 *
 *   A lockout probe is bounded and declared. `checkAccountLockout` sends exactly
 *   `attempts` requests — six by default, one more than a conventional threshold — and
 *   says so in the finding. That is enough to observe whether a threshold exists and few
 *   enough that it is not a load test. The brief forbids DDoS and load attacks as part of
 *   security scanning, and an unbounded "keep going until something breaks" loop is one.
 */
import { SECURITY_RISK } from './scope-guard.mjs';
import { SeverityFactors, confidenceFrom } from './severity.mjs';
import { authHeaders, isSignedIn, credentialFrom } from './credentials.mjs';
import { at } from './target-url.mjs';
import {
  dedupe, readSignInForm, readSignOut, setCookieStringsFrom, SESSION_WITNESS_PATHS, SIGN_OUT_PATHS
} from './engine.mjs';
import { plural } from './plural.mjs';
import { stateChangeAccepted } from './checks-request.mjs';

/**
 * How many addresses the sign-out check will ask about before giving up on finding one that
 * can tell a signed-in reader from an anonymous one. Two requests each, and the walk stops
 * at the first witness, so this is the worst case for an application that has none.
 */
const MAX_WITNESS_CANDIDATES = 14;

/** A username that cannot exist, used to draw the comparison for enumeration. */
const ABSENT_USER = 'qanxt-nonexistent-user-6f2a9c';

/**
 * Reduces a response to the parts that could carry an enumeration signal.
 *
 * Comparing two response bodies byte for byte does not work, and getting this wrong is how
 * a scanner earns its reputation. Any application that returns a request id, a nonce, a
 * CSRF token or a timestamp produces two different bodies for two identical requests, and
 * a byte comparison calls that enumeration. Equally, an application that echoes the
 * submitted username back — "Sign-in failed for alice" — differs between the two probes for
 * a reason that has nothing to do with whether the account exists.
 *
 * So the shape is: the status, the sorted key paths, and the values of the fields that
 * actually carry meaning about *why* the request failed, with the submitted username
 * replaced by a placeholder and long or high-entropy values dropped.
 */
const MEANINGFUL_KEYS = new Set(['error', 'code', 'reason', 'message', 'detail', 'error_description']);
const HIGH_ENTROPY = /^[A-Za-z0-9_\-]{16,}$/;

function keyPaths(value, prefix = '', out = []) {
  if (value === null || typeof value !== 'object') return out;
  for (const key of Object.keys(value).sort()) {
    out.push(`${prefix}${key}`);
    keyPaths(value[key], `${prefix}${key}.`, out);
  }
  return out;
}

export function responseShape(result, submittedUsername) {
  const body = result.responseBody;
  const mask = text => String(text)
    .replaceAll(submittedUsername, '<username>')
    .replace(/\b\d{4}-\d{2}-\d{2}T[\d:.]+Z?\b/g, '<timestamp>');

  const meaningful = {};
  const walk = (value, prefix = '') => {
    if (value === null || typeof value !== 'object') return;
    for (const [key, inner] of Object.entries(value)) {
      if (MEANINGFUL_KEYS.has(key) && typeof inner === 'string' && !HIGH_ENTROPY.test(inner)) {
        meaningful[`${prefix}${key}`] = mask(inner);
      }
      walk(inner, `${prefix}${key}.`);
    }
  };
  if (typeof body === 'object' && body !== null) {
    walk(body);
  } else if (typeof body === 'string') {
    // Not JSON. Mask and keep it, but only up to a bound: a whole HTML page compared
    // literally is the byte comparison this function exists to avoid.
    meaningful.text = mask(body).slice(0, 400);
  }

  return {
    status: result.status,
    keys: typeof body === 'object' && body !== null ? keyPaths(body) : [],
    meaningful
  };
}

/**
 * User enumeration — the application says whether the *account* was wrong or the
 * *password* was.
 *
 * Detection compares two failures rather than reading one, because a single 401 says
 * nothing. Status, body and a coarse timing band are all compared; only the first two
 * are ever reported as confirmed, since timing alone on a local lab is noise.
 */
/** How much slower every known-name answer must be than every unknown one before timing is reported. */
export const TIMING_MARGIN_MS = 150;

export async function checkUserEnumeration(scanner, { baseUrl, path = '/api/session', knownUser, testId = 'SECA-ENUM' }) {
  // Submitted the way the application's own form does. A hand-rolled JSON POST to a
  // guessed endpoint is refused by an anti-forgery guard before the sign-in logic sees it,
  // and two identical refusals compare equal — which reads as "the application gives the
  // same answer for both usernames", the opposite of a finding, for a reason that has
  // nothing to do with enumeration.
  const attempt = async (username, label) => scanner.submitSignIn(
    baseUrl, username, 'qanxt-deliberately-wrong-password',
    { as: label, testId: `${testId}:${label}`,
      note: 'a deliberately failing sign-in, used only to compare the two answers' });

  const real = await attempt(knownUser, 'known-username');
  if (!real.allowed) return { skipped: true, decision: real.decision, findings: [] };
  const absent = await attempt(ABSENT_USER, 'absent-username');
  if (!absent.allowed) return { skipped: true, decision: absent.decision, findings: [] };

  // Both have to fail, or the comparison is about something else entirely.
  if (real.status === 200 || absent.status === 200) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `One of the two deliberately wrong sign-ins succeeded (${real.status}/${absent.status}), `
               + 'so these answers are not comparable.' };
  }

  const realShape = responseShape(real, knownUser);
  const absentShape = responseShape(absent, ABSENT_USER);

  const sameStatus = realShape.status === absentShape.status;
  const sameKeys = JSON.stringify(realShape.keys) === JSON.stringify(absentShape.keys);
  const sameMeaning = JSON.stringify(realShape.meaningful) === JSON.stringify(absentShape.meaningful);

  if (sameStatus && sameKeys && sameMeaning) {
    // The words agree. Does the time? An application that hashes the password only when the
    // account exists answers a known name measurably later, and that alone tells the names
    // apart. Two more of each, alternating so drift in the server's load lands on both, and a
    // finding only when the two sets do not overlap by a clear margin: every known-name answer
    // slower than every absent-name answer by TIMING_MARGIN_MS or more. Anything closer is
    // noise on a shared network and is not reported.
    const known = [real]; const unknown = [absent];
    for (let i = 2; i <= 3; i++) {
      const k = await attempt(knownUser, `known-username-${i}`);
      const u = await attempt(ABSENT_USER, `absent-username-${i}`);
      if (!k.allowed || !u.allowed) break;
      known.push(k); unknown.push(u);
    }
    const ms = r => (Number.isFinite(r?.durationMs) ? r.durationMs : null);
    const kt = known.map(ms); const ut = unknown.map(ms);
    if (known.length === 3 && [...kt, ...ut].every(t => t !== null) && Math.min(...kt) - Math.max(...ut) >= TIMING_MARGIN_MS) {
      return { skipped: false, findings: [{
        category: 'UserEnumeration',
        title: 'The sign-in answers an existing account measurably later than an unknown one',
        endpoint: path, httpMethod: 'POST', parameter: 'username', observedAsRole: 'unauthenticated',
        description: `Both failures read the same, but three failed sign-ins for an existing username took ${kt.join(', ')} ms and three `
          + `for a username that does not exist took ${ut.join(', ')} ms, alternating. Every one of the first is at least `
          + `${Math.min(...kt) - Math.max(...ut)} ms slower than every one of the second.`,
        impact: 'Timing alone tells an attacker which accounts exist.',
        remediation: 'Do the same work for an unknown account as for a known one: check the password against a dummy hash when the account does not exist.',
        cwe: 'CWE-208', cweConfidence: 'likely', owaspApiCategory: 'API2:2023', owaspWebCategory: 'A07:2021',
        severityFactors: new SeverityFactors('straightforward', 'minimal', 'none', 'nonSensitive', 'public'),
        confidence: confidenceFrom({ reproduced: true, corroborated: false, unambiguous: false }),
        exchanges: [...known, ...unknown]
      }] };
    }
    return { skipped: false, findings: [], ok: true,
             detail: `both answered ${real.status} with the same shape and the same stated reason`
               + (known.length === 3 && kt.every(t => t !== null) ? `, in overlapping times (${kt.join('/')} ms against ${ut.join('/')} ms)` : '') };
  }

  const differing = [
    sameStatus ? null : `status ${real.status} vs ${absent.status}`,
    sameKeys ? null : 'response fields',
    sameMeaning ? null : 'the stated reason for the failure'
  ].filter(Boolean);

  return {
    skipped: false,
    findings: [{
      category: 'UserEnumeration',
      title: 'The sign-in endpoint distinguishes an unknown account from a wrong password',
      endpoint: path, httpMethod: 'POST', parameter: 'username', observedAsRole: 'unauthenticated',
      description: `A failed sign-in for an existing username and a failed sign-in for a username that `
        + `does not exist differ by ${differing.join(' and ')}. The submitted username was replaced by a `
        + 'placeholder and high-entropy values were dropped before comparing, so an application that '
        + 'merely echoes the name back or issues a fresh nonce is not reported here. '
        + `Existing: ${JSON.stringify(realShape.meaningful)}. Absent: ${JSON.stringify(absentShape.meaningful)}.`,
      impact: 'An attacker can confirm which accounts exist before attempting anything against them, '
        + 'which makes every later attack cheaper and quieter.',
      remediation: 'Return one answer for every failed sign-in, regardless of which part was wrong.',
      cwe: 'CWE-204', cweConfidence: 'confirmed',
      owaspApiCategory: 'API2:2023', owaspWebCategory: 'A07:2021',
      severityFactors: new SeverityFactors('trivial', 'minimal', 'none', 'nonSensitive', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [real, absent]
    }]
  };
}

/**
 * No throttling or lockout on repeated failed sign-ins.
 *
 * Bounded by construction: `attempts` requests and no more, against one synthetic account,
 * at the scope's configured rate. This observes whether a threshold exists. It is not, and
 * must not become, a credential-stuffing or load test.
 */
export async function checkAccountLockout(scanner, { baseUrl, path = '/api/session', knownUser, knownPassword, attempts = 6, testId = 'SECA-LOCKOUT' }) {
  // A positive control, before anything is made to fail.
  //
  // The question this check has to answer first is whether the endpoint evaluates
  // credentials at all, because an application that refuses every request before looking
  // at a password answers six failed sign-ins identically and that is not a throttling
  // result. The original control for it was an empty submission: if every attempt and an
  // empty one answered the same, conclude nothing.
  //
  // That reads an application behaving correctly as one that is not listening. Measured on
  // this project's own token-api target: a wrong password answers
  // `401 {"error":"invalid_credentials"}` and so does a submission with no credentials at
  // all — same status, same body — which is reasonable of it and indistinguishable to a
  // negative control. The planted defect, a sign-in that is never throttled, went untested
  // behind a guard built to prevent a different false result.
  //
  // One sign-in known to be good settles it. If the endpoint accepts a correct password it
  // is evaluating credentials, so identical refusals of wrong ones are failed sign-ins.
  // First, so that a threshold these attempts trip cannot block the control itself.
  let evaluatesCredentials = false;
  let good = null;
  if (knownUser && knownPassword) {
    good = await scanner.submitSignIn(baseUrl, knownUser, knownPassword, {
      as: 'unauthenticated', testId: `${testId}:control-valid`,
      note: 'one correct sign-in, to establish that this endpoint evaluates credentials'
    });
    evaluatesCredentials = good.allowed && good.status >= 200 && good.status < 400;
  }

  const observed = [];
  for (let i = 1; i <= attempts; i++) {
    // Through the application's own form. Posting JSON at a guessed endpoint was refused
    // by the anti-forgery guard every time, and six refusals with no 429 among them read
    // exactly like six un-throttled sign-in attempts. The verdict happened to be right on
    // the application this was found on; the evidence was of a conversation that never
    // took place, and that is not a thing to report as a finding.
    const result = await scanner.submitSignIn(
      baseUrl, knownUser, `qanxt-wrong-${i}`,
      { as: 'unauthenticated', testId: `${testId}:${i}`,
        note: `bounded failed sign-in ${i} of ${attempts}` });
    if (!result.allowed) return { skipped: true, decision: result.decision, findings: [] };
    observed.push(result);
  }

  // A correct password answered exactly as the wrong ones were is not a sign-in either.
  //
  // The positive control was read as "a 2xx means it evaluated credentials", which is true of
  // a sign-in and equally true of any page: an address that answers everything with the same
  // document answers the right password with it too. On a client-rendered rota that address
  // was the shell, and six identical 200s became a confirmed CWE-307 (defect 236). The control
  // only settles the question if the right password got a different answer — another status,
  // a session issued, or a different body.
  if (evaluatesCredentials && observed.length > 0 && answeredAlike(good, observed[0])) {
    evaluatesCredentials = false;
    if (observed.every(r => r.status === good.status)) {
      return {
        skipped: false, findings: [], inconclusive: true,
        reason: `The correct password and every wrong one were all answered ${good.status} with `
          + 'the same response and no session issued, so the request went somewhere that does '
          + 'not sign anyone in. Nothing can be concluded about throttling from it.'
      };
    }
  }

  // Did any of it reach the sign-in logic? An application that answers every attempt with
  // the same refusal, and refuses an attempt carrying no credentials at all in the same
  // way, is not failing to throttle: it is declining to talk.
  // Only asked when the positive control did not settle it. An endpoint that took a correct
  // password is evaluating credentials, whatever it answers to an empty submission.
  const control = evaluatesCredentials
    ? { allowed: false, status: 0 }
    : await scanner.submitSignIn(baseUrl, '', '', {
        as: 'unauthenticated', testId: `${testId}:control`,
        note: 'an empty submission, to tell a refusal apart from a failed sign-in'
      });
  if (control.allowed && observed.every(r => r.status === control.status)) {
    return {
      skipped: false, findings: [], inconclusive: true,
      reason: `Every attempt and an empty submission all answered ${control.status}, so the `
        + 'application refused these requests rather than evaluating them. Nothing can be '
        + 'concluded about throttling from answers to a sign-in that never happened.'
    };
  }

  const throttled = observed.find(r => r.status === 429 || r.status === 423);
  if (throttled) {
    // A threshold exists. Is it keyed on something the client chooses? Two more attempts, each
    // claiming a different source address in X-Forwarded-For. A limit counted per address the
    // application reads from that header lifts for each new one, and a guessing tool rotates it
    // on every request (WSTG-ATHN-03; the "many source addresses" an attacker has for free).
    const unthrottledAnswer = observed[0].status;
    const rotated = [];
    for (const [i, address] of ['198.51.100.23', '203.0.113.45'].entries()) {
      const r = await scanner.submitSignIn(baseUrl, knownUser, `qanxt-wrong-rotated-${i}`, {
        as: 'unauthenticated', testId: `${testId}:rotated-${i + 1}`, extraHeaders: { 'X-Forwarded-For': address },
        note: `a failed sign-in claiming to come from ${address}, after the limit was reached` });
      if (!r.allowed) break;
      rotated.push(r);
    }
    const lifted = rotated.length === 2 && rotated.every(r => r.status !== 429 && r.status !== 423 && r.status === unthrottledAnswer);
    if (lifted) {
      return { skipped: false, findings: [{
        category: 'NoAccountLockout',
        title: 'The sign-in limit lifts when the request claims another source address',
        endpoint: observed.find(r => typeof r?.url === 'string')?.url ?? path, httpMethod: 'POST', observedAsRole: 'unauthenticated',
        parameter: 'X-Forwarded-For',
        description: `Failed sign-ins were throttled at attempt ${observed.indexOf(throttled) + 1} (${throttled.status}). The next two, `
          + `identical except for a different X-Forwarded-For each, were answered ${rotated.map(r => r.status).join(' and ')} as before the limit, `
          + 'so the limit is counted per address the client states.',
        impact: 'A guessing tool that sends a new X-Forwarded-For on every request is never throttled.',
        remediation: 'Count failures per account as well as per source, and read the client address only from a proxy you control, '
          + 'never from a header the client can set.',
        cwe: 'CWE-307', cweConfidence: 'confirmed', owaspApiCategory: 'API4:2023', owaspWebCategory: 'A07:2021',
        severityFactors: new SeverityFactors('straightforward', 'serious', 'none', 'credentials', 'public'),
        confidence: confidenceFrom({ reproduced: true, corroborated: true, unambiguous: true }),
        exchanges: [throttled, ...rotated]
      }] };
    }
    return { skipped: false, findings: [], ok: true,
             detail: `throttled at attempt ${observed.indexOf(throttled) + 1} with ${throttled.status}`
               + (rotated.length === 2 ? `, and still throttled (${rotated.map(r => r.status).join(', ')}) when the request claimed other source addresses` : '') };
  }

  // The address the attempts actually went to, not the target this check was invoked for.
  //
  // `submitSignIn` asks the engine, which sends to the application's own sign-in form however
  // it is spelled, and never to `path`. So this reported one fact once per target in the auth
  // family, each row labelled with that target's address. On a retail banking target it
  // produced two rows for one fact, and the second was addressed at `/password-reset` while
  // quoting the 401s the probes got from `/sign-in` — an address that answers 202 to every
  // submission and never 401. A reader following that row finds nothing wrong there.
  //
  // Taking the address from the exchange fixes both halves at once: the row is addressed where
  // the evidence came from, and the two rows become one fact at one address, which the
  // fingerprint then collapses.
  const attempted = observed.find(r => typeof r?.url === 'string')?.url ?? path;

  return {
    skipped: false,
    findings: [{
      category: 'NoAccountLockout',
      title: `${attempts} consecutive failed sign-ins were never throttled`,
      endpoint: attempted, httpMethod: 'POST', observedAsRole: 'unauthenticated',
      description: `${attempts} failed sign-ins for the same account were each answered `
        + `${[...new Set(observed.map(r => r.status))].join('/')}, with no lockout, delay or 429. `
        + `Exactly ${attempts} attempts were made and no more: this establishes that no threshold `
        + 'exists below that number, not how far the endpoint can be pushed.',
      impact: 'Passwords can be guessed at whatever rate the network allows.',
      remediation: 'Throttle or lock after a small number of consecutive failures, per account and per source.',
      cwe: 'CWE-307', cweConfidence: 'confirmed',
      owaspApiCategory: 'API4:2023', owaspWebCategory: 'A07:2021',
      severityFactors: new SeverityFactors('straightforward', 'minimal', 'none', 'credentials', 'public'),
      confidence: confidenceFrom({ reproduced: true, corroborated: false, unambiguous: true }),
      // Only the first and last are kept; six near-identical exchanges in evidence help nobody.
      exchanges: [observed[0], observed[observed.length - 1]],
      coverageNote: `Bounded probe: ${attempts} attempts. No conclusion is drawn about behaviour beyond that.`
    }]
  };
}

/**
 * Whether two sign-in answers are indistinguishable: same status, no session cookie issued by
 * either, and the same body. A sign-in that accepted one and refused the other differs in at
 * least one of the three.
 */
function answeredAlike(a, b) {
  if (!a || !b) return false;
  if (a.status !== b.status) return false;
  if (setCookieStringsFrom(a).length > 0 || setCookieStringsFrom(b).length > 0) return false;
  const body = r => (typeof r.responseText === 'string' ? r.responseText
    : typeof r.responseBody === 'string' ? r.responseBody : JSON.stringify(r.responseBody ?? null));
  return body(a) === body(b);
}

/** The cookie name an identity authenticates with, or null when it uses a token. */
function cookieNameOf(identity) {
  const cookie = identity?.cookie;
  if (typeof cookie !== 'string' || !cookie.includes('=')) return null;
  const name = cookie.split('=')[0].trim();
  return name === '' ? null : name;
}

/**
 * True when a response clears the named cookie: an empty value, or an expiry already past.
 * This is the application declaring that the session it issued is over.
 */
function clearsCookie(response, name) {
  for (const line of setCookieStringsFrom(response)) {
    const [pair, ...attributes] = String(line).split(';');
    const [cookieName, ...rest] = pair.split('=');
    if (cookieName.trim() !== name) continue;

    const value = rest.join('=').trim();
    if (value === '' || value === '""') return true;

    for (const attribute of attributes) {
      const [key, ...v] = attribute.split('=');
      const setting = key.trim().toLowerCase();
      const given = v.join('=').trim();
      if (setting === 'max-age' && Number(given) <= 0) return true;
      if (setting === 'expires') {
        const when = Date.parse(given);
        if (Number.isFinite(when) && when <= Date.now()) return true;
      }
    }
  }
  return false;
}

/**
 * Asks the conventional sign-out addresses and keeps the one the application answers by
 * clearing this identity's cookie. Returns null when none does, which is reported as having
 * no sign-out rather than as a session that survived one.
 */
async function establishSignOut(scanner, baseUrl, signedIn, credentials, testId) {
  const name = cookieNameOf(signedIn);
  if (name === null) return null;
  const refused = [];

  for (const { path, method } of SIGN_OUT_PATHS) {
    const url = at(baseUrl, `${path}`);
    const answered = await scanner.request({
      url, method, risk: SECURITY_RISK.STATE_CHANGING,
      testId: `${testId}:signout-probe`, headers: authHeaders(signedIn), as: credentials.username,
      note: `asking whether ${method} ${path} is this application's sign-out, which it is only `
        + `if it answers by clearing the ${name} cookie`
    });
    // A refused candidate is skipped, not fatal.
    //
    // This used to abort the whole search, on the reasoning that "the rest of the list is the
    // same class of request and would be refused the same way". That reasoning was wrong, and
    // a run against a banking target showed it: the list deliberately mixes DELETE, POST and
    // GET, the guard escalates any DELETE to DESTRUCTIVE whatever risk the caller declares,
    // and an ordinary scope does not permit destructive testing. So `DELETE /api/session` —
    // first on the list — was refused, the search stopped there, and `GET /sign-out`, which
    // that application serves and which clears the cookie, was never tried. The check
    // abstained and a session that genuinely survived sign-out went unexamined.
    if (!answered.allowed) { refused.push(`${method} ${path} (${answered.decision?.reason})`); continue; }
    if (clearsCookie(answered, name)) return { url, method };
  }
  // Nothing established. The caller distinguishes "every candidate was refused by the scope"
  // from "none of them cleared the cookie", because those are different problems: the first is
  // the scan's own configuration and the second is the application's shape.
  return refused.length === SIGN_OUT_PATHS.length ? { allRefused: refused } : null;
}

/** A session token that still authenticates after the user signed out. */
export async function checkSessionInvalidation(scanner, {
  baseUrl, signOutPath = null, probePath = null, probeCandidates = [], credentials,
  testId = 'SECA-LOGOUT'
}) {
  const signedIn = await scanner.signIn(baseUrl, credentials.username, credentials.password);
  if (!isSignedIn(signedIn)) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'Could not sign in with the supplied synthetic credentials, so session invalidation '
               + 'could not be observed.' };
  }

  // A witness has to be session-sensitive, and that is established rather than assumed.
  //
  // This check used to probe `GET /api/session` and treat a 200 as "the session works". Both
  // halves were wrong on most applications. The address is one convention among many — on an
  // application without it the probe answered 404 and the check reported "The session did not
  // authenticate even before sign-out (404)", a sentence that reads as a broken session and
  // means the address was a guess. And a 200 says nothing on a page that renders for anyone:
  // a public page would have read as a working session, and after sign-out it would have read
  // as a session that survived.
  //
  // So each candidate is fetched twice, once with the session and once without, and only an
  // address that answers differently is used. That difference is the thing the replay is
  // compared against afterwards, which makes the conclusion a comparison rather than a
  // threshold.
  const shapeOf = result => [
    result.status,
    String(result?.responseHeaders?.location ?? '').split('?')[0],
    typeof result.responseText === 'string' ? Math.round(result.responseText.length / 64) : -1
  ].join('|');

  // The addresses the scan mapped come first: they are this application's own, and one of
  // them answering differently is the strongest witness there is. Conventional addresses
  // follow, because a scan that mapped no authenticated page — or mapped only pages that
  // render the same to anyone — otherwise has nowhere to look and reports "not testable"
  // where one request settles it. They are only ever *tried*: the loop below keeps an
  // address solely because it was observed to answer differently, so a convention this
  // application does not serve is discarded rather than believed. `/` last, since a root
  // that varies by session is as good a witness as any and many applications' does.
  //
  // Bounded: each candidate costs two requests, and the list is walked only until one
  // witness is found, so the cap is what an application with no session-sensitive address
  // at all will spend before reporting that.
  const candidates = dedupe([
    ...(probePath ? [probePath] : []),
    ...probeCandidates,
    ...SESSION_WITNESS_PATHS,
    '/'
  ]).slice(0, MAX_WITNESS_CANDIDATES);

  // The witness and the sign-out control are two different needs and they do not want the
  // same page. The crispest witness is usually a JSON endpoint answering 200 against 401;
  // the sign-out control is only ever drawn on HTML. Reading the control off the witness
  // alone therefore loses it the moment a JSON endpoint wins the comparison — so the first
  // HTML a signed-in request returns is kept here regardless of which address becomes the
  // witness.
  let signedInHtml = null;
  let witness = null;
  for (const candidate of candidates) {
    const url = candidate.startsWith('http') ? candidate : at(baseUrl, `${candidate}`);

    const withSession = await scanner.request({
      url, risk: SECURITY_RISK.ACTIVE, testId: `${testId}:before`,
      headers: authHeaders(signedIn), as: credentials.username,
      note: 'the session working, before sign-out'
    });
    if (!withSession.allowed) return { skipped: true, decision: withSession.decision, findings: [] };

    if (signedInHtml === null && typeof withSession.responseText === 'string'
        && /<\/?(html|body|nav|a\s)/i.test(withSession.responseText)) {
      signedInHtml = { body: withSession.responseText, url };
    }

    const withoutSession = await scanner.request({
      url, risk: SECURITY_RISK.PASSIVE, testId: `${testId}:anonymous`,
      as: 'unauthenticated',
      note: 'the same address with no session, to establish that this address can tell the difference'
    });
    if (!withoutSession.allowed) continue;

    const signedInShape = shapeOf(withSession);
    if (signedInShape !== shapeOf(withoutSession)) {
      witness = {
        url, signedInShape, signedOutShape: shapeOf(withoutSession),
        // Kept, because this is the one page established to render as a signed-in user sees
        // it, and that is where the sign-out control lives. Looking for it on `/` instead
        // found nothing on an application whose root redirects: the body of a 302 is empty,
        // and the navigation carrying "Sign out" is on the page it redirects to.
        signedInBody: typeof withSession.responseText === 'string' ? withSession.responseText : null,
        // The exchange itself, because a finding carries the requests behind it and a report
        // with nothing behind it is refused by both the gate and the control plane.
        exchange: withSession
      };
      break;
    }
  }

  if (witness === null) {
    return {
      skipped: false, findings: [], inconclusive: true,
      reason: `None of the ${plural(candidates.length, 'address', 'addresses')} tried answered differently with and `
        + 'without a session, so none of them can show whether a token still works. Without such '
        + 'an address a replay after sign-out proves nothing, and this is reported as not '
        + 'testable rather than as a session that was correctly invalidated.'
    };
  }

  // The application's own sign-out, not a convention. `DELETE /api/session` was the whole of
  // this before, and an application whose sign-out is `GET /sign-out` was never signed out —
  // so the replay afterwards used a session nothing had tried to end.
  // The witness page first: it is already fetched, already proven to render signed in, and
  // the sign-out control is drawn on it. Only when it carries none is the application asked
  // again elsewhere.
  const drawn = signOutPath !== null
    ? { url: signOutPath.startsWith('http') ? signOutPath : at(baseUrl, `${signOutPath}`), method: 'DELETE' }
    : (witness.signedInBody !== null ? readSignOut(witness.signedInBody, witness.url) : null)
      ?? (signedInHtml !== null ? readSignOut(signedInHtml.body, signedInHtml.url) : null)
      ?? await scanner.findSignOut(baseUrl, signedIn);

  // An application whose sign-out is not drawn anywhere — an API, or a single-page
  // application that calls it from script — is asked rather than given up on, and the answer
  // is established rather than assumed.
  //
  // The warning this replaces was right about guessing: a request to an address that is not
  // the sign-out leaves the token working, and "the token still works" then means "nothing
  // tried to end it", which would be reported as the flaw. What makes it answerable is that
  // a sign-out, unlike a read, declares itself. An application that ends a cookie session
  // clears that cookie in its response, and a response clearing the very cookie this
  // identity authenticates with is the application saying it ended the session. So a
  // candidate is accepted on that evidence and on nothing else: no cleared cookie, no
  // sign-out, and the check reports that it had none.
  //
  // Only for a cookie identity. A bearer token carries no such declaration, so there is
  // nothing to establish and the candidates are not sent at all.
  const established = drawn ?? await establishSignOut(scanner, baseUrl, signedIn, credentials, testId);
  if (established?.allRefused) {
    return {
      skipped: false, findings: [], inconclusive: true,
      reason: 'Nothing on a signed-in page draws this application\'s sign-out, and every '
        + `conventional address was refused by the scope rather than answered: `
        + `${established.allRefused.join('; ')}. A sign-out probe is a state change, and one of `
        + 'these is a DELETE, which an ordinary scope does not permit — so this is a limit of '
        + 'what this scan was authorized to do rather than anything about the application.'
    };
  }
  const signOut = established;

  if (signOut === null) {
    return {
      skipped: false, findings: [], inconclusive: true,
      reason: cookieNameOf(signedIn) === null
        ? 'No sign-out control was found on a signed-in page, and this identity authenticates '
          + 'with a token rather than a cookie, so a conventional address could not be '
          + 'established as the sign-out either. Probing one anyway would report on whatever '
          + 'happens to be there, which is not this question.'
        : 'No sign-out control was found on a signed-in page, and none of the conventional '
          + `addresses answered by clearing the ${cookieNameOf(signedIn)} cookie, so none of `
          + 'them could be established as this application\'s sign-out. Probing further would '
          + 'report on whatever happens to be there, which is not this question.'
    };
  }

  const ended = await scanner.request({
    url: signOut.url, method: signOut.method, risk: SECURITY_RISK.STATE_CHANGING,
    testId: `${testId}:signout`, headers: authHeaders(signedIn), as: credentials.username,
    note: 'signing the synthetic identity out through the application\'s own control'
  });
  if (!ended.allowed) return { skipped: true, decision: ended.decision, findings: [] };

  const replayed = await scanner.request({
    url: witness.url, risk: SECURITY_RISK.ACTIVE, testId: `${testId}:after`,
    headers: authHeaders(signedIn), as: 'retained token',
    note: 'the same token, replayed after sign-out'
  });
  if (!replayed.allowed) return { skipped: true, decision: replayed.decision, findings: [] };

  const withSessionBefore = witness.exchange;
  const replayedShape = shapeOf(replayed);
  if (replayedShape !== witness.signedInShape) {
    return {
      skipped: false, findings: [], ok: true,
      detail: `the token stopped working: ${witness.url} answered ${witness.signedInShape} with `
        + `the session and ${replayedShape} after sign-out (${signOut.method} ${signOut.url})`
    };
  }

  return {
    skipped: false,
    findings: [{
      category: 'SessionNotInvalidatedOnLogout',
      title: 'A session token still authenticates after sign-out',
      // The sign-out, not the page the replay was witnessed on.
      //
      // This named the witness, which is any authenticated address that happened to answer
      // differently signed out — true of the evidence and wrong as the subject. A reader asks
      // which control failed to do its job, and the witness is an implementation detail of how
      // that was established; it stays named in the description. It also meant a correct
      // finding could not be scored against a route anybody would list for this defect.
      endpoint: signOut.url, httpMethod: signOut.method, observedAsRole: 'retained token',
      description: `${witness.url} answered the same way with the session before sign-out and `
        + `with the same token after it (${witness.signedInShape}), while an unauthenticated `
        + `request answers ${witness.signedOutShape}. Sign-out went through the application's own `
        + `control (${signOut.method} ${signOut.url}) and answered ${ended.status}. A token read `
        + 'from a shared machine, a log or a backup therefore outlives the session it belongs to, '
        + 'and signing out does not take it back.',
      impact: 'Signing out does not end the session. A token taken from a shared machine, a log '
        + 'or a proxy remains valid, and the person who signed out has no way to revoke it.',
      remediation: 'Delete or revoke the session server-side when the user signs out, rather '
        + 'than only clearing the cookie in the browser.',
      cwe: 'CWE-613', cweConfidence: 'confirmed',
      owaspApiCategory: 'API2:2023', owaspWebCategory: 'A07:2021',
      severityFactors: new SeverityFactors('straightforward', 'serious', 'none', 'credentials', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [withSessionBefore, ended, replayed]
    }]
  };
}

export async function checkSessionLifetime(scanner, { baseUrl, credentials, maxSeconds = 86_400, signInPath, tokenPages = [], testId = 'SECA-TTL' }) {
  // Signs in the way the application signs in, rather than assuming `POST /api/session`.
  //
  // That assumption is why this check never ran. It posted JSON to one hard-coded address and
  // reported `Sign-in failed (404)` on every application that signs in through a form — which
  // is most of them, and which reads as the application's fault rather than the check's. The
  // engine already knows how to sign in: a form, HTTP Basic, or any of the usual token
  // endpoints, established rather than guessed.
  //
  // Third time this exact shape has cost a check. The lockout probe's positive control was
  // never given a password, so it never ran and a heuristic read every correctly-behaving
  // sign-in as an endpoint that was not listening. The sign-out check read its witness from
  // `/` which answers 302 with an empty body to a signed-in caller. Both were the same
  // mistake: a check performing its own sign-in by convention instead of asking the engine.
  const session = await scanner.signIn(
    baseUrl, credentials.username, credentials.password ?? 'lab-password',
    { ...(signInPath ? { signInPath } : {}), tokenPages });

  if (!session || !isSignedIn(session)) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `Could not sign in as ${credentials.username}, so no session lifetime could `
               + 'be read. Reported as not measured rather than as acceptable.' };
  }

  const result = { responseBody: session.body, setCookie: session.setCookie ?? [] };

  const body = result.responseBody ?? {};
  const maxAge = result.setCookie.map(c => /max-age=(\d+)/i.exec(c)?.[1]).find(Boolean);
  const declared = Number(body.expiresInSeconds ?? body.expires_in ?? maxAge ?? NaN);

  if (!Number.isFinite(declared)) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'The application does not state a session lifetime in the response body or the cookie, '
               + 'so none could be read. This is reported as not measured rather than as acceptable.' };
  }
  if (declared <= maxSeconds) {
    return { skipped: false, findings: [], ok: true, detail: `declared lifetime ${declared}s` };
  }

  return {
    skipped: false,
    findings: [{
      category: 'ExcessiveSessionLifetime',
      title: `The application states a session lifetime of ${plural(Math.round(declared / 86_400), 'day')}`,
      endpoint: 'the sign-in', httpMethod: 'POST', observedAsRole: credentials.username,
      description: `The sign-in response states a lifetime of ${declared} seconds, above the `
        + `${maxSeconds}-second threshold this scan was configured with. This is what the application `
        + 'declared, not an expiry that was waited out and witnessed.',
      impact: 'A stolen token stays useful for far longer than it needs to.',
      remediation: 'Shorten the session lifetime and refresh it on activity instead.',
      cwe: 'CWE-613', cweConfidence: 'likely',
      owaspApiCategory: 'API2:2023', owaspWebCategory: 'A07:2021',
      severityFactors: new SeverityFactors('theoretical', 'limited', 'none', 'credentials', 'public', true),
      confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }),
      exchanges: [result],
      coverageNote: 'Read from the declared lifetime. The expiry itself was not waited out.'
    }]
  };
}

/** A password-reset token accepted more than once. */
/**
 * Whether a password-reset reference can be guessed from one you were given.
 *
 * A different question from reuse, and the one a counter fails. Reuse asks whether a reference
 * survives being spent, and single-use enforcement answers it; this asks whether the next one
 * is predictable, which no amount of single-use enforcement helps with. An attacker who
 * requests a reset for their own account and receives `reset-4` knows that somebody else holds
 * `reset-3` and that `reset-5` is next.
 *
 * Measured on a registry issuing `reset-4`, `reset-5`, `reset-6`: `auth.reset-reuse` correctly
 * reported that it could not test reuse, because the reference is printed on the page rather
 * than returned as JSON, and nothing asked the predictability question at all.
 *
 * ## How the reference is found without being told where it is
 *
 * Three resets are requested and the responses compared. A reference is the thing that differs
 * between them: every other token in the page — field names, asset paths, the anti-forgery
 * token where one is reissued — is either identical across the three or is itself varying, and
 * a varying anti-forgery token is exactly what this check must not mistake for a weak one. So
 * candidates are grouped into families that share a prefix, and a family is only judged when
 * all three of its members parse as a prefix plus a number.
 *
 * That makes the check narrow on purpose: it reports a counter and says nothing about a token
 * that merely looks short. A random 8-character reference is weak and this will not call it
 * so, which is a gap named rather than a claim made.
 */
const TOKENISH = /[A-Za-z0-9][A-Za-z0-9_-]{2,127}/g;
const PREFIX_AND_NUMBER = /^(.*?)(\d+)$/;

/** Every token-shaped substring of a response, from its body however the body arrived. */
export function tokensIn(result) {
  const body = typeof result?.responseText === 'string'
    ? result.responseText
    : typeof result?.responseBody === 'string'
      ? result.responseBody
      : JSON.stringify(result?.responseBody ?? '');
  return new Set(body.match(TOKENISH) ?? []);
}

/**
 * A family of references that counts.
 *
 * Returns the prefix and the numbers where every observation parses as the same prefix
 * followed by a number and the numbers advance; null otherwise. Equal numbers are not a
 * sequence — that is one reference seen three times, which means the application reissues
 * rather than counts.
 */
export function countingFamily(candidates) {
  if (candidates.length < 3) return null;

  const parsed = candidates.map(value => PREFIX_AND_NUMBER.exec(value));
  if (parsed.some(match => match === null)) return null;

  const prefix = parsed[0][1];
  if (parsed.some(match => match[1] !== prefix)) return null;

  const numbers = parsed.map(match => Number(match[2]));
  if (numbers.some(n => !Number.isFinite(n))) return null;

  const strictlyRising = numbers.every((n, i) => i === 0 || n > numbers[i - 1]);
  if (!strictlyRising) return null;

  // A counter advances by a small, regular amount. A timestamp also rises, and rises by
  // thousands, so a large jump is not called a counter here.
  const steps = numbers.slice(1).map((n, i) => n - numbers[i]);
  if (steps.some(step => step > 16)) return null;

  return { prefix, numbers, steps };
}

export async function checkResetTokenPredictable(scanner, {
  baseUrl, requestPath = null, knownUser, attempts = 3, testId = 'SECA-RESET-PREDICT'
}) {
  if (!knownUser) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'A known account is needed to request a reset.' };
  }

  // The application's own reset form, rather than a guessed address. `/api/password-reset` is
  // one convention; a registry's is `POST /account/reset` reached from a link on the sign-in
  // page, and guessing meant the whole flow went unexamined.
  const form = requestPath !== null
    ? { url: at(baseUrl, `${requestPath}`), method: 'POST', fields: { username: knownUser } }
    : await scanner.findPasswordResetForm(baseUrl, knownUser);

  if (form === null) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'No password-reset form was found, so no reference could be requested. '
               + 'Probing a conventional address instead would report on whatever is there.' };
  }

  const observed = [];
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const result = await scanner.request({
      url: form.url, method: form.method, risk: SECURITY_RISK.STATE_CHANGING,
      headers: form.headers ?? { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.body ?? new URLSearchParams(form.fields).toString(),
      as: 'unauthenticated', testId: `${testId}:${attempt}`,
      note: `requesting a reset reference, ${attempt} of ${attempts}, to compare them`
    });
    if (!result.allowed) return { skipped: true, decision: result.decision, findings: [] };
    observed.push(result);
  }

  // What differs between the three. A reference is per-request; everything structural is not.
  const sets = observed.map(tokensIn);
  const varying = sets.map((set, index) =>
    [...set].filter(token => sets.every((other, j) => j === index || !other.has(token))));

  if (varying.some(list => list.length === 0)) {
    return {
      skipped: false, findings: [], inconclusive: true,
      reason: `${attempts} reset requests produced no value that differed between them, so `
        + 'either no reference is disclosed to the caller — which is correct behaviour — or it '
        + 'is not in the response. Nothing can be concluded about predictability from that, and '
        + 'it is not reported as a pass.'
    };
  }

  // Group across the responses by prefix, then judge each family.
  const families = new Map();
  for (const list of varying) {
    for (const token of list) {
      const match = PREFIX_AND_NUMBER.exec(token);
      const key = match === null ? `\u0000${token}` : match[1];
      if (!families.has(key)) families.set(key, []);
      families.get(key).push(token);
    }
  }

  for (const [, candidates] of families) {
    const family = countingFamily(candidates.slice(0, attempts));
    if (family === null) continue;

    return {
      skipped: false,
      findings: [{
        category: 'PredictableResetToken',
        title: 'Password-reset references are issued in sequence',
        endpoint: form.url, httpMethod: form.method, parameter: 'token',
        observedAsRole: 'unauthenticated',
        description: `${attempts} reset requests for one account returned `
          + `${family.numbers.map(n => `${family.prefix}${n}`).join(', ')} — the same prefix with a `
          + `number advancing by ${[...new Set(family.steps)].join(' and ')}. A reference obtained `
          + 'for one account therefore names the references issued to others.',
        impact: 'Anyone who can request a reset for an account they control learns the references '
          + 'issued around it, and can take over an account by guessing one. Single-use '
          + 'enforcement does not help: each guessed reference is still unspent.',
        remediation: 'Issue the reference from a cryptographically secure random source with at '
          + 'least 128 bits of entropy, and bind it to the account and a short expiry.',
        cwe: 'CWE-340', cweConfidence: 'confirmed',
        owaspApiCategory: 'API2:2023', owaspWebCategory: 'A02:2021',
        severityFactors: new SeverityFactors('straightforward', 'serious', 'none', 'credentials', 'public'),
        confidence: confidenceFrom({ reproduced: true, corroborated: true, unambiguous: true }),
        exchanges: observed
      }]
    };
  }

  return {
    skipped: false, findings: [], ok: true,
    detail: `${attempts} reset references differed without forming a sequence; this check reports `
      + 'a counter and does not assess the entropy of a reference that is not one'
  };
}

/**
 * A reset reference, from whatever the application actually answered with.
 *
 * A JSON field named for it first, because an API that returns one says so plainly. Failing
 * that, the value that differs between two requests for the same account — which is the only
 * thing a reference can be, since everything structural in a rendered page is the same both
 * times. The same reading `checkResetTokenPredictable` does across three requests, with two,
 * because this check needs one reference rather than a sequence.
 */
function resetReferenceFrom(first, second) {
  for (const response of [first, second]) {
    const body = response?.responseBody;
    if (body && typeof body === 'object') {
      const declared = body.resetToken ?? body.token ?? null;
      if (typeof declared === 'string' && declared !== '') return declared;
    }
  }
  const before = tokensIn(first);
  const after = [...tokensIn(second)].filter(token => !before.has(token));
  return after[0] ?? null;
}

export async function checkResetTokenReuse(scanner, { baseUrl, requestPath = null, confirmPath = '/api/password-reset/confirm', knownUser, testId = 'SECA-RESET' }) {
  if (!knownUser) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'A known account is needed to request a reset.' };
  }

  // The application's own reset form, rather than a guessed address.
  //
  // This posted JSON to `/api/password-reset` and read `resetToken` out of the answer. On every
  // form-login application that address answers 404 or hands back HTML, so no reference was ever
  // found and the check reported *"the reset token is not returned in the response, which is
  // correct behaviour for a real application"* — its own convention, read as the application
  // behaving well. The bank plants a reusable reset token (NB_D22) and this check has never once
  // been in a position to see it.
  //
  // `checkResetTokenPredictable` was fixed for exactly this (defect 55) and `auth.session-lifetime`
  // for exactly this (defect 109). This is the same fault in the third check of the same family,
  // and it is the fourth time the pattern has been: a check doing its own sign-in or its own
  // discovery by convention instead of asking the engine, which establishes it.
  //
  // And where there is no form, the conventional JSON address, which is the other half of the
  // same lesson. Removing the convention rather than adding the form to it traded one shape of
  // application for the other: `verify-security` came back 241 passed and 3 failed, with the
  // reset-reuse scenario reporting "no password-reset form was found" against the auth lab,
  // whose reset is `POST /api/password-reset` with no HTML form anywhere — an API application,
  // which is the shape the convention was right about. Both are tried now, and the result says
  // which answered, because an address that was observed and one that was assumed are
  // different evidence.
  //
  // Safe to fall back here in a way it is not in `checkResetTokenPredictable`: that check reads
  // a *sequence* off whatever answers, so a guessed address makes its whole claim a guess. This
  // one establishes everything from the application's own answers — a reference has to be
  // issued, then accepted, then accepted again — so an address that does not answer simply
  // yields no reference and says so.
  const declaredOrFound = requestPath !== null
    ? { url: at(baseUrl, `${requestPath}`), method: 'POST', fields: { username: knownUser } }
    : await scanner.findPasswordResetForm(baseUrl, knownUser);

  const CONVENTIONAL = '/api/password-reset';
  const form = declaredOrFound ?? {
    url: at(baseUrl, CONVENTIONAL), method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: { username: knownUser },
    byConvention: true
  };
  const howItWasAddressed = form.byConvention
    ? `no password-reset form was found, so the conventional ${CONVENTIONAL} was asked`
    : "the application's own password-reset form was used";

  const askForOne = (attempt) => scanner.request({
    url: form.url, method: form.method, risk: SECURITY_RISK.STATE_CHANGING,
    headers: form.headers ?? { 'content-type': 'application/x-www-form-urlencoded' },
    body: form.body ?? new URLSearchParams(form.fields).toString(),
    as: 'unauthenticated', testId: `${testId}:request-${attempt}`,
    note: `requesting a reset reference, ${attempt} of 2, so the reference can be told from the `
      + `page (${howItWasAddressed})`
  });

  const issued = await askForOne(1);
  if (!issued.allowed) return { skipped: true, decision: issued.decision, findings: [] };
  const reissued = await askForOne(2);
  if (!reissued.allowed) return { skipped: true, decision: reissued.decision, findings: [] };

  const token = resetReferenceFrom(issued, reissued);
  if (!token) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${howItWasAddressed[0].toUpperCase()}${howItWasAddressed.slice(1)}, and two `
               + 'reset requests disclosed no reference that differed between them, so either '
               + 'the reference is never shown to the caller — which is correct behaviour — or it is '
               + 'not in the response. Reuse cannot be tested without one, so this is reported as not '
               + 'testable by this check rather than as a pass.' };
  }

  const first = await scanner.request({
    url: at(baseUrl, `${confirmPath}`), method: 'POST', risk: SECURITY_RISK.STATE_CHANGING,
    headers: { 'content-type': 'application/json' }, body: { token },
    as: 'unauthenticated', testId: `${testId}:first`, note: 'using the reset token once'
  });
  if (!first.allowed) return { skipped: true, decision: first.decision, findings: [] };

  // Judged as a write, not as a read.
  //
  // `status !== 200` called every other success a refusal. On the demo bank the confirm step
  // answered **202** and this check reported *"the token was not accepted even once (202)"* —
  // the application had accepted it. A 201, a 204, and the POST-redirect-GET an application
  // rendered on the server answers with are all acceptances too, and that whole question is
  // already settled in `stateChangeAccepted`: it is the same function `checkReadOnlyWrite`
  // uses, for the same reason, after reading both directions wrong once (FP_D11).
  const used = stateChangeAccepted(first, confirmPath);
  if (!used.accepted) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `The token was not accepted even once — it ${used.how}. A reference that is `
               + 'refused on its first use cannot show anything about being reused.' };
  }

  const second = await scanner.request({
    url: at(baseUrl, `${confirmPath}`), method: 'POST', risk: SECURITY_RISK.STATE_CHANGING,
    headers: { 'content-type': 'application/json' }, body: { token },
    as: 'unauthenticated', testId: `${testId}:second`, note: 'using the same token a second time'
  });
  if (!second.allowed) return { skipped: true, decision: second.decision, findings: [] };

  const again = stateChangeAccepted(second, confirmPath);
  if (!again.accepted) {
    return { skipped: false, findings: [], ok: true,
             detail: `the reference was accepted once (${first.status}) and the second use `
               + `${again.how}: it is single-use` };
  }

  return {
    skipped: false,
    findings: [{
      category: 'PasswordResetTokenReuse',
      title: 'A password-reset token is accepted more than once',
      endpoint: confirmPath, httpMethod: 'POST', parameter: 'token', observedAsRole: 'unauthenticated',
      description: `The same reset token was accepted twice — ${used.how}, then ${again.how}. A reset `
        + 'token is a single-use credential; one that survives its use is a standing key to the account.',
      impact: 'Anyone who obtains a used reset token can take the account over at any later time.',
      remediation: 'Invalidate the token on first use and give it a short expiry.',
      cwe: 'CWE-640', cweConfidence: 'confirmed',
      owaspApiCategory: 'API2:2023', owaspWebCategory: 'A07:2021',
      severityFactors: new SeverityFactors('straightforward', 'serious', 'none', 'credentials', 'public'),
      confidence: confidenceFrom({ reproduced: true, corroborated: true, unambiguous: true }),
      exchanges: [first, second]
    }]
  };
}

// ---------------------------------------------------------------------------
// Session fixation
// ---------------------------------------------------------------------------

/** `name=value` pairs out of Set-Cookie lines; a cookie being deleted maps to null. */
function cookiesSetBy(response) {
  const jar = new Map();
  for (const line of setCookieStringsFrom(response)) {
    const [pair, ...attributes] = String(line).split(';');
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    const expired = attributes.some(a => /^\s*max-age\s*=\s*(0|-\d+)\s*$/i.test(a))
      || attributes.some(a => {
        const m = /^\s*expires\s*=\s*(.+)$/i.exec(a);
        return m !== null && Date.parse(m[1]) < Date.now();
      });
    jar.set(name, value === '' || expired ? null : value);
  }
  return jar;
}

const cookieHeader = (jar) => [...jar.entries()]
  .filter(([, value]) => value !== null)
  .map(([name, value]) => `${name}=${value}`)
  .join('; ');


/**
 * Whether a session identifier handed out before sign-in still identifies the session after.
 *
 * The attack is planting: whoever can put an identifier in a victim's browser before they sign
 * in — a link on a shared machine, a subdomain that can set a cookie, a cookie the application
 * accepts from the address bar — holds the session the victim then signs in to. The defence is
 * one line in the sign-in handler, issuing a fresh identifier, and the defect is forgetting it.
 *
 * Decided by what the old identifier *does*, not by whether a Set-Cookie line came back. An
 * application can issue a new cookie and leave the old one valid, which is the same defect, and
 * an application can set nothing at sign-in because the pre-sign-in cookie was never a session
 * at all (an anti-forgery cookie, a locale), which is not. So:
 *
 *   1. the cookies the sign-in page hands an anonymous visitor are recorded;
 *   2. the application's own form is submitted carrying exactly those cookies;
 *   3. an address that answers differently signed in and anonymous is found, using the full
 *      jar after sign-in as the signed-in reading;
 *   4. the same address is asked with **only the cookies from step 1**, at their original values.
 *
 * Step 4 matching the signed-in reading is the finding. One control guards it: a second
 * anonymous visitor's cookies, never signed in, are sent to the same address. If they also
 * produce the signed-in reading, the page varies with having a cookie rather than with being
 * signed in, and nothing is claimed.
 */
export async function checkSessionFixation(scanner, {
  baseUrl, credentials, signInPath, probeCandidates = [], testId = 'SECA-FIXATION'
}) {
  if (!credentials?.username || !credentials?.password) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'No synthetic credentials were supplied, so there is no sign-in to plant an identifier before.' };
  }

  const form = await scanner.findSignInForm(baseUrl, { signInPath });
  if (form === null) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'No sign-in form is served as HTML, so there is no page that hands a visitor an '
               + 'identifier before sign-in. A token issued only by a sign-in request cannot be planted '
               + 'this way, and this is reported as not testable rather than as safe.' };
  }

  const pageUrl = at(baseUrl, `${form.page}`);
  const visit = async (label) => scanner.request({
    url: pageUrl, risk: SECURITY_RISK.PASSIVE, as: 'unauthenticated',
    testId: `${testId}:${label}`, note: 'an anonymous visitor opening the sign-in page'
  });

  const landing = await visit('visit');
  if (!landing.allowed) return { skipped: true, decision: landing.decision, findings: [] };
  const planted = new Map([...cookiesSetBy(landing)].filter(([, value]) => value !== null));
  if (planted.size === 0) {
    return { skipped: false, findings: [], ok: true,
             detail: `${form.page} sets no cookie before sign-in, so there is no identifier for anyone to plant` };
  }

  const filled = typeof landing.responseText === 'string'
    ? readSignInForm(landing.responseText, credentials.username, credentials.password) : null;
  if (filled === null) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${form.page} did not serve its sign-in form on a second visit, so it could not be submitted with the cookies that visit set.` };
  }

  const submitted = await scanner.request({
    url: new URL(filled.action || form.page, pageUrl).toString(),
    method: filled.method, risk: SECURITY_RISK.ACTIVE, isAuthentication: true,
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookieHeader(planted) },
    body: new URLSearchParams(filled.fields).toString(),
    as: credentials.username, testId: `${testId}:sign-in`,
    note: 'signing in through the application\'s own form, carrying the cookies the sign-in page set'
  });
  if (!submitted.allowed) return { skipped: true, decision: submitted.decision, findings: [] };

  const after = new Map(planted);
  for (const [name, value] of cookiesSetBy(submitted)) after.set(name, value);

  const shapeOf = result => [
    result.status,
    String(result?.responseHeaders?.location ?? '').split('?')[0],
    typeof result.responseText === 'string' ? Math.round(result.responseText.length / 64) : -1
  ].join('|');

  const location = String(submitted?.responseHeaders?.location ?? '');
  const candidates = dedupe([
    ...(location && submitted.status >= 300 && submitted.status < 400 ? [new URL(location, pageUrl).toString()] : []),
    ...probeCandidates,
    ...SESSION_WITNESS_PATHS,
    '/'
  ]).slice(0, MAX_WITNESS_CANDIDATES);

  let witness = null;
  for (const candidate of candidates) {
    const url = candidate.startsWith('http') ? candidate : at(baseUrl, `${candidate}`);
    const signedIn = await scanner.request({
      url, risk: SECURITY_RISK.ACTIVE, headers: { cookie: cookieHeader(after) },
      as: credentials.username, testId: `${testId}:signed-in`, note: 'the session after sign-in'
    });
    if (!signedIn.allowed) return { skipped: true, decision: signedIn.decision, findings: [] };
    const anonymous = await scanner.request({
      url, risk: SECURITY_RISK.PASSIVE, as: 'unauthenticated', testId: `${testId}:anonymous`,
      note: 'the same address with no cookies, to establish that it can tell the difference'
    });
    if (!anonymous.allowed) continue;
    if (shapeOf(signedIn) !== shapeOf(anonymous)) {
      witness = { url, signedIn, anonymous };
      break;
    }
  }

  if (witness === null) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `None of the ${plural(candidates.length, 'address', 'addresses')} tried answered differently `
               + 'signed in and anonymous, so whether the planted cookies authenticate cannot be read off any of '
               + 'them. That includes a sign-in that did not take, which is not evidence either way.' };
  }

  const replayed = await scanner.request({
    url: witness.url, risk: SECURITY_RISK.ACTIVE, headers: { cookie: cookieHeader(planted) },
    as: 'planted identifier', testId: `${testId}:planted`,
    note: 'only the cookies issued before sign-in, at their original values'
  });
  if (!replayed.allowed) return { skipped: true, decision: replayed.decision, findings: [] };

  const signedInShape = shapeOf(witness.signedIn);
  if (shapeOf(replayed) !== signedInShape) {
    const renewed = [...planted.keys()].filter(name => after.get(name) !== planted.get(name));
    return { skipped: false, findings: [], ok: true,
             detail: `the cookies issued before sign-in do not carry the session: ${witness.url} answered `
               + `${shapeOf(replayed)} with them and ${signedInShape} with the session`
               + (renewed.length > 0 ? ` (renewed at sign-in: ${renewed.join(', ')})` : '') };
  }

  // The control: a visitor who never signed in, holding cookies of the same names.
  const stranger = await visit('control');
  if (!stranger.allowed) return { skipped: true, decision: stranger.decision, findings: [] };
  const strangerJar = new Map([...cookiesSetBy(stranger)].filter(([, value]) => value !== null));
  const control = await scanner.request({
    url: witness.url, risk: SECURITY_RISK.PASSIVE, headers: { cookie: cookieHeader(strangerJar) },
    as: 'unauthenticated', testId: `${testId}:control`,
    note: 'cookies from a visitor who never signed in, to establish that a cookie alone does not produce this answer'
  });
  if (!control.allowed) return { skipped: true, decision: control.decision, findings: [] };
  if (shapeOf(control) === signedInShape) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${witness.url} answers the same way to a visitor who never signed in but holds the sign-in `
               + 'page\'s cookies, so it varies with having a cookie rather than with being signed in, and '
               + 'cannot show whether the planted identifier carries the session.' };
  }

  const kept = [...planted.keys()].filter(name => after.get(name) === planted.get(name));
  const names = [...planted.keys()].join(', ');
  return {
    skipped: false,
    findings: [{
      category: 'SessionFixation',
      title: 'The session identifier issued before sign-in still identifies the session after it',
      endpoint: new URL(filled.action || form.page, pageUrl).toString(), httpMethod: filled.method,
      observedAsRole: 'planted identifier',
      description: `An anonymous visit to ${form.page} was handed ${names}. Signing in as `
        + `${credentials.username} with exactly those cookies answered ${submitted.status}`
        + (kept.length > 0 ? `, and ${kept.join(', ')} ${kept.length === 1 ? 'was' : 'were'} not renewed` : '')
        + `. Sent alone at their original values, those cookies then read ${witness.url} as the signed-in `
        + `user does (${signedInShape}), where an anonymous request answers ${shapeOf(witness.anonymous)} and `
        + `a visitor who never signed in, holding the same cookie names, answers ${shapeOf(control)}.`,
      impact: 'Anyone able to place an identifier in a victim\'s browser before they sign in holds the '
        + 'session the victim signs in to, without ever learning the password.',
      remediation: 'Issue a new session identifier at sign-in and invalidate the one the visitor held '
        + 'before it.',
      cwe: 'CWE-384', cweConfidence: 'confirmed',
      owaspApiCategory: 'API2:2023', owaspWebCategory: 'A07:2021',
      severityFactors: new SeverityFactors('difficult', 'serious', 'none', 'credentials', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [landing, submitted, witness.signedIn, replayed, control]
    }]
  };
}

// ---------------------------------------------------------------------------
// Default credentials
// ---------------------------------------------------------------------------

/**
 * The pairs tried, and no more. Three, because every failed one counts towards a lockout on
 * the account it names, and a scan that locks out the real administrator has done the damage
 * it was meant to find.
 */
export const DEFAULT_CREDENTIALS = [
  ['admin', 'admin'],
  ['admin', 'password'],
  ['administrator', 'administrator']
];

/**
 * Whether the application lets somebody in with a password nobody chose.
 *
 * An installation's first administrator, a seeded test account left in place, a vendor default
 * never changed: each is an account anyone can sign in to by guessing what every guide lists.
 *
 * Decided by comparison, never by a status code. A deliberately wrong password for the same name
 * is the control, and a pair counts only when the session it hands back reads a page differently
 * from both an anonymous request and whatever the control's failed sign-in handed back. An
 * application that sets a cookie on every attempt therefore reports nothing, and neither does one
 * that signs in any password — that is a worse defect, and not this one.
 *
 * Never tries a name the owner configured as a test account — that account's password is known
 * and its lockout counter is the owner's — and never more than the three pairs above. Its
 * attempts are not marked as the configured sign-in, so a scope that permits only that, as a
 * production scope does, refuses every one of them.
 */
export async function checkDefaultCredentials(scanner, {
  baseUrl, configuredUsernames = [], probeCandidates = [], testId = 'SECA-DEFAULT'
}) {
  const configured = new Set(configuredUsernames.map(name => String(name).toLowerCase()));
  const pairs = DEFAULT_CREDENTIALS.filter(([username]) => !configured.has(username));
  if (pairs.length === 0) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'Every default name is one the owner configured as a test account, so none was tried.' };
  }

  const shapeOf = result => [
    result.status,
    String(result?.responseHeaders?.location ?? '').split('?')[0],
    typeof result.responseText === 'string' ? Math.round(result.responseText.length / 64) : -1
  ].join('|');
  const answerOf = result => [result.status, String(result?.responseHeaders?.location ?? '').split('?')[0]].join('|');

  const wrong = `qanxt-not-the-password-${Math.random().toString(36).slice(2, 10)}`;
  const control = await scanner.submitSignIn(baseUrl, pairs[0][0], wrong, {
    testId: `${testId}:control`, note: 'a password that cannot be right, to learn what a failed sign-in looks like'
  });
  if (!control?.allowed) return { skipped: true, decision: control?.decision, findings: [] };
  // A sign-in address that does not exist answers every pair the same way, and that is the
  // check's own guess failing rather than the application refusing a default. Reported as
  // "ok" it would have read as a tested application — the shape of defect 109, where a check
  // doing its own sign-in by convention read 404 as the application's answer.
  if (control.status === 404 || control.status === 405) {
    return { skipped: false, findings: [], inconclusive: true, exchanges: [control],
             reason: `The sign-in answered ${control.status}, so no sign-in was found to try a default `
               + 'password against. Declaring the sign-in in the application settings lets this run.' };
  }
  const controlCredential = credentialFrom(control);

  const candidates = dedupe([...probeCandidates, ...SESSION_WITNESS_PATHS, '/']).slice(0, MAX_WITNESS_CANDIDATES);
  const tried = [];
  for (const [username, password] of pairs) {
    const attempt = await scanner.submitSignIn(baseUrl, username, password, {
      testId: `${testId}:attempt`, note: `a default pair, ${username} with a listed default password`
    });
    if (!attempt?.allowed) return { skipped: true, decision: attempt?.decision, findings: [] };
    tried.push(`${username}/${attempt.status}`);
    const credential = credentialFrom(attempt);
    // Not "did it answer differently from a wrong password": an application that redirects every
    // attempt to the same place but hands a working session only to the right password answers
    // identically and is still letting the default in. The session is the evidence.
    if (credential === null) continue;

    for (const candidate of candidates) {
      const url = candidate.startsWith('http') ? candidate : at(baseUrl, `${candidate}`);
      const signedIn = await scanner.request({ url, risk: SECURITY_RISK.ACTIVE, headers: credential.headers,
        as: username, testId: `${testId}:witness`, note: 'the session the default pair handed back' });
      if (!signedIn.allowed) break;
      const anonymous = await scanner.request({ url, risk: SECURITY_RISK.PASSIVE, as: 'unauthenticated',
        testId: `${testId}:anonymous`, note: 'the same address with no session' });
      if (!anonymous.allowed || shapeOf(signedIn) === shapeOf(anonymous)) continue;
      if (controlCredential !== null) {
        const failed = await scanner.request({ url, risk: SECURITY_RISK.PASSIVE, headers: controlCredential.headers,
          as: 'failed sign-in', testId: `${testId}:control-session`,
          note: 'whatever a failed sign-in handed back, to establish it is not the same' });
        if (!failed.allowed || shapeOf(failed) === shapeOf(signedIn)) continue;
      }
      return {
        skipped: false,
        findings: [{
          category: 'DefaultCredentials',
          title: `The application accepts a default password for "${username}"`,
          endpoint: '/', httpMethod: 'POST', parameter: username, observedAsRole: username,
          description: `Signing in as "${username}" with a password every default-credentials list carries `
            + `answered ${attempt.status}${attempt.responseHeaders?.location ? ` → ${attempt.responseHeaders.location}` : ''}, `
            + `where a wrong password for the same name answered ${answerOf(control)}. The session it handed back `
            + `reads ${url} as ${shapeOf(signedIn)}, against ${shapeOf(anonymous)} with no session.`,
          impact: 'Anyone who tries the passwords every guide lists signs in as this account, with whatever '
            + 'it is allowed to do.',
          remediation: `Change the password of "${username}" or remove the account, and refuse to start with `
            + 'a default credential in place.',
          cwe: 'CWE-1392', cweConfidence: 'confirmed',
          owaspWebCategory: 'A07:2021', owaspApiCategory: 'API2:2023',
          severityFactors: new SeverityFactors('trivial', 'severe', 'none', 'credentials', 'public'),
          confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
          exchanges: [control, attempt, signedIn, anonymous]
        }]
      };
    }
  }
  return { skipped: false, findings: [], ok: true,
           detail: `no default pair signed in (${tried.join(', ')}; a wrong password answers ${answerOf(control)})` };
}

/**
 * What a reset answer says, with everything that varies per request taken out: the submitted
 * name masked, markup and scripts dropped, and any long random-looking word removed, so an
 * anti-forgery token or a request id cannot make two identical answers read as different.
 */
export function resetAnswer(result, submitted) {
  const shape = responseShape(result, submitted);
  if (typeof result.responseBody === 'object' && result.responseBody !== null) {
    return JSON.stringify({ status: shape.status, keys: shape.keys, meaningful: shape.meaningful });
  }
  const text = String(result.responseText ?? result.responseBody ?? '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replaceAll(submitted, '<username>')
    .replace(/\b[A-Za-z0-9_-]{16,}\b/g, ' ')
    .replace(/\b\d{4}-\d{2}-\d{2}T[\d:.]+Z?\b/g, ' ')
    // Numbers: a reference issued in sequence (`reset-5`, then `reset-6`) differs on every
    // request, as the registry's and the bank's do. A difference in wording survives this.
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 600);
  return JSON.stringify({ status: result.status, text });
}

/**
 * User enumeration through the password-reset form: "we have sent a link" for an account that
 * exists and "no account with that address" for one that does not.
 *
 * The application's own reset form, submitted twice for the known account and twice for one that
 * cannot exist. Each pair is its own control: an answer that differs between two identical
 * requests carries something per-request, and comparing it across accounts would report that
 * instead. Reported only when both pairs agree with themselves and disagree with each other.
 * Four submissions, two of which ask the application to send the known account a reset, which is
 * why it runs only where writes are authorised, like the other reset checks.
 */
export async function checkResetEnumeration(scanner, { baseUrl, knownUser, testId = 'SECA-RESET-ENUM' }) {
  if (!knownUser) {
    return { skipped: false, findings: [], inconclusive: true, reason: 'A known account is needed to compare against.' };
  }
  // The application's own form, and where there is none the conventional JSON address — both,
  // per defect 161. The comparison controls itself, but not against an address that is not
  // there: 404 to both requests is "the same answer" and would read as clean, so an address that
  // answers 404 or 405 to the known account is not a reset and the check says so.
  const found = await scanner.findPasswordResetForm(baseUrl, knownUser);
  const form = found ?? {
    url: at(baseUrl, '/api/password-reset'), method: 'POST',
    headers: { 'content-type': 'application/json' }, body: { username: knownUser }, byConvention: true
  };
  const absent = /@/.test(knownUser) ? `${ABSENT_USER}@example.invalid` : ABSENT_USER;
  const bodyFor = who => {
    if (form.fields) {
      const fields = { ...form.fields };
      for (const [name, value] of Object.entries(fields)) if (value === knownUser) fields[name] = who;
      return new URLSearchParams(fields).toString();
    }
    if (form.body && typeof form.body === 'object') {
      return JSON.stringify(Object.fromEntries(Object.entries(form.body).map(([k, v]) => [k, v === knownUser ? who : v])));
    }
    return String(form.body ?? '').replaceAll(knownUser, who);
  };
  const ask = async (who, label) => scanner.request({
    url: form.url, method: form.method, risk: SECURITY_RISK.STATE_CHANGING,
    headers: form.headers ?? { 'content-type': 'application/x-www-form-urlencoded' },
    body: bodyFor(who), as: 'unauthenticated', testId: `${testId}:${label}`,
    note: `a reset request for ${label === 'known-1' || label === 'known-2' ? 'the known account' : 'an account that cannot exist'}, to compare the answers`
  });

  const answers = [];
  for (const [who, label] of [[knownUser, 'known-1'], [absent, 'absent-1'], [knownUser, 'known-2'], [absent, 'absent-2']]) {
    const result = await ask(who, label);
    if (!result.allowed) return { skipped: true, decision: result.decision, findings: [] };
    answers.push({ who, label, result, said: resetAnswer(result, who) });
  }
  const [k1, a1, k2, a2] = answers;
  const exchanges = answers.map(a => a.result);

  // Answers that are not a reset taking a request, each of which is "the same answer" for both
  // accounts and would otherwise read as clean: nothing there (404, 405), a sign-in wall in front
  // of everything (401, 403 — permits-legacy), and, at the guessed address only, a page rather
  // than an API answer (a single-page application's shell — clinic-spa).
  const notAReset = [404, 405, 401, 403].includes(k1.result.status)
    || (form.byConvention && !(typeof k1.result.responseBody === 'object' && k1.result.responseBody !== null));
  if (notAReset) {
    const what = [401, 403].includes(k1.result.status) ? `refused it (${k1.result.status}) before reading it`
      : [404, 405].includes(k1.result.status) ? `answered ${k1.result.status}`
      : `answered with a page rather than an API answer (${k1.result.status})`;
    return { skipped: false, findings: [], inconclusive: true, exchanges,
             reason: form.byConvention
               ? `No password-reset form was found, and the conventional /api/password-reset ${what}, so there was nothing to compare.`
               : `The reset form's own address ${what} for an existing account, so it is not taking requests.` };
  }

  if (k1.said !== k2.said || a1.said !== a2.said) {
    return { skipped: false, findings: [], inconclusive: true, exchanges,
             reason: 'The same reset request answered differently twice, so a difference between accounts '
               + 'could be that variation rather than the account. Nothing is reported either way.' };
  }
  if (k1.said === a1.said) {
    return { skipped: false, findings: [], ok: true, exchanges,
             detail: `an existing account and one that cannot exist got the same answer (${k1.result.status})` };
  }

  const statusDiffers = k1.result.status !== a1.result.status;
  return {
    skipped: false, exchanges,
    findings: [{
      category: 'UserEnumeration',
      subject: `reset-enumeration:${new URL(form.url).pathname}`,
      title: 'The password-reset form says whether an account exists',
      endpoint: new URL(form.url).pathname, httpMethod: form.method, parameter: 'username',
      observedAsRole: 'unauthenticated',
      description: `A reset requested for an existing account and one requested for an account that cannot `
        + `exist get different answers${statusDiffers ? ` (${k1.result.status} and ${a1.result.status})` : ''}, and `
        + 'each answer was the same when asked twice, so the difference is the account. The submitted name was '
        + 'masked and per-request values dropped before comparing.',
      impact: 'Anyone can confirm which addresses or names have an account, without a single sign-in attempt '
        + 'and without tripping a lockout.',
      remediation: 'Answer every reset request with the same message, such as "if an account exists, a link has been sent".',
      cwe: 'CWE-204', cweConfidence: 'confirmed',
      owaspApiCategory: 'API2:2023', owaspWebCategory: 'A07:2021',
      severityFactors: new SeverityFactors('trivial', 'minimal', 'none', 'nonSensitive', 'public'),
      confidence: confidenceFrom({ reproduced: true, corroborated: true, unambiguous: true }),
      exchanges
    }]
  };
}

// ---------------------------------------------------------------------------
// Session identifier predictability (WSTG-SESS-01)
// ---------------------------------------------------------------------------

const SESSION_NAME = /sess|sid|auth|token|jwt/i;
const NOT_A_SESSION = /csrf|xsrf|antiforgery|requestverification|consent|locale|lang|theme/i;
export const SESSION_SAMPLES = 6;
/** Below this many bits a session identifier can be guessed; OWASP asks for 64. The estimate from
 * six samples undercounts the alphabet, so the line is drawn lower than the target. */
export const MIN_SESSION_BITS = 48;

/**
 * What is wrong with a set of session values issued to separate visitors, or null.
 *
 * Two questions, each decided only where the samples can answer it. A counter: every value is the
 * same prefix and a number that rises with each issue, by steps a counter or a clock would take.
 * Too little randomness: the values are the same length, and the positions that vary, times the
 * bits each can carry given the characters seen there, come to fewer than `MIN_SESSION_BITS`. A
 * signed token whose signature varies passes the second easily, which is right: guessing one needs
 * the key.
 *
 * @param {string[]} values distinct values, in the order they were issued
 */
export function sessionValueWeakness(values) {
  if (values.length < 4) return null;
  const parsed = values.map(v => /^(.*?)(\d+)$/.exec(v));
  if (parsed.every(m => m !== null) && parsed.every(m => m[1] === parsed[0][1])) {
    const numbers = parsed.map(m => Number(m[2]));
    const steps = numbers.slice(1).map((n, i) => n - numbers[i]);
    if (numbers.every(Number.isFinite) && steps.every(s => s > 0 && s <= 1_000_000)) {
      return { kind: 'sequence', prefixLength: parsed[0][1].length, maxStep: Math.max(...steps) };
    }
  }
  const length = values[0].length;
  if (values.some(v => v.length !== length)) return null;
  let varying = 0;
  const alphabet = new Set();
  for (let i = 0; i < length; i++) {
    const column = new Set(values.map(v => v[i]));
    if (column.size === 1) continue;
    varying += 1;
    for (const c of column) alphabet.add(c);
  }
  const bits = Math.round(varying * Math.log2(Math.max(2, alphabet.size)));
  return bits < MIN_SESSION_BITS ? { kind: 'low-entropy', bits, length, varying } : null;
}

/** The session-named cookies a response sets, value kept in memory and never reported. */
function sessionCookiesSetBy(response) {
  return new Map([...cookiesSetBy(response)]
    .filter(([name, value]) => value !== null && SESSION_NAME.test(name) && !NOT_A_SESSION.test(name)));
}

/**
 * Whether the session identifiers the application issues can be predicted.
 *
 * Six samples from separate visitors: the session cookie the sign-in page hands an anonymous
 * visitor, or, where none is issued before sign-in, the one each of six sign-ins through the
 * application's own form hands back. Values are compared in memory and never written into a
 * finding, an observation or a log.
 */
export async function checkSessionPredictable(scanner, {
  baseUrl, credentials, signInPath, testId = 'SECA-SESSION-PREDICT'
}) {
  const form = await scanner.findSignInForm(baseUrl, { signInPath });
  if (form === null) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'No sign-in form is served as HTML, so there is no page to collect session identifiers from.' };
  }
  const pageUrl = at(baseUrl, `${form.page}`);
  const visit = (label) => scanner.request({
    url: pageUrl, risk: SECURITY_RISK.PASSIVE, as: 'unauthenticated',
    testId: `${testId}:${label}`, note: 'a separate anonymous visitor opening the sign-in page'
  });

  const collect = async (source) => {
    const byName = new Map();
    const exchanges = [];
    for (let i = 1; i <= SESSION_SAMPLES; i++) {
      const sample = await source(i);
      if (sample === null) return null;
      if (sample.skipped) return sample;
      exchanges.push(sample.exchange);
      for (const [name, value] of sample.cookies) {
        if (!byName.has(name)) byName.set(name, []);
        byName.get(name).push(value);
      }
    }
    return { byName, exchanges };
  };

  // Before sign-in.
  let origin = 'issued by the sign-in page to separate anonymous visitors';
  let samples = await collect(async (i) => {
    const r = await visit(`visit-${i}`);
    if (!r.allowed) return { skipped: true, decision: r.decision };
    return { exchange: r, cookies: sessionCookiesSetBy(r) };
  });
  if (samples?.skipped) return { skipped: true, decision: samples.decision, findings: [] };
  let chosen = [...(samples?.byName ?? new Map())].find(([, v]) => v.length === SESSION_SAMPLES);

  // After sign-in, where nothing was issued before it.
  if (!chosen) {
    if (!credentials?.username || !credentials?.password) {
      return { skipped: false, findings: [], inconclusive: true,
               reason: 'The sign-in page issues no session cookie, and no synthetic credentials were supplied to sign in with.' };
    }
    origin = 'handed back by separate sign-ins through the application\'s own form';
    samples = await collect(async (i) => {
      const landing = await visit(`sign-in-page-${i}`);
      if (!landing.allowed) return { skipped: true, decision: landing.decision };
      const filled = typeof landing.responseText === 'string'
        ? readSignInForm(landing.responseText, credentials.username, credentials.password) : null;
      if (filled === null) return null;
      const jar = cookiesSetBy(landing);
      const submitted = await scanner.request({
        url: new URL(filled.action || form.page, pageUrl).toString(),
        method: filled.method, risk: SECURITY_RISK.ACTIVE, isAuthentication: true,
        headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookieHeader(jar) },
        body: new URLSearchParams(filled.fields).toString(),
        as: credentials.username, testId: `${testId}:sign-in-${i}`,
        note: `signing in, ${i} of ${SESSION_SAMPLES}, to compare the session identifiers issued`
      });
      if (!submitted.allowed) return { skipped: true, decision: submitted.decision };
      return { exchange: submitted, cookies: sessionCookiesSetBy(submitted) };
    });
    if (samples === null) {
      return { skipped: false, findings: [], inconclusive: true,
               reason: `${form.page} did not serve its sign-in form on every visit, so six sign-ins could not be made.` };
    }
    if (samples.skipped) return { skipped: true, decision: samples.decision, findings: [] };
    chosen = [...samples.byName].find(([, v]) => v.length === SESSION_SAMPLES);
  }

  if (!chosen) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'Neither the sign-in page nor six sign-ins set the same session-named cookie every time, '
               + 'so there were no identifiers to compare. A session held in the page rather than a cookie is not read here.' };
  }
  const [name, issued] = chosen;
  const distinct = [...new Set(issued)];
  if (distinct.length < 4) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${SESSION_SAMPLES} values of ${name} ${origin} held only ${distinct.length} distinct values, `
               + 'so the cookie is not a per-visitor identifier this check can judge.' };
  }

  const weakness = sessionValueWeakness(distinct);
  if (weakness === null) {
    return { skipped: false, findings: [], ok: true,
             detail: `${distinct.length} values of ${name} ${origin} neither count up nor fall below `
               + `${MIN_SESSION_BITS} bits of estimated randomness` };
  }

  const sequence = weakness.kind === 'sequence';
  return {
    skipped: false,
    findings: [{
      category: 'PredictableSessionId',
      subject: `session-predictable:${name}`,
      title: sequence ? 'Session identifiers are issued in sequence' : 'Session identifiers carry too little randomness',
      endpoint: form.page, httpMethod: origin.startsWith('issued') ? 'GET' : 'POST', parameter: name,
      observedAsRole: 'unauthenticated',
      description: (sequence
        ? `${distinct.length} values of the ${name} cookie ${origin} were a fixed ${weakness.prefixLength}-character `
          + `prefix and a number rising with each issue, by at most ${weakness.maxStep}.`
        : `${distinct.length} values of the ${name} cookie ${origin} were ${weakness.length} characters long and `
          + `only ${weakness.varying} positions varied, about ${weakness.bits} bits of randomness against the `
          + '64 a session identifier needs.')
        + ' The values themselves are not reproduced here or in the evidence.',
      impact: 'Whoever can guess a session identifier is signed in as whoever holds it, with no password.',
      remediation: 'Use the framework\'s own session identifiers, generated from a cryptographically secure '
        + 'random source with at least 64 bits of entropy.',
      cwe: sequence ? 'CWE-340' : 'CWE-330', cweConfidence: 'confirmed',
      owaspApiCategory: 'API2:2023', owaspWebCategory: 'A07:2021',
      severityFactors: new SeverityFactors(sequence ? 'straightforward' : 'difficult', 'severe', 'none', 'credentials', 'public'),
      confidence: confidenceFrom({ reproduced: true, corroborated: false, unambiguous: sequence }),
      // Exchanges carry Set-Cookie values; the scanner's evidence redaction removes them.
      exchanges: samples.exchanges.slice(0, 2)
    }]
  };
}

/**
 * A password the sign-in page hands back (WSTG-ATHN-06 adjacent, CWE-200).
 *
 * A failed sign-in that re-renders the form with `value="<what you typed>"` in the password
 * box, or repeats it in a hidden field or a message, puts the password in the page: in the
 * browser's cache, in a screenshot, in the back-forward cache, and in front of anyone who opens
 * view-source on a shared machine. One wrong attempt for the known account, with a value made
 * for this test, so any appearance of it in the answer is the password coming back and nothing
 * else. Where it appears is reported (password box, hidden field, text), because the fix is
 * the same and the reader should know which.
 */
export async function checkPasswordEcho(scanner, { baseUrl, signInPath = null, knownUser, testId = 'SECA-PW-ECHO' }) {
  if (!knownUser) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'No account name was configured, so a failed sign-in for a real account could not be made.' };
  }
  const form = await scanner.findSignInForm(baseUrl, { signInPath });
  if (form === null) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'No sign-in form is served as HTML, so there is no form that could re-render a password.' };
  }
  const pageUrl = at(baseUrl, `${form.page}`);
  const landing = await scanner.request({
    url: pageUrl, risk: SECURITY_RISK.PASSIVE, as: 'unauthenticated', testId: `${testId}:visit`, note: 'opening the sign-in page'
  });
  if (!landing.allowed) return { skipped: true, decision: landing.decision, findings: [] };
  const marker = `Qn${Math.random().toString(36).slice(2, 10)}Pw7!`;
  const filled = typeof landing.responseText === 'string' ? readSignInForm(landing.responseText, knownUser, marker) : null;
  if (filled === null) {
    return { skipped: false, findings: [], inconclusive: true, reason: `${form.page} did not serve a sign-in form to fill.` };
  }
  const jar = new Map([...cookiesSetBy(landing)].filter(([, v]) => v !== null));
  const submitted = await scanner.request({
    url: new URL(filled.action || form.page, pageUrl).toString(), method: filled.method,
    risk: SECURITY_RISK.ACTIVE, isAuthentication: true,
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...(jar.size ? { cookie: cookieHeader(jar) } : {}) },
    body: new URLSearchParams(filled.fields).toString(),
    as: 'unauthenticated', testId: `${testId}:sign-in`,
    note: 'one sign-in with a wrong password made for this test'
  });
  if (!submitted.allowed) return { skipped: true, decision: submitted.decision, findings: [] };
  const exchanges = [landing, submitted];
  let answer = submitted;
  if (submitted.status >= 300 && submitted.status < 400 && submitted.responseHeaders?.location) {
    for (const [name, value] of cookiesSetBy(submitted)) if (value !== null) jar.set(name, value);
    const next = await scanner.request({
      url: new URL(String(submitted.responseHeaders.location), pageUrl).toString(), risk: SECURITY_RISK.PASSIVE,
      as: 'unauthenticated', headers: jar.size ? { cookie: cookieHeader(jar) } : {},
      testId: `${testId}:after`, note: 'where the failed sign-in led'
    });
    if (next.allowed) { exchanges.push(next); answer = next; }
  }
  const text = `${answer.responseText ?? ''}\n${submitted === answer ? '' : submitted.responseText ?? ''}`;
  if (!text.includes(marker)) {
    return { skipped: false, findings: [], ok: true,
             detail: `a wrong password was submitted to ${form.page} and does not appear anywhere in the answer` };
  }
  const where = [];
  for (const m of text.matchAll(/<input\b[^>]*>/gi)) {
    if (!m[0].includes(marker)) continue;
    const type = (/\btype\s*=\s*["']?([a-z]+)/i.exec(m[0])?.[1] ?? 'text').toLowerCase();
    where.push(type === 'password' ? 'the password box\'s value' : type === 'hidden' ? 'a hidden field' : `a ${type} field`);
  }
  if (where.length === 0) where.push('the text of the page');
  const places = [...new Set(where)].join(' and ');
  return { skipped: false, findings: [{
    category: 'CredentialExposure',
    subject: `pw-echo:${form.page}`,
    title: 'A failed sign-in hands the typed password back in the page',
    endpoint: form.page, httpMethod: filled.method,
    description: `A sign-in to ${form.page} for ${knownUser} with a wrong password made for this test was answered with that `
      + `password in ${places}. It was sent nowhere else, so its appearance is the password coming back.`,
    impact: 'The password sits in the page: in the browser cache and back-forward cache, in view-source on a shared '
      + 'machine, and in any screenshot or recording. A user who mistyped one character has handed over a near-copy of their password.',
    remediation: 'Never write a submitted password back into the response. Re-render a failed sign-in with the '
      + 'password box empty and keep only the account name.',
    cwe: 'CWE-200', cweConfidence: 'likely',
    owaspWebCategory: 'A07:2021', owaspApiCategory: 'API2:2023',
    severityFactors: new SeverityFactors('difficult', 'serious', 'none', 'credentials', 'public'),
    confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }),
    exchanges
  }] };
}
