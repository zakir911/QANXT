/**
 * Other names for the same thing.
 *
 * An application is reached by more addresses than the ones it links to: the host with and
 * without `www.`, an API's older version still deployed beside the new one, a protected path
 * spelt in capitals or with a doubled slash, a sign-in endpoint kept for an old mobile client.
 * Each is a door the crawl never walked through, so nothing asked of the mapped addresses was
 * asked of it.
 *
 * Every question here is decided by a comparison rather than a status: the variant is judged
 * against what the canonical address answered, and against a control that cannot exist, so an
 * application that answers 200 to every address is reported as unanswerable, never as clean
 * and never as vulnerable.
 */
import { SECURITY_RISK } from './scope-guard.mjs';
import { SeverityFactors, confidenceFrom } from './severity.mjs';
import { at } from './target-url.mjs';
import { authHeaders } from './credentials.mjs';

const textOf = r => (typeof r?.responseText === 'string' ? r.responseText
  : typeof r?.responseBody === 'string' ? r.responseBody
  : r?.responseBody != null ? JSON.stringify(r.responseBody) : '');
const ok2xx = r => r?.allowed && r.status >= 200 && r.status < 300;
const refused = r => r?.allowed && [401, 403].includes(r.status);
const SIGN_IN_PAGE = /<input[^>]+type=["']?password|\bsign[ -]?in\b|\blog[ -]?in\b/i;
const locationOf = r => String(r?.responseHeaders?.location ?? r?.headers?.get?.('location') ?? '');
/**
 * The variant as it must reach the server: joined to the origin as written. `at()` resolves a
 * path the way a browser resolves a link, which reads `//admin` as the host `admin`, and that
 * spelling would then be refused by the scope guard and never asked.
 */
const raw = (baseUrl, path) => new URL(baseUrl).origin + path;
const isIp = host => /^[\d.]+$/.test(host) || host.includes(':');

// ---- DEP-010: www and the bare host ---------------------------------------------------------

/**
 * Whether the host with and without `www.` both serve the application, rather than one sending
 * every request to the other. Two live addresses split cookies, HSTS and bookmarks between
 * them; one of them is usually missing from the certificate, the monitoring or the firewall.
 *
 * Not asked of an IP address, `localhost` or a single-label name, which have no www form.
 * `variantUrl` exists for tests, which cannot make DNS answer for `www.127.0.0.1`.
 */
export async function checkHostVariants(scanner, baseUrl, { variantUrl = null, testId = 'SECP-HOST-VARIANTS' } = {}) {
  let main;
  try { main = new URL(baseUrl); } catch { return { skipped: false, findings: [], inconclusive: true, reason: `${baseUrl} is not an address.` }; }
  const host = main.hostname;
  let variant;
  if (variantUrl) variant = new URL(variantUrl);
  else {
    if (isIp(host) || host === 'localhost' || !host.includes('.')) {
      return { skipped: false, findings: [], inconclusive: true,
               reason: `${host} has no www form, so there is no second address to compare.` };
    }
    variant = new URL(main.toString());
    variant.hostname = host.startsWith('www.') ? host.slice(4) : `www.${host}`;
  }
  const ask = (url, note) => scanner.request({ url, risk: SECURITY_RISK.PASSIVE, testId, note });
  const first = await ask(main.origin + '/', 'the application\'s own address');
  if (!first.allowed) return { skipped: true, decision: first.decision, findings: [] };
  const second = await ask(variant.origin + '/', host.startsWith('www.') ? 'the same host without www.' : 'the same host with www.');
  if (!second.allowed) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${variant.host} is outside the scan's scope, so whether it serves the application too was not asked. `
               + 'Add it to the allowed domains to have it compared.' };
  }
  if (!second.status) {
    return { skipped: false, findings: [], ok: true, detail: `nothing answers at ${variant.host}, so the application has one address` };
  }
  const redirectsTo = (r, target) => {
    if (!(r.status >= 300 && r.status < 400)) return false;
    try { return new URL(locationOf(r), r.url ?? target).host === target; } catch { return false; }
  };
  if (redirectsTo(second, main.host)) {
    return { skipped: false, findings: [], ok: true, detail: `${variant.host} answers ${second.status} to ${main.host}, so there is one main address` };
  }
  if (redirectsTo(first, variant.host)) {
    return { skipped: false, findings: [], ok: true, detail: `${main.host} answers ${first.status} to ${variant.host}, which is the main address` };
  }
  if (!(ok2xx(first) && ok2xx(second) && textOf(second).trim().length > 0)) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${main.host} answered ${first.status} and ${variant.host} answered ${second.status}, which is neither one address redirecting to the other nor both serving content.` };
  }
  return { skipped: false, findings: [{
    category: 'DuplicateHost', subject: `host-variants:${main.host}`,
    title: `The application is served at both ${main.host} and ${variant.host}`,
    endpoint: '/', httpMethod: 'GET', parameter: variant.host,
    description: `GET ${main.origin}/ answered ${first.status} and GET ${variant.origin}/ answered ${second.status} with content, and neither `
      + 'redirects to the other. The application has two live addresses.',
    impact: 'Sessions, cookies and HSTS are held per host, so a user moving between the two is signed out or loses '
      + 'transport protection on one; one of the two is often left out of the certificate, the monitoring or the firewall rules.',
    remediation: `Choose one address and answer every request to the other with a 301 to the same path on it.`,
    cwe: 'CWE-16', cweConfidence: 'likely', owaspWebCategory: 'A05:2021', owaspApiCategory: 'API8:2023',
    severityFactors: new SeverityFactors('difficult', 'minimal', 'none', 'none', 'public'),
    confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
    exchanges: [first, second]
  }] };
}

// ---- SEC-063: older versions of a versioned API ---------------------------------------------

/** `/api/v3/orders/1` → { prefix: '/api/', version: 3, rest: 'orders/1' }; null when unversioned. */
export function versionOf(path) {
  const m = /^(.*?\/)v(\d{1,2})(\/.*)?$/i.exec(String(path ?? ''));
  if (!m) return null;
  const version = Number(m[2]);
  return { prefix: m[1], version, rest: (m[3] ?? '/').replace(/^\//, ''), letter: path.charAt(m[1].length) };
}

/**
 * Whether an API that is reached at `/v3/` still answers at `/v2/` or `/v1/`, and whether the
 * older one refuses what the current one refuses.
 *
 * Decided against two things: the current version asked the same way (signed out), and a
 * version that cannot exist (`v97`). An application answering 200 at `v97` answers at every
 * version, so nothing can be said. An older version answering with JSON where the current one
 * refuses is the finding that matters: the authorisation was added in the new release only.
 * An older version merely still answering is reported at Low, because retired releases stop
 * receiving the fixes the current one gets.
 */
export async function checkOldApiVersions(scanner, baseUrl, { endpoints = [], testId = 'SECP-OLD-API' } = {}) {
  const seen = new Map();
  for (const path of endpoints) {
    const v = versionOf(String(path).split('?')[0]);
    if (!v || v.version < 2 || /[{}]/.test(v.rest)) continue;
    const key = `${v.prefix}${v.rest}`;
    if (!seen.has(key)) seen.set(key, { ...v, path: String(path).split('?')[0] });
  }
  if (seen.size === 0) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'No mapped API address carries a version above 1 (/v2/ or later) without a placeholder, so there is no older version to ask for.' };
  }
  const ask = (path, note) => scanner.request({ url: at(baseUrl, path), risk: SECURITY_RISK.PASSIVE, as: 'unauthenticated', testId, note });
  const findings = [];
  const observations = [];
  let anyAnswered = false;
  for (const v of [...seen.values()].slice(0, 5)) {
    const pathAt = n => `${v.prefix}${v.letter}${n}/${v.rest}`;
    const current = await ask(v.path, 'the current version, signed out');
    if (!current.allowed) return { skipped: true, decision: current.decision, findings: [] };
    const control = await ask(pathAt(97), 'a version that cannot exist');
    if (ok2xx(control)) {
      observations.push({ path: v.path, catchAll: true });
      continue;
    }
    anyAnswered = true;
    for (let n = v.version - 1; n >= 1; n--) {
      const older = await ask(pathAt(n), `version ${n} of the same address, signed out`);
      observations.push({ path: pathAt(n), status: older.status });
      if (!ok2xx(older)) continue;
      let json = true;
      try { JSON.parse(textOf(older)); } catch { json = false; }
      if (!json) continue;
      const bypass = refused(current);
      findings.push({
        category: bypass ? 'MissingAuthorization' : 'RetiredApiVersion',
        subject: `old-api:${v.prefix}${v.rest}:v${n}`,
        title: bypass ? `An older API version answers without signing in where the current one refuses (${pathAt(n)})`
          : `An older API version is still served (${pathAt(n)})`,
        endpoint: pathAt(n), httpMethod: 'GET',
        description: bypass
          ? `GET ${v.path} signed out answered ${current.status}, and GET ${pathAt(n)} signed out answered ${older.status} with JSON. `
            + 'The older release serves what the current one protects.'
          : `GET ${pathAt(n)} answered ${older.status} with JSON beside the current ${v.path}, while version 97 answered ${control.status ?? 'nothing'}, `
            + 'so the application does answer by version and this one is still deployed.',
        impact: bypass ? 'Anyone can read through the old version what the current version requires an account for.'
          : 'A retired release does not receive the fixes the current one gets, and is rarely watched.',
        remediation: bypass ? `Remove version ${n}, or apply the current version's authorisation to it.`
          : `Retire version ${n}: answer 410 Gone, or route it to the current version.`,
        cwe: bypass ? 'CWE-862' : 'CWE-1059', cweConfidence: bypass ? 'confirmed' : 'likely',
        owaspWebCategory: bypass ? 'A01:2021' : 'A05:2021', owaspApiCategory: 'API9:2023',
        severityFactors: bypass ? new SeverityFactors('trivial', 'serious', 'none', 'personalData', 'public')
          : new SeverityFactors('difficult', 'minimal', 'none', 'nonSensitive', 'public'),
        confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: bypass }),
        exchanges: [current, control, older]
      });
      break;
    }
  }
  if (findings.length > 0) return { skipped: false, findings, observations };
  if (!anyAnswered) {
    return { skipped: false, findings: [], inconclusive: true, observations,
             reason: 'The application answered 200 at version 97, which cannot exist, so an older version answering says nothing.' };
  }
  return { skipped: false, findings: [], ok: true, observations,
           detail: `no older version of ${[...seen.values()].map(v => v.path).slice(0, 5).join(', ')} answers with JSON` };
}

