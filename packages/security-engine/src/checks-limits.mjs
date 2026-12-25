/**
 * Limits an application should hold and files it should not hand to whoever counts.
 *
 * - Page size (SEC-064): a listing asked for 5,000 rows that returns more than it does by
 *   default, after first showing that it reads the parameter at all (a page of one).
 * - Payload (SEC-064): a write that accepts a 12 MB body. Destructive by the scope's rules,
 *   because it is the one request here that costs the server something real.
 * - Guessed files (SEC-048): a file served without a sign-in whose address carries a number,
 *   and whose neighbours are served too. The crawl only sees files something links to; a
 *   person tries the next number.
 *
 * Each decides by a comparison, never by one answer read alone.
 */

import { SECURITY_RISK } from './scope-guard.mjs';
import { SeverityFactors, confidenceFrom } from './severity.mjs';
import { at } from './target-url.mjs';
import { authHeaders } from './credentials.mjs';
import { countRows } from './checks-injection.mjs';

const who = actor => (actor ? { headers: authHeaders(actor), as: actor.label } : { headers: {}, as: 'unauthenticated' });
const ok2xx = r => r?.allowed && r.status >= 200 && r.status < 300;
const typeOf = r => String(r?.headers?.get?.('content-type') ?? r?.responseHeaders?.['content-type'] ?? '');
const textOf = r => (typeof r?.responseText === 'string' ? r.responseText
  : typeof r?.responseBody === 'string' ? r.responseBody : JSON.stringify(r?.responseBody ?? ''));

/** The names a listing reads its page size from, most common first. */
export const PAGE_SIZE_PARAMETERS = ['limit', 'pageSize', 'per_page', 'page_size', 'size', 'take', 'count'];
export const ASKED_PAGE_SIZE = 5000;

function withParam(baseUrl, path, name, value) {
  const u = new URL(at(baseUrl, path));
  u.searchParams.set(name, String(value));
  return u.toString();
}

/**
 * Does a listing let the caller raise its page size without bound?
 *
 * Three answers per parameter name: the listing as it is, a page of one, and a page of 5,000.
 * The page of one shows the parameter is read (one row, fewer than the default). The finding is
 * a page of 5,000 that returns more rows than the default page did: the cap, if there is one, is
 * above what the application itself chose to show. A listing with fewer rows than its default
 * page cannot show this, and is said so rather than called sound.
 */
export async function checkPageSizeLimit(scanner, { baseUrl, path, actor = null, testId = 'SECA-PAGE-SIZE' }) {
  const id = who(actor);
  const get = (url, suffix, note) => scanner.request({ url, risk: SECURITY_RISK.ACTIVE, headers: id.headers, as: id.as,
    testId: `${testId}:${suffix}`, note });
  const baseline = await get(at(baseUrl, path), 'baseline', 'the listing as it is');
  if (!baseline.allowed) return { skipped: true, decision: baseline.decision, findings: [] };
  const base = ok2xx(baseline) ? countRows(baseline.responseBody ?? baseline.responseText) : null;
  if (base === null || base < 2) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${path} answered ${baseline.status} with ${base === null ? 'no rows that could be counted' : `${base} row`}, so whether its page size can be raised could not be asked.` };
  }
  const notes = [];
  for (const name of PAGE_SIZE_PARAMETERS) {
    const one = await get(withParam(baseUrl, path, name, 1), `${name}-1`, `a page of one, to see whether '${name}' is read`);
    if (!one.allowed) return { skipped: true, decision: one.decision, findings: [] };
    const oneRows = ok2xx(one) ? countRows(one.responseBody ?? one.responseText) : null;
    if (oneRows === null || oneRows >= base) continue;
    const many = await get(withParam(baseUrl, path, name, ASKED_PAGE_SIZE), `${name}-many`, `a page of ${ASKED_PAGE_SIZE}`);
    if (!many.allowed) return { skipped: true, decision: many.decision, findings: [] };
    const manyRows = ok2xx(many) ? countRows(many.responseBody ?? many.responseText) : null;
    if (manyRows !== null && manyRows > base) {
      return { skipped: false, findings: [{
        category: 'NoPageSizeLimit', subject: `page-size:${path}:${name}`,
        title: `${path} returns as many rows as the caller asks for`,
        endpoint: path, httpMethod: 'GET', parameter: name, observedAsRole: id.as,
        description: `The listing returned ${base} rows by default, ${oneRows} when asked for a page of 1, and ${manyRows} when asked `
          + `for ${ASKED_PAGE_SIZE} through '${name}'. The caller sets the page size, and any cap is above the application's own default.`,
        impact: 'One request can pull a whole table: heavy on the database, and a fast way to copy every record a caller can see.',
        remediation: `Cap '${name}' on the server at the largest page the screen needs, and ignore or refuse anything above it.`,
        cwe: 'CWE-770', cweConfidence: 'likely', owaspApiCategory: 'API4:2023', owaspWebCategory: 'A04:2021',
        severityFactors: new SeverityFactors('trivial', 'minimal', id.headers.cookie || id.headers.authorization ? 'authenticatedUser' : 'none', 'none', 'public'),
        confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
        exchanges: [baseline, one, many]
      }] };
    }
    notes.push(`'${name}' is read (a page of 1 gave ${oneRows}) and a page of ${ASKED_PAGE_SIZE} gave ${manyRows ?? 'no countable answer'}, no more than the default ${base}`);
    break;
  }
  if (notes.length === 0) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `None of ${PAGE_SIZE_PARAMETERS.join(', ')} changed how many rows ${path} returned, so its page size is not set by a parameter these names reach.` };
  }
  return { skipped: false, findings: [], ok: true, detail: notes.join('; ') };
}

