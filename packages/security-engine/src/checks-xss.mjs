/**
 * Cross-site scripting, with the context test that makes the difference between a finding
 * and a false positive.
 *
 * The brief names this case explicitly, and it is the one that decides whether anyone
 * trusts the tool: do not report XSS solely because input was reflected. Almost every
 * application reflects input. An application that reflects `<script>` as
 * `&lt;script&gt;` is doing the right thing, and an application that reflects it into a
 * JSON body is not in an HTML context at all.
 *
 * So a finding here requires three things together:
 *
 *   1. the response is HTML (by content type),
 *   2. the marker appears in it, and
 *   3. the marker's angle brackets and quotes survived unencoded.
 *
 * Miss any one and there is no finding. The two safe endpoints in the lab exist to prove
 * this, and they are the reason `checkReflectedXss` reports nothing against `/greet` and
 * `/echo` while reporting `/search`.
 *
 * The payloads are inert markers. They contain no network callback, no cookie read and no
 * redirect: nothing here would do anything if it executed, and nothing is asked to execute.
 */
import { SECURITY_RISK } from './scope-guard.mjs';
import { SeverityFactors, confidenceFrom } from './severity.mjs';
import { authHeaders } from './credentials.mjs';
import { at, withQuery } from './target-url.mjs';
import { encodeBody } from './checks-request.mjs';
import { plural, word } from './plural.mjs';

/** A marker that is unmistakably ours and does nothing. */
const MARKER = 'qanxt7x2';
const PAYLOADS = [
  { id: 'element', value: `<qanxt-${MARKER}>`, needs: ['<', '>'] },
  { id: 'attribute', value: `" qanxt-${MARKER}="1`, needs: ['"'] },
  { id: 'script-tag', value: `<script>/*${MARKER}*/</script>`, needs: ['<', '>'] }
];

const isHtml = result => /text\/html/i.test(result.responseHeaders?.['content-type'] ?? '');

/**
 * Was the payload reflected into an HTML context with its dangerous characters intact?
 *
 * Returns one of: 'unencoded' (a finding), 'encoded' (correct behaviour), 'absent' (not
 * reflected at all) or 'not-html' (reflected, but not into a context where it matters).
 */
export function reflectionVerdict(result, payload) {
  const text = result.responseText ?? '';
  if (!text.includes(MARKER)) return 'absent';
  if (!isHtml(result)) return 'not-html';
  return text.includes(payload.value) && payload.needs.every(ch => text.includes(ch))
    ? 'unencoded'
    : 'encoded';
}

function xssFinding({ category, title, endpoint, parameter, payload, verdictDetail, exchanges, cwe = 'CWE-79', stored = false }) {
  return {
    category, title, endpoint, httpMethod: 'GET', parameter, observedAsRole: 'unauthenticated',
    description: verdictDetail,
    impact: stored
      ? 'Markup stored by one user is rendered in every other user\'s browser, so a single write '
        + 'reaches everyone who later views the page.'
      : 'Markup supplied in a link is rendered in the browser of whoever follows it.',
    remediation: 'Encode on output for the context the value lands in, and prefer a template engine that '
      + 'encodes by default.',
    cwe, cweConfidence: 'confirmed',
    owaspApiCategory: 'API8:2023', owaspWebCategory: 'A03:2021',
    severityFactors: stored
      ? new SeverityFactors('trivial', 'serious', 'authenticatedUser', 'personalData', 'public')
      : new SeverityFactors('straightforward', 'serious', 'none', 'personalData', 'public'),
    confidence: confidenceFrom({ reproduced: true, corroborated: true, unambiguous: true }),
    exchanges,
    payloadUsed: payload.value,
    // The marker is inert by construction, and saying so is part of the finding: a reader
    // deciding whether to reproduce it needs to know what it does, which is nothing.
    payloadNote: 'An inert marker. It makes no network request, reads no cookie and performs no '
      + 'navigation. Nothing was executed during the test; the finding rests on the encoding of the '
      + 'response, not on observed script execution.'
  };
}

