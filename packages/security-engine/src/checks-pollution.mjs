/**
 * Parameter pollution (SEC-011, WSTG-INPV-04).
 *
 * Three ways the same request can be read two ways, each decided by a control:
 *
 * - Duplicated parameters. Validation that reads one copy and a handler that reads another is how
 *   a refused value gets through. Asked only where there is something to get past: a value the
 *   application refuses when it is sent alone. The same value is then sent beside an accepted
 *   copy, both ways round, and must still be refused.
 * - Double encoding. A marker sent as `%253C` reaches a filter as `%3C` and should reach the
 *   application as that; one that comes back as `<` was decoded twice, so a filter that checks the
 *   once-decoded value checks the wrong thing.
 * - A mismatched content type. A JSON endpoint that accepts the same body labelled text/plain, or
 *   sent as a form, can be written to by a form on another site, because neither needs a preflight.
 *   A garbage body sent the same way first, so an endpoint that ignores its body is not mistaken
 *   for one that parses it.
 */

import { randomBytes } from 'node:crypto';
import { SECURITY_RISK } from './scope-guard.mjs';
import { SeverityFactors, confidenceFrom } from './severity.mjs';
import { authHeaders } from './credentials.mjs';
import { at } from './target-url.mjs';
import { stateChangeAccepted } from './checks-request.mjs';

const asWhoever = actor => (actor ? { headers: authHeaders(actor), as: actor.label } : { as: 'unauthenticated' });
const enc = encodeURIComponent;

/** The address with the parameter replaced by the raw, already-encoded pairs given. */
export function withPairs(baseUrl, path, parameter, pairs) {
  const raw = String(path);
  const cut = raw.indexOf('?');
  const pathname = cut === -1 ? raw : raw.slice(0, cut);
  const kept = (cut === -1 ? '' : raw.slice(cut + 1)).split('&').filter(Boolean)
    .filter(pair => { try { return decodeURIComponent(pair.split('=')[0]) !== parameter; } catch { return true; } })
    .map(pair => pair.replace(/=(\{v\}|%7Bv%7D)$/i, '='));
  return at(baseUrl, `${pathname}?${[...kept, ...pairs.map(v => `${enc(parameter)}=${v}`)].join('&')}`);
}

const refused = r => r.status === 400 || r.status === 422 || r.status === 403;
const accepted = r => r.status >= 200 && r.status < 300;

