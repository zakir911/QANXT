/**
 * OAuth and OpenID Connect sign-in, asked of the authorize link the application itself offers.
 *
 * Nothing here guesses that an application uses OAuth. The application's own pages are read
 * for a link or form carrying `response_type` and `client_id`, which is the authorize request;
 * with none, the check says so and stops.
 *
 * Two questions, each decided by the identity provider's own answer or by the link itself:
 * - `state`: an authorize request without one cannot tie the answer that comes back to the
 *   browser that asked, so a sign-in can be forced on someone (login CSRF). Read off the link.
 *   For a code flow without PKCE the same link is noted, because then `state` is all there is.
 * - `redirect_uri`: the same request with the address swapped for a host that does not exist.
 *   The provider redirecting there would hand the code to whoever owns that host. The control is
 *   the request as the application sends it, which must not be refused, or a refusal of the
 *   changed one proves nothing. Only asked when the provider is in scope; the redirect is read,
 *   never followed.
 */

import { SECURITY_RISK } from './scope-guard.mjs';
import { SeverityFactors, confidenceFrom } from './severity.mjs';
import { at } from './target-url.mjs';

export const FOREIGN_CALLBACK = 'https://qanxt-oauth-probe.invalid/callback';

/** The authorize requests a page offers: links and GET forms carrying response_type and client_id. */
export function authorizeRequestsIn(html, pageUrl) {
  const found = new Set();
  const text = String(html ?? '').replace(/&amp;/g, '&');
  for (const m of text.matchAll(/\bhref\s*=\s*["']([^"']+)["']/gi)) {
    try {
      const u = new URL(m[1], pageUrl);
      if (u.searchParams.has('response_type') && u.searchParams.has('client_id')) found.add(u.toString());
    } catch { /* not an address */ }
  }
  for (const form of text.match(/<form\b[\s\S]*?<\/form>/gi) ?? []) {
    const open = /<form\b[^>]*>/i.exec(form)[0];
    if (/method\s*=\s*["']?post/i.test(open)) continue;
    const a = /action\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(open);
    const action = a ? (a[1] ?? a[2] ?? a[3]) : null;
    if (!action) continue;
    const params = {};
    for (const input of form.match(/<input\b[^>]*>/gi) ?? []) {
      const name = /name\s*=\s*["']?([^"'\s>]+)/i.exec(input)?.[1];
      const v = /value\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(input);
      const value = v ? (v[1] ?? v[2] ?? v[3]) : '';
      if (name) params[name] = value;
    }
    if (!params.response_type || !params.client_id) continue;
    try { const u = new URL(action, pageUrl); for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v); found.add(u.toString()); } catch { /* skip */ }
  }
  return [...found];
}

const locationOf = r => String(r?.headers?.get?.('location') ?? r?.responseHeaders?.location ?? '');

export async function checkOAuthAuthorize(scanner, baseUrl, { pages = ['/'], testId = 'SECA-OAUTH' } = {}) {
  const requests = [];
  for (const [i, page] of [...new Set(pages)].slice(0, 4).entries()) {
    const r = await scanner.request({ url: at(baseUrl, page), risk: SECURITY_RISK.PASSIVE, as: 'unauthenticated', testId: `${testId}:page-${i}`,
      note: 'a page the sign-in may start from, read for an authorize link' });
    if (!r.allowed) continue;
    for (const u of authorizeRequestsIn(r.responseText, at(baseUrl, page))) if (!requests.includes(u)) requests.push(u);
  }
  if (requests.length === 0) {
    return { skipped: false, findings: [], inconclusive: true, reason: 'No page read offers an OAuth or OpenID Connect authorize link, so this application was not asked.' };
  }
  const authorize = new URL(requests[0]);
  const findings = [];
  const notes = [];
  const endpoint = `${authorize.origin}${authorize.pathname}`;
  const flow = authorize.searchParams.get('response_type');

  if (!authorize.searchParams.get('state')) {
    const pkce = authorize.searchParams.has('code_challenge');
    findings.push({
      category: 'OAuthMissingState', subject: `oauth-state:${endpoint}`,
      title: 'The sign-in request to the identity provider carries no state value',
      endpoint, httpMethod: 'GET', parameter: 'state', observedAsRole: 'unauthenticated',
      description: `The application starts sign-in with ${endpoint}?response_type=${flow}&client_id=${authorize.searchParams.get('client_id')}… and no state parameter, `
        + `so the answer that comes back cannot be tied to the browser that asked${pkce ? '' : '. There is no code_challenge either, so nothing else binds it'}.`,
      impact: 'Someone can send a victim through a sign-in that ends in the attacker\'s account, and see whatever the victim then enters.',
      remediation: 'Send a fresh, unguessable state with every authorize request and refuse a callback whose state does not match; use PKCE for code flows.',
      cwe: 'CWE-352', cweConfidence: 'likely', owaspApiCategory: 'API2:2023', owaspWebCategory: 'A07:2021',
      severityFactors: new SeverityFactors('difficult', 'limited', 'none', 'personalData', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }),
      exchanges: []
    });
  } else {
    notes.push('the authorize request carries a state value');
  }

  const ask = (url, suffix, note) => scanner.request({ url, risk: SECURITY_RISK.ACTIVE, as: 'unauthenticated', testId: `${testId}:${suffix}`, note });
  const control = await ask(authorize.toString(), 'control', 'the authorize request as the application sends it');
  if (!control.allowed) {
    notes.push(`the identity provider at ${authorize.origin} is outside the scope, so a changed redirect_uri was not sent`);
  } else if (control.status >= 400) {
    notes.push(`the authorize request as the application sends it answered ${control.status}, so a refusal of a changed one would say nothing`);
  } else {
    const swapped = new URL(authorize);
    swapped.searchParams.set('redirect_uri', FOREIGN_CALLBACK);
    const changed = await ask(swapped.toString(), 'redirect-uri', `the same request with redirect_uri changed to ${FOREIGN_CALLBACK}, a host that does not resolve`);
    const goesTo = locationOf(changed);
    let host = '';
    try { host = new URL(goesTo, swapped).host; } catch { host = ''; }
    if (changed.allowed && changed.status >= 300 && changed.status < 400 && host === new URL(FOREIGN_CALLBACK).host) {
      findings.push({
        category: 'OAuthRedirectUriNotValidated', subject: `oauth-redirect:${endpoint}`,
        title: 'The identity provider sends the sign-in answer to any redirect_uri it is given',
        endpoint, httpMethod: 'GET', parameter: 'redirect_uri', observedAsRole: 'unauthenticated',
        description: `The authorize request as the application sends it answered ${control.status}. With redirect_uri changed to ${FOREIGN_CALLBACK}, `
          + `it answered ${changed.status} with Location ${goesTo}: the provider redirects to an address nobody registered.`,
        impact: 'An attacker\'s link signs the victim in and delivers their authorization code or token to the attacker\'s host.',
        remediation: 'Register exact redirect URIs for each client and refuse any other, comparing the whole address, not a prefix.',
        cwe: 'CWE-601', cweConfidence: 'confirmed', owaspApiCategory: 'API2:2023', owaspWebCategory: 'A07:2021',
        severityFactors: new SeverityFactors('straightforward', 'severe', 'none', 'credentials', 'public'),
        confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
        exchanges: [control, changed]
      });
    } else {
      notes.push(`a changed redirect_uri answered ${changed.status}${goesTo ? ` to ${goesTo}` : ''}, not to the foreign host`);
    }
  }
  if (findings.length > 0) return { skipped: false, findings, notes };
  return { skipped: false, findings: [], ok: true, detail: notes.join('; ') };
}
