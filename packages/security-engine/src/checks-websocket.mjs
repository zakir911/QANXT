/**
 * Cross-site WebSocket hijacking: a socket that takes the session cookie and does not check who
 * opened it (WSTG-CLNT-10).
 *
 * A browser sends the session cookie with a WebSocket handshake whatever page opens it, and the
 * same-origin policy does not apply to sockets: the server's `Origin` check is the only thing
 * between a stranger's page and a live, signed-in socket. So the question is three handshakes:
 *
 *   1. the application's own origin, with the session — the socket exists and the session opens it;
 *   2. the application's own origin, without the session — refused, or the socket is public and a
 *      foreign page gains nothing by opening it;
 *   3. a foreign origin, with the session — accepted is the finding.
 *
 * Sockets are found where the application names them: addresses in its own root page and the
 * scripts it loads (`new WebSocket(...)`, `ws://`, `wss://`), and five conventional paths — and, first
 * of all, the sockets discovery saw the browser open (`observed`), which is the only way to find one
 * whose address is built at run time (defect 234). The result says which addresses were tried. Each handshake is closed the moment it is answered; no
 * message is sent.
 */
import http from 'node:http';
import https from 'node:https';
import { randomBytes } from 'node:crypto';
import { SECURITY_RISK } from './scope-guard.mjs';
import { SeverityFactors, confidenceFrom } from './severity.mjs';
import { at } from './target-url.mjs';
import { authHeaders } from './credentials.mjs';
import { sameSiteScripts } from './checks-passive.mjs';

export const WEBSOCKET_PATHS = ['/ws', '/websocket', '/socket', '/socket.io/?EIO=4&transport=websocket', '/cable'];
const FOREIGN_ORIGIN = 'https://qanxt-security-probe.invalid';
const MAX_SOCKETS = 6;