/** Reflected XSS: the payload comes back in the same response. */
export async function checkReflectedXss(
  scanner, { baseUrl, path, parameter, identity, testId = 'SECA-XSS-R' }
) {
  const exchanges = [];
  const verdicts = [];

  // The probe carries an identity when one is available.
  //
  // It used to always be anonymous. Most business applications put their search and filter
  // pages behind a login, so the probe received the sign-in redirect, found no reflection
  // in an empty body, and reported "ok" — a clean verdict on a page it had never seen.
  // Meridian Freight reflects `q` raw into its results page and this check passed it on
  // every run. Most reflected XSS worth finding is behind authentication.
  const as = identity?.label ?? 'unauthenticated';
  const headers = authHeaders(identity);

  for (const payload of PAYLOADS) {
    const url = withQuery(baseUrl, path, parameter, payload.value);
    const result = await scanner.request({
      url, risk: SECURITY_RISK.ACTIVE, testId: `${testId}:${payload.id}`,
      headers, as, note: `inert reflection marker (${payload.id})`
    });
    if (!result.allowed) return { skipped: true, decision: result.decision, findings: [] };
    exchanges.push(result);
    verdicts.push({ payload, verdict: reflectionVerdict(result, payload), status: result.status });
  }

  // A page that was never rendered cannot be reported clean. Saying "no reflection found"
  // about a sign-in redirect is the false-clean this family exists to avoid.
  const unreachable = verdicts.filter(v => v.status >= 300 && v.status < 400).length;
  if (unreachable === verdicts.length) {
    return {
      skipped: false, findings: [], inconclusive: true,
      reason: `The page redirected every probe (${verdicts[0]?.status}), so nothing was `
        + `rendered to inspect.${identity ? '' : ' No identity was supplied to reach it.'}`
    };
  }

  const unencoded = verdicts.filter(v => v.verdict === 'unencoded');
  if (unencoded.length === 0) {
    const summary = verdicts.map(v => `${v.payload.id}:${v.verdict}`).join(', ');
    return { skipped: false, findings: [], ok: true, detail: summary };
  }

  const first = unencoded[0];
  return {
    skipped: false,
    findings: [xssFinding({
      category: 'ReflectedXSS',
      title: `'${parameter}' is reflected into HTML without encoding`,
      endpoint: path, parameter, payload: first.payload,
      verdictDetail: `${unencoded.length} of ${PAYLOADS.length} inert markers came back into an HTML `
        + `response with their special characters intact (${unencoded.map(v => v.payload.id).join(', ')}). `
        + 'Reflection alone was not treated as a finding: the response content type was checked, and the '
        + 'markers whose characters were encoded were recorded as correct behaviour, not as findings.',
      exchanges: exchanges.filter((_, i) => verdicts[i].verdict === 'unencoded')
    })]
  };
}

/**
 * Stored XSS: written once, rendered on a later read.
 *
 * The write is a state change against the application, so it is declared as one and the
 * scope guard governs it. The value written is a marker and nothing else.
 */
