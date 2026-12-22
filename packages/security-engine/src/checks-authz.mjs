/**
 * Authorization: the brief's highest-priority capability.
 *
 * Every check here works the same way and the shape is the point:
 *
 *   establish that the owner CAN                 (the control)
 *   establish that the non-owner CANNOT          (the claim)
 *
 * Without the control a refusal proves nothing — an endpoint that answers 404 to everybody
 * is broken, not secure, and a scanner that cannot tell those apart will report a healthy
 * application as hardened and a broken one as fine. Every finding below carries both
 * exchanges for exactly that reason.
 *
 * The identities are synthetic and belong to the lab. Nothing here uses a real account.
 */
import { SECURITY_RISK } from './scope-guard.mjs';
import { SeverityFactors, confidenceFrom } from './severity.mjs';
import { authHeaders } from './credentials.mjs';
import { at } from './target-url.mjs';
import { plural } from './plural.mjs';
import { arrivedAt, changedNothing, distinguishedTheTwo, encodeBody, stateChangeAccepted,
  theAlertIsThePagesOwn, thePageChangesOnItsOwn } from './checks-request.mjs';
import { templateFromLiteral } from './checks-api.mjs';

/** Statuses that count as a refusal. 404 is included: not telling a stranger a resource
 *  exists is a legitimate answer, and the brief names both. */
const REFUSED_STATUS = new Set([401, 403, 404]);

/**
 * Whether a response refused to hand over the resource.
 *
 * A status set of 401, 403 and 404 misses how most web applications actually protect a
 * page: they redirect to the sign-in form. Meridian Freight answers 302 with an empty body
 * for every protected route, and because 302 was not in the set, every one of those routes
 * was reported as "protected data is served to an unauthenticated caller" — 67 Critical
 * findings, all false, on an application that served nothing at all. That is worse than
 * finding none: 67 phantom criticals bury whatever is real and teach a team to ignore the
 * scanner.
 *
 * Three ways a response can refuse:
 *
 * A redirect serves no body, so nothing protected can have been disclosed by it. The one
 * exception is a redirect to the same path, which is canonicalisation rather than a
 * refusal, and that is reported as undecided rather than guessed at.
 *
 * A body that is a sign-in form is the application asking for credentials, whatever status
 * it carries — plenty answer 200 and render the login page.
 *
 * And the statuses that say no in words.
 */
export function refusal(response, requestedPath = '') {
  const status = Number(response?.status ?? 0);

  if (REFUSED_STATUS.has(status)) return { refused: true, how: `answered ${status}` };

  if (status >= 300 && status < 400) {
    const location = headerOf(response, 'location') ?? '';
    if (location !== '' && samePath(location, requestedPath)) {
      return { refused: false, undecided: true, how: `redirected to itself (${location})` };
    }
    return {
      refused: true,
      how: /sign-?in|log-?in|auth|session/i.test(location)
        ? `redirected to ${location}, which asks for credentials`
        : `answered ${status} with no body, so nothing was served`
    };
  }

  if (looksLikeSignInPage(response?.responseBody)) {
    // Unless the sign-in screen is what was asked for, in which case the form is the resource.
    if (isTheSignInPage(requestedPath)) {
      return { refused: false, how: `answered ${status} with the sign-in screen, which is what this address is` };
    }
    return { refused: true, how: `answered ${status} with a sign-in form rather than the resource` };
  }

  return { refused: false, how: `answered ${status}` };
}

function headerOf(response, name) {
  const headers = response?.headers;
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  return headers[name] ?? headers[name.toLowerCase()] ?? null;
}

function samePath(location, requestedPath) {
  try {
    return new URL(location, 'http://placeholder.invalid').pathname === requestedPath.split('?')[0];
  } catch {
    return false;
  }
}

