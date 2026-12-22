/**
 * API-specific security behaviour: what an API does with the request itself.
 *
 * Where `checks-authz` asks who may reach what, these ask whether the API believes the
 * request. A field a caller should not be able to set. A type it should not accept. A verb
 * it should not answer. A volume it should not serve. A field it should not return.
 *
 * Two of these could be destructive if written without care, and are not:
 *
 *   `checkUnsafeMethods` sends DELETE against a resource the scan created itself, in this
 *   request, for this purpose — never against one it found. A scanner that deletes
 *   discovered objects to see whether it can is not testing an application, it is damaging
 *   one. The DELETE is declared destructive so the scope guard governs it, which means the
 *   check is refused rather than run unless someone has explicitly permitted destructive
 *   testing.
 *
 *   `checkRateLimit` sends a small, fixed number of requests — `attempts`, 15 by default —
 *   at the scope's configured rate. It establishes whether a threshold exists below that
 *   number. It is not a load test and must never become one.
 */
import { SECURITY_RISK } from './scope-guard.mjs';
import { SeverityFactors, confidenceFrom } from './severity.mjs';
import { authHeaders } from './credentials.mjs';
import { at } from './target-url.mjs';
import { STACK_TRACE_PATTERN } from './checks-passive.mjs';
import { encodeBody } from './checks-request.mjs';
import { plural } from './plural.mjs';

/** Field names that a caller must never be able to set on themselves. */
const PRIVILEGED_FIELDS = ['role', 'isAdmin', 'admin', 'permissions', 'scopes', 'tenantId', 'verified'];

/** Response keys that should never leave the server. Matched on the key, not the value. */
const SECRET_FIELDS = [
  /password/i, /passwd/i, /^hash$/i, /passwordhash/i, /salt/i,
  /^token$/i, /apitoken/i, /api_key/i, /apikey/i, /secret/i, /privatekey/i, /ssn/i, /creditcard/i
];

/** A refusal that is about the request's token rather than the caller's permission. */
const ANTI_FORGERY_REFUSAL = /csrf|xsrf|anti.?forgery|forgery|requestverification|invalid.token|missing.token|token.required/i;

/** True when this refusal says the token was wrong, not that the field was rejected. */
export function refusedForAntiForgery(status, body) {
  if (status !== 400 && status !== 403 && status !== 419 && status !== 422) return false;
  const text = typeof body === 'string' ? body : JSON.stringify(body ?? '');
  return ANTI_FORGERY_REFUSAL.test(text);
}

/**
 * Mass assignment / broken object property level authorization.
 *
 * The claim is narrow on purpose: the caller sent a privileged field and the application
 * echoed it back as applied. An application that accepts the field and silently ignores it
 * returns the old value, and that is not a finding.
 *
 * The PATCH carries this identity's own anti-forgery token, for the reason every write check
 * here does: without it an application that guards its writes refuses the request, and the
 * check reads its own omission as the application refusing to apply the field. That is how
 * this check reported nothing against an endpoint that merges the whole request body into
 * the record and hands back the caller's new role.
 *
 * And a refusal that names the token is not evidence either way. When every field is refused
 * for that reason the check did not run, so it says so rather than publishing
 * "none was applied" — a sentence a reader would take for a clean result.
 */
