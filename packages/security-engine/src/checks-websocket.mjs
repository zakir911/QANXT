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

// ---- per-message rights (SEC-066) ------------------------------------------------------------

/** Encodes one masked text frame, as a client must send it (RFC 6455 section 5.3). */
export function textFrame(text) {
  const payload = Buffer.from(String(text), 'utf8');
  const mask = randomBytes(4);
  const length = payload.length;
  const head = length < 126 ? Buffer.from([0x81, 0x80 | length])
    : length < 65536 ? Buffer.from([0x81, 0x80 | 126, length >> 8, length & 0xff])
    : (() => { const b = Buffer.alloc(10); b[0] = 0x81; b[1] = 0x80 | 127; b.writeBigUInt64BE(BigInt(length), 2); return b; })();
  const body = Buffer.alloc(length);
  for (let i = 0; i < length; i++) body[i] = payload[i] ^ mask[i % 4];
  return Buffer.concat([head, mask, body]);
}

/** Reads the server's frames out of a buffer: text, and close with its code. Unmasked, as a server sends them. */
export function readFrames(buffer) {
  const frames = [];
  let at = 0;
  while (buffer.length - at >= 2) {
    const opcode = buffer[at] & 0x0f;
    const masked = (buffer[at + 1] & 0x80) !== 0;
    let length = buffer[at + 1] & 0x7f;
    let offset = at + 2;
    if (length === 126) { if (buffer.length < offset + 2) break; length = buffer.readUInt16BE(offset); offset += 2; }
    else if (length === 127) { if (buffer.length < offset + 8) break; length = Number(buffer.readBigUInt64BE(offset)); offset += 8; }
    const maskKey = masked ? buffer.subarray(offset, offset + 4) : null;
    if (masked) offset += 4;
    if (buffer.length < offset + length) break;
    let payload = buffer.subarray(offset, offset + length);
    if (maskKey) payload = Buffer.from(payload.map((b, i) => b ^ maskKey[i % 4]));
    if (opcode === 0x1) frames.push({ type: 'text', text: payload.toString('utf8') });
    else if (opcode === 0x8) frames.push({ type: 'close', code: payload.length >= 2 ? payload.readUInt16BE(0) : null, text: payload.subarray(2).toString('utf8') });
    at = offset + length;
  }
  return frames;
}

/**
 * Opens a socket with these headers, sends one text message, and returns what came back within
 * the wait: `{ status, replies: [text], closed: code|null }`. Nothing else is sent.
 */
export function sendOnSocket(url, headers, message, waitMs = 1500) {
  return new Promise(resolve => {
    let settled = false; let data = Buffer.alloc(0); let socketRef = null;
    const finish = extra => {
      if (settled) return; settled = true;
      const frames = readFrames(data);
      try { socketRef?.destroy(); } catch { /* closed already */ }
      resolve({ status: 101, replies: frames.filter(f => f.type === 'text').map(f => f.text),
                closed: frames.find(f => f.type === 'close')?.code ?? (extra?.ended ? 1006 : null) });
    };
    const target = new URL(url.replace(/^ws/, 'http'));
    const client = target.protocol === 'https:' ? https : http;
    let request;
    try {
      request = client.request(target, { method: 'GET', headers: {
        connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13',
        'sec-websocket-key': randomBytes(16).toString('base64'), ...headers } });
    } catch (error) { return resolve({ status: 0, replies: [], closed: null, error: String(error.message ?? error) }); }
    request.setTimeout(6000, () => { if (!settled) { settled = true; resolve({ status: 0, replies: [], closed: null, error: 'timed out' }); } request.destroy(); });
    request.on('response', response => { settled = true; resolve({ status: response.statusCode ?? 0, replies: [], closed: null }); response.resume(); request.destroy(); });
    request.on('error', error => { if (!settled) { settled = true; resolve({ status: 0, replies: [], closed: null, error: String(error.code ?? error.message) }); } });
    request.on('upgrade', (response, socket, head) => {
      socketRef = socket;
      data = Buffer.from(head ?? []);
      socket.on('data', chunk => { data = Buffer.concat([data, chunk]); });
      socket.on('end', () => finish({ ended: true }));
      socket.on('close', () => finish({ ended: true }));
      socket.on('error', () => finish({ ended: true }));
      socket.write(textFrame(message));
      setTimeout(() => finish(), waitMs);
    });
    request.end();
  });
}

const REFUSAL_WORDS = /\b(error|denied|forbidden|not allowed|not permitted|unauthori[sz]ed|permissions?|refused|rejected|403|401)\b/i;

