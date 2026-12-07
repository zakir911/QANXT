/**
 * A security scan QA NXT runs itself.
 *
 * The other security suites drive the engine directly, or record a scan somebody else ran.
 * This one starts at a button and ends at a stored finding: the control plane decides what is
 * permitted, queues a job, a worker picks it up, issues real requests at the lab, reports what
 * it did and did not do, and the gate reads coverage off the record. Every layer between those
 * two ends is one where "the code exists" and "it works" are different claims.
 *
 * The lab here is the headers lab, chosen because its flaws are readable from responses the
 * application already serves. That keeps the round trip about the round trip: no synthetic
 * identity has to sign in for a finding to appear, so a failure here is a failure of the path
 * rather than of a login flow.
 *
 * What this suite deliberately does not do is assert that the scan found everything. Detection
 * rates are measured in the scanning suite against ground truth. Here the question is narrower
 * and different: did what the worker did arrive intact, and does the record say what happened.
 */
import { ROOT, golden, suite, notVerified } from '../harness.mjs';
import {
  createProject, newTenant, registerApplication, request, runDiscovery
} from '../platform.mjs';
import { CONFIDENCE_ORDER, SEVERITY_ORDER } from '../../../packages/security-engine/src/gate.mjs';
import { LABS, isolateFaults, restoreFaults } from '../security/scenarios.mjs';

const HEADERS_LAB = 'http://127.0.0.1:4406';
const ACCESS_CONTROL_LAB = 'http://127.0.0.1:4401';

const AUTHORIZATION = 'Authorized for automated security testing by the QA NXT verification suite, '
  + 'against a synthetic lab application containing no real data, for the duration of this run.';

const scopeBody = (overrides = {}) => ({
  enabled: true,
  authorizationNote: AUTHORIZATION,
  allowedDomains: '127.0.0.1',
  allowedApiDomains: '',
  allowedPaths: '',
  blockedPaths: '',
  environmentId: null,
  maxRequestsPerSecond: 20,
  maxConcurrentRequests: 2,
  maxScanDurationMinutes: 10,
  allowActiveTesting: true,
  allowDestructiveTesting: false,
  allowProduction: false,
  ...overrides
});

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Waits for a worker to report a scan back.
 *
 * Returns whatever the scan looks like when the wait runs out rather than throwing, so a
 * timeout is recorded as a test that failed with the scan's state attached instead of a suite
 * that could not complete.
 */
async function waitForScan(api, scanId, timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const response = await api(`/api/v1/security/scans/${scanId}`);
    last = response.json;
    if (last?.status === 'completed' || last?.status === 'failed') return last;
    await sleep(2000);
  }
  return { ...(last ?? {}), status: last?.status ?? 'unknown', timedOut: true };
}

