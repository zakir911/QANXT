/**
 * What a page's own code and files give away (SEC-030, SEC-059, SEC-061, SEC-099, SEC-108,
 * SEC-115, SEC-116, SEC-120, SEC-123).
 *
 * `checkScriptReview` reads the scripts a page runs, once each per scan, and asks of the
 * application's own (same-origin and inline) code: is it shipped unminified, does it carry
 * debugger statements, console logging or mock data, does it name privileged routes and do they
 * answer, does a message listener act on messages without asking who sent them, does any
 * WebAssembly it loads hold a secret, is it obfuscated, and does it use WebAuthn, which needs a
 * person to test. Of third-party scripts it asks one thing: is it loaded from a domain known to
 * have been taken over and used to serve malware.
 *
 * Advice is reported as advice. Unminified code, ordinary obfuscation and the WebAuthn note are
 * Informational, because none is a vulnerability; they are what a reviewer would mention.
 *
 * `checkDocumentMetadata` downloads the documents and photos a page links to on its own site
 * and reads the metadata inside them: the author, the software, the device, and a location.
 */

import { inflateRawSync } from 'node:zlib';
import { SECURITY_RISK } from './scope-guard.mjs';
import { SeverityFactors, confidenceFrom } from './severity.mjs';
import { readScripts, scriptsIn, obfuscationSignature } from './checks-scripts.mjs';
import { SCRIPT_SECRET_PATTERNS } from './checks-passive.mjs';

/** Domains that were taken over and made to serve malware in place of the library people loaded. */
export const TAKEN_OVER_HOSTS = ['polyfill.io', 'polyfill.com', 'bootcss.com', 'bootcdn.net', 'staticfile.org', 'staticfile.net'];
export const takenOver = host => TAKEN_OVER_HOSTS.find(h => host === h || host.endsWith(`.${h}`)) ?? null;

/** Unminified: long, many lines, short lines, indented. A bundle is one or a few very long lines. */
export function minificationOf(text) {
  const t = String(text ?? '');
  if (t.length < 4000) return null;
  const lines = t.split('\n').filter(l => l.trim() !== '');
  if (lines.length < 40) return null;
  const average = t.length / lines.length;
  const indented = lines.filter(l => /^[ \t]+\S/.test(l)).length / lines.length;
  return average < 80 && indented > 0.3 ? `${lines.length} lines averaging ${Math.round(average)} characters, ${Math.round(indented * 100)}% of them indented` : null;
}