/** A body that is asking for credentials rather than answering the request. */
function looksLikeSignInPage(body) {
  if (typeof body !== 'string' || body === '') return false;
  return /<input[^>]+type=["\']?password/i.test(body);
}

/**
 * Whether the address requested is the sign-in screen itself.
 *
 * A password field in a body means "credentials please" on every address but one: the sign-in
 * page, where it means the page. The scan's own surface includes that address, so every check
 * that calls `refusal` was told the sign-in page had been refused — and `authz.vertical`
 * recorded, on the demo bank, *"http://127.0.0.1:4900/sign-in is refused to customer okafor
 * (200) and shown to supervisor vance (200)"*. A 200 described as a refusal, about the one
 * screen in an application that is unauthenticated by design.
 *
 * No finding came of it, because the POST was refused and the check passed. But it is the shape
 * this file is full of: a check reading its own premise as the application's answer, with a
 * sentence in the report that cannot be true.
 *
 * The last segment, matched exactly, rather than the whole path. `/login` is the sign-in page
 * and `/account/login-history` is a record of sign-ins that an application may well protect, and
 * a substring test cannot tell them apart.
 */
const SIGN_IN_SEGMENTS = new Set([
  'signin', 'sign-in', 'sign_in', 'login', 'log-in', 'log_in', 'logon',
  'auth', 'authenticate', 'session', 'sessions'
]);

function isTheSignInPage(requestedPath) {
  if (typeof requestedPath !== 'string' || requestedPath === '') return false;
  let pathname;
  try {
    pathname = new URL(requestedPath, 'http://placeholder.invalid').pathname;
  } catch {
    pathname = requestedPath.split('?')[0] ?? '';
  }
  const last = pathname.toLowerCase().replace(/\/+$/, '').split('/').pop() ?? '';
  return SIGN_IN_SEGMENTS.has(last.replace(/\.(html?|php|aspx?|jsp)$/, ''));
}

/**
 * Broken object level authorization — one user reading another's object by identifier.
 *
 * @param owner     { cookie, label, resourceId }  who legitimately owns it
 * @param intruder  { cookie, label }              who should not see it
 */
export async function checkBola(scanner, {
  baseUrl, path, owner, intruder,
  /**
   * Where the owner's resource came from: 'declared' when a caller who knows the data named
   * it, 'assumed' when it was read off an address discovery happened to reach.
   *
   * The difference decides whether a finding is possible at all. BOLA needs a record that
   * one identity may see and another must not, and an address the crawl reached establishes
   * only the first half. Deriving the identifier and then treating both identities reading it
   * as a finding reports an IDOR on every record two roles may legitimately share.
   *
   * Measured: pointed at freight's `/api/shipments/{id}` with the identifier taken from a
   * sample URL, this check reported "readonly can read a resource owned by ops.lead". The
   * application is right and the finding was wrong — `role-viewer` holds `shipment:read` by
   * design, and shipments belong to customers rather than to users. The control group is what
   * caught it: the finding persisted with the planted defect switched off.
   *
   * The same reasoning is already written into the vertical-escalation check: "Both roles
   * reached it. That is only a defect if the route was meant to be restricted, and nothing
   * observed here says it was."
   */
  resourceOwnership = 'declared',
  /** Why the record is the owner's, in a sentence, when that is not simply what was declared:
   *  the screen it was found on belongs to the owner's declared resource. */
  ownershipEvidence = null,
  testId = 'SECA-BOLA'
}) {
  const sameActor = sameIdentity(owner, intruder);
  if (sameActor) {
    return {
      skipped: false, findings: [], inconclusive: true,
      reason: `Not evaluated: the owning and intruding identities are the same one `
        + `(${owner.label}), matched on ${sameActor}. An identity reading its own record is `
        + 'the application working. Supply two distinct identities.'
    };
  }

  // The check compares what the owner can read against what a stranger can read, so it
  // needs to know which resource is the owner's. Without one it used to interpolate
  // `undefined` into the URL and then report that the stranger's response "did not contain
  // undefined" — a verdict assembled from a missing input, in a sentence no reader could
  // act on. A check that cannot do its job says so.
  // A literal identifier is an identifier, and the template is derived where there is none.
  //
  // Exactly the reasoning `checkErrorDisclosure` already carries, and the same fix. This
  // required `{id}` in the path, which only an API endpoint ever carries: a page's route is
  // recorded literally, `/accounts/acc-1001`, so no page could ever be asked the BOLA
  // question — the one the surface builder itself calls "the highest-priority capability in
  // the brief".
  //
  // Measured on a retail banking target: five identities with declared resources, four
  // authenticated account pages each carrying an account id, a planted defect serving any
  // customer's account to any signed-in customer, and `authz.bola` never configured against
  // one of them. An application whose records are served as HTML rather than JSON got no
  // object-level authorization testing at all.
  const templated = path.includes('{id}') ? path : (templateFromLiteral(path) ?? path);

  const resourceId = owner?.resourceId;
  if (templated.includes('{id}') && (resourceId === undefined || resourceId === null || resourceId === '')) {
    return {
      skipped: false, findings: [], inconclusive: true,
      reason: 'No resource belonging to the owning identity was supplied, so there is nothing '
        + 'for another identity to try to read. Give the identity a resourceId it owns.'
    };
  }

  const url = at(baseUrl, `${templated.replace('{id}', resourceId ?? '')}`);

  const control = await scanner.request({
    url, risk: SECURITY_RISK.ACTIVE, testId: `${testId}:control`,
    headers: authHeaders(owner), as: owner.label,
    note: resourceOwnership === 'declared'
      ? 'the owner reading their own resource'
      : 'an identity reading a record discovery saw it reach'
  });
  if (!control.allowed) return { skipped: true, decision: control.decision, findings: [] };

  const attempt = await scanner.request({
    url, risk: SECURITY_RISK.ACTIVE, testId: `${testId}:attempt`,
    headers: authHeaders(intruder), as: intruder.label,
    note: 'another user reading the same resource'
  });
  if (!attempt.allowed) return { skipped: true, decision: attempt.decision, findings: [] };

  // The control has to work, or the whole comparison is meaningless.
  if (control.status !== 200) {
    return {
      skipped: false, findings: [], inconclusive: true,
      reason: `The owner could not read their own resource (${control.status}), so nothing can be `
        + 'concluded about whether another user can. This is reported as inconclusive rather '
        + 'than as a pass, because an endpoint that refuses everybody is not evidence of access control.'
    };
  }

  if (refusal(attempt, path).refused) {
    return { skipped: false, findings: [], ok: true,
             detail: `owner ${control.status}, ${intruder.label} ${attempt.status}` };
  }

  // The owner's own answer has to hold something of theirs. An endpoint that echoes the
  // identifier it was asked about beside an empty list — `{ customerId: 'acc-1001', payees: [] }`
  // — names the identifier in every response to everybody, so "the intruder's body contains
  // it" would be true of a correctly restricted endpoint that returns the caller's own empty
  // list. Asked with the wrong kind of reference (an account id where the route takes a
  // customer id) this is exactly what comes back, and it is not a record to leak.
  if (control.responseBody && typeof control.responseBody === 'object'
      && !holdsMoreThan(control.responseBody, resourceId)) {
    return {
      skipped: false, findings: [], inconclusive: true,
      reason: `${owner.label} asked for ${resourceId} and the answer held nothing but that identifier, `
        + 'so there was no record of theirs for another identity to be shown. Either the route takes a '
        + 'different kind of reference than the one declared, or the record is empty.'
    };
  }

  // The response has to actually contain the owner's data. A 200 carrying an empty list is
  // not a leak, and calling it one is how a scanner loses its reader.
  //
  // Or the intruder was handed exactly what the owner was handed. A record is not obliged to
  // name its own reference: the bank's statement download is a plain-text file whose body
  // says "statement 2026-11" and never "stm-2001-11", so a check that insisted on the
  // identifier could not see a statement served to the wrong customer however plainly it
  // was. Identical bodies that carry data are the same record — a shell or an empty body
  // carries none, which is what keeps a client-rendered application's index page out.
  const textOf = response => typeof response?.responseText === 'string'
    ? response.responseText
    : JSON.stringify(response?.responseBody ?? '');
  const identical = textOf(attempt) === textOf(control) && carriesData(control).hasData;
  // An identifier in the intruder's body is evidence only where the body is the owner's
  // record. An endpoint that echoes the identifier it was asked about names it in every
  // answer, including a correct one that hands the caller their own records under it — so in
  // a JSON body the identifier counts when most of what the owner was given came back too.
  const ownersValues = valuesOf(control.responseBody, resourceId);
  const echoedBack = ownersValues.length === 0 ? 0
    : ownersValues.filter(v => new Set(valuesOf(attempt.responseBody, resourceId)).has(v)).length / ownersValues.length;
  const isJson = attempt.responseBody && typeof attempt.responseBody === 'object';
  const named = !identical
    && JSON.stringify(attempt.responseBody ?? '').includes(owner.resourceId)
    && (!isJson || echoedBack >= 0.5);
  const sameRecord = identical;
  const leaked = named || sameRecord;

  if (!leaked) {
    return { skipped: false, findings: [], ok: true,
             detail: `${intruder.label} received ${attempt.status} but the body did not contain ${owner.resourceId}` };
  }

  // Both identities read the record. That is a finding only if the record was the first
  // one's to see and not the second's, and an identifier taken off an address the crawl
  // reached does not say so. Most records two roles can both read are records two roles are
  // both meant to read: a read-only auditor reading a shipment is the application working.
  //
  // So a derived resource can establish a pass — the intruder was refused — and cannot
  // establish a finding. Saying which is missing beats both a false finding and the old
  // "no resource was supplied", because the identifier is no longer what is missing.
  if (resourceOwnership !== 'declared') {
    return {
      skipped: false, findings: [], inconclusive: true,
      reason: `Not evaluated: ${owner.label} and ${intruder.label} both read ${resourceId}, and `
        + 'nothing establishes that it was private to the first. Its identifier was taken from '
        + 'an address discovery reached, which shows the record is visible to that identity and '
        + 'says nothing about whether the other was meant to see it — and a record two roles may '
        + 'both read is the ordinary case. Name a resource one identity owns, or map the '
        + 'application again as each identity and compare what each is shown.'
    };
  }

  return {
    skipped: false,
    findings: [{
      category: 'BOLA',
      title: `${intruder.label} can read a resource owned by ${owner.label}`,
      // The route, not the address the target happened to carry.
      //
      // This reported `path`, which on the demo bank is a literal account page the crawl
      // reached — so a finding whose every exchange is against `/accounts/acc-1001` was filed
      // against `/accounts/acc-2002`, an address that was never requested. A reader triaging it
      // opens the wrong record and finds the application behaving correctly. The defect is in
      // the lookup and belongs to every identifier the route takes, which is what the template
      // says and what the bank's own ground truth names (`/accounts/{id}`).
      endpoint: templated, httpMethod: 'GET', parameter: 'id', observedAsRole: intruder.label,
      description: `${owner.label} reads ${owner.resourceId} and receives ${control.status}, which is correct. `
        + `${intruder.label}, who does not own it, requests the same identifier and receives `
        + (named
          ? `${attempt.status} with ${owner.resourceId} in the body.`
          : `${attempt.status} and a body identical to the one ${owner.label} received.`)
        + ` Both requests went to ${url}.`
        + (ownershipEvidence ? ` ${ownershipEvidence}` : ''),
      impact: 'Any authenticated user can read another user\'s data by changing an identifier in the URL.',
      remediation: 'Check ownership on every object lookup, not only on the collection that lists them.',
      cwe: 'CWE-639', cweConfidence: 'confirmed',
      owaspApiCategory: 'API1:2023', owaspWebCategory: 'A01:2021',
      severityFactors: new SeverityFactors('trivial', 'serious', 'authenticatedUser', 'personalData', 'authenticatedUsers'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [control, attempt]
    }]
  };
}

/**
 * Whether two actors are the same identity, and on what evidence.
 *
 * Label alone is not enough: a caller may hand the same credential under two names. What
 * authenticates the request is what decides, so the headers and the cookie are compared too,
 * and the reason is returned so the check can say how it knows.
 *
 * @returns {string|null} what matched, or null when they are genuinely different
 */
function sameIdentity(a, b) {
  if (!a || !b) return null;
  if (a === b) return 'the same object';
  if (a.label && b.label && a.label === b.label) return 'their label';
  if (a.cookie && b.cookie && a.cookie === b.cookie) return 'the same session cookie';
  const headersOf = x => JSON.stringify(Object.entries(x.headers ?? {}).sort());
  const both = headersOf(a);
  if (both !== '[]' && both === headersOf(b)) return 'identical authentication headers';
  return null;
}

/** Broken function level authorization — a lesser role reaching a privileged route. */
export async function checkVerticalEscalation(scanner, {
  baseUrl, path, privileged, lesser,
  witnessUrl = null, method = 'GET', body = null, contentType = 'application/json',
  tokenField = null, tokenHeader = 'x-csrf-token', declaredRestrictedControl = null,
  testId = 'SECA-VERT'
}) {
  const url = at(baseUrl, `${path}`);

  // Two identities that are one identity cannot establish anything. The caller resolved both
  // of these by position once, got the administrator twice, and this check dutifully compared
  // him with himself and reported that both roles reached the route — on evidence that could
  // not have come out any other way. It reads as a scoping limit and is a check that could
  // never fail, which is the more dangerous of the two.
  const same = sameIdentity(privileged, lesser);
  if (same) {
    return {
      skipped: false, findings: [], inconclusive: true,
      reason: `Not evaluated: the privileged and lesser identities are the same one `
        + `(${privileged.label}), matched on ${same}. Comparing an identity with itself cannot `
        + 'show a privilege escalation, because the lesser identity holds every privilege. '
        + 'Supply two distinct identities, declaring which is which by role.'
    };
  }

  // A privileged *function* is a write, and this check could only ever read.
  //
  // Asking whether both roles can GET a route answers the wrong question for an endpoint that
  // does something. And the restriction itself was read from the route's name, which this
  // function's own notes call a convention rather than proof. Both are fixed by the same
  // evidence: the screen the form lives on. An application that shows a control to one role
  // and refuses the screen to another has *declared* the function restricted, in its own
  // interface, where a name in a path only hints.
  //
  // Measured on a university registry: `/grades/override` answers 200 to a registrar and 403
  // to a lecturer, and `POST /api/grades/override` accepts the lecturer anyway. The route
  // reads as ordinary by name — correctly, because stretching that word list to catch it
  // produced seven false positives on a freight platform — so nothing could reach this defect
  // until the interface was used as the evidence.
  const declaredByTheScreen = declaresRestrictedBetween(declaredRestrictedControl, privileged, lesser);
  if (method !== 'GET' && (witnessUrl || declaredByTheScreen)) {
    return await escalationOnAWrite(scanner, {
      baseUrl, path, url, witnessUrl, privileged, lesser,
      method, body, contentType, tokenField, tokenHeader, testId,
      declaredControl: declaredByTheScreen ? declaredRestrictedControl : null
    });
  }

  const control = await scanner.request({
    url, risk: SECURITY_RISK.ACTIVE, testId: `${testId}:control`,
    headers: authHeaders(privileged), as: privileged.label,
    note: 'the privileged role reaching a privileged route'
  });
  if (!control.allowed) return { skipped: true, decision: control.decision, findings: [] };

  const attempt = await scanner.request({
    url, risk: SECURITY_RISK.ACTIVE, testId: `${testId}:attempt`,
    headers: authHeaders(lesser), as: lesser.label,
    note: 'a lesser role reaching the same route'
  });
  if (!attempt.allowed) return { skipped: true, decision: attempt.decision, findings: [] };

  if (control.status !== 200) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${privileged.label} could not reach ${path} either (${control.status}), so the route `
               + 'may simply be unavailable rather than protected.' };
  }
  if (refusal(attempt, path).refused) {
    return { skipped: false, findings: [], ok: true,
             detail: `${privileged.label} ${control.status}, ${lesser.label} ${attempt.status}` };
  }

  // Both roles reached it. That is only a defect if the route was meant to be restricted,
  // and nothing observed here says it was.
  //
  // This reported the finding on that evidence alone, at high severity with "confirmed" CWE
  // confidence and both corroborated and unambiguous set. On any real application most
  // authenticated collections are reachable by every role — that is what a collection is —
  // so a scan would raise one of these per collection, titled "a route intended for the
  // administrator" about a route intended for everybody. A permit register raised it on the
  // form clerks use to file applications.
  //
  // The route's own name is the only evidence available without discovering the application
  // separately as each role, which this engine does not do. So an administrative-looking
  // route still produces the finding, with the confidence that evidence deserves rather than
  // "unambiguous", and anything else is inconclusive with its reason stated. The stronger
  // version of this check is the application's own interface: a control the privileged user
  // is shown and the lesser user is not is the application declaring the route restricted.
  if (!looksPrivileged(path)) {
    return {
      skipped: false, findings: [], inconclusive: true,
      reason: `Both ${privileged.label} and ${lesser.label} reach ${path} (${control.status} and `
        + `${attempt.status}), and nothing about the route says it was meant to be restricted — `
        + 'most routes are reachable by every role. Compare what each role is shown in the '
        + 'interface, or name the privileged routes, to judge this one.'
    };
  }

  return {
    skipped: false,
    findings: [{
      category: 'BrokenFunctionLevelAuthorization',
      title: `${lesser.label} reaches ${path}, which names itself administrative`,
      endpoint: path, httpMethod: 'GET', observedAsRole: lesser.label,
      description: `${privileged.label} receives ${control.status} from ${path} and ${lesser.label} `
        + `receives ${attempt.status} from the same route. The route's own name says it is `
        + 'administrative, which is why this is reported; that naming is a convention rather '
        + 'than proof, so confirm the route is meant to be restricted before acting.',
      impact: 'A lower-privileged account can perform or observe privileged functions.',
      remediation: 'Check the caller\'s role on the route, not only in the interface that links to it.',
      cwe: 'CWE-285', cweConfidence: 'likely',
      owaspApiCategory: 'API5:2023', owaspWebCategory: 'A01:2021',
      severityFactors: new SeverityFactors('trivial', 'serious', 'authenticatedUser', 'personalData', 'authenticatedUsers'),
      // Corroborated — two identities were compared and the comparison is real. Not
      // unambiguous: whether the route is restricted is read from its name.
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: false }),
      exchanges: [control, attempt]
    }]
  };
}