export default async function run() {
  suite('Security scans QA NXT runs itself');

  const tenant = await newTenant('SecWorker');
  const project = await createProject(tenant, 'Security worker');
  const api = (path, options = {}) => request(path, { token: tenant.token, ...options });

  const application = await registerApplication(tenant, project.id, {
    name: 'Headers lab', baseUrl: HEADERS_LAB,
    loginUrl: null, username: null, password: null, maxPages: 10
  });
  const context = { tenant, project, application, applicationVersion: '1.0.0' };

  // -----------------------------------------------------------------------
  // SECW — what is refused before anything is queued
  // -----------------------------------------------------------------------

  await golden({
    id: 'SECW-001',
    objective: 'A scan cannot be started against an application nobody has authorized',
    preconditions: ['an application with no security scope'],
    input: 'POST /api/v1/security/scans/start',
    expected: 'Refused as a security policy violation, naming the written authorization that is '
      + 'missing. The refusal has to happen here rather than in the worker: once a job carrying a '
      + 'target is on a queue, the decision has already been made',
    evidence: ['response.json'],
    severity: 'critical',
    run: async () => {
      const response = await api('/api/v1/security/scans/start', {
        method: 'POST', body: { applicationId: application.id }
      });
      const body = JSON.stringify(response.json ?? {});
      return {
        pass: response.status === 403 && body.includes('written authorization'),
        detail: `${response.status}: ${response.json?.title ?? response.json?.detail ?? ''}`,
        evidence: { 'response.json': { status: response.status, body: response.json } }
      };
    }
  }, context);

  // Authorize it, so everything below is about the path rather than about the refusal.
  const authorized = await api(`/api/v1/security/applications/${application.id}/scope`, {
    method: 'PUT', body: scopeBody()
  });

  await golden({
    id: 'SECW-002',
    objective: 'A scan cannot be started against an application discovery has not walked',
    preconditions: ['an authorized application, nothing discovered'],
    input: 'POST /api/v1/security/scans/start',
    expected: '400 naming discovery. A scan with no targets issues no requests and would still be '
      + 'stored as a scan, and a stored scan with no findings is read as a clean result',
    evidence: ['response.json'],
    severity: 'critical',
    run: async () => {
      const response = await api('/api/v1/security/scans/start', {
        method: 'POST', body: { applicationId: application.id }
      });
      const body = JSON.stringify(response.json ?? {});
      return {
        pass: response.status === 400
          && body.includes('Run discovery')
          && body.includes('reads as a clean result'),
        detail: `${response.status}: ${response.json?.title ?? ''}`,
        evidence: {
          'response.json': { status: response.status, body: response.json, scope: authorized.status }
        }
      };
    }
  }, context);

  // -----------------------------------------------------------------------
  // The round trip
  // -----------------------------------------------------------------------

  const discovery = await runDiscovery(tenant, application.id, { maxPages: 10, maxDepth: 2 });
  const surface = (await api(`/api/v1/security/applications/${application.id}/surface`)).json;

  await golden({
    id: 'SECW-003',
    objective: 'Starting a scan queues a job and records a scan that has not run yet',
    preconditions: ['an authorized, discovered application'],
    input: 'POST /api/v1/security/scans/start with no narrowing',
    expected: '202 with the queue and job it was placed on, and a stored scan whose gate says NOT '
      + 'SCANNED rather than reporting a clean result it has no basis for',
    evidence: ['started.json', 'queued.json'],
    severity: 'critical',
    run: async () => {
      const started = await api('/api/v1/security/scans/start', {
        method: 'POST', body: { applicationId: application.id }
      });
      if (!started.ok) {
        return {
          pass: false, detail: `${started.status}: ${started.json?.title ?? started.text?.slice(0, 200)}`,
          evidence: { 'started.json': { status: started.status, body: started.json } }
        };
      }

      const queued = (await api(`/api/v1/security/scans/${started.json.securityScanId}`)).json;

      // Read immediately, so this describes the scan before a worker could have finished it.
      // Where the worker is quick, a completed scan is not a failure of the claim being made
      // here — only a queued one that reads as clean would be.
      const honest = queued?.status !== 'queued'
        || (queued.gate.summary.startsWith('NOT SCANNED') && queued.findings.length === 0);

      return {
        pass: started.status === 202
          && started.json.queue === 'qanxt:security'
          && typeof started.json.jobId === 'string'
          && started.json.targets > 0
          && honest,
        detail: `${started.status}; ${started.json.targets} target(s), `
          + `${started.json.checksToRun} of ${started.json.checksConfigured} check(s); `
          + `stored status ${queued?.status}`,
        metrics: { targets: started.json.targets, checks: started.json.checksToRun },
        evidence: {
          'started.json': started.json,
          'queued.json': {
            status: queued?.status, findings: queued?.findings?.length,
            gate: queued?.gate?.outcome, summary: queued?.gate?.summary
          }
        }
      };
    }
  }, context);

  // The scan the rest of the suite reads. Started once and waited for once: every test below
  // asks a different question about the same run, which is also how a person would read it.
  const started = await api('/api/v1/security/scans/start', {
    method: 'POST', body: { applicationId: application.id }
  });
  const scan = started.ok ? await waitForScan(api, started.json.securityScanId) : null;

  await golden({
    id: 'SECW-004',
    objective: 'A worker runs the scan against the application and reports back',
    preconditions: ['a queued scan and a running worker'],
    input: 'The queued job, consumed from qanxt:security',
    expected: 'The scan completes, having issued real requests, and its findings are stored against '
      + 'the application. This is the claim the whole capability rests on and nothing else in the '
      + 'suite establishes it',
    evidence: ['scan.json'],
    severity: 'critical',
    run: async () => ({
      pass: scan?.status === 'completed'
        && scan.requestsIssued > 0
        && scan.findings.length > 0,
      detail: scan?.timedOut
        ? `the scan was still ${scan.status} after the wait ran out`
        : `${scan?.status}: ${scan?.requestsIssued} request(s), ${scan?.findings?.length} finding(s), `
          + `${scan?.testsExecuted} check(s) executed`,
      metrics: {
        requestsIssued: scan?.requestsIssued ?? 0,
        findings: scan?.findings?.length ?? 0,
        executed: scan?.testsExecuted ?? 0
      },
      evidence: {
        'scan.json': {
          status: scan?.status, requestsIssued: scan?.requestsIssued,
          requestsBlocked: scan?.requestsBlocked, testsExecuted: scan?.testsExecuted,
          testsSkipped: scan?.testsSkipped, durationMs: scan?.durationMs,
          findings: (scan?.findings ?? []).map(f => ({
            category: f.category, severity: f.severity, confidence: f.confidence,
            endpoint: f.endpoint, cwe: f.cwe, owasp: f.owaspWebCategory
          })),
          gate: scan?.gate
        }
      }
    })
  }, context);

  await golden({
    id: 'SECW-005',
    objective: 'Every finding the worker reported arrived with a severity and confidence the '
      + 'platform recognises',
    preconditions: ['the completed scan'],
    input: 'The stored findings',
    expected: 'Each carries a severity band and a confidence level, both from the shared vocabulary. '
      + 'A finding whose confidence did not survive the trip reads as whatever the receiving side '
      + 'defaults to, and every default is a judgement nobody made',
    evidence: ['findings.json'],
    severity: 'critical',
    run: async () => {
      const severities = Object.keys(SEVERITY_ORDER).map(s => s.toLowerCase());
      const confidences = Object.keys(CONFIDENCE_ORDER).map(c => c.toLowerCase());
      const findings = scan?.findings ?? [];
      const malformed = findings.filter(f =>
        !severities.includes(String(f.severity).toLowerCase())
        || !confidences.includes(String(f.confidence).toLowerCase()));

      return {
        pass: findings.length > 0 && malformed.length === 0,
        detail: `${findings.length} finding(s); ${malformed.length} carry a severity or confidence `
          + 'outside the shared vocabulary',
        evidence: {
          'findings.json': {
            vocabulary: { severities, confidences },
            findings: findings.map(f => ({
              category: f.category, severity: f.severity, confidence: f.confidence
            })),
            malformed
          }
        }
      };
    }
  }, context);

  await golden({
    id: 'SECW-006',
    objective: 'The gate reads coverage from what the worker executed, not from what was asked for',
    preconditions: ['the completed scan'],
    input: 'The scan\'s gate result',
    expected: 'The coverage rule states executed over configured using the numbers the worker '
      + 'reported, and the summary carries the sentence distinguishing what was reached from what '
      + 'was not',
    evidence: ['gate.json'],
    severity: 'critical',
    run: async () => {
      const gate = scan?.gate;
      const coverage = (gate?.rules ?? []).find(r => r.name.includes('configured checks'));
      const executedInRule = Number(/(\d+) of (\d+) configured/.exec(coverage?.explanation ?? '')?.[1]);

      return {
        pass: Boolean(coverage)
          && executedInRule === scan.testsExecuted
          && /untested, not clean|not a statement that the application is secure/.test(gate.summary),
        detail: coverage?.explanation ?? 'no coverage rule',
        metrics: { executedInRule, executedOnScan: scan?.testsExecuted ?? -1 },
        evidence: { 'gate.json': { outcome: gate?.outcome, summary: gate?.summary, rules: gate?.rules } }
      };
    }
  }, context);

  await golden({
    id: 'SECW-007',
    objective: 'A narrowed run reports partial coverage and does not pass the gate on that basis',
    preconditions: ['an authorized, discovered application'],
    input: 'A scan narrowed to one of the implied checks',
    expected: 'The full implied set still travels as the configured set, so the coverage rule fails '
      + 'and the gate asks for review. Narrowing a run must cost coverage; if it narrowed the '
      + 'denominator too, running one check would report as complete',
    evidence: ['narrowed.json'],
    severity: 'critical',
    run: async () => {
      const implied = surface?.checksImplied ?? [];
      if (implied.length < 2) {
        return {
          pass: false, detail: `the surface implies ${implied.length} check(s); at least two are needed`,
          evidence: { 'narrowed.json': { implied } }
        };
      }

      const response = await api('/api/v1/security/scans/start', {
        method: 'POST', body: { applicationId: application.id, checksToRun: [implied[0]] }
      });
      if (!response.ok) {
        return {
          pass: false, detail: `${response.status}: ${response.json?.title ?? ''}`,
          evidence: { 'narrowed.json': { status: response.status, body: response.json } }
        };
      }

      const narrowed = await waitForScan(api, response.json.securityScanId);
      const coverageRule = (narrowed?.gate?.rules ?? []).find(r => r.name.includes('configured checks'));

      return {
        pass: response.json.checksConfigured === implied.length
          && response.json.checksToRun === 1
          && narrowed?.status === 'completed'
          && coverageRule?.passed === false
          && narrowed.gate.outcome !== 'pass',
        detail: `configured ${response.json.checksConfigured}, asked for ${response.json.checksToRun}; `
          + `gate ${narrowed?.gate?.outcome}: ${coverageRule?.explanation ?? 'no coverage rule'}`,
        evidence: {
          'narrowed.json': {
            started: response.json,
            outcome: narrowed?.gate?.outcome,
            coverage: coverageRule,
            summary: narrowed?.gate?.summary
          }
        }
      };
    }
  }, context);

  await golden({
    id: 'SECW-008',
    objective: 'Every implied check that did not execute is named as untested',
    preconditions: ['the completed scan'],
    input: 'The implied checks, the count that executed, and the gate summary\'s untested areas',
    expected: 'At least as many implied checks are named untested as failed to produce a verdict. '
      + 'A check that quietly does not run is indistinguishable in a report from one that ran and '
      + 'found nothing, and the distance between those two is the whole reason coverage is reported',
    evidence: ['untested.json'],
    severity: 'critical',
    run: async () => {
      const implied = surface?.checksImplied ?? [];
      const summary = scan?.gate?.summary ?? '';
      const executed = scan?.testsExecuted ?? 0;

      // "Untested: …" is the tail of the summary; every check named there produced no verdict.
      const marker = summary.indexOf('Untested:');
      const untestedText = marker >= 0 ? summary.slice(marker) : '';
      const named = implied.filter(check => untestedText.includes(check));

      // Which checks fall short changes as runners are written — xss.dom moved out of this set
      // the moment it got a browser — so the rule is asserted rather than the roster.
      const missing = Math.max(0, implied.length - executed);

      return {
        pass: named.length >= missing,
        detail: `${implied.length} implied, ${executed} executed, ${missing} without a verdict; `
          + `${named.length} named untested${named.length ? `: ${named.join(', ')}` : ''}`,
        metrics: { implied: implied.length, executed, missing, named: named.length },
        evidence: { 'untested.json': { implied, executed, missing, named, summary } }
      };
    }
  }, context);

  await golden({
    id: 'SECW-009',
    objective: 'Starting a scan is recorded in the audit trail as its own act',
    preconditions: ['the scans started above'],
    input: 'The audit log',
    expected: 'A securityScanStarted entry naming the person, the scan and what it was configured to '
      + 'run — distinct from securityScanRecorded. Starting a scan is the moment authorization is '
      + 'spent, and a scan that starts and never reports leaves only this line behind',
    evidence: ['audit.json'],
    severity: 'critical',
    run: async () => {
      const audit = await api('/api/v1/audit?take=100');
      const entries = (audit.json?.entries ?? []).filter(e => e.action === 'securityScanStarted');
      const first = entries[0];
      const changes = first ? JSON.parse(first.changesJson ?? '{}') : {};

      return {
        pass: entries.length > 0
          && Boolean(first.userId)
          && first.entityType === 'SecurityScan'
          && typeof changes.checksConfigured === 'number',
        detail: `${entries.length} start entr(ies); first names ${changes.checksConfigured} configured `
          + `check(s) and ${changes.targets} target(s)`,
        evidence: {
          'audit.json': {
            entries: entries.map(e => ({
              action: e.action, entityId: e.entityId, summary: e.summary,
              changes: JSON.parse(e.changesJson ?? '{}'), userEmail: e.userEmail
            }))
          }
        }
      };
    }
  }, context);

  await golden({
    id: 'SECW-010',
    objective: 'The engine and the platform agree on what the severity and confidence words mean',
    preconditions: ['the engine source and the platform\'s enums'],
    input: 'SEVERITY_ORDER and CONFIDENCE_ORDER against SecuritySeverity and SecurityConfidence',
    expected: 'Identical names in identical order. The worker sends a number and the platform reads '
      + 'an enum; if the two orderings ever diverge, every finding in transit is silently '
      + 'reclassified and nothing fails',
    evidence: ['parity.json'],
    severity: 'critical',
    run: async () => {
      const { readFileSync } = await import('node:fs');
      const { resolve } = await import('node:path');
      const source = readFileSync(resolve(ROOT, 'apps/api/src/QaNxt.Domain/Security/SecurityEnums.cs'), 'utf8');

      const ordinalsOf = (enumName) => {
        const body = new RegExp(`enum ${enumName}\\s*\\{([\\s\\S]*?)\\n\\}`).exec(source)?.[1] ?? '';
        const found = {};
        for (const [, name, value] of body.matchAll(/^\s*([A-Z][A-Za-z]*)\s*=\s*(\d+)\s*,?\s*$/gm)) {
          found[name] = Number(value);
        }
        return found;
      };

      const severity = ordinalsOf('SecuritySeverity');
      const confidence = ordinalsOf('SecurityConfidence');

      const compare = (engine, platform) => Object.entries(engine)
        .filter(([name, value]) => platform[name] !== value)
        .map(([name, value]) => `${name}: engine ${value}, platform ${platform[name] ?? 'absent'}`);

      const mismatches = [
        ...compare(SEVERITY_ORDER, severity),
        ...compare(CONFIDENCE_ORDER, confidence)
      ];

      return {
        pass: Object.keys(severity).length > 0
          && Object.keys(confidence).length > 0
          && mismatches.length === 0,
        detail: mismatches.length === 0
          ? `${Object.keys(severity).length} severity band(s) and ${Object.keys(confidence).length} `
            + 'confidence level(s) agree'
          : mismatches.join('; '),
        evidence: {
          'parity.json': {
            engine: { severity: SEVERITY_ORDER, confidence: CONFIDENCE_ORDER },
            platform: { severity, confidence },
            mismatches
          }
        }
      };
    }
  }, context);

  await golden({
    id: 'SECW-011',
    objective: 'Discovery is what decides where a scan points',
    preconditions: ['the discovery run above'],
    input: 'The discovered surface and the scan that was started from it',
    expected: 'The surface names its own caveats, starting with the one saying it describes what '
      + 'discovery walked. A scan inherits that limit, and a reader who is told the coverage '
      + 'fraction without it will read it as a fraction of the application',
    evidence: ['surface.json'],
    severity: 'high',
    run: async () => ({
      pass: discovery.status === 'completed'
        && (surface?.items?.length ?? 0) > 0
        && (surface?.caveats ?? []).length > 0,
      detail: `discovery ${discovery.status}, ${surface?.items?.length} surface item(s), `
        + `${surface?.caveats?.length} caveat(s)`,
      metrics: { items: surface?.items?.length ?? 0, caveats: surface?.caveats?.length ?? 0 },
      evidence: {
        'surface.json': {
          discovery: { status: discovery.status, pages: discovery.pagesDiscovered },
          items: surface?.items, caveats: surface?.caveats, implied: surface?.checksImplied
        }
      }
    })
  }, context);

  // -----------------------------------------------------------------------
  // SECW — the one check that needs a browser
  // -----------------------------------------------------------------------

  /**
   * Detection and precision for DOM XSS, through the whole path.
   *
   * The xss lab gets its own application, because this is the only check whose verdict comes
   * from what a page did rather than from what it answered — and the only way to be sure the
   * worker really opened a browser is to make it produce a finding that could not exist
   * otherwise.
   */
  const domApp = await registerApplication(tenant, project.id, {
    name: 'XSS lab', baseUrl: LABS.xss,
    loginUrl: null, username: null, password: null, maxPages: 10
  });
  await api(`/api/v1/security/applications/${domApp.id}/scope`, { method: 'PUT', body: scopeBody() });
  const domDiscovery = await runDiscovery(tenant, domApp.id, { maxPages: 10, maxDepth: 2 });

  /** Runs a scan of the xss lab narrowed to xss.dom, with the given faults isolated. */
  const scanDom = async (faults) => {
    await isolateFaults(LABS.xss, faults);
    const started = await api('/api/v1/security/scans/start', {
      method: 'POST', body: { applicationId: domApp.id, checksToRun: ['xss.dom'] }
    });
    if (!started.ok) return { started, scan: null };
    return { started, scan: await waitForScan(api, started.json.securityScanId) };
  };

  const domVulnerable = await scanDom(['VULN_DOM_XSS']);
  const domCorrected = await scanDom([]);
  await restoreFaults(LABS.xss);

  await golden({
    id: 'SECW-013',
    objective: 'A DOM sink no response can reveal is found by driving a real browser',
    preconditions: ['the xss lab with VULN_DOM_XSS on, discovered and authorized'],
    input: 'A scan narrowed to xss.dom',
    expected: 'A DomXSS finding at /dom, carrying evidence. The fragment never reaches the '
      + 'server, so nothing in any response distinguishes the vulnerable page from the corrected '
      + 'one — a finding here can only come from having watched the page execute it',
    evidence: ['scan.json'],
    severity: 'critical',
    run: async () => {
      const findings = domVulnerable.scan?.findings ?? [];
      const dom = findings.find(f => f.category === 'DomXSS');
      return {
        pass: domVulnerable.scan?.status === 'completed'
          && Boolean(dom)
          && dom.endpoint === '/dom',
        detail: dom
          ? `${dom.category} at ${dom.endpoint} (${dom.severity}, ${dom.confidence}, ${dom.cwe})`
          : `no DomXSS finding; scan ${domVulnerable.scan?.status}, `
            + `${findings.length} finding(s), ${domVulnerable.scan?.testsExecuted} check(s) executed`,
        metrics: { findings: findings.length },
        evidence: {
          'scan.json': {
            started: domVulnerable.started.json,
            status: domVulnerable.scan?.status,
            requestsIssued: domVulnerable.scan?.requestsIssued,
            testsExecuted: domVulnerable.scan?.testsExecuted,
            findings: findings.map(f => ({
              category: f.category, severity: f.severity, confidence: f.confidence,
              endpoint: f.endpoint, parameter: f.parameter, cwe: f.cwe
            })),
            gate: domVulnerable.scan?.gate?.summary
          }
        }
      };
    }
  }, context);

  await golden({
    id: 'SECW-014',
    objective: 'The same page with the sink corrected produces no finding',
    preconditions: ['the xss lab with every fault off'],
    input: 'The same scan, narrowed to xss.dom',
    expected: 'No DomXSS finding. The corrected page writes the same value to textContent '
      + 'instead of innerHTML, and a check that reported one here would be keying on the sink '
      + 'being present rather than on it being reachable',
    evidence: ['scan.json'],
    severity: 'critical',
    run: async () => {
      const findings = domCorrected.scan?.findings ?? [];
      const dom = findings.filter(f => f.category === 'DomXSS');
      return {
        pass: domCorrected.scan?.status === 'completed' && dom.length === 0,
        detail: dom.length === 0
          ? `no DomXSS finding from ${domCorrected.scan?.requestsIssued} request(s)`
          : `${dom.length} false positive(s): ${dom.map(f => f.endpoint).join(', ')}`,
        evidence: {
          'scan.json': {
            status: domCorrected.scan?.status,
            requestsIssued: domCorrected.scan?.requestsIssued,
            testsExecuted: domCorrected.scan?.testsExecuted,
            findings: findings.map(f => ({ category: f.category, endpoint: f.endpoint }))
          }
        }
      };
    }
  }, context);

  await golden({
    id: 'SECW-015',
    objective: 'The browser-driven check counts as executed coverage, not as an untested area',
    preconditions: ['the completed DOM scans'],
    input: 'The scan record for the corrected run',
    expected: 'xss.dom appears as executed and is absent from the untested areas. Before a '
      + 'browser existed it could only ever be reported untested, and the gap between those two '
      + 'is the whole of what this check adds',
    evidence: ['coverage.json'],
    severity: 'critical',
    run: async () => {
      const scan = domCorrected.scan;
      const summary = scan?.gate?.summary ?? '';
      const executed = (scan?.testsExecuted ?? 0) > 0;
      const claimedUntested = /xss\.dom[^.]*(not attempted|no runner|cannot decide)/.test(summary);

      return {
        pass: executed && !claimedUntested,
        detail: `${scan?.testsExecuted} check(s) executed; ${claimedUntested ? 'still' : 'not'} `
          + 'reported as untested',
        evidence: { 'coverage.json': { testsExecuted: scan?.testsExecuted, summary } }
      };
    }
  }, context);

  await golden({
    id: 'SECW-012',
    objective: 'Scanning an application twice does not empty the first scan\'s record',
    preconditions: ['two completed scans of the same application, reporting the same findings'],
    input: 'The earlier scan, read back after the later one recorded the same flaws',
    expected: 'It still reports what it found, at the severity it found it. A finding is a flaw and '
      + 'outlives the scans that see it, so a scan read as "findings whose last sighting was this '
      + 'one" empties out the moment anything scans again — and an emptied scan does not read as '
      + '"look elsewhere", it reads as a run that found nothing',
    evidence: ['both.json'],
    severity: 'critical',
    run: async () => {
      // Read the earlier scan before and after a later one, rather than looking for the
      // shape a bug would leave across all of them.
      //
      // This used to scan the whole list for "executed checks and reported nothing", which
      // is what an emptied scan looks like — and also what a scan that honestly found
      // nothing looks like. SECW-007 above deliberately narrows a run to a single implied
      // check to prove that narrowing costs coverage; when that one check happens to be one
      // the lab does not trip, its scan is a legitimate zero and this check called it the
      // bug. Which check that is depends on the order the surface implies them, so the
      // measurement passed or failed on an accident rather than on the product.
      //
      // The property in the objective is about one scan's record surviving a later scan, so
      // that is read directly: a scan that reported findings, re-read after another scan of
      // the same application recorded the same flaws, still reports them.
      const listed = (await api(`/api/v1/security/scans?applicationId=${application.id}&take=20`)).json ?? [];
      const completed = listed.filter(s => s.status === 'completed');

      const detailOf = async id => (await api(`/api/v1/security/scans/${id}`)).json;
      const fingerprint = scan => (scan.findings ?? [])
        .map(f => `${f.category}:${f.severity}:${f.endpoint ?? ''}`)
        .sort()
        .join('|');

      // The subject: the oldest completed scan that actually reported something. A scan with
      // nothing to lose cannot show that nothing was lost.
      let earlier = null;
      for (const summary of [...completed].reverse()) {
        const full = await detailOf(summary.id);
        if ((full.findings ?? []).length > 0) { earlier = full; break; }
      }
      if (earlier === null) {
        return {
          pass: false,
          detail: `${completed.length} completed scan(s) and none of them reported a finding, `
            + 'so there is nothing whose survival can be tested',
          evidence: { 'both.json': { listed } }
        };
      }

      const before = { reference: earlier.reference, findings: earlier.findings.length,
                       fingerprint: fingerprint(earlier), gate: earlier.gate.outcome };

      // Scan again. The same lab, the same flaws, so the later scan sees what the earlier
      // one saw — which is exactly the condition under which a "last sighting" model drops
      // the earlier scan's copy.
      const started = await api('/api/v1/security/scans/start', {
        method: 'POST', body: { applicationId: application.id }
      });
      if (!started.ok) {
        return {
          pass: false, detail: `could not start the later scan: ${started.status}`,
          evidence: { 'both.json': { before, started: started.json } }
        };
      }
      const later = await waitForScan(api, started.json.securityScanId);

      const reread = await detailOf(earlier.id);
      const after = { reference: reread.reference, findings: reread.findings.length,
                      fingerprint: fingerprint(reread), gate: reread.gate.outcome };

      const laterFound = (later?.findings ?? []).length;

      return {
        // The premise first: the later scan has to have seen the same flaws, or the earlier
        // scan keeping its own is not evidence of anything.
        pass: laterFound > 0
          && after.findings === before.findings
          && after.fingerprint === before.fingerprint
          && after.gate === before.gate,
        detail: laterFound === 0
          ? `the later scan reported nothing, so the premise does not hold`
          : `${before.reference} held ${before.findings} finding(s) and holds ${after.findings} `
            + `after ${later.reference} reported ${laterFound}; gate ${before.gate} → ${after.gate}`,
        metrics: { before: before.findings, after: after.findings, later: laterFound },
        evidence: { 'both.json': { before, after, later: { reference: later?.reference,
                                                           findings: laterFound } } }
      };
    }
  }, context);

  // -----------------------------------------------------------------------
  // SECW — scheduling one
  // -----------------------------------------------------------------------

  await golden({
    id: 'SECW-016',
    objective: 'A security schedule names the application it scans, and refuses without one',
    preconditions: ['the authorized application'],
    input: 'A security schedule with no application, then one with it',
    expected: 'The first is refused; the second is stored as a security schedule against that '
      + 'application. A schedule that fires for ever and starts nothing reads in a list exactly '
      + 'like one that is working',
    evidence: ['schedules.json'],
    severity: 'critical',
    run: async () => {
      const without = await api('/api/v1/schedules', {
        method: 'POST',
        body: {
          projectId: project.id, name: 'Security schedule with no application',
          cronExpression: '0 2 * * *', timeZone: 'UTC', kind: 'securityScan'
        }
      });

      const withOne = await api('/api/v1/schedules', {
        method: 'POST',
        body: {
          projectId: project.id, name: 'Nightly security scan',
          cronExpression: '0 2 * * *', timeZone: 'UTC',
          kind: 'securityScan', applicationId: application.id
        }
      });

      // Left disabled: this suite proves it is stored and refused correctly, and a schedule
      // left armed in a verification run would fire against the lab at two in the morning.
      if (withOne.ok) {
        await api(`/api/v1/schedules/${withOne.json.id}`, {
          method: 'PATCH', body: { isEnabled: false }
        });
      }

      return {
        pass: without.status === 400
          && withOne.ok
          && withOne.json.kind === 'securityScan'
          && withOne.json.applicationId === application.id
          && Boolean(withOne.json.nextRunAt),
        detail: `without an application ${without.status}; with one ${withOne.status} `
          + `(${withOne.json?.kind}, next run ${withOne.json?.nextRunAt})`,
        evidence: {
          'schedules.json': {
            without: { status: without.status, body: without.json },
            withOne: withOne.json
          }
        }
      };
    }
  }, context);

  // -----------------------------------------------------------------------
  // The paths that were NOT VERIFIED because of a wait, not because of a doubt
  //
  // Three checks here used to abstain, each saying the same thing in different words: the
  // behaviour is covered by unit tests and was driven by hand, and what no automated test
  // covers is the round trip, because it needs a timer to elapse and a suite that waits out an
  // hour is a suite nobody runs. That was true and it was not a good enough reason. The grace
  // periods were already configurable; the sweeps that act on them were not, so shortening a
  // grace bought nothing. Both are now, `./scripts/verify-product` sets them short, and these
  // run for real.
  //
  // Each reads the timing it depends on and abstains with the number when a deployment is set
  // differently, rather than hanging or failing. Abstaining because this deployment sweeps
  // hourly is honest; abstaining because nobody wired it up was not.
  // -----------------------------------------------------------------------

  const securityGrace = Number(process.env.QANXT_SECURITY_STRANDED_AFTER_MINUTES ?? '0');

  if (securityGrace < 1 || securityGrace > 3) {
    notVerified({
      id: 'SECW-N002',
      objective: 'The sweep that abandons a scan no worker reported, end to end',
      expected: 'A scan nobody reports is ended with its reason stated, its gate still reads NOT '
        + 'SCANNED, and a late report supersedes it',
      severity: 'high'
    }, securityGrace === 0
      ? 'Not executed here: this deployment does not say how long it waits before abandoning a '
      + 'scan nobody reported, so this suite does not know how long to wait for it. Set '
      + 'Security:StrandedAfterMinutes and QANXT_SECURITY_STRANDED_AFTER_MINUTES to 1, as '
      + './scripts/verify-product does, to include it. The sweep itself is covered by nine unit '
      + 'tests (SecurityScanReaperTests, AbandonedSecurityScanTests).'
      : `Not executed here: this deployment abandons an unreported scan after ${securityGrace} `
      + 'minutes, which is longer than this suite is willing to wait. The sweep itself is '
      + 'covered by nine unit tests (SecurityScanReaperTests, AbandonedSecurityScanTests).');
  } else {
    await golden({
      id: 'SECW-N002',
      objective: 'A scan no worker reports is abandoned, and says so rather than reading clean',
      preconditions: [
        `this deployment abandons an unreported scan after ${securityGrace} minute(s)`,
        'the worker stopped, so nothing can pick the scan up'
      ],
      input: 'A scan queued with no worker running, left until the sweep reaches it',
      expected: 'The scan ends as abandoned carrying a reason that points at the platform rather '
        + 'than at the application, the audit trail records it, and the gate still reads NOT '
        + 'SCANNED — an authorized scan that never ran must never read as a clean one',
      evidence: ['abandoned.json'],
      severity: 'high',
      run: async () => {
        const { execSync } = await import('node:child_process');

        execSync('bash scripts/worker-ctl.sh stop', { cwd: ROOT });
        let queued = null;
        let abandoned = null;
        try {
          const started = await api('/api/v1/security/scans/start', {
            method: 'POST', body: { applicationId: application.id }
          });
          queued = started.json;

          // The grace, the sweep interval, and a margin. Polling rather than sleeping the whole
          // way so a sweep that comes early ends the wait early.
          const deadline = Date.now() + (securityGrace * 60_000) + 90_000;
          while (Date.now() < deadline) {
            const now = await api(`/api/v1/security/scans/${queued.securityScanId}`);
            if (now.json?.status && now.json.status !== 'queued') { abandoned = now.json; break; }
            await sleep(5000);
          }
          if (abandoned === null) {
            abandoned = (await api(`/api/v1/security/scans/${queued.securityScanId}`)).json;
          }
        } finally {
          // Restored however this ends: every suite after this one needs a worker.
          execSync('bash scripts/worker-ctl.sh start', { cwd: ROOT });
        }

        const audit = await api('/api/v1/audit?take=100');
        const entry = (audit.json?.entries ?? [])
          .find(e => e.action === 'securityScanAbandoned' && e.entityId === queued?.securityScanId);

        const reason = String(abandoned?.errorMessage ?? '');
        const gate = abandoned?.gate;

        return {
          pass: abandoned?.status === 'abandoned'
            // The reason has to send the reader to the right half of the system.
            && /no worker reported/i.test(reason)
            && /not a result, and it is not a clean one/i.test(reason)
            && Boolean(entry)
            && /NOT SCANNED/.test(String(gate?.summary ?? '')),
          detail: `${abandoned?.status ?? 'no status'}; gate `
            + `${String(gate?.summary ?? 'none').slice(0, 60)}; `
            + `audit ${entry ? 'recorded' : 'MISSING'}`,
          metrics: { graceMinutes: securityGrace },
          evidence: {
            'abandoned.json': {
              queued: { id: queued?.securityScanId, reference: queued?.reference },
              abandoned: {
                status: abandoned?.status, errorMessage: abandoned?.errorMessage,
                completedAt: abandoned?.completedAt, testsExecuted: abandoned?.testsExecuted
              },
              gate: { outcome: gate?.outcome, summary: gate?.summary },
              audit: entry
                ? { action: entry.action, summary: entry.summary, changes: entry.changesJson }
                : null
            }
          }
        };
      }
    }, context);
  }

  const schedulingSweep = Number(process.env.QANXT_SCHEDULING_SWEEP_SECONDS ?? '0');

  if (schedulingSweep < 1 || schedulingSweep > 60) {
    notVerified({
      id: 'SECW-N003',
      objective: 'A schedule firing a security scan on its cron, end to end',
      expected: 'The scan is queued with the schedule named, the worker runs it, and the scope in '
        + 'force at that moment decides — not the one in force when the schedule was written',
      severity: 'high'
    }, schedulingSweep === 0
      ? 'Not executed here: this deployment does not say how often it looks for schedules due to '
      + 'fire, so this suite does not know how long to wait. Set Scheduling:SweepIntervalSeconds '
      + 'and QANXT_SCHEDULING_SWEEP_SECONDS to 10, as ./scripts/verify-product does, to include '
      + 'it. SECW-016 covers what a security schedule stores and refuses.'
      : `Not executed here: this deployment looks for due schedules every ${schedulingSweep} `
      + 'seconds, which with a one-minute cron is longer than this suite is willing to wait.');
  } else {
    await golden({
      id: 'SECW-N003',
      objective: 'A schedule fires a security scan by itself, and the trail says which schedule did',
      preconditions: [
        'the authorized, discovered application',
        `this deployment looks for due schedules every ${schedulingSweep} second(s)`
      ],
      input: 'An enabled security schedule on a one-minute cron, left to fire on its own',
      expected: 'A scan appears that nobody started by hand, the schedule is named in the audit '
        + 'trail as having fired it, and the scan carries the trigger. A schedule that fires for '
        + 'ever and starts nothing reads in a list exactly like one that is working',
      evidence: ['fired.json'],
      severity: 'high',
      run: async () => {
        const before = await api(`/api/v1/security/scans?applicationId=${application.id}`);
        const known = new Set((before.json?.items ?? before.json ?? []).map(s => s.id));

        const schedule = await api('/api/v1/schedules', {
          method: 'POST',
          body: {
            projectId: project.id, name: 'Security scan every minute (verification)',
            cronExpression: '* * * * *', timeZone: 'UTC',
            kind: 'securityScan', applicationId: application.id
          }
        });

        let appeared = null;
        try {
          // One cron minute plus the sweep plus a margin.
          const deadline = Date.now() + 60_000 + (schedulingSweep * 1000) + 90_000;
          while (Date.now() < deadline) {
            const now = await api(`/api/v1/security/scans?applicationId=${application.id}`);
            const fresh = (now.json?.items ?? now.json ?? []).filter(s => !known.has(s.id));
            if (fresh.length > 0) { appeared = fresh[0]; break; }
            await sleep(5000);
          }
        } finally {
          // Disabled however this ends. A one-minute cron left armed would scan the lab for the
          // rest of the run and every run after it.
          if (schedule.ok) {
            await api(`/api/v1/schedules/${schedule.json.id}`, {
              method: 'PATCH', body: { isEnabled: false }
            });
          }
        }

        // Followed through to a result, because the claim is the whole round trip. A scan that
        // appears and stays queued proves the schedule fired and nothing about whether a
        // scheduled scan is one a worker will actually run.
        const ran = appeared ? await waitForScan(api, appeared.id) : null;

        const audit = await api('/api/v1/audit?take=200');
        const fired = (audit.json?.entries ?? []).find(e =>
          e.action === 'scheduleFired' && e.entityId === schedule.json?.id);
        const scanStarted = (audit.json?.entries ?? []).find(e =>
          e.action === 'securityScanStarted' && e.entityId === appeared?.id);

        return {
          pass: Boolean(appeared) && ran?.status === 'completed' && (ran?.testsExecuted ?? 0) > 0
            && Boolean(fired) && Boolean(scanStarted),
          detail: appeared
            ? `scan ${appeared.reference} appeared and reached ${ran?.status} with `
              + `${ran?.testsExecuted ?? 0} check(s) executed; `
              + `scheduleFired ${fired ? 'recorded' : 'MISSING'}; `
              + `securityScanStarted ${scanStarted ? 'recorded' : 'MISSING'}`
            : 'no scan appeared within the wait, so the schedule started nothing',
          metrics: { sweepSeconds: schedulingSweep },
          evidence: {
            'fired.json': {
              schedule: {
                id: schedule.json?.id, cron: schedule.json?.cronExpression,
                nextRunAt: schedule.json?.nextRunAt
              },
              scan: appeared
                ? {
                    id: appeared.id, reference: appeared.reference,
                    statusWhenSeen: appeared.status,
                    finalStatus: ran?.status ?? null,
                    testsExecuted: ran?.testsExecuted ?? null
                  }
                : null,
              audit: {
                scheduleFired: fired ? { summary: fired.summary, userId: fired.userId } : null,
                securityScanStarted: scanStarted ? { summary: scanStarted.summary } : null
              }
            }
          }
        };
      }
    }, context);
  }

  // The production path, end to end, in both of its configurations.
  //
  // Against the access-control lab rather than the headers lab, because this is the one check
  // here that needs a sign-in to exist: the headers lab is public by design, so a scan of it
  // attempts no authentication and an A/B over whether authentication is permitted would
  // measure nothing either way.
  const accessControl = await registerApplication(tenant, project.id, {
    name: 'Access control lab (as production)', baseUrl: ACCESS_CONTROL_LAB,
    loginUrl: `${ACCESS_CONTROL_LAB}/`, username: 'alice', password: 'lab-password',
    strategy: 'formLogin', maxPages: 8
  });
  await runDiscovery(tenant, accessControl.id, { maxPages: 8, maxDepth: 2 });

  const productionEnvironment = await api('/api/v1/environments', {
    method: 'POST',
    body: {
      projectId: project.id, name: 'Production (synthetic lab)', key: 'prod-lab',
      kind: 'production', baseUrl: ACCESS_CONTROL_LAB, allowedDomains: '127.0.0.1'
    }
  });

  /** Authorizes production on that environment, with or without permission to sign in. */
  const authorizeProduction = (signInAuthorized) => api(
    `/api/v1/environments/${productionEnvironment.json?.id}/authorize-production`, {
      method: 'POST',
      body: {
        authorized: true, signInAuthorized,
        note: 'Synthetic lab declared production for the verification suite. No real data and '
          + 'no real deployment is reachable from this environment.'
      }
    });

  /** Runs one production scan of that application and returns what the record says. */
  const scanAsProduction = async () => {
    await api(`/api/v1/security/applications/${accessControl.id}/scope`, {
      method: 'PUT',
      body: scopeBody({ environmentId: productionEnvironment.json?.id, allowProduction: true })
    });
    // The identity has to be supplied, or there is no sign-in for the production rule to
    // permit or refuse and the A/B below measures nothing.
    //
    // Found by measuring: the first version of this check posted `{ applicationId }` alone and
    // reported 24 requests issued, 9 refused, 5 checks executed and 17 skipped — identical in
    // both halves, with every untested area reading "a known username is needed". That is not
    // the production rule being ignored, it is a scan that was never given anybody to be. A
    // test whose two halves cannot differ proves nothing about the thing between them.
    const start = await api('/api/v1/security/scans/start', {
      method: 'POST',
      body: {
        applicationId: accessControl.id,
        identities: [{
          label: 'Synthetic customer', username: 'alice', password: 'lab-password',
          role: 'customer', resourceId: 'acc-1001'
        }]
      }
    });
    return {
      start,
      scan: start.ok ? await waitForScan(api, start.json.securityScanId) : null
    };
  };

  await golden({
    id: 'SECW-018',
    objective: 'A properly authorized production scan runs, and signing in to production is its own authorization',
    preconditions: [
      'an environment marked production and authorized for testing, with a written reason',
      'a scope naming that environment and permitting production',
      'the account holding security:production, which an organization admin does',
      'an application whose sign-in the scan would otherwise use'
    ],
    input: 'The same production scan twice: once with signing in unauthorized, once with it authorized',
    expected: 'Both run. With signing in unauthorized the sign-in is refused, so the scan holds '
      + 'no identity and says which areas it could not reach. With it authorized the sign-in '
      + 'goes through, more checks execute and fewer areas are left untested. Production '
      + 'scanning that can only ever be refused is a feature nobody has; production scanning '
      + 'that writes is one nobody should have; and before this, only the refusal had ever been '
      + 'exercised',
    evidence: ['production.json'],
    severity: 'critical',
    run: async () => {
      if (!productionEnvironment.ok) {
        return {
          pass: false,
          detail: `the production environment could not be created: ${productionEnvironment.status} `
            + `${JSON.stringify(productionEnvironment.json ?? {}).slice(0, 200)}`,
          evidence: { 'production.json': { create: productionEnvironment.json } }
        };
      }

      let readsOnly = null;
      let withSignIn = null;
      let grantedWithout = null;
      let grantedWith = null;
      try {
        grantedWithout = await authorizeProduction(false);
        readsOnly = await scanAsProduction();

        grantedWith = await authorizeProduction(true);
        withSignIn = await scanAsProduction();
      } finally {
        // Withdrawn and narrowed again however this ends. An authorization left standing is the
        // thing this whole feature is careful about, and a verification suite should be no less
        // careful than the product it is verifying.
        await api(`/api/v1/environments/${productionEnvironment.json.id}/authorize-production`, {
          method: 'POST', body: { authorized: false, note: '' }
        });
        await api(`/api/v1/security/applications/${accessControl.id}/scope`, {
          method: 'PUT', body: scopeBody()
        });
      }

      const bothRan = readsOnly?.scan?.status === 'completed'
        && withSignIn?.scan?.status === 'completed';
      const without = readsOnly?.scan ?? {};
      const with_ = withSignIn?.scan ?? {};

      // What the authorization buys, measured rather than predicted.
      //
      // The first version of this asserted *fewer* refusals once signing in was permitted,
      // which was a guess and a wrong one: 16 refusals became 51. Holding an identity is what
      // lets the access-control checks run at all, so the scan does four and a half times as
      // much work and production correctly refuses every state-changing attempt within it. The
      // refusal count going up is the feature working.
      //
      // The consequence worth asserting is the one a reader of the report cares about: more
      // checks executed, fewer skipped, fewer areas left untested. Measured 5 → 7 executed,
      // 17 → 15 skipped, 46 → 41 untested.
      const moreExecuted = (with_.testsExecuted ?? 0) > (without.testsExecuted ?? 0);
      const fewerSkipped = (with_.testsSkipped ?? 0) < (without.testsSkipped ?? 0);
      const fewerUntested = (with_.untestedAreas ?? []).length < (without.untestedAreas ?? []).length;
      // And the sign-in really was refused in the first half, which is what made it reads-only.
      const refusedWithout = without.requestsBlocked ?? 0;
      // The flag is stored and reported, which is also the one link nothing else exercises:
      // launcher → job → worker context. It failed here first, twice.
      const flagStored = grantedWithout?.json?.productionSignInAuthorized === false
        && grantedWith?.json?.productionSignInAuthorized === true;

      return {
        pass: Boolean(bothRan) && flagStored && refusedWithout > 0
          && moreExecuted && fewerSkipped && fewerUntested,
        detail: bothRan
          ? `both completed; reads only: ${without.testsExecuted} executed, `
            + `${without.testsSkipped} skipped, ${(without.untestedAreas ?? []).length} untested, `
            + `${refusedWithout} refused. With signing in authorized: ${with_.testsExecuted} `
            + `executed, ${with_.testsSkipped} skipped, ${(with_.untestedAreas ?? []).length} `
            + `untested, ${with_.requestsBlocked} refused of ${with_.requestsIssued} issued. `
            + `Flag stored ${flagStored ? 'correctly' : 'WRONGLY'}`
          : `reads-only scan ${readsOnly?.scan?.status ?? readsOnly?.start?.status ?? 'did not start'}; `
            + `signed-in scan ${withSignIn?.scan?.status ?? withSignIn?.start?.status ?? 'did not start'}`,
        metrics: {
          executedWithout: without.testsExecuted ?? 0, executedWith: with_.testsExecuted ?? 0,
          skippedWithout: without.testsSkipped ?? 0, skippedWith: with_.testsSkipped ?? 0,
          refusedWithout, refusedWith: with_.requestsBlocked ?? 0
        },
        evidence: {
          'production.json': {
            note: 'The synthetic lab, declared a production environment. Nothing here reaches a '
              + 'real deployment; the classification is what the launcher and the guard read.',
            environment: {
              id: productionEnvironment.json?.id, kind: productionEnvironment.json?.kind,
              isProduction: productionEnvironment.json?.isProduction
            },
            authorizations: {
              withoutSignIn: {
                productionTestingAuthorized: grantedWithout?.json?.productionTestingAuthorized,
                productionSignInAuthorized: grantedWithout?.json?.productionSignInAuthorized
              },
              withSignIn: {
                productionTestingAuthorized: grantedWith?.json?.productionTestingAuthorized,
                productionSignInAuthorized: grantedWith?.json?.productionSignInAuthorized
              }
            },
            scans: {
              readsOnly: readsOnly?.scan ? {
                status: readsOnly.scan.status, testsExecuted: readsOnly.scan.testsExecuted,
                testsSkipped: readsOnly.scan.testsSkipped,
                requestsIssued: readsOnly.scan.requestsIssued,
                requestsBlocked: readsOnly.scan.requestsBlocked,
                untestedAreas: readsOnly.scan.untestedAreas ?? null
              } : { start: readsOnly?.start?.status, body: readsOnly?.start?.json },
              withSignIn: withSignIn?.scan ? {
                status: withSignIn.scan.status, testsExecuted: withSignIn.scan.testsExecuted,
                testsSkipped: withSignIn.scan.testsSkipped,
                requestsIssued: withSignIn.scan.requestsIssued,
                requestsBlocked: withSignIn.scan.requestsBlocked,
                untestedAreas: withSignIn.scan.untestedAreas ?? null
              } : { start: withSignIn?.start?.status, body: withSignIn?.start?.json }
            }
          }
        }
      };
    }
  }, context);

  await golden({
    id: 'SECW-017',
    objective: 'A schedule cannot be used to reach destructive security testing, and stops itself trying',
    preconditions: [
      'the authorized application, its scope widened to permit destructive testing',
      `this deployment looks for due schedules every ${Math.max(schedulingSweep, 30)} second(s)`
    ],
    input: 'An enabled security schedule against a scope that permits destructive requests',
    expected: 'Every scan it tries to start is refused for want of security:scan:destructive, and '
      + 'after three refusals the schedule disables itself with the reason attached. A schedule '
      + 'is a standing instruction and destructive testing may not rest on one: the sweep holds '
      + 'nobody\'s permissions, so the launcher\'s own check refuses it every time',
    evidence: ['escalation.json'],
    severity: 'critical',
    run: async () => {
      // The claim this suite could not make before. The abstention argued the escalation had no
      // path through the default role matrix, which is true of a *user* and beside the point for
      // a schedule: the sweep runs with no permissions at all, so the refusal is reachable and
      // worth asserting. A scope permitting destructive testing is the one a schedule must not
      // be able to spend.
      //
      // Asserted at the disabling rather than at the first refusal, because that is where the
      // behaviour is observable: a single refusal bumps a counter and writes its reason to the
      // log, and only the third attaches the reason to something an operator can read. It is
      // also the stronger promise — withdrawing authorization is meant to *stop* testing, and
      // this is where that actually happens.
      const before = await api(`/api/v1/security/scans?applicationId=${application.id}&take=100`);
      const known = new Set((before.json?.items ?? before.json ?? []).map(scan => scan.id));

      const widened = await api(`/api/v1/security/applications/${application.id}/scope`, {
        method: 'PUT', body: scopeBody({ allowDestructiveTesting: true })
      });

      let final = null;
      let schedule = null;
      try {
        schedule = await api('/api/v1/schedules', {
          method: 'POST',
          body: {
            projectId: project.id, name: 'Destructive scan every minute (must be refused)',
            cronExpression: '* * * * *', timeZone: 'UTC',
            kind: 'securityScan', applicationId: application.id
          }
        });

        // Three cron minutes, the sweep, and a margin.
        const deadline = Date.now() + (3 * 60_000) + (Math.max(schedulingSweep, 30) * 1000) + 120_000;
        while (Date.now() < deadline) {
          const now = await api(`/api/v1/schedules/${schedule.json.id}`);
          if (now.json?.isEnabled === false && now.json?.disabledReason) { final = now.json; break; }
          await sleep(5000);
        }
        if (final === null) final = (await api(`/api/v1/schedules/${schedule.json.id}`)).json;
      } finally {
        if (schedule?.ok && final?.isEnabled !== false) {
          await api(`/api/v1/schedules/${schedule.json.id}`, {
            method: 'PATCH', body: { isEnabled: false }
          });
        }
        // Narrowed again, so nothing after this runs under a destructive scope.
        await api(`/api/v1/security/applications/${application.id}/scope`, {
          method: 'PUT', body: scopeBody()
        });
      }

      // Nothing may have been queued. The refusal has to happen before a job exists: once one
      // carrying a destructive target is on a queue, the decision has already been made. A scan
      // summary carries no trigger, so this counts scans rather than attributing them — which
      // is the stronger test anyway, since no scan at all appeared for this application while
      // a destructive schedule fired three times.
      const after = await api(`/api/v1/security/scans?applicationId=${application.id}&take=100`);
      const started = (after.json?.items ?? after.json ?? []).filter(scan => !known.has(scan.id));

      const audit = await api('/api/v1/audit?take=200');
      const disabled = (audit.json?.entries ?? []).find(e =>
        e.action === 'scheduleDisabledAutomatically' && e.entityId === schedule.json?.id);

      const reason = String(final?.disabledReason ?? '');
      return {
        pass: final?.isEnabled === false
          && /destructive/i.test(reason)
          && /security:scan:destructive/i.test(reason)
          && started.length === 0
          && Boolean(disabled),
        detail: final?.isEnabled === false
          ? `disabled after ${final.consecutiveFailureCount} refusals, ${started.length} scan(s) `
            + `queued, audit ${disabled ? 'recorded' : 'MISSING'}: ${reason.slice(0, 140)}`
          : `still enabled after the wait (${final?.consecutiveFailureCount ?? 0} failures); the `
            + `scope was widened to ${widened.status === 200 ? 'permit' : 'FAIL TO PERMIT'} `
            + 'destructive testing',
        metrics: { failures: final?.consecutiveFailureCount ?? 0, scansQueued: started.length },
        evidence: {
          'escalation.json': {
            scopeWidened: widened.status,
            schedule: {
              id: final?.id, isEnabled: final?.isEnabled,
              consecutiveFailureCount: final?.consecutiveFailureCount,
              disabledReason: final?.disabledReason
            },
            scansTheScheduleStarted: started.map(scan => ({
              id: scan.id, reference: scan.reference, status: scan.status
            })),
            audit: disabled ? { action: disabled.action, summary: disabled.summary } : null
          }
        }
      };
    }
  }, context);
}