/** Whether a socket's answer to a message refuses it: closed, unanswered, or saying so. */
export function socketRefused(answer) {
  if (!answer || answer.status !== 101) return 'the socket would not open';
  if (answer.closed && answer.closed !== 1000) return `the socket was closed (${answer.closed})`;
  if (answer.replies.length === 0) return answer.closed ? 'the socket was closed without a reply' : 'nothing came back';
  for (const reply of answer.replies) {
    try {
      const v = JSON.parse(reply);
      if (v && typeof v === 'object' && (v.ok === false || v.success === false || v.status === 'error' || v.status === 'denied' || v.status === 'forbidden')) return `it answered ${reply.slice(0, 120)}`;
    } catch { /* not JSON */ }
    if (REFUSAL_WORDS.test(reply)) return `it answered ${reply.slice(0, 120)}`;
  }
  return null;
}

/**
 * SEC-066: may an account send a message on a socket that only another role should be able to?
 *
 * Only against a statement (`socket /live/t-1 sends {"type":"approve","shift":"s-1"} only admin`):
 * which messages are privileged is a fact about the application's protocol that no crawl can
 * infer, and guessing would invent defects. The message is sent first as an account holding the
 * stated role, which must be answered and not refused (the control: the address and message are
 * right and the socket acts on it). Then as an account without the role. An answer that does not
 * refuse is the finding.
 */
export async function checkSocketMessageRights(scanner, { baseUrl, rules = [], identities = [], send = sendOnSocket, testId = 'SECA-WS-MESSAGE' }) {
  if (rules.length === 0) return { skipped: false, findings: [], inconclusive: true, reason: 'No socket message is stated as restricted to a role (`socket /path sends {...} only <role>` in the business rules), so which messages a role may send is not known and was not asked.' };
  const findings = []; const notes = [];
  for (const rule of rules) {
    const holder = identities.find(i => (i.role ?? '').toLowerCase() === rule.role.toLowerCase());
    const other = identities.find(i => (i.role ?? '').toLowerCase() !== rule.role.toLowerCase());
    if (!holder || !other) { notes.push(`${rule.path}: needs one account with the role ${rule.role} and one without`); continue; }
    const url = at(baseUrl, rule.path).replace(/^http/, 'ws');
    const ask = async (who, label) => {
      const decision = await scanner.authorize({ url: at(baseUrl, rule.path), method: 'GET', risk: SECURITY_RISK.STATE_CHANGING, testId: `${testId}:${label}` });
      if (!decision.allowed) return { refused: decision };
      const answer = await send(url, { ...authHeaders(who), origin: new URL(baseUrl).origin }, rule.message);
      const exchange = scanner.record({ method: 'GET', url: at(baseUrl, rule.path), testId: `${testId}:${label}`, as: who.label,
        note: `WebSocket message sent as ${who.label}: ${rule.message}`, requestHeaders: {}, requestBody: rule.message,
        status: answer.status, responseHeaders: {}, responseBody: answer.replies.join('\n') || null, durationMs: 0 });
      return { answer, exchange };
    };
    const control = await ask(holder, 'holder');
    if (control.refused) return { skipped: true, decision: control.refused.decision, findings: [] };
    const controlRefused = socketRefused(control.answer);
    if (controlRefused) { notes.push(`${rule.path}: sent as ${holder.label} (${rule.role}), ${controlRefused}, so a refusal for anyone else proves nothing`); continue; }
    const probe = await ask(other, 'other');
    if (probe.refused) return { skipped: true, decision: probe.refused.decision, findings: [] };
    const refused = socketRefused(probe.answer);
    if (refused) { notes.push(`${rule.path}: ${other.label} was refused (${refused}) and ${holder.label} was answered`); continue; }
    findings.push({
      category: 'SocketMessageWithoutRight', subject: `ws-message:${rule.path}:${rule.message.slice(0, 60)}`,
      title: `A socket message stated as ${rule.role}-only is accepted from another account`,
      endpoint: rule.path, httpMethod: 'GET', parameter: 'message', observedAsRole: other.label,
      description: `The business rules say only ${rule.role} may send ${rule.message} on ${rule.path}. Sent as ${holder.label}, it was answered `
        + `${control.answer.replies[0].slice(0, 160)}. Sent as ${other.label}, who does not hold ${rule.role}, it was answered `
        + `${probe.answer.replies[0].slice(0, 160)}, with no refusal.`,
      impact: 'Any signed-in account can perform the privileged action by sending the message itself, whatever the interface shows it.',
      remediation: 'Check the sender\'s permission for every message on the server, not only when the socket is opened.',
      cwe: 'CWE-285', cweConfidence: 'confirmed', owaspWebCategory: 'A01:2021', owaspApiCategory: 'API5:2023',
      severityFactors: new SeverityFactors('straightforward', 'serious', 'authenticatedUser', 'personalData', 'authenticatedUsers'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [control.exchange, probe.exchange]
    });
  }
  if (findings.length) return { skipped: false, findings, notes };
  const asked = notes.filter(n => / was refused \(/.test(n));
  if (asked.length === 0) return { skipped: false, findings: [], inconclusive: true, reason: notes.join('; ') };
  return { skipped: false, findings: [], ok: true, detail: notes.join('; ') };
}
