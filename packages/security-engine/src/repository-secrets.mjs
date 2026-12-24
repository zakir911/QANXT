/**
 * Keys and passwords committed to a source tree (SEC-081).
 *
 * The scan sees the running application; this sees the folder its owner points it at, which is
 * the only way the tool can read a repository. It reads the working tree, not history: a secret
 * deleted in a later commit is still in history, and the report says that it was not looked at.
 *
 * Two kinds of evidence. Provider formats that nothing but a real secret is spelled as (the same
 * strict list the page-script check uses), anywhere. And a value assigned to a name that says it
 * is a secret, quoted, eight characters or more, that is not a placeholder or a test fixture's
 * obvious stand-in. A secret's value is never printed: each finding carries
 * the file, the line and a fingerprint, so two reports can be compared without either leaking it.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join, relative, extname, basename } from 'node:path';
import { SCRIPT_SECRET_PATTERNS } from './checks-passive.mjs';

const SKIPPED_FOLDERS = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'bin', 'obj', 'vendor', 'coverage', '.next', '.venv', 'venv', '__pycache__', 'target']);
const SKIPPED_FILES = /(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|.*\.min\.js|.*\.map)$/;
const BINARY = new Set(['.png', '.jpg', '.jpeg', '.gif', '.ico', '.pdf', '.zip', '.gz', '.woff', '.woff2', '.ttf', '.eot', '.mp4', '.dll', '.exe', '.so', '.class', '.jar']);

// The name must start a token: `current-password' : 'new-password'` is a ternary of two attribute
// values, not an assignment, and the name inside `current-password` is not a variable.
const ASSIGNED = /(?<![-\w])([A-Za-z_]*(?:password|passwd|pwd|secret|api[_-]?key|apikey|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|connection[_-]?string))\b["']?\s*[:=]\s*["']([^"'\s]{8,})["']/i;
// A dotted or slashed run of lower-case words is an identifier or a path (`auth.reauth-sensitive`),
// not a password.
const IDENTIFIER = /^[a-z]+(?:-[a-z]+)*(?:[./:][a-z-]+)+$/;
const PLACEHOLDER = /^(?:x{4,}|\*{4,}|\.{3,}|changeme|change[_-]?me|password\d*|secret|example\w*|your[\w-]*|placeholder|dummy\w*|test\w*|fake\w*|sample\w*|todo|redacted|none|null|undefined|<.*>|\{.*\}|\$\{.*\}|\$\(.*\)|%.*%|process\.env.*|env\(.*\))$/i;

const fingerprint = v => createHash('sha256').update(v).digest('hex').slice(0, 12);

/**
 * Customer data in a source tree (TSC-044): what a support ticket, a pasted report or a fixture
 * copied from production leaves behind. Three shapes that are almost never anything else: an
 * email address at a real domain, a card number that passes Luhn, and an Indian PAN. The
 * domains reserved for documentation and testing (RFC 2606, RFC 6761) are not customers, and
 * neither are the card numbers the card schemes publish for testing.
 */
const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;
const RESERVED_DOMAIN = /(?:^|\.)(?:example\.(?:com|net|org)|example|test|invalid|localhost|local)$/i;
const CARD = /(?<![\d.])(?:\d[ -]?){12,18}\d(?![\d.])/g;
const TEST_CARDS = new Set(['4111111111111111', '4242424242424242', '5555555555554444', '5105105105105100', '378282246310005',
  '371449635398431', '6011111111111117', '30569309025904', '3566002020360505', '4000056655665556', '4012888888881881', '4222222222222']);
const PAN = /\b[A-Z]{3}[PCHFATBLJG][A-Z]\d{4}[A-Z]\b/g;

export function luhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

/**
 * Whether a run of digits is shaped like a card the schemes issue: a known issuer prefix at a
 * length that issuer uses. Without this, one fourteen-digit migration timestamp in ten passes
 * Luhn by chance.
 */
export function cardShaped(d) {
  const n = d.length; const p2 = Number(d.slice(0, 2)); const p3 = Number(d.slice(0, 3)); const p4 = Number(d.slice(0, 4));
  if (d[0] === '4') return n === 13 || n === 16 || n === 19;                                    // Visa
  if ((p2 >= 51 && p2 <= 55) || (p4 >= 2221 && p4 <= 2720)) return n === 16;                     // Mastercard
  if (p2 === 34 || p2 === 37) return n === 15;                                                   // American Express
  if (p4 === 6011 || p2 === 65 || (p3 >= 644 && p3 <= 649)) return n >= 16 && n <= 19;           // Discover
  if (p2 === 36 || p2 === 38 || (p3 >= 300 && p3 <= 305)) return n >= 14 && n <= 19;             // Diners Club
  if (p4 >= 3528 && p4 <= 3589) return n >= 16 && n <= 19;                                       // JCB
  if (p2 === 60 || p2 === 81 || p2 === 82 || p3 === 508) return n === 16;                        // RuPay
  return false;
}

