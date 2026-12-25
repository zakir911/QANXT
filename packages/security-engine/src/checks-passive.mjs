/**
 * Passive checks: everything readable from a response the application was already serving.
 *
 * Nothing here sends input the application did not ask for, so every check runs at
 * SECURITY_RISK.PASSIVE and survives the passive profile — which is what makes this the
 * only set that may run against an authorized production environment.
 *
 * The recurring discipline is restraint. A missing header is not automatically a
 * vulnerability, a permissive CORS policy is not automatically dangerous, and a string that
 * looks like an email is not automatically a leak. Each check below decides with context and
 * says which way it decided, including when the answer is "not applicable".
 *
 * Every finding states its confidence from the same three factors the rest of the engine
 * uses, and most passive findings come out Low: one request, one reading, nothing repeated.
 * That is the truthful answer, not a defect to be tuned away. Reading an attribute off a
 * response tells you what that response said; it does not reproduce a behaviour, and the
 * gate is right to treat the two differently.
 */
import { SECURITY_RISK } from './scope-guard.mjs';
import { SeverityFactors, confidenceFrom } from './severity.mjs';
import { at } from './target-url.mjs';
import { authHeaders } from './credentials.mjs';
import { findPersonalData } from './personal-data.mjs';
import { plural } from './plural.mjs';
import { createHash } from 'node:crypto';

/**
 * Headers a browser-facing HTML response should carry, what each one is for, and the weakness
 * each absence actually is.
 *
 * Every one of these reported `CWE-1021`, *Improper Restriction of Rendered UI Layers or
 * Frames*, which is clickjacking and is right for exactly one entry in this list. A missing
 * referrer policy is not clickjacking; neither is an unset content-type-options header, and on
 * the demo bank that produced four findings under one weakness id where there were four
 * different weaknesses. Teams triage by CWE and map it to a compliance control, so one wrong id
 * sends four findings to the wrong owner and reads as one clickjacking problem repeated.
 *
 * `CWE-693`, *Protection Mechanism Failure*, is used where the honest statement is that no
 * protection is configured and nothing narrower is defensible. It is the parent of this whole
 * family and saying so beats claiming a specific weakness the evidence does not establish.
 */
const EXPECTED_HEADERS = [
  { name: 'content-security-policy', purpose: 'limits where scripts may come from',
    cwe: 'CWE-693' },
  { name: 'x-content-type-options', purpose: 'stops content-type sniffing',
    cwe: 'CWE-693' },
  { name: 'x-frame-options', purpose: 'stops the page being framed',
    alternative: 'a frame-ancestors directive in CSP', cwe: 'CWE-1021' },
  { name: 'referrer-policy', purpose: 'limits what is leaked in the Referer header',
    cwe: 'CWE-200' },
  { name: 'strict-transport-security', purpose: 'pins HTTPS', httpsOnly: true,
    cwe: 'CWE-319' },
  { name: 'permissions-policy', purpose: 'limits access to device features', advisory: true,
    cwe: 'CWE-693' }
];

/**
 * Security headers on an HTML response.
 *
 * Returns one finding per genuinely missing header, and reports the rest as present so a
 * coverage report can say what was checked rather than only what failed.
 */
export async function checkSecurityHeaders(scanner, url, testId = 'SECP-HEADERS') {
  const result = await scanner.request({ url, risk: SECURITY_RISK.PASSIVE, testId });
  if (!result.allowed) return { skipped: true, decision: result.decision, findings: [], observations: [] };
  // No answer is not an answer without headers. A refused connection read as one reported
  // "x-content-type-options is not set" about an address nothing was listening on (TSC-041).
  if (!result.status) {
    return { skipped: true, unreachable: true, reason: `${url} did not answer (${result.transportError ?? 'no response'}), so no header can be judged.`, findings: [], observations: [] };
  }

  const headers = result.responseHeaders ?? {};
  const isHtml = (headers['content-type'] ?? '').includes('text/html');
  const isHttps = url.startsWith('https://');

  const findings = [];
  const observations = [];

  for (const expected of EXPECTED_HEADERS) {
    // Not applicable is a real answer and is recorded as one. HSTS on a plain-HTTP lab
    // address is not a finding; reporting it as one is how a report earns distrust.
    if (expected.httpsOnly && !isHttps) {
      observations.push({ header: expected.name, state: 'notApplicable', why: 'the response was not served over HTTPS' });
      continue;
    }
    if (!isHtml && expected.name !== 'x-content-type-options') {
      observations.push({ header: expected.name, state: 'notApplicable', why: 'the response is not an HTML document' });
      continue;
    }

    const value = headers[expected.name];
    if (value) { observations.push({ header: expected.name, state: 'present', value }); continue; }

    // x-frame-options is satisfied by CSP frame-ancestors, and reporting both would be
    // reporting the same gap twice.
    if (expected.alternative && (headers['content-security-policy'] ?? '').includes('frame-ancestors')) {
      observations.push({ header: expected.name, state: 'present', value: expected.alternative });
      continue;
    }

    observations.push({ header: expected.name, state: 'missing' });
    if (expected.advisory) continue;   // reported, never a finding on its own

    findings.push({
      category: 'MissingSecurityHeader',
      title: `${expected.name} is not set`,
      parameter: expected.name,
      endpoint: new URL(url).pathname,
      // What is wrong is the header, not the address. One piece of middleware sets it, so
      // missing on a hundred pages is one fix — and a report that says it a hundred times is
      // a report nobody can read. The address is kept as evidence; the subject is what the
      // finding is about.
      subject: `header:${expected.name}`,
      description: `The response carries no ${expected.name} header, which ${expected.purpose}.`,
      impact: 'A browser applies its own defaults, which are more permissive than an explicit policy.',
      remediation: `Set ${expected.name} on HTML responses.`,
      cwe: expected.cwe, cweConfidence: 'potential',
      owaspWebCategory: 'A05:2021',
      // Deliberately modest. A missing header is not itself exploitable and reaches no data.
      severityFactors: new SeverityFactors('difficult', 'limited', 'none', 'none', 'public'),
      // One request, one reading. The header is either there or it is not, so the evidence
      // admits no second reading — but nothing repeated it and no other signal agrees.
      confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }),
      exchanges: [result]
    });
  }

  return { skipped: false, findings, observations };
}

/**
 * Cookie attributes, judged against what the cookie appears to be for.
 *
 * ## Which response's cookies
 *
 * Given credentials, the ones the authentication response sets, once per way the sign-in form
 * will authenticate. Without them, whatever the page under test happens to set.
 *
 * That distinction is the whole check. A page GET is close to the only request that issues no
 * session cookie, so reading its Set-Cookie headers and reporting no finding said nothing
 * about session cookies while looking exactly like a clean result. The same fault was found
 * and fixed in the sensitive-data check — "anonymously, this check examined whatever an
 * application shows a stranger and reported it clean" — and this one was left behind.
 *
 * A form offering "keep me signed in" authenticates two ways, and the second branch is where
 * a hand-assembled Set-Cookie loses HttpOnly. Each is examined separately and findings name
 * which branch set the cookie, because "the session cookie lacks HttpOnly" and "the session
 * cookie lacks HttpOnly when you tick remember me" are different bugs to go and fix.
 *
 * @param {object} scanner
 * @param {string} url
 * @param {string} [testId]
 * @param {{credentials?: {username: string, password: string}, baseUrl?: string}} [options]
 */
export async function checkCookies(scanner, url, testId = 'SECP-COOKIES', options = {}) {
  const result = await scanner.request({ url, risk: SECURITY_RISK.PASSIVE, testId });
  if (!result.allowed) return { skipped: true, decision: result.decision, findings: [], observations: [] };

  const findings = [];
  const observations = [];

  /** Every response whose cookies are worth judging, and how it was obtained. */
  const sources = [{ label: 'the page under test', control: null, result }];

  const credentials = options.credentials;
  const baseUrl = options.baseUrl ?? url;
  let authenticationExamined = false;

  if (credentials?.username && typeof scanner.signInExchanges === 'function') {
    const { exchanges } = await scanner.signInExchanges(
      baseUrl, credentials.username, credentials.password);
    for (const exchange of exchanges) {
      if (!exchange.result?.allowed) continue;
      authenticationExamined = true;
      sources.push({ label: `signing in ${exchange.label}`, control: exchange.control, result: exchange.result });
    }
  }

  for (const source of sources) {
    judgeCookies(source, url, findings, observations);
  }

  // Nothing to judge is not a clean result. Before this, a check that saw no cookies at all
  // returned exactly what a check that saw well-configured ones returned, and the reader had
  // no way to tell "the session cookie is correct" from "no session cookie was ever seen".
  const sawSession = observations.some(o => o.looksLikeSession);
  if (!sawSession) {
    return {
      skipped: false, findings, observations, inconclusive: true,
      reason: authenticationExamined
        ? 'Not evaluated: signing in was examined and no response set a cookie that looks like a '
          + 'session. The application may carry its session in a header or a token, which this '
          + 'check cannot judge.'
        : credentials?.username
          ? 'Not evaluated: no sign-in form could be found to authenticate against, and the page '
            + 'under test set no session cookie. The cookies worth judging are the ones an '
            + 'authentication response sets, and no authentication response was obtained.'
          : 'Not evaluated: no credentials were supplied, so only the page under test could be '
            + 'read, and it set no session cookie. A session cookie is issued by signing in, '
            + 'which this check was not given the means to do.'
    };
  }

  return { skipped: false, findings, observations };
}

/** Judges one response's Set-Cookie headers, appending to the caller's lists. */
/** The path of an address the engine recorded, or null when it recorded none. */
function pathOf(raw) {
  if (typeof raw !== 'string' || raw === '') return null;
  try { return new URL(raw).pathname; } catch { return null; }
}

/** How long a cookie is kept, in seconds, or null for a cookie that ends with the browser. */
export function cookieLifetimeSeconds(attributes, now = Date.now()) {
  const maxAge = attributes.find(a => a.startsWith('max-age='))?.slice('max-age='.length);
  if (maxAge !== undefined && /^-?\d+$/.test(maxAge.trim())) return Number(maxAge.trim());
  const expires = attributes.find(a => a.startsWith('expires='))?.slice('expires='.length);
  if (expires === undefined) return null;
  const at = Date.parse(expires);
  return Number.isNaN(at) ? null : Math.round((at - now) / 1000);
}

/** The parent domain a cookie is shared with, or null when it stays on the host that set it. */
export function broaderDomain(attributes, host) {
  const raw = attributes.find(a => a.startsWith('domain='))?.slice('domain='.length).trim();
  if (!raw || !host) return null;
  const domain = raw.replace(/^\./, '').toLowerCase();
  const h = host.toLowerCase();
  return domain !== h && h.endsWith(`.${domain}`) ? domain : null;
}

const THIRTY_DAYS = 30 * 24 * 60 * 60;

/**
 * Two faults in where and how long a session cookie lives, which the attribute list above does
 * not ask about.
 *
 * A Domain attribute naming a parent of the host sends the session to every sibling host under
 * it — the marketing site, the status page, whatever a subsidiary runs — so the weakest of them
 * can read it. A Domain equal to the host is harmless, and no Domain at all is the safest form.
 *
 * And a session cookie kept for more than thirty days on the ordinary sign-in outlives any
 * reasonable session: whoever uses the browser next is signed in. Not asked of the "remember me"
 * branch, which exists to persist, and never of a cookie that ends with the browser.
 */
function judgeSessionCookieScope(source, url, name, attributes, findings) {
  const where = (() => { try { return new URL(source.result?.url ?? url); } catch { return null; } })();
  const endpoint = pathOf(source.result?.url) ?? (where ? where.pathname : null);

  const shared = broaderDomain(attributes, where?.hostname);
  if (shared) {
    findings.push({
      category: 'SessionCookieDomainTooBroad',
      title: `Session cookie "${name}" is sent to every host under ${shared}`,
      parameter: name, endpoint,
      subject: `cookie-domain:${name}:${shared}${source.control ? `:${source.control}` : ''}`,
      description: `The cookie "${name}" looks like a session cookie and sets Domain=${shared}, a parent of `
        + `${where.hostname}, which set it. Every other host under ${shared} is sent it. It was set by ${source.label}.`,
      impact: 'Any host under the parent domain, however little it is trusted, receives the session.',
      remediation: `Remove the Domain attribute from "${name}" so it stays on ${where.hostname}.`,
      cwe: 'CWE-1275', cweConfidence: 'likely',
      owaspWebCategory: 'A05:2021',
      severityFactors: new SeverityFactors('difficult', 'serious', 'none', 'credentials', 'public', true),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [source.result]
    });
  }

  const lifetime = cookieLifetimeSeconds(attributes);
  if (!source.control && lifetime !== null && lifetime > THIRTY_DAYS) {
    const days = Math.round(lifetime / 86400);
    findings.push({
      category: 'LongLivedSessionCookie',
      title: `Session cookie "${name}" is kept for ${days} days`,
      parameter: name, endpoint,
      subject: `cookie-lifetime:${name}`,
      description: `The cookie "${name}" looks like a session cookie and, on the ordinary sign-in with no `
        + `"remember me", is kept by the browser for ${days} days. It was set by ${source.label}.`,
      impact: 'Whoever uses the browser next, weeks later, is still signed in.',
      remediation: `Let "${name}" end with the browser, or keep it for hours rather than weeks, and keep long `
        + 'sessions behind an explicit "remember me".',
      cwe: 'CWE-613', cweConfidence: 'likely',
      owaspWebCategory: 'A07:2021',
      severityFactors: new SeverityFactors('difficult', 'limited', 'none', 'credentials', 'public', true),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: false }),
      exchanges: [source.result]
    });
  }
}

function judgeCookies(source, url, findings, observations) {
  const { label, result } = source;
  const setCookies = result.headers?.getSetCookie?.() ?? [];

  for (const raw of setCookies) {
    const [pair] = raw.split(';');
    const name = pair.split('=')[0].trim();
    const attributes = raw.split(';').slice(1).map(a => a.trim().toLowerCase());

    const has = a => attributes.some(x => x === a || x.startsWith(`${a}=`));
    const httpOnly = has('httponly');
    const secure = has('secure');
    const sameSite = attributes.find(a => a.startsWith('samesite='))?.split('=')[1] ?? null;

    // Purpose matters. A session cookie without HttpOnly is a finding; a UI preference
    // cookie without it is how preferences work, and flagging it is noise.
    const looksLikeSession = /sess|auth|token|jwt|sid/i.test(name);

    // The value is never recorded — only its shape, and which response set it.
    observations.push({
      cookie: name, httpOnly, secure, sameSite, looksLikeSession,
      valueLength: pair.split('=')[1]?.length ?? 0, setBy: label
    });

    if (!looksLikeSession) continue;

    judgeSessionCookieScope(source, url, name, attributes, findings);

    const missing = [];
    if (!httpOnly) missing.push('HttpOnly');
    if (!sameSite) missing.push('SameSite');
    // Secure on a plain-HTTP address would prevent the cookie being sent at all, so its
    // absence there is correct rather than careless.
    if (!secure && url.startsWith('https://')) missing.push('Secure');

    if (missing.length === 0) continue;

    findings.push({
      category: 'InsecureCookieAttributes',
      title: source.control
        ? `Session cookie "${name}" is missing ${missing.join(', ')} when "${source.control}" is enabled`
        : `Session cookie "${name}" is missing ${missing.join(', ')}`,
      parameter: name,
      // Addressed where the cookie was issued, not at the page the check was invoked for.
      //
      // The comment below has been right about this since it was written, and `subject` has
      // used it to deduplicate: a cookie's attributes are set where it is issued, once,
      // whatever page the scan happened to observe it on. `endpoint` used the page anyway.
      //
      // This check runs once per page target and the session cookie comes from the sign-in
      // exchange, so the address was whichever page came up first. Measured across four
      // consecutive runs of one unchanged application, the identical finding was filed at
      // `/`, `/payments/transfer`, `/api/statements/stm-2001-11/download` and
      // `/password-reset`. The fact was found every time. A reader sent to `/password-reset`
      // to understand a session cookie finds nothing there to understand, and anything
      // tracking findings by address sees four different ones.
      //
      // Defect 125 is the same shape: a finding filed against the surface item its check was
      // invoked for, while its requests went to the application's own sign-in.
      endpoint: pathOf(source.result?.url) ?? new URL(url).pathname,
      subject: `cookie:${name}:${missing.join(',')}${source.control ? `:${source.control}` : ''}`,
      description: `The cookie "${name}" looks like a session cookie and does not set `
        + `${missing.join(', ')}. It was set by ${label}.`
        + (source.control
          ? ` The same cookie set by signing in the form's default way is judged separately, so `
            + `this is a fault in the "${source.control}" branch specifically.`
          : ''),
      impact: missing.includes('HttpOnly')
        ? 'Script running in the page can read the session cookie.'
        : 'The cookie is sent on cross-site requests.',
      remediation: `Set ${missing.join(', ')} on "${name}".`,
      cwe: 'CWE-1004', cweConfidence: 'confirmed',
      owaspWebCategory: 'A05:2021',
      // requiresUnusualConditions: reading a cookie that lacks HttpOnly needs script running
      // in the page, which means an XSS the attacker does not yet have. The consequence is
      // serious and the path to it is not one they control, and the model has a factor for
      // exactly that rather than a thumb on the scale.
      severityFactors: new SeverityFactors('difficult', 'serious', 'none', 'credentials', 'public', true),
      // Two signals: the attribute is absent from the Set-Cookie line, and the cookie's name
      // independently says it is a session cookie rather than a preference. The second is what
      // makes the first a finding, and it came from somewhere else in the same response.
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [result]
    });
  }
}

/**
 * CORS. Only the genuinely dangerous combination is a finding.
 *
 * The brief says not to classify every permissive policy as a vulnerability, and the line is
 * credentials: reflecting an arbitrary origin is how a public API works, and reflecting one
 * *while allowing credentials* is how another site reads a signed-in user's data.
 */
