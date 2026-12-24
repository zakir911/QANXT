/**
 * TSC-041: the tool's own security checks, pointed at the tool.
 *
 * A security product that has never been scanned by its own checks asks its buyers to trust
 * checks it has not trusted itself. This runs the passive, read-only checks — the ones that are
 * safe against a live installation and need no account — at the control plane's API and at the
 * console, and returns what they found with a severity each. It sends GET requests only, and
 * only to the two hosts it is given.
 *
 * What it does not do is say anything about the checks it does not run: the write, injection
 * and authorization checks need an account and change data, and pointing them at a production
 * installation would be the scan doing harm. Those are the security engine's own suites'
 * business. The result names every check it ran and on which address, so "nothing found" is
 * never read as more than it is.
 */
import { SecurityScanner } from './engine.mjs';
import { SECURITY_PROFILE, labScope } from './scope-guard.mjs';
import * as passive from './checks-passive.mjs';

/** The checks run, by address. Each is GET-only and needs no account. */
export const SELF_CHECKS = Object.freeze([
  { id: 'headers', on: ['api', 'console'], run: (s, url) => passive.checkSecurityHeaders(s, url) },
  { id: 'cors', on: ['api'], run: (s, url) => passive.checkCors(s, url) },
  { id: 'misconfiguration', on: ['api', 'console'], run: (s, url) => passive.checkMisconfiguration(s, url) },
  { id: 'version-disclosure', on: ['api', 'console'], run: (s, url) => passive.checkVersionDisclosure(s, url) },
  { id: 'source-maps', on: ['console'], run: (s, url) => passive.checkSourceMaps(s, url) },
  // Asked of the page every route is served by: "/" has no file name whose backup could be guessed.
  { id: 'backup-files', on: ['console'], run: (s, url) => passive.checkBackupFiles(s, new URL('index.html', url).href) },
  { id: 'cleartext-credentials', on: ['console'], run: (s, url) => passive.checkCleartextCredentials(s, url) },
  { id: 'subresource-integrity', on: ['console'], run: (s, url) => passive.checkSubresourceIntegrity(s, url) },
  { id: 'graphql-introspection', on: ['api'], run: (s, url) => passive.checkGraphqlIntrospection(s, url) }
]);

/** Severity bands that fail a release. */
export const BLOCKING = Object.freeze(['High', 'Critical']);

/**
 * @param {{ apiUrl: string, consoleUrl: string, checks?: typeof SELF_CHECKS }} options
 * @returns {Promise<{ ran: {check: string, target: string, url: string, skipped: boolean, error?: string}[],
 *   findings: {check: string, target: string, url: string, title: string, cwe?: string, severity: string, subject?: string}[],
 *   blocking: number }>}
 */
export async function scanSelf({ apiUrl, consoleUrl, checks = SELF_CHECKS }) {
  const targets = { api: apiUrl, console: consoleUrl };
  const hosts = [...new Set(Object.values(targets).map(u => new URL(u).hostname))];
  const scanner = new SecurityScanner({
    profile: SECURITY_PROFILE.STANDARD,
    // Passive only: nothing this scan sends may change the installation it is pointed at.
    scope: labScope({
      allowedDomains: hosts, allowedApiDomains: hosts, allowActiveTesting: false,
      authorizationNote: 'The tool scanning its own control plane and console, GET only.'
    })
  });
  const ran = [];
  const findings = [];
  // An address that does not answer is reported as that, once, and nothing is asked of it:
  // every check would otherwise read the silence its own way, and some read it as a finding.
  const unreachable = new Set();
  for (const [target, url] of Object.entries(targets)) {
    const probe = await scanner.request({ url, testId: 'SELF-REACH' });
    if (!probe.status) {
      unreachable.add(target);
      ran.push({ check: 'reachable', target, url, skipped: true, error: `${url} did not answer (${probe.transportError ?? 'no response'})` });
    }
  }
  for (const check of checks) {
    for (const target of check.on.filter(t => !unreachable.has(t))) {
      const url = targets[target];
      try {
        const result = await check.run(scanner, url);
        // A reason is a check explaining why it had nothing to judge here, which is an answer.
        // Only an address that did not answer, or a check that threw, is a check that did not run.
        ran.push({
          check: check.id, target, url, skipped: Boolean(result?.skipped),
          ...(result?.unreachable ? { error: result.reason } : result?.reason ? { note: result.reason } : {})
        });
        for (const finding of result?.findings ?? []) {
          findings.push({
            check: check.id, target, url, title: finding.title, cwe: finding.cwe, subject: finding.subject,
            severity: finding.severityFactors?.severity ?? 'Informational'
          });
        }
      } catch (error) {
        ran.push({ check: check.id, target, url, skipped: true, error: String(error?.message ?? error) });
      }
    }
  }
  return { ran, findings, blocking: findings.filter(f => BLOCKING.includes(f.severity)).length };
}