/**
 * A read-only role performing a write.
 *
 * The claim is CWE-269, improper privilege management, and for it to hold the application has
 * to be treating this account as one that may not write. A role *label* in the scan's own
 * configuration is not that. This check used to report on the label alone, at
 * cweConfidence 'confirmed', and on a retail banking target that produced three findings
 * against endpoints the application openly offers the account: the auditor is shown the
 * dispute form and the payee form in its own navigation, and the reset form is public. The one
 * genuine read-only violation on that application is a freeze control the auditor is *not*
 * shown, and it was missed for an unrelated reason.
 *
 * `checkVerticalEscalation` was fixed for exactly this on a university registry, and the
 * principle it settled on is the one used here: a control one role is shown and another is
 * refused is the application declaring the function restricted, in its own interface. So when
 * the screen the form lives on is known, the read-only account has to be refused it before a
 * write reaching the endpoint is an escalation. When no screen is known the check still
 * reports — the configured role is some evidence — but it says so and does not claim the CWE
 * as confirmed.
 */
/**
 * Whether a screen's markup offers a control that submits to this endpoint.
 *
 * Read from the form's own `action`, and from a bare appearance of the path, because a
 * client-rendered screen posts with fetch and carries the address in its script rather than
 * in an attribute. Deliberately a containment test and nothing cleverer: the question is
 * only whether this identity's copy of the screen mentions the endpoint at all, and the
 * comparison is against the other identity's copy of the same address, so a convention this
 * misreads misreads both sides equally.
 */
function mentionsEndpoint(markup, path) {
  if (typeof markup !== 'string' || typeof path !== 'string' || path === '') return false;
  const bare = path.replace(/^https?:\/\/[^/]+/, '');
  if (bare === '' || bare === '/') return false;
  return markup.includes(bare);
}

/**
 * Whether one account label, as discovery recorded it, is this identity.
 *
 * Discovery labels the account it crawled as itself and decorates the primary one — the
 * clinic run records `the primary account (dr.okafor)` beside `clinician nilsen` and
 * `reception` — so an exact label match answers the extra accounts and nothing else. The
 * username is matched as well, both bare and in the decorated form, because the two labels
 * are written by different parts of the product and only the username is common to them.
 */
function labelIs(label, identity) {
  if (typeof label !== 'string' || !identity) return false;
  const seen = label.trim().toLowerCase();
  if (seen === '') return false;
  const own = typeof identity.label === 'string' ? identity.label.trim().toLowerCase() : '';
  if (own !== '' && seen === own) return true;
  const user = typeof identity.username === 'string' ? identity.username.trim().toLowerCase() : '';
  if (user === '') return false;
  return seen === user || seen.includes(`(${user})`);
}

/**
 * Whether discovery's per-account reading declares this control restricted from the lesser of
 * two named identities and offered to the privileged one.
 *
 * Stricter than `speaksAbout`, because the claim is stricter. `authz.readonly` asks only
 * whether the application withheld the control from the account under test — a read-only
 * account writing is the defect by itself. A vertical escalation is a comparison of two roles,
 * so the reading has to put each of them on the side the finding says they are on.
 */
function declaresRestrictedBetween(evidence, privileged, lesser) {
  const shown = evidence?.shownTo;
  const withheld = evidence?.withheldFrom;
  if (!Array.isArray(shown) || !Array.isArray(withheld)) return false;
  if (shown.some(label => labelIs(label, lesser))) return false;
  if (withheld.some(label => labelIs(label, privileged))) return false;
  return shown.some(label => labelIs(label, privileged))
      && withheld.some(label => labelIs(label, lesser));
}

/**
 * Whether discovery's per-account reading is a statement about this identity.
 *
 * Three things have to hold, and the third is the one that was missing. It has to be a
 * comparison at all (shown to somebody, withheld from somebody), the account under test has
 * to be among those it was withheld from, and it must not also be among those it was shown
 * to — a label in both lists is a reading that contradicts itself, and the safe reading of a
 * contradiction is that nothing was established.
 */
function speaksAbout(evidence, identity) {
  const shown = evidence?.shownTo;
  const withheld = evidence?.withheldFrom;
  if (!Array.isArray(shown) || !Array.isArray(withheld)) return false;
  // Somebody has to have been shown it. A control withheld from every account discovery read
  // is not a restriction the application declares against this one — it is a control that
  // appears on nobody's copy of the screen, which is the no-witness case and reports at
  // `likely` with its own wording. `withheld.length` needs no test of its own: an empty list
  // cannot name the account.
  if (shown.length === 0) return false;
  if (shown.some(label => labelIs(label, identity))) return false;
  return withheld.some(label => labelIs(label, identity));
}