export async function checkCors(scanner, url, testId = 'SECP-CORS') {
  const probeOrigin = 'https://qanxt-security-probe.invalid';
  const result = await scanner.request({
    url, risk: SECURITY_RISK.PASSIVE, testId, headers: { origin: probeOrigin }
  });
  if (!result.allowed) return { skipped: true, decision: result.decision, findings: [], observations: [] };

  const read = (response, origin) => {
    const allowOrigin = response.responseHeaders?.['access-control-allow-origin'] ?? null;
    const allowCredentials = (response.responseHeaders?.['access-control-allow-credentials'] ?? '').toLowerCase() === 'true';
    return { origin, allowOrigin, allowCredentials, reflected: allowOrigin === origin, wildcard: allowOrigin === '*' };
  };
  const first = read(result, probeOrigin);
  const observations = [{ ...first, probeOrigin, reflectsArbitrary: first.reflected }];
  const finding = (seen, response, how) => ({
    category: 'DangerousCorsPolicy',
    subject: `cors:${how.kind}`,
    title: how.title,
    endpoint: new URL(url).pathname,
    description: `The response reflected the origin ${seen.origin} in Access-Control-Allow-Origin and set `
      + `Access-Control-Allow-Credentials: true. ${how.why}`,
    impact: 'Another origin can read authenticated responses from this endpoint.',
    remediation: how.remediation,
    cwe: 'CWE-942', cweConfidence: 'confirmed',
    owaspWebCategory: 'A05:2021',
    severityFactors: new SeverityFactors('straightforward', 'serious', 'none', 'personalData', 'public'),
    // Two headers had to agree, and the origin reflected back is one the application could
    // not have had on any allowlist. Neither alone would be reported.
    confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
    exchanges: [response]
  });

  if (first.reflected && first.allowCredentials) {
    return { skipped: false, observations, findings: [finding(first, result, {
      kind: 'any', title: 'Any origin is reflected while credentials are allowed',
      why: 'Together these let any site read this response using a signed-in visitor\'s credentials.',
      remediation: 'Reflect only origins from an allowlist, or drop credentials support.' })] };
  }
  // Reflecting an arbitrary origin without credentials is how a public API works, and an
  // application that answers no CORS at all has no allowlist to get wrong. Only an application
  // that answered the arbitrary origin with something other than it — an allowlist at work — is
  // asked how that allowlist decides.
  if (first.reflected || first.allowOrigin === null && !first.allowCredentials) {
    return { skipped: false, findings: [], observations };
  }

  // The origins a sloppy allowlist lets through, each of which no allowlist should contain:
  //   null — sent by a sandboxed frame, a local file and some redirects, so anyone can send it;
  //   the host with a suffix — a "starts with" match on the application's own name;
  //   the host with a prefix — an "ends with" match without the dot.
  const host = new URL(url).hostname;
  const variants = [
    { origin: 'null', kind: 'null', title: 'The origin "null" is trusted while credentials are allowed',
      why: 'Any page can send that origin from a sandboxed frame, so any site can read this response '
        + 'with a signed-in visitor\'s credentials.',
      remediation: 'Never allow the origin "null"; list the real origins that need access.' },
    { origin: `https://${host}.qanxt-probe.invalid`, kind: 'suffix',
      title: 'An origin that only starts with the application\'s name is trusted while credentials are allowed',
      why: `The allowlist accepts any origin beginning with ${host}, so a site registered as `
        + `${host}.anything-else can read this response with a signed-in visitor\'s credentials.`,
      remediation: 'Compare the whole origin against an exact list, not its beginning.' },
    { origin: `https://qanxtprobe${host}`, kind: 'prefix',
      title: 'An origin that only ends with the application\'s name is trusted while credentials are allowed',
      why: `The allowlist accepts any origin ending with ${host}, so a site registered as `
        + `something${host} can read this response with a signed-in visitor\'s credentials.`,
      remediation: 'Compare the whole origin against an exact list, or require the dot before a parent domain.' }
  ];
  const findings = [];
  for (const variant of variants) {
    const response = await scanner.request({
      url, risk: SECURITY_RISK.PASSIVE, testId: `${testId}:${variant.kind}`, headers: { origin: variant.origin },
      note: 'an origin a loose allowlist would accept and an exact one would not'
    });
    if (!response.allowed) continue;
    const seen = read(response, variant.origin);
    observations.push(seen);
    if (seen.reflected && seen.allowCredentials) findings.push(finding(seen, response, variant));
  }
  return { skipped: false, findings, observations };
}

/**
 * A stack frame, in the runtimes applications are written in.
 *
 * Exported so the test can hold the real pattern rather than a copy of it: the defect
 * this replaces was a pattern that only knew .NET, and a test that declared its own would
 * not have caught it.
 *
 * Each alternative is anchored on something only a frame has — a path with a line and a
 * column, a file in parentheses with a line, the Traceback header — so prose containing
 * the word "at" does not match.
 */
/**
 * The frame separator.
 *
 * A stack trace printed as text begins each frame on a new line. A stack trace disclosed
 * in a JSON body does not: `JSON.stringify` writes the newline as the two characters
 * backslash and n, so a pattern that insists on a real newline cannot see it. Measured on
 * this project's own token-api target, whose 500 body is
 * `{"error":"...","stack":"Error: ...\n    at Server.<anonymous> (file:///...)"}` — the
 * planted defect was there, the check fired, and the stack-trace half of it matched
 * nothing. A JSON API is where this leak matters most and was the one shape it missed.
 */
const FRAME_BREAK = String.raw`(?:\n|\\n|^)`;
/**
 * The path in a frame.
 *
 * Node reports an ES-module frame as a `file://` URL, so a path pattern that allows only a
 * Windows drive letter before the path drops every ESM frame — which is every frame of a
 * modern Node service.
 */
const FRAME_PATH = String.raw`(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[A-Za-z]:)?[\w./\\-]+`;

export const STACK_TRACE_PATTERN = new RegExp([
      // .NET: at Namespace.Method(args) in /path/File.cs:line 42
      String.raw`\bat [A-Z][A-Za-z0-9.]+\.[A-Za-z0-9]+\(.*\) in .*:line \d+`,
      // Node and V8: at fn (/path/file.js:42:17), at /path/file.js:42:17, at async fn (…),
      // at Server.<anonymous> (file:///path/server.js:127:21)
      `${FRAME_BREAK}` + String.raw`\s*at (?:async )?(?:[\w$.<>\[\] ]+ )?\(?` + FRAME_PATH
        + String.raw`\.(?:js|mjs|cjs|ts|tsx|jsx):\d+:\d+\)?`,
      // Node internals, which appear even when the application's own frames are stripped
      `${FRAME_BREAK}` + String.raw`\s*at [\w$.]+ \(node:[\w/]+:\d+:\d+\)`,
      // Java and Kotlin: at com.acme.Orders.read(Orders.java:42)
      String.raw`\bat [a-z][\w.$]+\.[\w$]+\([\w$]+\.(?:java|kt):\d+\)`,
      // Python
      String.raw`Traceback \(most recent call last\)`,
      `${FRAME_BREAK}` + String.raw`\s*File "[^"]+", line \d+, in `,
      // PHP: #0 /path/file.php(42): handler()
      `${FRAME_BREAK}` + String.raw`#\d+ [\w./\\-]+\.php\(\d+\)`,
      // Ruby: /path/file.rb:42:in `method'
      '[\\w./-]+\\.rb:\\d+:in [`\']'
].join('|'));

/** Patterns that are worth looking at, with the reason attached rather than implied. */
const SENSITIVE_PATTERNS = [
  { name: 'bcrypt password hash', pattern: /\$2[aby]\$\d{2}\$[A-Za-z0-9./]{20,}/, cwe: 'CWE-522', data: 'credentials' },
  { name: 'API key', pattern: /\bsk_[A-Za-z0-9_]{12,}\b/, cwe: 'CWE-798', data: 'credentials' },
  { name: 'JWT', pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/, cwe: 'CWE-522', data: 'credentials' },
  { name: 'private key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, cwe: 'CWE-321', data: 'credentials' },
  { name: 'connection string with credentials', pattern: /\b[a-z]+:\/\/[^\s:@/]+:[^\s:@/]+@/, cwe: 'CWE-522', data: 'credentials' },
  // Formats issued by one provider each, distinctive enough that nothing else is spelled so.
  { name: 'AWS access key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, cwe: 'CWE-798', data: 'credentials' },
  { name: 'GitHub token', pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/, cwe: 'CWE-798', data: 'credentials' },
  { name: 'Slack token', pattern: /\bxox[abposr]-[0-9A-Za-z]{8,}-[0-9A-Za-z-]{8,}/, cwe: 'CWE-798', data: 'credentials' },
  // A stack trace is its own finding class, not a generic sensitive value. It has its own
  // CWE, its own remediation and its own audience, and folding it into
  // SensitiveDataExposure meant a report could not tell "this endpoint returns a password
  // hash" from "this endpoint returns a stack trace".
  // One runtime's format is not the pattern. This matched ".NET only": `at Ns.Method(...)
  // in file:line 42`. A Node application answers with `at handler (/srv/app.js:42:17)`, a
  // Java one with `at com.acme.Orders.read(Orders.java:42)`, Python prints a Traceback,
  // PHP a numbered frame list, Ruby a path with `:in`. Measured: an order API that returns
  // a Node stack with absolute paths to an unparseable id, and the same leak in a freight
  // application's API, both invisible to this check while it knew one spelling.
  //
  // Each alternative is anchored on something only a stack frame has — a path with a line
  // and a column, a file in parentheses with a line, the Traceback header — so prose that
  // happens to contain the word "at" does not match.
  { name: 'stack trace', cwe: 'CWE-209',
    pattern: STACK_TRACE_PATTERN,    data: 'nonSensitive', category: 'VerboseErrorDisclosure',
    title: 'A stack trace is returned to the caller',
    impact: 'Source paths, framework versions and host names are disclosed, which tells an attacker '
      + 'what the application is built from before they try anything against it.',
    remediation: 'Return a correlation id and log the detail server-side.' }
];

/** Values that match a pattern but are not leaks. The brief names these explicitly. */
const KNOWN_BENIGN = [
  /example\.com/i, /example\.org/i, /\.invalid\b/i, /\.test\b/i,
  /your-api-key/i, /<redacted>/i, /\*{4,}/,
  // AWS's own documentation key, AKIAIOSFODNN7EXAMPLE, and every copy of it.
  /EXAMPLE$/
];

/**
 * What is looked for in the application's own scripts, which is a stricter list than the page's.
 *
 * A bundle is mostly library code, and libraries carry the shapes of secrets as constants: a PEM
 * parser holds the bare "BEGIN PRIVATE KEY" header, a URL library documents
 * `http://user:pass@host`, a public client key such as a Supabase anonymous key is a JWT by
 * design, and an identifier can begin `sk_`. So only formats nothing but a real secret is spelled
 * as, and a private key only with a key body after its header.
 */
export const SCRIPT_SECRET_PATTERNS = [
  { name: 'AWS access key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, cwe: 'CWE-798' },
  { name: 'GitHub token', pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/, cwe: 'CWE-798' },
  { name: 'Slack token', pattern: /\bxox[abposr]-[0-9A-Za-z]{8,}-[0-9A-Za-z-]{8,}/, cwe: 'CWE-798' },
  { name: 'Stripe secret key', pattern: /\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b/, cwe: 'CWE-798' },
  { name: 'private key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:\\n|\s)*[A-Za-z0-9+/=]{64,}/, cwe: 'CWE-321' }
];

const MAX_SCRIPTS_PER_PAGE = 5;

/**
 * What a developer leaves in an HTML comment that should not reach the browser (WSTG-INFO-05).
 *
 * Provider-issued formats are found anywhere in the page by the patterns above, comments
 * included. What those cannot see is the plain note: `<!-- admin password: Summer2024 -->`, or
 * the address of an internal host. Both are read only inside a comment, where nothing the
 * application renders can put them, and a value that is a placeholder is not a credential.
 */
const COMMENT_CREDENTIAL = /\b(pass(?:word|wd)?|pwd|secret|api[_ -]?key|access[_ -]?token|credentials?)\b\s*(?:is\s*|[:=]\s*)["']?([^\s"'<>]{4,})/i;
const COMMENT_PLACEHOLDER = /[{}<>*$%]|^(?:x{3,}|\.{3,}|your[\w-]*|example[\w-]*|redacted|null|undefined|none|true|false|required|optional|here|string|value|hidden|field|reset|forgot\w*)$/i;
const PRIVATE_ADDRESS = /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/;

export function htmlCommentLeaks(html) {
  const leaks = [];
  for (const m of String(html ?? '').matchAll(/<!--([\s\S]*?)-->/g)) {
    const comment = m[1];
    // Conditional comments are markup for old browsers, not notes.
    if (/^\s*\[if\b/i.test(comment)) continue;
    const credential = COMMENT_CREDENTIAL.exec(comment);
    if (credential && !COMMENT_PLACEHOLDER.test(credential[2])) {
      leaks.push({ kind: 'credential', label: credential[1].toLowerCase(),
        fingerprint: createHash('sha256').update(credential[2]).digest('hex').slice(0, 12) });
    }
    const address = PRIVATE_ADDRESS.exec(comment);
    if (address) {
      leaks.push({ kind: 'internal address',
        fingerprint: createHash('sha256').update(address[0]).digest('hex').slice(0, 12) });
    }
  }
  const seen = new Set();
  return leaks.filter(l => !seen.has(l.kind + l.fingerprint) && seen.add(l.kind + l.fingerprint));
}

/** The page's own scripts: same host, by `src`, in the order the page loads them. */
export function sameSiteScripts(html, pageUrl) {
  let page;
  try { page = new URL(pageUrl); } catch { return []; }
  const found = [];
  for (const m of String(html ?? '').matchAll(/<script\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)/gi)) {
    let address;
    try { address = new URL(m[1], page); } catch { continue; }
    if (address.host !== page.host || !/^https?:$/.test(address.protocol)) continue;
    const key = address.origin + address.pathname;
    if (!found.includes(key)) found.push(key);
  }
  return found.slice(0, MAX_SCRIPTS_PER_PAGE);
}

/**
 * Sensitive data in a response.
 *
 * Pattern detection plus context: a match inside documentation-shaped text, or one that is
 * itself a placeholder, is recorded and not reported. The point is precision — a detector
 * that flags `example@example.com` teaches its readers to skim.
 */
/** DEP-008: values only QA NXT's own tests type, found in a page's text. */
export function testDataMarkers(text) {
  const kinds = [
    { kind: 'marker', label: 'a QANXT- marker', pattern: /\bQANXT-[0-9a-f]{8}\b/gi },
    { kind: 'synthesised', label: 'a "QA NXT test" value', pattern: /\bQA NXT test(?: value)?\b/g }
  ];
  return kinds.flatMap(({ kind, label, pattern }) => {
    const found = [...String(text ?? '').matchAll(pattern)].map(m => m[0]);
    return found.length === 0 ? [] : [{ kind, label, count: found.length, sample: found[0] }];
  });
}

export async function checkSensitiveData(scanner, url, testId = 'SECP-SENSITIVE', options = {}) {
  const result = await scanner.request({
    url, risk: SECURITY_RISK.PASSIVE, testId, headers: options.headers ?? {}
  });
  if (!result.allowed) return { skipped: true, decision: result.decision, findings: [], observations: [] };

  const text = result.responseText ?? '';
  const findings = [];
  const observations = [];

  for (const candidate of SENSITIVE_PATTERNS) {
    const match = candidate.pattern.exec(text);
    if (!match) continue;

    const benign = KNOWN_BENIGN.some(p => p.test(match[0]));
    observations.push({ pattern: candidate.name, matched: true, benign });
    if (benign) continue;

    findings.push({
      category: candidate.category ?? 'SensitiveDataExposure',
      title: candidate.title ?? `A ${candidate.name} appears in the response`,
      endpoint: new URL(url).pathname,
      description: `The response body contains something matching a ${candidate.name}. `
        + 'The value itself is not reproduced here or in the evidence.',
      impact: candidate.impact ?? (candidate.data === 'credentials'
        ? 'A credential returned to a client can be replayed by anyone who sees the response.'
        : 'Internal implementation detail is disclosed to a caller.'),
      remediation: candidate.remediation
        ?? 'Remove the value from the response, or replace it with a reference.',
      cwe: candidate.cwe, cweConfidence: 'confirmed',
      owaspWebCategory: candidate.data === 'credentials' ? 'A02:2021' : 'A05:2021',
      owaspApiCategory: 'API3:2023',
      severityFactors: candidate.data === 'credentials'
        ? new SeverityFactors('trivial', 'severe', 'authenticatedUser', 'credentials', 'authenticatedUsers')
        : new SeverityFactors('straightforward', 'limited', 'none', 'nonSensitive', 'public'),
      // A pattern match is one indicator, and the brief is explicit that a string which looks
      // like a secret is not a secret. Low is the honest label for it however alarming the
      // category reads, and the gate treats a new Low-confidence finding accordingly.
      confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: false }),
      exchanges: [result]
    });
  }

  // Personal data, which the patterns above do not cover and which no amount of credential
  // detection substitutes for. A permit register printing every applicant's national
  // insurance number in full to every signed-in user was clean by the credential rules.
  //
  // Reported at a confidence the other patterns are not given, because each of these was
  // arithmetically checked rather than merely matched: Luhn for a card number, mod-97 for
  // an IBAN, the issued ranges for the two national identifiers. A sixteen-digit invoice
  // reference is not a card number and the check knows it.
  for (const personal of findPersonalData(text)) {
    observations.push({ pattern: personal.kind, matched: true, benign: false, count: personal.count });
    findings.push({
      category: 'PersonalDataExposure',
      title: personal.distinct > 1
        ? `${personal.distinct} ${personal.kind}s appear in one response`
        : `A ${personal.kind} appears in the response`,
      endpoint: new URL(url).pathname,
      description: `The response body carries ${personal.distinct} distinct ${personal.kind}(s) `
        + `(${plural(personal.count, 'occurrence')}), recognised by its own check digits or issuing rules `
        + `rather than by shape alone. A sample is shown masked as ${personal.sample}; the values `
        + 'are not reproduced here or in the evidence.',
      impact: personal.distinct > 1
        ? 'A response carrying many people\'s identifiers is a bulk disclosure: one request takes '
          + 'the lot, and anyone who can reach the page can repeat it.'
        : 'A national or financial identifier read from a page can be used to impersonate its '
          + 'owner to a third party that treats it as proof of identity.',
      remediation: 'Remove the identifier from the response, show only the last few characters, '
        + 'or return it solely to the person it belongs to.',
      cwe: personal.cwe, cweConfidence: 'confirmed',
      // A01, Broken Access Control, which is where OWASP's own 2021 mapping files both
      // CWE-200 and CWE-359. A02 is Cryptographic Failures, and was here because the card
      // number was once filed as missing encryption; nothing in this check is about either.
      owaspWebCategory: 'A01:2021', owaspApiCategory: 'API3:2023',
      // How many people's data is in one response changes the impact, not the exposure:
      // the page is reachable by the same callers either way.
      severityFactors: new SeverityFactors(
        'trivial',
        personal.distinct > 1 ? 'severe' : 'serious',
        'authenticatedUser', 'personalData', 'authenticatedUsers'),
      // Unambiguous, because the value satisfies the issuer's own check. Not corroborated:
      // whether this reader was entitled to see it is a question this check cannot answer.
      confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }),
      exchanges: [result]
    });
  }

  // Notes left in the page's comments. One fact per value, whichever page carried it, because a
  // comment in a shared layout is on every page.
  for (const leak of htmlCommentLeaks(text)) {
    observations.push({ pattern: `comment ${leak.kind}`, matched: true, benign: false });
    const credential = leak.kind === 'credential';
    findings.push({
      category: 'InformationInComment',
      subject: `comment:${leak.kind}:${leak.fingerprint}`,
      title: credential ? `A ${leak.label} is written in an HTML comment`
        : 'An internal network address is written in an HTML comment',
      endpoint: new URL(url).pathname,
      description: credential
        ? `The page carries an HTML comment that gives a value for "${leak.label}". Comments are sent to every `
          + 'visitor and shown by any browser\'s view-source. The value itself is not reproduced here or in the evidence.'
        : 'The page carries an HTML comment naming a private network address, which describes the '
          + 'network behind the application to anyone who reads the source.',
      impact: credential
        ? 'A credential in a comment belongs to everyone who loads the page.'
        : 'An attacker learns where internal services live before trying to reach them.',
      remediation: credential
        ? 'Revoke or change the credential, and strip comments from markup in the build.'
        : 'Strip comments from markup in the build.',
      cwe: 'CWE-615', cweConfidence: 'confirmed',
      owaspWebCategory: 'A05:2021', owaspApiCategory: 'API8:2023',
      severityFactors: credential
        ? new SeverityFactors('trivial', 'severe', 'none', 'credentials', 'public')
        : new SeverityFactors('straightforward', 'minimal', 'none', 'nonSensitive', 'public'),
      // One reading of one page, and whether the value still works is not something this check
      // can know: Low, as for every pattern match.
      confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: false }),
      exchanges: [result]
    });
  }

  // DEP-008: the tool's own test data on a production page. The markers are values only QA NXT
  // types: "QANXT-" with an eight-character hash, and the synthesiser's "QA NXT test" values. On a
  // test environment they are expected, so they are looked for only when the scan says this is
  // production, where finding one means a record from testing reached real users. One fact per
  // kind of marker, whichever page showed it: a record listed everywhere is one leftover.
  if (scanner.context?.isProductionEnvironment) {
    for (const marker of testDataMarkers(text)) {
      observations.push({ pattern: `test data ${marker.kind}`, matched: true, benign: false });
      findings.push({
        category: 'TestDataInProduction',
        subject: `test-data:${marker.kind}`,
        title: 'Test data from QA NXT appears on a production page',
        endpoint: new URL(url).pathname,
        description: `The page shows ${marker.count === 1 ? 'a value' : `${marker.count} values`} that only QA NXT's own `
          + `tests enter (${marker.label}, e.g. "${marker.sample}"). It is on an environment marked as production, so `
          + 'a record made during testing reached the live system, or the environment was tested as if it were not live.',
        impact: 'Real users see records nobody meant them to, and figures that include them (totals, counts, '
          + 'reports) are wrong by that much.',
        remediation: 'Find and remove the records carrying the marker, and check why a test run wrote to production: '
          + 'an environment\'s base address pointing at production is the usual cause.',
        cwe: 'CWE-1188', cweConfidence: 'likely',
        owaspWebCategory: 'A05:2021', owaspApiCategory: 'API8:2023',
        severityFactors: new SeverityFactors('straightforward', 'limited', 'none', 'nonSensitive', 'public'),
        // The marker is the tool's own, so the match is not a coincidence of shape.
        confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }),
        exchanges: [result]
      });
    }
  }

  // The page's own scripts, which is where a key put in front-end code ends up: a page can be
  // clean while the bundle it loads carries a cloud credential to every visitor. Read only when
  // the page itself is HTML, and each secret is one fact per script, whichever page loaded it.
  if (result.status === 200 && /<script/i.test(text)) {
    for (const script of sameSiteScripts(text, url)) {
      const loaded = await scanner.request({
        url: script, risk: SECURITY_RISK.PASSIVE, testId: `${testId}:script`, headers: options.headers ?? {},
        note: 'a script this page loads, read for credentials written into front-end code'
      });
      if (!loaded.allowed || loaded.status !== 200) {
        observations.push({ script, read: false, status: loaded.allowed ? loaded.status : null });
        continue;
      }
      const source = loaded.responseText ?? '';
      // A server answering every address with its HTML shell answers a script address with it
      // too, and that is the page again, not a script.
      if (/^\s*<(?:!doctype|html)/i.test(source)) { observations.push({ script, read: false, html: true }); continue; }
      const path = new URL(script).pathname;
      observations.push({ script: path, read: true, bytes: source.length });
      for (const candidate of SCRIPT_SECRET_PATTERNS) {
        const match = candidate.pattern.exec(source);
        if (!match) continue;
        const benign = KNOWN_BENIGN.some(p => p.test(match[0]));
        observations.push({ script: path, pattern: candidate.name, matched: true, benign });
        if (benign) continue;
        findings.push({
          category: 'HardcodedCredential',
          subject: `script-secret:${candidate.name}:${path}`,
          title: `A ${candidate.name} is written into a script the application serves`,
          endpoint: path,
          description: `${path}, loaded by ${new URL(url).pathname}, contains something matching a `
            + `${candidate.name}. Everyone who loads the page downloads it. The value itself is not `
            + 'reproduced here or in the evidence.',
          impact: 'A credential shipped to the browser belongs to every visitor, and to anyone who '
            + 'downloads the script directly.',
          remediation: 'Revoke the credential now, then keep it on the server and have the front end call '
            + 'the server instead.',
          cwe: candidate.cwe, cweConfidence: 'confirmed',
          owaspWebCategory: 'A02:2021', owaspApiCategory: 'API8:2023',
          severityFactors: new SeverityFactors('trivial', 'severe', 'none', 'credentials', 'public'),
          // The format is the provider's own and is unambiguous; whether the key is still live is
          // a question only the provider can answer, so it is not corroborated.
          confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }),
          exchanges: [loaded]
        });
      }
    }
  }

  return { skipped: false, findings, observations };
}