export async function checkStoredXss(scanner, {
  baseUrl, writePath, readPath, field, actor,
  /**
   * The rest of the request the form sends, the token's field and how the body is encoded.
   *
   * This wrote `{ [field]: marker }` as JSON with no token, so on a server-rendered form —
   * urlencoded, token required, other fields required — the write was refused and the check
   * said the value "could not be stored", having asked nothing. The mass-assignment check had
   * the same fault (defect 107). Measured on the demo bank: `POST /payees` reflects the
   * nickname unescaped, the form needs a sort code, an account number and its token, and the
   * check never reached it.
   */
  body = {}, contentType = 'application/json', tokenField = null, tokenHeader = 'x-csrf-token',
  /** Further fields to try the marker in, one at a time, if the first shows nothing. */
  alsoTry = [],
  /**
   * Further screens a stored value may be rendered on, read after each write.
   *
   * A value is rarely rendered back where it was written. A payment's reference is entered on
   * the payment form and shown on the statement; reading only the form's own page meant the
   * statement was never looked at. Measured on the demo bank: NB_D27 is exactly that, and the
   * check stopped at the payment form's reflection without reading anything else.
   *
   * On these screens the marker must carry the field's own name as well, so a hit is
   * attributed to the field that wrote it and never to the next field tried.
   */
  alsoRead = [],
  /**
   * Further accounts and the screens only they reach, read as that account after each write
   * (SEC-003). A value an applicant stores is most dangerous on the screen an administrator
   * reviews it on, and the writer cannot read that screen at all. `[{ actor, paths }]`.
   */
  readers = [],
  /**
   * The test mailbox (Mailpit or MailHog), read after each write for an email carrying the
   * marker unencoded: a notification that pastes a stored value into its HTML (SEC-003).
   */
  inbox = null,
  testId = 'SECA-XSS-S'
}) {
  const payload = PAYLOADS[0];
  const markerFor = name => `${payload.value} stored by an QA NXT security test in ${name}`;
  const fields = [field, ...alsoTry.filter(f => f && f !== field)].slice(0, 4);
  const elsewhere = [...new Set(alsoRead)]
    .filter(path => path && path !== readPath && path !== writePath).slice(0, 15);
  const exchanges = [];
  const notes = [];
  let reflected = null;

  for (const name of fields) {
    const marker = markerFor(name);
    const writtenAt = Date.now() - 1000;
    const fieldsSent = { ...body, [name]: marker };
    if (tokenField && actor?.csrf) fieldsSent[tokenField] = actor.csrf;
    const write = await scanner.request({
      url: at(baseUrl, `${writePath}`), method: 'POST', risk: SECURITY_RISK.STATE_CHANGING,
      headers: {
        'content-type': contentType, ...authHeaders(actor),
        ...(actor?.csrf ? { [tokenHeader]: actor.csrf } : {})
      },
      body: encodeBody(fieldsSent, contentType),
      as: actor?.label ?? 'unauthenticated', testId: `${testId}:write`,
      note: `storing an inert marker in '${name}'`
    });
    if (!write.allowed) return { skipped: true, decision: write.decision, findings: [] };
    exchanges.push(write);
    if (write.status >= 400) {
      notes.push(`'${name}' could not be stored (${write.status})`);
      continue;
    }

    // The answer to the submission itself. An application that echoes what it was sent —
    // "Payee Halvorsen Ltd added" — renders it once, to the person who sent it, and that
    // person can be anyone a link or a form on another site makes submit it.
    //
    // Recorded, not returned: a reflection and a stored copy are two weaknesses with two
    // fixes, and stopping at the first meant the second was never looked for.
    if (reflected === null && reflectionVerdict(write, payload) === 'unencoded') {
      reflected = xssFinding({
        category: 'ReflectedXSS',
        title: `'${name}' is reflected without encoding in the answer to its own submission`,
        endpoint: writePath, parameter: name, payload,
        verdictDetail: `An inert marker submitted in '${name}' came back in the response to that `
          + 'same submission with its angle brackets intact. The request and the response are in '
          + 'the evidence.',
        exchanges: [write]
      });
    }

    const read = await scanner.request({
      url: at(baseUrl, `${readPath}`), risk: SECURITY_RISK.ACTIVE, testId: `${testId}:read`,
      headers: authHeaders(actor), as: actor?.label ?? 'unauthenticated',
      note: 'reading the page that renders the stored value'
    });
    if (!read.allowed) return { skipped: true, decision: read.decision, findings: [] };
    exchanges.push(read);

    const verdict = reflectionVerdict(read, payload);
    if (verdict === 'unencoded') {
      return {
        skipped: false,
        findings: [...(reflected ? [reflected] : []), storedFinding(name, readPath, payload, write, read)]
      };
    }

    for (const path of elsewhere) {
      const other = await scanner.request({
        url: at(baseUrl, `${path}`), risk: SECURITY_RISK.ACTIVE, testId: `${testId}:read`,
        headers: authHeaders(actor), as: actor?.label ?? 'unauthenticated',
        note: `reading ${path}, where a value stored in '${name}' may be rendered`
      });
      if (!other.allowed) continue;
      if ((other.responseText ?? '').includes(marker)
          && reflectionVerdict(other, payload) === 'unencoded') {
        exchanges.push(other);
        return {
          skipped: false,
          findings: [...(reflected ? [reflected] : []), storedFinding(name, path, payload, write, other)]
        };
      }
    }
    for (const reader of readers.slice(0, 3)) {
      for (const path of [...new Set(reader.paths ?? [])].slice(0, 10)) {
        const other = await scanner.request({
          url: at(baseUrl, `${path}`), risk: SECURITY_RISK.ACTIVE, testId: `${testId}:read-as`,
          headers: authHeaders(reader.actor), as: reader.actor?.label ?? 'another account',
          note: `reading ${path} as ${reader.actor?.label}, where a value stored in '${name}' may be reviewed`
        });
        if (!other.allowed) continue;
        if ((other.responseText ?? '').includes(marker) && reflectionVerdict(other, payload) === 'unencoded') {
          exchanges.push(other);
          const found = storedFinding(name, path, payload, write, other);
          found.description += ` The value was written as ${actor?.label ?? 'a visitor'} and rendered to ${reader.actor?.label}, `
            + 'who reaches that screen and the writer does not.';
          found.observedAsRole = reader.actor?.label ?? found.observedAsRole;
          return { skipped: false, findings: [...(reflected ? [reflected] : []), found] };
        }
      }
    }

    if (inbox) {
      let mail = [];
      try { mail = await inbox.messages({ since: writtenAt }); } catch (error) { notes.push(`the test mailbox could not be read (${error.message})`); }
      // The marker carries its angle brackets, so finding it whole in a message is finding it
      // unencoded; an email that encodes it no longer contains it.
      const hit = mail.find(m => m.body.includes(marker));
      if (hit) {
        const found = storedFinding(name, `email: ${hit.subject || '(no subject)'}`, payload, write, write);
        found.title = `'${name}' is pasted into an email without encoding`;
        found.description = `An inert marker written in '${name}' arrived in an email to ${hit.to.join(', ')} ("${hit.subject}") with its angle brackets intact. `
          + 'A mail client that renders HTML shows whatever markup the writer chose, in a message that comes from the application itself.';
        found.endpoint = writePath;
        return { skipped: false, findings: [...(reflected ? [reflected] : []), found] };
      }
    }

    notes.push(`'${name}' was stored and rendered ${verdict}`
      + (elsewhere.length > 0 ? `, and on none of ${elsewhere.length} other screens unencoded` : '')
      + (readers.length > 0 ? `; read as ${readers.slice(0, 3).map(r => r.actor?.label).join(', ')} on the screens only they reach, unencoded on none` : '')
      + (inbox ? '; no email after the write carried it unencoded' : ''));
  }

  if (reflected) return { skipped: false, findings: [reflected] };

  const stored = notes.filter(n => n.includes('was stored'));
  if (stored.length === 0) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `The value could not be stored: ${notes.join('; ')}, so what happens on read is unknown.` };
  }
  return { skipped: false, findings: [], ok: true, detail: notes.join('; ') };
}

