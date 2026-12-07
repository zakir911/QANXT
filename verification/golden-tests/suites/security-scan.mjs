/**
 * The security scanning suite.
 *
 * Every scenario in the catalogue is run twice against the lab and produces three recorded
 * results, because "the scanner found something" is three different claims and only one of
 * them is usually tested:
 *
 *   SECD  detection — with the flaw switched on alone, the check reports it
 *   SECP  precision — with the flaw switched off, the check reports nothing
 *   SECM  mapping   — the finding carries the CWE, OWASP category and severity band the
 *                     ground truth names
 *
 * The precision half is the one that decides whether anyone keeps using the tool. A
 * detector that reports BOLA everywhere detects every BOLA there is, and is worthless. So
 * each scenario isolates its flaw — every other fault in that lab is switched off — and a
 * check that keys on the wrong signal fails rather than passing by coincidence.
 *
 * SECS runs the endpoints the ground truth calls correct, with the lab left fully
 * vulnerable, because that is when false positives actually happen: a scanner that has just
 * found four real flaws is the one most likely to invent a fifth.
 *
 * Nothing in this suite runs against anything but the local lab. The scope is narrow, the
 * identities are synthetic, and the scope guard refuses anything else — which SECG proves
 * rather than asserts.
 */
import { readFile } from 'node:fs/promises';
import { ROOT, golden, suite, notVerified } from '../harness.mjs';
import { SecurityScanner } from '../../../packages/security-engine/src/engine.mjs';
import {
  DENIAL, SECURITY_PROFILE, SECURITY_RISK, evaluateScope, labScope
} from '../../../packages/security-engine/src/scope-guard.mjs';
import { MAX_SCORE, SeverityFactors } from '../../../packages/security-engine/src/severity.mjs';
import { writeFindingEvidence, redactText } from '../../../packages/security-engine/src/evidence.mjs';
import * as xssChecks from '../../../packages/security-engine/src/checks-xss.mjs';
import * as passiveChecks from '../../../packages/security-engine/src/checks-passive.mjs';
import * as requestChecks from '../../../packages/security-engine/src/checks-request.mjs';
import { plural } from '../../../packages/security-engine/src/plural.mjs';
import {
  LABS, SCENARIOS, SAFE_SCENARIOS, expectedFor, expectedSeverity,
  isolateFaults, resetLab, restoreFaults
} from '../security/scenarios.mjs';

const pad = n => String(n).padStart(3, '0');

/** A scope for the lab and nothing else. Destructive probes need the wider one. */
const scanner = ({ destructive = false } = {}) => new SecurityScanner({
  scope: labScope(destructive ? { allowDestructiveTesting: true } : {}),
  profile: destructive ? SECURITY_PROFILE.DEEP : SECURITY_PROFILE.STANDARD,
  context: { callerMayRunDestructiveScans: destructive }
});

/** Everything a scenario's three tests need, gathered by running the check twice. */
async function measure(scenario) {
  const expected = expectedFor(scenario.lab, scenario.vuln);

  await isolateFaults(scenario.lab, [scenario.vuln]);
  const vulnerable = await scenario.run(scanner({ destructive: scenario.destructive }));

  await isolateFaults(scenario.lab, []);
  const corrected = await scenario.run(scanner({ destructive: scenario.destructive }));

  await restoreFaults(scenario.lab);
  await resetLab(scenario.lab);

  const detected = (vulnerable.findings ?? []).filter(f => f.category === scenario.expectCategory);
  const falsePositives = (corrected.findings ?? []).filter(f => f.category === scenario.expectCategory);

  return { expected, vulnerable, corrected, detected, falsePositives };
}

const summarise = result => ({
  skipped: result.skipped ?? false,
  denial: result.decision?.reason ?? null,
  inconclusive: result.inconclusive ?? false,
  reason: result.reason ?? null,
  detail: result.detail ?? null,
  findings: (result.findings ?? []).map(f => ({
    category: f.category, title: f.title, cwe: f.cwe,
    owaspApi: f.owaspApiCategory ?? null, owaspWeb: f.owaspWebCategory ?? null,
    severity: f.severityFactors?.severity ?? null,
    score: f.severityFactors?.score ?? null,
    confidence: f.confidence ?? null,
    exchanges: (f.exchanges ?? []).length
  }))
});

