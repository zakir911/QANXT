#!/usr/bin/env node
/**
 * Keys and passwords committed to a source tree (SEC-081). Never prints a secret's value.
 *
 *   node packages/security-engine/cli/scan-repository-secrets.mjs <folder> [--include-tests]
 *
 * Exits 1 when anything outside test folders is found, so it can gate a build.
 */
import { scanFolderForSecrets } from '../src/repository-secrets.mjs';

const args = process.argv.slice(2);
const folder = args.find(a => !a.startsWith('--'));
if (!folder) { console.error('usage: scan-repository-secrets.mjs <folder> [--include-tests]'); process.exit(2); }
const r = scanFolderForSecrets(folder);
const shown = args.includes('--include-tests') ? r.findings : r.findings.filter(f => !f.inTests);
for (const f of shown) console.log(`${f.file}:${f.line}  ${f.kind}  (${f.cwe}, fingerprint ${f.fingerprint})${f.inTests ? '  [test folder]' : ''}`);
console.log(`\n${shown.length} finding(s) in ${r.filesRead} files${r.truncated ? ' (stopped at the file limit)' : ''}`
  + `${r.findings.length > shown.length ? `; ${r.findings.length - shown.length} more in test folders (--include-tests to list)` : ''}.`);
if (r.skippedLarge) console.log(`${r.skippedLarge} file(s) over 1 MB were not read.`);
console.log(r.note);
process.exit(shown.length > 0 ? 1 : 0);