/** Left in from development: a debugger statement, console logging, mock data. */
export function debugLeftovers(text) {
  const t = String(text ?? '');
  const found = [];
  if (/(?:^|[;{}\s])debugger\s*;/m.test(t)) found.push('a debugger statement');
  const logs = (t.match(/\bconsole\.(?:log|debug|trace)\s*\(/g) ?? []).length;
  if (logs >= 5) found.push(`${logs} console.log calls`);
  for (const [pattern, what] of [[/\blorem ipsum\b/i, 'placeholder text (lorem ipsum)'], [/\bmock(?:Data|Users|Api|Responses?)\b/, 'mock data'], [/\bfaker\.\w+\(/, 'generated fake data (faker)']]) {
    if (pattern.test(t)) found.push(what);
  }
  return found;
}

/** Route addresses a bundle names under an administrative or internal prefix. */
export function privilegedRoutes(text) {
  const found = new Set();
  for (const m of String(text ?? '').matchAll(/["'`](\/(?:admin|internal|debug|_debug|__debug__|staff|superuser|backoffice|backstage)(?:\/[\w\-/]*)?)["'`]/gi)) {
    found.add(m[1].replace(/\/+$/, '') || m[1]);
    if (found.size >= 8) break;
  }
  return [...found];
}

/** Message listeners whose next lines never read the sender's origin. */
export function messageListenersWithoutOrigin(text) {
  const t = String(text ?? '');
  const out = [];
  for (const m of t.matchAll(/addEventListener\(\s*["']message["']\s*,|\bonmessage\s*=/g)) {
    // A worker's or socket's message handler has no origin to check; only the window's does.
    const before = t.slice(Math.max(0, m.index - 40), m.index);
    if (/\b(?:worker|socket|ws|port|channel|source)\s*\.\s*$/i.test(before)) continue;
    const body = t.slice(m.index, m.index + 700);
    if (!/\.origin\b|\borigin\s*[!=]==?/.test(body)) out.push(body.slice(0, 90).replace(/\s+/g, ' '));
  }
  return out.slice(0, 3);
}

/** Ordinary obfuscation of the application's own code: hexadecimal identifiers, javascript-obfuscator's style. */
export function ownObfuscation(text) {
  const t = String(text ?? '');
  if (obfuscationSignature(t)) return null;
  const ids = new Set(t.match(/\b_0x[0-9a-f]{4,6}\b/gi) ?? []);
  return ids.size >= 20 ? `${ids.size} distinct _0x… identifiers` : null;
}

export const usesWebAuthn = text => /navigator\.credentials\.(?:create|get)\s*\(/.test(String(text ?? ''));

/** The WebAssembly modules a script or page names on its own site. */
export function wasmAddresses(text, pageUrl) {
  const host = new URL(pageUrl).host;
  const found = new Set();
  for (const m of String(text ?? '').matchAll(/["'`]([^"'`\s]{1,200}\.wasm)(?:\?[^"'`\s]*)?["'`]/g)) {
    try { const u = new URL(m[1], pageUrl); if (u.host === host) found.add(u.toString()); } catch { /* not an address */ }
  }
  return [...found].slice(0, 3);
}

/** Printable runs in a binary file, the way `strings` reads one. */
export const stringsIn = (bytes, min = 8) => (Buffer.from(bytes).toString('latin1').match(new RegExp(`[\\x20-\\x7e]{${min},}`, 'g')) ?? []);

const ADVICE = () => new SeverityFactors('theoretical', 'minimal', 'authenticatedUser', 'none', 'authenticatedUsers');
const LOW = () => new SeverityFactors('theoretical', 'limited', 'none', 'nonSensitive', 'public');

export async function checkScriptReview(scanner, url, { testId = 'SECP-REVIEW', headers = {}, label = null } = {}) {
  const read = await readScripts(scanner, url, { testId, headers });
  if (!read.page.allowed) return { skipped: true, decision: read.page.decision, findings: [] };
  const page = new URL(url);
  const path = page.pathname;
  const findings = [];
  const finding = (category, title, description, extra) => findings.push({
    category, subject: `${category}:${path}`, title, endpoint: path, httpMethod: 'GET', description,
    confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }), exchanges: [read.page], ...extra
  });

  // Third-party scripts: listed, and judged only against domains known to have been taken over.
  const thirdParty = new Set();
  for (const s of scriptsIn(read.page.responseText, url)) {
    if (s.kind !== 'external') continue;
    const host = new URL(s.src).host;
    if (host === page.host) continue;
    thirdParty.add(host);
    const bad = takenOver(host);
    if (bad) finding('CompromisedScriptSource', 'A script is loaded from a domain that was taken over to serve malware',
      `${path} loads ${s.src}. ${bad} changed hands and was used to serve malicious code in place of the library it used to host, so whatever it serves now runs in this page.`,
      { parameter: s.src, impact: 'The code that runs on this page is chosen by whoever controls that domain now.',
        remediation: 'Remove the script, or serve a reviewed copy from your own site with an integrity hash.',
        cwe: 'CWE-829', cweConfidence: 'confirmed', owaspWebCategory: 'A08:2021',
        severityFactors: new SeverityFactors('straightforward', 'severe', 'none', 'credentials', 'public') });
  }

  const own = read.scripts.filter(s => s.content && (s.id.startsWith('inline:') || new URL(s.id).host === page.host));
  const name = s => (s.id.startsWith('inline:') ? 'an inline script' : new URL(s.id).pathname);
  const each = (fn) => own.map(s => ({ s, r: fn(s.content) })).filter(x => (Array.isArray(x.r) ? x.r.length > 0 : x.r));

  const unminified = each(minificationOf).filter(x => !x.s.id.startsWith('inline:'));
  if (unminified.length > 0) finding('UnminifiedScript', 'Production scripts are shipped unminified',
    `${unminified.map(x => `${name(x.s)} (${x.r})`).join('; ')}. Readable source with its comments is larger to download and shows how the application works.`,
    { impact: 'Advice, not a vulnerability: slower pages, and the code is easier to study.', remediation: 'Build production scripts with minification.',
      cwe: 'CWE-1104', cweConfidence: 'likely', severityFactors: ADVICE() });

  const debug = each(debugLeftovers);
  if (debug.length > 0) finding('DebugCodeShipped', 'Debugging code or mock data is shipped to the browser',
    `${debug.map(x => `${name(x.s)}: ${x.r.join(', ')}`).join('; ')}.`,
    { impact: 'Console output can show internal values to anyone who opens the developer tools, and mock data or debugger statements show a build that was not meant for release.',
      remediation: 'Strip console logging and debugger statements in the production build, and keep mock data out of it.',
      cwe: 'CWE-489', cweConfidence: 'likely', owaspWebCategory: 'A05:2021', severityFactors: LOW() });

  const listeners = each(messageListenersWithoutOrigin);
  if (listeners.length > 0) finding('MessageListenerWithoutOriginCheck', 'A message listener acts on messages without checking who sent them',
    `${listeners.map(x => `${name(x.s)}: "${x.r[0]}…"`).join('; ')}. Its handler never reads event.origin, so any page that can open or frame this one can send it messages it will act on.`,
    { impact: 'If the handler changes state, navigates or writes into the page, another site can make it do so.',
      remediation: 'Compare event.origin with the origins you expect before using event.data.',
      cwe: 'CWE-346', cweConfidence: 'likely', owaspWebCategory: 'A01:2021', severityFactors: LOW(),
      confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: false }) });

  const obfuscated = each(ownObfuscation);
  if (obfuscated.length > 0) finding('ObfuscatedOwnCode', 'The application obfuscates its own scripts',
    `${obfuscated.map(x => `${name(x.s)} (${x.r})`).join('; ')}. Obfuscation hides nothing from a determined reader; it only makes review and incident response harder.`,
    { impact: 'Advice, not a vulnerability. Secrets and checks in client code are still readable however it is obfuscated.',
      remediation: 'Keep secrets and decisions on the server; ship minified code rather than obfuscated code.',
      cwe: 'CWE-656', cweConfidence: 'likely', severityFactors: ADVICE() });

  if (own.some(s => usesWebAuthn(s.content))) finding('ManualCheckNeeded', 'The page uses WebAuthn (passkeys or security keys), which needs testing by hand',
    `${path} calls navigator.credentials.create or .get. Registration and sign-in with a passkey or security key cannot be completed by an automated browser here, so the ceremony's checks (origin, challenge reuse, user verification) are not tested.`,
    { impact: 'A note for the tester, not a finding.', remediation: 'Test registration and sign-in with a real authenticator, following WSTG-ATHN and the WebAuthn level 2 relying-party checks.',
      cwe: 'CWE-287', cweConfidence: 'likely', severityFactors: ADVICE() });

  // Privileged routes named in the code: asked once each, beside an address that cannot exist.
  const routes = [...new Set(own.flatMap(s => privilegedRoutes(s.content)))].slice(0, 5);
  if (routes.length > 0) {
    const control = await scanner.request({ url: new URL(`/qanxt-no-such-route-${Date.now().toString(36)}`, url).toString(), headers, risk: SECURITY_RISK.PASSIVE, testId: `${testId}:control`, note: 'an address that cannot exist, to know what an unknown route answers' });
    const answered = [];
    for (const r of routes) {
      const got = await scanner.request({ url: new URL(r, url).toString(), headers, risk: SECURITY_RISK.PASSIVE, testId: `${testId}:route`, note: 'a privileged route the code names' });
      if (!got.allowed) continue;
      const own = got.status === 200 && !(control.allowed && control.status === 200 && control.responseText === got.responseText);
      answered.push(`${r} (${got.status}${own ? ', with its own content' : ''})`);
    }
    if (answered.length > 0) finding('PrivilegedRouteInBundle', 'The shipped code names administrative or internal routes',
      `The page's own scripts name ${answered.join(', ')}. Asked as ${label ?? 'no account'}, a route answering with its own content is reachable by this account; one that is refused is still disclosed.`,
      { impact: 'Unreleased or administrative features are visible to anyone who reads the bundle, which tells an attacker where to look. A route that answers this account may be a missing permission check.',
        remediation: 'Split administrative code into a bundle served only to administrators, and check every route\'s permission on the server.',
        cwe: 'CWE-200', cweConfidence: 'likely', owaspWebCategory: 'A01:2021',
        severityFactors: answered.some(a => a.includes('own content')) ? new SeverityFactors('theoretical', 'limited', 'authenticatedUser', 'nonSensitive', 'authenticatedUsers') : ADVICE() });
  }

  // WebAssembly: its printable strings run through the same secret patterns as scripts.
  const wasm = [...new Set([...wasmAddresses(read.page.responseText, url), ...own.flatMap(s => wasmAddresses(s.content, url))])];
  for (const w of wasm) {
    const got = await scanner.request({ url: w, binary: true, risk: SECURITY_RISK.PASSIVE, testId: `${testId}:wasm`, note: 'a WebAssembly module the page loads, to read its strings' });
    if (!got.allowed || got.status !== 200 || !got.responseBytes) continue;
    const text = stringsIn(got.responseBytes).join('\n');
    for (const p of SCRIPT_SECRET_PATTERNS) {
      if (!p.pattern.test(text)) continue;
      finding('SecretInWebAssembly', `A WebAssembly module carries a ${p.name}`,
        `${new URL(w).pathname}, loaded by ${path}, contains a string in the format of a ${p.name}. Compiling code to WebAssembly does not hide its strings: they are read with one command.`,
        { parameter: new URL(w).pathname, impact: 'Anyone who loads the page can take the credential.', remediation: 'Remove it from the module, revoke it, and keep it on the server.',
          cwe: p.cwe, cweConfidence: 'confirmed', owaspWebCategory: 'A02:2021', severityFactors: new SeverityFactors('straightforward', 'severe', 'none', 'credentials', 'public'),
          subject: `SecretInWebAssembly:${new URL(w).pathname}:${p.name}` });
    }
  }

  const listed = thirdParty.size > 0 ? ` Third-party script hosts: ${[...thirdParty].join(', ')}.` : '';
  return findings.length > 0 ? { skipped: false, findings, detail: listed.trim() }
    : { skipped: false, findings, ok: true, detail: `${own.length} of the page's own scripts read; nothing to report.${listed}` };
}

// ---------------------------------------------------------------------------------------
// Document and photo metadata (SEC-099)
// ---------------------------------------------------------------------------------------

/** PDF Info and XMP: author, creator tool, producer. */
export function pdfMetadata(bytes) {
  const t = Buffer.from(bytes).toString('latin1');
  const out = {};
  for (const [key, label] of [['Author', 'author'], ['Creator', 'creating software'], ['Producer', 'producer']]) {
    const m = new RegExp(`/${key}\\s*\\(([^)]{1,200})\\)`).exec(t);
    if (m && m[1].trim()) out[label] = m[1].trim();
  }
  const xmp = /<dc:creator>[\s\S]*?<rdf:li[^>]*>([^<]{1,200})<\/rdf:li>/.exec(t);
  if (xmp && !out.author) out.author = xmp[1].trim();
  return out;
}

/** A file from a zip archive by name, stored or deflated: enough to read an Office document's properties. */
export function zipEntry(bytes, wanted) {
  const b = Buffer.from(bytes);
  for (let i = 0; i + 30 <= b.length; ) {
    if (b.readUInt32LE(i) !== 0x04034b50) { i++; continue; }
    const method = b.readUInt16LE(i + 8); const size = b.readUInt32LE(i + 18);
    const nameLength = b.readUInt16LE(i + 26); const extra = b.readUInt16LE(i + 28);
    const name = b.subarray(i + 30, i + 30 + nameLength).toString('utf8');
    const start = i + 30 + nameLength + extra;
    if (name === wanted && size > 0) {
      const data = b.subarray(start, start + size);
      try { return (method === 8 ? inflateRawSync(data) : data).toString('utf8'); } catch { return null; }
    }
    i = start + Math.max(size, 0);
  }
  return null;
}

export function officeMetadata(bytes) {
  const core = zipEntry(bytes, 'docProps/core.xml') ?? '';
  const app = zipEntry(bytes, 'docProps/app.xml') ?? '';
  const out = {};
  const tag = (xml, t) => new RegExp(`<${t}[^>]*>([^<]{1,200})</${t}>`).exec(xml)?.[1]?.trim();
  if (tag(core, 'dc:creator')) out.author = tag(core, 'dc:creator');
  if (tag(core, 'cp:lastModifiedBy')) out['last modified by'] = tag(core, 'cp:lastModifiedBy');
  if (tag(app, 'Company')) out.company = tag(app, 'Company');
  if (tag(app, 'Application')) out['creating software'] = tag(app, 'Application');
  return out;
}

/** EXIF from a JPEG: camera, software, artist, and whether a GPS position is recorded. */
export function exifMetadata(bytes) {
  const b = Buffer.from(bytes);
  if (b.readUInt16BE(0) !== 0xffd8) return {};
  for (let i = 2; i + 4 <= b.length; ) {
    if (b[i] !== 0xff) break;
    const marker = b[i + 1]; const length = b.readUInt16BE(i + 2);
    if (marker === 0xe1 && b.subarray(i + 4, i + 10).toString('latin1') === 'Exif\0\0') {
      const tiff = i + 10; const little = b.subarray(tiff, tiff + 2).toString('latin1') === 'II';
      const u16 = o => (little ? b.readUInt16LE(o) : b.readUInt16BE(o));
      const u32 = o => (little ? b.readUInt32LE(o) : b.readUInt32BE(o));
      const ifd = tiff + u32(tiff + 4); const out = {};
      const names = { 0x010f: 'camera make', 0x0110: 'camera model', 0x0131: 'software', 0x013b: 'artist' };
      for (let n = 0, count = u16(ifd); n < count; n++) {
        const e = ifd + 2 + n * 12; const tagId = u16(e);
        if (tagId === 0x8825) out.location = 'a GPS position is recorded';
        if (names[tagId] && u16(e + 2) === 2) {
          const len = u32(e + 4); const at = len <= 4 ? e + 8 : tiff + u32(e + 8);
          const v = b.subarray(at, at + len).toString('latin1').replace(/\0+$/, '').trim();
          if (v) out[names[tagId]] = v;
        }
      }
      return out;
    }
    i += 2 + length;
  }
  return {};
}

const DOCUMENT = /\.(pdf|docx|xlsx|pptx|jpe?g)(?:[?#]|$)/i;

export async function checkDocumentMetadata(scanner, url, { testId = 'SECP-METADATA', headers = {} } = {}) {
  const page = await scanner.request({ url, headers, risk: SECURITY_RISK.PASSIVE, testId: `${testId}:page`, note: 'the page, for the documents and photos it links to' });
  if (!page.allowed) return { skipped: true, decision: page.decision, findings: [] };
  const host = new URL(url).host;
  const files = new Set();
  for (const m of String(page.responseText ?? '').matchAll(/\b(?:href|src)\s*=\s*["']([^"']+)["']/gi)) {
    try { const u = new URL(m[1].replace(/&amp;/g, '&'), url); if (u.host === host && DOCUMENT.test(u.pathname)) files.add(u.toString()); } catch { /* not an address */ }
  }
  const leaks = [];
  const secrets = [];
  const exchanges = [page];
  for (const f of [...files].slice(0, 6)) {
    const got = await scanner.request({ url: f, headers, binary: true, risk: SECURITY_RISK.PASSIVE, testId: `${testId}:file`, note: 'a document or photo the page links to, to read its metadata' });
    if (!got.allowed || got.status !== 200 || !got.responseBytes) continue;
    exchanges.push(got);
    const ext = DOCUMENT.exec(new URL(f).pathname)[1].toLowerCase();
    const meta = ext === 'pdf' ? pdfMetadata(got.responseBytes) : ext.startsWith('jp') ? exifMetadata(got.responseBytes) : officeMetadata(got.responseBytes);
    if (Object.keys(meta).length > 0) leaks.push({ file: new URL(f).pathname, meta });
    // The file's own text, the way `strings` reads it, through the same patterns as scripts (SEC-120).
    // An Office document is compressed, so its parts are read out first.
    const text = ext === 'pdf' || ext.startsWith('jp') ? stringsIn(got.responseBytes).join('\n')
      : ['word/document.xml', 'xl/sharedStrings.xml', 'ppt/slides/slide1.xml', 'docProps/core.xml'].map(n => zipEntry(got.responseBytes, n) ?? '').join('\n');
    for (const p of SCRIPT_SECRET_PATTERNS) if (p.pattern.test(text)) secrets.push({ file: new URL(f).pathname, name: p.name, cwe: p.cwe, exchange: got });
  }
  const secretFindings = secrets.map(x => ({
    category: 'SecretInDownload', subject: `SecretInDownload:${x.file}:${x.name}`,
    title: `A file the site publishes carries a ${x.name}`,
    endpoint: x.file, httpMethod: 'GET', parameter: x.file,
    description: `${x.file}, linked from ${new URL(url).pathname}, contains a string in the format of a ${x.name}.`,
    impact: 'Anyone who downloads the file can take the credential.',
    remediation: 'Remove it from the file, revoke it, and republish the file.',
    cwe: x.cwe, cweConfidence: 'confirmed', owaspWebCategory: 'A02:2021',
    severityFactors: new SeverityFactors('straightforward', 'severe', 'none', 'credentials', 'public'),
    confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }), exchanges: [page, x.exchange]
  }));
  if (leaks.length === 0 && secretFindings.length > 0) return { skipped: false, findings: secretFindings };
  if (leaks.length === 0) return { skipped: false, findings: [], ok: true, detail: files.size === 0 ? 'The page links to no document or photo on its own site.' : `${Math.min(files.size, 6)} documents or photos read; none carries metadata worth reporting.` };
  const located = leaks.some(l => l.meta.location);
  const people = leaks.some(l => l.meta.author || l.meta.artist || l.meta['last modified by']);
  return { skipped: false, findings: [{
    category: 'DocumentMetadata', subject: `DocumentMetadata:${new URL(url).pathname}`,
    title: located ? 'A photo the site publishes records where it was taken' : 'Documents the site publishes carry their authors\' details',
    endpoint: new URL(url).pathname, httpMethod: 'GET', parameter: leaks.map(l => l.file).join(', '),
    description: leaks.map(l => `${l.file}: ${Object.entries(l.meta).map(([k, v]) => `${k} "${v}"`).join(', ')}`).join('; ') + '.',
    impact: `${people ? 'Names of staff and the software they use help an attacker target them. ' : ''}${located ? 'A GPS position can locate a person or a site.' : 'Software versions say what to attack.'}`,
    remediation: 'Strip metadata when documents and photos are published (most image pipelines and PDF exporters can).',
    cwe: 'CWE-212', cweConfidence: 'confirmed', owaspWebCategory: 'A01:2021',
    severityFactors: new SeverityFactors('theoretical', located ? 'serious' : 'minimal', 'none', people || located ? 'personalData' : 'nonSensitive', 'public'),
    confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }), exchanges
  }, ...secretFindings] };
}