/**
 * Whether a response is the artefact the probe claims to have found.
 *
 * `status === 200` was the whole test, and the check's own comment admitted what that costs:
 * "an application answering 200 with its index page for every unknown path would satisfy it".
 * That application is every single-page application in the world. Measured against the
 * `clinic-spa` lab target, which answers 200 with the same 244-byte shell to `/.env`, `/debug`,
 * `/files`, `/app.js.map` — and to a path that has never existed:
 *
 *   CWE-489 /debug       A debug endpoint is reachable
 *   CWE-548 /files       A directory listing is served
 *   CWE-540 /app.js.map  A JavaScript source map is served
 *   CWE-538 /.env        An environment file is reachable   <- impact: credentials
 *
 * Four findings, four false, and the last one tells a team their credentials are on the
 * internet. So each probe now has to look like the thing it names, and a `.env` that is
 * actually a JavaScript bundle is not a `.env`.
 */
const DIRECTORY_LISTING = /index of |<title>\s*directory listing|\[to parent directory\]/i;
const SQL_DUMP = body => {
  const text = String(body ?? '');
  return /\bCREATE TABLE\b/i.test(text) && /\bINSERT INTO\b/i.test(text);
};

const LOOKS_LIKE = {
  // KEY=value lines, which is the whole format. Comments and blanks are allowed around them.
  '/.env': body => {
    const lines = String(body ?? '').split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => line !== '' && !line.startsWith('#'));
    return lines.length > 0 && lines.every(line => /^[A-Za-z_][A-Za-z0-9_.]*\s*=/.test(line));
  },
  // A source map is JSON carrying the two fields the format requires.
  '/app.js.map': body => {
    try {
      const map = typeof body === 'string' ? JSON.parse(body) : body;
      return map !== null && typeof map === 'object'
        && 'version' in map && Array.isArray(map.sources);
    } catch { return false; }
  },
  // A server's own index-of page says so, in every server that serves one.
  '/files': body => DIRECTORY_LISTING.test(String(body ?? '')),
  '/uploads/': body => DIRECTORY_LISTING.test(String(body ?? '')),
  '/backup/': body => DIRECTORY_LISTING.test(String(body ?? '')),
  // A repository's HEAD is one line: a ref, or a detached commit.
  '/.git/HEAD': body => /^(ref: refs\/[\w./-]+|[0-9a-f]{40})\s*$/.test(String(body ?? '')),
  // A database dump declares its own tables. Both statements, so a page that merely mentions
  // SQL — documentation, a blog post about migrations — does not read as one.
  '/backup.sql': body => SQL_DUMP(body),
  '/dump.sql': body => SQL_DUMP(body),
  '/phpinfo.php': body => /<title>phpinfo\(\)<\/title>|<h1 class="p">PHP Version \d/i.test(String(body ?? '')),
  '/server-status': body => /<title>Apache Status<\/title>|Apache Server Status for|Server uptime:/i.test(String(body ?? '')),
  // Spring Boot's environment endpoint: JSON whose property sources are listed by name.
  '/actuator/env': body => {
    try {
      const json = typeof body === 'string' ? JSON.parse(body) : body;
      return json !== null && typeof json === 'object' && Array.isArray(json.propertySources);
    } catch { return false; }
  },
  // A Finder metadata file starts with its own magic: four bytes, then "Bud1".
  '/.DS_Store': body => /^\x00\x00\x00\x01Bud1/.test(String(body ?? '')),
  // Cross-domain policies are only a finding when they trust every domain: a policy naming the
  // application's partners is what the file is for.
  '/crossdomain.xml': body => /<cross-domain-policy[\s>]/i.test(String(body ?? ''))
    && /<allow-access-from\b[^>]*\bdomain\s*=\s*["']\*["']/i.test(String(body ?? '')),
  '/clientaccesspolicy.xml': body => /<access-policy[\s>]/i.test(String(body ?? ''))
    && /<domain\b[^>]*\buri\s*=\s*["']\*["']/i.test(String(body ?? '')),
  // Administration consoles and the samples servers ship with. Each is recognised by the page
  // the product itself draws, never by the status, so a shell answering every address is silent.
  '/phpmyadmin/': body => /<title>[^<]*phpMyAdmin/i.test(String(body ?? '')),
  '/adminer.php': body => /<title>[^<]*Adminer<\/title>|id=["']?adminer|class=["']?adminer/i.test(String(body ?? '')),
  '/console': body => /<title>H2 Console<\/title>|H2 Console/.test(String(body ?? '')) && /jdbc:/i.test(String(body ?? '')),
  '/jmx-console/': body => /JMX Agent View|<title>JBoss JMX/i.test(String(body ?? '')),
  '/manager/html': body => /Tomcat Web Application Manager/i.test(String(body ?? '')),
  '/_profiler/': body => /Symfony Profiler/i.test(String(body ?? '')),
  '/elmah.axd': body => /Error Log for|<title>Error log/i.test(String(body ?? '')) && /ELMAH/i.test(String(body ?? '')),
  '/trace.axd': body => /<title>Application Trace<\/title>|Application Trace/i.test(String(body ?? '')) && /Requests to this Application/i.test(String(body ?? '')),
  '/actuator': body => {
    try {
      const json = typeof body === 'string' ? JSON.parse(body) : body;
      return json !== null && typeof json === 'object' && json._links !== undefined
        && ['env', 'heapdump', 'threaddump', 'configprops', 'beans'].some(name => name in json._links);
    } catch { return false; }
  },
  '/examples/': body => /Apache Tomcat Examples/i.test(String(body ?? '')),
  '/wp-admin/install.php': body => /WordPress[^<]*Installation|wp-install|id=["']?setup/i.test(String(body ?? '')) && /WordPress/i.test(String(body ?? '')),
  '/solr/': body => /<title>Solr Admin<\/title>|Solr Admin/i.test(String(body ?? '')),
  '/graphiql': body => /<title>GraphiQL<\/title>|graphiql\.min\.(js|css)/i.test(String(body ?? '')),
  '/web.config': body => /<configuration[\s>]/.test(String(body ?? '')) && /<system\.web(Server)?[\s>]|<appSettings[\s>]|<connectionStrings[\s>]/.test(String(body ?? ''))
};

/**
 * What a path named in robots.txt is judged as. Being listed there is not a finding — robots.txt
 * is public by design and most entries are ordinary pages — so a listed path is fetched and held
 * to the same content tests as the probes: a directory listing, a database dump, an environment
 * file, a repository's HEAD. Only those make it a finding.
 */
const DISALLOWED_PATH_ARTEFACTS = [
  { test: LOOKS_LIKE['/files'], category: 'DirectoryListing', cwe: 'CWE-548', title: 'A directory listing is served',
    factors: () => new SeverityFactors('straightforward', 'limited', 'none', 'nonSensitive', 'public') },
  { test: LOOKS_LIKE['/backup.sql'], category: 'DatabaseDumpExposed', cwe: 'CWE-530', title: 'A database dump is served',
    factors: () => new SeverityFactors('trivial', 'severe', 'none', 'personalData', 'public') },
  { test: LOOKS_LIKE['/.env'], category: 'ConfigurationFileExposed', cwe: 'CWE-538', title: 'An environment file is reachable',
    factors: () => new SeverityFactors('trivial', 'severe', 'none', 'credentials', 'public') },
  { test: LOOKS_LIKE['/.git/HEAD'], category: 'SourceRepositoryExposed', cwe: 'CWE-527', title: 'The application\'s source repository is served',
    factors: () => new SeverityFactors('straightforward', 'severe', 'none', 'credentials', 'public') }
];
const MAX_DISALLOWED_PATHS = 10;

/** The literal paths a robots.txt disallows: no wildcards, no empty rules, no duplicates. */
export function disallowedPaths(text) {
  const paths = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /^\s*disallow\s*:\s*(\S+)/i.exec(line);
    if (!m) continue;
    const path = m[1].replace(/#.*$/, '');
    if (!path.startsWith('/') || path === '/' || /[*$?]/.test(path)) continue;
    if (!paths.includes(path)) paths.push(path);
  }
  return paths.slice(0, MAX_DISALLOWED_PATHS);
}

/** Endpoints that should not be reachable, probed one at a time and only by GET. */
export async function checkMisconfiguration(scanner, baseUrl, testId = 'SECP-MISCONFIG') {
  // Each probe carries its own factors. They were briefly shared, which made an exposed
  // source map score the same as an exposed .env — and a model that cannot tell those
  // apart is not a model, it is a constant.
  const probes = [
    { path: '/debug', category: 'DebugEndpointExposed', cwe: 'CWE-489',
      title: 'A debug endpoint is reachable',
      factors: () => new SeverityFactors('straightforward', 'serious', 'none', 'credentials', 'public') },
    { path: '/files', category: 'DirectoryListing', cwe: 'CWE-548',
      title: 'A directory listing is served',
      factors: () => new SeverityFactors('straightforward', 'limited', 'none', 'nonSensitive', 'public') },
    { path: '/app.js.map', category: 'SourceMapExposed', cwe: 'CWE-540',
      title: 'A JavaScript source map is served',
      factors: () => new SeverityFactors('difficult', 'minimal', 'none', 'nonSensitive', 'public') },
    { path: '/.env', category: 'ConfigurationFileExposed', cwe: 'CWE-538',
      title: 'An environment file is reachable',
      factors: () => new SeverityFactors('trivial', 'severe', 'none', 'credentials', 'public') },
    // The ones a person testing by hand tries first. Every one is decided on its content, so a
    // single-page application answering 200 with its shell to all of them reports nothing.
    { path: '/uploads/', category: 'DirectoryListing', cwe: 'CWE-548',
      title: 'A directory listing is served',
      factors: () => new SeverityFactors('straightforward', 'limited', 'none', 'personalData', 'public') },
    { path: '/backup/', category: 'DirectoryListing', cwe: 'CWE-548',
      title: 'A directory listing is served',
      factors: () => new SeverityFactors('straightforward', 'serious', 'none', 'personalData', 'public') },
    { path: '/.git/HEAD', category: 'SourceRepositoryExposed', cwe: 'CWE-527',
      title: 'The application\'s source repository is served',
      factors: () => new SeverityFactors('straightforward', 'severe', 'none', 'credentials', 'public') },
    { path: '/backup.sql', category: 'DatabaseDumpExposed', cwe: 'CWE-530',
      title: 'A database dump is served',
      factors: () => new SeverityFactors('trivial', 'severe', 'none', 'personalData', 'public') },
    { path: '/dump.sql', category: 'DatabaseDumpExposed', cwe: 'CWE-530',
      title: 'A database dump is served',
      factors: () => new SeverityFactors('trivial', 'severe', 'none', 'personalData', 'public') },
    { path: '/phpinfo.php', category: 'DebugEndpointExposed', cwe: 'CWE-200',
      title: 'A phpinfo() page is served',
      factors: () => new SeverityFactors('trivial', 'limited', 'none', 'nonSensitive', 'public') },
    { path: '/server-status', category: 'DebugEndpointExposed', cwe: 'CWE-200',
      title: 'The web server\'s status page is served',
      factors: () => new SeverityFactors('trivial', 'limited', 'none', 'nonSensitive', 'public') },
    { path: '/actuator/env', category: 'DebugEndpointExposed', cwe: 'CWE-215',
      title: 'The application\'s environment endpoint is served',
      factors: () => new SeverityFactors('trivial', 'severe', 'none', 'credentials', 'public') },
    { path: '/.DS_Store', category: 'ConfigurationFileExposed', cwe: 'CWE-538',
      title: 'A folder metadata file is served',
      factors: () => new SeverityFactors('straightforward', 'minimal', 'none', 'nonSensitive', 'public') },
    { path: '/crossdomain.xml', category: 'PermissiveCrossDomainPolicy', cwe: 'CWE-942',
      title: 'A cross-domain policy trusts every domain',
      factors: () => new SeverityFactors('straightforward', 'limited', 'none', 'personalData', 'public') },
    { path: '/clientaccesspolicy.xml', category: 'PermissiveCrossDomainPolicy', cwe: 'CWE-942',
      title: 'A cross-domain policy trusts every domain',
      factors: () => new SeverityFactors('straightforward', 'limited', 'none', 'personalData', 'public') },
    // Administration consoles open to an unauthenticated request, and sample applications left
    // installed. A console that asks for a password first is not one of these: its sign-in page
    // is not the console's own page, so the content test does not match it.
    { path: '/phpmyadmin/', category: 'AdminConsoleExposed', cwe: 'CWE-306',
      title: 'A database administration console (phpMyAdmin) is served',
      factors: () => new SeverityFactors('straightforward', 'severe', 'none', 'personalData', 'public') },
    { path: '/adminer.php', category: 'AdminConsoleExposed', cwe: 'CWE-306',
      title: 'A database administration console (Adminer) is served',
      factors: () => new SeverityFactors('straightforward', 'severe', 'none', 'personalData', 'public') },
    { path: '/console', category: 'AdminConsoleExposed', cwe: 'CWE-306',
      title: 'The H2 database console is served',
      factors: () => new SeverityFactors('straightforward', 'severe', 'none', 'personalData', 'public') },
    { path: '/jmx-console/', category: 'AdminConsoleExposed', cwe: 'CWE-306',
      title: 'The JMX console is served',
      factors: () => new SeverityFactors('straightforward', 'severe', 'none', 'credentials', 'public') },
    { path: '/manager/html', category: 'AdminConsoleExposed', cwe: 'CWE-306',
      title: 'The Tomcat manager is served without signing in',
      factors: () => new SeverityFactors('trivial', 'severe', 'none', 'credentials', 'public') },
    { path: '/_profiler/', category: 'DebugEndpointExposed', cwe: 'CWE-489',
      title: 'The Symfony profiler is served',
      factors: () => new SeverityFactors('trivial', 'serious', 'none', 'credentials', 'public') },
    { path: '/elmah.axd', category: 'DebugEndpointExposed', cwe: 'CWE-209',
      title: 'The application\'s error log (ELMAH) is served',
      factors: () => new SeverityFactors('trivial', 'serious', 'none', 'personalData', 'public') },
    { path: '/trace.axd', category: 'DebugEndpointExposed', cwe: 'CWE-215',
      title: 'ASP.NET request tracing is served',
      factors: () => new SeverityFactors('trivial', 'serious', 'none', 'credentials', 'public') },
    { path: '/actuator', category: 'DebugEndpointExposed', cwe: 'CWE-215',
      title: 'Spring Boot management endpoints are listed openly',
      factors: () => new SeverityFactors('trivial', 'serious', 'none', 'credentials', 'public') },
    { path: '/examples/', category: 'SampleApplicationExposed', cwe: 'CWE-1188',
      title: 'The server\'s sample applications are installed',
      factors: () => new SeverityFactors('straightforward', 'limited', 'none', 'nonSensitive', 'public') },
    { path: '/wp-admin/install.php', category: 'SampleApplicationExposed', cwe: 'CWE-1188',
      title: 'An unfinished WordPress installation page is served',
      factors: () => new SeverityFactors('trivial', 'severe', 'none', 'credentials', 'public') },
    { path: '/solr/', category: 'AdminConsoleExposed', cwe: 'CWE-306',
      title: 'The Solr administration console is served',
      factors: () => new SeverityFactors('straightforward', 'serious', 'none', 'personalData', 'public') },
    { path: '/graphiql', category: 'DebugEndpointExposed', cwe: 'CWE-489',
      title: 'A GraphQL query console is served',
      factors: () => new SeverityFactors('difficult', 'limited', 'none', 'nonSensitive', 'public') },
    { path: '/web.config', category: 'ConfigurationFileExposed', cwe: 'CWE-538',
      title: 'The server configuration file (web.config) is served',
      factors: () => new SeverityFactors('trivial', 'severe', 'none', 'credentials', 'public') }
  ];

  const findings = [];
  const observations = [];

  // The control, asked first: a path that cannot exist on any application.
  //
  // An application that answers 200 to this answers 200 to everything, so none of the four
  // probes below can establish anything about it from a status code, and saying so is the only
  // honest outcome. The same shape as every comparison in this engine — establish what the
  // ordinary answer is before reading an extraordinary one.
  const absentPath = '/qanxt-this-address-has-never-existed-9f3a2b';
  const control = await scanner.request({
    url: at(baseUrl, absentPath), risk: SECURITY_RISK.PASSIVE, testId: `${testId}:control`,
    note: 'a path that cannot exist, to learn what this application says about one'
  });
  const catchAll = control.allowed && control.status === 200;
  observations.push({ path: absentPath, status: control.allowed ? control.status : null, control: true });

  for (const probe of probes) {
    const result = await scanner.request({
      url: at(baseUrl, `${probe.path}`), risk: SECURITY_RISK.PASSIVE, testId: `${testId}:${probe.path}`
    });
    if (!result.allowed) { observations.push({ path: probe.path, skipped: true, reason: result.decision.reason }); continue; }

    const answered200 = result.status === 200;
    const looksRight = LOOKS_LIKE[probe.path] ? LOOKS_LIKE[probe.path](result.responseBody) : null;
    // `looksRight === null` is `/debug`, which has no format of its own: a debug endpoint can
    // answer anything at all. For that one the control is the whole evidence, so it is reported
    // only where the application does not answer 200 to an address that cannot exist.
    const reachable = answered200 && (looksRight === null ? !catchAll : looksRight);
    observations.push({
      path: probe.path, status: result.status, reachable,
      ...(looksRight === null ? {} : { looksLikeTheArtefact: looksRight }),
      ...(catchAll ? { applicationAnswers200ToAnyPath: true } : {})
    });
    if (!reachable) continue;

    findings.push({
      category: probe.category,
      title: probe.title,
      endpoint: probe.path,
      description: `GET ${probe.path} answered 200`
        + (looksRight === true
          ? ' and the body is in the format that name describes.'
          : `, and a path that cannot exist answered ${control.allowed ? control.status : 'nothing'}, `
            + 'so this is not an application that answers 200 to every address.'),
      impact: 'Information intended for developers is available to anyone who asks for it.',
      remediation: `Do not serve ${probe.path} outside development.`,
      cwe: probe.cwe, cweConfidence: 'confirmed',
      owaspWebCategory: 'A05:2021', owaspApiCategory: 'API8:2023',
      severityFactors: probe.factors(),
      // Corroborated where the body is the format the probe names — a `.env` that parses as
      // KEY=value lines, a source map carrying `version` and `sources`. Status-and-control
      // only where the artefact has no format of its own. Never unambiguous: whether the file
      // was meant to be served is a question this check cannot answer.
      confidence: confidenceFrom({
        reproduced: false, corroborated: looksRight === true, unambiguous: false }),
      exchanges: [result]
    });
  }

  // The paths robots.txt names, each held to content tests only.
  const robots = await scanner.request({
    url: at(baseUrl, '/robots.txt'), risk: SECURITY_RISK.PASSIVE, testId: `${testId}:robots`,
    note: 'robots.txt, for the paths it asks crawlers not to visit'
  });
  const robotsBody = robots.responseText ?? robots.responseBody;
  const robotsText = robots.allowed && robots.status === 200 && typeof robotsBody === 'string'
    && !/^\s*</.test(robotsBody) ? robotsBody : '';
  const listed = disallowedPaths(robotsText).filter(path => !probes.some(p => p.path === path));
  observations.push({ path: '/robots.txt', status: robots.allowed ? robots.status : null, disallowed: listed });
  for (const path of listed) {
    const result = await scanner.request({
      url: at(baseUrl, path), risk: SECURITY_RISK.PASSIVE, testId: `${testId}:robots:${path}`,
      note: 'a path robots.txt names, read to see what it serves'
    });
    if (!result.allowed || result.status !== 200) {
      observations.push({ path, fromRobots: true, status: result.allowed ? result.status : null });
      continue;
    }
    const artefact = DISALLOWED_PATH_ARTEFACTS.find(a => a.test(result.responseBody));
    observations.push({ path, fromRobots: true, status: 200, artefact: artefact?.category ?? null });
    if (!artefact) continue;
    findings.push({
      category: artefact.category, title: artefact.title, endpoint: path,
      description: `${path} is named in robots.txt, and GET ${path} answered 200 with a body in the format `
        + 'of what it names. Asking crawlers to stay away is not access control.',
      impact: 'Information intended for developers is available to anyone who reads robots.txt and asks for it.',
      remediation: `Remove ${path} from the server, or put it behind a sign-in; and do not list it in robots.txt.`,
      cwe: artefact.cwe, cweConfidence: 'confirmed',
      owaspWebCategory: 'A05:2021', owaspApiCategory: 'API8:2023',
      severityFactors: artefact.factors(),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: false }),
      exchanges: [robots, result]
    });
  }

  if (findings.length === 0 && catchAll) {
    return {
      skipped: false, findings: [], observations, inconclusive: true,
      reason: `This application answered 200 to ${absentPath}, an address that cannot exist, so a `
        + `200 from any of these ${probes.length} probes says nothing about whether the file is there. `
        + `${probes.length - 1} of them are decided on content as well, and none matched. Nothing is `
        + 'reported as reachable and nothing is reported as clean.'
    };
  }

  return { skipped: false, findings, observations };
}

/**
 * Personal data travelling in a URL.
 *
 * ## Why this is a separate question from personal data in a response
 *
 * The sensitive-data check deliberately does not match email addresses or telephone numbers,
 * and that reasoning is sound where it was made: a support address in a footer is not a leak,
 * and a detector that reports one teaches its readers to skim.
 *
 * None of it transfers to a URL. An address in a response body is seen by whoever was already
 * entitled to the page. The same address in a query string is written to the web server's
 * access log, every proxy's log in between, the browser's history on what may be a shared
 * terminal, and the `Referer` header of every request the page then makes to a third party.
 * The data has left the conversation it was part of. That is CWE-598, it is one of the
 * findings a regulator asks about first, and the scanner could not see it at all.
 *
 * ## What counts as evidence
 *
 * Two things, and neither is a guess about a value:
 *
 * - A query parameter whose *name* says what it holds. Names are chosen by the author to
 *   describe the contents, which makes them better evidence than the contents: a value that
 *   looks like an email in one record may be absent in the next, and the parameter is a leak
 *   either way.
 * - A form that will submit such a field by GET. This is read from the page's own markup, so
 *   it is found whether or not anyone has used the form yet — and **a form with no method
 *   attribute submits by GET**, which is how most instances of this arrive: nobody chose it.
 *
 * A validated value in the query raises the confidence when one happens to be there, and its
 * absence never lowers the finding, because the parameter is the fault.
 */

/**
 * Parameter and field names that say the value is personal.
 *
 * Deliberately short. Every entry here is a name whose only ordinary meaning is personal data
 * about an identifiable person — not `name`, which is as often a product's, nor `id`, nor
 * `account`, nor `reference`. The cost of a wrong entry is paid by every reader of every
 * report, so the list earns its length.
 */
const PERSONAL_PARAMETER_NAMES = [
  'email', 'emailaddress', 'e_mail', 'mail', 'contactemail', 'useremail',
  'phone', 'phonenumber', 'telephone', 'tel', 'mobile', 'msisdn', 'contactphone',
  'dob', 'dateofbirth', 'birthdate', 'birthday',
  'ssn', 'socialsecurity', 'socialsecuritynumber',
  'nino', 'nationalinsurance', 'nationalinsurancenumber',
  'passport', 'passportnumber', 'taxid', 'tin',
  'iban', 'cardnumber', 'pan', 'creditcard',
  'postcode', 'zipcode', 'homeaddress', 'streetaddress',
  // A person's name, spelled out: a bare "name" is too common to count on its own, and is
  // treated as personal only when its value reads as a person's full name (see below).
  'fullname', 'firstname', 'lastname', 'surname', 'middlename', 'givenname', 'familyname',
  'customername', 'applicantname', 'holdername', 'accountholdername',
  // Identity documents. An identity-verification product's own links carried
  // id_number=<12-digit Aadhaar>&name=<full name>, and none of these was on the list.
  'idnumber', 'idno', 'nationalid', 'nationalidnumber', 'identitynumber', 'documentnumber',
  'aadhaar', 'aadhar', 'aadhaarnumber', 'aadharnumber', 'aadhaarno', 'pannumber', 'pancard',
  'voterid', 'drivinglicence', 'drivinglicense', 'licencenumber', 'licensenumber'
];

/** A value that reads as a person's full name: two or more words of letters, capitalised. */
const PERSON_NAME_VALUE = /^\p{Lu}[\p{L}'.-]+(?:\s+\p{Lu}?[\p{L}'.-]+)+$/u;
/** Names too common to count by themselves, counted when the value is a person's full name. */
const NAME_ONLY_BY_VALUE = new Set(['name', 'user', 'customer', 'applicant', 'holder']);