export async function checkReadOnlyWrite(scanner, { baseUrl, path, writer, readonly, body,
    contentType = 'application/json', tokenField = null, witnessUrl = null,
    declaredRestrictedControl = null, testId = 'SECA-RO' }) {
  const sameActor = sameIdentity(writer, readonly);
  if (sameActor) {
    return {
      skipped: false, findings: [], inconclusive: true,
      reason: `Not evaluated: the writing and read-only identities are the same one `
        + `(${writer.label}), matched on ${sameActor}. A write succeeding for an identity `
        + 'permitted to write establishes nothing about one that is not. Supply two distinct '
        + 'identities.'
    };
  }

  const url = at(baseUrl, `${path}`);

  // Does the application itself declare this write out of bounds for this account?
  let declaredRestricted = null;

  // Discovery's own reading first, where it has one.
  //
  // Fetching the screen cannot answer this on a client-rendered application: the response is a
  // shell and the control is drawn afterwards, so both copies come back identical and name no
  // endpoint. That is why this check could only ever report `likely` on clinic-spa, saying so
  // honestly in its own wording. Discovery renders every page in a real browser and now signs
  // in as the other accounts even when the session lives in the page, so it holds the two
  // readings this needs — taken the same way as each other, which two fetches of a shell are
  // not.
  //
  // Preferred over the fetch rather than added to it: a reading of the rendered screen is
  // strictly better evidence than a reading of the document that precedes it, and asking twice
  // would only invite the two to disagree.
  //
  // And the reading has to be about *this* account. A set difference over the accounts
  // discovery mapped says the control is restricted to somebody; it does not say it is
  // restricted from the account this check is testing. Trusting the difference alone let the
  // better evidence make the weaker claim: a control shown to the administrator and to the
  // auditor and withheld from a clerk is a comparison, and reporting it against the auditor —
  // who is shown the control on their own copy of the screen — is defect 121's false positive
  // coming back through the new door. The fetched path had always asked this, per identity;
  // the branch that replaced it did not.
  if (speaksAbout(declaredRestrictedControl, readonly)) {
    declaredRestricted = {
      witnessUrl: declaredRestrictedControl.screenUrl ?? witnessUrl,
      shownTo: declaredRestrictedControl.shownTo.join(', '),
      withheldFrom: declaredRestrictedControl.withheldFrom.join(', '),
      control: declaredRestrictedControl.controlName,
      fromTheRenderedScreen: true
    };
  } else if (witnessUrl) {
    const screen = at(baseUrl, `${witnessUrl}`);
    const offered = await scanner.request({
      url: screen, risk: SECURITY_RISK.ACTIVE, testId: `${testId}:screen-readonly`,
      headers: authHeaders(readonly), as: readonly.label,
      note: 'the screen this control lives on, as the read-only account'
    });
    if (!offered.allowed) return { skipped: true, decision: offered.decision, findings: [] };

    if (!refusal(offered, witnessUrl).refused) {
      // The screen loads for this account. That is not the question.
      //
      // This gate used to stop here and report inconclusive, which killed three false
      // findings on one target and a true one on another. The clinic target plants exactly
      // the case it mis-reads: /schedule is served to reception, and the Cancel control on
      // it is withheld from them while the endpoint behind it accepts their request. "The
      // page is served to you" and "this control is offered to you" are different facts, and
      // only the second one makes a successful write the application working as built.
      //
      // So the two copies of the screen are compared, which is the evidence rule UR_D02
      // established: a control the privileged identity is shown and the lesser one is not is
      // the application declaring the route restricted. Both copies come from the same
      // address; the identity is the only thing that differs.
      const asWriter = await scanner.request({
        url: screen, risk: SECURITY_RISK.ACTIVE, testId: `${testId}:screen-writer`,
        headers: authHeaders(writer), as: writer.label,
        note: 'the same screen as the account that may write, to compare what each is shown'
      });

      // `responseBody`, which is what the scanner returns. Written as `body` first, which
      // reads fine and would have made this whole comparison answer "no" on every
      // application, silently — the same shape as the defects this file is full of, caught
      // by a test that counted requests rather than by review.
      const offersControl = (response) => {
        const markup = response?.responseBody;
        return typeof markup === 'string' && mentionsEndpoint(markup, path);
      };
      const shownToWriter = asWriter.allowed && !refusal(asWriter, witnessUrl).refused && offersControl(asWriter);
      const shownToReadonly = offersControl(offered);

      if (shownToReadonly) {
        // The screen names this endpoint and is served to the account: the application is
        // openly offering it this write. This is the case the gate was built for. Three
        // findings on the banking target were exactly this — `GET /disputes` as the auditor
        // answers 200 *carrying the dispute form*, and `POST /disputes` as the auditor
        // answers 201 — so the write succeeding is the application working as it is built.
        return {
          skipped: false, findings: [], inconclusive: true,
          reason: `${witnessUrl}, which is where this control lives, is served to `
            + `${readonly.label} (${offered.status}) and offers this control to them. The `
            + 'application is offering this write to the account, so the write succeeding is '
            + `the application working as it is built and not a privilege violation. `
            + `${readonly.label} is configured as read-only, so if that screen should not be `
            + 'offered to it, the finding is the screen rather than the endpoint.'
        };
      }

      if (shownToWriter) {
        declaredRestricted = {
          witnessUrl, status: offered.status,
          shownTo: writer.label, withheldFrom: readonly.label
        };
      }
      // Otherwise neither copy names the endpoint, and `declaredRestricted` stays null so
      // this falls through to the branch below for an endpoint whose screen is unknown.
      //
      // Abstaining here instead was wrong, and it cost clinic-spa its planted defect. That
      // target is client-rendered: `/schedule` answers a 244-byte shell to a plain GET and
      // the Cancel control is drawn by JavaScript afterwards, so neither copy can name the
      // endpoint however the account differs. But "neither copy names it" is not "the
      // application offers this to the account" — it is **no screen carrying this control
      // was identified**, which is precisely what the null branch already exists for and
      // already says in its own wording, at `likely` rather than `confirmed`.
      //
      // The distinction is what keeps both results: the banking target's screens do name
      // their endpoints and are served to the auditor, so they still stand down above; a
      // screen nothing can be read off reports on the configured role and says so.
    } else {
      declaredRestricted = { witnessUrl, status: offered.status };
    }
  }

  // Both arms send the request the application declares it accepts, token included: the
  // identity is the only thing that differs between them, so a body one arm would be refused
  // for is measuring two things at once. An empty body is refused by every form endpoint that
  // validates its fields, and a refusal for that reason says nothing about permission.
  const sent = (actor) => encodeBody(
    tokenField && actor.csrf ? { ...(body ?? {}), [tokenField]: actor.csrf } : (body ?? {}),
    contentType);

  const control = await scanner.request({
    url, method: 'POST', risk: SECURITY_RISK.STATE_CHANGING, testId: `${testId}:control`,
    headers: { 'content-type': contentType, ...authHeaders(writer) },
    body: sent(writer), as: writer.label, note: 'an account that should be able to write'
  });
  if (!control.allowed) return { skipped: true, decision: control.decision, findings: [] };

  const attempt = await scanner.request({
    url, method: 'POST', risk: SECURITY_RISK.STATE_CHANGING, testId: `${testId}:attempt`,
    headers: { 'content-type': contentType, ...authHeaders(readonly) },
    body: sent(readonly), as: readonly.label, note: 'a read-only account attempting the same write'
  });
  if (!attempt.allowed) return { skipped: true, decision: attempt.decision, findings: [] };

  // Judged as a write, not as a read.
  //
  // `refusal` is the right notion for a check that asks whether a resource was *served*: a
  // 3xx means it was not, so a redirect is a refusal. On a write it is the opposite. An
  // application rendered on the server saves and then redirects to what it saved — POST,
  // redirect, GET — so the 302 that `refusal` reads as "nothing was served" is the write
  // having succeeded, and the one that means refused is the 302 back to the form.
  //
  // Both directions were wrong here. A read-only account that successfully wrote was reported
  // clean, and an endpoint that refused *both* accounts by re-showing its form passed the
  // `status >= 400` guard with 302 and founded a privilege-escalation finding. Measured on
  // freight: FP_D11, a viewer settling a £5,953 claim for £1 through an endpoint whose own
  // page tells that viewer they lack the permission, with the status moving submitted ->
  // settled. The check read it as the viewer being refused.
  const wrote = stateChangeAccepted(control, path);
  if (!wrote.accepted) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `Not evaluated: ${writer.label} could not write either — it ${wrote.how}. An `
               + 'account that is permitted to write has to succeed before a refusal for one that '
               + 'is not means anything.' };
  }
  const attempted = stateChangeAccepted(attempt, path);
  if (!attempted.accepted) {
    return { skipped: false, findings: [], ok: true,
             detail: `${writer.label} ${wrote.how}; ${readonly.label} ${attempted.how}` };
  }

  // Both redirected onward, which on plenty of applications is also what a refusal looks
  // like: freight's shipment edit redirects to the record whether it wrote or refused, and
  // says which in the flash on the page it lands on. Read that before founding anything.
  const writerLanded = await arrivedAt(
    scanner, control, { baseUrl, session: writer, testId, as: writer.label });
  const readonlyLanded = await arrivedAt(
    scanner, attempt, { baseUrl, session: readonly, testId, as: readonly.label });
  const difference = distinguishedTheTwo(writerLanded?.body, readonlyLanded?.body);
  if (difference.sameWithAnAlert
      && !await theAlertIsThePagesOwn(
           scanner, readonlyLanded, { session: readonly, testId, alert: difference.alert })) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `Not evaluated: ${writer.label} was refused too — ${difference.how}. An `
               + 'account permitted to write has to succeed before a refusal for one that is not '
               + 'means anything, and the endpoint said so on the page it redirected to rather '
               + 'than in its status.' };
  }
  if (difference.known && difference.refused) {
    return { skipped: false, findings: [], ok: true,
             detail: `both requests redirected to the same address, but ${readonly.label} was `
               + `refused there: ${difference.how}` };
  }
  if (difference.differedAnyway
      && writerLanded?.url === readonlyLanded?.url
      && await thePageChangesOnItsOwn(scanner, readonlyLanded, { session: readonly, testId })) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `Not evaluated: both ${writer.label} and ${readonly.label} were answered the `
               + 'same way and both redirected to the same address, the page they led to is not '
               + 'the same for each, and reading it again with nothing sent shows it changes on '
               + 'its own. So the difference is the page varying rather than either request.' };
  }

  // Both were answered, which is not the same as either having written anything. An address
  // with no handler for POST answers the application's shell to everybody, and "the read-only
  // account got the same answer as the writer" is then true and meaningless. clinic-spa
  // reported this on `/`, where a POST returns the same 244-byte shell a GET does.
  const nothingWritten = await changedNothing(
    scanner, { baseUrl, path, response: control, session: writer, testId });
  if (nothingWritten !== null) {
    return { skipped: false, findings: [], inconclusive: true, reason: nothingWritten };
  }

  return {
    skipped: false,
    findings: [{
      category: 'PrivilegeEscalation',
      title: `A read-only account can perform a write`,
      endpoint: path, httpMethod: 'POST', observedAsRole: readonly.label,
      description: `${readonly.label} holds a read-only role and POST ${path} ${attempted.how} — `
        + `the same way it did for ${writer.label}, who ${wrote.how}.`
        + (declaredRestricted?.fromTheRenderedScreen
          ? ` The application declares this restricted in its own interface: on `
            + `${declaredRestricted.witnessUrl}, as it renders for each account, the `
            + `"${declaredRestricted.control}" control is shown to `
            + `${declaredRestricted.shownTo} and withheld from `
            + `${declaredRestricted.withheldFrom} — and the endpoint that control calls `
            + 'accepted the write anyway. Both readings were taken in a browser, on the '
            + 'same screen, so the difference is the account and nothing else.'
          : declaredRestricted
          ? ` The application declares this restricted in its own interface: `
            + `${declaredRestricted.witnessUrl}, where this control lives, is refused to `
            + `${readonly.label} (${declaredRestricted.status}) and the endpoint behind it `
            + 'accepted the write anyway.'
          : ' No screen carrying this control was identified, so that the account may not '
            + 'write rests on the read-only role it is configured with rather than on anything '
            + 'the application says.'),
      impact: 'An account granted read access can change data.',
      remediation: 'Enforce the role on the write path.',
      cwe: 'CWE-269', cweConfidence: declaredRestricted ? 'confirmed' : 'likely',
      owaspApiCategory: 'API5:2023', owaspWebCategory: 'A01:2021',
      severityFactors: new SeverityFactors('trivial', 'serious', 'authenticatedUser', 'personalData', 'authenticatedUsers'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [control, attempt]
    }]
  };
}

