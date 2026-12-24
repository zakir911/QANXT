#!/usr/bin/env node
/**
 * The tool's own passive security checks, pointed at a running control plane and console (TSC-041).
 *
 *   node packages/security-engine/cli/scan-self.mjs [api url] [console url]
 *
 * Defaults to http://localhost:5080 and http://localhost:5173. GET only, two hosts only.
 * Exits 1 on any High or Critical finding, or when a check could not run, so it can gate a release.
 */
import { scanSelf, BLOCKING } from '../src/self-scan.mjs';

const [apiUrl = 'http://localhost:5080', consoleUrl = 'http://localhost:5173'] = process.argv.slice(2);
const r = await scanSelf({ apiUrl, consoleUrl });
for (const run of r.ran) console.log(`ran ${run.check} on the ${run.target} (${run.url})${run.error ? `: could not run, ${run.error}` : run.note ? `: ${run.note}` : run.skipped ? ': refused by the scope guard' : ''}`);
for (const f of r.findings) console.log(`${f.severity.padEnd(13)} ${f.target}  ${f.title}${f.cwe ? ` (${f.cwe})` : ''}`);
const broken = r.ran.filter(run => run.error || (run.skipped && !run.note)).length;
console.log(`\n${r.findings.length} finding(s), ${r.blocking} at ${BLOCKING.join(' or ')}; ${r.ran.length - broken} of ${r.ran.length} checks ran.`);
process.exit(r.blocking > 0 || broken > 0 ? 1 : 0);