/** Customer data on one line: each match's kind and a fingerprint, never the value. */
export function customerDataIn(line) {
  const found = [];
  for (const m of line.matchAll(EMAIL)) if (!RESERVED_DOMAIN.test(m[1])) found.push({ kind: 'an email address at a real domain', value: m[0] });
  for (const m of line.matchAll(CARD)) {
    const digits = m[0].replace(/[ -]/g, '');
    if (cardShaped(digits) && luhn(digits) && !TEST_CARDS.has(digits)) found.push({ kind: 'a payment card number', value: digits });
  }
  for (const m of line.matchAll(PAN)) found.push({ kind: 'an Indian PAN', value: m[0] });
  return found.map(f => ({ kind: f.kind, fingerprint: fingerprint(f.value) }));
}

function* walk(dir, root, limits) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (limits.files >= limits.maxFiles) return;
    const full = join(dir, e.name);
    if (e.isDirectory()) { if (!SKIPPED_FOLDERS.has(e.name)) yield* walk(full, root, limits); continue; }
    if (!e.isFile()) continue;
    const rel = relative(root, full).split('\\').join('/');
    if (SKIPPED_FILES.test(rel) || BINARY.has(extname(e.name).toLowerCase())) continue;
    limits.files++;
    yield { full, rel };
  }
}

/**
 * The files a git checkout tracks, which is what "the repository" holds: local run output, build
 * caches and ignored secrets files are not in it. Null when the folder is not a checkout.
 */
function* tracked(root, limits) {
  let listed;
  try { listed = execFileSync('git', ['-C', root, 'ls-files', '-z'], { maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).toString(); } catch { return null; }
  for (const rel of listed.split('\u0000').filter(Boolean)) {
    if (limits.files >= limits.maxFiles) return;
    if (rel.split('/').some(part => SKIPPED_FOLDERS.has(part)) || SKIPPED_FILES.test(rel) || BINARY.has(extname(rel).toLowerCase())) continue;
    limits.files++;
    yield { full: join(root, rel), rel };
  }
}

const isCheckout = root => { try { execFileSync('git', ['-C', root, 'rev-parse', '--is-inside-work-tree'], { stdio: 'ignore' }); return true; } catch { return false; } };

export function scanFolderForSecrets(root, { maxFiles = 20000, maxBytes = 1024 * 1024, customerData = false } = {}) {
  const limits = { files: 0, maxFiles };
  const checkout = isCheckout(root);
  const findings = [];
  let skippedLarge = 0;
  for (const { full, rel } of checkout ? tracked(root, limits) : walk(root, root, limits)) {
    let text;
    try {
      if (statSync(full).size > maxBytes) { skippedLarge++; continue; }
      text = readFileSync(full, 'utf8');
    } catch { continue; }
    if (text.includes('\u0000')) continue;
    const isTest = /(?:^|\/)(?:tests?|__tests__|spec|fixtures?|test-lab)\//i.test(rel) || /\.(?:test|spec)\.[a-z]+$/i.test(rel);
    const lines = text.split(/\r?\n/);
    lines.forEach((line, i) => {
      for (const { name, pattern, cwe } of SCRIPT_SECRET_PATTERNS) {
        const m = pattern.exec(i + 1 < lines.length && name === 'private key' ? `${line}\n${lines[i + 1]}` : line);
        if (m && !/EXAMPLE/.test(m[0])) findings.push({ file: rel, line: i + 1, kind: name, cwe, fingerprint: fingerprint(m[0]), inTests: isTest });
      }
      const a = ASSIGNED.exec(line);
      // A lookup (`password = process.env.X`) never matches: the value must be quoted straight
      // after the sign. A quoted default beside a lookup is a committed secret, and is reported.
      if (a && !PLACEHOLDER.test(a[2]) && !IDENTIFIER.test(a[2])) {
        findings.push({ file: rel, line: i + 1, kind: `value assigned to ${a[1]}`, cwe: 'CWE-798', fingerprint: fingerprint(a[2]), inTests: isTest });
      }
      if (customerData) for (const c of customerDataIn(line)) findings.push({ file: rel, line: i + 1, ...c, cwe: 'CWE-359', inTests: isTest });
    });
    if (/^\.env(?:\.[\w-]+)?$/.test(basename(rel)) && !/\.(?:example|sample|template)$/.test(rel)
        && lines.some(l => /^\s*[A-Z_]*(?:KEY|SECRET|TOKEN|PASSWORD)[A-Z_]*\s*=\s*\S{8,}/.test(l))) {
      findings.push({ file: rel, line: 1, kind: 'an environment file holding secrets is in the tree', cwe: 'CWE-538', fingerprint: fingerprint(rel), inTests: isTest });
    }
  }
  return { findings, filesRead: limits.files, truncated: limits.files >= maxFiles, skippedLarge, read: checkout ? 'tracked files' : 'every file',
    note: `${checkout ? 'The files git tracks were read' : 'The folder is not a git checkout, so every file in it was read'}; history was not. `
      + 'A secret removed by a later commit is still in history and needs rotating.' };
}