/** Input types whose author has declared the field holds personal contact data. */
const PERSONAL_INPUT_TYPES = new Set(['email', 'tel']);

/** A name, reduced so that contact_email, contactEmail and contact-email are one thing. */
const normaliseName = (name) => String(name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Whether a parameter or field name says it holds personal data, and which name matched. */
export function personalParameterName(name) {
  const reduced = normaliseName(name);
  if (reduced.length === 0) return null;
  return PERSONAL_PARAMETER_NAMES.includes(reduced) ? reduced : null;
}

/**
 * The forms a page declares that will submit a personal field by GET.
 *
 * @param {string} html
 * A password field counts, and is flagged: a sign-in form that submits by GET puts the password
 * itself into the address, which is a credential in every access log, proxy log and history
 * entry between the browser and the application. It was missed because a password is not
 * personal data in the sense this list means, and nothing else read a form's method.
 *
 * @returns {Array<{action: string, method: string, fields: string[], defaulted: boolean, credentials: boolean}>}
 */
export function formsSubmittingPersonalDataByGet(html) {
  const found = [];
  if (typeof html !== 'string') return found;

  for (const match of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const attributes = match[1] ?? '';
    const inner = match[2] ?? '';

    const declared = /\bmethod\s*=\s*["']?([a-zA-Z]+)/.exec(attributes)?.[1]?.toLowerCase();
    // No method attribute means GET. This is the case worth catching: a form nobody chose a
    // method for, quietly putting whatever it collects into the address bar.
    const method = declared ?? 'get';
    if (method !== 'get') continue;

    const fields = [];
    let credentials = false;
    for (const input of inner.matchAll(/<input\b([^>]*)>/gi)) {
      const source = input[1] ?? '';
      const name = /\bname\s*=\s*("([^"]*)"|'([^']*)'|([^\s">]+))/.exec(source);
      const type = /\btype\s*=\s*("([^"]*)"|'([^']*)'|([^\s">]+))/.exec(source);
      const fieldName = name?.[2] ?? name?.[3] ?? name?.[4] ?? '';
      const fieldType = (type?.[2] ?? type?.[3] ?? type?.[4] ?? 'text').toLowerCase();
      if (!fieldName) continue;

      if (fieldType === 'password') {
        credentials = true;
        fields.push(fieldName);
      } else if (PERSONAL_INPUT_TYPES.has(fieldType) || personalParameterName(fieldName)) {
        fields.push(fieldName);
      }
    }

    if (fields.length > 0) {
      const action = /\baction\s*=\s*("([^"]*)"|'([^']*)'|([^\s">]+))/.exec(attributes);
      found.push({
        action: action?.[2] ?? action?.[3] ?? action?.[4] ?? '',
        method, fields, defaulted: declared === undefined, credentials
      });
    }
  }

  return found;
}

/** Personal data in a query string, from the address under test and from the page's forms. */
export async function checkPersonalDataInUrl(scanner, url, testId = 'SECP-PII-URL', options = {}) {
  const result = await scanner.request({
    url, risk: SECURITY_RISK.PASSIVE, testId, headers: options.headers ?? {}
  });
  if (!result.allowed) return { skipped: true, decision: result.decision, findings: [], observations: [] };

  const findings = [];
  const observations = [];
  const path = new URL(url).pathname;

  // 1. The address under test.
  const query = [...new URL(url).searchParams.keys()];
  const params = new URL(url).searchParams;
  const leaking = query.map(name => ({
    name,
    matched: personalParameterName(name)
      ?? (NAME_ONLY_BY_VALUE.has(normaliseName(name)) && PERSON_NAME_VALUE.test((params.get(name) ?? '').trim()) ? 'name' : null)
  })).filter(p => p.matched !== null);

  for (const parameter of leaking) {
    const value = new URL(url).searchParams.get(parameter.name) ?? '';
    const corroborated = findPersonalData(value).length > 0 || /@|\d{6,}/.test(value);
    observations.push({ kind: 'queryParameter', parameter: parameter.name, corroborated });

    findings.push({
      category: 'PersonalDataInUrl',
      title: `"${parameter.name}" carries personal data in the query string`,
      parameter: parameter.name,
      endpoint: path,
      httpMethod: 'GET',
      description: `The address ${path} takes "${parameter.name}" as a query parameter. Its name `
        + 'says it holds personal data about an identifiable person, and a query string is '
        + 'written to the web server access log, every proxy log in between, and the browser '
        + 'history of whoever used it.',
      impact: 'Personal data is retained by systems that were never meant to hold it, and is '
        + 'sent to third parties in the Referer header of requests this page makes.',
      remediation: `Submit "${parameter.name}" in a request body over POST, or replace it with an `
        + 'opaque identifier the server resolves.',
      cwe: 'CWE-598', cweConfidence: 'confirmed',
      owaspWebCategory: 'A01:2021',
      // No unusual conditions: the data is in the log the moment somebody uses the feature.
      // Reach is 'none' because reading the logs is a separate access the finding does not
      // establish — what this establishes is the retention.
      severityFactors: new SeverityFactors('trivial', 'serious', 'none', 'personalData', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated, unambiguous: true }),
      exchanges: [result]
    });
  }

  // 2. The forms the page declares, which leak on first use whether or not anyone has used them.
  for (const form of formsSubmittingPersonalDataByGet(result.responseBody)) {
    observations.push({ kind: 'form', action: form.action, fields: form.fields, defaulted: form.defaulted });

    if (form.credentials) {
      findings.push({
        category: 'CredentialsInUrl',
        title: `A form on ${path} submits a password by GET`,
        parameter: form.fields[0],
        endpoint: path,
        httpMethod: 'GET',
        description: `The form posting to "${form.action || path}" has a password field and submits by GET`
          + (form.defaulted ? ', because it declares no method at all and GET is what HTML does then. ' : '. ')
          + `Signing in through it puts ${form.fields.join(', ')} into the address, so the password `
          + 'arrives in the access log, any proxy log, the browser history and the Referer of the next '
          + 'page the user opens.',
        impact: 'Every password typed into this form is written to logs and history that are kept, '
          + 'shared and backed up with far less care than the password store.',
        remediation: 'Give the form method="post", read the credentials from the request body, and '
          + 'refuse a sign-in that arrives in the query string.',
        cwe: 'CWE-598', cweConfidence: 'confirmed',
        owaspWebCategory: 'A07:2021',
        severityFactors: new SeverityFactors('straightforward', 'severe', 'none', 'credentials', 'public'),
        confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }),
        exchanges: [result]
      });
      continue;
    }

    findings.push({
      category: 'PersonalDataInUrl',
      title: `A form on ${path} submits ${form.fields.join(', ')} by GET`,
      parameter: form.fields[0],
      endpoint: path,
      httpMethod: 'GET',
      description: `The form posting to "${form.action || path}" collects `
        + `${form.fields.join(', ')} and submits by GET`
        + (form.defaulted
          ? ', because it declares no method at all and GET is what HTML does then. '
          : '. ')
        + 'Whatever is typed into it arrives in the address bar and in every log that records '
        + 'the request.',
      impact: 'The first person to use this form puts personal data into the access log, the '
        + 'proxy log and their own browser history.',
      remediation: 'Give the form method="post", and read the fields from the request body.',
      cwe: 'CWE-598', cweConfidence: 'confirmed',
      owaspWebCategory: 'A01:2021',
      severityFactors: new SeverityFactors('trivial', 'serious', 'none', 'personalData', 'public'),
      // The markup is unambiguous about what it will do; nothing yet observed it doing it.
      confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }),
      exchanges: [result]
    });
  }

  if (findings.length === 0 && query.length === 0 && !/<form/i.test(result.responseBody ?? '')) {
    return {
      skipped: false, findings, observations, inconclusive: true,
      reason: 'Not evaluated: this address carries no query parameters and the page declares no '
        + 'form, so there is nothing that could put personal data into a URL.'
    };
  }

  return { skipped: false, findings, observations };
}

/**
 * A page that needs a sign-in, served so that a shared cache may keep it.
 *
 * A proxy, a CDN or a corporate cache in front of the application stores what the response
 * permits it to store, and serves it to the next person who asks for the same address. A page
 * built for one signed-in account and sent without `Cache-Control: no-store` or `private` is that
 * account's data in a place the next visitor can reach.
 *
 * Two requests. The page as the account, and the page with no session: if the stranger is served
 * the same page, nothing on it is private and its caching is not this question. A finding needs
 * the account's answer to be the page itself — 200 and a document, not a redirect to sign-in —
 * and to carry neither directive.
 */
export async function checkCacheablePrivatePage(scanner, url, { actor, testId = 'SECP-CACHE' } = {}) {
  if (!actor) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'No signed-in account was available, so the page an account is shown could not be read.' };
  }
  const mine = await scanner.request({ url, risk: SECURITY_RISK.PASSIVE, testId: `${testId}:account`,
    headers: authHeaders(actor), as: actor.label, note: 'the page as the signed-in account sees it' });
  if (!mine.allowed) return { skipped: true, decision: mine.decision, findings: [] };
  if (mine.status !== 200) {
    return { skipped: false, findings: [], inconclusive: true, exchanges: [mine],
             reason: `The page answered ${actor.label} with ${mine.status}, so there was no private page to judge.` };
  }
  const anonymous = await scanner.request({ url, risk: SECURITY_RISK.PASSIVE, testId: `${testId}:anonymous`,
    as: 'unauthenticated', note: 'the same page with no session, to see whether it is private at all' });
  if (!anonymous.allowed) return { skipped: true, decision: anonymous.decision, findings: [] };
  if (anonymous.status === 200 && (anonymous.responseText ?? '') === (mine.responseText ?? '')) {
    return { skipped: false, findings: [], ok: true, exchanges: [mine, anonymous],
             detail: 'the page is served identically with no session, so nothing on it is private to the account' };
  }

  const cacheControl = String(mine.responseHeaders?.['cache-control'] ?? '').toLowerCase();
  const directives = cacheControl.split(',').map(d => d.trim().split('=')[0]);
  if (directives.includes('no-store') || directives.includes('private')) {
    return { skipped: false, findings: [], ok: true, exchanges: [mine, anonymous],
             detail: `Cache-Control: ${cacheControl}` };
  }
  const path = new URL(url).pathname;
  return {
    skipped: false,
    findings: [{
      category: 'CacheablePrivatePage',
      title: 'A page that needs a sign-in may be stored by a shared cache',
      endpoint: path, httpMethod: 'GET', parameter: 'cache-control', observedAsRole: actor.label,
      // One header, set in one place: one fix, however many pages carry it.
      subject: 'header:cache-control',
      description: `${path} is shown to ${actor.label} and not, in the same form, to a visitor with no session `
        + `(${anonymous.status}), and it is sent with ${cacheControl ? `Cache-Control: ${cacheControl}` : 'no Cache-Control header'}. `
        + 'Neither no-store nor private is present, so a shared cache in front of the application is permitted to keep '
        + 'this account\'s page and serve it to whoever asks for the address next.',
      impact: 'Behind a caching proxy or CDN, one account\'s page can be served to another visitor.',
      remediation: 'Send Cache-Control: no-store on every response built for a signed-in account.',
      cwe: 'CWE-525', cweConfidence: 'likely',
      owaspWebCategory: 'A04:2021',
      severityFactors: new SeverityFactors('difficult', 'limited', 'none', 'personalData', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [mine, anonymous]
    }]
  };
}

/** Headers that name the software serving the application. */
const SOFTWARE_HEADERS = ['server', 'x-powered-by', 'x-aspnet-version', 'x-aspnetmvc-version', 'x-generator'];

/**
 * Response headers that name the exact version of the software behind the application.
 *
 * A product name alone (`Server: nginx`) is not reported: it says little and many deployments
 * cannot remove it. A version number is reported, because it lets anyone match the deployment
 * against the published advisories for that release without sending a single probe.
 */
