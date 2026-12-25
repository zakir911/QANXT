/**
 * Which scripts a page runs, against the list its owner approved (SEC-118, SEC-119).
 *
 * PCI DSS 6.4.3 asks for exactly this on payment pages: an inventory of the scripts that are
 * authorised, and a way to tell that each is still the script that was authorised. A skimmer
 * injected into a payment page arrives as a script nobody listed, or as a listed script whose
 * content changed. So the question is asked against an inventory the owner keeps (recorded from
 * a build they trust with `recordScriptInventory`, then reviewed), never against a guess about
 * which scripts look legitimate.
 *
 * Each script is identified by where it loads from (or, inline, by its own content) and pinned
 * by a SHA-256 digest in the same form an integrity attribute takes, so an inventory entry can be
 * copied into the page's own `integrity` attribute.
 *
 * Without an inventory, only one thing is reported: a script whose own text carries a strong
 * obfuscation signature (a packer, or code decoded and then executed). A minified bundle is not
 * obfuscated, and a development build that wraps its modules in eval is not either; both are
 * tested.
 */

import { createHash } from 'node:crypto';
import { SECURITY_RISK } from './scope-guard.mjs';
import { SeverityFactors, confidenceFrom } from './severity.mjs';

const attr = (tag, name) => {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3]) : null;
};

/** The scripts a page's markup loads: external by address, inline by content. JSON blocks are data. */
export function scriptsIn(html, pageUrl) {
  const out = [];
  for (const m of String(html ?? '').matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const open = `<script ${m[1]}>`;
    const type = (attr(open, 'type') ?? '').toLowerCase();
    if (type && !/javascript|module|ecmascript/.test(type)) continue;
    const src = attr(open, 'src');
    if (src) {
      try { out.push({ kind: 'external', src: new URL(src, pageUrl).toString() }); } catch { /* not an address */ }
    } else if (m[2].trim() !== '') {
      out.push({ kind: 'inline', content: m[2] });
    }
  }
  return out;
}

export const digestOf = text => `sha256-${createHash('sha256').update(String(text)).digest('base64')}`;

/**
 * Whether a script's own text carries a strong obfuscation signature, and which. Strong only:
 * a packer's unpacking function, or text decoded and handed straight to eval or Function. A
 * webpack development build (`eval("…//# sourceURL=webpack://…")`) is excluded by name.
 */