export async function checkParameterPollution(scanner, { baseUrl, path, parameter, actor = null, testId = 'SECA-HPP' }) {
  const who = asWhoever(actor);
  const marker = `qanxt${randomBytes(3).toString('hex')}`;
  const send = (pairs, id, note) => scanner.request({ url: withPairs(baseUrl, path, parameter, pairs), risk: SECURITY_RISK.ACTIVE, testId: `${testId}:${id}`, ...who, note });
  const good = await send([enc(marker)], 'good', 'a plain value, as a control');
  if (!good.allowed) return { skipped: true, decision: good.decision, findings: [] };
  if (!accepted(good)) return { skipped: false, findings: [], inconclusive: true, reason: `'${parameter}' answered ${good.status} to a plain value, so there is no accepted answer to compare with.` };

  const findings = [];
  const notes = [];
  const exchanges = [good];

  // Duplicates: only where a value is refused alone.
  let gate = null;
  for (const bad of [`${marker}'"<>`, `-1${marker}`, `${marker}${'x'.repeat(600)}`]) {
    const alone = await send([enc(bad)], 'bad-alone', 'a value the application may refuse, alone');
    if (!alone.allowed) break;
    if (refused(alone)) { gate = { bad, alone }; break; }
  }
  if (!gate) notes.push(`no value tried was refused when sent alone, so a duplicate had nothing to slip past`);
  else {
    exchanges.push(gate.alone);
    const lastWins = await send([enc(marker), enc(gate.bad)], 'good-then-bad', 'an accepted copy first, the refused value second');
    const firstWins = await send([enc(gate.bad), enc(marker)], 'bad-then-good', 'the refused value first, an accepted copy second');
    exchanges.push(lastWins, firstWins);
    // The refused value's own text must reach the answer: acceptance alone may mean the handler used the good copy.
    const leaked = [lastWins, firstWins].filter(r => r.allowed && accepted(r) && containsBad(r.responseText, gate.bad, marker));
    if (leaked.length > 0) {
      findings.push({
        category: 'ParameterPollution', subject: `ParameterPollution:${new URL(at(baseUrl, path)).pathname}:${parameter}`,
        title: `A refused value for '${parameter}' is accepted when a second copy is sent beside it`,
        endpoint: new URL(at(baseUrl, path)).pathname, httpMethod: 'GET', parameter,
        description: `Sent alone, the value was refused (${gate.alone.status}). Sent ${leaked.map(r => (r === lastWins ? 'after an accepted copy' : 'before an accepted copy')).join(' and ')}, it was accepted (${leaked.map(r => r.status).join(', ')}) and appears in the answer, so what checks '${parameter}' and what uses it read different copies.`,
        impact: 'Any rule enforced on this parameter, validation or a filter in front of the application, can be stepped round by sending it twice.',
        remediation: `Refuse a request that carries '${parameter}' more than once, or make the check and the code read the same copy.`,
        cwe: 'CWE-235', cweConfidence: 'confirmed', owaspWebCategory: 'A03:2021',
        severityFactors: new SeverityFactors('straightforward', 'limited', actor ? 'authenticatedUser' : 'none', 'nonSensitive', actor ? 'authenticatedUsers' : 'public'),
        confidence: confidenceFrom({ reproduced: leaked.length === 2, corroborated: true, unambiguous: true }), exchanges: [...exchanges]
      });
    } else notes.push(`a value refused alone (${gate.alone.status}) was still refused or not used beside an accepted copy (${lastWins.status}, ${firstWins.status})`);
  }

  // Double encoding: needs the value to come back at all.
  const twice = await send([`${marker}%253Cb%253E`], 'double-encoded', 'a marker with a double-encoded angle bracket');
  if (twice.allowed) {
    exchanges.push(twice);
    const raw = twice.responseText.includes(`${marker}<b>`);
    const escaped = twice.responseText.includes(`${marker}&lt;b&gt;`);
    if (raw || escaped) {
      findings.push({
        category: 'DoubleDecoding', subject: `DoubleDecoding:${new URL(at(baseUrl, path)).pathname}:${parameter}`,
        title: `'${parameter}' is decoded twice`,
        endpoint: new URL(at(baseUrl, path)).pathname, httpMethod: 'GET', parameter,
        description: `${marker}%253Cb%253E was sent; decoded once that is ${marker}%3Cb%3E, and the answer shows ${raw ? `${marker}<b> unescaped` : `${marker}&lt;b&gt;, decoded a second time and then escaped`}.`,
        impact: 'A filter or validator that inspects the value after one decoding sees harmless text, and the application acts on what a second decoding produces.',
        remediation: 'Decode request values exactly once, in one place, before any check runs.',
        cwe: 'CWE-174', cweConfidence: 'confirmed', owaspWebCategory: 'A03:2021',
        severityFactors: new SeverityFactors(raw ? 'straightforward' : 'difficult', raw ? 'limited' : 'minimal', 'none', 'nonSensitive', 'public'),
        confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }), exchanges: [good, twice]
      });
    } else if (!twice.responseText.includes(marker)) notes.push('the double-encoded marker did not come back, so double decoding could not be read');
    else notes.push('the double-encoded marker came back decoded once');
  }

  return findings.length > 0 ? { skipped: false, findings }
    : gate || notes.includes('the double-encoded marker came back decoded once')
      ? { skipped: false, findings: [], ok: true, detail: notes.join('; ') + '.' }
      : { skipped: false, findings: [], inconclusive: true, reason: `Not evaluated: ${notes.join('; ')}.` };
}

/** Whether the refused value itself, not just its harmless prefix, reached the answer. */
function containsBad(text, bad, marker) {
  const rest = bad.slice(marker.length);
  const tail = rest.startsWith("'") ? ['\'"<>', '&#39;&quot;&lt;&gt;', '&#x27;&quot;&lt;&gt;'] : [rest.slice(0, 40)];
  const head = bad.startsWith('-1') ? bad.slice(0, 2 + marker.length) : null;
  if (head) return text.includes(head);
  return tail.some(t => text.includes(`${marker}${t}`));
}