// ---- SEC-047: the same protected path, spelt differently ------------------------------------

/** The spellings a router and the rule in front of it most often disagree about. */
export function pathVariants(path) {
  const p = String(path ?? '').split('?')[0];
  if (!p.startsWith('/') || p === '/') return [];
  const segments = p.split('/');
  const last = segments[segments.length - 1];
  const out = new Set([
    p.toUpperCase(),
    `/${p}`.replace(/^\/\/+/, '//'),
    p.endsWith('/') ? p.slice(0, -1) : `${p}/`,
    // `/./x` is not here: URL parsing collapses it to `/x` before the request leaves.
    p.replace(/\/([a-z])([^/]*)$/, (_, c, r) => `/${c.toUpperCase()}${r}`),
    `${p};.css`,
    last ? p.replace(/\/([^/])([^/]*)$/, (_, c, r) => `/%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}${r}`) : p
  ]);
  out.delete(p);
  return [...out];
}

/**
 * Whether a page that is refused signed out can be read signed out by spelling its path
 * differently: in capitals, with a doubled slash, a trailing slash, `/./`, a `;.css` suffix or
 * its first letter percent-encoded. A rule written for `/admin` and a router that also serves
 * `/ADMIN` or `//admin` is the classic shape.
 *
 * Decided by three readings: the page signed in (what the protected content is), the page
 * signed out (it must be refused, or there is nothing to bypass), and each variant signed out.
 * A variant counts only if it answers 2xx, is not a sign-in page, and carries the signed-in
 * page's own title or heading. A variant that answers like an address that cannot exist (the
 * control) is a catch-all and proves nothing.
 */