export const OVERSIZE_BYTES = 12 * 1024 * 1024;

/**
 * Does a write accept a body far larger than any form sends?
 *
 * A control first: the same write with an ordinary body has to be accepted, or a refusal of the
 * large one says nothing. Then one body of 12 MB, a single string field of filler. Accepted is
 * the finding. A 413, or any refusal, is the limit working. Marked destructive, so it runs only
 * where destructive testing is authorised: it writes, and 12 MB is a real cost even to a server
 * that refuses it.
 */
export async function checkPayloadLimit(scanner, { baseUrl, path, method = 'POST', actor = null, sample = null, statedLimitBytes = null, testId = 'SECA-PAYLOAD' }) {
  const id = who(actor);
  const body = sample && typeof sample === 'object' ? sample : {};
  const send = (payload, suffix, note) => scanner.request({ url: at(baseUrl, path), method, risk: SECURITY_RISK.DESTRUCTIVE,
    headers: { ...id.headers, 'content-type': 'application/json' }, body: payload, as: id.as, testId: `${testId}:${suffix}`, note });
  if (statedLimitBytes) return statedPayloadLimit({ send, body, path, method, id, limit: statedLimitBytes });
  const control = await send({ ...body, qanxtNote: 'ordinary' }, 'control', 'the write with an ordinary body');
  if (!control.allowed) return { skipped: true, decision: control.decision, findings: [] };
  if (!ok2xx(control)) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: `${method} ${path} refused an ordinary body (${control.status}), so a refusal of a large one would say nothing.` };
  }
  const large = await send({ ...body, qanxtNote: 'x'.repeat(OVERSIZE_BYTES) }, 'oversize', `one body of ${OVERSIZE_BYTES / 1024 / 1024} MB`);
  if (!large.allowed) return { skipped: true, decision: large.decision, findings: [] };
  if (ok2xx(large)) {
    return { skipped: false, findings: [{
      category: 'NoPayloadLimit', subject: `payload:${method}:${path}`,
      title: `${method} ${path} accepts a ${OVERSIZE_BYTES / 1024 / 1024} MB body`,
      endpoint: path, httpMethod: method, observedAsRole: id.as,
      description: `An ordinary body was accepted (${control.status}), and so was the same body carrying a ${OVERSIZE_BYTES / 1024 / 1024} MB text field `
        + `(${large.status}). No limit below that size is enforced on this write.`,
      impact: 'A handful of requests can fill memory, disk or the database, and every one is processed in full first.',
      remediation: 'Set a request body limit on the server, and a length limit on each field, at what the feature needs.',
      cwe: 'CWE-770', cweConfidence: 'confirmed', owaspApiCategory: 'API4:2023', owaspWebCategory: 'A04:2021',
      severityFactors: new SeverityFactors('straightforward', 'limited', id.headers.cookie || id.headers.authorization ? 'authenticatedUser' : 'none', 'none', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [control, { ...large, requestBody: '[12 MB of filler, not kept]' }]
    }] };
  }
  return { skipped: false, findings: [], ok: true, detail: `an ordinary body was accepted and a ${OVERSIZE_BYTES / 1024 / 1024} MB one was refused (${large.status})` };
}

