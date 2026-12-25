/**
 * Two questions about how an API behaves as a whole rather than at one address.
 *
 * `checkErrorShape` (API-013): every endpoint should answer an error in one structure, so a client
 * can read any of them the same way. One request per endpoint for a record that cannot exist; the
 * answers' structures are compared and the ones that differ from the rest are named.
 *
 * `checkStaleWrite` (API-019): an endpoint that hands out an ETag should refuse a write that
 * carries an old one, or two people editing the same record overwrite each other without either
 * knowing. The record is changed by one field with its current tag, then written back to its
 * original value with the tag that is now stale; that second write must be refused (409 or 412).
 * The original value is written back last either way, and read to confirm it.
 */

import { randomBytes } from 'node:crypto';
import { SECURITY_RISK } from './scope-guard.mjs';
import { SeverityFactors, confidenceFrom } from './severity.mjs';
import { authHeaders } from './credentials.mjs';
import { at } from './target-url.mjs';
import { stateChangeAccepted } from './checks-request.mjs';
import { writableField } from './checks-authz.mjs';

const asWhoever = actor => (actor ? { headers: authHeaders(actor), as: actor.label } : { as: 'unauthenticated' });

/** An error answer's structure: its top-level keys, or what it is when it is not a JSON object. */
export function errorShape(response) {
  const type = String(response.responseHeaders?.['content-type'] ?? '');
  const body = response.responseBody;
  if (body && typeof body === 'object' && !Array.isArray(body)) return `{${Object.keys(body).sort().join(', ')}}`;
  if (/json/.test(type)) return 'JSON that is not an object';
  if (/html/.test(type) || /^\s*</.test(response.responseText ?? '')) return 'an HTML page';
  return (response.responseText ?? '').trim() === '' ? 'an empty body' : 'plain text';
}

/** The address of a record under this endpoint that cannot exist. */
const missingUnder = (path, tag) => {
  const p = String(path).split('?')[0].replace(/\/+$/, '');
  return /\{id\}/.test(p) ? p.replace('{id}', tag) : `${p}/${tag}`;
};

export async function checkErrorShape(scanner, { baseUrl, paths = [], actor = null, testId = 'SECA-ERROR-SHAPE' }) {
  const who = asWhoever(actor);
  const tag = `qanxt-missing-${randomBytes(3).toString('hex')}`;
  const api = [...new Set(paths.filter(p => /^\/(api|v\d+|graphql|rest)\b/i.test(p)))].slice(0, 10);
  if (api.length < 3) return { skipped: false, findings: [], inconclusive: true, reason: `Not evaluated: ${api.length} API address${api.length === 1 ? ' was' : 'es were'} mapped, and comparing error structures needs at least three.` };
  const seen = [];
  for (const path of api) {
    const r = await scanner.request({ url: at(baseUrl, missingUnder(path, tag)), risk: SECURITY_RISK.PASSIVE, testId: `${testId}:missing`, ...who, note: 'a record that cannot exist, for the error it is answered with' });
    if (!r.allowed) continue;
    if (r.status >= 400) seen.push({ path, status: r.status, shape: errorShape(r), r });
  }
  if (seen.length < 3) return { skipped: false, findings: [], inconclusive: true, reason: `Not evaluated: only ${seen.length} of ${api.length} API addresses answered a missing record with an error, and comparing structures needs three.` };
  const counts = new Map();
  for (const s of seen) counts.set(s.shape, (counts.get(s.shape) ?? 0) + 1);
  const [usual, most] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  const odd = seen.filter(s => s.shape !== usual);
  // Without a structure most endpoints share there is no standard to depart from.
  if (most * 2 <= seen.length) {
    return { skipped: false, findings: [{
      category: 'InconsistentErrorShape', subject: 'InconsistentErrorShape', title: 'API errors come in no common structure',
      endpoint: seen[0].path, httpMethod: 'GET', parameter: null,
      description: `${seen.length} endpoints answered a missing record in ${counts.size} different structures: ${seen.map(s => `${s.path} ${s.status} ${s.shape}`).join('; ')}.`,
      impact: 'A client cannot read errors one way; each endpoint needs its own handling, and some errors will be shown raw or missed.',
      remediation: 'Answer every error in one structure (RFC 9457 problem details is a common one).',
      cwe: 'CWE-1068', cweConfidence: 'likely', severityFactors: new SeverityFactors('theoretical', 'minimal', 'authenticatedUser', 'none', 'authenticatedUsers'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }), exchanges: seen.map(s => s.r)
    }] };
  }
  if (odd.length === 0) return { skipped: false, findings: [], ok: true, detail: `${seen.length} endpoints answered a missing record in one structure, ${usual}.` };
  return { skipped: false, findings: [{
    category: 'InconsistentErrorShape', subject: `InconsistentErrorShape:${odd.map(o => o.path).join(',')}`,
    title: `${odd.length === 1 ? 'An endpoint answers' : `${odd.length} endpoints answer`} errors in a different structure from the rest`,
    endpoint: odd[0].path, httpMethod: 'GET', parameter: null,
    description: `${most} of ${seen.length} endpoints answered a missing record as ${usual}; ${odd.map(o => `${o.path} answered ${o.status} as ${o.shape}`).join('; ')}.`,
    impact: 'A client that reads errors the way most of this API writes them will misread these.',
    remediation: `Answer errors from ${odd.map(o => o.path).join(', ')} in the same structure as the rest.`,
    cwe: 'CWE-1068', cweConfidence: 'likely', severityFactors: new SeverityFactors('theoretical', 'minimal', 'authenticatedUser', 'none', 'authenticatedUsers'),
    confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }), exchanges: odd.map(o => o.r)
  }] };
}