export function obfuscationSignature(text) {
  const t = String(text ?? '');
  if (/eval\(function\(p,a,c,k,e,[rd]\)/.test(t)) return 'a packer\'s self-unpacking function (eval(function(p,a,c,k,e,…))';
  if (/\b(?:eval|Function)\s*\(\s*(?:atob|unescape|decodeURIComponent|String\.fromCharCode)\s*\(/.test(t)) return 'text decoded and executed in one step (eval(atob(…)) or similar)';
  const escapes = (t.match(/\\x[0-9a-f]{2}/gi) ?? []).length;
  if (t.length > 400 && escapes * 4 > t.length * 0.4 && /\b(?:eval|Function|setTimeout|document\.write)\b/.test(t) && !/sourceURL=webpack/.test(t)) {
    return `${Math.round((escapes * 4 * 100) / t.length)}% of the script is hex escapes, beside code that executes text`;
  }
  return null;
}

const looksLikePayment = (url, html) => /checkout|payment|pay\b|billing|card/i.test(new URL(url).pathname)
  || /autocomplete\s*=\s*["']?cc-number|name\s*=\s*["']?(card.?number|cc.?num|pan)\b/i.test(String(html ?? ''));

/**
 * The scripts a page runs, each with its digest. External scripts are fetched to digest them;
 * one outside the scope is listed without a digest and says why.
 */
const digested = new WeakMap();

export async function readScripts(scanner, url, { testId = 'SECP-SCRIPTS', headers = {} } = {}) {
  // One fetch per script per scan, however many pages load it.
  if (!digested.has(scanner)) digested.set(scanner, new Map());
  const cache = digested.get(scanner);
  // The page is read as the account the scan holds, so a page behind a sign-in shows its own scripts.
  const page = await scanner.request({ url, headers, risk: SECURITY_RISK.PASSIVE, testId: `${testId}:page`, note: 'the page, for the scripts it runs' });
  if (!page.allowed) return { page };
  const scripts = [];
  for (const [i, s] of scriptsIn(page.responseText, url).entries()) {
    if (s.kind === 'inline') { scripts.push({ id: `inline:${digestOf(s.content)}`, digest: digestOf(s.content), content: s.content }); continue; }
    if (!cache.has(s.src)) {
      const r = await scanner.request({ url: s.src, risk: SECURITY_RISK.PASSIVE, testId: `${testId}:script-${i}`, note: 'a script the page loads, to digest it' });
      cache.set(s.src, !r.allowed ? { id: s.src, digest: null, why: 'outside the scope, so it was not fetched' }
        : r.status !== 200 ? { id: s.src, digest: null, why: `answered ${r.status}` }
        : { id: s.src, digest: digestOf(r.responseText ?? ''), content: r.responseText ?? '' });
    }
    scripts.push(cache.get(s.src));
  }
  return { page, scripts, payment: looksLikePayment(url, page.responseText) };
}

/** An inventory to review and keep: one entry per script, by page path. */
export async function recordScriptInventory(scanner, urls, options = {}) {
  const entries = [];
  for (const url of urls) {
    const r = await readScripts(scanner, url, options);
    for (const s of r.scripts ?? []) if (s.digest) entries.push({ page: new URL(url).pathname, script: s.id.startsWith('inline:') ? 'inline' : s.id, sha256: s.digest });
  }
  return entries;
}

export async function checkScriptInventory(scanner, url, { inventory = null, testId = 'SECP-SCRIPTS' } = {}) {
  const read = await readScripts(scanner, url, { testId });
  if (!read.page.allowed) return { skipped: true, decision: read.page.decision, findings: [] };
  const path = new URL(url).pathname;
  const findings = [];
  const where = read.payment ? 'a payment page' : 'the page';
  for (const s of read.scripts) {
    const signature = s.content ? obfuscationSignature(s.content) : null;
    if (!signature) continue;
    findings.push({
      category: 'ObfuscatedScript', subject: `obfuscated-script:${s.id.startsWith('inline:') ? `${path}:${s.digest}` : s.id}`,
      title: `${read.payment ? 'A payment page' : 'A page'} runs a script that hides what it does`,
      endpoint: path, httpMethod: 'GET', parameter: s.id.startsWith('inline:') ? 'inline script' : s.id,
      description: `${path} runs ${s.id.startsWith('inline:') ? 'an inline script' : s.id} (${s.digest}) whose text carries ${signature}. `
        + 'Legitimate code is minified, not disguised; this is the shape injected skimmers and malicious tags usually take.',
      impact: read.payment ? 'Whatever is typed on this page, card details included, may be read and sent elsewhere by code nobody can review.'
        : 'Code nobody can review runs with the page\'s full access.',
      remediation: 'Find where the script comes from. If it is not yours, remove it and find how it got there; if it is, ship it unobfuscated.',
      cwe: 'CWE-506', cweConfidence: 'likely', owaspWebCategory: 'A08:2021',
      severityFactors: new SeverityFactors('straightforward', read.payment ? 'severe' : 'serious', 'none', read.payment ? 'credentials' : 'personalData', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: false }),
      exchanges: [read.page]
    });
  }
  if (!inventory) {
    const listed = read.scripts.map(s => `${s.id.startsWith('inline:') ? 'inline' : s.id}${s.digest ? ` ${s.digest}` : ` (${s.why})`}`);
    if (findings.length > 0) return { skipped: false, findings };
    return { skipped: false, findings: [], inconclusive: true, scripts: listed,
      reason: `No script inventory was supplied, so whether these ${read.scripts.length} scripts on ${where} are the authorised ones was not asked. `
        + 'Record one from a build you trust, review it, and give it to the scan.' };
  }
  const forPage = inventory.filter(e => e.page === path || e.page === '*');
  for (const s of read.scripts) {
    if (!s.digest) continue;
    const name = s.id.startsWith('inline:') ? 'inline' : s.id;
    const known = forPage.filter(e => e.script === name);
    if (known.some(e => e.sha256 === s.digest)) continue;
    const changed = name !== 'inline' && known.length > 0;
    findings.push({
      category: changed ? 'ChangedScript' : 'UnauthorisedScript',
      subject: `script-inventory:${path}:${name === 'inline' ? s.digest : name}`,
      title: changed ? `A script on ${where} is not the one that was authorised` : `${read.payment ? 'A payment page' : 'A page'} runs a script nobody authorised`,
      endpoint: path, httpMethod: 'GET', parameter: name === 'inline' ? 'inline script' : name,
      description: changed
        ? `${path} loads ${name}, which the inventory lists as ${known.map(e => e.sha256).join(' or ')}. What it served now digests to ${s.digest}.`
        : `${path} runs ${name === 'inline' ? `an inline script (${s.digest})` : `${name} (${s.digest})`}, which the inventory does not list for this page.`,
      impact: read.payment ? 'An unreviewed script on a payment page can read card details as they are typed: the way most card skimming works.'
        : 'Code that was never reviewed runs with the page\'s full access.',
      remediation: 'If the change is yours, review it and update the inventory. If not, remove it and find how it got there. Pin third-party scripts with an integrity attribute.',
      cwe: 'CWE-829', cweConfidence: 'confirmed', owaspWebCategory: 'A08:2021',
      severityFactors: new SeverityFactors('straightforward', read.payment ? 'severe' : 'limited', 'none', read.payment ? 'credentials' : 'nonSensitive', 'public'),
      confidence: confidenceFrom({ reproduced: false, corroborated: true, unambiguous: true }),
      exchanges: [read.page]
    });
  }
  if (findings.length > 0) return { skipped: false, findings };
  const missing = forPage.filter(e => !read.scripts.some(s => (s.id.startsWith('inline:') ? 'inline' : s.id) === e.script && s.digest === e.sha256));
  return { skipped: false, findings: [], ok: true,
    detail: `all ${read.scripts.filter(s => s.digest).length} scripts on ${where} match the inventory`
      + `${missing.length ? `; ${missing.length} listed script(s) were not seen, which is not a risk but may mean the inventory is out of date` : ''}`
      + `${read.scripts.some(s => !s.digest) ? `; ${read.scripts.filter(s => !s.digest).length} could not be digested` : ''}` };
}