/** Socket addresses a page or script names, as http(s) addresses on the application's own host. */
export function socketAddressesIn(source, pageUrl) {
  const found = [];
  let page;
  try { page = new URL(pageUrl); } catch { return found; }
  const add = raw => {
    let address;
    try { address = new URL(raw.replace(/^ws/i, 'http'), page); } catch { return; }
    if (address.host !== page.host) return;
    const key = address.pathname + address.search;
    if (!found.includes(key)) found.push(key);
  };
  const text = String(source ?? '');
  for (const m of text.matchAll(/\bwss?:\/\/[^\s"'`<>)]+/gi)) add(m[0]);
  for (const m of text.matchAll(/new\s+WebSocket\s*\(\s*["'`]([^"'`$]+)["'`]/g)) add(m[1]);
  return found;
}

/** One handshake. Resolves with the status the server answered and closes whatever opened. */
export function handshake(url, headers, timeoutMs = 6000) {
  return new Promise(resolve => {
    let settled = false;
    const done = v => { if (!settled) { settled = true; resolve(v); } };
    const target = new URL(url);
    const client = target.protocol === 'https:' ? https : http;
    let request;
    try {
      request = client.request(target, {
        method: 'GET',
        headers: {
          connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13',
          'sec-websocket-key': randomBytes(16).toString('base64'), ...headers
        }
      });
    } catch (error) { return done({ status: 0, error: String(error.message ?? error) }); }
    request.setTimeout(timeoutMs, () => { done({ status: 0, error: 'timed out' }); request.destroy(); });
    request.on('upgrade', (response, socket) => { done({ status: response.statusCode ?? 101 }); socket.destroy(); });
    request.on('response', response => { done({ status: response.statusCode ?? 0 }); response.resume(); request.destroy(); });
    request.on('error', error => done({ status: 0, error: String(error.code ?? error.message ?? error) }));
    request.end();
  });
}

export async function checkWebSocketOrigin(scanner, { baseUrl, actor, testId = 'SECA-WS-ORIGIN', connect = handshake, observed = [] }) {
  if (!actor) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'A signed-in account is needed: the question is whether a stranger\'s page can open a socket with that account\'s session.' };
  }
  const origin = new URL(baseUrl).origin;
  const credentialed = authHeaders(actor);

  // Where sockets are named: the root page and the scripts it loads.
  const root = await scanner.request({ url: at(baseUrl, '/'), risk: SECURITY_RISK.PASSIVE, testId: `${testId}:root`,
    headers: credentialed, as: actor.label, note: 'the application\'s root page, read for the sockets it opens' });
  if (!root.allowed) return { skipped: true, decision: root.decision, findings: [] };
  // Observed first: what the browser opened outranks what a page's text names or a convention
  // guesses. Only paths are taken; anything else is not ours to have been handed.
  const seen = [...new Set((Array.isArray(observed) ? observed : [])
    .filter(p => typeof p === 'string' && p.startsWith('/') && !p.startsWith('//')))];
  const named = [...seen];
  for (const a of socketAddressesIn(root.responseText, root.url ?? at(baseUrl, '/'))) if (!named.includes(a)) named.push(a);
  if (root.status === 200 && typeof root.responseText === 'string') {
    for (const script of sameSiteScripts(root.responseText, at(baseUrl, '/'))) {
      const loaded = await scanner.request({ url: script, risk: SECURITY_RISK.PASSIVE, testId: `${testId}:script`,
        headers: credentialed, as: actor.label, note: 'a script the root page loads, read for the sockets it opens' });
      if (loaded.allowed && loaded.status === 200) for (const a of socketAddressesIn(loaded.responseText, script)) if (!named.includes(a)) named.push(a);
    }
  }
  const candidates = [...named, ...WEBSOCKET_PATHS.filter(p => !named.includes(p))].slice(0, MAX_SOCKETS);

  const observations = [];
  const ask = async (path, label, headers) => {
    const url = at(baseUrl, path);
    const decision = await scanner.authorize({ url, method: 'GET', risk: SECURITY_RISK.ACTIVE, testId: `${testId}:${label}` });
    if (!decision.allowed) return { refused: decision };
    const answer = await connect(url, headers);
    const exchange = scanner.record({ method: 'GET', url, testId: `${testId}:${label}`, as: label.includes('anonymous') ? 'unauthenticated' : actor.label,
      note: `WebSocket handshake (${label}); closed as soon as it was answered, no message sent`,
      requestHeaders: { origin: headers.origin }, requestBody: null, status: answer.status, responseHeaders: {}, responseBody: null, durationMs: 0 });
    observations.push({ path, handshake: label, status: answer.status });
    return { status: answer.status, exchange };
  };

  const findings = [];
  const sockets = [];
  for (const path of candidates) {
    const own = await ask(path, 'own-origin', { ...credentialed, origin });
    if (own.refused) return { skipped: true, decision: own.refused.decision, findings: [], observations };
    if (own.status !== 101) continue;
    const anonymous = await ask(path, 'own-origin-anonymous', { origin });
    if (anonymous.refused) return { skipped: true, decision: anonymous.refused.decision, findings: [], observations };
    if (anonymous.status === 101) { sockets.push(`${path} (open without a session)`); continue; }
    const foreign = await ask(path, 'foreign-origin', { ...credentialed, origin: FOREIGN_ORIGIN });
    if (foreign.refused) return { skipped: true, decision: foreign.refused.decision, findings: [], observations };
    if (foreign.status !== 101) { sockets.push(`${path} (foreign origin refused, ${foreign.status})`); continue; }
    sockets.push(`${path} (foreign origin accepted)`);
    findings.push({
      category: 'CrossSiteWebSocketHijacking', subject: `ws-origin:${path.split('?')[0]}`,
      title: 'A signed-in WebSocket accepts a handshake from any site',
      endpoint: path.split('?')[0], httpMethod: 'GET', parameter: 'Origin', observedAsRole: actor.label,
      description: `${path} refused a handshake without the session (${anonymous.status}) and accepted it with the `
        + `session from the application's own origin (101) — and from ${FOREIGN_ORIGIN} with the same session (101). `
        + 'A browser sends the session cookie with a socket handshake whatever page opens it, so any site the user '
        + 'visits can open this socket as them. No message was sent on any socket.',
      impact: 'A stranger\'s page reads whatever the socket pushes to the user and sends whatever the socket accepts, as the user.',
      remediation: 'Check the Origin header of every handshake against an allowlist of the application\'s own origins, '
        + 'or authenticate the socket with a token sent in its first message rather than with the cookie.',
      cwe: 'CWE-1385', cweConfidence: 'confirmed', owaspWebCategory: 'A01:2021', owaspApiCategory: 'API2:2023',
      severityFactors: new SeverityFactors('straightforward', 'serious', 'none', 'personalData', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [own.exchange, anonymous.exchange, foreign.exchange]
    });
  }

  if (findings.length > 0) return { skipped: false, findings, observations };
  if (sockets.length === 0) {
    return { skipped: false, findings: [], inconclusive: true, observations,
             reason: `No WebSocket answered a handshake at ${candidates.join(', ')}. `
               + (seen.length > 0
                 ? 'That includes every socket discovery saw the browser open; '
                 : 'Discovery saw the browser open no socket, so one the application opens only on a screen the crawl did not reach is not found; ')
               + 'nothing is reported as clean.' };
  }
  return { skipped: false, findings: [], ok: true, observations, detail: sockets.join('; ') };
}