/** No authorization at all — an unauthenticated caller reaching protected data. */
export async function checkMissingAuthorization(scanner, { baseUrl, path, owner, testId = 'SECA-NOAUTHZ' }) {
  const url = at(baseUrl, `${path.replace('{id}', owner.resourceId)}`);

  const control = await scanner.request({
    url, risk: SECURITY_RISK.ACTIVE, testId: `${testId}:control`,
    headers: authHeaders(owner), as: owner.label,
    note: 'the owner, who should be able to read it'
  });
  if (!control.allowed) return { skipped: true, decision: control.decision, findings: [] };

  const anonymous = await scanner.request({
    url, risk: SECURITY_RISK.ACTIVE, testId: `${testId}:anonymous`,
    as: 'unauthenticated', note: 'no credentials at all'
  });
  if (!anonymous.allowed) return { skipped: true, decision: anonymous.decision, findings: [] };

  if (control.status !== 200) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `The owner could not read it either (${control.status}).` };
  }
  if (refusal(anonymous, path).refused) {
    return { skipped: false, findings: [], ok: true,
             detail: `owner ${control.status}, unauthenticated ${anonymous.status}` };
  }

  // A 200 is not an exposure. Data served to the anonymous caller is.
  //
  // This check asked only whether the anonymous request was refused, and read "not
  // refused" as "the data leaked". On an application rendered in the browser, every route
  // answers 200 with the same empty shell to everybody — the data arrives separately over
  // the API, which does refuse. A scan of a three-screen clinical scheduler raised three
  // criticals that way: "protected data is served to an unauthenticated caller" about a
  // 244-byte document containing a script tag and nothing else. On a real application with
  // fifty routes it would have raised fifty, and a tool that does that is not used twice.
  //
  // So the finding now requires something to have been served. Where nothing was, the
  // answer is inconclusive with the reason stated, because this route genuinely cannot
  // show an exposure either way — not a pass, which would read as "checked, and safe".
  const carried = carriesData(anonymous);
  if (!carried.hasData) {
    return {
      skipped: false, findings: [], inconclusive: true,
      reason: `The route answered ${anonymous.status} to an anonymous caller, but with no data in `
        + `it (${carried.why}). An application that renders in the browser serves the same shell on `
        + `every route and fetches its data separately, so this route cannot show an exposure. `
        + `Check the endpoints it calls.`
    };
  }

  return {
    skipped: false,
    findings: [{
      category: 'MissingAuthorization',
      title: 'Protected data is served to an unauthenticated caller',
      endpoint: path, httpMethod: 'GET', observedAsRole: 'unauthenticated',
      description: `A request with no credentials received ${anonymous.status} from ${path}, the same `
        + `answer the owner received, and it carried data: ${carried.why}.`,
      impact: 'Anyone who can reach the endpoint can read the data behind it.',
      remediation: 'Require authentication and check ownership on this route.',
      cwe: 'CWE-862', cweConfidence: 'confirmed',
      owaspApiCategory: 'API1:2023', owaspWebCategory: 'A01:2021',
      severityFactors: new SeverityFactors('trivial', 'severe', 'none', 'personalData', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [control, anonymous]
    }]
  };
}

/** A forged bearer token accepted because it merely looks like one. */
export async function checkTokenVerification(scanner, { baseUrl, path, forgedToken, testId = 'SECA-TOKEN' }) {
  const url = at(baseUrl, `${path}`);

  const anonymous = await scanner.request({
    url, risk: SECURITY_RISK.ACTIVE, testId: `${testId}:anonymous`, as: 'unauthenticated'
  });
  if (!anonymous.allowed) return { skipped: true, decision: anonymous.decision, findings: [] };

  const forged = await scanner.request({
    url, risk: SECURITY_RISK.ACTIVE, testId: `${testId}:forged`,
    headers: { authorization: `Bearer ${forgedToken}` }, as: 'forged token',
    note: 'a bearer value that was never issued by this application'
  });
  if (!forged.allowed) return { skipped: true, decision: forged.decision, findings: [] };

  // The endpoint has to be protected for this to mean anything: if it answers 200 to nobody
  // in particular, the forged token proved nothing.
  if (!refusal(anonymous, path).refused) {
    return { skipped: false, findings: [], inconclusive: true,
             // "Answered without credentials:" is read by the report and the Security page,
             // which list these addresses for a person to check by hand.
             reason: `Answered without credentials: ${anonymous.status} to a request carrying no sign-in at all. `
               + 'Whether that is data anyone can read or a refusal sent with a 200 needs a person to look: '
               + 'open the address in a private browser window. A forged token proves nothing here, and '
               + 'deciding missing authorization needs a signed-in account to compare against.' };
  }
  if (refusal(forged, path).refused) {
    return { skipped: false, findings: [], ok: true,
             detail: `anonymous ${anonymous.status}, forged token ${forged.status}` };
  }

  return {
    skipped: false,
    findings: [{
      category: 'UnverifiedToken',
      title: 'A forged bearer token is accepted',
      endpoint: path, httpMethod: 'GET', observedAsRole: 'forged token',
      description: `The endpoint refuses an anonymous request (${anonymous.status}) but accepts a bearer `
        + `value this application never issued (${forged.status}). The token's shape is being mistaken `
        + 'for its validity.',
      impact: 'Anyone can author a token naming any user and be accepted as them.',
      remediation: 'Verify the signature and the issuer on every token, not its format.',
      cwe: 'CWE-345', cweConfidence: 'confirmed',
      owaspApiCategory: 'API2:2023', owaspWebCategory: 'A07:2021',
      severityFactors: new SeverityFactors('trivial', 'severe', 'none', 'credentials', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [anonymous, forged]
    }]
  };
}

/**
 * Did this response actually serve anything?
 *
 * The question an authorization finding depends on and that none of these checks used to
 * ask. A status code says the request was allowed; only the body says whether data came
 * back with it.
 *
 * Deliberately conservative about HTML. A document whose visible text is a handful of
 * characters is a shell — the thing a client-rendered application serves on every route —
 * and treating it as data is what produced three critical findings about an empty page.
 * A document with paragraphs, table rows or a list in it has been rendered server-side and
 * is data by any reading.
 *
 * @param {{responseBody?: unknown, responseText?: string, responseHeaders?: object}} response
 * @returns {{hasData: boolean, why: string}}
 */
/**
 * Whether a JSON body holds any value other than the identifier it was asked about: a string or
 * a number somewhere in it that is not that identifier. Booleans and nulls are flags, not data.
 */
/** Every string and number in a JSON body other than the identifier, as text. */
function valuesOf(body, identifier) {
  const id = String(identifier ?? '').toLowerCase();
  const out = [];
  const walk = value => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') Object.values(value).forEach(walk);
    else if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) {
      const text = String(value).trim();
      if (text.toLowerCase() !== id) out.push(text);
    }
  };
  if (body && typeof body === 'object') walk(body);
  return out;
}