/**
 * Advisories for server components, matched on the name and version a response header gives.
 *
 * Deliberately short: each entry is a well-documented flaw whose affected range is not in doubt.
 * It is not a vulnerability database and does not pretend to be one. An operator can add
 * their own feed (the `advisories` option, or a JSON file the worker is pointed at), in the same
 * shape: component (lower case, as the header spells it), the first and last affected versions
 * inclusive, an identifier, and one sentence.
 */
export const SERVER_ADVISORIES = [
  { component: 'apache', from: '2.4.49', to: '2.4.49', id: 'CVE-2021-41773', summary: 'path traversal and file disclosure, remote code execution where CGI is enabled' },
  { component: 'apache', from: '2.4.50', to: '2.4.50', id: 'CVE-2021-42013', summary: 'path traversal left by the incomplete fix for CVE-2021-41773' },
  { component: 'openssl', from: '1.0.1', to: '1.0.1f', id: 'CVE-2014-0160', summary: 'Heartbleed: process memory, including private keys, readable by anyone' },
  { component: 'nginx', from: '0.6.18', to: '1.20.0', id: 'CVE-2021-23017', summary: 'one-byte memory overwrite in the DNS resolver' },
  { component: 'microsoft-iis', from: '6.0', to: '6.0', id: 'CVE-2017-7269', summary: 'WebDAV buffer overflow allowing remote code execution' }
];

/** Compare dotted versions, letters after a number counted (1.0.1f > 1.0.1a > 1.0.1). */
export function compareServerVersions(a, b) {
  const parts = v => String(v).toLowerCase().split('.').map(p => { const m = /^(\d+)([a-z]*)$/.exec(p); return m ? [Number(m[1]), m[2]] : [0, p]; });
  const x = parts(a); const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const [xn, xs] = x[i] ?? [0, '']; const [yn, ys] = y[i] ?? [0, ''];
    if (xn !== yn) return xn < yn ? -1 : 1;
    if (xs !== ys) return xs < ys ? -1 : 1;
  }
  return 0;
}

/** Component/version pairs in a header value: `Apache/2.4.49 (Unix) OpenSSL/1.0.1f`. */
export function componentsIn(value) {
  return [...String(value ?? '').matchAll(/([A-Za-z][\w.-]*)\/(\d+(?:\.\d+)*[a-z]?)/g)].map(m => ({ component: m[1].toLowerCase(), version: m[2] }));
}

export function serverAdvisoriesFor(components, advisories = SERVER_ADVISORIES) {
  return components.flatMap(c => advisories
    .filter(a => a.component === c.component && compareServerVersions(c.version, a.from) >= 0 && compareServerVersions(c.version, a.to) <= 0)
    .map(a => ({ ...a, version: c.version })));
}

export async function checkVersionDisclosure(scanner, url, testId = 'SECP-VERSION', { advisories = [] } = {}) {
  const result = await scanner.request({ url, risk: SECURITY_RISK.PASSIVE, testId });
  if (!result.allowed) return { skipped: true, decision: result.decision, findings: [] };
  const headers = result.responseHeaders ?? {};
  const findings = [];
  for (const name of SOFTWARE_HEADERS) {
    const value = headers[name];
    if (typeof value !== 'string' || !/\d+\.\d+/.test(value)) continue;
    findings.push({
      category: 'VersionDisclosure',
      title: `${name} names the version of the software serving the application`,
      endpoint: new URL(url).pathname, httpMethod: 'GET', parameter: name,
      subject: `header:${name}`,
      description: `Responses carry ${name}: ${value}. The version lets anyone look up the advisories published `
        + 'for that release and know which apply, without probing the application at all.',
      impact: 'Narrows an attacker\'s search to the known vulnerabilities of one release.',
      remediation: `Remove ${name}, or reduce it to a product name, in the server or framework configuration.`,
      cwe: 'CWE-497', cweConfidence: 'confirmed',
      owaspWebCategory: 'A05:2021',
      severityFactors: new SeverityFactors('difficult', 'minimal', 'none', 'none', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }),
      exchanges: [result]
    });
  }
  // The versions named, matched against the advisories: a version is a lead, a known flaw in
  // that version is a finding of its own.
  const named = SOFTWARE_HEADERS.flatMap(name => componentsIn(headers[name]).map(c => ({ ...c, header: name })));
  for (const hit of serverAdvisoriesFor(named, [...SERVER_ADVISORIES, ...advisories])) {
    findings.push({
      category: 'KnownVulnerableComponent', subject: `advisory:${hit.id}`,
      title: `${hit.component} ${hit.version} is affected by ${hit.id}`,
      endpoint: new URL(url).pathname, httpMethod: 'GET', parameter: hit.component,
      description: `The response names ${hit.component} ${hit.version}, which is within the range ${hit.from} to ${hit.to} that ${hit.id} affects: ${hit.summary}. `
        + 'This is read from the version the server states; a vendor back-port of the fix would not change the number, so confirm the build.',
      impact: `If the version stated is the version running, ${hit.summary}.`,
      remediation: `Upgrade ${hit.component} past ${hit.to}, and stop sending its version in response headers.`,
      cwe: 'CWE-1104', cweConfidence: 'likely', owaspWebCategory: 'A06:2021',
      severityFactors: new SeverityFactors('straightforward', 'severe', 'none', 'personalData', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: false }),
      exchanges: [result]
    });
  }
  return findings.length > 0
    ? { skipped: false, findings }
    : { skipped: false, findings: [], ok: true, detail: 'no response header names a software version' };
}

/** Public suffixes of two labels, enough to tell `cdn.example.co.uk` is `example.co.uk`'s. */
const TWO_LABEL_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'co.in', 'gov.in',
  'co.jp', 'com.br', 'com.cn', 'co.za', 'com.mx', 'com.sg', 'co.kr', 'com.tr'
]);

/** The registrable domain of a host: what a person would call "the same site". */
export function siteOf(hostname) {
  const host = String(hostname ?? '').toLowerCase().replace(/\.$/, '');
  if (/^[\d.]+$/.test(host) || host.includes(':') || !host.includes('.')) return host;
  const labels = host.split('.');
  const lastTwo = labels.slice(-2).join('.');
  return TWO_LABEL_SUFFIXES.has(lastTwo) ? labels.slice(-3).join('.') : lastTwo;
}

/**
 * The scripts and stylesheets a page loads from another site with no integrity attribute.
 *
 * @returns {Array<{kind: 'script'|'stylesheet', url: string}>}
 */
export function unpinnedThirdPartyResources(html, pageUrl) {
  const found = [];
  if (typeof html !== 'string') return found;
  let page;
  try { page = new URL(pageUrl); } catch { return found; }
  const pageSite = siteOf(page.hostname);

  const consider = (kind, attributes, addressAttribute) => {
    const address = new RegExp(`\\b${addressAttribute}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s">]+))`, 'i').exec(attributes);
    const raw = address?.[2] ?? address?.[3] ?? address?.[4];
    if (!raw) return;
    let resolved;
    try { resolved = new URL(raw, page); } catch { return; }
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return;
    if (siteOf(resolved.hostname) === pageSite) return;
    if (/\bintegrity\s*=\s*["']?sha(256|384|512)-/i.test(attributes)) return;
    found.push({ kind, url: resolved.toString() });
  };

  for (const m of html.matchAll(/<script\b([^>]*)>/gi)) consider('script', m[1] ?? '', 'src');
  for (const m of html.matchAll(/<link\b([^>]*)>/gi)) {
    const attributes = m[1] ?? '';
    if (!/\brel\s*=\s*["']?[^"'>]*\bstylesheet\b/i.test(attributes)) continue;
    consider('stylesheet', attributes, 'href');
  }
  return dedupeBy(found, r => `${r.kind} ${r.url}`);
}

const dedupeBy = (values, key) => {
  const seen = new Set();
  return values.filter(v => { const k = key(v); if (seen.has(k)) return false; seen.add(k); return true; });
};

/**
 * Code from another site, run with this page's authority and nothing to say it is the code
 * that was meant.
 *
 * A script tag pointing at a CDN hands that CDN — and anyone who compromises it, or the account
 * that publishes to it — the ability to run anything in this application's pages, reading what
 * the user types and acting with their session. `integrity="sha384-…"` is the browser's check
 * that the file is the one the page was written against; without it a changed file runs.
 *
 * Only another *site* counts. A page on `app.example.com` loading `static.example.com` is
 * loading its own code from its own infrastructure, and reporting it would bury the third
 * party that matters under the owner's own CDN. One finding per resource, with the resource as
 * its subject, so a script on every page is one fact rather than a row per page.
 */
export async function checkSubresourceIntegrity(scanner, url, testId = 'SECP-SRI') {
  const result = await scanner.request({ url, risk: SECURITY_RISK.PASSIVE, testId });
  if (!result.allowed) return { skipped: true, decision: result.decision, findings: [] };
  const html = typeof result.responseText === 'string' ? result.responseText
    : (typeof result.responseBody === 'string' ? result.responseBody : '');
  if (result.status !== 200) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `Not evaluated: ${url} answered ${result.status}, so the page itself was not read.` };
  }
  // A rendered page that loads no script or stylesheet at all has answered the question: it
  // runs nobody's code. This abstained, and on an application that ships plain HTML — the bank
  // lab — every page abstained, so the scan listed the check as one that did not execute, which
  // reads as a fault where the answer was simply no.
  if (!/<(script|link)\b/i.test(html)) {
    return { skipped: false, findings: [], ok: true, exchanges: [result],
             detail: 'the page loads no script or stylesheet at all' };
  }

  const unpinned = unpinnedThirdPartyResources(html, url);
  if (unpinned.length === 0) {
    return { skipped: false, findings: [], ok: true,
             detail: 'every script and stylesheet is served by this site or carries an integrity hash' };
  }

  const path = (() => { try { return new URL(url).pathname; } catch { return url; } })();
  return {
    skipped: false,
    findings: unpinned.map(resource => ({
      category: 'MissingSubresourceIntegrity',
      subject: `${resource.kind}:${resource.url}`,
      title: `A ${resource.kind} from another site is loaded with no integrity check`,
      endpoint: path,
      httpMethod: 'GET',
      parameter: resource.url,
      description: `${path} loads the ${resource.kind} ${resource.url} from ${new URL(resource.url).hostname}, `
        + 'another site, with no integrity attribute. Whatever that address serves runs in this '
        + 'application\'s pages, with the signed-in user\'s session, and the browser has nothing to '
        + 'compare it against.',
      impact: resource.kind === 'script'
        ? 'Anyone who can change that file — the provider, or whoever compromises it — can read what '
          + 'users type into this application and act as them.'
        : 'Anyone who can change that stylesheet can restyle this application\'s pages, hide or fake '
          + 'controls, and in some browsers read values out of the page.',
      remediation: 'Add integrity="sha384-…" and crossorigin="anonymous" to the tag, generated from '
        + 'the exact file version you reviewed, or serve the file from your own site.',
      cwe: 'CWE-829', cweConfidence: 'confirmed',
      owaspWebCategory: 'A08:2021',
      severityFactors: new SeverityFactors('difficult', resource.kind === 'script' ? 'serious' : 'limited',
        'none', 'personalData', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }),
      exchanges: [result]
    }))
  };
}

/** Whether a host is this machine, where traffic never crosses a network. */
export function isLoopback(hostname) {
  const host = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\./.test(host);
}

/**
 * The forms on a page that carry a password and submit it over plain HTTP.
 *
 * @returns {Array<{action: string, fromSecurePage: boolean}>}
 */
export function passwordFormsSubmittedInClear(html, pageUrl) {
  const found = [];
  if (typeof html !== 'string') return found;
  let page;
  try { page = new URL(pageUrl); } catch { return found; }

  for (const match of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const inner = match[2] ?? '';
    if (!/<input\b[^>]*\btype\s*=\s*["']?password\b/i.test(inner)) continue;
    const attribute = /\baction\s*=\s*("([^"]*)"|'([^']*)'|([^\s">]+))/i.exec(match[1] ?? '');
    const raw = attribute?.[2] ?? attribute?.[3] ?? attribute?.[4] ?? '';
    let action;
    try { action = new URL(raw, page); } catch { continue; }
    if (action.protocol !== 'http:' || isLoopback(action.hostname)) continue;
    found.push({ action: action.toString(), fromSecurePage: page.protocol === 'https:' });
  }
  return found;
}

/**
 * Active content an HTTPS page loads, or a form it submits, over plain HTTP (WSTG-CRYP-03).
 *
 * A script, a frame, a stylesheet or a plugin fetched over HTTP can be replaced by anyone on the
 * path, and what replaces it runs with the page's authority — the padlock describes the page and
 * not what it pulled in. Images and media are passive content that browsers upgrade or flag on
 * their own and are not read. A password form is the next function's question and is skipped
 * here so one form is never two findings. An address on this machine never crosses a network.
 *
 * @returns {Array<{kind: string, address: string}>}
 */
export function mixedActiveContent(html, pageUrl) {
  const found = [];
  if (typeof html !== 'string') return found;
  let page;
  try { page = new URL(pageUrl); } catch { return found; }
  if (page.protocol !== 'https:') return found;
  const add = (kind, raw) => {
    let address;
    try { address = new URL(raw, page); } catch { return; }
    if (address.protocol !== 'http:' || isLoopback(address.hostname)) return;
    if (!found.some(f => f.address === address.toString())) found.push({ kind, address: address.toString() });
  };
  for (const m of html.matchAll(/<(script|iframe|frame|embed)\b([^>]*)>/gi)) {
    const src = attributeOf(m[2], 'src');
    if (src) add(m[1].toLowerCase() === 'frame' ? 'iframe' : m[1].toLowerCase(), src);
  }
  for (const m of html.matchAll(/<object\b([^>]*)>/gi)) {
    const data = attributeOf(m[1], 'data');
    if (data) add('object', data);
  }
  for (const m of html.matchAll(/<link\b([^>]*)>/gi)) {
    if (!/\bstylesheet\b/i.test(attributeOf(m[1], 'rel') ?? '')) continue;
    const href = attributeOf(m[1], 'href');
    if (href) add('stylesheet', href);
  }
  for (const m of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    if (/<input\b[^>]*\btype\s*=\s*["']?password\b/i.test(m[2] ?? '')) continue;
    const action = attributeOf(m[1], 'action');
    if (action) add('form', action);
  }
  return found;
}

/**
 * A password typed into a form that sends it over plain HTTP.
 *
 * Anyone on the path — the café's network, the hotel's, a compromised router — reads it as it
 * goes. Two shapes, both reported: a sign-in page served over HTTP, and an HTTPS page whose form
 * posts to an HTTP address, which looks secure in the address bar and is not.
 *
 * An address on this machine is exempt, because its traffic never crosses a network; that is
 * also why the lab targets, all on 127.0.0.1, report nothing here.
 */
export async function checkCleartextCredentials(scanner, url, testId = 'SECP-CLEARTEXT') {
  const result = await scanner.request({ url, risk: SECURITY_RISK.PASSIVE, testId });
  if (!result.allowed) return { skipped: true, decision: result.decision, findings: [] };
  const html = typeof result.responseText === 'string' ? result.responseText
    : (typeof result.responseBody === 'string' ? result.responseBody : '');
  const path = (() => { try { return new URL(url).pathname; } catch { return url; } })();
  const mixed = result.status === 200 ? mixedActiveContent(html, url) : [];
  const mixedFindings = mixed.map(item => ({
    category: 'MixedContent',
    subject: `mixed:${item.address}`,
    title: item.kind === 'form'
      ? 'A form on an HTTPS page submits over plain HTTP'
      : `An HTTPS page loads a ${item.kind} over plain HTTP`,
    endpoint: path,
    httpMethod: 'GET',
    parameter: item.address,
    description: item.kind === 'form'
      ? `${path} is served over HTTPS and has a form that submits to ${item.address}, an unencrypted address, `
        + 'so what the user types leaves the page in clear.'
      : `${path} is served over HTTPS and loads a ${item.kind} from ${item.address}, an unencrypted address. `
        + 'Anyone on the network path can replace it, and what replaces it runs as part of this page.',
    impact: item.kind === 'form'
      ? 'What the form carries can be read by anyone on the network between the user and the application.'
      : 'Whoever controls the network path controls the page: script and markup injected into the HTTP '
        + 'response run with the HTTPS page\'s authority.',
    remediation: 'Load every script, frame and stylesheet, and submit every form, over HTTPS; a '
      + 'Content-Security-Policy of upgrade-insecure-requests catches what is missed.',
    cwe: 'CWE-319', cweConfidence: 'confirmed',
    owaspWebCategory: 'A02:2021',
    severityFactors: new SeverityFactors('difficult', item.kind === 'form' ? 'limited' : 'serious',
      'none', item.kind === 'form' ? 'personalData' : 'nonSensitive', 'public'),
    confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }),
    exchanges: [result]
  }));

  if (result.status !== 200 || !/type\s*=\s*["']?password/i.test(html)) {
    if (mixedFindings.length > 0) return { skipped: false, findings: mixedFindings };
    if (result.status === 200 && url.startsWith('https:')) {
      return { skipped: false, findings: [], ok: true,
               detail: 'the HTTPS page loads no script, frame or stylesheet and submits no form over plain HTTP, '
                 + 'and carries no password field' };
    }
    return { skipped: false, findings: [], inconclusive: true,
             reason: `Not evaluated: ${url} answered ${result.status} with no password field to read.` };
  }

  const clear = passwordFormsSubmittedInClear(html, url);
  if (clear.length === 0) {
    if (mixedFindings.length > 0) return { skipped: false, findings: mixedFindings };
    return { skipped: false, findings: [], ok: true,
             detail: 'every password form submits over HTTPS, or to this machine' };
  }

  return {
    skipped: false,
    findings: [...mixedFindings, ...clear.map(form => ({
      category: 'CleartextCredentials',
      subject: `action:${form.action}`,
      title: form.fromSecurePage
        ? 'A password form on an HTTPS page submits over plain HTTP'
        : 'A password form submits over plain HTTP',
      endpoint: path,
      httpMethod: 'GET',
      parameter: form.action,
      description: `${path} has a form with a password field that submits to ${form.action}, an `
        + 'unencrypted address' + (form.fromSecurePage
          ? '. The page itself is served over HTTPS, so the address bar shows a secure page while '
            + 'the password leaves it in clear.'
          : ', from a page that is itself served over plain HTTP.'),
      impact: 'Anyone on the network between the user and the application can read the password as '
        + 'it is sent.',
      remediation: 'Serve the page and the address it submits to over HTTPS only, redirect HTTP to '
        + 'HTTPS, and send Strict-Transport-Security.',
      cwe: 'CWE-319', cweConfidence: 'confirmed',
      owaspWebCategory: 'A02:2021',
      severityFactors: new SeverityFactors('difficult', 'severe', 'none', 'credentials', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }),
      exchanges: [result]
    }))]
  };
}

const attributeOf = (source, name) => {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s">]+))`, 'i').exec(source);
  return m ? (m[2] ?? m[3] ?? m[4] ?? '') : null;
};

/**
 * The forms that set a new password without asking for the current one.
 *
 * A password field says what it is for in its name, its id or its autocomplete token:
 * `current-password`/`old`/`existing` is the one this question is about, and
 * `new-password`/`new`/`confirm`/`repeat` marks a form that sets one. A sign-in form has
 * neither marker and is not read.
 *
 * @returns {Array<{action: string, fields: string[]}>}
 */