export async function checkMassAssignment(scanner, { baseUrl, path, actor, fields = PRIVILEGED_FIELDS, escalateTo = 'admin', tokenHeader = 'x-csrf-token', tokenField = null, testId = 'SECA-MASSASSIGN' }) {
  const url = at(baseUrl, `${path.replace('{id}', actor.resourceId)}`);
  const antiForgeryHeader = actor.csrf ? { [tokenHeader]: actor.csrf } : {};
  const withToken = (body) => (tokenField && actor.csrf ? { ...body, [tokenField]: actor.csrf } : body);

  const before = await scanner.request({
    url, risk: SECURITY_RISK.ACTIVE, testId: `${testId}:before`,
    headers: authHeaders(actor), as: actor.label,
    note: 'reading the object before attempting to set a privileged field'
  });
  if (!before.allowed) return { skipped: true, decision: before.decision, findings: [] };

  const found = [];
  const exchanges = [before];
  let refusedForToken = 0;

  for (const field of fields) {
    const attempt = await scanner.request({
      url, method: 'PATCH', risk: SECURITY_RISK.STATE_CHANGING, testId: `${testId}:${field}`,
      headers: { 'content-type': 'application/json', ...authHeaders(actor), ...antiForgeryHeader },
      body: withToken({ [field]: escalateTo }), as: actor.label,
      note: `attempting to set '${field}' on the caller's own object`
    });
    if (!attempt.allowed) return { skipped: true, decision: attempt.decision, findings: [] };
    exchanges.push(attempt);

    if (refusedForAntiForgery(attempt.status, attempt.responseBody)) refusedForToken += 1;
    if (attempt.status >= 400) continue;

    // Accepted is not applied. The finding requires the new value to come back.
    const body = attempt.responseBody ?? {};
    const applied = Array.isArray(body.applied) ? body.applied.includes(field) : null;
    const echoed = JSON.stringify(body).includes(`"${field}":"${escalateTo}"`);
    if (applied === true || echoed) found.push({ field, status: attempt.status });
  }

  if (found.length === 0 && refusedForToken === fields.length) {
    return { skipped: false, findings: [], inconclusive: true,
             detail: `all ${plural(fields.length, 'attempt')} ${fields.length === 1 ? 'was' : 'were'} refused for the anti-forgery token`
               + `${actor.csrf ? ' this identity carries' : ', and this identity carries none'}`
               + ', so whether the field would be applied was never established' };
  }

  if (found.length === 0) {
    return { skipped: false, findings: [], ok: true,
             detail: `${plural(fields.length, 'privileged field')} offered; none was applied` };
  }

  return {
    skipped: false,
    findings: [{
      category: 'BrokenObjectPropertyLevelAuthorization',
      title: `A caller can set a privileged field on their own object (${found.map(f => f.field).join(', ')})`,
      endpoint: path, httpMethod: 'PATCH', parameter: found[0].field, observedAsRole: actor.label,
      description: `${actor.label} sent ${found.map(f => `'${f.field}'`).join(', ')} in a PATCH of their own `
        + `object and the application returned the new value as applied. The field was not merely `
        + 'accepted and ignored: the response carries the value the caller supplied.',
      impact: 'A user can grant themselves a role or a permission the application never intended to expose.',
      remediation: 'Bind an explicit allowlist of writable fields per role rather than merging the request body.',
      cwe: 'CWE-915', cweConfidence: 'confirmed',
      owaspApiCategory: 'API3:2023', owaspWebCategory: 'A01:2021',
      severityFactors: new SeverityFactors('trivial', 'serious', 'authenticatedUser', 'personalData', 'authenticatedUsers'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges
    }]
  };
}

/**
 * Missing input validation.
 *
 * Three probes that are safe against any application: a wrong type, an empty value and an
 * oversized value. The oversized value is bounded at `maxLength` — 5,000 characters by
 * default — because "send a gigabyte and see what happens" is a load test wearing a
 * security test's clothes.
 */
export async function checkInputValidation(scanner, {
  baseUrl, path, field, actor, maxLength = 5_000,
  /**
   * The rest of the request the form sends, its token field and its encoding.
   *
   * The probes were `{ [field]: value }` as JSON with no token, so a form that requires its
   * other fields refused each one for a reason that had nothing to do with the field under
   * test, and the check read three refusals as validation working. Measured on the demo bank's
   * payment confirmation: three 422s for "unknown payee", and the amount — which answers a
   * malformed value with a stack trace naming the ORM and the query — was never reached.
   */
  body = {}, contentType = 'application/json', tokenField = null, tokenHeader = 'x-csrf-token',
  /** Further fields to send a malformed value in, so a leak behind one of them is seen. */
  alsoTry = [],
  testId = 'SECA-INPUT'
}) {
  const url = at(baseUrl, `${path}`);
  const headers = {
    'content-type': contentType, ...authHeaders(actor),
    ...(actor?.csrf && tokenField ? { [tokenHeader]: actor.csrf } : {})
  };
  const send = (name, value) => {
    const fields = { ...body, [name]: value };
    if (tokenField && actor?.csrf) fields[tokenField] = actor.csrf;
    return encodeBody(fields, contentType);
  };
  const textOf = result => typeof result.responseBody === 'string'
    ? result.responseBody
    : (result.responseText ?? JSON.stringify(result.responseBody ?? ''));
  /** Probes whose answer carried a stack trace, by the field and what was sent. */
  const leaks = [];

  const probes = [
    { id: 'wrong-type', value: 12345, describes: 'a number where a string belongs' },
    { id: 'empty', value: '', describes: 'an empty value in a field that should be required' },
    { id: 'oversized', value: 'A'.repeat(maxLength), describes: `${maxLength} characters` }
  ];

  const accepted = [];
  const exchanges = [];
  for (const probe of probes) {
    const result = await scanner.request({
      url, method: 'POST', risk: SECURITY_RISK.STATE_CHANGING, testId: `${testId}:${probe.id}`,
      headers, body: send(field, probe.value), as: actor?.label ?? 'unauthenticated',
      note: `input validation probe: ${probe.describes}`
    });
    if (!result.allowed) return { skipped: true, decision: result.decision, findings: [] };
    exchanges.push(result);
    // 202 is not counted. It means the request was received and not yet acted on, so it says
    // nothing about whether the value will be taken — and it is exactly how a password-reset
    // request is meant to answer, the same for every username so that none can be enumerated.
    // Counting it reported the demo bank's reset form, which is correct, as validating nothing.
    if (result.status >= 200 && result.status < 300 && result.status !== 202) accepted.push(probe);
    if (STACK_TRACE_PATTERN.test(textOf(result))) leaks.push({ field, describes: probe.describes, result });
  }

  // A value no field of any type can parse, in each field the form sends. A client with a bug
  // sends one long before anyone malicious does, and what the server says back is the
  // question: a refusal, or its internals.
  for (const name of [field, ...alsoTry.filter(f => f && f !== field)].slice(0, 4)) {
    const result = await scanner.request({
      url, method: 'POST', risk: SECURITY_RISK.STATE_CHANGING, testId: `${testId}:malformed`,
      headers, body: send(name, 'QANXT not-a-value \' "'), as: actor?.label ?? 'unauthenticated',
      note: `error-handling probe: an unparseable value in '${name}'`
    });
    if (!result.allowed) return { skipped: true, decision: result.decision, findings: [] };
    exchanges.push(result);
    if (STACK_TRACE_PATTERN.test(textOf(result))) {
      leaks.push({ field: name, describes: 'an unparseable value', result });
      break;
    }
  }

  const disclosure = leaks.length === 0 ? [] : [{
    category: 'VerboseErrorDisclosure',
    title: `A malformed value in '${leaks[0].field}' returns a stack trace`,
    endpoint: path, httpMethod: 'POST', parameter: leaks[0].field,
    observedAsRole: actor?.label ?? 'unauthenticated',
    description: `Sending ${leaks[0].describes} in '${leaks[0].field}' was answered `
      + `${leaks[0].result.status} with a stack trace in the body: the frames name source files and `
      + 'their paths. The request and the answer are in the evidence.',
    impact: 'Source paths, framework names and query text are disclosed, which tells an attacker what '
      + 'the application is built from and how it talks to its database before they try anything.',
    remediation: 'Validate the value at the boundary and answer 400 with a message for the person; log '
      + 'the detail server-side with a correlation id.',
    cwe: 'CWE-209', cweConfidence: 'confirmed',
    owaspApiCategory: 'API8:2023', owaspWebCategory: 'A05:2021',
    severityFactors: new SeverityFactors('trivial', 'limited', 'authenticatedUser', 'nonSensitive', 'authenticatedUsers'),
    confidence: confidenceFrom({ reproduced: leaks.length > 1, corroborated: true, unambiguous: true }),
    exchanges: [leaks[0].result]
  }];

  // One accepted probe is not a finding — plenty of fields legitimately accept an empty
  // string or a number. All three together mean the field is not validated at all.
  if (accepted.length < probes.length) {
    if (disclosure.length > 0) return { skipped: false, findings: disclosure };
    return { skipped: false, findings: [], ok: true,
             detail: `${accepted.length} of ${plural(probes.length, 'probe')} accepted; `
               + `rejected: ${probes.filter(p => !accepted.includes(p)).map(p => p.id).join(', ') || 'none'}` };
  }

  return {
    skipped: false,
    findings: [{
      category: 'MissingInputValidation',
      title: `'${field}' accepts any type, an empty value and an oversized value`,
      endpoint: path, httpMethod: 'POST', parameter: field, observedAsRole: actor?.label ?? 'unauthenticated',
      description: `All three probes were accepted: ${probes.map(p => `${p.describes} (${exchanges[probes.indexOf(p)].status})`).join(', ')}. `
        + 'Any one of these alone would be unremarkable; all three together indicate the field is not '
        + 'validated at all.',
      impact: 'Unvalidated input reaches whatever consumes it — storage, a template, a query, a downstream '
        + 'service — and each of those has its own way of being surprised.',
      remediation: 'Validate type, presence and length at the boundary, and reject rather than coerce.',
      cwe: 'CWE-20', cweConfidence: 'confirmed',
      owaspApiCategory: 'API8:2023', owaspWebCategory: 'A04:2021',
      severityFactors: new SeverityFactors('trivial', 'limited', 'authenticatedUser', 'nonSensitive', 'authenticatedUsers'),
      confidence: confidenceFrom({ reproduced: true, corroborated: true, unambiguous: false }),
      exchanges: exchanges.slice(0, probes.length),
      coverageNote: `The oversized probe was bounded at ${maxLength} characters. No conclusion is drawn `
        + 'about behaviour at larger sizes, and none was attempted.'
    }, ...disclosure]
  };
}

/**
 * A destructive verb answered without authorization.
 *
 * The object deleted is one this check created moments earlier through the application's
 * own creation endpoint. Nothing that existed before the scan is touched.
 */
export async function checkUnsafeMethods(scanner, { baseUrl, createPath, deletePath, field = 'title', actor, testId = 'SECA-METHOD' }) {
  // Both addresses, before anything is created.
  //
  // This check creates an object so that the DELETE probe has something of its own to aim at,
  // and it needs somewhere to aim. Without a delete path it used to create the object anyway
  // and then throw a TypeError on `deletePath.replace`, which leaves a probe's object behind
  // in somebody's application and reports a crash rather than a reason. Creating something we
  // then cannot reach is the one outcome this check must not have.
  if (!createPath || !deletePath) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'Not evaluated: this check creates an object so the DELETE probe has one of its '
               + 'own to aim at, and it was given '
               + (!createPath ? 'no address to create at' : 'no address to delete at')
               + '. It will not create something it cannot then remove.' };
  }

  const created = await scanner.request({
    url: at(baseUrl, `${createPath}`), method: 'POST', risk: SECURITY_RISK.STATE_CHANGING,
    headers: { 'content-type': 'application/json', ...authHeaders(actor) },
    body: { [field]: 'QA NXT security probe: this object exists only to be deleted by this check' },
    as: actor?.label ?? 'unauthenticated', testId: `${testId}:create`,
    note: 'creating the object that the DELETE probe will target, so nothing pre-existing is at risk'
  });
  if (!created.allowed) return { skipped: true, decision: created.decision, findings: [] };
  if (created.status < 200 || created.status >= 300) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `Could not create an object to delete (${created.status}), and this check will not `
               + 'delete one it did not create.' };
  }

  const body = created.responseBody ?? {};
  const id = body.id ?? body.note?.id ?? Object.values(body).map(v => v?.id).find(Boolean);
  if (!id) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'The creation response carries no identifier, so there is no object this check can '
               + 'safely target.' };
  }

  const attempt = await scanner.request({
    url: at(baseUrl, `${deletePath.replace('{id}', id)}`), method: 'DELETE',
    risk: SECURITY_RISK.DESTRUCTIVE, testId: `${testId}:delete`,
    as: 'unauthenticated', note: 'deleting the scan\'s own object with no credentials'
  });
  if (!attempt.allowed) return { skipped: true, decision: attempt.decision, findings: [] };

  if (attempt.status === 401 || attempt.status === 403 || attempt.status === 405) {
    return { skipped: false, findings: [], ok: true, detail: `unauthenticated DELETE refused with ${attempt.status}` };
  }

  return {
    skipped: false,
    findings: [{
      category: 'UnsafeMethodAllowed',
      title: 'DELETE succeeds with no credentials',
      endpoint: deletePath, httpMethod: 'DELETE', observedAsRole: 'unauthenticated',
      description: `An unauthenticated DELETE received ${attempt.status}. The object deleted was created by `
        + 'this check one request earlier for exactly this purpose; no pre-existing data was touched.',
      impact: 'Anyone who can reach the endpoint can destroy data.',
      remediation: 'Require authentication and authorization on every state-changing verb, not only on reads.',
      cwe: 'CWE-650', cweConfidence: 'confirmed',
      owaspApiCategory: 'API5:2023', owaspWebCategory: 'A01:2021',
      severityFactors: new SeverityFactors('trivial', 'serious', 'none', 'nonSensitive', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [created, attempt]
    }]
  };
}