export async function checkContentTypeConfusion(scanner, { baseUrl, path, method = 'POST', body, actor = null, testId = 'SECA-CONTENT-TYPE' }) {
  if (!body || typeof body !== 'object') return { skipped: false, findings: [], inconclusive: true, reason: 'No JSON body is known for this endpoint, so there is nothing to send under another label.' };
  const who = asWhoever(actor);
  const url = at(baseUrl, path);
  const send = (contentType, payload, id, note) => scanner.request({ url, method, risk: SECURITY_RISK.DESTRUCTIVE, testId: `${testId}:${id}`,
    headers: { ...(who.headers ?? {}), 'Content-Type': contentType }, as: who.as, body: payload, note });
  const json = JSON.stringify(body);
  const control = await send('application/json', json, 'json', 'the body as JSON, as a control');
  if (!control.allowed) return { skipped: true, decision: control.decision, findings: [] };
  const pathname = new URL(url).pathname;
  if (!stateChangeAccepted(control, pathname).accepted) return { skipped: false, findings: [], inconclusive: true, reason: `${method} ${pathname} ${stateChangeAccepted(control, pathname).how} to its own JSON body, so there is no accepted write to compare with.` };
  const garbage = await send('text/plain', 'qanxt: not a body', 'garbage', 'a body that is not JSON, labelled text/plain');
  if (garbage.allowed && stateChangeAccepted(garbage, pathname).accepted) return { skipped: false, findings: [], inconclusive: true, reason: `${method} ${pathname} accepted a body that is not JSON (${garbage.status}), so accepting other labels says nothing about how it parses them.` };
  const plain = await send('text/plain', json, 'text-plain', 'the same JSON, labelled text/plain');
  const form = await send('application/x-www-form-urlencoded', new URLSearchParams(Object.entries(body).filter(([, v]) => v === null || typeof v !== 'object').map(([k, v]) => [k, String(v ?? '')])).toString(), 'form', 'the same fields as a form');
  const took = [[plain, 'the same JSON labelled text/plain'], [form, 'the same fields sent as a form']].filter(([r]) => r.allowed && stateChangeAccepted(r, pathname).accepted);
  if (took.length === 0) return { skipped: false, findings: [], ok: true, detail: `JSON was accepted (${control.status}); text/plain answered ${plain.status} and a form ${form.status}.` };
  const cookie = Boolean(who.headers?.cookie) || !actor;
  return { skipped: false, findings: [{
    category: 'ContentTypeConfusion', subject: `ContentTypeConfusion:${method}:${pathname}`,
    title: `${method} ${pathname} accepts its body without a JSON content type`,
    endpoint: pathname, httpMethod: method, parameter: 'Content-Type',
    description: `The endpoint accepted its JSON body (${control.status}) and refused a body that is not JSON, and it also accepted ${took.map(([r, what]) => `${what} (${r.status})`).join(' and ')}. A form on another site can send either without a preflight${cookie ? ', and the browser attaches the session cookie' : '; this account authenticates with a header a form cannot set, which limits it'}.`,
    impact: cookie ? 'Another site can make a signed-in user\'s browser perform this write.' : 'If any client authenticates to this endpoint with a cookie, another site can make that browser perform this write.',
    remediation: 'Refuse a request whose Content-Type is not application/json, and keep anti-forgery protection on cookie-authenticated writes.',
    cwe: 'CWE-352', cweConfidence: 'likely', owaspWebCategory: 'A01:2021',
    severityFactors: new SeverityFactors(cookie ? 'straightforward' : 'difficult', cookie ? 'serious' : 'limited', 'none', 'nonSensitive', 'public', !cookie),
    confidence: confidenceFrom({ reproduced: took.length === 2, corroborated: true, unambiguous: true }),
    exchanges: [control, garbage, plain, form].filter(r => r.allowed)
  }] };
}

/**
 * Methods an endpoint should refuse (API-010), asked without changing anything: TRACE, which must
 * not echo the request back (cross-site tracing, CWE-693), and SEARCH, a read-only method almost
 * no application handles, which
 * must not be answered as if it were GET. Access rules written per method are stepped round by a
 * server that treats an unknown method as a read (CWE-650). DELETE and PUT are not sent here: an
 * endpoint that accepted one would have changed something the scan did not create.
 */