/** A JSON body of exactly `size` bytes: the sample's fields and one filler field padding it out. */
export function bodyOfSize(sample, size) {
  const bare = JSON.stringify({ ...sample, qanxtNote: '' }).length;
  return size > bare ? { ...sample, qanxtNote: 'x'.repeat(size - bare) } : null;
}

const MARGIN_BYTES = 1024;
const human = n => (n % (1024 * 1024) === 0 ? `${n / 1024 / 1024} MB` : n % 1024 === 0 ? `${n / 1024} KB` : `${n} bytes`);

/**
 * API-009: against the limit the owner stated (`request-limit 1MB`), a body 1 KB under it must be
 * accepted and one 1 KB over it refused. The pair is the point: a body refused at both sizes says
 * nothing about the limit (a field-length rule refuses the filler too), so that is not a verdict.
 */
async function statedPayloadLimit({ send, body, path, method, id, limit }) {
  const under = bodyOfSize(body, limit - MARGIN_BYTES);
  const over = bodyOfSize(body, limit + MARGIN_BYTES);
  if (!under || !over) return { skipped: false, findings: [], inconclusive: true, reason: `The stated limit of ${human(limit)} is smaller than the ordinary body plus a 1 KB margin, so a body either side of it could not be built.` };
  const below = await send(under, 'under-limit', `a ${human(limit - MARGIN_BYTES)} body, 1 KB under the stated ${human(limit)}`);
  if (!below.allowed) return { skipped: true, decision: below.decision, findings: [] };
  if (!ok2xx(below)) {
    return { skipped: false, findings: [], inconclusive: true, reason: `${method} ${path} refused a body 1 KB under the stated ${human(limit)} (${below.status}), so a refusal above it would not show the limit: a length rule on the field could refuse both.` };
  }
  const above = await send(over, 'over-limit', `a ${human(limit + MARGIN_BYTES)} body, 1 KB over the stated ${human(limit)}`);
  if (!above.allowed) return { skipped: true, decision: above.decision, findings: [] };
  const kept = r => ({ ...r, requestBody: `[${human(r === below ? limit - MARGIN_BYTES : limit + MARGIN_BYTES)} of filler, not kept]` });
  if (ok2xx(above)) {
    return { skipped: false, findings: [{
      category: 'PayloadAboveStatedLimit', subject: `payload-stated:${method}:${path}`,
      title: `${method} ${path} accepts a body larger than the stated ${human(limit)} limit`,
      endpoint: path, httpMethod: method, observedAsRole: id.as,
      description: `The business rules state a request limit of ${human(limit)}. A body 1 KB under it was accepted (${below.status}), and so was one 1 KB over it (${above.status}).`,
      impact: 'The limit the application is meant to enforce is not enforced, so larger bodies are processed in full.',
      remediation: `Set the server's request body limit to the stated ${human(limit)} and answer 413 above it.`,
      cwe: 'CWE-770', cweConfidence: 'confirmed', owaspApiCategory: 'API4:2023', owaspWebCategory: 'A04:2021',
      severityFactors: new SeverityFactors('straightforward', 'limited', id.headers.cookie || id.headers.authorization ? 'authenticatedUser' : 'none', 'none', 'public', true),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [kept(below), kept(above)]
    }] };
  }
  return { skipped: false, findings: [], ok: true,
    detail: `a body 1 KB under the stated ${human(limit)} was accepted (${below.status}) and one 1 KB over it was refused (${above.status}${above.status === 413 ? '' : ', not the 413 that names the reason'})` };
}

const FILE_EXTENSION = /\.(pdf|csv|xlsx?|docx?|zip|png|jpe?g|txt|json|xml)$/i;
const FILE_WORDS = /\/(download|files?|attachments?|documents?|statements?|invoices?|exports?|uploads?|reports?)\b/i;

/** The address with its last number moved by `delta`, or null when it carries none. */
export function neighbour(address, delta) {
  const u = new URL(address, 'http://x');
  for (const [k, v] of [...u.searchParams.entries()].reverse()) {
    if (/^\d+$/.test(v)) { u.searchParams.set(k, String(Number(v) + delta)); return u.pathname + u.search; }
  }
  const m = /^(.*\D)?(\d+)(\D*)$/.exec(u.pathname);
  if (!m) return null;
  const n = Number(m[2]) + delta;
  if (n < 0) return null;
  const padded = String(n).padStart(m[2].length, '0');
  return `${m[1] ?? ''}${padded}${m[3]}${u.search}`;
}