function storedFinding(name, path, payload, write, read) {
  return xssFinding({
    category: 'StoredXSS', stored: true,
    title: `'${name}' is stored and rendered without encoding`,
    endpoint: path, parameter: name, payload,
    verdictDetail: `An inert marker written in '${name}' through the application's own write `
      + `endpoint came back in a later HTML response from ${path} with its angle brackets intact. `
      + 'The write and the read are separate requests, and both are in the evidence.',
    exchanges: [write, read]
  });
}

/**
 * DOM XSS, which a response-only scan cannot see.
 *
 * The sink is `innerHTML` in the browser and the source is `location.hash`, which is never
 * sent to the server. Nothing in any response body differs between the vulnerable and the
 * corrected application, so there is nothing for this scanner to observe.
 *
 * This returns `notTestable` rather than a pass. Reporting "no DOM XSS found" from a
 * response-only scan would be a claim the evidence cannot support, and the brief requires
 * tested coverage to be distinguishable from untested areas. A browser-driven scan can
 * reach it; this one cannot, and says so.
 */
export async function checkDomXss(scanner, { baseUrl, path, testId = 'SECA-XSS-D' }) {
  const result = await scanner.request({
    url: at(baseUrl, `${path}`), risk: SECURITY_RISK.PASSIVE, testId,
    as: 'unauthenticated', note: 'fetching the page to record which client-side sinks it contains'
  });
  if (!result.allowed) return { skipped: true, decision: result.decision, findings: [] };

  const sinks = ['innerHTML', 'outerHTML', 'document.write', 'eval(', 'insertAdjacentHTML']
    .filter(sink => (result.responseText ?? '').includes(sink));
  const sources = ['location.hash', 'location.search', 'document.referrer', 'window.name']
    .filter(source => (result.responseText ?? '').includes(source));

  return {
    skipped: false,
    findings: [],
    notTestable: true,
    reason: 'DOM-based XSS cannot be decided from a response body. The source (location.hash) never '
      + 'reaches the server and the sink runs in the browser, so the vulnerable and the corrected '
      + 'application return identical responses. This is recorded as not tested by this scan rather '
      + 'than as no finding.',
    observed: { sinks, sources, status: result.status },
    detail: sinks.length > 0 && sources.length > 0
      ? `The page contains client-side ${word(sinks.length, 'sink')} ${sinks.join(', ')} `
        + `and ${word(sources.length, 'source')} ${sources.join(', ')}, `
        + 'which is grounds for a browser-driven scan of this page, not a finding.'
      : 'No client-side sink and source pair was visible in the response.'
  };
}
