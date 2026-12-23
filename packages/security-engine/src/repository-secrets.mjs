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

export function scanFolderForSecrets(root, { maxFiles = 20000, maxBytes = 1024 * 1024 } = {}) {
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