export async function checkPathVariants(scanner, baseUrl, { path, actor = null, testId = 'SECA-PATH-VARIANTS' }) {
  const variants = pathVariants(path);
  if (variants.length === 0) return { skipped: false, findings: [], inconclusive: true, reason: `${path} has no other spelling to try.` };
  if (!actor) return { skipped: false, findings: [], inconclusive: true, reason: 'No account signed in, so the protected page could not be read to recognise it.' };
  const signedIn = await scanner.request({ url: at(baseUrl, path), risk: SECURITY_RISK.PASSIVE, headers: authHeaders(actor), as: actor.label, testId, note: 'the page signed in' });
  if (!signedIn.allowed) return { skipped: true, decision: signedIn.decision, findings: [] };
  const signedOut = await scanner.request({ url: at(baseUrl, path), risk: SECURITY_RISK.PASSIVE, as: 'unauthenticated', testId, note: 'the page signed out' });
  const outText = textOf(signedOut);
  const outRefused = refused(signedOut) || (signedOut.status >= 300 && signedOut.status < 400) || (ok2xx(signedOut) && SIGN_IN_PAGE.test(outText));
  if (!outRefused) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${path} answered ${signedOut.status} signed out without asking for a sign-in, so there is no refusal for a different spelling to get round.` };
  }
  const marker = (/<title>([^<]{3,})<\/title>/i.exec(textOf(signedIn)) ?? /<h1[^>]*>([^<]{3,})<\/h1>/i.exec(textOf(signedIn)) ?? [])[1]?.trim();
  if (!ok2xx(signedIn) || !marker) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${path} signed in answered ${signedIn.status} without a title or heading of its own, so a variant's content could not be recognised as the protected page.` };
  }
  const control = await scanner.request({ url: at(baseUrl, '/qanxt-no-such-page-7c1e/'), risk: SECURITY_RISK.PASSIVE, as: 'unauthenticated', testId, note: 'an address that cannot exist' });
  const controlText = textOf(control);
  const exchanges = [signedIn, signedOut, control];
  for (const variant of variants) {
    const r = await scanner.request({ url: raw(baseUrl, variant), risk: SECURITY_RISK.PASSIVE, as: 'unauthenticated', testId, note: `${path} spelt ${variant}, signed out` });
    if (!r.allowed) continue;
    exchanges.push(r);
    const body = textOf(r);
    if (!ok2xx(r) || SIGN_IN_PAGE.test(body) || !body.includes(marker)) continue;
    if (ok2xx(control) && controlText.includes(marker)) {
      return { skipped: false, findings: [], inconclusive: true,
               reason: `An address that cannot exist answered with "${marker}" too, so a variant answering with it proves nothing.` };
    }
    return { skipped: false, findings: [{
      category: 'AuthorizationBypass', subject: `path-variant:${path}`,
      title: `A protected page is served signed out when its path is spelt ${variant}`,
      endpoint: path, httpMethod: 'GET', parameter: variant,
      description: `GET ${path} signed out was refused (${signedOut.status}), and GET ${variant} signed out answered ${r.status} with the `
        + `page's own content ("${marker}"). The rule that protects the page and the router that serves it read the path differently.`,
      impact: 'Anyone can read the protected page without an account.',
      remediation: 'Apply authorisation in the application to the resolved route rather than to the raw path, and normalise '
        + 'case, slashes and encoding before any rule is matched.',
      cwe: 'CWE-863', cweConfidence: 'confirmed', owaspWebCategory: 'A01:2021', owaspApiCategory: 'API5:2023',
      severityFactors: new SeverityFactors('trivial', 'serious', 'none', 'personalData', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges
    }] };
  }
  return { skipped: false, findings: [], ok: true,
           detail: `${path} stays refused signed out under ${variants.length} other spellings (${variants.join(', ')})` };
}