export function passwordChangesWithoutCurrent(html) {
  const found = [];
  if (typeof html !== 'string') return found;
  for (const match of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const passwords = [...(match[2] ?? '').matchAll(/<input\b([^>]*)>/gi)]
      .map(m => m[1] ?? '')
      .filter(source => (attributeOf(source, 'type') ?? '').toLowerCase() === 'password')
      .map(source => ({
        name: attributeOf(source, 'name') ?? attributeOf(source, 'id') ?? '',
        words: `${attributeOf(source, 'name') ?? ''} ${attributeOf(source, 'id') ?? ''}`.toLowerCase(),
        autocomplete: (attributeOf(source, 'autocomplete') ?? '').toLowerCase()
      }));
    if (passwords.length === 0) continue;
    const isCurrent = p => p.autocomplete === 'current-password' || /current|old|existing/.test(p.words);
    const isNew = p => p.autocomplete === 'new-password' || /new|confirm|repeat|again|retype/.test(p.words);
    if (!passwords.some(isNew) || passwords.some(isCurrent)) continue;
    found.push({ action: attributeOf(match[1] ?? '', 'action') ?? '', fields: passwords.map(p => p.name) });
  }
  return found;
}

/**
 * A change-password form, shown only to a signed-in account, that does not ask for the
 * password it replaces.
 *
 * Then anyone holding the session for a moment — an unlocked machine, a stolen cookie, a
 * cross-site request that rides it — can set a password the owner does not know and keep the
 * account after the session is gone. Asking for the current password is what turns a borrowed
 * session into a borrowed session rather than a stolen account.
 *
 * Read off the markup; nothing is submitted. The control is the same address with no session:
 * a registration page or a reset-confirmation page also sets a password without a current one,
 * correctly, and a visitor with no session is shown it. Reported at `likely` rather than
 * `confirmed`, because an application can re-authenticate some other way — a second step after
 * the form — and the markup cannot show that.
 */
export async function checkPasswordChangeWithoutCurrent(scanner, url, { actor, testId = 'SECP-PWCHANGE' } = {}) {
  if (!actor) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'No signed-in account was available, so a form shown only to an account could not be read.' };
  }
  const mine = await scanner.request({ url, risk: SECURITY_RISK.PASSIVE, testId: `${testId}:account`,
    headers: authHeaders(actor), as: actor.label, note: 'the page as the signed-in account sees it' });
  if (!mine.allowed) return { skipped: true, decision: mine.decision, findings: [] };
  const forms = mine.status === 200 ? passwordChangesWithoutCurrent(mine.responseText) : [];
  if (forms.length === 0) {
    return { skipped: false, findings: [], ok: true, exchanges: [mine],
             detail: mine.status === 200
               ? 'no form on this page sets a new password without asking for the current one'
               : `the page answered ${actor.label} with ${mine.status}` };
  }

  const anonymous = await scanner.request({ url, risk: SECURITY_RISK.PASSIVE, testId: `${testId}:anonymous`,
    as: 'unauthenticated', note: 'the same page with no session: a registration or reset form is shown to anyone' });
  if (!anonymous.allowed) return { skipped: true, decision: anonymous.decision, findings: [] };
  if (anonymous.status === 200 && passwordChangesWithoutCurrent(anonymous.responseText).length > 0) {
    return { skipped: false, findings: [], ok: true, exchanges: [mine, anonymous],
             detail: 'the form is shown to a visitor with no session as well, so it is a registration or '
               + 'reset form, where there is no current password to ask for' };
  }

  const path = (() => { try { return new URL(url).pathname; } catch { return url; } })();
  return {
    skipped: false,
    findings: forms.map(form => ({
      category: 'PasswordChangeWithoutCurrentPassword',
      subject: `form:${form.action || path}`,
      title: 'A password can be changed without the current password',
      endpoint: path,
      httpMethod: 'GET',
      parameter: form.fields.join(', '),
      description: `${path} shows ${actor.label} a form that sets a new password (${form.fields.join(', ')}) `
        + `and has no field for the current one. A visitor with no session is not shown it `
        + `(${anonymous.status}), so it is not a registration or reset form.`,
      impact: 'Anyone who holds the session for a moment can set a password the owner does not know, '
        + 'and keep the account after the session ends.',
      remediation: 'Require the current password (or a fresh sign-in) to change it, and end the '
        + 'account\'s other sessions when it changes.',
      cwe: 'CWE-620', cweConfidence: 'likely',
      owaspWebCategory: 'A07:2021',
      severityFactors: new SeverityFactors('difficult', 'serious', 'authenticatedUser', 'credentials', 'authenticatedUsers'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: false }),
      exchanges: [mine, anonymous]
    }))
  };
}

/** Values long enough that finding one in a link cannot be a coincidence. */
const sessionValuesOf = (actor) => String(authHeaders(actor).cookie ?? '')
  .split(';')
  .map(pair => pair.trim())
  .map(pair => ({ name: pair.slice(0, pair.indexOf('=')), value: pair.slice(pair.indexOf('=') + 1) }))
  .filter(c => c.name && c.value.length >= 12);

/**
 * The addresses on a page that carry a session: the account's own cookie value, or a
 * `;jsessionid=` path parameter.
 *
 * @returns {Array<{address: string, carries: string}>}
 */
export function addressesCarryingSession(html, sessions) {
  const found = [];
  if (typeof html !== 'string') return found;
  for (const m of html.matchAll(/\b(?:href|src|action)\s*=\s*("([^"]*)"|'([^']*)'|([^\s">]+))/gi)) {
    const address = (m[2] ?? m[3] ?? m[4] ?? '').replace(/&amp;/g, '&');
    const named = /;jsessionid=[^?#;/]+/i.exec(address);
    if (named) { found.push({ address, carries: 'jsessionid' }); continue; }
    let decoded = address;
    try { decoded = decodeURIComponent(address); } catch { /* keep it as written */ }
    const cookie = sessions.find(c => address.includes(c.value) || decoded.includes(c.value));
    if (cookie) found.push({ address: address.replace(cookie.value, '<session>'), carries: cookie.name });
  }
  return found;
}

/**
 * A session identifier written into the page's own links.
 *
 * Whatever is in an address is in the browser history, the server's access log, every proxy's
 * log and the Referer sent to the next site the user clicks through to — and anyone who reads
 * any of those holds the session. Read off a page as the signed-in account sees it, and decided
 * by exact evidence: the account's own cookie value inside an `href`, `src` or `action`, or a
 * `;jsessionid=` path parameter. Nothing is guessed from a parameter's name.
 */
export async function checkSessionInUrl(scanner, url, { actor, testId = 'SECP-SESSION-URL' } = {}) {
  if (!actor) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'No signed-in account was available, so there was no session to look for in the page.' };
  }
  const mine = await scanner.request({ url, risk: SECURITY_RISK.PASSIVE, testId,
    headers: authHeaders(actor), as: actor.label, note: 'the page as the signed-in account sees it' });
  if (!mine.allowed) return { skipped: true, decision: mine.decision, findings: [] };
  if (mine.status !== 200) {
    return { skipped: false, findings: [], inconclusive: true, exchanges: [mine],
             reason: `The page answered ${actor.label} with ${mine.status}, so there were no links to read.` };
  }
  const carrying = addressesCarryingSession(mine.responseText, sessionValuesOf(actor));
  if (carrying.length === 0) {
    return { skipped: false, findings: [], ok: true, exchanges: [mine],
             detail: 'no link on the page carries the session' };
  }
  const path = (() => { try { return new URL(url).pathname; } catch { return url; } })();
  const [first] = carrying;
  return {
    skipped: false,
    findings: [{
      category: 'SessionIdInUrl',
      subject: `session-in-url:${first.carries}`,
      title: 'The session identifier is written into the page\'s links',
      endpoint: path, httpMethod: 'GET', parameter: first.carries,
      description: `${path}, as ${actor.label} sees it, carries the session in ${plural(carrying.length, 'address', 'addresses')}, `
        + `for example ${first.address}. ${first.carries === 'jsessionid' ? 'A ;jsessionid= path parameter is' : `The value of the ${first.carries} cookie is`} `
        + 'the session itself.',
      impact: 'The session ends up in browser history, server and proxy logs, and the Referer sent to other '
        + 'sites; anyone who reads one of those can act as the account.',
      remediation: 'Keep the session in a cookie only, turn off URL rewriting (for Java, set the session '
        + 'tracking mode to COOKIE), and never copy it into a link.',
      cwe: 'CWE-598', cweConfidence: 'confirmed',
      owaspWebCategory: 'A07:2021',
      severityFactors: new SeverityFactors('straightforward', 'severe', 'none', 'credentials', 'authenticatedUsers'),
      confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }),
      exchanges: [mine]
    }]
  };
}

/**
 * GraphQL introspection left on.
 *
 * Introspection hands anyone who asks the whole schema: every type, every field, every mutation,
 * including the ones no screen calls. It is how a person testing a GraphQL API by hand starts, and
 * frameworks ship with it on.
 *
 * Decided on content, never on status: the answer has to be JSON carrying `data.__schema` with a
 * list of types. A single-page application answering 200 with its shell to `/graphql` is not a
 * schema, and neither is an error object saying introspection is disabled.
 *
 * The query is read-only, so it is asked by GET first, which is passive. Many servers accept only
 * POST, and a POST is raised to a write by the scope guard whatever it carries, so it is asked
 * only where the scope authorises writes, and refused (and said so) where it does not. Asked
 * anonymously first; where that is refused, asked again as the signed-in account, and a schema
 * handed only to an account is reported as exposed to accounts rather than to anyone.
 */
export const GRAPHQL_PATHS = ['/graphql', '/api/graphql'];
const INTROSPECTION_QUERY = '{__schema{queryType{name}mutationType{name}types{name}}}';

export function schemaFrom(body) {
  let json = body;
  if (typeof body === 'string') { try { json = JSON.parse(body); } catch { return null; } }
  const schema = json?.data?.__schema;
  if (!schema || typeof schema !== 'object' || !Array.isArray(schema.types)) return null;
  const names = schema.types.map(t => t?.name).filter(n => typeof n === 'string');
  if (names.length === 0) return null;
  return {
    types: names.filter(n => !n.startsWith('__')),
    query: schema.queryType?.name ?? null,
    mutation: schema.mutationType?.name ?? null
  };
}

export async function checkGraphqlIntrospection(scanner, baseUrl, { actor = null, paths = GRAPHQL_PATHS, testId = 'SECP-GRAPHQL' } = {}) {
  const observations = [];
  const asked = [];
  const ask = async (path, method, who) => {
    const headers = { accept: 'application/json', ...(who ? authHeaders(who) : {}) };
    const request = method === 'GET'
      ? { url: `${at(baseUrl, path)}?query=${encodeURIComponent(INTROSPECTION_QUERY)}`, method: 'GET' }
      : { url: at(baseUrl, path), method: 'POST', body: JSON.stringify({ query: INTROSPECTION_QUERY }),
          headers: { ...headers, 'content-type': 'application/json' } };
    const result = await scanner.request({
      ...request, headers: request.headers ?? headers, risk: SECURITY_RISK.PASSIVE,
      as: who ? who.label : 'unauthenticated', testId: `${testId}:${method}:${path}`,
      note: 'a read-only introspection query: the schema, not any data'
    });
    asked.push(result);
    const schema = result.allowed ? schemaFrom(result.responseBody ?? result.responseText) : null;
    observations.push({ path, method, as: who ? who.label : 'unauthenticated',
      status: result.allowed ? result.status : null, refused: !result.allowed, schema: Boolean(schema) });
    return { result, schema };
  };

  // What each address said, because only some answers say anything about introspection:
  //   answered — the endpoint took the query and gave something that is not a schema;
  //   absent   — 404, no endpoint here;
  //   verb     — 405, an endpoint that will not take this verb, whose other verb was refused;
  //   refused  — 401 or 403, a sign-in wall in front of everything, which is not an answer
  //              (permits-legacy answers 401 to every address, and that first read as clean);
  //   unreached — no response at all.
  // Only an address that answered or is absent settles anything.
  const verdicts = new Map();
  for (const path of paths) {
    const seen = new Set();
    for (const who of [null, actor].filter((w, i) => i === 0 || w)) {
      for (const method of ['GET', 'POST']) {
        const { result, schema } = await ask(path, method, who);
        if (!result.allowed) { seen.add('scope'); continue; }
        const status = result.status;
        if (!status) seen.add('unreached');
        else if (status === 404) seen.add('absent');
        else if (status === 405) seen.add('verb');
        else if (status === 401 || status === 403) seen.add('refused');
        else seen.add('answered');
        if (!schema) continue;
        const toAnyone = who === null;
        return {
          skipped: false, observations,
          findings: [{
            category: 'GraphqlIntrospectionEnabled',
            subject: `graphql:${path}`,
            title: 'GraphQL introspection is enabled',
            endpoint: path,
            httpMethod: method,
            description: `${method} ${path} answered an introspection query ${toAnyone ? 'with no session' : `as ${who.label}`} `
              + `with the schema: ${schema.types.length} type(s)`
              + (schema.mutation ? `, including the mutation root ${schema.mutation}` : '')
              + `. Among them: ${schema.types.slice(0, 8).join(', ')}.`
              + (toAnyone ? '' : ' A request with no session was refused, so the schema is shown to accounts, not to anyone.'),
            impact: 'The whole API is mapped for whoever asks, including operations no screen uses, '
              + 'which is where unguarded fields and mutations are found.',
            remediation: 'Turn introspection off outside development, or restrict it to the team that builds the API.',
            cwe: 'CWE-200', cweConfidence: 'confirmed',
            owaspWebCategory: 'A05:2021', owaspApiCategory: 'API8:2023',
            severityFactors: new SeverityFactors('trivial', 'limited', toAnyone ? 'none' : 'authenticatedUser',
              'nonSensitive', toAnyone ? 'public' : 'authenticatedUsers'),
            confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
            exchanges: [result]
          }]
        };
      }
    }
    verdicts.set(path, seen.has('answered') ? 'answered'
      : seen.has('absent') ? 'absent'
      : seen.has('verb') && seen.has('scope') ? 'verb'
      : seen.has('refused') ? 'refused'
      : seen.has('verb') ? 'answered'
      : 'unreached');
  }
  const unsettled = [...verdicts].filter(([, v]) => v !== 'answered' && v !== 'absent');
  if (unsettled.length > 0) {
    const why = {
      verb: 'refused the read-only query by GET (405) and the POST form is a write the scope does not authorise',
      refused: actor ? 'refused it with no session and as the signed-in account (401 or 403)'
        : 'refused it with no session (401 or 403) and there was no signed-in account to ask as',
      unreached: 'gave no response'
    };
    return { skipped: false, findings: [], observations, inconclusive: true,
      reason: unsettled.map(([path, v]) => `${path} ${why[v]}`).join('; ')
        + '. Whether introspection is on there could not be asked, so nothing is reported either way.' };
  }
  const answered = [...verdicts].filter(([, v]) => v === 'answered').map(([path]) => path);
  return { skipped: false, findings: [], observations, ok: true,
    detail: answered.length > 0
      ? `${answered.join(' and ')} answered, and no answer was a schema`
      : `${paths.join(' and ')} answered 404: no GraphQL endpoint at the conventional addresses` };
}

/**
 * GraphQL queries a server should put a limit on (API-024, OWASP API4:2023).
 *
 * One request can ask for a great deal: a query nested thirty levels down a relation that leads
 * back to its own type, five hundred aliases of one field, fifty queries in one array. A server
 * with no limit on any of them does as much work as the request asks, which is how one client
 * takes it down, and how a batch of fifty sign-in mutations gets past a limit counted per request.
 *
 * Each question is paired with a small control that must succeed first: `{__typename}` for width
 * and batching, and the same relation one level deep for depth. A refusal of the large request is
 * then about its size, and an answer to it, with data and no errors, is a server that did not
 * stop it. Depth is built only from the schema: a field with no required arguments whose type
 * leads back to itself. Without introspection there is no such field to name, and depth is not
 * asked. Batching is a POST, so it is asked only where writes are authorised.
 */
const LIMITS_INTROSPECTION = '{__schema{queryType{name}types{name kind fields{name args{type{kind}} type{kind name ofType{kind name ofType{kind name ofType{kind name}}}}}}}}';
export const GRAPHQL_LIMITS = { depth: 30, aliases: 500, batch: 50 };

function jsonOf(result) {
  const body = result?.responseBody ?? result?.responseText;
  if (body && typeof body === 'object') return body;
  try { return JSON.parse(body ?? ''); } catch { return null; }
}
const typenameAnswered = json => typeof json?.data?.__typename === 'string' && !(Array.isArray(json?.errors) && json.errors.length > 0);
const unwrap = t => { while (t && !t.name && t.ofType) t = t.ofType; return t ?? null; };

/**
 * A way down from the query root to a type, and a loop from that type back to itself, using only
 * fields that need no argument. Null when the schema has none.
 */
export function recursiveRelation(json) {
  const schema = json?.data?.__schema;
  if (!schema || !Array.isArray(schema.types) || !schema.queryType?.name) return null;
  const types = new Map(schema.types.filter(t => t?.name && t.kind === 'OBJECT' && !t.name.startsWith('__')).map(t => [t.name, t]));
  const edges = name => (types.get(name)?.fields ?? [])
    .filter(f => !(f.args ?? []).some(a => a?.type?.kind === 'NON_NULL'))
    .map(f => ({ field: f.name, to: unwrap(f.type)?.name }))
    .filter(e => e.to && types.has(e.to));
  const loopFrom = start => {
    const stack = [[start, []]];
    while (stack.length > 0) {
      const [at, path] = stack.pop();
      if (path.length >= 3) continue;
      for (const e of edges(at)) {
        if (e.to === start) return [...path, e.field];
        if (!path.includes(e.field)) stack.push([e.to, [...path, e.field]]);
      }
    }
    return null;
  };
  const seen = new Set([schema.queryType.name]);
  const queue = [[schema.queryType.name, []]];
  while (queue.length > 0) {
    const [at, entry] = queue.shift();
    if (entry.length > 0) { const loop = loopFrom(at); if (loop) return { entry, loop }; }
    if (entry.length >= 3) continue;
    for (const e of edges(at)) if (!seen.has(e.to)) { seen.add(e.to); queue.push([e.to, [...entry, e.field]]); }
  }
  return null;
}

/** The query that walks the entry and then the loop until it is `depth` selections deep. */
export function nestedQuery(relation, depth) {
  const fields = [...relation.entry];
  while (fields.length < depth) fields.push(...relation.loop);
  return fields.slice(0, Math.max(depth, relation.entry.length + 1)).reduceRight((inner, f) => `${f}{${inner}}`, '__typename').replace(/^/, '{') + '}';
}