export async function checkStaleWrite(scanner, { baseUrl, path, method = 'PUT', actor, testId = 'SECA-STALE-WRITE' }) {
  if (!actor) return { skipped: false, findings: [], inconclusive: true, reason: 'Not evaluated: a signed-in account that can write its own record is needed.' };
  const verb = String(method).toUpperCase();
  const url = at(baseUrl, path.replace('{id}', encodeURIComponent(actor.resourceId ?? '')));
  if (path.includes('{id}') && !actor.resourceId) return { skipped: false, findings: [], inconclusive: true, reason: `Not evaluated: no record of ${actor.label}'s is known to write to.` };
  const auth = authHeaders(actor);
  const read = (id) => scanner.request({ url, risk: SECURITY_RISK.ACTIVE, testId: `${testId}:${id}`, headers: auth, as: actor.label, note: 'the record and its ETag' });
  const write = (body, tag, id, note) => scanner.request({ url, method: verb, risk: SECURITY_RISK.STATE_CHANGING, testId: `${testId}:${id}`,
    headers: { ...auth, 'content-type': 'application/json', ...(tag ? { 'if-match': tag } : {}) }, as: actor.label, body: JSON.stringify(body), note });
  const etagOf = r => r.responseHeaders?.etag ?? null;

  const first = await read('before');
  if (!first.allowed) return { skipped: true, decision: first.decision, findings: [] };
  const record = first.responseBody;
  if (first.status !== 200 || !record || typeof record !== 'object' || Array.isArray(record)) return { skipped: false, findings: [], inconclusive: true, reason: `Not evaluated: ${actor.label}'s record at ${new URL(url).pathname} answered ${first.status} without a JSON object to write back.` };
  const tag0 = etagOf(first);
  if (!tag0) return { skipped: false, findings: [], inconclusive: true, reason: `Not evaluated: ${new URL(url).pathname} hands out no ETag, so there is no tag for a write to be checked against. Whether two people editing it at once overwrite each other is not decided by the protocol here.` };
  const field = writableField(record, null);
  if (!field) return { skipped: false, findings: [], inconclusive: true, reason: `Not evaluated: the record has no text field to change and change back.` };
  const original = record[field];
  const bodyWith = value => (verb === 'PUT' ? { ...record, [field]: value } : { [field]: value });
  const changed = `${original} (QA NXT ${randomBytes(2).toString('hex')})`;
  const exchanges = [first];

  const fresh = await write(bodyWith(changed), tag0, 'fresh', `changing '${field}' with the current ETag`);
  exchanges.push(fresh);
  if (!fresh.allowed) return { skipped: true, decision: fresh.decision, findings: [] };
  if (!stateChangeAccepted(fresh, new URL(url).pathname).accepted) return { skipped: false, findings: [], inconclusive: true, exchanges, reason: `Not evaluated: ${actor.label}'s write with the record's own current ETag ${stateChangeAccepted(fresh, new URL(url).pathname).how}, so a refusal of a stale one would mean nothing.` };
  const stale = await write(bodyWith(original), tag0, 'stale', `writing '${field}' back with the ETag that is now stale`);
  exchanges.push(stale);
  const refusedStale = stale.status === 409 || stale.status === 412;
  // Put it back whichever way the stale write went, with whatever tag is current now.
  let restoredBy = refusedStale ? null : stale;
  if (refusedStale) {
    const now = await read('current');
    restoredBy = await write(bodyWith(original), etagOf(now) ?? undefined, 'restore', `restoring '${field}' with the current ETag`);
    exchanges.push(now, restoredBy);
  }
  const after = await read('after');
  exchanges.push(after);
  const restored = after.responseBody && typeof after.responseBody === 'object' && after.responseBody[field] === original;
  const restoreNote = restored ? `'${field}' was written back to what it was and read back.` : `'${field}' could not be confirmed restored: it reads ${JSON.stringify(after.responseBody?.[field] ?? null).slice(0, 80)}.`;

  if (refusedStale) return { skipped: false, findings: [], ok: true, exchanges, detail: `A write with the current ETag was accepted and the same write with the stale one was refused (${stale.status}). ${restoreNote}` };
  if (!stateChangeAccepted(stale, new URL(url).pathname).accepted) return { skipped: false, findings: [], inconclusive: true, exchanges, reason: `Not evaluated: the write with a stale ETag ${stateChangeAccepted(stale, new URL(url).pathname).how}, which is a refusal but not the 409 or 412 that says why. ${restoreNote}` };
  return { skipped: false, exchanges, findings: [{
    category: 'StaleWriteAccepted', subject: `StaleWriteAccepted:${verb}:${path}`,
    title: `${verb} ${path} accepts a write carrying an out-of-date ETag`,
    endpoint: path, httpMethod: verb, parameter: 'If-Match',
    description: `${actor.label} changed '${field}' with the record's ETag (${fresh.status}), then wrote it again with that same, now stale, ETag, and it was accepted (${stale.status}) rather than refused with 409 or 412. ${restoreNote}`,
    impact: 'Two people editing the same record overwrite each other\'s changes without either being told.',
    remediation: 'Compare If-Match with the record\'s current ETag and answer 412 when they differ.',
    cwe: 'CWE-362', cweConfidence: 'likely', owaspApiCategory: 'API6:2023',
    severityFactors: new SeverityFactors('straightforward', 'limited', 'authenticatedUser', 'nonSensitive', 'authenticatedUsers', true),
    confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true })
  }] };
}