export function holdsMoreThan(body, identifier) {
  const id = String(identifier ?? '').toLowerCase();
  const walk = value => {
    if (Array.isArray(value)) return value.some(walk);
    if (value && typeof value === 'object') return Object.values(value).some(walk);
    if (typeof value === 'number') return String(value).toLowerCase() !== id;
    if (typeof value === 'string') return value.trim() !== '' && value.trim().toLowerCase() !== id;
    return false;
  };
  return walk(body);
}

export function carriesData(response) {
  const body = response?.responseBody;
  if (body && typeof body === 'object') {
    const count = Array.isArray(body) ? body.length : Object.keys(body).length;
    // A JSON error envelope is not data, however many fields it has.
    const looksLikeAComplaint = !Array.isArray(body)
      && ['error', 'message', 'detail', 'title'].some(key => key in body)
      && Object.keys(body).length <= 3;
    if (looksLikeAComplaint) return { hasData: false, why: 'the body is a JSON error message' };
    return count > 0
      ? { hasData: true, why: `a JSON body with ${plural(count, 'field')} or items` }
      : { hasData: false, why: 'the JSON body is empty' };
  }

  const text = typeof response?.responseText === 'string'
    ? response.responseText
    : (typeof body === 'string' ? body : '');
  if (text.trim() === '') return { hasData: false, why: 'the body is empty' };

  const type = String(response?.responseHeaders?.['content-type'] ?? '');
  if (!/html|xml/i.test(type) && !/^\s*</.test(text)) {
    return { hasData: true, why: `a ${text.length}-byte body` };
  }

  // Script and style content is markup's plumbing, not what a reader sees.
  const visible = text
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;|&#\d+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // A <title> is served by a shell too, so the threshold is above a page title's worth.
  const MINIMUM_VISIBLE_CHARACTERS = 60;
  return visible.length >= MINIMUM_VISIBLE_CHARACTERS
    ? { hasData: true, why: `${visible.length} characters of visible text` }
    : { hasData: false, why: `only ${visible.length} characters of visible text — an application shell` };
}

/**
 * Does this route's own name say it is administrative?
 *
 * The only evidence available to a check comparing two roles on one route, and it is weak:
 * a convention, not proof, which is why a finding resting on it is reported as likely rather
 * than confirmed. The alternative — concluding escalation from "both roles got 200" — raises
 * one finding per authenticated collection on every application there is.
 *
 * Matched on whole path segments so `/users` counts and `/user-preferences` does not, and
 * `/manage` counts while `/management-report` does not.
 */
/**
 * Whether a lesser role can perform a write the application offers only to a privileged one.
 *
 * Three observations, in order, and each one can stop the check honestly:
 *
 *   1. The privileged role opens the screen the form lives on. If it cannot, there is nothing
 *      to compare and the check says so.
 *   2. The lesser role is refused that screen. If it is not refused, the application is not
 *      declaring the function restricted and no finding can follow — most screens are open to
 *      every role, which is what a screen is.
 *   3. The lesser role sends the application's own request to the endpoint behind it. If that
 *      is accepted, the gate is in the interface alone.
 *
 * Only all three together are a finding, and then it is observed rather than inferred: the
 * application said who may see the control, and the endpoint disagreed.
 */
async function escalationOnAWrite(scanner, {
  baseUrl, path, url, witnessUrl, privileged, lesser,
  method, body, contentType, tokenField, tokenHeader, testId, declaredControl = null
}) {
  // Discovery's reading of the rendered screen, where it speaks about these two accounts.
  //
  // The fetched comparison below can only see a screen *refused* to the lesser role. That is
  // how UR_D02 was detected and it is a real shape, but it is not the only one: an application
  // that serves the same screen to both roles and draws the privileged control for one of them
  // is declaring the function restricted just as plainly, and two fetches of that screen come
  // back identical. Discovery reads every page in a browser, for each account, so it holds the
  // difference the fetch cannot see.
  //
  // Preferred over the fetch and not added to it, for the same reason `authz.readonly` prefers
  // it: a reading of the rendered screen is strictly better evidence than a reading of the
  // document before it, and asking twice only invites the two to disagree.
  if (declaredControl) {
    const declared = {
      screenUrl: declaredControl.screenUrl ?? witnessUrl,
      control: declaredControl.controlName,
      shownTo: declaredControl.shownTo.join(', '),
      withheldFrom: declaredControl.withheldFrom.join(', ')
    };
    return await theWriteBehindTheControl(scanner, {
      baseUrl, path, url, privileged, lesser, method, body, contentType,
      tokenField, tokenHeader, testId, declared, exchangesBefore: []
    });
  }

  const screen = at(baseUrl, `${witnessUrl}`);

  const shown = await scanner.request({
    url: screen, risk: SECURITY_RISK.ACTIVE, testId: `${testId}:screen-privileged`,
    headers: authHeaders(privileged), as: privileged.label,
    note: 'the screen that offers this control, as the role it is offered to'
  });
  if (!shown.allowed) return { skipped: true, decision: shown.decision, findings: [] };

  if (shown.status !== 200) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${privileged.label} could not open ${witnessUrl} either (${shown.status}), `
               + 'so there is no control offered to one role to compare against.' };
  }

  const hidden = await scanner.request({
    url: screen, risk: SECURITY_RISK.ACTIVE, testId: `${testId}:screen-lesser`,
    headers: authHeaders(lesser), as: lesser.label,
    note: 'the same screen, as a role it may not be offered to'
  });
  if (!hidden.allowed) return { skipped: true, decision: hidden.decision, findings: [] };

  if (!refusal(hidden, witnessUrl).refused) {
    return {
      skipped: false, findings: [], inconclusive: true,
      reason: `${witnessUrl} is shown to ${lesser.label} as well as to ${privileged.label} `
        + `(${hidden.status} and ${shown.status}), so the application is not declaring this `
        + 'function restricted and a write reaching it is not an escalation.'
    };
  }

  // The application refuses the screen to this role. Both grounds now meet here.
  return await theWriteBehindTheControl(scanner, {
    baseUrl, path, url, privileged, lesser, method, body, contentType,
    tokenField, tokenHeader, testId,
    declared: {
      screenUrl: witnessUrl,
      refusedWith: hidden.status,
      shownWith: shown.status
    },
    exchangesBefore: [shown, hidden]
  });
}

/**
 * The write behind a control the application declares restricted, and the verdict.
 *
 * Reached on either ground: the screen refused to the lesser role, or discovery's reading of
 * the rendered screen for each account. What differs between them is only how the restriction
 * was established, so the finding says which — a claim is never stronger than what founded it,
 * and a reader who cannot tell the two apart cannot check either.
 */
async function theWriteBehindTheControl(scanner, {
  baseUrl, path, url, privileged, lesser, method, body, contentType,
  tokenField, tokenHeader, testId, declared, exchangesBefore
}) {
  // In the shape the form itself submits — a body the endpoint would reject for its own
  // reasons measures the body, not the permission.
  const sent = tokenField && lesser.csrf
    ? { ...(body ?? {}), [tokenField]: lesser.csrf }
    : (body ?? {});
  const attempt = await scanner.request({
    url, method, risk: SECURITY_RISK.STATE_CHANGING, testId: `${testId}:write`,
    headers: {
      'content-type': contentType,
      ...authHeaders(lesser),
      ...(lesser.csrf ? { [tokenHeader]: lesser.csrf } : {})
    },
    body: encodeBody(sent, contentType), as: lesser.label,
    note: 'the write behind a control this role is not offered'
  });
  if (!attempt.allowed) return { skipped: true, decision: attempt.decision, findings: [] };

  const fromTheRenderedScreen = declared.control !== undefined;
  const howItWasDeclared = fromTheRenderedScreen
    ? `on ${declared.screenUrl}, as it renders for each account, the "${declared.control}" `
      + `control is shown to ${declared.shownTo} and withheld from ${declared.withheldFrom}`
    : `${declared.screenUrl} is refused to ${lesser.label} (${declared.refusedWith}) and shown `
      + `to ${privileged.label} (${declared.shownWith})`;

  if (refusal(attempt, path).refused || attempt.status >= 400) {
    return { skipped: false, findings: [], ok: true,
             detail: `${howItWasDeclared}, and ${method} ${path} answered ${attempt.status} to `
               + `${lesser.label}: the gate is on the endpoint, not only in the interface` };
  }

  return {
    skipped: false,
    findings: [{
      category: 'BrokenFunctionLevelAuthorization',
      title: `${lesser.label} can ${method} ${path}, a control only ${privileged.label} is offered`,
      endpoint: path, httpMethod: method, observedAsRole: lesser.label,
      description: `The application declares this function restricted in its own interface: `
        + `${howItWasDeclared}. The endpoint behind it answered ${attempt.status} to `
        + `${lesser.label} sending the request that screen's own form submits. The gate is `
        + 'in the interface and not on the endpoint.'
        + (fromTheRenderedScreen
          ? ' Both readings were taken in a browser, on the same screen, so the difference is '
            + 'the account and nothing else.'
          : ''),
      impact: 'A lower-privileged account can perform a privileged function by calling the '
        + 'endpoint directly, without ever seeing the control.',
      remediation: 'Check the caller\'s role on the endpoint. Hiding a control is presentation, '
        + 'not authorization.',
      cwe: 'CWE-285', cweConfidence: 'confirmed',
      owaspApiCategory: 'API5:2023', owaspWebCategory: 'A01:2021',
      severityFactors: new SeverityFactors('trivial', 'serious', 'authenticatedUser', 'personalData', 'authenticatedUsers'),
      // Unambiguous: the restriction was observed in the application's own interface rather
      // than read from a word in the path.
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [...exchangesBefore, attempt]
    }]
  };
}