export async function checkGraphqlLimits(scanner, baseUrl, { actor = null, paths = GRAPHQL_PATHS, testId = 'SECP-GRAPHQL-LIMITS', limits = GRAPHQL_LIMITS } = {}) {
  const observations = [];
  const send = async (path, method, query, who, note, batch = null) => {
    const headers = { accept: 'application/json', ...(who ? authHeaders(who) : {}) };
    const result = await scanner.request(method === 'GET'
      ? { url: `${at(baseUrl, path)}?query=${encodeURIComponent(query)}`, method, headers, risk: SECURITY_RISK.PASSIVE,
          as: who ? who.label : 'unauthenticated', testId: `${testId}:${note}`, note }
      : { url: at(baseUrl, path), method, body: JSON.stringify(batch ?? { query }), headers: { ...headers, 'content-type': 'application/json' },
          risk: SECURITY_RISK.PASSIVE, as: who ? who.label : 'unauthenticated', testId: `${testId}:${note}`, note });
    observations.push({ path, method, note, status: result.allowed ? result.status : null, refused: !result.allowed });
    return result;
  };

  // Where a GraphQL endpoint answers, and as whom: the smallest query there is.
  let endpoint = null;
  let refused = false;
  for (const path of paths) {
    for (const who of [null, actor].filter((w, i) => i === 0 || w)) {
      for (const method of ['GET', 'POST']) {
        const r = await send(path, method, '{__typename}', who, `control ${method}`);
        if (!r.allowed) continue;
        if (r.status === 401 || r.status === 403) refused = true;
        if (typenameAnswered(jsonOf(r))) { endpoint = { path, method, who, control: r }; break; }
      }
      if (endpoint) break;
    }
    if (endpoint) break;
  }
  if (!endpoint) {
    return refused
      ? { skipped: false, findings: [], observations, inconclusive: true,
          reason: `${paths.join(' and ')} answered 401 or 403 to the smallest query with no session`
            + (actor ? ` and as ${actor.label}` : ', and there was no signed-in account to ask as')
            + ', so whether a GraphQL endpoint is there, and what it limits, could not be asked. Nothing is reported either way.' }
      : { skipped: false, findings: [], observations, ok: true, detail: `No GraphQL endpoint answered {__typename} at ${paths.join(' or ')}.` };
  }

  const { path, method, who } = endpoint;
  const findings = [];
  const notes = [];
  const finding = (kind, title, description, exchanges) => findings.push({
    category: 'GraphqlNoLimit', subject: `graphql:${path}:${kind}`, title, endpoint: path, httpMethod: exchanges[exchanges.length - 1].method ?? method,
    description,
    impact: 'One request makes the server do as much work as it asks for, so one client can exhaust it, and a limit counted per request '
      + '(sign-in attempts, rate limits) is passed by putting many operations in one.',
    remediation: 'Limit query depth, count aliases and fields toward a cost limit, and cap or disable array batching.',
    cwe: 'CWE-770', cweConfidence: 'confirmed', owaspWebCategory: 'A04:2021', owaspApiCategory: 'API4:2023',
    severityFactors: new SeverityFactors('trivial', 'limited', who ? 'authenticatedUser' : 'none', 'nonSensitive', who ? 'authenticatedUsers' : 'public'),
    confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
    exchanges
  });

  // Width: aliases of one field.
  const wide = `{${Array.from({ length: limits.aliases }, (_, i) => `a${i}:__typename`).join(' ')}}`;
  const w = await send(path, method, wide, who, `${limits.aliases} aliases`);
  const wj = w.allowed ? jsonOf(w) : null;
  if (wj?.data && Object.keys(wj.data).length >= limits.aliases && !(wj.errors?.length > 0))
    finding('aliases', 'GraphQL answers a query with hundreds of aliases', `${method} ${path} answered one query asking for __typename under ${limits.aliases} aliases `
      + `with all ${limits.aliases} answers and no error, after answering {__typename} alone. Nothing counts aliases toward a limit.`, [endpoint.control, w]);

  // Batching: an array of queries in one POST.
  const b = await send(path, 'POST', '', who, `${limits.batch} queries in one array`, Array.from({ length: limits.batch }, () => ({ query: '{__typename}' })));
  if (!b.allowed) notes.push('batching was not asked, because a POST is a write and the scope does not authorise writes');
  else {
    const bj = jsonOf(b);
    if (Array.isArray(bj) && bj.length >= limits.batch && bj.every(typenameAnswered))
      finding('batch', 'GraphQL runs a batch of fifty queries sent in one request', `POST ${path} took an array of ${limits.batch} queries in one request and answered all ${limits.batch}. `
        + 'A limit counted per request, such as on sign-in attempts, is passed fifty operations at a time.', [endpoint.control, b]);
  }

  // Depth: only along a relation the schema names.
  const schema = await send(path, method, LIMITS_INTROSPECTION, who, 'schema for a recursive relation');
  const relation = schema.allowed ? recursiveRelation(jsonOf(schema)) : null;
  if (!relation) notes.push('depth was not asked: no field leading back to its own type could be read from the schema (introspection off, or no such relation)');
  else {
    const shallow = await send(path, method, nestedQuery(relation, relation.entry.length + relation.loop.length), who, 'one level of the relation');
    const sj = shallow.allowed ? jsonOf(shallow) : null;
    if (!sj || 'errors' in sj && sj.errors?.length > 0 || !('data' in sj))
      notes.push(`depth was not asked: the relation ${[...relation.entry, ...relation.loop].join('.')} one level deep was not answered cleanly, so a refusal deeper down could not be told apart`);
    else {
      const deep = await send(path, method, nestedQuery(relation, limits.depth), who, `${limits.depth} levels deep`);
      const dj = deep.allowed ? jsonOf(deep) : null;
      if (dj && 'data' in dj && !(dj.errors?.length > 0) && deep.status >= 200 && deep.status < 300)
        finding('depth', `GraphQL answers a query nested ${limits.depth} levels deep`, `${method} ${path} answered a query that follows ${relation.loop.join('.')} `
          + `back to its own type until it is ${limits.depth} selections deep, with no error, as it answered the same relation one level deep. No depth limit stopped it.`,
          [shallow, deep]);
    }
  }

  return { skipped: false, findings, observations, ok: findings.length === 0,
    detail: `Asked at ${method} ${path}${who ? ` as ${who.label}` : ''}.${notes.length ? ` ${notes.join('; ')}.` : ''}` };
}

/**
 * Backup copies of a page left beside it (WSTG-CONF-03, WSTG-CONF-04).
 *
 * An editor's `index.php~`, a deploy's `login.aspx.bak`, a hand-made `config.php.old`: the
 * server does not know the extension, so it sends the file as text — source, connection strings
 * and all. Asked only of a page with a file name to copy. Decided on content: the copy must carry
 * server-side source (or be an archive) that the page as served does not, so an application
 * answering every address with its own page reports nothing; an address that cannot exist is
 * the control, and a copy whose body is the control's is that answer, not a file.
 */
export const BACKUP_SUFFIXES = ['.bak', '.old', '.orig', '~', '.zip'];
const SERVER_SOURCE = /<\?php\b|<%[@=!]?|<jsp:|<cf(?:query|set|component)\b|@(?:model|page|using|inherits)\b|<connectionStrings\b|^#!\/usr\/bin\/(?:env\s+)?(?:python|perl|ruby|node|php)/im;
const ARCHIVE = /^PK\x03\x04/;

export async function checkBackupFiles(scanner, url, testId = 'SECP-BACKUP') {
  let page;
  try { page = new URL(url); } catch { return { skipped: false, findings: [], inconclusive: true, reason: `${url} is not an address.` }; }
  const name = page.pathname.split('/').pop() ?? '';
  if (!/\.[A-Za-z0-9]{1,6}$/.test(name)) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${page.pathname} has no file name to copy, so there is no backup name to guess.` };
  }
  const get = (path, note) => scanner.request({
    url: new URL(path, page).toString(), risk: SECURITY_RISK.PASSIVE, testId, note
  });
  const bodyOf = r => (typeof r.responseText === 'string' ? r.responseText
    : (typeof r.responseBody === 'string' ? r.responseBody : JSON.stringify(r.responseBody ?? '')));

  const original = await get(page.pathname, 'the page as served, to compare a copy against');
  if (!original.allowed) return { skipped: true, decision: original.decision, findings: [] };
  if (original.status !== 200) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${page.pathname} answered ${original.status}, so a copy of it cannot be told from the answer to any address.` };
  }
  const served = bodyOf(original);
  const control = await get(`${page.pathname}.qanxt-7c1e9b`, 'an address that cannot exist, the control');
  const controlBody = control.allowed && control.status === 200 ? bodyOf(control) : null;

  const findings = [];
  const observations = [{ path: page.pathname, status: 200, role: 'original' },
    { path: `${page.pathname}.qanxt-7c1e9b`, status: control.allowed ? control.status : null, role: 'control' }];
  for (const suffix of BACKUP_SUFFIXES) {
    const path = `${page.pathname}${suffix}`;
    const copy = await get(path, 'a backup name for this page');
    if (!copy.allowed || copy.status !== 200) {
      observations.push({ path, status: copy.allowed ? copy.status : null });
      continue;
    }
    const body = bodyOf(copy);
    const asControl = controlBody !== null && body === controlBody;
    const source = !asControl && SERVER_SOURCE.test(body) && !SERVER_SOURCE.test(served);
    const archive = !asControl && suffix === '.zip' && ARCHIVE.test(body);
    observations.push({ path, status: 200, sameAsControl: asControl, source, archive });
    if (!source && !archive) continue;
    findings.push({
      category: 'BackupFileExposed',
      subject: `backup:${path}`,
      title: archive ? 'An archive named after a page is served' : 'A backup copy of a page is served as source',
      endpoint: path,
      httpMethod: 'GET',
      description: archive
        ? `GET ${path} answered 200 with a ZIP archive, named after ${page.pathname}. An archive beside the `
          + 'application is usually its source or its data.'
        : `GET ${path} answered 200 with server-side source code that ${page.pathname} itself does not show: `
          + 'the copy is sent as text rather than run. An address that cannot exist was asked as the '
          + 'control, and this answer is not that one.',
      impact: 'Source code shows how the page works and often carries connection strings, keys and the '
        + 'names of everything behind it.',
      remediation: `Delete ${path} from the server, keep backups outside the web root, and refuse unknown `
        + 'extensions rather than serving them as text.',
      cwe: 'CWE-530', cweConfidence: 'confirmed',
      owaspWebCategory: 'A05:2021', owaspApiCategory: 'API8:2023',
      severityFactors: new SeverityFactors('straightforward', 'serious', 'none', 'credentials', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [original, control, copy]
    });
  }
  if (findings.length > 0) return { skipped: false, findings, observations };
  return { skipped: false, findings: [], ok: true, observations,
           detail: `none of ${BACKUP_SUFFIXES.length} backup names for ${page.pathname} served source or an archive`
             + (controlBody !== null ? '; the application answers 200 to any address, so each was decided on content' : '') };
}

/**
 * The plain-HTTP door to an HTTPS application (WSTG-CRYP-03, the transport half).
 *
 * An application served over HTTPS that also answers the same address over plain HTTP with its
 * content, rather than a redirect to HTTPS, lets the first request of every visit (the one a
 * typed address or an old bookmark makes) travel readable and alterable, and an attacker on the
 * network keeps the victim on HTTP from then on. Asked only of an HTTPS application: one served
 * over HTTP alone has no HTTPS to send anyone to, which `passive.cleartext` reports where it
 * matters, at the password.
 *
 * Decided on the answer to the HTTP request alone: a 3xx whose Location is the HTTPS address is
 * correct; a refused connection is correct (nothing listens); 2xx with a body is the finding. A
 * redirect to another HTTP address is followed once, because `http://a/` → `http://a/login` is
 * still the door left open.
 */
export async function checkHttpsRedirect(scanner, url, { httpPort = null, testId = 'SECP-HTTPS-REDIRECT' } = {}) {
  let secure;
  try { secure = new URL(url); } catch { return { skipped: false, findings: [], inconclusive: true, reason: `${url} is not an address.` }; }
  if (secure.protocol !== 'https:') {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${secure.origin} is served over plain HTTP, so there is no HTTPS address to redirect to; passive.cleartext asks whether a password crosses it.` };
  }
  const plain = new URL(secure.toString());
  plain.protocol = 'http:';
  plain.port = httpPort !== null ? String(httpPort) : (secure.port && secure.port !== '443' ? secure.port : '');
  const ask = (address, note) => scanner.request({ url: address, risk: SECURITY_RISK.PASSIVE, testId, note });

  let answer = await ask(plain.toString(), 'the same address over plain HTTP');
  if (!answer.allowed) return { skipped: true, decision: answer.decision, findings: [] };
  const exchanges = [answer];
  const locationOf = r => String(r.responseHeaders?.location ?? '');
  if (!answer.status) {
    return { skipped: false, findings: [], ok: true,
             detail: `nothing answered at ${plain.origin}, so the application cannot be reached over plain HTTP` };
  }
  if (answer.status >= 300 && answer.status < 400) {
    let target;
    try { target = new URL(locationOf(answer), plain); } catch { target = null; }
    if (target?.protocol === 'https:') {
      return { skipped: false, findings: [], ok: true,
               detail: `${plain.toString()} answered ${answer.status} to ${target.toString()}` };
    }
    if (target?.protocol === 'http:' && target.host === plain.host) {
      answer = await ask(target.toString(), 'where the plain-HTTP redirect led, still over HTTP');
      if (answer.allowed) exchanges.push(answer);
      if (answer.allowed && answer.status >= 300 && answer.status < 400) {
        try { target = new URL(locationOf(answer), target); } catch { target = null; }
        if (target?.protocol === 'https:') {
          return { skipped: false, findings: [], ok: true, detail: `plain HTTP reached HTTPS after a second redirect, at ${target.toString()}` };
        }
      }
    }
  }
  const body = typeof answer.responseText === 'string' ? answer.responseText : '';
  if (!(answer.allowed && answer.status >= 200 && answer.status < 300 && body.trim().length > 0)) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${plain.toString()} answered ${answer.status ?? 'nothing'}, which is neither a redirect to HTTPS nor the application's content.` };
  }
  const at = answer.url ?? plain.toString();
  return { skipped: false, findings: [{
    category: 'CleartextTransport',
    subject: `http:${plain.host}`,
    title: 'The application answers over plain HTTP instead of redirecting to HTTPS',
    endpoint: new URL(at).pathname, httpMethod: 'GET',
    description: `${secure.origin} is served over HTTPS, and GET ${at} over plain HTTP answered ${answer.status} with the `
      + 'application\'s content rather than a redirect to the HTTPS address. A visit that starts from a typed address '
      + 'or an old link stays readable and alterable on the network.',
    impact: 'Anyone on the network path (shared Wi-Fi, a compromised router) can read and change what the user sees, '
      + 'including the sign-in page, and can keep the user on HTTP for the rest of the visit.',
    remediation: 'Answer every plain-HTTP request with a 301 to the same address over HTTPS, and send '
      + 'Strict-Transport-Security so the browser stops asking over HTTP at all.',
    cwe: 'CWE-319', cweConfidence: 'confirmed',
    owaspWebCategory: 'A02:2021', owaspApiCategory: 'API8:2023',
    severityFactors: new SeverityFactors('difficult', 'serious', 'none', 'credentials', 'public'),
    confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }),
    exchanges
  }] };
}

/**
 * Source maps that hand out the application's source (WSTG-INFO-05, WSTG-CONF-04).
 *
 * `passive.misconfiguration` asks for one conventional address. This follows what each of the
 * page's own scripts actually declares: a `sourceMappingURL` comment or a `SourceMap` header,
 * either a separate file or the whole map inlined as a data: address. Reported only when the map
 * carries `sourcesContent`, the original files verbatim, because a map holding only names and
 * positions reveals little, and a declared map that answers 404 reveals nothing.
 */