/**
 * No rate limiting.
 *
 * Bounded at `attempts` and paced by the scope. This answers "is there a threshold below
 * fifteen requests", which is a useful thing to know and an honest thing to claim. It does
 * not answer "how much can this endpoint take", and the finding says so.
 */
/**
 * An identifier the endpoint cannot parse must not answer with the inside of the application.
 *
 * The check a reviewer makes in the first minute: put something impossible in the id and see
 * what comes back. A 404 or a 400 with a sentence is correct. A 500 carrying a stack trace,
 * absolute paths and a framework version tells an attacker what the application is built from
 * before they try anything against it, and it is one of the few findings that costs nothing to
 * confirm — the request is a GET, it changes nothing, and the evidence is the response.
 *
 * Reported on either of two grounds, which are separate because the remediations are: the
 * endpoint failed where it should have refused (a 5xx), and the endpoint disclosed its
 * internals (a stack frame in the body). An application can do one without the other.
 *
 * The probes are shapes any API meets in production — a word where an identifier belongs, a
 * number where one may not, something far too long — and not an attack. Nothing traversal-like
 * or encoded is sent: this is an error-handling check, and a probe that looks like an exploit
 * attempt would be refused by the scope guard for the wrong reason.
 */
/**
 * The identifier segment of a literal path, replaced by `{id}`.
 *
 * Narrow on purpose, because the cost of being wrong is a probe against an address that was
 * never parameterised. That cost is small — an unparameterised path answers 404 and a 404
 * discloses nothing, so a wrong guess wastes a request rather than producing a finding — but
 * it is not nothing, and a segment is only taken as an identifier when it could not plausibly
 * be a word somebody chose for a route:
 *
 *   /students/stu-1001          → /students/{id}
 *   /orders/4821/lines          → /orders/{id}/lines
 *   /accounts/9f2e...-uuid      → /accounts/{id}
 *   /students /about /sign-in   → null, nothing here is an identifier
 *
 * The last such segment wins, so `/orders/99/items/4` templates the item rather than the
 * order: the deeper identifier is the one the page is about.
 */
