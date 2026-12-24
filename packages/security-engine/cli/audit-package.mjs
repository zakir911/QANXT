#!/usr/bin/env node
/**
 * Keys, passwords and customer data inside the tool's own package (TSC-044). Reads the folders
 * that ship: the control plane, the worker, the console, the extension, the engine, the shared
 * types, the CLI, and the container definitions. Never prints a value.
 *
 *   node packages/security-engine/cli/audit-package.mjs [repository root]
 *
 * Exits 1 on any finding that is not in REVIEWED below, so it can gate a release.
 */
import { join } from 'node:path';
import { auditPackage } from '../src/package-audit.mjs';

const root = process.argv[2] ?? join(import.meta.dirname, '..', '..', '..');
const r = auditPackage(root);
for (const f of r.unexplained) console.log(`${f.file}:${f.line}  ${f.kind}  (${f.cwe}, fingerprint ${f.fingerprint})`);
console.log(`\n${r.unexplained.length} finding(s) in ${r.filesRead} shipped files; ${r.reviewed.length} reviewed and explained.`);
for (const f of r.reviewed) console.log(`  reviewed: ${f.file}:${f.line}  ${f.kind}: ${f.reason}`);
process.exit(r.unexplained.length > 0 ? 1 : 0);