export function declaredSourceMap(script, scriptUrl, headers = {}) {
  const header = headers['sourcemap'] ?? headers['x-sourcemap'];
  const comment = [...String(script ?? '').matchAll(/[#@]\s*sourceMappingURL\s*=\s*(\S+)/g)].pop()?.[1];
  const raw = comment ?? header;
  if (!raw) return null;
  if (/^data:/i.test(raw)) {
    const m = /^data:application\/json(?:;charset=[^;,]+)?(;base64)?,(.*)$/i.exec(raw);
    if (!m) return null;
    try {
      const text = m[1] ? Buffer.from(m[2], 'base64').toString('utf8') : decodeURIComponent(m[2]);
      return { inline: true, map: JSON.parse(text) };
    } catch { return null; }
  }
  try { return { inline: false, url: new URL(raw, scriptUrl).toString() }; } catch { return null; }
}

const sourcesShown = map => (Array.isArray(map?.sourcesContent) ? map.sourcesContent.filter(s => typeof s === 'string' && s.trim().length > 0) : []);

export async function checkSourceMaps(scanner, url, testId = 'SECP-SOURCEMAPS') {
  const page = await scanner.request({ url, risk: SECURITY_RISK.PASSIVE, testId, note: 'the page, to find its own scripts' });
  if (!page.allowed) return { skipped: true, decision: page.decision, findings: [] };
  if (page.status !== 200) {
    return { skipped: false, findings: [], inconclusive: true, reason: `${url} answered ${page.status}, so its scripts could not be read.` };
  }
  const scripts = sameSiteScripts(page.responseText ?? '', url);
  const inlineBlocks = [...String(page.responseText ?? '').matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script\s*>/gi)].map(m => m[1]);
  const findings = [];
  const observations = [];
  const report = (where, mapAddress, map, exchanges) => {
    const files = sourcesShown(map);
    const names = (Array.isArray(map.sources) ? map.sources : []).slice(0, 5).join(', ');
    findings.push({
      category: 'SourceCodeExposed',
      subject: `sourcemap:${mapAddress}`,
      title: 'A source map hands out the application\'s original source',
      endpoint: new URL(where).pathname, httpMethod: 'GET',
      description: `${where} declares a source map${mapAddress.startsWith('data:') ? ' inlined in the script itself' : ` at ${mapAddress}`}, and it `
        + `carries the original text of ${plural(files.length, 'file')}${names ? ` (${names})` : ''}. Anyone can read the code as it was written, `
        + 'with its comments.',
      impact: 'Readable source shows how the client works, every endpoint it calls and any key or internal address '
        + 'left in it, and makes finding the next weakness much quicker.',
      remediation: 'Build production bundles without source maps, or without sourcesContent, or serve the maps only '
        + 'to your own error-reporting service.',
      cwe: 'CWE-540', cweConfidence: 'confirmed',
      owaspWebCategory: 'A05:2021', owaspApiCategory: 'API8:2023',
      severityFactors: new SeverityFactors('trivial', 'limited', 'none', 'nonSensitive', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges
    });
  };

  for (const block of inlineBlocks) {
    const declared = declaredSourceMap(block, url);
    if (declared?.inline && sourcesShown(declared.map).length > 0) report(url, 'data: (inline)', declared.map, [page]);
  }
  for (const address of scripts) {
    const script = await scanner.request({ url: address, risk: SECURITY_RISK.PASSIVE, testId, note: 'one of the page\'s own scripts' });
    if (!script.allowed || script.status !== 200) { observations.push({ script: address, status: script.status ?? null }); continue; }
    const declared = declaredSourceMap(script.responseText ?? '', address, script.responseHeaders ?? {});
    if (!declared) { observations.push({ script: address, map: null }); continue; }
    if (declared.inline) {
      observations.push({ script: address, map: 'inline', sources: sourcesShown(declared.map).length });
      if (sourcesShown(declared.map).length > 0) report(address, 'data: (inline)', declared.map, [page, script]);
      continue;
    }
    const mapAnswer = await scanner.request({ url: declared.url, risk: SECURITY_RISK.PASSIVE, testId, note: 'the source map the script declares' });
    let map = null;
    if (mapAnswer.allowed && mapAnswer.status === 200) {
      try { map = typeof mapAnswer.responseBody === 'object' && mapAnswer.responseBody ? mapAnswer.responseBody : JSON.parse(mapAnswer.responseText ?? ''); } catch { map = null; }
    }
    observations.push({ script: address, map: declared.url, status: mapAnswer.status ?? null, sources: map ? sourcesShown(map).length : 0 });
    if (map && Number.isInteger(map.version) && sourcesShown(map).length > 0) report(address, declared.url, map, [page, script, mapAnswer]);
  }
  if (findings.length > 0) return { skipped: false, findings, observations };
  return { skipped: false, findings: [], ok: true, observations,
           detail: `${plural(scripts.length, 'own script')} read; none declared a source map carrying original source` };
}

/**
 * Client libraries with published vulnerabilities (WSTG-INFO-08, OWASP A06:2021).
 *
 * A short table kept offline on purpose: each row is a library, the range of versions an
 * advisory covers, and the advisory. A version is read only where the library states it — the
 * address it is served from (`jquery-1.12.4.min.js`, `/jquery/1.12.4/`, `lodash@4.17.11`) or the
 * licence banner at the top of the file (`jQuery v1.12.4`) — never guessed from code shapes.
 * What this cannot know is whether the application calls the affected function, and the finding
 * says so rather than claiming an exploit.
 */
export const LIBRARY_ADVISORIES = [
  { library: 'jquery', from: '1.2.0', fixed: '3.5.0', id: 'CVE-2020-11022', what: 'HTML passed to its DOM methods can run script even after sanitising' },
  { library: 'jquery', from: '1.0.0', fixed: '3.4.0', id: 'CVE-2019-11358', what: 'jQuery.extend(true, …) lets a crafted object change Object.prototype' },
  { library: 'jquery', from: '1.0.0', fixed: '3.0.0', id: 'CVE-2015-9251', what: 'a cross-site Ajax response with a script content type is run' },
  { library: 'angularjs', from: '1.0.0', fixed: '1.8.0', id: 'CVE-2020-7676', what: 'its HTML sanitiser can be bypassed, allowing script injection' },
  { library: 'bootstrap', from: '3.0.0', fixed: '3.4.1', id: 'CVE-2019-8331', what: 'tooltip and popover templates accept script' },
  { library: 'bootstrap', from: '4.0.0', fixed: '4.3.1', id: 'CVE-2019-8331', what: 'tooltip and popover templates accept script' },
  { library: 'lodash', from: '0.0.0', fixed: '4.17.21', id: 'CVE-2021-23337', what: '_.template can be made to run code' },
  { library: 'lodash', from: '0.0.0', fixed: '4.17.12', id: 'CVE-2019-10744', what: '_.defaultsDeep lets a crafted object change Object.prototype' },
  { library: 'handlebars', from: '0.0.0', fixed: '4.7.7', id: 'CVE-2021-23369', what: 'templates compiled from untrusted input can run code' },
  { library: 'underscore', from: '1.3.2', fixed: '1.12.1', id: 'CVE-2021-23358', what: '_.template can be made to run code' },
  { library: 'moment', from: '2.18.0', fixed: '2.29.4', id: 'CVE-2022-31129', what: 'parsing a long crafted date string takes quadratic time' },
  { library: 'dompurify', from: '0.0.0', fixed: '2.0.17', id: 'CVE-2020-26870', what: 'crafted markup survives sanitising and runs script' }
];

/**
 * SEC-085: releases their maintainers no longer support. Separate from advisories: an unsupported
 * release gets no fix for the next flaw found in it, whether or not one is published today. Only
 * lines whose end is announced by the project itself are listed; Moment, in maintenance mode but
 * still patched, is not.
 */
export const END_OF_LIFE = [
  { library: 'angularjs', below: '2.0.0', ended: '31 December 2021', source: 'the AngularJS project' },
  { library: 'bootstrap', below: '5.0.0', ended: '1 January 2023 for version 4, 24 July 2019 for version 3', source: 'the Bootstrap team' },
  { library: 'jquery', below: '3.0.0', ended: 'with the 3.0 release; only the current major line is supported', source: 'the jQuery team' }
];

export function endOfLifeFor({ library, version }) {
  return END_OF_LIFE.find(e => e.library === library && compareVersions(version, e.below) < 0) ?? null;
}

const LIBRARY_ALIASES = { 'jquery': 'jquery', 'angular': 'angularjs', 'angularjs': 'angularjs', 'bootstrap': 'bootstrap',
  'lodash': 'lodash', 'handlebars': 'handlebars', 'underscore': 'underscore', 'underscore.js': 'underscore',
  'moment': 'moment', 'moment.js': 'moment', 'dompurify': 'dompurify', 'purify': 'dompurify' };

const versionParts = v => String(v).split('.').map(n => Number.parseInt(n, 10) || 0);
export function compareVersions(a, b) {
  const x = versionParts(a), y = versionParts(b);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/** The library and version an address names, or null. `angular` 2+ is a different product. */
export function libraryFromAddress(address) {
  let path;
  try { path = decodeURIComponent(new URL(address).pathname).toLowerCase(); } catch { return null; }
  const patterns = [
    /\/(?:npm\/)?(jquery|angular|angularjs|bootstrap|lodash|handlebars|underscore|moment|dompurify)@(\d+\.\d+\.\d+)\b/,
    /\/(jquery|angular\.js|angularjs|bootstrap|lodash\.js|lodash|handlebars\.js|handlebars|underscore\.js|moment\.js|dompurify)\/(\d+\.\d+\.\d+)\//,
    /\/(jquery|angular|bootstrap|lodash|handlebars|underscore|moment|purify)[.-](\d+\.\d+\.\d+)(?:[.-][a-z]+)*\.js$/
  ];
  for (const p of patterns) {
    const m = p.exec(path);
    if (!m) continue;
    const library = LIBRARY_ALIASES[m[1].replace(/\.js$/, '')] ?? LIBRARY_ALIASES[m[1]];
    if (!library) continue;
    if (library === 'angularjs' && versionParts(m[2])[0] !== 1) return null;
    return { library, version: m[2], from: 'address' };
  }
  return null;
}

/** The library and version a file's licence banner states, read from its first lines only. */
export function libraryFromBanner(text) {
  const head = String(text ?? '').slice(0, 1500);
  const m = /\b(jQuery(?: JavaScript Library)?|AngularJS|Bootstrap|Lodash|Handlebars(?:\.js)?|Underscore\.js|Moment(?:\.js)?|DOMPurify)\s+v?(\d+\.\d+\.\d+)\b/i.exec(head);
  if (!m) return null;
  const name = m[1].toLowerCase().replace(/ javascript library$/, '');
  const library = LIBRARY_ALIASES[name] ?? LIBRARY_ALIASES[name.replace(/\.js$/, '')];
  return library ? { library, version: m[2], from: 'banner' } : null;
}

export function advisoriesFor({ library, version }) {
  return LIBRARY_ADVISORIES.filter(a => a.library === library
    && compareVersions(version, a.from) >= 0 && compareVersions(version, a.fixed) < 0);
}

export async function checkVulnerableLibraries(scanner, url, testId = 'SECP-LIBRARIES') {
  const page = await scanner.request({ url, risk: SECURITY_RISK.PASSIVE, testId, note: 'the page, to find the scripts it loads' });
  if (!page.allowed) return { skipped: true, decision: page.decision, findings: [] };
  if (page.status !== 200) {
    return { skipped: false, findings: [], inconclusive: true, reason: `${url} answered ${page.status}, so its scripts could not be read.` };
  }
  const html = String(page.responseText ?? '');
  const every = [];
  for (const m of html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)/gi)) {
    try { const a = new URL(m[1], url).toString(); if (!every.includes(a)) every.push(a); } catch { /* not an address */ }
  }
  const found = [];
  const own = new Set(sameSiteScripts(html, url));
  for (const address of every) {
    let named = libraryFromAddress(address);
    let exchanges = [page];
    // A same-site file named app.js may still be jQuery; its banner says so. Another site's file
    // is not fetched: its address is what the page asked for, and that is evidence enough.
    if (!named && own.has(new URL(address).origin + new URL(address).pathname)) {
      const script = await scanner.request({ url: address, risk: SECURITY_RISK.PASSIVE, testId, note: 'one of the page\'s own scripts, to read its banner' });
      if (script.allowed && script.status === 200) { named = libraryFromBanner(script.responseText); exchanges = [page, script]; }
    }
    if (named) found.push({ ...named, address, exchanges });
  }
  const findings = [];
  for (const lib of found) {
    const advisories = advisoriesFor(lib);
    if (advisories.length === 0) continue;
    const fixedIn = advisories.map(a => a.fixed).sort(compareVersions).pop();
    findings.push({
      category: 'VulnerableComponent',
      subject: `library:${lib.library}@${lib.version}`,
      title: `${lib.library} ${lib.version} has published vulnerabilities`,
      endpoint: new URL(url).pathname, httpMethod: 'GET', parameter: lib.address,
      description: `The page loads ${lib.library} ${lib.version} (${lib.from === 'address' ? 'named in the address it is served from' : 'stated in the file\'s own banner'}: `
        + `${lib.address}). Published advisories cover that version: `
        + advisories.map(a => `${a.id}, ${a.what} (fixed in ${a.fixed})`).join('; ')
        + '. Whether the application calls the affected functions was not established; the version is.',
      impact: 'A known flaw in a library the page runs can be used against every visitor without finding anything new in the application.',
      remediation: `Upgrade ${lib.library} to ${fixedIn} or later, and keep client libraries in the dependency audit.`,
      cwe: 'CWE-1395', cweConfidence: 'confirmed',
      owaspWebCategory: 'A06:2021',
      severityFactors: new SeverityFactors('difficult', 'limited', 'none', 'nonSensitive', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }),
      exchanges: lib.exchanges
    });
  }
  for (const lib of found) {
    const ended = endOfLifeFor(lib);
    if (!ended) continue;
    findings.push({
      category: 'UnsupportedComponent',
      subject: `unsupported:${lib.library}@${lib.version}`,
      title: `${lib.library} ${lib.version} is no longer supported`,
      endpoint: new URL(url).pathname, httpMethod: 'GET', parameter: lib.address,
      description: `The page loads ${lib.library} ${lib.version} (${lib.address}). Support for releases below ${ended.below} ended ${ended.ended}, `
        + `as announced by ${ended.source}, so a flaw found in it from now on will not be fixed there.`,
      impact: 'An unmaintained library cannot be patched when its next flaw is published; the only remedy then is an upgrade made in a hurry.',
      remediation: `Move to a supported ${lib.library} release (${ended.below} or later), or to a maintained replacement.`,
      cwe: 'CWE-1104', cweConfidence: 'confirmed',
      owaspWebCategory: 'A06:2021',
      severityFactors: new SeverityFactors('difficult', 'limited', 'none', 'nonSensitive', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }),
      exchanges: lib.exchanges
    });
  }
  const observations = found.map(l => ({ library: l.library, version: l.version, from: l.from, address: l.address }));
  if (findings.length > 0) return { skipped: false, findings, observations };
  return { skipped: false, findings: [], ok: true, observations,
           detail: found.length === 0
             ? `${plural(every.length, 'script')} read; none states a library version this check knows`
             : `${found.map(l => `${l.library} ${l.version}`).join(', ')} found; none is in a range a known advisory covers` };
}

/**
 * Serialised objects handed to the browser (CWE-502, A08:2021, SEC-009).
 *
 * A cookie, hidden field or link parameter that carries a Java, .NET, PHP, Python or Ruby
 * serialised object is an object the server will deserialise when it comes back, and
 * deserialising what a client sends is how remote code execution through gadget chains
 * happens. Recognised by the format's own header, never by a short prefix alone: Java's
 * AC ED 00 05, BinaryFormatter's 00 01 00 00 00 FF FF FF FF, a pickle's protocol byte with
 * its STOP at the end, Marshal's 04 08 with a type byte after it, and PHP's `O:<n>:"Class"`.
 * ASP.NET's __VIEWSTATE is left out on purpose: it is serialised by design, and whether its
 * MAC is enforced cannot be seen without sending a changed one. Nothing is sent back.
 */
export function serialisedFormat(value) {
  const raw = String(value ?? '');
  let text = raw;
  try { text = decodeURIComponent(raw); } catch { /* keep raw */ }
  if (/^(?:O:\d+:"[A-Za-z_\\][\w\\]*":\d+:\{|a:\d+:\{[is]:)/.test(text)) return 'PHP';
  // A signed value carries its data before a separator: Rails `data--digest`, others `data.sig`.
  for (const candidate of new Set([text, text.split('--')[0], text.split('.')[0]])) {
    if (!/^[A-Za-z0-9+/_-]{8,}={0,2}$/.test(candidate)) continue;
    let bytes;
    try { bytes = Buffer.from(candidate.replace(/-/g, '+').replace(/_/g, '/'), 'base64'); } catch { continue; }
    if (bytes.length < 6) continue;
    if (bytes[0] === 0xac && bytes[1] === 0xed && bytes[2] === 0x00 && bytes[3] === 0x05) return 'Java';
    if (bytes.length >= 9 && bytes.subarray(0, 9).equals(Buffer.from([0x00, 0x01, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff]))) return '.NET BinaryFormatter';
    if (bytes[0] === 0x80 && bytes[1] >= 2 && bytes[1] <= 5 && bytes[bytes.length - 1] === 0x2e) return 'Python pickle';
    if (bytes[0] === 0x04 && bytes[1] === 0x08 && /[\x30\x54\x46\x69\x22\x3a\x5b\x7b\x6f\x49\x75]/.test(String.fromCharCode(bytes[2]))) return 'Ruby Marshal';
    if (/^O:\d+:"[A-Za-z_\\][\w\\]*":\d+:\{/.test(bytes.toString('latin1'))) return 'PHP';
  }
  return null;
}

export async function checkSerialisedObjects(scanner, url, testId = 'SECP-SERIALISED') {
  const page = await scanner.request({ url, risk: SECURITY_RISK.PASSIVE, testId, note: 'the page, for what it hands the browser' });
  if (!page.allowed) return { skipped: true, decision: page.decision, findings: [] };
  const places = [];
  const rawCookies = page.headers?.getSetCookie?.() ?? (Array.isArray(page.responseHeaders?.['set-cookie'])
    ? page.responseHeaders['set-cookie'] : (typeof page.responseHeaders?.['set-cookie'] === 'string' ? page.responseHeaders['set-cookie'].split(/,(?=\s*[^;,=\s]+=)/) : []));
  for (const c of rawCookies) {
    const pair = String(c).split(';')[0];
    const at = pair.indexOf('=');
    if (at > 0) places.push({ where: `the cookie ${pair.slice(0, at).trim()}`, name: pair.slice(0, at).trim(), value: pair.slice(at + 1).trim() });
  }
  const html = String(page.responseText ?? '');
  for (const m of html.matchAll(/<input\b[^>]*>/gi)) {
    const tag = m[0];
    const name = /\bname\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1] ?? '';
    const value = /\bvalue\s*=\s*"([^"]*)"|\bvalue\s*=\s*'([^']*)'/i.exec(tag);
    if (!value || /^__VIEWSTATE/i.test(name)) continue;
    places.push({ where: `the form field ${name || '(unnamed)'}`, name, value: (value[1] ?? value[2] ?? '').replace(/&quot;/g, '"').replace(/&amp;/g, '&') });
  }
  for (const m of html.matchAll(/\bhref\s*=\s*["']([^"'#]*\?[^"'#]*)["']/gi)) {
    let link;
    try { link = new URL(m[1].replace(/&amp;/g, '&'), url); } catch { continue; }
    if (link.host !== new URL(url).host) continue;
    for (const [name, value] of link.searchParams) places.push({ where: `the parameter ${name} in a link to ${link.pathname}`, name, value });
  }
  const findings = [];
  const seen = new Set();
  for (const place of places) {
    const format = serialisedFormat(place.value);
    if (!format || seen.has(place.where)) continue;
    seen.add(place.where);
    findings.push({
      category: 'InsecureDeserialisation',
      subject: `serialised:${place.where}`,
      title: `A serialised ${format} object is handed to the browser`,
      endpoint: new URL(url).pathname, httpMethod: 'GET', parameter: place.name,
      description: `${place.where} carries a ${format} serialised object, recognised by its format header. The server deserialises `
        + 'it when the browser sends it back, so the object\'s contents are under the client\'s control. Whether the server '
        + 'checks a signature first, and which classes it will build, was not tested: no altered value was sent.',
      impact: 'Deserialising client-supplied objects can let an attacker build objects whose side effects run code on the server.',
      remediation: 'Keep state on the server and give the browser an identifier, or use a data-only format such as JSON with a schema. '
        + 'If an object must travel, sign it and verify the signature before deserialising.',
      cwe: 'CWE-502', cweConfidence: 'likely',
      owaspWebCategory: 'A08:2021',
      severityFactors: new SeverityFactors('difficult', 'severe', 'none', 'nonSensitive', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }),
      exchanges: [page]
    });
  }
  if (findings.length > 0) return { skipped: false, findings };
  return { skipped: false, findings: [], ok: true,
           detail: `${plural(places.length, 'cookie, field or link parameter')} read; none carries a serialised object` };
}

/**
 * Cloud storage the page links to that lists its contents to anyone (SEC-079).
 *
 * Reads S3, Google Cloud Storage and Azure Blob addresses out of the page and asks each for
 * its listing. The bucket is another host: the scope decides whether it may be asked, and a
 * bucket outside the scope is reported as not checked, never as private.
 */
export function storageBucketsIn(html) {
  const found = new Map();
  const text = String(html ?? '');
  for (const m of text.matchAll(/https?:\/\/([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com\//gi)) found.set(`https://${m[1].toLowerCase()}.s3.amazonaws.com/`, 's3');
  for (const m of text.matchAll(/https?:\/\/s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com\/([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])\//gi)) found.set(`https://s3.amazonaws.com/${m[1].toLowerCase()}/`, 's3');
  for (const m of text.matchAll(/https?:\/\/storage\.googleapis\.com\/([a-z0-9][a-z0-9._-]{1,61}[a-z0-9])\//gi)) found.set(`https://storage.googleapis.com/${m[1].toLowerCase()}/`, 'gcs');
  for (const m of text.matchAll(/https?:\/\/([a-z0-9]{3,24})\.blob\.core\.windows\.net\/([a-z0-9-]{3,63})\//gi)) found.set(`https://${m[1].toLowerCase()}.blob.core.windows.net/${m[2].toLowerCase()}?restype=container&comp=list`, 'azure');
  return [...found].map(([listing, kind]) => ({ listing, kind }));
}

export async function checkStorageListing(scanner, url, testId = 'SECP-BUCKETS', options = {}) {
  const page = await scanner.request({ url, risk: SECURITY_RISK.PASSIVE, testId, note: 'the page, for storage it links to' });
  if (!page.allowed) return { skipped: true, decision: page.decision, findings: [] };
  const buckets = storageBucketsIn(page.responseText).map(b => ({ ...b, listing: options.rewrite ? options.rewrite(b.listing) : b.listing }));
  if (buckets.length === 0) return { skipped: false, findings: [], ok: true, detail: 'the page links to no cloud storage bucket' };
  const findings = [];
  const notAsked = [];
  const observations = [];
  for (const bucket of buckets) {
    const answer = await scanner.request({ url: bucket.listing, risk: SECURITY_RISK.PASSIVE, testId, note: 'the bucket\'s listing, without credentials' });
    if (!answer.allowed) { notAsked.push(bucket.listing); continue; }
    const body = String(answer.responseText ?? '');
    const lists = answer.status === 200 && /<(?:ListBucketResult|EnumerationResults)\b/.test(body);
    const keys = [...body.matchAll(/<(?:Key|Name)>([^<]{1,200})<\/(?:Key|Name)>/g)].map(m => m[1]);
    observations.push({ bucket: bucket.listing, status: answer.status ?? null, lists });
    if (!lists) continue;
    findings.push({
      category: 'PublicStorageListing',
      subject: `bucket:${bucket.listing}`,
      title: 'A storage bucket the page uses lists its contents to anyone',
      endpoint: new URL(url).pathname, httpMethod: 'GET', parameter: bucket.listing,
      description: `The page links to ${bucket.kind === 's3' ? 'an S3' : bucket.kind === 'gcs' ? 'a Google Cloud Storage' : 'an Azure Blob'} bucket, and asking `
        + `${bucket.listing} without credentials returned its listing (${keys.length} name${keys.length === 1 ? '' : 's'} on the first page, `
        + `for example ${keys.slice(0, 3).map(k => `"${k}"`).join(', ') || 'none'}). Anyone can enumerate every file, not only those the page links to.`,
      impact: 'Files never meant to be public — exports, backups, other customers\' uploads — can be found and downloaded.',
      remediation: 'Remove public list permission from the bucket; serve files through signed, expiring addresses.',
      cwe: 'CWE-732', cweConfidence: 'confirmed',
      owaspWebCategory: 'A01:2021',
      severityFactors: new SeverityFactors('trivial', 'serious', 'none', 'personalData', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [page, answer]
    });
  }
  if (findings.length > 0) return { skipped: false, findings, observations };
  if (notAsked.length === buckets.length) {
    return { skipped: false, findings: [], inconclusive: true, observations,
             reason: `The page links to ${plural(buckets.length, 'storage bucket')} (${notAsked.join(', ')}) outside the scan's scope; add the storage host to the scope to have its listing checked.` };
  }
  return { skipped: false, findings: [], ok: true, observations,
           detail: `${plural(buckets.length - notAsked.length, 'bucket')} asked for a listing without credentials; none gave one${notAsked.length ? `; ${notAsked.length} outside the scope not asked` : ''}` };
}