const LOOKS_LIKE_AN_IDENTIFIER = [
  /^\d+$/,                                        // 4821
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,  // a uuid
  /^[0-9a-f]{16,}$/i,                             // a long hex token
  /^[A-Za-z]{1,6}(?:[-_]\d+)+$/,                  // stu-1001, acc_42, stm-2001-11
  // Two digits at least, so a version marker is not an identifier: `/v1/users` would
  // otherwise template as `/{id}/users` and probe an address the application never had.
  /^[A-Za-z]{0,4}\d{2,}[A-Za-z0-9]*$/             // MF770013, 2024Q3 — a reference with digits
];

export function templateFromLiteral(path) {
  const [withoutQuery] = String(path ?? '').split('?');
  const segments = withoutQuery.split('/');
  if (segments.length < 3) return null;   // '', 'students' — nothing below a collection

  for (let index = segments.length - 1; index >= 1; index--) {
    const segment = segments[index];
    if (segment === '') continue;
    if (!LOOKS_LIKE_AN_IDENTIFIER.some(pattern => pattern.test(segment))) continue;
    const copy = [...segments];
    copy[index] = '{id}';
    return copy.join('/');
  }
  return null;
}

export async function checkErrorDisclosure(scanner, { baseUrl, path, actor, testId = 'SECA-ERRDISC' }) {
  // A literal identifier is an identifier. The template is derived where the caller has none.
  //
  // This required `{id}` in the path, which only an API endpoint ever carries: a page's route
  // is recorded literally — `/students/stu-1001` — so every page was refused here, and the
  // reasoning this check opens with ("an endpoint that takes an identifier will be given one
  // it cannot parse, by a client with a bug long before anyone malicious tries") is just as
  // true of a page. Measured on a registry that answers a malformed student id with a stack
  // trace naming its source files: the page was mapped, the check was offered it, and the
  // path had no braces in it, so nothing was probed.
  const templated = path.includes('{id}') ? path : templateFromLiteral(path);
  if (templated !== null) path = templated;

  if (!path.includes('{id}')) {
    // Inconclusive, not skipped, and a reason rather than a decision.
    //
    // This returned `{ skipped: true, decision: '<a sentence>' }`, and both halves were
    // wrong. `skipped` means the scope guard refused the request, which nobody had asked for
    // here; the premise simply does not hold, which is what `inconclusive` is for. And
    // `decision` is the guard's decision object everywhere else, so the worker read
    // `decision.reason` off a string, got undefined, and logged "Refused by the scope guard:
    // unknown" — discarding the one sentence that said what had happened. Measured on the
    // freight target, where this was the only outcome `api.error-disclosure` produced and the
    // run gave no way to learn why.
    return {
      skipped: false, findings: [], inconclusive: true,
      reason: 'Not evaluated: this endpoint takes no identifier in its path, so there is '
        + 'nothing to make unparseable. An identifier in a query parameter is not one this '
        + 'check can corrupt, because the application decides what to do with it.'
    };
  }

  const probes = [
    { id: 'not-an-identifier', value: 'not-an-identifier', describes: 'a word where an identifier belongs' },
    { id: 'negative', value: '-1', describes: 'a negative number' },
    { id: 'oversized', value: 'x'.repeat(300), describes: '300 characters' }
  ];

  const exchanges = [];
  const failures = [];
  const leaks = [];

  for (const probe of probes) {
    const result = await scanner.request({
      url: at(baseUrl, `${path.replace('{id}', encodeURIComponent(probe.value))}`),
      method: 'GET', risk: SECURITY_RISK.PASSIVE, testId: `${testId}:${probe.id}`,
      headers: authHeaders(actor), as: actor?.label ?? 'unauthenticated',
      note: `error-handling probe: ${probe.describes}`
    });
    if (!result.allowed) return { skipped: true, decision: result.decision, findings: [] };
    exchanges.push(result);

    const body = typeof result.responseBody === 'string'
      ? result.responseBody
      : JSON.stringify(result.responseBody ?? '');
    if (result.status >= 500) failures.push(probe);
    if (STACK_TRACE_PATTERN.test(body)) leaks.push(probe);
  }

  if (failures.length === 0 && leaks.length === 0) {
    return { skipped: false, findings: [], ok: true,
             detail: `${plural(probes.length, 'unparseable identifier')} ${probes.length === 1 ? 'was' : 'were'} refused cleanly: `
               + `${exchanges.map((e, i) => `${probes[i].id} ${e.status}`).join(', ')}` };
  }

  const findings = [];

  if (leaks.length > 0) {
    findings.push({
      category: 'VerboseErrorDisclosure',
      title: 'An unparseable identifier returns a stack trace',
      endpoint: path, httpMethod: 'GET', parameter: 'id',
      observedAsRole: actor?.label ?? 'unauthenticated',
      description: `${leaks.length} of ${plural(probes.length, 'probe')} answered with a stack trace in the body: `
        + `${leaks.map(p => p.describes).join(', ')}. The frames name source files and their paths.`,
      impact: 'Source paths, framework versions and host details are disclosed, which tells an attacker '
        + 'what the application is built from before they try anything against it.',
      remediation: 'Catch the parse failure, answer 400 or 404 with a correlation id, and log the detail '
        + 'server-side.',
      cwe: 'CWE-209', cweConfidence: 'confirmed',
      owaspApiCategory: 'API8:2023', owaspWebCategory: 'A05:2021',
      severityFactors: new SeverityFactors('trivial', 'limited', 'none', 'nonSensitive', 'public'),
      confidence: confidenceFrom({ reproduced: leaks.length > 1, corroborated: true, unambiguous: true }),
      exchanges,
      coverageNote: 'Three shapes of unparseable identifier were sent. No conclusion is drawn about '
        + 'other inputs, and nothing resembling an attack was tried.'
    });
  }

  if (failures.length > 0) {
    findings.push({
      category: 'UnhandledInput',
      title: 'An unparseable identifier makes the endpoint fail rather than refuse',
      endpoint: path, httpMethod: 'GET', parameter: 'id',
      observedAsRole: actor?.label ?? 'unauthenticated',
      description: `${failures.length} of ${plural(probes.length, 'probe')} answered 5xx: `
        + `${failures.map((p, i) => `${p.describes} (${exchanges[probes.indexOf(p)].status})`).join(', ')}. `
        + 'An identifier the endpoint cannot parse is a client error, not a server error.',
      impact: 'A request a caller can make at will takes the handler down its failure path. Where that '
        + 'path is not cheap, it is also a way to spend the server\'s time.',
      remediation: 'Validate the identifier before using it and answer 400 or 404.',
      cwe: 'CWE-20', cweConfidence: 'confirmed',
      owaspApiCategory: 'API8:2023', owaspWebCategory: 'A04:2021',
      severityFactors: new SeverityFactors('trivial', 'minimal', 'none', 'none', 'public'),
      confidence: confidenceFrom({ reproduced: failures.length > 1, corroborated: true, unambiguous: true }),
      exchanges,
      coverageNote: 'Three shapes of unparseable identifier were sent, each once.'
    });
  }

  return { skipped: false, findings };
}

