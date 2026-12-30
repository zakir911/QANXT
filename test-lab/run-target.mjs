/**
 * Runs QA NXT end to end against any target in this lab, from a descriptor.
 *
 * Meridian Freight has its own driver because it is the big one and it grew a lot of
 * specific measurement. Everything learned there is in it, and none of it is reusable:
 * adding a target meant copying 400 lines and editing the names, which is how the lab
 * came to prove the engines against exactly one application.
 *
 * This is the generic path. A target is a directory with a `target.json` saying where it
 * is, how to sign in, what it is built out of, and what was planted in it. The driver
 * does what a team would: register it, discover it, design the deterministic form-level
 * suite, run it in a real browser, scan it, then join every failure and finding back to
 * the planted list.
 *
 * AI is off throughout, for the same reason as the freight driver: the claim worth
 * testing is the deterministic engine, and a hosted model makes a run unreproducible.
 *
 *   node run-target.mjs clinic-spa [permits-legacy ...] [--budget 240] [--parallelism 4] [--wait 30]
 *
 * Writes <target>/run-result.json per target and prints one table across all of them.
 */
import { readFile, writeFile } from 'node:fs/promises';
import {
  request, newTenant, createProject, registerApplication, runDiscovery,
  applicationModel, waitForRun
} from '../verification/golden-tests/platform.mjs';
// The join between a planted defect and what the product reported. Its own module because
// it has been wrong seven times and now has tests: see test-lab/scoring.mjs.
import { matches, firstPathIn, pathOf, routeFromName, scoreDefects } from './scoring.mjs';

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? fallback : argv[index + 1];
};
const targetKeys = argv.filter(a => !a.startsWith('--') && argv[argv.indexOf(a) - 1]?.startsWith('--') !== true);

/**
 * Whether this run is authorized to change the application it is testing.
 *
 * Off by default and separately. A link whose own words say it approves or deletes
 * something is not followed while mapping, and a scan will not issue a destructive
 * request, because a tool that alters the system it is measuring is worse than no tool.
 * The permits-legacy target plants a state-changing GET precisely to be refused that way,
 * and the refusal is reported as a gap naming what to turn on.
 *
 * This turns it on, so the gated capability can be measured rather than only described.
 * It belongs on a synthetic target on loopback and nowhere else.
 */
const DESTRUCTIVE = argv.includes('--destructive');
// The business domain the project is placed in (banking, logistics, ...), which adds the
// refusals a tester from that business checks. Unset: no domain, as before.
const DOMAIN = flag('domain', null);

const line = (text = '') => console.log(text);
const section = (title) => { line(); line('─'.repeat(78)); line(`  ${title}`); line('─'.repeat(78)); };