/** Whether an address names a file: an extension, or a download-ish path with a number in it. */
export const looksLikeFile = address => {
  try { const p = new URL(address, 'http://x'); return FILE_EXTENSION.test(p.pathname) || (FILE_WORDS.test(p.pathname) && /\d/.test(p.pathname + p.search)); }
  catch { return false; }
};

/**
 * Files reached by counting (SEC-048, WSTG-ATHZ-01).
 *
 * For each file address the crawl saw: is it served signed out at all? If not, the next question
 * is not this check's. If it is, the numbers either side are asked, signed out, beside a control
 * a long way off that should not exist. A neighbour served with a body of the same kind, unlike
 * the original's and unlike the control's answer, is a file nobody linked to that anyone can
 * fetch by counting. At most three files are asked, two neighbours each.
 */
export async function checkGuessedFiles(scanner, baseUrl, { fileUrls = [], testId = 'SECA-GUESSED-FILES' }) {
  const files = [...new Set(fileUrls.filter(looksLikeFile))].filter(f => neighbour(f, 1)).slice(0, 3);
  if (files.length === 0) {
    return { skipped: false, findings: [], inconclusive: true, reason: 'The crawl saw no file address carrying a number, so there was nothing to count from.' };
  }
  const get = (path, suffix, note) => scanner.request({ url: at(baseUrl, path), risk: SECURITY_RISK.ACTIVE, as: 'unauthenticated',
    testId: `${testId}:${suffix}`, note });
  const findings = [];
  const notes = [];
  for (const [i, file] of files.entries()) {
    const original = await get(file, `original-${i}`, 'the file as the crawl saw it, signed out');
    if (!original.allowed) return { skipped: true, decision: original.decision, findings: [] };
    if (!ok2xx(original)) { notes.push(`${file} is refused signed out (${original.status})`); continue; }
    const control = await get(neighbour(file, 9_000_000) ?? file, `control-${i}`, 'a number far away that should not exist');
    if (!control.allowed) return { skipped: true, decision: control.decision, findings: [] };
    const originalText = textOf(original);
    const kind = typeOf(original).split(';')[0];
    const served = [];
    for (const delta of [-1, 1]) {
      const path = neighbour(file, delta);
      if (!path) continue;
      const r = await get(path, `neighbour-${i}-${delta > 0 ? 'next' : 'previous'}`, `the file numbered ${delta > 0 ? 'one after' : 'one before'}, signed out`);
      if (!r.allowed) return { skipped: true, decision: r.decision, findings: [] };
      const text = textOf(r);
      if (ok2xx(r) && typeOf(r).split(';')[0] === kind && text !== originalText && !(ok2xx(control) && text === textOf(control))) served.push({ path, r });
    }
    if (served.length === 0) { notes.push(`${file} is served signed out, and its neighbours are not`); continue; }
    findings.push({
      category: 'ForcedBrowsing', subject: `guessed-file:${file.replace(/\d+/g, '{n}')}`,
      title: 'Files nobody linked to are served to anyone who counts',
      endpoint: file.replace(/\d+(?=\D*$)/, '{n}'), httpMethod: 'GET', observedAsRole: 'unauthenticated',
      description: `${file} is served without a sign-in, and so ${served.length === 1 ? 'is' : 'are'} ${served.map(s => s.path).join(' and ')}, `
        + `each a different ${kind || 'file'}, while a number far off answered ${control.status}. Nothing but the number stands between a stranger and these files.`,
      impact: 'Every file in the series can be downloaded by counting, without an account.',
      remediation: 'Check, on every download, that the signed-in caller may read that file, and name files with unguessable identifiers as well.',
      cwe: 'CWE-425', cweConfidence: 'confirmed', owaspApiCategory: 'API1:2023', owaspWebCategory: 'A01:2021',
      severityFactors: new SeverityFactors('trivial', 'serious', 'none', 'personalData', 'public'),
      confidence: confidenceFrom({ reproduced: served.length > 1, corroborated: true, unambiguous: true }),
      exchanges: [original, control, ...served.map(s => s.r)]
    });
  }
  if (findings.length > 0) return { skipped: false, findings, notes };
  return { skipped: false, findings: [], ok: true, detail: notes.join('; ') };
}