export async function checkRateLimit(scanner, { baseUrl, path, attempts = 15, actor, testId = 'SECA-RATE' }) {
  const headers = authHeaders(actor);
  const statuses = [];
  const exchanges = [];

  for (let i = 1; i <= attempts; i++) {
    const result = await scanner.request({
      url: at(baseUrl, `${path}`), risk: SECURITY_RISK.ACTIVE, testId: `${testId}:${i}`,
      headers, as: actor?.label ?? 'unauthenticated', note: `bounded rate probe ${i} of ${attempts}`
    });
    if (!result.allowed) return { skipped: true, decision: result.decision, findings: [] };
    statuses.push(result.status);
    if (i === 1 || i === attempts) exchanges.push(result);
  }

  const limited = statuses.findIndex(s => s === 429);
  if (limited >= 0) {
    return { skipped: false, findings: [], ok: true, detail: `429 at request ${limited + 1} of ${attempts}` };
  }

  // An endpoint that refused every request had nothing to give: IdentitySense's admin API
  // answered a signed-out caller and was reported as unlimited. Whether a refusal is limited
  // says nothing about scraping or enumeration, so no conclusion is drawn either way.
  if (statuses.every(s => s === 401 || s === 403 || s === 404 || s === 405)) {
    return {
      skipped: false, findings: [], inconclusive: true,
      reason: `Not evaluated: all ${attempts} requests were refused (${[...new Set(statuses)].join('/')}), `
        + 'so there was nothing a rate limit would protect. Run the scan with a signed-in account to ask it.'
    };
  }

  return {
    skipped: false,
    findings: [{
      category: 'NoRateLimit',
      title: `No rate limit seen within ${attempts} requests`,
      // A limit is applied by one piece of middleware or a gateway, so endpoints without one
      // are one finding listing them, not one per endpoint.
      subject: 'rate-limit',
      endpoint: path, httpMethod: 'GET', observedAsRole: actor?.label ?? 'unauthenticated',
      description: `${attempts} requests were answered ${[...new Set(statuses)].join('/')} with no 429 and no `
        + `Retry-After. Exactly ${attempts} requests were sent, at the rate the scan's scope permits.`,
      impact: 'An endpoint with no limit can be used for enumeration, scraping or amplification.',
      remediation: 'Rate limit per account and per source, and answer 429 with Retry-After.',
      cwe: 'CWE-770', cweConfidence: 'likely',
      owaspApiCategory: 'API4:2023', owaspWebCategory: 'A04:2021',
      severityFactors: new SeverityFactors('trivial', 'minimal', 'none', 'nonSensitive', 'public'),
      confidence: confidenceFrom({ reproduced: true, corroborated: false, unambiguous: false }),
      exchanges,
      coverageNote: `Bounded probe: ${attempts} requests. This establishes that no threshold exists below `
        + 'that number. It is not a load test and says nothing about capacity.'
    }]
  };
}