async function runOne(key) {
  const target = JSON.parse(await readFile(new URL(`./${key}/target.json`, import.meta.url), 'utf8'));
  const budget = Number(flag('budget', target.budgetSeconds ?? 240));
  const maxPages = Number(flag('max-pages', target.maxPages ?? 40));

  section(`${target.name}  (${key})`);
  line(`  built as: ${target.technology}`);
  line(`  domain:   ${target.domain}`);
  line(`  planted:  ${target.defects.length} defect(s)`);

  const result = {
    key, name: target.name, technology: target.technology, domain: target.domain,
    ranAt: new Date().toISOString(), planted: target.defects.length, stages: {}
  };

  // A target that keeps what earlier runs put into it is not the same target twice. The
  // clinic application accumulated appointments across three runs: its buttons went from 34
  // to 185, and a page-width check then reported 38,963px of sideways scroll, which was
  // leftover test data rather than anything about the application. Where a target offers a
  // reset, the run starts from the seeded state.
  if (target.resetUrl) {
    const reset = await fetch(target.resetUrl, { method: 'POST' }).then(r => r.status).catch(() => null);
    line(`  reset ${target.resetUrl} → ${reset ?? 'not reachable'}`);
  }

  const reachable = await fetch(target.healthUrl, {
    headers: target.auth.strategy === 'basicAuth'
      ? { authorization: `Basic ${Buffer.from(`${target.auth.username}:${target.auth.password}`).toString('base64')}` }
      : {}
  }).then(r => r.status).catch(() => null);
  if (reachable === null) {
    line(`\n  Not reachable at ${target.healthUrl}. Start it with: ${target.start}`);
    return { ...result, unreachable: true };
  }
  line(`  reachable: ${target.healthUrl} → ${reachable}`);

  // ---- register ------------------------------------------------------------
  const tenant = await newTenant(`Target-${key}`);
  const project = await createProject(tenant, target.name,
    { aiEnabled: false, aiProvider: 'local', healingPolicy: 'suggest', ...(DOMAIN ? { domain: DOMAIN } : {}) });
  const application = await registerApplication(tenant, project.id, {
    name: target.name, baseUrl: target.baseUrl,
    strategy: target.auth.strategy,
    loginUrl: target.auth.loginUrl,
    username: target.auth.username, password: target.auth.password,
    bearerToken: target.auth.bearerToken,
    maxPages,
    // The identities the ground truth declares, minus the one the crawl signs in as. These
    // let discovery reach a screen only another role is offered — on the registry the
    // grade-override screen is in a registrar's navigation and absent from a lecturer's.
    additionalIdentities: (target.identities ?? [])
      .filter(identity => identity.username && identity.username !== target.auth.username)
      .map(identity => ({
        label: identity.label ?? identity.username,
        username: identity.username,
        password: identity.password,
        // The role is what makes one account's navigation differ from another's, so it
        // decides which accounts get mapped when there are more than the bound allows.
        role: identity.role
      }))
  });
  // Business rules the target's owner states, if the target ships a file of them. These carry
  // the one input no amount of crawling derives: what the application is supposed to work out.
  let businessRules = null;
  try {
    businessRules = await readFile(new URL(`./${key}/business-rules.txt`, import.meta.url), 'utf8');
    const stated = (businessRules.match(/^\s*rule\s+\S+\s*$/gim) ?? []).length;
    line(`  business rules: ${stated} stated in ${key}/business-rules.txt`);
  } catch {
    line('  business rules: none stated (no business-rules.txt)');
  }

  await request(`/api/v1/applications/${application.id}`, {
    token: tenant.token, method: 'PATCH',
    body: {
      ...(businessRules === null ? {} : { businessRules }),
      // The owner's route list: screens the application serves that nothing links to. Discovery
      // starts from these as well as from the base URL, exactly as the setting does for a user.
      ...(Array.isArray(target.routes) && target.routes.length > 0
        ? { seedUrls: target.routes.map(route => new URL(route, target.baseUrl).toString()).join('\n') } : {}),
      maxPages, maxCrawlDepth: 6, explorationTimeoutSeconds: budget,
      maxActions: Number(flag('max-actions', 1500)),
      respectRobotsTxt: false, useSitemap: false,
      // `allowStateChangingClicks` on its own is close to inert for a button, and that cost a
      // measurement. The crawl's click decision refuses a control that is not navigation while
      // the mode is `navigation`, and it checks that *after* the state-changing flag — so the
      // flag overrides the mode for a form submit and not for anything else. clinic-spa's
      // cancel control is a plain button, and a run with state-changing clicks authorised
      // logged "skipped 1 control(s)" with no reason, because that refusal is not one of the
      // two the crawl logs. Authorising interaction has to mean the crawl is allowed to
      // interact, so the two travel together here.
      ...(DESTRUCTIVE
        ? { interactionMode: 'interactive', allowStateChangingClicks: true }
        : { interactionMode: 'navigation' }),
      // How this application signs in, where the page alone cannot say: the endpoint that
      // issues a token, the field it comes back in, and the header it goes out in. The
      // same slot carries a form login's selectors.
      ...(target.auth.loginFlow ? { loginFlowJson: JSON.stringify(target.auth.loginFlow) } : {})
    }
  });
  // What the target's owner would type into the knowledge box, if the target ships it: API
  // addresses no screen calls, a valid value for a market-specific field, the button that saves.
  // Sent exactly as a person would save it, so a line the product refuses fails the run here.
  try {
    const knowledge = await readFile(new URL(`./${key}/knowledge.txt`, import.meta.url), 'utf8');
    const profile = (await request(`/api/v1/applications/${application.id}/testing-profile`, { token: tenant.token })).json ?? {};
    const saved = await request(`/api/v1/applications/${application.id}/testing-profile`, {
      token: tenant.token, method: 'PUT', body: { ...profile, knowledge }
    });
    if (!saved.ok) throw new Error(`the knowledge box refused ${key}/knowledge.txt (${saved.status}): ${saved.text}`);
    const facts = knowledge.split('\n').filter(l => l.trim() && !l.trim().startsWith('#')).length;
    line(`  knowledge: ${facts} fact(s) stated in ${key}/knowledge.txt`);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }

  line(`  application ${application.id}, auth ${target.auth.strategy}, budget ${budget}s`
    + `${DESTRUCTIVE ? ', state-changing interaction and destructive checks AUTHORIZED' : ''}`);
  result.stages.application = { id: application.id, authStrategy: target.auth.strategy, budget, maxPages };

  // ---- discovery -----------------------------------------------------------
  const discoveryStarted = Date.now();
  const discovery = await runDiscovery(tenant, application.id, {
    maxPages, maxDepth: 6, timeoutSeconds: budget, timeoutMs: (budget + 180) * 1000
  });
  const model = await applicationModel(tenant, application.id);
  const pages = model.pages ?? [];
  const elements = model.elements ?? [];
  const byKind = {};
  for (const element of elements) byKind[element.kind] = (byKind[element.kind] ?? 0) + 1;
  line(`\n  discovery ${discovery.status} in ${Math.round((Date.now() - discoveryStarted) / 1000)}s: `
    + `${pages.length} page(s), ${elements.length} element(s), ${(model.endpoints ?? []).length} endpoint(s)`);
  line(`  element kinds: ${Object.entries(byKind).sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k} ${n}`).join(', ') || '(none)'}`);
  const paths = [...new Set(pages.map(p => {
    try { return new URL(p.url ?? p.normalizedUrl).pathname; } catch { return p.route ?? ''; }
  }))].filter(Boolean).sort();
  line(`  paths: ${paths.join(' ') || '(none)'}`);

  // Which addresses the ground truth names, and whether anything reached them.
  //
  // A route nothing reached is either a gap in the product or a fixture that does not do what
  // its own ground truth says, and the two are indistinguishable from the detection count
  // alone. clinic-spa cost that distinction: CS_D04 names
  // /api/appointments/:id/cancel, the server implemented it, and no line of client code ever
  // called it, so the application never issued the request discovery would have had to see.
  // The defect read as undetected for three runs and two written explanations before anyone
  // asked whether the application did the thing.
  //
  // Advisory, deliberately. This cannot tell the two cases apart either — it can only say
  // which routes to go and look at, which is the question that was never asked.
  const reached = new Set([
    ...paths,
    ...(model.endpoints ?? []).map(e => {
      try { return new URL(e.urlTemplate ?? e.sampleUrl ?? '').pathname; } catch { return e.urlTemplate ?? ''; }
    })
  ].filter(Boolean));

  /** A ground-truth route matches when something reached it, allowing for :id style holes. */
  const wasReached = (route) => {
    if (reached.has(route)) return true;
    const pattern = new RegExp('^' + route.split('/')
      .map(part => (part.startsWith(':') || /^\{.+\}$/.test(part) ? '[^/]+' : part
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      .join('/') + '$');
    return [...reached].some(seen => pattern.test(seen));
  };

  const unreachedRoutes = [...new Set(target.defects.flatMap(d => d.routes ?? []))]
    .filter(route => !wasReached(route))
    .sort();
  if (unreachedRoutes.length) {
    line(`  ground truth names ${unreachedRoutes.length} route(s) nothing reached: `
      + `${unreachedRoutes.join(', ')}`);
    line('    either a gap in discovery or a fixture that does not exercise its own route — '
      + 'worth checking which before reading the detection count');
  }

  result.stages.discovery = {
    status: discovery.status, pages: pages.length, elements: elements.length,
    endpoints: (model.endpoints ?? []).length, byKind, paths,
    groundTruthRoutesNothingReached: unreachedRoutes,
    message: discovery.message ?? discovery.summary ?? null
  };

  // ---- forms the extractor captured ---------------------------------------
  const forms = await request(`/api/v1/applications/${application.id}/forms`, { token: tenant.token });
  const formList = forms.json?.items ?? forms.json ?? [];
  line(`  forms: ${formList.length}`
    + (formList.length ? ` (${formList.map(f => f.route ?? f.name).join(', ')})` : ''));
  result.stages.forms = {
    count: formList.length,
    list: formList.map(f => ({ id: f.id, route: f.route, name: f.name, fields: f.fieldCount ?? f.fields?.length ?? 0 }))
  };

  if (pages.length === 0) {
    line('\n  Discovery mapped nothing, so everything downstream would report zero from an');
    line('  empty model rather than from the application. The run stops here.');
    await writeFile(new URL(`./${key}/run-result.json`, import.meta.url), JSON.stringify(result, null, 2) + '\n');
    return result;
  }

  // ---- design the deterministic suite --------------------------------------
  const designed = await request(`/api/v1/applications/${application.id}/form-tests/generate`, {
    token: tenant.token, method: 'POST', body: { suiteName: `${target.name} — form level` }
  });
  if (!designed.ok) {
    line(`\n  form-test design REFUSED ${designed.status}: ${designed.text.slice(0, 200)}`);
    result.stages.design = { ok: false, status: designed.status, body: designed.text.slice(0, 400) };
  } else {
    const design = designed.json ?? {};
    line(`\n  designed ${design.testsCreated ?? 0} test(s) from ${design.forms ?? 0} form(s); `
      + `${design.gaps ?? 0} gap(s), ${design.humanTasks ?? 0} human task(s), `
      + `${design.findings ?? 0} structural finding(s); usedAi=${design.usedAi === true}`);
    result.stages.design = design;
  }

  // ---- authorize and run a security scan -----------------------------------
  //
  // `includeSecurity: true` on the run is not enough on its own, and the first pass of this
  // driver reported "0 security finding(s)" on both targets because of it. The scan refuses
  // every check against an application whose scope has not been authorized, and every
  // authorization check reports inconclusive without two identities to compare. Both are
  // the scanner behaving correctly; a driver that does not supply them is measuring nothing.
  //
  // Active testing is granted because these are synthetic applications on loopback holding
  // no real data, built for this exercise. Destructive testing stays off: it is a separate
  // decision and nothing here needs it.
  const host = new URL(target.baseUrl).hostname;
  const scope = await request(`/api/v1/security/applications/${application.id}/scope`, {
    token: tenant.token, method: 'PUT',
    body: {
      enabled: true, allowedDomains: host, allowedApiDomains: host,
      allowActiveTesting: true, allowDestructiveTesting: DESTRUCTIVE,
      authorizationNote: `Synthetic ${target.domain} application on loopback, built for this `
        + `exercise and authorized for active security testing, ${DESTRUCTIVE
          ? 'including destructive checks: this run may change the application'
          : 'excluding destructive checks'}. `
        + 'No real system and no real data is involved.'
    }
  });
  line(`  security scope ${scope.status}${scope.ok ? '' : ` — ${scope.text.slice(0, 160)}`}`);

  const scanStarted = await request('/api/v1/security/scans/start', {
    token: tenant.token, method: 'POST',
    body: { applicationId: application.id, profile: 'standard', identities: target.identities ?? [] }
  });
  let scan = null;
  if (!scanStarted.ok) {
    line(`  scan REFUSED ${scanStarted.status}: ${scanStarted.text.slice(0, 200)}`);
    result.stages.scan = { ok: false, status: scanStarted.status, body: scanStarted.text.slice(0, 400) };
  } else {
    const scanId = scanStarted.json?.securityScanId ?? scanStarted.json?.id;
    line(`  scan ${scanId}: ${scanStarted.json?.targets ?? '?'} target(s), `
      + `${scanStarted.json?.checksToRun ?? '?'} of ${scanStarted.json?.checksConfigured ?? '?'} check(s) to run`);
    const deadline = Date.now() + 15 * 60 * 1000;
    while (Date.now() < deadline) {
      const read = await request(`/api/v1/security/scans/${scanId}`, { token: tenant.token });
      scan = read.json ?? null;
      const status = String(scan?.status ?? '').toLowerCase();
      if (['completed', 'failed', 'abandoned', 'cancelled'].includes(status)) break;
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
    // Read by the names the API actually returns. This asked for `requestsSent` and
    // `checksRun`, which are not fields: every run this driver has ever printed said
    // "? request(s)" and recorded checksRun as null, while the API was returning
    // requestsIssued, checksExecuted and checksConfigured all along. The numbers that say
    // how much of a scan was real were the ones being dropped.
    const untested = scan?.untestedAreas ?? scan?.untestedReasons ?? scan?.untested ?? null;
    const executed = scan?.checksExecuted ?? null;
    const configured = scan?.checksConfigured ?? null;
    const requests = scan?.requestsIssued ?? scan?.requestsSent ?? null;
    line(`  scan ${scan?.status ?? 'unknown'}: ${requests ?? '?'} request(s), `
      + `${(scan?.findings ?? []).length} finding(s)`
      + (executed && configured ? `, ${executed.length} of ${configured.length} check(s) executed` : '')
      + (untested ? `, ${Array.isArray(untested) ? untested.length : Object.keys(untested).length} untested reason(s)` : ''));

    // And the checks that did not execute are named, because that list is the difference
    // between "this application is clean" and "most of it was never examined".
    if (executed && configured) {
      const missing = configured.filter(c => !executed.includes(c));
      if (missing.length) line(`    did not execute: ${missing.join(', ')}`);
    }

    result.stages.scan = {
      ok: true, id: scanId, status: scan?.status ?? null,
      requestsIssued: requests,
      requestsBlocked: scan?.requestsBlocked ?? null,
      checksExecuted: executed,
      checksConfigured: configured,
      checksNotExecuted: executed && configured ? configured.filter(c => !executed.includes(c)) : null,
      untested
    };
  }

  // ---- run it --------------------------------------------------------------
  const started = await request(`/api/v1/applications/${application.id}/runs`, {
    timeoutMs: 5 * 60 * 1000,
    token: tenant.token, method: 'POST',
    body: {
      mode: 'all', name: `${target.name} — all`, browser: 'chromium', headless: true,
      // The scan above is the security measurement, with an authorized scope and
      // identities; asking the run to scan again would only scan a second time without them.
      includeSecurity: false,
      parallelism: Number(flag('parallelism', 4))
    }
  });
  if (!started.ok) {
    line(`  run REFUSED ${started.status}: ${started.text.slice(0, 200)}`);
    result.stages.run = { ok: false, status: started.status, body: started.text.slice(0, 400) };
    await writeFile(new URL(`./${key}/run-result.json`, import.meta.url), JSON.stringify(result, null, 2) + '\n');
    return result;
  }
  const runId = started.json?.testRunId ?? started.json?.runId ?? started.json?.id;
  line(`  run ${runId} with ${started.json?.selected ?? started.json?.testCaseCount ?? '?'} test(s)`);
  // --wait: minutes to wait for the run. A run that outlasts it is scored as it stands and its
  // status says "running"; the bank's 2,426 tests need about forty minutes on one worker.
  const finished = await waitForRun(tenant, runId, Number(flag('wait', 30)) * 60 * 1000);
  const executions = await request(`/api/v1/testruns/${runId}/executions?pageSize=2000`,
    { token: tenant.token });
  const rows = executions.json?.items ?? executions.json ?? [];
  const screens = result.stages.forms.list ?? [];
  const byStatus = {};
  for (const row of rows) {
    const status = String(row.status).toLowerCase();
    byStatus[status] = (byStatus[status] ?? 0) + 1;
  }
  const failures = rows.filter(r => String(r.status).toLowerCase() === 'failed');
  line(`  ${finished.status}: ${rows.length} execution(s) — `
    + Object.entries(byStatus).map(([s, n]) => `${s} ${n}`).join(', '));
  result.stages.run = {
    ok: true, runId, status: finished.status, executions: rows.length, byStatus,
    failures: failures.map(f => ({
      name: f.testCaseName ?? f.name,
      route: routeFromName(f.testCaseName ?? f.name, screens),
      // The executions API calls this errorMessage. Reading failureMessage gave every
      // failure an empty message and left the join nothing to read.
      message: (f.errorMessage ?? f.failureMessage ?? f.message ?? '').slice(0, 400)
    }))
  };

  // A run of a long journey outlasts the access token: a twelve-page application took over an
  // hour, every read below answered 401, and the run was scored 0 of 6 with four of the six
  // plainly in its failures. The token is renewed here, after the wait, and a renewal that
  // fails stops the run rather than scoring a measurement that never happened.
  if (tenant.refreshToken) {
    const renewed = await request('/api/v1/auth/refresh', { method: 'POST', body: { refreshToken: tenant.refreshToken } });
    if (!renewed.ok) throw new Error(`could not renew the access token before reading the results: ${renewed.status}`);
    tenant.token = renewed.json.accessToken;
    tenant.refreshToken = renewed.json.refreshToken;
  }

  // ---- what the engine concluded ------------------------------------------
  // The routes, which cost a round of measurement each time they were guessed: defects are
  // project-scoped and narrowed by application, structural findings hang off the
  // application, and security findings live under the security controller.
  const defects = await request(
    `/api/v1/defects?projectId=${project.id}&applicationId=${application.id}`, { token: tenant.token });
  const defectList = defects.json?.items ?? defects.json ?? [];
  const findings = await request(
    `/api/v1/applications/${application.id}/form-findings`, { token: tenant.token });
  const findingList = findings.json?.items ?? findings.json ?? [];
  const security = await request(
    `/api/v1/security/findings?applicationId=${application.id}`, { token: tenant.token });
  const securityList = security.json?.items ?? security.json ?? [];
  // Coverage, for the gaps. A gap is not a detection and is never counted as one, but it is
  // not a miss either: it is the product saying it saw something and could not judge it,
  // which for a state-changing GET link is the honest answer and the useful one.
  const coverage = await request(
    `/api/v1/applications/${application.id}/coverage`, { token: tenant.token });
  const gapList = coverage.json?.gaps ?? [];
  const unread = [['defects', defects], ['form findings', findings],
                  ['security findings', security], ['coverage', coverage]].filter(([, r]) => !r.ok);
  for (const [label, response] of unread) {
    line(`  (${label} could not be read: ${response.status} ${response.text.slice(0, 120)})`);
  }
  // A result that could not be read is not a result: scoring it reads every planted defect as
  // missed. Stop before a run-result.json can be written over a valid one.
  if (unread.length > 0) throw new Error('the results could not be read, so this run is not scored');
  line(`  concluded: ${defectList.length} defect(s), ${findingList.length} structural finding(s), `
    + `${securityList.length} security finding(s)`);
  result.stages.conclusions = {
    // A defect carries the form it was correlated to, which is the route it is about.
    // Reading a `route` field it does not have left every defect routeless, and the two
    // reflected-input defects the engine had correctly raised as critical went uncredited.
    defects: defectList.map(d => ({
      severity: d.severity,
      route: screens.find(f => f.id === d.applicationFormId)?.route
        ?? routeFromName(d.title, screens),
      message: (d.title ?? d.summary ?? d.message ?? '').slice(0, 300)
    })),
    structural: findingList.map(f => ({ code: f.code, severity: f.severity, route: f.route ?? null,
      message: (f.message ?? '').slice(0, 300) })),
    // A security finding names its endpoint and the parameter it was found on; the route
    // is the endpoint's path.
    security: securityList.map(s => ({
      severity: s.severity,
      checkId: s.category ?? s.checkId ?? s.code,
      route: pathOf(s.endpoint),
      parameter: s.parameter ?? null,
      message: [s.title, s.parameter ? `parameter "${s.parameter}"` : null, s.cwe]
        .filter(Boolean).join(' — ').slice(0, 300)
    })),
    gaps: gapList.map(g => ({
      category: g.category, status: g.status,
      // A gap names what is missing in prose, and a gap about a route carries the path in
      // that prose rather than in a field of its own.
      route: firstPathIn(g.missing) ?? firstPathIn(g.reason) ?? routeFromName(g.formName, screens),
      message: [g.missing, g.reason].filter(Boolean).join(' — ').slice(0, 400)
    }))
  };

  // ---- join back to what was planted --------------------------------------
  const evidence = [
    ...result.stages.run.failures.map(f => ({ ...f, kind: 'test failure' })),
    ...result.stages.conclusions.defects.map(d => ({ ...d, kind: 'defect' })),
    ...result.stages.conclusions.structural.map(f => ({ ...f, kind: 'structural finding' })),
    ...result.stages.conclusions.security.map(s => ({ ...s, kind: 'security finding' }))
  ];
  // Gaps are matched separately and never mixed in with evidence, so a gap can never be
  // read as a detection by accident.
  const gapEvidence = result.stages.conclusions.gaps.map(g => ({ ...g, kind: 'coverage gap' }));
  const verdicts = scoreDefects(target.defects, evidence, gapEvidence);

  result.detection = {
    planted: verdicts.length,
    detected: verdicts.filter(v => v.detected).length,
    contested: verdicts.filter(v => v.contestedWith).length,
    surfacedAsGap: verdicts.filter(v => !v.detected && v.surfacedAsGap).length,
    weakOnly: verdicts.filter(v => v.weakOnly).length,
    verdicts
  };

  line();
  for (const v of verdicts) {
    const mark = v.detected ? 'FOUND  ' : v.contestedWith ? 'shared?' : v.surfacedAsGap ? 'gap    ' : v.weakOnly ? 'weak?  ' : 'missed ';
    line(`  ${mark} ${v.id}  ${v.class.padEnd(14)} ${v.statement}`);
    if (v.detected && v.evidence) {
      line(`           via ${v.evidence.kind} (${v.evidence.strength}): ${v.evidence.message || '(no message)'}`);
    } else if (v.contestedWith) {
      line(`           one finding, also claimed by ${v.contestedWith.join(' and ')}, so neither `
        + `is counted: ${v.evidence?.message || '(no message)'}`);
    } else if (v.surfacedAsGap) {
      line(`           surfaced as a gap, not tested: ${v.gap}`);
    } else if (v.evidence) {
      line(`           nearest evidence (${v.evidence.strength}): ${v.evidence.message || '(no message)'}`);
    }
  }
  line(`\n  ${result.detection.detected}/${verdicts.length} planted defect(s) detected on evidence`
    + (result.detection.surfacedAsGap
      ? `, ${result.detection.surfacedAsGap} surfaced as a gap rather than tested` : '')
    + (result.detection.contested
      ? `, ${result.detection.contested} resting on evidence another defect also claims` : '')
    + (result.detection.weakOnly
      ? `, ${result.detection.weakOnly} matched partially and are not counted` : ''));

  await writeFile(new URL(`./${key}/run-result.json`, import.meta.url), JSON.stringify(result, null, 2) + '\n');
  return result;
}

const keys = targetKeys.length ? targetKeys : ['clinic-spa', 'permits-legacy'];
const results = [];
for (const key of keys) {
  try {
    results.push(await runOne(key));
  } catch (error) {
    line(`\n  ${key} FAILED: ${error.message}`);
    results.push({ key, error: String(error.message).slice(0, 400) });
  }
}

section('Across every target');
line(`  ${'target'.padEnd(16)} ${'pages'.padStart(6)} ${'forms'.padStart(6)} ${'tests'.padStart(6)} `
  + `${'failed'.padStart(7)} ${'found'.padStart(6)}`);
for (const r of results) {
  if (r.error || r.unreachable) { line(`  ${r.key.padEnd(16)} ${(r.error ? 'error' : 'unreachable').padStart(6)}`); continue; }
  line(`  ${r.key.padEnd(16)} ${String(r.stages.discovery?.pages ?? 0).padStart(6)} `
    + `${String(r.stages.forms?.count ?? 0).padStart(6)} `
    + `${String(r.stages.run?.executions ?? 0).padStart(6)} `
    + `${String(r.stages.run?.byStatus?.failed ?? 0).padStart(7)} `
    + `${String(`${r.detection?.detected ?? 0}/${r.planted}`).padStart(6)}`);
}
await writeFile(new URL('./multi-target-result.json', import.meta.url),
  JSON.stringify({ ranAt: new Date().toISOString(), results }, null, 2) + '\n');
line(`\n  written: test-lab/multi-target-result.json`);