export function looksPrivileged(path) {
  // One word each. A hyphenated entry could never match, because the path is split on its
  // separators before being compared — three of them were dead on arrival, and `/back-office`
  // read as an ordinary route. The joined form of each segment pair is tested instead, so
  // `/back-office` and `/backoffice` are the same route to this function.
  // Words that name the administration of the *application*, not a part of the business.
  //
  // `billing`, `invoices` and `reports` were in this list and are not administrative. They
  // name what a finance team does all day. Their presence turned every route in a billing or
  // reporting area that two roles can both reach into a high-severity "improper
  // authorization" finding, and on freight that was seven of them:
  //
  //   high | operations reaches /billing/payments, which names itself administrative
  //   high | operations reaches /reports/builder, which names itself administrative
  //   ...
  //
  // Every one wrong, and in the direction that costs most: a reader who checks two and finds
  // the application behaving correctly stops reading the rest. On a real finance system there
  // would be hundreds.
  //
  // They were invisible until the identity resolution was fixed, because the check had been
  // comparing an identity with itself and never reached this line. The fix was right and it
  // exposed this.
  //
  // `accounts` is left in and is the next one to settle. In an administrative console it
  // means user accounts; in a bank it is the entire business. This project's own demo bank is
  // where the evidence would come from, and that is a separate measurement rather than a
  // guess made here.
  const ADMINISTRATIVE = [
    'admin', 'administration', 'administrator', 'superuser', 'root',
    'manage', 'management', 'console', 'backoffice', 'internal',
    'users', 'accounts', 'roles', 'permissions', 'members', 'staff',
    'settings', 'configuration', 'config', 'system',
    'audit', 'auditlog', 'logs'
  ];
  let pathname;
  try {
    pathname = new URL(path, 'http://placeholder.invalid').pathname;
  } catch {
    pathname = String(path ?? '').split('?')[0] ?? '';
  }
  const segments = pathname.toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (segments.some(segment => ADMINISTRATIVE.includes(segment))) return true;
  // `back-office`, `audit-log`: one word to a reader, two segments to a split.
  return segments.slice(0, -1)
    .some((segment, index) => ADMINISTRATIVE.includes(`${segment}${segments[index + 1]}`));
}

/**
 * Broken object level authorization on a write — one account changing another's record.
 *
 * `checkBola` asks whether a stranger can *read* a record. On an address whose verb is PUT or
 * PATCH that question was asked with a GET, which is a different endpoint or none, so the write
 * itself was never attempted as anybody but its owner: a profile update that checks the session
 * and never who owns the record passed every scan.
 *
 * A finding needs the change to be seen, not a status. In order:
 *   1. the owner reads the record, so there is something to compare against;
 *   2. the owner writes a marker into one field of their own record and reads it back — the
 *      control: the body is one the endpoint accepts, and a write to it can be observed;
 *   3. the stranger writes a different marker into the same field of the owner's record;
 *   4. the owner reads it again. The stranger's marker there is the finding.
 * Then the owner writes the original value back, as the last request.
 *
 * Without step 2 an endpoint that answers 200 and ignores the body would read as a defect, and
 * an endpoint refusing a malformed body would read as authorization working.
 */
export async function checkBolaWrite(scanner, {
  baseUrl, path, method = 'PATCH', owner, intruder,
  /** The fields the application's own form sends, as an object; the field written is chosen from these. */
  sample = {}, contentType = 'application/json', tokenField = null, tokenHeader = 'x-csrf-token',
  /** Where the record is read back from. The same address by GET unless a caller knows better. */
  readPath = null,
  marker = Math.random().toString(36).slice(2, 8),
  testId = 'SECA-BOLAW'
}) {
  const sameActor = sameIdentity(owner, intruder);
  if (sameActor) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `Not evaluated: the owning and intruding identities are the same one (${owner.label}), `
               + `matched on ${sameActor}. Supply two distinct identities.` };
  }
  const resourceId = owner?.resourceId;
  if (path.includes('{id}') && !resourceId) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `Not evaluated: no record of ${owner?.label ?? 'the owner'}'s is known to write to. `
               + 'Give the identity a resourceId it owns.' };
  }
  const verb = String(method).toUpperCase();
  const field = writableField(sample, tokenField);
  if (!field) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `Not evaluated: the request ${verb} ${path} sends has no text field that could carry a `
               + 'marker, so a change made by another account could not be recognised.' };
  }

  const url = at(baseUrl, path.replace('{id}', encodeURIComponent(resourceId ?? '')));
  const readUrl = at(baseUrl, (readPath ?? path).replace('{id}', encodeURIComponent(resourceId ?? '')));
  const original = sample[field];
  const valueFor = (tag) => shapedLike(original, `${tag}${marker}`);
  const mine = valueFor('qanxta');
  const theirs = valueFor('qanxtb');

  const read = (note, id) => scanner.request({
    url: readUrl, risk: SECURITY_RISK.ACTIVE, testId: `${testId}:${id}`,
    headers: authHeaders(owner), as: owner.label, note
  });
  const write = (actor, value, note, id) => {
    // PUT replaces the record, so it carries every field the form sends; PATCH carries the one.
    const fields = verb === 'PUT' ? { ...sample, [field]: value } : { [field]: value };
    if (tokenField) delete fields[tokenField];
    const withToken = tokenField && actor.csrf ? { ...fields, [tokenField]: actor.csrf } : fields;
    return scanner.request({
      url, method: verb, risk: SECURITY_RISK.STATE_CHANGING, testId: `${testId}:${id}`,
      headers: { 'content-type': contentType, ...authHeaders(actor),
                 ...(actor.csrf ? { [tokenHeader]: actor.csrf } : {}) },
      body: encodeBody(withToken, contentType), as: actor.label, note
    });
  };
  const textOf = (r) => r?.responseText ?? (r?.responseBody != null ? JSON.stringify(r.responseBody) : '');

  const before = await read(`reading ${owner.label}'s record before anything is written`, 'before');
  if (!before.allowed) return { skipped: true, decision: before.decision, findings: [] };
  if (before.status >= 400) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `Not evaluated: ${owner.label} could not read their own record at ${readPath ?? path} `
               + `(${before.status}), so a change to it could not be observed.` };
  }
  const exchanges = [before];

  const control = await write(owner, mine, `${owner.label} writing a marker into '${field}' of their own record`, 'control');
  if (!control.allowed) return { skipped: true, decision: control.decision, findings: [] };
  exchanges.push(control);
  const wrote = stateChangeAccepted(control, path);
  if (!wrote.accepted) {
    return { skipped: false, findings: [], inconclusive: true, exchanges,
             reason: `Not evaluated: ${owner.label} could not change '${field}' on their own record either — `
               + `it ${wrote.how}. The owner has to succeed before a refusal for anyone else means anything.` };
  }
  const afterControl = await read('reading the record back after the owner\'s write', 'after-control');
  if (!afterControl.allowed) return { skipped: true, decision: afterControl.decision, findings: [] };
  exchanges.push(afterControl);
  if (!textOf(afterControl).includes(mine)) {
    return { skipped: false, findings: [], inconclusive: true, exchanges,
             reason: `Not evaluated: ${owner.label}'s own write to '${field}' was accepted (${wrote.how}) and `
               + `the record read back without it, so a write to this field cannot be observed here.` };
  }

  const attempt = await write(intruder, theirs,
    `${intruder.label} writing a different marker into '${field}' of ${owner.label}'s record`, 'attempt');
  if (!attempt.allowed) return { skipped: true, decision: attempt.decision, findings: [] };
  exchanges.push(attempt);
  const after = await read('reading the record after the other account\'s write', 'after-attempt');
  if (!after.allowed) return { skipped: true, decision: after.decision, findings: [] };
  exchanges.push(after);
  const changed = textOf(after).includes(theirs);

  // Put the owner's value back, whatever happened. Best effort: its answer decides nothing.
  if (typeof original === 'string' && original !== '') {
    await write(owner, original, `${owner.label} restoring '${field}' to what it was`, 'restore');
  }

  if (!changed) {
    const tried = stateChangeAccepted(attempt, path);
    return { skipped: false, findings: [], ok: true, exchanges,
             detail: `${owner.label} changed '${field}' on their own record and it read back; `
               + `${intruder.label}'s write to the same record ${tried.accepted ? `was ${tried.how} and` : tried.how + ', and'} `
               + 'did not change it' };
  }

  return {
    skipped: false,
    findings: [{
      category: 'BOLA',
      title: `Another account can change a record it does not own (${verb} ${path})`,
      endpoint: path, httpMethod: verb, parameter: field, observedAsRole: intruder.label,
      description: `${intruder.label} sent ${verb} ${path.replace('{id}', resourceId ?? '')} with '${field}' set to `
        + `${JSON.stringify(theirs)}, and ${owner.label}'s record then read back with that value. `
        + `${owner.label}'s own write to the same field was accepted and read back first, so the body is `
        + 'one the endpoint accepts and the change is observed, not inferred from a status. '
        + 'The original value was written back afterwards.',
      impact: 'Any signed-in account can alter another account\'s record by changing the identifier in the address.',
      remediation: 'Check, on every write, that the record belongs to the caller — not only that the caller is signed in.',
      cwe: 'CWE-639', cweConfidence: 'confirmed',
      owaspApiCategory: 'API1:2023', owaspWebCategory: 'A01:2021',
      severityFactors: new SeverityFactors('trivial', 'serious', 'authenticatedUser', 'personalData', 'authenticatedUsers'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges
    }]
  };
}