export async function checkMethodHandling(scanner, { baseUrl, paths = ['/'], actor = null, testId = 'SECA-METHODS' }) {
  const who = asWhoever(actor);
  const marker = `qanxt-${randomBytes(4).toString('hex')}`;
  const findings = [];
  const notes = [];
  const root = at(baseUrl, paths[0] ?? '/');
  const trace = await scanner.request({ url: root, method: 'TRACE', risk: SECURITY_RISK.PASSIVE, testId: `${testId}:trace`,
    headers: { ...(who.headers ?? {}), 'X-QANXT-Trace': marker }, as: who.as, note: 'TRACE, with a marker header to see whether it is echoed' });
  if (!trace.allowed) return { skipped: true, decision: trace.decision, findings: [] };
  if (trace.status === 200 && trace.responseText.includes(marker)) {
    findings.push({
      category: 'TraceEnabled', subject: 'TraceEnabled', title: 'The server answers TRACE by echoing the request',
      endpoint: new URL(root).pathname, httpMethod: 'TRACE', parameter: null,
      description: `TRACE ${new URL(root).pathname} answered 200 with the request's own headers in its body, including the marker header sent with it${who.headers?.cookie ? ' and the session cookie' : ''}.`,
      impact: 'A script that can make the browser send TRACE reads back headers it is not meant to see, cookies marked HttpOnly among them.',
      remediation: 'Disable TRACE and TRACK on the server and any proxy in front of it.',
      cwe: 'CWE-693', cweConfidence: 'confirmed', owaspWebCategory: 'A05:2021',
      severityFactors: new SeverityFactors('difficult', 'limited', 'none', 'credentials', 'public', true),
      confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }), exchanges: [trace]
    });
  } else notes.push(trace.status === 0 ? 'TRACE was not answered' : `TRACE answered ${trace.status} without echoing the request`);

  const loose = [];
  for (const path of paths.slice(0, 6)) {
    const url = at(baseUrl, path);
    const get = await scanner.request({ url, method: 'GET', risk: SECURITY_RISK.PASSIVE, testId: `${testId}:get`, ...who, note: 'the address read normally, as a control' });
    if (!get.allowed || get.status < 200 || get.status >= 300) continue;
    const odd = await scanner.request({ url, method: 'SEARCH', risk: SECURITY_RISK.PASSIVE, testId: `${testId}:invented`, ...who, note: 'SEARCH, a read-only method almost no application handles' });
    if (!odd.allowed) continue;
    if (odd.status >= 200 && odd.status < 300 && odd.responseText === get.responseText) loose.push({ path: new URL(url).pathname, get, odd });
    else notes.push(`${new URL(url).pathname} answered SEARCH ${odd.status}`);
  }
  if (loose.length > 0) {
    findings.push({
      category: 'MethodNotChecked', subject: `MethodNotChecked:${loose.map(l => l.path).join(',')}`,
      title: 'A method this address does not handle is answered as if it were GET',
      endpoint: loose[0].path, httpMethod: 'SEARCH', parameter: null,
      description: `${loose.map(l => l.path).join(', ')} answered the method SEARCH, which it does not handle, with ${loose[0].odd.status} and the same body as GET, so the server does not check which method it was sent.`,
      impact: 'An access rule written for particular methods (a filter that guards GET and POST, say) can be stepped round by sending another one.',
      remediation: 'Answer 405 or 501 to any method an address does not handle.',
      cwe: 'CWE-650', cweConfidence: 'likely', owaspWebCategory: 'A05:2021',
      severityFactors: new SeverityFactors('difficult', 'limited', actor ? 'authenticatedUser' : 'none', 'nonSensitive', 'public', true),
      confidence: confidenceFrom({ reproduced: loose.length > 1, corroborated: false, unambiguous: true }),
      exchanges: loose.flatMap(l => [l.get, l.odd])
    });
  }
  if (findings.length > 0) return { skipped: false, findings };
  if (notes.length <= 1) return { skipped: false, findings: [], inconclusive: true, reason: `Not evaluated: ${notes.join('; ') || 'TRACE was not answered'}, and no address answered GET with a 2xx to compare SEARCH against.` };
  return { skipped: false, findings: [], ok: true, detail: `${notes.join('; ')}.` };
}