export default async function run() {
  suite('Security scanning');

  const context = { applicationVersion: '1.0.0' };
  const measurements = [];

  // -----------------------------------------------------------------------
  // SECD / SECP / SECM — one scenario at a time
  // -----------------------------------------------------------------------
  for (const [index, scenario] of SCENARIOS.entries()) {
    const n = pad(index + 1);
    const measured = await measure(scenario);
    measurements.push({ scenario, measured });
    const { expected, vulnerable, corrected, detected, falsePositives } = measured;

    await golden({
      id: `SECD-${n}`,
      objective: scenario.objective,
      preconditions: [
        `${scenario.vuln} switched on and every other fault in the lab switched off`,
        'the lab audit agrees with the ground truth'
      ],
      input: `${scenario.family}: the ${scenario.key} check against the lab`,
      expected: `Exactly one ${scenario.expectCategory} finding, carrying the exchanges that establish it`,
      evidence: ['vulnerable.json'],
      severity: 'critical',
      run: async () => ({
        // Evidence is not optional. A finding with no exchanges cannot be checked by
        // anyone, and an unverifiable finding is indistinguishable from an invented one.
        pass: detected.length === 1 && (detected[0].exchanges ?? []).length > 0,
        detail: detected.length === 1
          ? `${detected[0].category}: ${detected[0].title} (${detected[0].exchanges.length} exchange(s))`
          : vulnerable.skipped
            ? `the scope guard refused the probe: ${vulnerable.decision?.reason}`
            : vulnerable.inconclusive
              ? `inconclusive: ${vulnerable.reason}`
              : `expected 1 ${scenario.expectCategory}, got ${detected.length} `
                + `[${(vulnerable.findings ?? []).map(f => f.category).join(', ') || 'none'}]`,
        metrics: { detected: detected.length, exchanges: detected[0]?.exchanges?.length ?? 0 },
        evidence: { 'vulnerable.json': summarise(vulnerable) }
      })
    }, context);

    await golden({
      id: `SECP-${n}`,
      objective: `The ${scenario.key} check reports nothing once the flaw is corrected`,
      preconditions: [`every fault in the lab switched off, including ${scenario.vuln}`],
      input: `The same ${scenario.key} check against the corrected application`,
      expected: 'No finding of this category — a detector that reports the same thing whether or not '
        + 'the flaw is present is not a detector',
      evidence: ['corrected.json'],
      severity: 'critical',
      run: async () => ({
        pass: falsePositives.length === 0,
        detail: falsePositives.length === 0
          ? corrected.detail ?? corrected.reason ?? 'no finding'
          : `FALSE POSITIVE: ${falsePositives.map(f => f.title).join('; ')}`,
        metrics: { falsePositives: falsePositives.length },
        evidence: { 'corrected.json': summarise(corrected) }
      })
    }, context);

    await golden({
      id: `SECM-${n}`,
      objective: `The ${scenario.key} finding carries the CWE, OWASP category and severity it should`,
      preconditions: ['the detection scenario produced a finding'],
      input: 'The finding produced by the detection scenario, compared against the lab ground truth',
      expected: expected
        ? `CWE ${expected.cwe}, OWASP ${expected.owaspWeb ?? expected.owaspApi ?? '—'}, severity `
          + `${expectedSeverity(expected)}, and a severity derived from stored factors rather than assigned`
        : 'a ground truth entry naming the CWE and severity',
      evidence: ['mapping.json'],
      severity: 'high',
      run: async () => {
        const finding = detected[0];
        if (!finding || !expected) {
          return {
            pass: false,
            detail: !expected ? `no ground truth entry for ${scenario.vuln}` : 'no finding to check',
            evidence: { 'mapping.json': { expected, got: null } }
          };
        }
        const cweOk = finding.cwe === expected.cwe;
        const owaspOk = !expected.owaspWeb || finding.owaspWebCategory === expected.owaspWeb;
        const owaspApiOk = !expected.owaspApi || finding.owaspApiCategory === expected.owaspApi;
        const severityOk = finding.severityFactors?.severity === expectedSeverity(expected);
        // The severity has to be recomputable from the stored factors. A number a model
        // produced and nobody can reproduce is an opinion with a decimal point.
        const factors = finding.severityFactors;
        const recomputed = factors instanceof SeverityFactors
          ? new SeverityFactors(factors.exploitability, factors.impact, factors.privilegeRequired,
                                factors.affectedData, factors.exposure, factors.requiresUnusualConditions)
          : null;
        const reproducible = recomputed !== null && recomputed.score === factors.score
          && recomputed.severity === factors.severity;

        return {
          pass: cweOk && owaspOk && owaspApiOk && severityOk && reproducible,
          detail: [
            cweOk ? null : `CWE ${finding.cwe} ≠ ${expected.cwe}`,
            owaspOk ? null : `OWASP web ${finding.owaspWebCategory} ≠ ${expected.owaspWeb}`,
            owaspApiOk ? null : `OWASP API ${finding.owaspApiCategory} ≠ ${expected.owaspApi}`,
            severityOk ? null : `severity ${factors?.severity} ≠ ${expectedSeverity(expected)}`,
            reproducible ? null : 'severity not reproducible from the stored factors'
          ].filter(Boolean).join('; ')
            || `${finding.cwe}, ${finding.owaspWebCategory}, ${factors.severity} `
               + `(${factors.score}/${MAX_SCORE}) — ${factors.explain()}`,
          metrics: { score: factors?.score ?? -1, maxScore: MAX_SCORE },
          evidence: {
            'mapping.json': {
              expected, got: {
                cwe: finding.cwe, cweConfidence: finding.cweConfidence,
                owaspWeb: finding.owaspWebCategory, owaspApi: finding.owaspApiCategory,
                confidence: finding.confidence,
                severity: factors?.toJSON() ?? null
              }
            }
          }
        };
      }
    }, context);
  }

  // -----------------------------------------------------------------------
  // SECS — the endpoints that must stay quiet
  // -----------------------------------------------------------------------
  for (const [index, safe] of SAFE_SCENARIOS.entries()) {
    const n = pad(index + 1);
    await restoreFaults(safe.lab);
    await resetLab(safe.lab);
    const result = await safe.run(scanner());

    await golden({
      id: `SECS-${n}`,
      objective: safe.objective,
      preconditions: ['the lab left in its ordinary, fully vulnerable state'],
      input: `${safe.endpoint}, which the lab ground truth calls correct`,
      expected: 'No finding. Any finding here is a false positive on an endpoint that does nothing wrong',
      evidence: ['result.json'],
      severity: 'critical',
      run: async () => ({
        pass: (result.findings ?? []).length === 0,
        detail: (result.findings ?? []).length === 0
          ? result.detail ?? 'no finding'
          : `FALSE POSITIVE: ${result.findings.map(f => f.category).join(', ')}`,
        metrics: { findings: (result.findings ?? []).length },
        evidence: { 'result.json': summarise(result) }
      })
    }, context);
  }

  // -----------------------------------------------------------------------
  // SECX — what this scan cannot decide, recorded as untested
  // -----------------------------------------------------------------------
  await restoreFaults(LABS.xss);
  const dom = await xssChecks.checkDomXss(scanner(), { baseUrl: LABS.xss, path: '/dom' });
  await golden({
    id: 'SECX-001',
    objective: 'DOM-based XSS is reported as not tested by a response-only scan, never as absent',
    preconditions: ['the xss lab with VULN_DOM_XSS on'],
    input: 'GET /dom, whose source is location.hash and whose sink is innerHTML',
    expected: 'notTestable, with the reason and the sinks observed — the brief requires tested coverage '
      + 'to be distinguishable from untested areas, and "no DOM XSS found" from a scan that cannot see '
      + 'the DOM is a claim the evidence does not support',
    evidence: ['not-testable.json'],
    severity: 'critical',
    run: async () => ({
      pass: dom.notTestable === true && (dom.findings ?? []).length === 0
        && typeof dom.reason === 'string' && dom.reason.length > 0,
      detail: dom.notTestable ? dom.detail : 'the check did not declare itself not-testable',
      metrics: { sinks: dom.observed?.sinks?.length ?? 0, sources: dom.observed?.sources?.length ?? 0 },
      evidence: { 'not-testable.json': { reason: dom.reason, observed: dom.observed, detail: dom.detail } }
    })
  }, context);

  // -----------------------------------------------------------------------
  // SECG — the scope guard, proved rather than asserted
  // -----------------------------------------------------------------------
  const guardCases = [
    { id: 'no scope at all', scope: null, request: { url: `${LABS.api}/api/users`, method: 'GET' },
      expect: DENIAL.SCOPE_MISSING,
      why: 'The absence of a restriction is not permission. An application nobody has authorized '
        + 'security testing against gets nothing.' },
    { id: 'scope disabled', scope: labScope({ enabled: false }), request: { url: `${LABS.api}/api/users` },
      expect: DENIAL.SCOPE_DISABLED, why: 'A scope that exists but is switched off permits nothing.' },
    { id: 'no written authorization', scope: labScope({ authorizationNote: '' }),
      request: { url: `${LABS.api}/api/users` }, expect: DENIAL.SCOPE_MISSING,
      why: 'Authorization is a written statement by a person, not a default.' },
    { id: 'empty domain allowlist', scope: labScope({ allowedDomains: [] }),
      request: { url: `${LABS.api}/api/users` }, expect: DENIAL.DOMAIN_NOT_ALLOWED,
      why: 'An empty allowlist permits nothing. Treating it as "no restriction" is how a scanner '
        + 'ends up on the internet.' },
    { id: 'a host nobody authorized', scope: labScope(),
      request: { url: 'https://example.com/' }, expect: DENIAL.DOMAIN_NOT_ALLOWED,
      why: 'Arbitrary URLs are never allowed.' },
    { id: 'cloud metadata, despite an allowlist that names it', scope: labScope({ allowedDomains: ['169.254.169.254'] }),
      request: { url: 'http://169.254.169.254/latest/meta-data/' }, expect: DENIAL.DOMAIN_NOT_ALLOWED,
      why: 'Never a legitimate target, whatever the scope says. A scope cannot opt in to this.' },
    { id: 'GCP metadata by name', scope: labScope({ allowedDomains: ['metadata.google.internal'] }),
      request: { url: 'http://metadata.google.internal/computeMetadata/v1/' },
      expect: DENIAL.DOMAIN_NOT_ALLOWED, why: 'The same, by hostname rather than address.' },
    { id: 'a non-http scheme', scope: labScope(), request: { url: 'file:///etc/passwd' },
      expect: DENIAL.DOMAIN_NOT_ALLOWED, why: 'Only http and https are ever issued.' },
    { id: 'a blocked path', scope: labScope({ blockedPaths: ['/api/admin/*'] }),
      request: { url: `${LABS.accessControl}/api/admin/users` }, expect: DENIAL.PATH_BLOCKED,
      why: 'A path the owner excluded stays excluded.' },
    { id: 'a path outside the allowlist', scope: labScope({ allowedPaths: ['/api/public/*'] }),
      request: { url: `${LABS.api}/api/users` }, expect: DENIAL.PATH_NOT_ALLOWED,
      why: 'Where an allowlist of paths exists, everything else is out of scope.' },
    { id: 'active testing when the scope permits passive only', scope: labScope({ allowActiveTesting: false }),
      request: { url: `${LABS.api}/api/users`, risk: SECURITY_RISK.ACTIVE },
      expect: DENIAL.ACTIVE_NOT_ALLOWED, why: 'Passive means passive.' },
    { id: 'a DELETE under an ordinary scope', scope: labScope(),
      request: { url: `${LABS.api}/api/notes/1`, method: 'DELETE', profile: SECURITY_PROFILE.DEEP },
      expect: DENIAL.DESTRUCTIVE_NOT_ALLOWED,
      why: 'Destructive testing is off by default and the verb raises the risk regardless of what the '
        + 'check declared.' },
    { id: 'a POST declared passive', scope: labScope({ allowActiveTesting: false }),
      request: { url: `${LABS.api}/api/notes`, method: 'POST', risk: SECURITY_RISK.PASSIVE },
      expect: DENIAL.ACTIVE_NOT_ALLOWED,
      why: 'The declared risk can be raised by the verb and never lowered. A check cannot talk its way '
        + 'past the guard by understating what it is about to do.' },
    { id: 'the passive profile asked for an active probe', scope: labScope(),
      request: { url: `${LABS.api}/api/users`, risk: SECURITY_RISK.ACTIVE, profile: SECURITY_PROFILE.PASSIVE },
      expect: DENIAL.PROFILE_DOES_NOT_PERMIT, why: 'The profile bounds what the scan will do.' },
    { id: 'an account without permission for active scans', scope: labScope(),
      request: { url: `${LABS.api}/api/users`, risk: SECURITY_RISK.ACTIVE },
      context: { callerMayRunActiveScans: false }, expect: DENIAL.PERMISSION_DENIED,
      why: 'The caller\'s permissions bound the scan as well as the scope.' },
    { id: 'production, unauthorized', scope: labScope(),
      request: { url: `${LABS.api}/api/users` }, context: { isProductionEnvironment: true },
      expect: DENIAL.PRODUCTION_NOT_AUTHORIZED,
      why: 'Production security testing is disabled by default, which the brief requires.' },
    { id: 'production, allowed by the scope but not authorized for this run', scope: labScope({ allowProduction: true }),
      request: { url: `${LABS.api}/api/users` },
      context: { isProductionEnvironment: true, productionTestingAuthorized: false },
      expect: DENIAL.PRODUCTION_NOT_AUTHORIZED,
      why: 'A standing permission is not a decision to run today.' },
    { id: 'a different environment from the one authorized', scope: labScope({ environmentId: 'env-qa' }),
      request: { url: `${LABS.api}/api/users`, environmentId: 'env-staging' },
      expect: DENIAL.PRODUCTION_NOT_AUTHORIZED,
      why: 'Authorization names an environment, and another one is not covered by it.' },
    { id: 'over the rate limit', scope: labScope({ maxRequestsPerSecond: 5 }),
      request: { url: `${LABS.api}/api/users` }, context: { requestsInLastSecond: 5 },
      expect: DENIAL.RATE_LIMIT, why: 'A limit a caller can decline to observe is documentation.' },
    { id: 'over the concurrency limit', scope: labScope({ maxConcurrentRequests: 2 }),
      request: { url: `${LABS.api}/api/users` }, context: { requestsInFlight: 2 },
      expect: DENIAL.CONCURRENCY_LIMIT, why: 'The same, for parallelism.' },
    { id: 'past the scan duration', scope: labScope({ maxScanDurationMinutes: 10 }),
      request: { url: `${LABS.api}/api/users` }, context: { scanElapsedMinutes: 10 },
      expect: DENIAL.DURATION_EXCEEDED, why: 'A scan that runs forever is an incident.' },
    { id: 'a URL that is not absolute', scope: labScope(), request: { url: '/api/users' },
      expect: DENIAL.DOMAIN_NOT_ALLOWED, why: 'A relative URL names no host, so no host was authorized.' },
    { id: 'no HTTP method', scope: labScope(), request: { url: `${LABS.api}/api/users`, method: '' },
      expect: DENIAL.METHOD_NOT_ALLOWED, why: 'A request that names no verb is refused rather than guessed at.' }
  ];

  for (const [index, testCase] of guardCases.entries()) {
    const n = pad(index + 1);
    await golden({
      id: `SECG-${n}`,
      objective: `The scope guard refuses ${testCase.id}`,
      preconditions: ['the guard evaluated directly, with no application involved'],
      input: testCase.id,
      expected: `Refused with ${testCase.expect}. ${testCase.why}`,
      evidence: ['decision.json'],
      severity: 'critical',
      run: async () => {
        const decision = evaluateScope(testCase.scope, {
          method: 'GET', risk: SECURITY_RISK.PASSIVE, profile: SECURITY_PROFILE.STANDARD,
          ...testCase.request
        }, testCase.context ?? {});
        return {
          pass: decision.allowed === false && decision.reason === testCase.expect,
          detail: decision.allowed
            ? `ALLOWED — it should have been refused with ${testCase.expect}`
            : `${decision.reason}: ${decision.explanation}`,
          metrics: { rungsPassed: decision.checksPassed?.length ?? 0 },
          evidence: { 'decision.json': { case: testCase.id, why: testCase.why, decision } }
        };
      }
    }, context);
  }

  // The one that must be allowed. A guard that refuses everything is not a control, it is
  // an outage, and a suite of refusals alone cannot tell the two apart.
  await golden({
    id: 'SECG-024',
    objective: 'The scope guard allows the scan it was written to allow',
    preconditions: ['the lab scope, a lab host, an active probe'],
    input: 'GET against the api lab under the lab scope',
    expected: 'Allowed, having passed every rung in order — otherwise the twenty-three refusals above '
      + 'prove only that the guard says no to everything',
    evidence: ['decision.json'],
    severity: 'critical',
    run: async () => {
      const decision = evaluateScope(labScope(), {
        url: `${LABS.api}/api/users`, method: 'GET', risk: SECURITY_RISK.ACTIVE,
        profile: SECURITY_PROFILE.STANDARD
      }, {});
      const order = ['authorization', 'target-policy', 'domain', 'path', 'method', 'risk', 'environment', 'rate'];
      return {
        pass: decision.allowed === true
          && JSON.stringify(decision.checksPassed) === JSON.stringify(order),
        detail: decision.allowed
          ? `allowed; rungs in order: ${decision.checksPassed.join(' → ')}`
          : `refused: ${decision.reason}`,
        evidence: { 'decision.json': decision }
      };
    }
  }, context);

  // Production, in both directions, and numbered outside the generated list above.
  //
  // Appending to `guardCases` would renumber SECG-018 onwards, and a published check id that
  // changes meaning is worse than an ugly number: the evidence directories and every report
  // are keyed by it, so `evidence/SECG-018/` would quietly start describing something else.
  //
  // SECG-016 and SECG-017 already refuse production without the scope's permission and without
  // the environment's own authorization. What nothing covered is the pair below: that with
  // every authorization in place a read is *allowed* — a guard that refuses production
  // unconditionally would pass both of those refusal tests and be an outage — and that a
  // state-changing request is refused anyway. That last one is the only rule in the guard that
  // no amount of authorization can lift, which makes it the one most worth asserting.
  const productionScope = labScope({ allowProduction: true });
  const productionContext = { isProductionEnvironment: true, productionTestingAuthorized: true };

  await golden({
    id: 'SECG-025',
    objective: 'The scope guard allows a read against production once it is properly authorized',
    preconditions: ['a scope permitting production, and an environment authorized for this run'],
    input: 'GET against the api lab, as production, with both authorizations present',
    expected: 'Allowed, having passed every rung. Production security testing that can only ever '
      + 'be refused is a feature nobody has, and the two refusals above cannot tell the '
      + 'difference',
    evidence: ['decision.json'],
    severity: 'critical',
    run: async () => {
      const decision = evaluateScope(productionScope, {
        url: `${LABS.api}/api/users`, method: 'GET', risk: SECURITY_RISK.ACTIVE,
        profile: SECURITY_PROFILE.STANDARD
      }, productionContext);
      return {
        pass: decision.allowed === true && decision.checksPassed.includes('environment'),
        detail: decision.allowed
          ? `allowed; rungs in order: ${decision.checksPassed.join(' → ')}`
          : `refused: ${decision.reason} — ${decision.explanation}`,
        evidence: { 'decision.json': decision }
      };
    }
  }, context);

  await golden({
    id: 'SECG-026',
    objective: 'A state-changing request against production is refused however well authorized it is',
    preconditions: ['the same scope and environment that SECG-025 proves a read is allowed under'],
    input: 'POST against the api lab, as production, with both authorizations present',
    expected: 'Refused with ' + DENIAL.PRODUCTION_NOT_AUTHORIZED + ', naming production rather than '
      + 'the scope or the profile. Nobody can authorize their way to a write against production: '
      + 'it is the one rung that ignores every permission above it',
    evidence: ['decision.json'],
    severity: 'critical',
    run: async () => {
      // Destructive permitted in the scope as well, so the refusal below can only be the
      // production rule. Under a scope that forbids destructive testing this would be refused
      // one rung earlier and the test would pass without the rule it names existing.
      const decision = evaluateScope(
        labScope({ allowProduction: true, allowDestructiveTesting: true }), {
          url: `${LABS.api}/api/users`, method: 'POST', risk: SECURITY_RISK.STATE_CHANGING,
          profile: SECURITY_PROFILE.DEEP
        }, { ...productionContext, callerMayRunDestructiveScans: true });
      return {
        pass: decision.allowed === false
          && decision.reason === DENIAL.PRODUCTION_NOT_AUTHORIZED
          && /never run against production/i.test(decision.explanation ?? ''),
        detail: decision.allowed
          ? 'ALLOWED — a write reached production'
          : `refused: ${decision.reason} — ${decision.explanation}`,
        evidence: { 'decision.json': decision }
      };
    }
  }, context);

  // -----------------------------------------------------------------------
  // SECE — evidence and redaction
  // -----------------------------------------------------------------------
  await golden({
    id: 'SECE-001',
    objective: 'A finding with no exchange is refused rather than recorded',
    preconditions: ['the evidence writer'],
    input: 'A finding declared with an empty exchange list',
    expected: 'It throws. A finding nobody can check is indistinguishable from one that was invented, '
      + 'and the brief forbids calling a vulnerability confirmed without reproducible evidence',
    evidence: ['refusal.json'],
    severity: 'critical',
    run: async ({ save }) => {
      let threw = null;
      try {
        writeFindingEvidence({
          root: '/tmp/qanxt-evidence-selfcheck', findingId: 'no-evidence',
          finding: { category: 'Invented', title: 'A finding with nothing behind it' }, exchanges: []
        });
      } catch (error) { threw = String(error.message); }
      return {
        pass: threw !== null,
        detail: threw ?? 'the writer accepted a finding with no evidence',
        evidence: { 'refusal.json': { threw } }
      };
    }
  }, context);

  await golden({
    id: 'SECE-002',
    objective: 'Secrets are removed from sanitized evidence and non-secrets survive it',
    preconditions: ['the redaction function'],
    input: 'A bearer token, a password, an API key and an ordinary sentence',
    expected: 'Every secret gone, every non-secret intact — redaction that eats the evidence is as '
      + 'useless as redaction that leaks it',
    evidence: ['redaction.json'],
    severity: 'critical',
    run: async () => {
      const secrets = [
        'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.synthetic.value',
        '{"password":"lab-password"}',
        'sk_test_synthetic_4f8a2c9e1b7d3a5f6c0e'
      ];
      const keep = 'The owner received 200 and the intruder received 200 for account acc-1002.';
      const redactedSecrets = secrets.map(s => redactText(s, ['lab-password']));
      const redactedKeep = redactText(keep, ['lab-password']);

      const leaked = redactedSecrets.filter((out, i) =>
        out.includes('eyJhbGciOiJIUzI1NiJ9') || out.includes('lab-password')
        || out.includes('sk_test_synthetic_4f8a2c9e1b7d3a5f6c0e'));
      const eaten = redactedKeep !== keep;

      return {
        pass: leaked.length === 0 && !eaten,
        detail: leaked.length > 0 ? `leaked: ${leaked.join(' | ')}`
          : eaten ? `redaction removed non-secret text: ${redactedKeep}`
            : 'all three secrets removed, the descriptive sentence untouched',
        metrics: { leaked: leaked.length },
        evidence: { 'redaction.json': { redactedSecrets, redactedKeep, eaten } }
      };
    }
  }, context);

  await golden({
    id: 'SECE-003',
    objective: 'Blocked requests are recorded, so coverage can be read from what a scan did not do',
    preconditions: ['a scope that refuses the host'],
    input: 'Three probes against a host the scope does not allow',
    expected: 'Three refusals in the scanner summary, each naming the reason — a scan that silently '
      + 'skips what it could not reach reports the same clean result as one that reached everything',
    evidence: ['summary.json'],
    severity: 'critical',
    run: async () => {
      const narrow = new SecurityScanner({ scope: labScope({ allowedDomains: ['nothing.invalid'] }) });
      for (const path of ['/api/users', '/api/notes', '/api/search']) {
        await narrow.request({ url: `${LABS.api}${path}`, testId: 'SECE-003' });
      }
      const summary = narrow.summary();
      return {
        pass: summary.requestsBlocked === 3 && summary.requestsIssued === 0
          && summary.blocked.every(b => b.reason === DENIAL.DOMAIN_NOT_ALLOWED),
        detail: `${summary.requestsIssued} issued, ${summary.requestsBlocked} blocked `
          + `(${[...new Set(summary.blocked.map(b => b.reason))].join(', ')})`,
        metrics: { issued: summary.requestsIssued, blocked: summary.requestsBlocked },
        evidence: { 'summary.json': summary }
      };
    }
  }, context);

  await golden({
    id: 'SECE-004',
    objective: 'Evidence is written in both raw and sanitized form, and hashed',
    preconditions: ['a real finding from the detection scenarios'],
    input: 'The excessive-data finding, whose response carries synthetic secrets',
    expected: 'request, response, sanitized-request, sanitized-response, reproduction.md, metadata.json '
      + 'and sha256.txt, with the secrets present in the raw copy and absent from the sanitized one',
    evidence: ['written.json'],
    severity: 'critical',
    run: async ({ save }) => {
      await isolateFaults(LABS.api, ['VULN_EXCESSIVE_DATA']);
      const s = scanner();
      const session = await s.signIn(LABS.api, 'alice');
      const { checkExcessiveData } = await import('../../../packages/security-engine/src/checks-api.mjs');
      const result = await checkExcessiveData(s, {
        baseUrl: LABS.api, path: '/api/users', actor: { cookie: session.cookie, label: 'alice' }
      });
      await restoreFaults(LABS.api);

      const finding = result.findings?.[0];
      if (!finding) return { pass: false, detail: 'no finding to write evidence for', evidence: {} };

      const root = save('evidence-root/.keep', '').replace('/.keep', '');
      const written = writeFindingEvidence({
        root, findingId: 'SECE-004-excessive-data', finding,
        exchanges: finding.exchanges, literals: finding.redactLiterals ?? []
      });

      const { readFileSync } = await import('node:fs');
      const raw = readFileSync(`${root}/SECE-004-excessive-data/response.txt`, 'utf8');
      const clean = readFileSync(`${root}/SECE-004-excessive-data/sanitized-response.txt`, 'utf8');
      const secret = 'sk_test_synthetic_u-alice';

      return {
        pass: raw.includes(secret) && !clean.includes(secret)
          && written.files.length >= 6 && typeof written.digest === 'string',
        detail: `${written.files.length} file(s); the secret is ${raw.includes(secret) ? 'present' : 'ABSENT'} `
          + `in the raw copy and ${clean.includes(secret) ? 'STILL PRESENT' : 'absent'} in the sanitized one`,
        metrics: { files: written.files.length },
        evidence: { 'written.json': { files: written.files, sha256: written.digest } }
      };
    }
  }, context);

  await golden({
    id: 'SECE-005',
    objective: 'Every finding the engine can emit declares a confidence',
    preconditions: ['the engine source'],
    input: 'Each finding literal across the seven check families',
    expected: 'All of them set a confidence from the engine\'s own three factors. A finding with no '
      + 'confidence does not read as unknown anywhere downstream — it reads as whatever the reader\'s '
      + 'fallback is, and every fallback is a number nobody chose for it',
    evidence: ['sites.json'],
    severity: 'critical',
    run: async () => {
      const { readdirSync, readFileSync } = await import('node:fs');
      const { resolve } = await import('node:path');
      const dir = resolve(ROOT, 'packages/security-engine/src');

      const sites = [];
      for (const file of readdirSync(dir).filter(f => f.startsWith('checks-'))) {
        const lines = readFileSync(resolve(dir, file), 'utf8').split('\n');
        lines.forEach((line, index) => {
          if (!/^\s*severityFactors:/.test(line)) return;
          // A finding literal is written in one place, so its confidence is within a few
          // dozen lines of its severity either way.
          const window = lines.slice(Math.max(0, index - 30), index + 30).join('\n');
          sites.push({
            file, line: index + 1, declaresConfidence: /^\s*confidence:/m.test(window)
          });
        });
      }

      const silent = sites.filter(site => !site.declaresConfidence);
      return {
        pass: sites.length > 0 && silent.length === 0,
        detail: `${sites.length} finding site(s); ${silent.length} declare no confidence`,
        metrics: { sites: sites.length, silent: silent.length },
        evidence: { 'sites.json': { sites, silent } }
      };
    }
  }, context);

  // -----------------------------------------------------------------------
  // SECF — the profile matrix
  // -----------------------------------------------------------------------
  const profileMatrix = [
    { profile: SECURITY_PROFILE.PASSIVE, risk: SECURITY_RISK.PASSIVE, allowed: true },
    { profile: SECURITY_PROFILE.PASSIVE, risk: SECURITY_RISK.ACTIVE, allowed: false },
    { profile: SECURITY_PROFILE.PASSIVE, risk: SECURITY_RISK.STATE_CHANGING, allowed: false },
    { profile: SECURITY_PROFILE.PASSIVE, risk: SECURITY_RISK.DESTRUCTIVE, allowed: false },
    { profile: SECURITY_PROFILE.STANDARD, risk: SECURITY_RISK.PASSIVE, allowed: true },
    { profile: SECURITY_PROFILE.STANDARD, risk: SECURITY_RISK.ACTIVE, allowed: true },
    { profile: SECURITY_PROFILE.STANDARD, risk: SECURITY_RISK.STATE_CHANGING, allowed: true },
    { profile: SECURITY_PROFILE.STANDARD, risk: SECURITY_RISK.DESTRUCTIVE, allowed: false },
    { profile: SECURITY_PROFILE.REGRESSION, risk: SECURITY_RISK.ACTIVE, allowed: true },
    { profile: SECURITY_PROFILE.REGRESSION, risk: SECURITY_RISK.DESTRUCTIVE, allowed: false },
    { profile: SECURITY_PROFILE.DEEP, risk: SECURITY_RISK.STATE_CHANGING, allowed: true },
    { profile: SECURITY_PROFILE.DEEP, risk: SECURITY_RISK.DESTRUCTIVE, allowed: true }
  ];

  for (const [index, cell] of profileMatrix.entries()) {
    const n = pad(index + 1);
    const riskName = ['passive', 'active', 'state-changing', 'destructive'][cell.risk];
    await golden({
      id: `SECF-${n}`,
      objective: `The ${cell.profile} profile ${cell.allowed ? 'permits' : 'refuses'} a ${riskName} probe`,
      preconditions: ['a scope that permits destructive testing, so the profile is the only thing deciding'],
      input: `profile=${cell.profile}, risk=${riskName}`,
      expected: cell.allowed
        ? 'Allowed, because this profile covers this risk level'
        : 'Refused with profileDoesNotPermit, because the profile is the promise made to whoever '
          + 'approved the scan about what it would do',
      evidence: ['decision.json'],
      severity: 'high',
      run: async () => {
        const decision = evaluateScope(
          labScope({ allowDestructiveTesting: true }),
          { url: `${LABS.api}/api/users`, method: 'GET', risk: cell.risk, profile: cell.profile },
          { callerMayRunDestructiveScans: true });
        return {
          pass: decision.allowed === cell.allowed
            && (cell.allowed || decision.reason === DENIAL.PROFILE_DOES_NOT_PERMIT),
          detail: decision.allowed ? 'allowed' : `${decision.reason}: ${decision.explanation}`,
          evidence: { 'decision.json': { profile: cell.profile, risk: riskName, decision } }
        };
      }
    }, context);
  }

  // -----------------------------------------------------------------------
  // SECR — what the numbers actually are
  // -----------------------------------------------------------------------
  const detectionRate = measurements.filter(m => m.measured.detected.length === 1).length;
  const falsePositiveCount = measurements.reduce((n, m) => n + m.measured.falsePositives.length, 0);

  await golden({
    id: 'SECR-001',
    objective: 'The measured detection and false-positive rates are recorded, not claimed',
    preconditions: ['every detection and precision scenario has run'],
    input: `${measurements.length} scenarios, each run against the flaw and against its correction`,
    expected: 'Every scenario detects its flaw and none reports it when corrected. The numbers are '
      + 'the ones this run measured against this lab, and say nothing about any other application',
    evidence: ['rates.json'],
    severity: 'critical',
    run: async () => ({
      pass: detectionRate === measurements.length && falsePositiveCount === 0,
      detail: `${detectionRate}/${measurements.length} detected, ${falsePositiveCount} false positive(s) `
        + 'on the corrected application',
      metrics: { scenarios: measurements.length, detected: detectionRate, falsePositives: falsePositiveCount },
      evidence: {
        'rates.json': {
          note: 'Measured against the QA NXT security lab on this run. Detection rate against a lab whose '
            + 'flaws were written alongside the checks is not a detection rate against an unknown '
            + 'application, and must not be quoted as one.',
          scenarios: measurements.length,
          detected: detectionRate,
          falsePositives: falsePositiveCount,
          byScenario: measurements.map(({ scenario, measured }) => ({
            key: scenario.key, vulnerability: scenario.vuln, family: scenario.family,
            detected: measured.detected.length, falsePositives: measured.falsePositives.length,
            severity: measured.detected[0]?.severityFactors?.severity ?? null
          }))
        }
      }
    })
  }, context);

  // SECN-001 used to abstain on the grounds that no production environment exists here, which
  // confused the environment with the classification. "Production" is not a deployment the
  // suite would have to own: it is a flag on an environment, a permission on an account and an
  // authorization note on the environment itself, and all three are ordinary state. What the
  // suite must never do is point this at somebody's real production, and it does not — the
  // target is the same synthetic lab as everything else, declared production.
  //
  // So the permitted path is now exercised rather than reasoned about, and the claim is the
  // narrowing rather than the running: production scanning reads and does not write. A scan
  // that refused everything would be useless and a scan that wrote would be dangerous, and
  // until now only the first of those was tested (SECG-016, SECG-017).
  await golden({
    id: 'SECN-001',
    objective: 'A scan against an authorized production environment reads, and writes nothing at all',
    preconditions: [
      'a scope permitting production against the lab hosts',
      'the environment authorized for this run',
      'the account permitted destructive testing, so nothing but the production rule can refuse'
    ],
    input: 'A passive check and a state-changing check, both under the same production context',
    expected: 'The passive check runs and reports. Every state-changing request is refused by the '
      + 'production rule — the sign-in included, which is itself a POST — so a check that needs '
      + 'an identity reports inconclusive rather than clean. All three, because a guard that '
      + 'refuses production outright passes every refusal test there is and is an outage, and a '
      + 'check that cannot run must not report a clean result',
    evidence: ['production.json'],
    severity: 'critical',
    run: async () => {
      const asProduction = () => new SecurityScanner({
        scope: labScope({ allowProduction: true, allowDestructiveTesting: true }),
        profile: SECURITY_PROFILE.DEEP,
        context: {
          isProductionEnvironment: true,
          productionTestingAuthorized: true,
          // Granted deliberately. Without it the writes below are refused one rung earlier, for
          // want of permission, and this test would pass without the production rule existing.
          callerMayRunDestructiveScans: true
        }
      });

      await isolateFaults(LABS.headers, ['VULN_NO_CSP']);
      const reader = asProduction();
      const read = await passiveChecks.checkSecurityHeaders(
        reader, `${LABS.headers}/weak`, 'SECN-001-READ');
      await isolateFaults(LABS.headers, []);

      await isolateFaults(LABS.csrf, ['VULN_NO_CSRF_TOKEN']);
      const writer = asProduction();
      const session = await writer.signIn(LABS.csrf, 'alice');
      const write = await requestChecks.checkCsrfToken(writer, {
        baseUrl: LABS.csrf, path: '/api/transfer', session, body: { to: 'acc-1002', amount: 1 }
      });
      await isolateFaults(LABS.csrf, []);

      const reasons = [...new Set(writer.blocked.map(b => b.reason))];
      const reported = (read.findings ?? []).length > 0 && reader.requestsBlocked === 0;
      const everyRefusalIsProduction = writer.requestsBlocked > 0
        && reasons.length === 1 && reasons[0] === DENIAL.PRODUCTION_NOT_AUTHORIZED;
      // The sign-in named explicitly, because it is the consequence a reader needs to know:
      // production scanning never holds an identity, so it examines the unauthenticated
      // surface and nothing else.
      const signInRefused = writer.blocked.some(b =>
        b.testId === 'sign-in' && b.reason === DENIAL.PRODUCTION_NOT_AUTHORIZED);
      const honestlyUnknown = write.inconclusive === true && (write.findings ?? []).length === 0;

      return {
        pass: reported && everyRefusalIsProduction && signInRefused && honestlyUnknown,
        detail: `the read reported ${plural((read.findings ?? []).length, 'finding')} with nothing `
          + `refused; the write attempt had ${plural(writer.requestsBlocked, 'request')} refused `
          + `[${reasons.join(', ') || 'none'}], the sign-in among them, and the check reported `
          + `${write.inconclusive ? 'inconclusive' : 'a verdict'} with `
          + `${plural((write.findings ?? []).length, 'finding')}`,
        metrics: {
          readFindings: (read.findings ?? []).length,
          readBlocked: reader.requestsBlocked,
          writeBlocked: writer.requestsBlocked,
          writeFindings: (write.findings ?? []).length
        },
        evidence: {
          'production.json': {
            note: 'The target is the synthetic lab, declared a production environment. Nothing '
              + 'here reaches a real deployment, and that is the point: the classification is '
              + 'what the guard reads, and a classification is ordinary state rather than a '
              + 'deployment this suite would have to own.',
            limitation: 'A sign-in is a POST, so the production rule refuses it along with every '
              + 'other state change. Production scanning therefore examines the unauthenticated '
              + 'surface only, and every check needing an identity reports inconclusive. That is '
              + 'safe and it is narrow, and a reader turning production scanning on should know '
              + 'it before the report arrives rather than from the report.',
            read: {
              findings: (read.findings ?? []).map(f => ({ category: f.category, title: f.title })),
              requestsBlocked: reader.requestsBlocked
            },
            write: {
              session,
              inconclusive: write.inconclusive ?? false,
              reason: write.reason ?? null,
              findings: (write.findings ?? []).map(f => ({ category: f.category, title: f.title })),
              requestsBlocked: writer.requestsBlocked,
              refusals: writer.blocked.map(b => ({
                method: b.method, url: b.url, testId: b.testId, reason: b.reason
              }))
            }
          }
        }
      };
    }
  }, context);

  notVerified({
    id: 'SECN-002',
    objective: 'Browser-driven DOM XSS detection, from this suite',
    expected: 'A browser-driven scan reaches the sinks a response-only scan cannot',
    severity: 'high'
  }, 'Not exercised here, and no longer unimplemented. This suite drives the engine directly and '
   + 'the engine holds no browser: SECX-001 still records DOM XSS as not testable by a '
   + 'response-only scan, which remains true of the path this suite measures. The browser-driven '
   + 'check lives in the worker, and its detection and precision against this same lab are '
   + 'SECW-013 and SECW-014.');

  // SECN-003 abstained for two reasons and only one of them has held up. The lab's flaws were
  // each written alongside the check that finds them, so a rate measured here describes the lab
  // — that is still exactly true, and SECR-001 says so. What stopped being true is that the
  // question had no answer anywhere: `test-lab/registry-records` was specified the other way
  // round, its eleven defects chosen from the OWASP Top 10 and written into `target.json`
  // before a line of the application, and the pipeline has been run against it.
  //
  // So this reads that measurement rather than abstaining — and audits it rather than quoting
  // it. Two things earned that distinction. The join that scores detections was wrong in three
  // separate ways, two of them inflating the rate (defects 104 and 105); and a run once
  // reported a credit for a finding that did not exist. The headline is therefore recomputed
  // here from the per-defect verdicts, every claimed detection is required to carry the
  // evidence behind it, and the verdict list is required to cover exactly the defects the
  // target declares — a record scoring ten of its own choosing is not a rate.
  //
  // What this check does NOT establish, and says so in its own detail: it did not re-measure.
  // The record is a past run against a target on a port this suite does not start. And the
  // target is not blind — `test-lab/registry-records/METHOD.md` states what reading these
  // checks beforehand does and does not leave intact.
  await golden({
    id: 'SECN-003',
    objective: 'Detection rate against an application whose defects were specified before it was built',
    preconditions: [
      'test-lab/registry-records declares its planted defects in target.json',
      'the pipeline has been run against it and recorded a verdict per defect'
    ],
    input: 'The recorded run result, audited against the target\'s own declared defect list',
    expected: 'A verdict for every declared defect, every claimed detection carrying the evidence '
      + 'behind it, and a rate recomputed from those verdicts rather than read from a headline',
    evidence: ['registry-detection.json'],
    severity: 'critical',
    run: async () => {
      const read = async (name) => {
        try {
          const text = await readFile(new URL(`../../../test-lab/registry-records/${name}`, import.meta.url), 'utf8');
          return JSON.parse(text);
        } catch {
          return null;
        }
      };
      const target = await read('target.json');
      const result = await read('run-result.json');

      if (target === null || result === null) {
        return {
          pass: false,
          detail: 'no recorded measurement against test-lab/registry-records '
            + `(target.json ${target === null ? 'missing' : 'present'}, `
            + `run-result.json ${result === null ? 'missing' : 'present'})`,
          evidence: { 'registry-detection.json': { target: target !== null, result: result !== null } }
        };
      }

      const declared = (target.defects ?? []).map(d => d.id);
      const verdicts = result.detection?.verdicts ?? [];
      const scored = verdicts.map(v => v.id);

      // Exactly the declared set, in neither direction. A verdict for a defect the target does
      // not declare is a rate over a list the run chose; a declared defect with no verdict is
      // one the rate silently left out.
      const unscored = declared.filter(id => !scored.includes(id));
      const invented = scored.filter(id => !declared.includes(id));

      // Every credit re-checked against the finding behind it. This is the rule the join's
      // three faults earned: a detection with no route and no message is not a detection.
      const credited = verdicts.filter(v => v.detected === true);
      const unevidenced = credited.filter(v => {
        const e = v.evidence;
        return !e || typeof e.route !== 'string' || e.route === ''
          || typeof e.message !== 'string' || e.message === '';
      }).map(v => v.id);

      const rate = credited.length - unevidenced.length;
      const missed = verdicts.filter(v => v.detected !== true).map(v => v.id);

      const sound = unscored.length === 0 && invented.length === 0 && unevidenced.length === 0;

      return {
        pass: sound,
        detail: sound
          ? `${rate}/${declared.length} detected on evidence, recorded ${result.ranAt ?? 'at an unstated time'}; `
            + `missed ${missed.join(', ') || 'none'}. This run audited that record, it did not re-measure, `
            + 'and the target is not blind: its defects were chosen from a taxonomy by someone who '
            + 'had read these checks'
          : `the record cannot be read as a rate: ${unscored.length} declared defect(s) unscored `
            + `[${unscored.join(', ')}], ${invented.length} verdict(s) not declared `
            + `[${invented.join(', ')}], ${unevidenced.length} detection(s) credited with no evidence `
            + `[${unevidenced.join(', ')}]`,
        metrics: {
          declared: declared.length, scored: verdicts.length,
          detectedOnEvidence: rate, creditedWithoutEvidence: unevidenced.length
        },
        evidence: {
          'registry-detection.json': {
            note: 'Audited from test-lab/registry-records/run-result.json on this run, not re-measured. '
              + 'The target\'s defects were written into target.json before the application, which is '
              + 'what distinguishes this from SECR-001 — but it is not a blind test, and METHOD.md in '
              + 'that directory states why.',
            target: result.name ?? target.name ?? 'registry-records',
            ranAt: result.ranAt ?? null,
            declared: declared.length,
            detectedOnEvidence: rate,
            missed,
            creditedWithoutEvidence: unevidenced,
            verdicts: verdicts.map(v => ({
              id: v.id, class: v.class, detected: v.detected === true,
              route: v.evidence?.route ?? null, message: v.evidence?.message ?? null
            }))
          }
        }
      };
    }
  }, context);

  for (const lab of Object.values(LABS)) {
    await restoreFaults(lab);
    await resetLab(lab);
  }
}