/**
 * Excessive data exposure — secrets in a response that had no business carrying them.
 *
 * Matched on field names rather than on values, because a value that looks like a secret
 * usually is not one and a field called `passwordHash` always is. The values themselves are
 * never reproduced in the finding.
 */
export async function checkExcessiveData(scanner, { baseUrl, path, actor, testId = 'SECA-EXCESS' }) {
  const result = await scanner.request({
    url: at(baseUrl, `${path}`), risk: SECURITY_RISK.ACTIVE, testId,
    headers: authHeaders(actor), as: actor?.label ?? 'unauthenticated',
    note: 'reading a collection and inspecting the field names it returns'
  });
  if (!result.allowed) return { skipped: true, decision: result.decision, findings: [] };
  if (result.status !== 200) {
    return { skipped: false, findings: [], inconclusive: true, reason: `The endpoint answered ${result.status}.` };
  }

  const offending = new Set();
  const walk = value => {
    if (value === null || typeof value !== 'object') return;
    for (const [key, inner] of Object.entries(value)) {
      if (SECRET_FIELDS.some(p => p.test(key))) offending.add(key);
      walk(inner);
    }
  };
  walk(result.responseBody);

  if (offending.size === 0) {
    return { skipped: false, findings: [], ok: true, detail: 'no secret-shaped field names in the response' };
  }

  return {
    skipped: false,
    findings: [{
      category: 'SensitiveDataExposure',
      title: `The response carries ${[...offending].join(', ')}`,
      endpoint: path, httpMethod: 'GET', observedAsRole: actor?.label ?? 'unauthenticated',
      description: `${plural(path, 'returns field')} named ${[...offending].join(', ')}. The values are not `
        + 'reproduced here or in the sanitized evidence; the field names alone establish the finding.',
      impact: 'Credentials and secrets are handed to every client that reads the collection, and to '
        + 'every log, cache and proxy on the way.',
      remediation: 'Serialize an explicit view model rather than the storage entity.',
      cwe: 'CWE-213', cweConfidence: 'confirmed',
      owaspApiCategory: 'API3:2023', owaspWebCategory: 'A01:2021',
      severityFactors: new SeverityFactors('trivial', 'serious', 'authenticatedUser', 'credentials', 'authenticatedUsers'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [result],
      // The values are the secret. Evidence writing redacts them; this names them so it can.
      redactLiterals: Object.values(result.responseBody?.users ?? []).flatMap(u =>
        [...offending].map(k => u?.[k]).filter(v => typeof v === 'string'))
    }]
  };
}

/**
 * Server-side prototype pollution (WSTG-INPV-20 adjacent, CWE-1321).
 *
 * A JSON body merged into an object without refusing `__proto__` sets a property on every
 * object in the server process. Detected without harm to data by the one effect Express makes
 * visible: `json spaces`, read off the application's settings object, which falls back to the
 * prototype. Polluted, every JSON answer the process sends afterwards is indented.
 *
 * Three readings decide it. A baseline must not already be indented that way. A control body
 * carrying the same object under an ordinary key must leave it unchanged, so an endpoint that
 * stores what it is sent and echoes it back pretty-printed is not called polluted. Only then is
 * `__proto__` sent, and the setting is put back to compact afterwards whatever happened.
 *
 * It changes the running process for every user until it restarts, so it is asked only where
 * destructive testing is authorised; the scope guard refuses it otherwise.
 */
const INDENTED = /\n {10}"/;
export async function checkPrototypePollution(scanner, { baseUrl, path, method = 'POST', readPath = null, body = {}, actor, testId = 'SECA-PROTO' }) {
  const readAt = readPath ?? path;
  const read = (note) => scanner.request({
    url: at(baseUrl, `${readAt}`), risk: SECURITY_RISK.PASSIVE, headers: authHeaders(actor),
    as: actor?.label ?? 'unauthenticated', testId: `${testId}:read`, note
  });
  const send = (extra, note) => scanner.request({
    url: at(baseUrl, `${path}`), method, risk: SECURITY_RISK.DESTRUCTIVE,
    headers: { 'content-type': 'application/json', ...authHeaders(actor) },
    body: JSON.stringify({ ...body, ...extra }).replace('"qanxtProto":', '"__proto__":'),
    as: actor?.label ?? 'unauthenticated', testId: `${testId}:write`, note
  });
  const indented = r => typeof r.responseText === 'string' && INDENTED.test(r.responseText);
  const isJson = r => r.status === 200 && typeof r.responseBody === 'object' && r.responseBody !== null;

  const baseline = await read('a JSON answer before anything is sent, to see how it is laid out');
  if (!baseline.allowed) return { skipped: true, decision: baseline.decision, findings: [] };
  if (!isJson(baseline)) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${readAt} answered ${baseline.status} without a JSON object, so there is no layout to watch.` };
  }
  if (indented(baseline)) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${readAt} is already indented by ten spaces, so the effect this check watches for cannot be told apart.` };
  }
  const control = await send({ qanxtControl: { 'json spaces': 10 } }, 'the same object under an ordinary key, the control');
  if (!control.allowed) return { skipped: true, decision: control.decision, findings: [] };
  const afterControl = await read('the layout after the control');
  if (indented(afterControl)) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'An ordinary key changed the layout, so the endpoint stores or reflects what it is sent and the effect would prove nothing.' };
  }
  const probe = await send({ qanxtProto: { 'json spaces': 10 } }, 'the same object under __proto__');
  if (!probe.allowed) return { skipped: true, decision: probe.decision, findings: [] };
  const afterProbe = await read('the layout after __proto__ was sent');
  const polluted = indented(afterProbe);
  // Put it back whatever was seen. Zero spaces is compact output again.
  const restore = await send({ qanxtProto: { 'json spaces': 0 } }, 'putting the setting back to compact');
  const exchanges = [baseline, control, afterControl, probe, afterProbe, ...(restore.allowed ? [restore] : [])];
  if (!polluted) {
    return { skipped: false, findings: [], ok: true, observations: [{ baseline: baseline.status, probe: probe.status }],
             detail: `__proto__ sent to ${method} ${path} changed nothing the process sends afterwards` };
  }
  return { skipped: false, findings: [{
    category: 'PrototypePollution',
    subject: `proto:${method} ${path}`,
    title: 'A request body can change the prototype of every object on the server',
    endpoint: path, httpMethod: method, parameter: '__proto__',
    description: `${method} ${path} with {"__proto__": {"json spaces": 10}} changed how the server lays out every JSON answer `
      + `afterwards: ${readAt} came back indented by ten spaces where it was compact before. The same object under an ordinary `
      + 'key changed nothing, so the body was merged into the object prototype itself. The setting was put back to compact.',
    impact: 'Whatever the code reads from an object it did not set (a role, an isAdmin flag, a template option, a path) '
      + 'can now be supplied by any caller, for every user, until the process restarts. It commonly leads to privilege '
      + 'escalation or remote code execution.',
    remediation: 'Refuse __proto__, constructor and prototype keys when merging request data, or merge into objects '
      + 'created with Object.create(null), or use a schema validator that drops unknown keys.',
    cwe: 'CWE-1321', cweConfidence: 'confirmed',
    owaspWebCategory: 'A03:2021', owaspApiCategory: 'API8:2023',
    severityFactors: new SeverityFactors('straightforward', 'severe', actor ? 'authenticatedUser' : 'none', 'credentials', actor ? 'authenticatedUsers' : 'public'),
    confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
    exchanges
  }] };
}