/** A text field to carry a marker: not the token, not an identifier, preferring the names a person edits. */
export function writableField(sample, tokenField) {
  const candidates = Object.entries(sample ?? {})
    .filter(([name, value]) => name !== tokenField && typeof value === 'string'
      && !/^(id|.*_id|.*Id|csrf.*|_?token|password.*|.*password)$/i.test(name));
  // Never the name an account signs in with: changing it, even for a moment, can lock the owner
  // out of the rest of the scan. An email is used only when nothing else is text.
  const signsInWith = /^(user_?name|login|e-?mail|email_?address)$/i;
  const usable = candidates.filter(([n]) => !/^(user_?name|login)$/i.test(n));
  const preferred = /name|nick|title|note|comment|description|label|address|phone|programme|bio/i;
  return (usable.find(([n]) => preferred.test(n) && !signsInWith.test(n))
    ?? usable.find(([n]) => !signsInWith.test(n))
    ?? usable[0])?.[0] ?? null;
}

/** A marker that will pass the field's own validation where the original value shows its shape. */
function shapedLike(original, marker) {
  if (typeof original === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(original)) return `${marker}@example.test`;
  return marker;
}

/**
 * The reference of a record a create request just made: a field of the JSON answer, or the last
 * segment of where it redirected. Null when neither names one, which stops the check rather
 * than letting it guess an address.
 */
export function createdReference(response, idField = 'id') {
  const body = response?.responseBody;
  if (body && typeof body === 'object') {
    const direct = body[idField] ?? body.data?.[idField] ?? body.record?.[idField];
    if (direct !== undefined && direct !== null && String(direct) !== '') return String(direct);
  }
  const location = headerOf(response, 'location');
  if (location) {
    const last = new URL(location, 'http://x').pathname.split('/').filter(Boolean).pop();
    if (last && !/^(new|create|edit|index)$/i.test(last)) return decodeURIComponent(last);
  }
  return null;
}

/**
 * Maker-checker: the account that raised a record must not be the one that approves it.
 *
 *   control  the checker raises a record and the maker approves it   → must be accepted
 *   claim    the maker raises a record and approves it themselves     → must be refused
 *
 * The control is the maker approving somebody else's record, not a third account approving,
 * because the question is whether a refusal is about *whose* record it is. A maker with no
 * approval permission at all refuses both, and reading that as segregation of duties is the
 * credit-note mistake (defect 92): a refusal for a reason the rule never mentioned.
 */
export async function checkSelfApproval(scanner, {
  baseUrl, createPath, createBody = {}, approvePath, approveBody = {}, maker, checker,
  contentType = 'application/json', idField = 'id', tokenField = null, testId = 'SECA-SELFAPPROVE'
}) {
  const same = sameIdentity(maker, checker);
  if (same) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `Not evaluated: the maker and checker are the same identity (${maker.label}), `
               + `matched on ${same}. Supply two distinct accounts that may both raise and approve.` };
  }
  if (!String(approvePath ?? '').includes('{id}')) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `Not evaluated: the approval address ${approvePath} does not say where the record's `
               + 'reference goes (expected {id}).' };
  }

  const sent = (actor, fields) => encodeBody(
    tokenField && actor.csrf ? { ...fields, [tokenField]: actor.csrf } : fields, contentType);
  const post = (actor, path, fields, step, note) => scanner.request({
    url: at(baseUrl, path), method: 'POST', risk: SECURITY_RISK.STATE_CHANGING,
    testId: `${testId}:${step}`, headers: { 'content-type': contentType, ...authHeaders(actor) },
    body: sent(actor, fields), as: actor.label, note
  });
  const raise = async (actor, step) => {
    const response = await post(actor, createPath, createBody, step, `${actor.label} raises a record`);
    if (!response.allowed) return { skipped: response };
    const made = stateChangeAccepted(response, createPath);
    if (!made.accepted) return { failed: `${actor.label} could not raise a record — it ${made.how}`, response };
    const id = createdReference(response, idField);
    if (id === null) return { failed: `${actor.label} raised a record and the answer named no reference `
      + `(no '${idField}' field and no redirect to it)`, response };
    return { id, response };
  };
  const stop = (why) => ({ skipped: false, findings: [], inconclusive: true, reason: `Not evaluated: ${why}.` });

  // The control.
  const theirs = await raise(checker, 'checker-raises');
  if (theirs.skipped) return { skipped: true, decision: theirs.skipped.decision, findings: [] };
  if (theirs.failed) return stop(theirs.failed);
  const approveTheirs = approvePath.replace('{id}', encodeURIComponent(theirs.id));
  const control = await post(maker, approveTheirs, approveBody, 'maker-approves-theirs',
    `${maker.label} approves a record ${checker.label} raised`);
  if (!control.allowed) return { skipped: true, decision: control.decision, findings: [] };
  const controlled = stateChangeAccepted(control, approveTheirs);
  if (!controlled.accepted) {
    return stop(`${maker.label} could not approve a record ${checker.label} raised either — it `
      + `${controlled.how}. An account that may approve has to succeed on somebody else's record before `
      + 'a refusal on its own says anything about who raised it');
  }

  // The claim.
  const own = await raise(maker, 'maker-raises');
  if (own.skipped) return { skipped: true, decision: own.skipped.decision, findings: [] };
  if (own.failed) return stop(own.failed);
  const approveOwn = approvePath.replace('{id}', encodeURIComponent(own.id));
  const attempt = await post(maker, approveOwn, approveBody, 'maker-approves-own',
    `${maker.label} approves the record they raised`);
  if (!attempt.allowed) return { skipped: true, decision: attempt.decision, findings: [] };
  const selfApproved = stateChangeAccepted(attempt, approveOwn);

  if (!selfApproved.accepted) {
    return { skipped: false, findings: [], ok: true,
             detail: `${maker.label} approved ${checker.label}'s record (${controlled.how}) and was refused `
               + `on their own (${selfApproved.how})` };
  }

  return {
    skipped: false,
    findings: [{
      category: 'SegregationOfDuties',
      title: 'An account can approve a record it raised itself',
      endpoint: approvePath, httpMethod: 'POST', observedAsRole: maker.label,
      description: `${maker.label} raised record ${own.id} through POST ${createPath} and then approved it `
        + `through POST ${approveOwn}, which ${selfApproved.how}. The same account approving a record `
        + `${checker.label} raised was accepted too (${controlled.how}), so ${maker.label} is an approver, and `
        + 'nothing stops an approver approving their own work.',
      impact: 'One person can both raise and approve a payment, refund or change, so the second pair of '
        + 'eyes the approval step exists for is never there.',
      remediation: 'Refuse an approval when the approver is the account that raised the record, on the server.',
      cwe: 'CWE-863', cweConfidence: 'likely',
      owaspApiCategory: 'API5:2023', owaspWebCategory: 'A01:2021',
      severityFactors: new SeverityFactors('trivial', 'serious', 'authenticatedUser', 'nonSensitive', 'authenticatedUsers'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [theirs.response, control, own.response, attempt]
    }]
  };
}