// ---- SEC-029: sign-in endpoints nobody linked to -------------------------------------------

export const SIGN_IN_CANDIDATES = ['/api/login', '/api/auth/login', '/api/v1/login', '/api/v1/auth/login', '/api/token',
  '/mobile/login', '/m/login', '/api/mobile/login', '/login.php', '/legacy/login', '/old/login', '/auth/login'];
const AUTH_ANSWER = /invalid|incorrect|wrong|unauthori[sz]ed|bad credentials|authentication failed|not recognised|password/i;

/**
 * Whether the application keeps sign-in endpoints beside the one its pages use: an API login
 * for a mobile client, a `.php` page from an older release. Each is a second place to guess
 * passwords that the lockout and rate checks, asked of the declared sign-in, never reach.
 *
 * A candidate counts as a sign-in endpoint when one wrong attempt is answered as a sign-in
 * answers (401, or 400/200 whose body talks about credentials) while a path that cannot exist
 * answers 404. Found ones are then sent repeated wrong attempts — `attempts`, bounded — and a
 * finding is made only for one that never slows down, refuses or locks.
 */
export async function checkUndeclaredSignIn(scanner, baseUrl, { declared = [], username = 'qanxt-nobody', attempts = 8, testId = 'SECA-UNDECLARED-SIGNIN' } = {}) {
  const known = new Set(declared.map(d => String(d).split('?')[0].toLowerCase()));
  const control = await scanner.request({ url: at(baseUrl, '/api/qanxt-no-such-login-4b2d'), method: 'POST', risk: SECURITY_RISK.ACTIVE, isAuthentication: true,
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: 'qanxt-wrong' }), as: 'unauthenticated', testId, note: 'an address that cannot exist' });
  if (!control.allowed) return { skipped: true, decision: control.decision, findings: [] };
  if (ok2xx(control) || control.status === 401) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `A sign-in sent to an address that cannot exist answered ${control.status}, so no other address can be told apart from it.` };
  }
  const found = [];
  const observations = [];
  for (const path of SIGN_IN_CANDIDATES) {
    if (known.has(path)) continue;
    const r = await scanner.request({ url: at(baseUrl, path), method: 'POST', risk: SECURITY_RISK.ACTIVE, isAuthentication: true,
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, email: username, password: 'qanxt-wrong' }),
      as: 'unauthenticated', testId, note: 'one wrong sign-in at an address the pages do not use' });
    if (!r.allowed) continue;
    observations.push({ path, status: r.status });
    const body = textOf(r);
    if (r.status === 401 || ([400, 200, 422].includes(r.status) && AUTH_ANSWER.test(body) && !/<html/i.test(body))) found.push({ path, first: r });
  }
  if (found.length === 0) {
    return { skipped: false, findings: [], ok: true, observations,
             detail: `none of ${SIGN_IN_CANDIDATES.length} usual alternative sign-in addresses answers as a sign-in` };
  }
  const findings = [];
  for (const { path, first } of found.slice(0, 3)) {
    const statuses = [first.status];
    const exchanges = [control, first];
    let slowed = false;
    for (let i = 1; i < attempts; i++) {
      const r = await scanner.request({ url: at(baseUrl, path), method: 'POST', risk: SECURITY_RISK.ACTIVE, isAuthentication: true,
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, email: username, password: `qanxt-wrong-${i}` }),
        as: 'unauthenticated', testId, note: `wrong sign-in ${i + 1} of ${attempts}` });
      if (!r.allowed) break;
      statuses.push(r.status);
      exchanges.push(r);
      if (r.status === 429 || r.status === 423 || /locked|too many|try again later/i.test(textOf(r))) { slowed = true; break; }
    }
    observations.push({ path, signIn: true, statuses, slowed });
    if (slowed || statuses.length < attempts) continue;
    findings.push({
      category: 'NoAccountLockout', subject: `undeclared-signin:${path}`,
      title: `A sign-in endpoint the pages do not use accepts unlimited guesses (${path})`,
      endpoint: path, httpMethod: 'POST',
      description: `POST ${path} answers a wrong password as a sign-in does (${first.status}) while an address that cannot exist answers `
        + `${control.status}. ${attempts} wrong attempts in a row were answered ${[...new Set(statuses)].join('/')}, with no 429, lockout or delay.`,
      impact: 'Passwords can be guessed here without the limits the main sign-in may have.',
      remediation: 'Remove sign-in endpoints that no client uses, and apply the same throttling and lockout to every one that remains.',
      cwe: 'CWE-307', cweConfidence: 'confirmed', owaspWebCategory: 'A07:2021', owaspApiCategory: 'API2:2023',
      severityFactors: new SeverityFactors('straightforward', 'serious', 'none', 'credentials', 'public'),
      confidence: confidenceFrom({ reproduced: true, corroborated: true, unambiguous: true }),
      exchanges
    });
  }
  if (findings.length > 0) return { skipped: false, findings, observations };
  return { skipped: false, findings: [], ok: true, observations,
           detail: `${found.map(f => f.path).join(', ')} answer${found.length === 1 ? 's' : ''} as a sign-in and slow${found.length === 1 ? 's' : ''} down repeated guesses` };
}
