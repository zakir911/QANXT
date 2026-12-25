import type { SecurityIdentity, SecurityScanJob, SecurityTarget } from '@qa-nxt/shared-types';
import { alsoSeenAt, collapseFindings, type CollapsedFinding } from './collapse-findings.js';
import { controlsTheSurfaceDoesNotHold, declaredControlsIn, unseenControlGap }
  from './controls-other-identities-see.js';
import {
  SEVERITY_ORDER, CONFIDENCE_ORDER, SECURITY_RISK, SecurityScanner, at, authHeaders, isSignedIn,
  api, auth, authz, consistency, dnsRecords, inbox, injection, limits, logic, oauth, passive, pollution, review, scripts, request, transport, variants, websocket, xss
} from '@qa-nxt/security-engine';
import type { CheckResult, SecurityFinding, SecurityScanner as Scanner } from '@qa-nxt/security-engine';
import { checkBrowserStorage } from './browser-storage.js';
import { readFileSync } from 'node:fs';

type ServerAdvisory = { component: string; from: string; to: string; id: string; summary: string };
type ScriptEntry = { page: string; script: string; sha256: string };
const listsRead = new Map<string, unknown[]>();

/**
 * A list the operator keeps in a JSON file, read once per path. Entries missing a field are
 * dropped and counted in the log; an unreadable file is reported and treated as empty. A bad file
 * must neither stop the scan nor pass for an empty one silently.
 */
function readOperatorList<T>(path: string | undefined, keys: string[], what: string): T[] {
  if (!path) return [];
  if (listsRead.has(path)) return listsRead.get(path) as T[];
  let list: T[] = [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    const ok = (a: any) => a && keys.every(k => typeof a[k] === 'string');
    list = Array.isArray(parsed) ? (parsed.filter(ok) as T[]) : [];
    if (!Array.isArray(parsed) || list.length !== parsed.length) {
      console.warn(`[security] ${path}: ${Array.isArray(parsed) ? parsed.length - list.length : 'all'} ${what} were not in the expected shape and were ignored.`);
    }
  } catch (error) {
    console.warn(`[security] The ${what} file ${path} could not be read (${(error as Error).message}); it is treated as empty.`);
  }
  listsRead.set(path, list);
  return list;
}

/** The operator's own advisories for server components (QANXT_SERVER_ADVISORIES), engine shape. */
export function operatorAdvisories(path = process.env.QANXT_SERVER_ADVISORIES): ServerAdvisory[] {
  return readOperatorList<ServerAdvisory>(path, ['component', 'from', 'to', 'id', 'summary'], 'advisories')
    .map(a => ({ ...a, component: a.component.toLowerCase() }));
}

/**
 * The approved script inventory (QANXT_SCRIPT_INVENTORY), recorded with
 * packages/security-engine/bin/record-script-inventory.mjs and reviewed. Null when none is
 * configured, which the check reports as not asked rather than as clean.
 */
/**
 * The test mailbox the application's email goes to (Mailpit or MailHog), from QANXT_INBOX_URL.
 * Null when unset: the checks that read email then say so rather than guessing.
 */
export function operatorInbox(address = process.env.QANXT_INBOX_URL) {
  return address && /^https?:\/\//i.test(address) ? inbox.mailCatcher(address) : null;
}

export function operatorScriptInventory(path = process.env.QANXT_SCRIPT_INVENTORY): ScriptEntry[] | null {
  return path ? readOperatorList<ScriptEntry>(path, ['page', 'script', 'sha256'], 'script inventory entries') : null;
}
import { ControlPlaneClient } from '../api/control-plane-client.js';
import type { WorkerConfig } from '../config.js';
import type { BrowserContext } from 'playwright';
import type { BrowserPool } from '../browser/browser-pool.js';
import { checkDomXssInBrowser } from './dom-xss.js';
import { issuableAddress } from './issuable-address.js';
import { probeOrder } from './probe-order.js';
import { identifierFromSample, ownerByWitness, referencesOf } from './discovered-resource.js';
import { stateChangingScanner } from './state-changing-floor.js';
import type { Logger } from '../util/logger.js';
import { plural } from '../util/plural.js';

/**
 * Running a security scan.
 *
 * The engine is shared with the golden suites — same files, one copy — so what runs here is
 * the program the verification measured. A worker with its own copy of the checks would make
 * the whole verification suite a statement about a different piece of software.
 *
 * Three things this handler does that are worth knowing before reading it:
 *
 *   It never decides what it is allowed to do. The scope arrives in the job, already written
 *   by a person and already checked by the control plane. The worker cannot widen it, cannot
 *   look one up, and the guard inside `SecurityScanner.request` refuses anything outside it.
 *
 *   It reports what it did not run. A check that was refused, threw, or found nothing to
 *   point at is recorded and does not appear in `checksExecuted` — so the gate divides a
 *   truthful numerator by a truthful denominator and a partial scan cannot come back green.
 *
 *   A check that throws does not fail the scan. It is recorded as not executed and the rest
 *   continue. One broken check aborting a scan would turn a small defect into no coverage at
 *   all, and the report would show a scan that "ran" and found nothing.
 */

type CheckRunner = (scanner: Scanner, target: SecurityTarget, context: ScanContext) => Promise<CheckResult>;

/**
 * What to send against this target: the body the application declares it accepts, the content
 * type it declares, and where its anti-forgery token goes.
 *
 * The write checks were sending `body: {}`. A form endpoint that validates its fields refuses
 * an empty request, a server-rendered application refuses by redirecting back to the form, and
 * the check correctly reads that as "the endpoint did not accept the request" and reaches no
 * verdict. On a 137-screen freight application that was 37 endpoints with no verdict from
 * either the anti-forgery or the origin check, one of them a planted missing-token defect that
 * the endpoint hands over the moment the request carries the two fields its form declares.
 *
 * A malformed sample is treated as no sample rather than thrown: the surface is built
 * elsewhere, and a check that cannot read it should still run with what it has and say so.
 */
export const requestShapeOf = (target: SecurityTarget): {
  body: Record<string, unknown>;
  contentType: string;
  tokenField: string | null;
} => {
  const contentType = target.requestContentType?.trim() || 'application/json';
  const tokenField = target.requestTokenField?.trim() || null;
  if (!target.requestSample) return { body: {}, contentType, tokenField };
  try {
    const parsed = JSON.parse(target.requestSample);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { body: {}, contentType, tokenField };
    }
    return { body: parsed as Record<string, unknown>, contentType, tokenField };
  } catch {
    return { body: {}, contentType, tokenField };
  }
};

export interface ScanContext {
  baseUrl: string;
  /** How long the owner says a session lasts, from the business rules; null when unstated. */
  sessionLimits?: { idleSeconds?: number | null; absoluteSeconds?: number | null } | null;
  requestLimitBytes?: number | null;
  /** Socket messages the owner restricts to one role. */
  socketRules?: Array<{ path: string; message: string; role: string }>;
  /** Pages discovery reached only as another account, by that account's label. */
  pagesReachedAs?: Map<string, string[]>;
  identities: Map<string, SignedInIdentity>;
  /**
   * Every account name the owner configured, whether or not it signed in. A check that tries
   * passwords nobody chose must never try one of these: its password is known, and its lockout
   * counter belongs to the owner. The signed-in map alone would miss an account whose sign-in
   * failed this run.
   */
  configuredUsernames?: string[];
  logger: Logger;
  /**
   * Addresses the surface says need a session, for a check that needs a witness.
   *
   * `auth.session-logout` had `/api/session` written into it as both the thing to probe and
   * the thing to sign out through. On an application with neither, the probe answered 404 and
   * the check reported "The session did not authenticate even before sign-out" — which reads
   * as a broken session and meant the address was a guess. Discovery already recorded which
   * addresses require authentication; the scan simply was not passing them on.
   */
  authenticatedAddresses: string[];
  /**
   * Every page the surface says needs a session, uncapped: the screens a stored value may be
   * rendered on. `authenticatedAddresses` is capped at eight for the checks that probe each one
   * signed out; a stored-XSS read-back that only saw those eight missed the statement page.
   */
  authenticatedPages?: string[];
  /**
   * Every address the surface mapped, and the API ones among them. A probe for an address the
   * pages never linked to (an older API version, a second sign-in) is only "undeclared" against
   * what the crawl did reach, and an older version is only asked of a versioned address seen.
   */
  mappedPaths?: string[];
  endpointPaths?: string[];
  /**
   * A browser, for the one check that needs one.
   *
   * Null when the worker could not start one. A check needing it then reports inconclusive
   * rather than clean, so a browser that failed to launch costs coverage and never looks like
   * a page that was examined and found safe.
   */
  browser: BrowserContext | null;
}

/**
 * The screens a stored value may be rendered on, for a stored-XSS read-back.
 *
 * A value is rarely shown where it was written: a payment's reference is typed on the payment
 * form and shown on the statement. The surface's addresses that need a session are the screens
 * a signed-in user reads, so they are the candidates — less any that would end the session
 * being used (a sign-out read by GET signs the scan out) and any template address, which names
 * no screen. Screens that list records come first, because that is where stored values land.
 */
export function readBackScreens(addresses: readonly string[], limit = 15): string[] {
  const listing = /statement|transaction|history|activity|ledger|record|comment|message|note|log\b|audit|order|payment|payee/i;
  const usable = [...new Set(addresses)]
    .map(address => { try { return new URL(address, 'http://x').pathname; } catch { return ''; } })
    .filter(path => path !== '' && !path.includes('{') && !path.includes('%7B')
      && !/sign-?out|log-?out|log-?off|sign-?off/i.test(path));
  const unique = [...new Set(usable)];
  return [...unique.filter(path => listing.test(path)), ...unique.filter(path => !listing.test(path))]
    .slice(0, limit);
}

export interface SignedInIdentity extends SecurityIdentity {
  /**
   * The headers that make a request act as this identity.
   *
   * A cookie is one case of that, not the shape of the idea. The engine learned this and
   * the worker did not: it discarded any session that came back without a Set-Cookie and
   * passed only `{ cookie }` to every check, so an application authenticating with HTTP
   * Basic or a bearer token produced no identity at all. A scan of a Basic-protected permit
   * register reported every authorization check "an owning identity is needed" with the
   * credentials sitting in its own configuration.
   */
  headers: Record<string, string>;
  /** Every reference the identity was declared to own; resourceId is the first. */
  references?: string[];
  cookie: string | null;
  csrf: string | null;
}

/**
 * What a check needs to act as somebody: the headers, and who it is.
 *
 * Exported, with `signInIdentities`, because this pair is where the identity model is
 * actually applied and nothing could reach it from a test. The engine's own identity rules
 * were covered; the two lines here that discarded every non-cookie session were not, so a
 * whole class of application — HTTP Basic, bearer tokens — produced no identity and every
 * authorization check reported inconclusive.
 */
/** Pages discovery reached only as another account, grouped by that account's label. */
export function pagesByAccount(targets: ReadonlyArray<{ kind: string; identifier: string; reachedAs?: string | null }>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const t of targets) {
    if (t.kind !== 'page' || !t.reachedAs) continue;
    const key = t.reachedAs.trim().toLowerCase();
    if (!out.has(key)) out.set(key, []);
    if (!out.get(key)!.includes(t.identifier)) out.get(key)!.push(t.identifier);
  }
  return out;
}

/**
 * Who reads a stored value on the screens only they reach (SEC-003): each signed-in account
 * other than the writer that discovery recorded as reaching pages, matched by label, or by
 * username where discovery wrote the account as "label (username)".
 */
export function readersOf(context: Pick<ScanContext, 'identities' | 'pagesReachedAs'>, writer?: SignedInIdentity) {
  const readers: Array<{ actor: ReturnType<typeof asActor>; paths: string[] }> = [];
  for (const [account, paths] of context.pagesReachedAs ?? new Map<string, string[]>()) {
    const who = [...context.identities.values()].find(i => i !== writer
      && (i.label.toLowerCase() === account || (!!i.username && account.includes(`(${i.username.toLowerCase()})`))));
    if (who) readers.push({ actor: asActor(who), paths });
  }
  return readers;
}

export const asActor = (identity: SignedInIdentity) =>
  // The anti-forgery token travels with the identity, because a check that sends this
  // identity's state-changing request has to send it the way this identity's own page would:
  // an application that reads the token from the body refuses a request without it, and the
  // check would read its own omission as the application refusing the write.
  //
  // The username travels too, and the password never does. Discovery labels the account it
  // crawled as itself "the primary account (m.adebayo)", and the extra accounts by their
  // configured labels, so the only thing common to an identity and the primary account's
  // reading is the username. Without it `authz.vertical` could never place a privileged
  // primary account on the side of a control-drawn reading it was shown on, and fell back to
  // fetching a client-rendered shell that is identical for every account (defect 236).
  // The tenant is named in the label, so a cross-tenant finding says which line was crossed.
  ({ headers: identity.headers, cookie: identity.cookie,
     label: identity.tenant ? `${identity.label} (tenant ${identity.tenant})` : identity.label,
     username: identity.username, csrf: identity.csrf });

/**
 * How an identity proves who it is, read from the headers it actually carries.
 *
 * Used to say why a cross-site request cannot be forged against it. Reading the scheme off
 * the headers rather than the target's configuration keeps the sentence true: it describes
 * what the scan is holding, not what the target declared.
 */
export const authenticationScheme = (identity: { headers?: Record<string, string> }) => {
  const headers = identity.headers ?? {};
  const names = Object.keys(headers);
  const authorization = names.find(name => name.toLowerCase() === 'authorization');
  if (authorization !== undefined) {
    const word = String(headers[authorization] ?? '').trim().split(/\s+/)[0] ?? '';
    if (/^basic$/i.test(word)) return 'HTTP Basic credentials';
    if (/^bearer$/i.test(word)) return 'a bearer token';
    return 'an Authorization header';
  }
  const apiKey = names.find(name => /(^|-)(api-?key|token|auth)$/i.test(name));
  if (apiKey !== undefined) return `the ${apiKey} header`;
  // Never reached from the guards that call this, which only fire when there is no cookie.
  // Answered anyway, because a function that can return a false sentence is one caller away
  // from printing it.
  if (names.some(name => name.toLowerCase() === 'cookie')) return 'a session cookie';
  if (names.length !== 0) return 'headers rather than a cookie';
  return 'no credentials this scan can see';
};

/**
 * Why a header-authenticated application has no cross-site request to forge.
 *
 * The honest verdict is still inconclusive — nothing was established about an anti-forgery
 * control — but the reason matters as much as the verdict. This said "An authenticated
 * session is needed to send a cross-site request", which reads as the scan having failed to
 * sign in. It had signed in: it was holding this identity's headers at the time, and the
 * authorization checks on the same target ran as that identity. What it lacked was a cookie,
 * and a cookie is the whole mechanism: a browser attaches one to a cross-site request by
 * itself, which is what makes forgery possible. It never attaches an Authorization header,
 * because only the application's own code sets that. So an application authenticating by
 * header is not exposed to this, and reporting it as a coverage gap in the scan understates
 * the application and misdirects whoever reads it.
 */
const noCrossSiteRequestToForge = (identity: SignedInIdentity, soThere: string) => {
  const scheme = authenticationScheme(identity);
  return `Not evaluated: ${identity.label} authenticates with ${scheme} and the application set `
    + 'no session cookie. A browser attaches a cookie to a cross-site request on its own, which '
    + `is what makes forgery possible; it does not attach ${scheme}, which only the application's `
    + `own code sets. So ${soThere}. That is a property of how this application authenticates, `
    + 'not a gap in the scan.';
};

/** What one check did, whether or not it found anything. */
interface CheckOutcome {
  check: string;
  target: string;
  executed: boolean;
  findings: SecurityFinding[];
  note: string;
}

export async function handleSecurityScanJob(
  job: SecurityScanJob,
  pool: BrowserPool,
  config: WorkerConfig,
  logger: Logger,
  signal: AbortSignal
): Promise<void> {
  const log = logger.child({ securityScanId: job.securityScanId, correlationId: job.correlationId });
  const client = new ControlPlaneClient({
    baseUrl: job.callbackBaseUrl || config.controlPlaneUrl,
    token: job.callbackToken,
    logger: log,
    job: { id: job.securityScanId, scope: 'security' },
    workerSecret: config.workerToken
  });

  log.info('Security scan starting', {
    profile: job.profile,
    targets: job.targets.length,
    checksToRun: job.checksToRun.length,
    checksConfigured: job.checksConfigured.length
  });

  const scanner = new SecurityScanner({
    scope: {
      enabled: job.scope.enabled,
      authorizationNote: job.scope.authorizationNote,
      allowedDomains: job.scope.allowedDomains,
      allowedApiDomains: job.scope.allowedApiDomains,
      allowedPaths: job.scope.allowedPaths,
      blockedPaths: job.scope.blockedPaths,
      environmentId: job.scope.environmentId,
      maxRequestsPerSecond: job.scope.maxRequestsPerSecond,
      maxConcurrentRequests: job.scope.maxConcurrentRequests,
      maxScanDurationMinutes: job.scope.maxScanDurationMinutes,
      allowActiveTesting: job.scope.allowActiveTesting,
      allowDestructiveTesting: job.scope.allowDestructiveTesting,
      allowProduction: job.scope.allowProduction
    },
    profile: job.profile as never,
    context: {
      environmentId: job.environmentId ?? undefined,
      isProductionEnvironment: job.isProductionEnvironment,
      productionTestingAuthorized: job.productionTestingAuthorized,
      // Whether this environment's owner has said a scan may sign in to it. Without it a
      // production scan holds no identity at all — a sign-in is a POST, and production refuses
      // every state change — so it examines the unauthenticated surface and every check needing
      // an identity reports inconclusive. Defaults to false when the control plane says nothing.
      productionSignInAuthorized: job.productionSignInAuthorized === true,
      callerMayRunActiveScans: true,
      callerMayRunDestructiveScans: job.callerMayRunDestructiveScans,
      // What the owner said about this application's sign-in. The authentication checks
      // need a failed sign-in to actually happen; without this the engine guessed an
      // address, and against an API whose sign-in is elsewhere every attempt was a 404.
      signIn: job.signIn
    }
  });

  const started = Date.now();

  // Opened only when something in this scan needs it, and closed however the scan ends.
  // A browser is by far the most expensive thing the worker holds, and most scans never
  // touch one: every check but xss.dom is decided from a response.
  const needsBrowser = job.targets.some(
    target => target.checks.some(check => BROWSER_CHECKS.has(check) && job.checksToRun.includes(check)));

  let browser: BrowserContext | null = null;
  if (needsBrowser) {
    try {
      browser = await pool.createContext(config.defaultBrowser, {
        defaultTimeoutMs: 10_000,
        navigationTimeoutMs: 20_000
      });
    } catch (error) {
      // Recorded, not fatal. The checks needing it report inconclusive, which costs their
      // coverage and never reads as a page examined and found safe.
      log.error('A browser could not be started; the checks that need one will be inconclusive', error);
    }
  }

  // Pages before endpoints: a page that needs a session answers differently signed out in a
  // way a check can read, where an endpoint often answers 401 either way with the same body.
  const authenticatedAddresses = [
    ...job.targets.filter(t => t.requiresAuthentication && t.kind === 'page'),
    ...job.targets.filter(t => t.requiresAuthentication && t.kind !== 'page')
  ].map(t => t.identifier).slice(0, 8);

  const context: ScanContext = {
    baseUrl: job.baseUrl,
    // The mapped pages are handed to the sign-in so it can read the anti-forgery token from a
    // page that carries a form. A landing page frequently carries none, and an identity with
    // no token sends every state-changing check's control request in a shape the application
    // refuses — which the check then reads as the application refusing the write.
    identities: await signInIdentities(scanner, job, log, authenticatedAddresses),
    configuredUsernames: job.identities.map(identity => identity.username),
    logger: log,
    browser,
    authenticatedAddresses,
    authenticatedPages: job.targets
      .filter(t => t.requiresAuthentication && t.kind === 'page').map(t => t.identifier),
    mappedPaths: job.targets.map(t => t.identifier),
    endpointPaths: job.targets.filter(t => t.kind !== 'page').map(t => t.identifier),
    sessionLimits: job.sessionLimits ?? null,
    requestLimitBytes: job.requestLimitBytes ?? null,
    socketRules: job.socketRules ?? [],
    pagesReachedAs: pagesByAccount(job.targets)
  };

  const outcomes: CheckOutcome[] = [];
  const wanted = new Set(job.checksToRun);

  // Closed however this ends. A browser leaked by a scan that threw is held until the worker
  // restarts, and a worker that leaks one per failed scan runs out of memory rather than
  // reporting a problem anybody can see.
  try {
    for (const target of job.targets) {
      if (signal.aborted) {
        log.warn('The scan was aborted; the remaining targets were not reached');
        break;
      }

      // Order matters against an address that changes state: the first probe is the only one
      // that sees the application as it was. See probe-order.ts, which was written after a
      // check whose whole job is observing a change reported that it had seen none, of a
      // change five earlier probes against the same address had already spent.
      for (const check of probeOrder(target.checks, target.changesState)) {
        if (!wanted.has(check)) continue;

        const runner = RUNNERS[check];
        if (!runner) {
          // A check the surface implied and this worker cannot run. Recorded rather than
          // ignored: it is the difference between a gap somebody can see and one nobody can.
          outcomes.push({
            check, target: target.identifier, executed: false, findings: [],
            note: `This worker has no runner for ${check}, so it did not execute.`
          });
          continue;
        }

        // Every runner below is handed the address that can actually be issued, so none of
        // them has to know that the identifier is a template.
        const runnable = { ...target, identifier: issuableAddress(target) };

        // And against an address the surface established changes something, every probe is
        // declared state-changing however the check describes its own request. The scope
        // guard already holds that a verb may raise a declared risk and never lower it; the
        // same is true of the address, and only the surface knows that part.
        //
        // Without this, a check that declares its request merely active -- correct for a read
        // -- is describing a mutation, and the guard waves it through on an authorisation
        // nobody gave. That is the one rule this product is built around.
        const probeScanner = target.changesState ? stateChangingScanner(scanner) : scanner;
        const outcome = await runOne(check, runnable, runner, probeScanner, context);
        // Logged per check, because a scan that reports only its findings cannot be debugged
        // and cannot be trusted: "no finding" and "never ran" look identical from the
        // outside, which is the exact confusion this product exists to remove. The reason a
        // check did not conclude is the most useful line in a scan and it was going nowhere.
        context.logger.info('Security check finished', {
          check, target: target.identifier, executed: outcome.executed,
          findings: outcome.findings.length, note: outcome.note
        });
        outcomes.push(outcome);
      }
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
  }

  // What the map could not see, because of who it was mapped as.
  //
  // Discovery maps as one identity; this scan is given several, because every authorization
  // check compares two. So the surface is whatever the crawling identity could see, and the
  // scan holds credentials that would have shown it more. On freight the settle control is
  // rendered only for a role holding claim:settle and the address answers 403 to the identity
  // the crawl used, so a planted defect sits behind an address no amount of crawling as that
  // identity finds.
  const unseen = await controlsOtherIdentitiesSee(scanner, job, context, log);

  const summary = scanner.summary();
  const executed = [...new Set(outcomes.filter(o => o.executed).map(o => o.check))];
  // One fact, reported once. A scan of a 137-screen application produced 173 findings and 17
  // distinct facts: 135 of them one missing response header, 16 of them one cookie attribute.
  // A report where 87% of the rows are two sentences repeated hides the rows that matter.
  const findings = collapseFindings(outcomes.flatMap(o => o.findings));

  log.info('Security scan finished', {
    requestsIssued: summary.requestsIssued,
    requestsBlocked: summary.requestsBlocked,
    checksExecuted: executed.length,
    checksConfigured: job.checksConfigured.length,
    findings: findings.length
  });

  await client.securityScanCompleted(job.securityScanId, {
    workerId: config.workerId,
    requestsIssued: summary.requestsIssued,
    testsExecuted: executed.length,
    testsSkipped: job.checksConfigured.length - executed.length,
    durationMs: Date.now() - started,
    checksConfigured: job.checksConfigured,
    checksExecuted: executed,
    untestedAreas: [...untestedAreas(job, outcomes), ...unseen],
    findings: findings.map(toReport),
    blockedRequests: summary.blocked.map(blocked => ({
      url: blocked.url,
      httpMethod: String(blocked.method ?? 'GET'),
      risk: blocked.risk,
      reason: blocked.reason,
      explanation: blocked.explanation,
      testId: blocked.testId ?? null
    }))
  });
}

/**
 * Runs one check and records what happened, whatever happened.
 *
 * A check that throws is recorded as not executed rather than allowed to abort the scan. One
 * broken check should cost its own coverage and nothing else — aborting would turn a small
 * defect into a scan that "ran" and found nothing, which reads like a clean result.
 */
async function runOne(
  check: string, target: SecurityTarget, runner: CheckRunner,
  scanner: Scanner, context: ScanContext
): Promise<CheckOutcome> {
  try {
    const result = await runner(scanner, target, context);

    if (result.skipped) {
      // The guard's own sentence first, then its code, and "unknown" only when it truly said
      // nothing. A refusal whose reason reads "unknown" is a refusal nobody can act on, and
      // one of those cost an investigation: a check had passed a bare sentence where the
      // guard's decision object was expected, so `.reason` was undefined and the sentence it
      // had written went nowhere. Reading both fields, and tolerating a decision that is
      // itself a string, means a reason written anywhere survives to the log.
      const decision: unknown = result.decision;
      const said = typeof decision === 'string'
        ? decision
        : (decision as { explanation?: string; reason?: string } | undefined)?.explanation
          ?? (decision as { reason?: string } | undefined)?.reason;
      return {
        check, target: target.identifier, executed: false, findings: [],
        note: `Refused by the scope guard: ${said ?? 'no reason was given, which is itself worth fixing'}.`
      };
    }
    if (result.notTestable) {
      return {
        check, target: target.identifier, executed: false, findings: [],
        note: result.reason ?? 'This check cannot decide the question from a response body.'
      };
    }
    if (result.inconclusive) {
      // Not a pass. The check ran and could not establish its control, so it has nothing to
      // say — which is different from having looked and found nothing.
      return {
        check, target: target.identifier, executed: false, findings: [],
        note: `Inconclusive: ${result.reason ?? 'the control could not be established.'}`
      };
    }

    return {
      check, target: target.identifier, executed: true,
      // Stamped here, because here is the only place that knows it.
      //
      // The engine's checks carry their own internal test ids ('SECP-HEADERS'), not the
      // canonical names the platform's check list, the attack surface and the gate all agree
      // on ('passive.headers'). No engine finding sets one at all, and the control plane uses
      // this field to decide whether a check that previously found something ran again and did
      // not reproduce it. Left empty, that comparison never matches and an old finding is never
      // moved to NeedsReview — the mechanism looks present and does nothing.
      findings: (result.findings ?? []).map(finding => ({ ...finding, testId: check })),
      note: result.detail ?? `${plural((result.findings ?? []).length, 'finding')}.`
    };
  } catch (error) {
    context.logger.error(`The ${check} check threw against ${target.identifier}`, error);
    return {
      check, target: target.identifier, executed: false, findings: [],
      note: `The check threw: ${error instanceof Error ? error.message : String(error)}. It is `
        + 'recorded as not executed, so this area is untested rather than clean.'
    };
  }
}

/**
 * Areas this scan could not decide, named for the report.
 *
 * Distinguishing tested coverage from untested areas is a requirement rather than a courtesy,
 * and the honest source for it is what actually happened rather than a fixed list.
 */
/**
 * Reads each page the surface holds as the most privileged identity, and reports every
 * destination that identity's page declares which the surface does not hold.
 *
 * Bounded on purpose: page targets only, and capped, because this is a sweep for coverage
 * rather than a second crawl. Nothing is probed and nothing is added as a target — which
 * checks an address implies is decided where the surface is built, and guessing it here would
 * be a worse copy of that rule.
 */
async function controlsOtherIdentitiesSee(
  scanner: Scanner, job: SecurityScanJob, context: ScanContext, log: Logger
): Promise<string[]> {
  const identities = [...context.identities.values()];
  if (identities.length < 2) return [];

  // The one most likely to see more than the crawl did.
  const privileged = identities.find(i => i.role === 'privileged' || i.role === 'administrator'
                                       || i.role === 'admin' || i.role === 'owner')
    ?? identities[0];
  if (privileged === undefined) return [];

  const pages = job.targets.filter(t => t.kind === 'page').slice(0, 200);
  const gaps = new Map<string, string>();

  for (const target of pages) {
    const address = target.sampleUrl ?? target.identifier;
    let url: string;
    try { url = new URL(address, context.baseUrl).toString(); } catch { continue; }

    const read = await scanner.request({
      url, method: 'GET', risk: SECURITY_RISK.PASSIVE,
      headers: { ...privileged.headers },
      as: privileged.label, testId: 'surface:other-identity',
      note: 'reading a page the surface already holds as a more privileged identity, to find '
        + 'controls the identity the crawl used could not see'
    });
    if (!read.allowed || typeof read.responseBody !== 'string') continue;

    for (const control of controlsTheSurfaceDoesNotHold(
      target.identifier, declaredControlsIn(read.responseBody), job.targets)) {
      gaps.set(control.address, unseenControlGap(control, privileged.label));
    }
  }

  if (gaps.size > 0) {
    log.info('Controls another identity can see that the map does not hold', {
      identity: privileged.label, addresses: gaps.size
    });
  }
  return [...gaps.values()];
}

function untestedAreas(job: SecurityScanJob, outcomes: CheckOutcome[]): string[] {
  const areas = new Set<string>();

  for (const outcome of outcomes) {
    if (!outcome.executed) areas.add(`${outcome.check} on ${outcome.target}: ${outcome.note}`);
  }

  const attempted = new Set(outcomes.map(o => o.check));
  for (const check of job.checksConfigured) {
    if (!attempted.has(check)) {
      areas.add(`${check}: nothing in the discovered surface implied it, so it was not attempted.`);
    }
  }

  return [...areas];
}

/**
 * An address as a person reads it. A check that builds its address with `new URL(..).pathname`
 * gets a route template's braces back percent-encoded, so token-api's finding named
 * `/api/orders/%7Bid%7D` where every other check says `/api/orders/{id}`. Only the braces are
 * decoded: anything else percent-encoded in a real address is what was requested.
 */
export function readableEndpoint(endpoint: string | null | undefined): string | null {
  if (!endpoint) return null;
  return endpoint.replace(/%7B/gi, '{').replace(/%7D/gi, '}');
}

export function toReport(finding: CollapsedFinding): Record<string, unknown> {
  return {
    category: finding.category,
    title: finding.title,
    // Always set by runOne above. Empty would silently disable the control plane's
    // "this check ran again and did not reproduce it" comparison, so it is refused rather
    // than defaulted — a finding that cannot be traced to a check is not reportable.
    testId: requireTestId(finding),
    endpoint: readableEndpoint(finding.endpoint),
    httpMethod: finding.httpMethod ?? null,
    parameter: finding.parameter ?? null,
    observedAsRole: finding.observedAsRole ?? null,
    severity: severityNumber(finding.severityFactors.severity),
    confidence: confidenceNumber(finding.confidence),
    severityFactorsJson: JSON.stringify(finding.severityFactors.toJSON()),
    cwe: finding.cwe ?? null,
    cweConfidence: finding.cweConfidence ?? null,
    owaspApiCategory: finding.owaspApiCategory ?? null,
    owaspWebCategory: finding.owaspWebCategory ?? null,
    owaspEdition: '2021',
    // Where one fact was seen at several addresses, the description says so and names them.
    // The count has to be *in* the finding a person reads: a collapsed report that silently
    // dropped 134 addresses would be a different kind of dishonesty from the one it fixes.
    description: [finding.description, alsoSeenAt(finding)].filter(Boolean).join(' '),
    impact: finding.impact,
    remediation: finding.remediation,
    reproductionSteps: reproduction(finding),
    evidencePath: null,
    // The gate and the control plane both refuse a finding with nothing behind it, and this
    // is where that number comes from. Never inflated: it is the count of real exchanges.
    exchangeCount: finding.exchanges?.length ?? 0
  };
}

function reproduction(finding: SecurityFinding): string {
  // A check that can say it better than a replay list says it. Only a few can, and they are
  // the ones where replaying the requests would not reproduce anything: a DOM sink fires in
  // the browser, and its exchange list is a GET that returned 200.
  if (finding.reproductionSteps) return finding.reproductionSteps;

  const lines = (finding.exchanges ?? []).map((exchange, index) =>
    `${index + 1}. ${exchange.method ?? 'GET'} ${exchange.url ?? '(no url)'}`
    + `${exchange.as ? ` as ${exchange.as}` : ''} → HTTP ${exchange.status ?? 0}`
    + `${exchange.note ? ` — ${exchange.note}` : ''}`);

  return lines.length > 0
    ? lines.join('\n')
    : 'No exchange was recorded, which is why this finding will be refused.';
}

/**
 * The engine's severity and confidence orderings are also the control plane's enum ordinals,
 * and they are read from the engine rather than copied here — a second copy would not fail
 * when one of the two changed, it would report a Critical as whatever its fallback was.
 * `SECPL-017` asserts the two vocabularies still line up.
 *
 * An unknown band throws rather than defaulting. Defaulting means picking a severity for a
 * finding whose severity is not understood, and every direction is wrong: downwards hides it,
 * upwards invents it.
 */
/** The check a finding came from, refused rather than defaulted when it is missing. */
function requireTestId(finding: SecurityFinding): string {
  const testId = (finding as SecurityFinding & { testId?: string }).testId;
  if (!testId) {
    throw new Error(
      `A ${finding.category} finding arrived with no check name. The control plane uses it to `
      + 'tell a check that ran and found nothing from one that did not run, and an empty value '
      + 'disables that comparison silently.');
  }
  return testId;
}

function severityNumber(band: string): number {
  const value = (SEVERITY_ORDER as Record<string, number>)[band];
  if (value === undefined) {
    throw new Error(
      `The severity band '${band}' is not one the engine defines (`
      + `${Object.keys(SEVERITY_ORDER).join(', ')}), so this finding cannot be reported at a `
      + 'severity anyone could stand behind.');
  }
  return value;
}

function confidenceNumber(level: string): number {
  const value = (CONFIDENCE_ORDER as Record<string, number>)[level];
  if (value === undefined) {
    throw new Error(
      `The confidence level '${level}' is not one the engine defines (`
      + `${Object.keys(CONFIDENCE_ORDER).join(', ')}).`);
  }
  return value;
}

/**
 * Signing in as the synthetic identities the job carries.
 *
 * A failure to sign in is logged and does not stop the scan: the checks needing that identity
 * will report inconclusive, which is the truthful outcome, rather than the scan aborting and
 * reporting nothing at all.
 */
export async function signInIdentities(
  scanner: Scanner, job: SecurityScanJob, logger: Logger, tokenPages: string[] = []
): Promise<Map<string, SignedInIdentity>> {
  const identities = new Map<string, SignedInIdentity>();

  for (const identity of job.identities) {
    try {
      const session = await scanner.signIn(
        job.baseUrl, identity.username, identity.password, { tokenPages });
      // Whatever authenticates a request counts, not only a cookie.
      if (!session || !isSignedIn(session)) {
        logger.warn(`Could not sign in as ${identity.label}; checks needing it will be inconclusive`);
        continue;
      }
      // Several declared references become a list, and resourceId the first of them, so every
      // check that substitutes one reference into an address still receives exactly one.
      const references = referencesOf(identity);
      identities.set(identity.label, {
        ...identity,
        ...(references.length > 0 ? { resourceId: references[0], references } : {}),
        headers: authHeaders(session),
        cookie: session.cookie ?? null,
        csrf: session.csrf ?? null
      });
    } catch (error) {
      logger.warn(`Signing in as ${identity.label} threw`, {
        reason: error instanceof Error ? error.message : String(error)
      });
    }
  }

  return identities;
}

// ---------------------------------------------------------------------------
// Which engine function each check name runs
// ---------------------------------------------------------------------------

/**
 * Which identity plays which part in a comparison.
 *
 * Every one of these resolves by the role the caller declared, falling back to position. The
 * fallback is what the first two used to do *instead*: `owner` was whatever identity came
 * first and `intruder` whatever came second, whatever their roles. A launcher sending
 * privileged, owner, readonly in that order — the order its own documentation uses — got the
 * administrator as the "owner".
 *
 * The cost landed on authz.vertical, which takes the privileged identity and a lesser one.
 * Both resolved to the administrator, so the check compared an identity against itself and
 * reported "both reach this route" on five targets. It cannot find a privilege escalation
 * that way: the lesser identity holds every privilege. An honest-looking inconclusive is the
 * worst possible disguise for a check that could never have failed.
 */
export const byRole = (context: ScanContext, ...roles: string[]) =>
  [...context.identities.values()].find(i => i.role !== undefined && roles.includes(i.role));

/** An address as a path, so a finding reads the same on any host. */
const pathOnly = (value: string): string => {
  try {
    const url = new URL(value);
    return url.pathname + url.search;
  } catch {
    return value;
  }
};

export const owner = (context: ScanContext) =>
  byRole(context, 'owner', 'user', 'member', 'standard')
  ?? [...context.identities.values()][0];

/**
 * A second identity to compare against the first, and necessarily a different one.
 *
 * Position alone could return the same identity the owner resolved to, which is how a
 * comparison silently stops comparing.
 */
export const intruder = (context: ScanContext) => {
  const all = [...context.identities.values()];
  const first = owner(context);
  return byRole(context, 'intruder', 'attacker', 'other')
    ?? all.find(i => i !== first);
};
/**
 * An account that is a stranger to one record: not the owner, not declared to own that record as
 * well, and not an administrator, who may be meant to read or change every record.
 *
 * Choosing the second account by position read the record's own owner as the intruder whenever
 * two accounts declared it — a student and their lecturer — and published "student ahmed can read
 * a resource owned by lecturer chen" about ahmed's own record. A peer of the owner's role first,
 * then anyone else who qualifies; undefined when nobody does.
 *
 * Where accounts name their tenant, a colleague in the owner's own tenant is not a stranger: an
 * application may rightly share a record within an organisation, and a finding about that would be
 * false. An account in another tenant is chosen first, and reading across that line is what
 * SEC-044 asks. An account naming no tenant is treated as before.
 */
export const strangerTo = (context: ScanContext, ownerIdentity: SignedInIdentity, reference: string | null | undefined) => {
  const owns = (i: SignedInIdentity) => !!reference
    && referencesOf(i).some(r => r.toLowerCase() === reference.toLowerCase());
  const sameTenant = (i: SignedInIdentity) => !!ownerIdentity.tenant && !!i.tenant
    && i.tenant.toLowerCase() === ownerIdentity.tenant.toLowerCase();
  const otherTenant = (i: SignedInIdentity) => !!ownerIdentity.tenant && !!i.tenant && !sameTenant(i);
  const candidates = [...context.identities.values()].filter(i => i !== ownerIdentity && !owns(i) && !sameTenant(i)
    && !['privileged', 'admin', 'administrator'].includes(i.role ?? ''));
  return candidates.find(i => otherTenant(i) && i.role === ownerIdentity.role)
    ?? candidates.find(otherTenant)
    ?? candidates.find(i => i.role === ownerIdentity.role) ?? candidates[0];
};

// Role names are whatever the caller sent, so both spellings of each are honoured. The
// launcher's own documentation says "privileged"; this looked only for "admin", so a scan
// configured exactly as documented had no privileged identity and the checks needing one
// reported inconclusive while the identity sat in the map.
export const privileged = (context: ScanContext) =>
  [...context.identities.values()].find(i =>
    i.role === 'privileged' || i.role === 'admin' || i.role === 'administrator');
export const readOnly = (context: ScanContext) =>
  [...context.identities.values()].find(i =>
    i.role === 'readonly' || i.role === 'read-only' || i.role === 'viewer');

const inconclusive = (reason: string): CheckResult => ({ findings: [], inconclusive: true, reason });

/**
 * Checks that cannot run without a browser.
 *
 * One entry, and deliberately a set rather than a flag on each runner: it is read before the
 * scan starts, to decide whether to pay for a browser at all.
 */
const BROWSER_CHECKS = new Set(['xss.dom', 'passive.browser-storage']);

/**
 * Exported so a test can reach one runner at a time.
 *
 * Same reason `asActor` and `signInIdentities` are exported: this table is where the
 * platform's check names are turned into the engine's calls, and it decides which identity
 * each check acts as and what it says when it cannot run. That second part is the product's
 * honesty, and nothing could reach it from a test — the file sat at 16.5% line coverage with
 * the dispatch untested while the checks it dispatches to were covered well.
 */
export const RUNNERS: Record<string, CheckRunner> = {
  'authz.bola': async (scanner, target, context) => {
    // A literal address found on one identity's own record is that identity's record, and the
    // comparison is with a peer: the same role, a different declared resource. Not a teller or
    // a supervisor, who may be meant to read every customer's statement.
    const all = [...context.identities.values()];
    const witnessed = ownerByWitness(all, target.identifier, target.witnessUrl);
    if (witnessed) {
      const peer = all.find(i => i !== witnessed.owner
        && i.role === witnessed.owner.role
        && referencesOf(i).length > 0
        && !referencesOf(i).some(r => r.toLowerCase() === witnessed.ownersResource.toLowerCase()));
      if (!peer) {
        return inconclusive(`${target.identifier} was found on ${witnessed.owner.label}'s own record `
          + `(${witnessed.ownersResource}), and no other identity with the same role and a different `
          + 'declared resource was configured to try reading it.');
      }
      return authz.checkBola(scanner, {
        baseUrl: context.baseUrl, path: target.identifier,
        owner: { ...asActor(witnessed.owner), resourceId: witnessed.resourceId },
        intruder: asActor(peer),
        resourceOwnership: 'declared',
        ownershipEvidence: `${witnessed.resourceId} is ${witnessed.owner.label}'s: the address was `
          + `found on ${pathOnly(target.witnessUrl!)}, the screen of ${witnessed.ownersResource}, which `
          + `${witnessed.owner.label} is declared to own.`
      });
    }

    const a = owner(context); const b = intruder(context);
    if (!a || !b) return inconclusive('Two signed-in identities are needed to compare access; fewer were available.');

    // An address whose verb replaces or edits a record is asked whether a stranger can change
    // it. Asking it the read question sent a GET, which is a different endpoint or none, so the
    // write itself was never attempted by anyone but its owner.
    const verb = (target.httpMethod ?? 'GET').toUpperCase();
    if (verb === 'PUT' || verb === 'PATCH') {
      // Whose record: for a template, each record the owner declares; for an address recorded
      // literally, the account declaring the record the address names — the address decides
      // which record is written, so nobody else's ownership is relevant.
      const templated = /\{[^}]*\}/.test(target.identifier);
      const segments = pathOnly(target.identifier).split('/').map(x => decodeURIComponent(x).toLowerCase());
      const pairs: Array<{ who: SignedInIdentity; reference: string }> = templated
        ? referencesOf(a).map(reference => ({ who: a, reference }))
        : [...context.identities.values()]
            .filter(i => !['privileged', 'admin', 'administrator'].includes(i.role ?? ''))
            .flatMap(i => referencesOf(i).filter(r => segments.includes(r.toLowerCase())).map(reference => ({ who: i, reference })))
            .slice(0, 1);
      if (pairs.length === 0) {
        return inconclusive(templated
          ? `Changing another account's record needs a record ${a.label} is declared to own, and none was declared. Give the identity a resourceId.`
          : `${target.identifier} names a record no configured account is declared to own, so there is no owner to compare a stranger's write against.`);
      }
      const shape = requestShapeOf(target);
      const results: CheckResult[] = [];
      for (const { who, reference } of pairs) {
        const stranger = strangerTo(context, who, reference);
        if (!stranger) {
          results.push(inconclusive(`No configured account other than ${who.label} is a stranger to ${reference}: `
            + 'each either is declared to own it too or is an administrator, who may be meant to change it.'));
          continue;
        }
        results.push(await authz.checkBolaWrite(scanner, {
          baseUrl: context.baseUrl, path: target.identifier, method: verb,
          owner: { ...asActor(who), resourceId: reference }, intruder: asActor(stranger),
          sample: shape.body, contentType: shape.contentType, tokenField: shape.tokenField
        }));
        if ((results.at(-1)!.findings?.length ?? 0) > 0) break;
      }
      return results.find(r => (r.findings?.length ?? 0) > 0)
        ?? results.find(r => r.ok)
        ?? results[0]!;
    }

    // A declared resource wins: a caller who knows which record belongs to whom is a better
    // authority than a crawl. Failing that, the identifier from an address discovery reached
    // while signed in — which is, by construction, a record that identity was shown.
    //
    // Nothing had ever supplied one. Every driver here declares identities as label,
    // username, password and role, because that is what signing in needs, so the check that
    // finds an IDOR reported "give the identity a resourceId it owns" on every target of
    // every run while a planted IDOR sat untested.
    const declared = a.resourceId;

    // An identity that owns records of several kinds is asked with each, because nothing in
    // an address says which kind it takes. A wrong kind is answered with nothing of the
    // owner's, which the engine reports as inconclusive rather than as a pass or a leak, so
    // a finding comes only from the reference the route actually takes. The first finding
    // wins, then the first clean pass; otherwise the first answer, which says why.
    const references = referencesOf(a);
    if (references.length > 1 && /\{[^}]*\}/.test(target.identifier)) {
      const results: CheckResult[] = [];
      for (const reference of references) {
        const stranger = strangerTo(context, a, reference);
        if (!stranger) {
          results.push(inconclusive(`No configured account other than ${a.label} is a stranger to ${reference}.`
            + ' Each either is declared to own it too or is an administrator, who may be meant to read it.'));
          continue;
        }
        results.push(await authz.checkBola(scanner, {
          baseUrl: context.baseUrl, path: target.identifier,
          owner: { ...asActor(a), resourceId: reference },
          intruder: asActor(stranger), resourceOwnership: 'declared'
        }));
      }
      return results.find(r => (r.findings?.length ?? 0) > 0)
        ?? results.find(r => r.ok)
        ?? results[0]!;
    }

    const resourceId = declared
      ?? identifierFromSample(target.identifier, target.sampleUrl)
      ?? '';

    // A declared record is compared with a stranger to it; an assumed one has no owner to be a
    // stranger to, and keeps the second account it always had.
    const other = declared ? strangerTo(context, a, resourceId) : b;
    if (!other) {
      return inconclusive(`No configured account other than ${a.label} is a stranger to ${resourceId}.`
        + ' Each either is declared to own it too or is an administrator, who may be meant to read it.');
    }
    return authz.checkBola(scanner, {
      baseUrl: context.baseUrl, path: target.identifier,
      owner: { ...asActor(a), resourceId },
      intruder: asActor(other),
      // A derived resource can show the endpoint refusing the second identity, which is a
      // pass worth having. It cannot show a leak, because nothing says the record was
      // private to the first identity.
      resourceOwnership: declared ? 'declared' : 'assumed'
    });
  },
  'authz.vertical': async (scanner, target, context) => {
    const admin = privileged(context);
    // Explicitly not the privileged identity. Resolving the lesser one by position returned
    // the administrator, and the check then compared him with himself.
    const lesser = [...context.identities.values()].find(i => i !== admin && i.role !== 'privileged'
      && i.role !== 'admin' && i.role !== 'administrator');
    if (!admin || !lesser) return inconclusive('A privileged and a lesser identity are needed; both were not available.');
    // A write carries its screen with it. The screen is where the application says who may
    // use this control, which is better evidence than a word in the path — and the only
    // evidence that reaches a route whose name reads as ordinary.
    const shape = requestShapeOf(target);
    return authz.checkVerticalEscalation(scanner, {
      baseUrl: context.baseUrl, path: target.identifier,
      privileged: asActor(admin),
      lesser: asActor(lesser),
      method: target.httpMethod ?? 'GET',
      witnessUrl: target.witnessUrl ?? null,
      // And what discovery read on that screen, as each account. The fetched comparison can
      // only see a screen refused outright to the lesser role; a screen served to both with
      // the privileged control drawn for one of them is the same declaration and is invisible
      // to it.
      declaredRestrictedControl: target.declaredRestrictedControl ?? null,
      body: shape.body, contentType: shape.contentType, tokenField: shape.tokenField
    });
  },
  'authz.readonly': async (scanner, target, context) => {
    const writer = owner(context); const reader = readOnly(context);
    if (!writer || !reader) return inconclusive('A writing and a read-only identity are needed; both were not available.');
    const shape = requestShapeOf(target);
    return authz.checkReadOnlyWrite(scanner, {
      baseUrl: context.baseUrl, path: target.identifier,
      writer: asActor(writer),
      readonly: asActor(reader),
      // The screen the control lives on, for the same reason authz.vertical takes it: it is
      // where the application says who may use this control.
      witnessUrl: target.witnessUrl ?? null,
      // And what discovery actually read on that screen, as two accounts.
      //
      // Passed because fetching the screen cannot answer the question on a client-rendered
      // application: the response is a shell and the control is drawn afterwards, so both
      // copies are identical and name no endpoint. Discovery had both readings, in a real
      // browser, and they were being thrown away. Absent here means nothing was read, and the
      // check falls back to comparing the two fetched copies as before.
      declaredRestrictedControl: target.declaredRestrictedControl ?? null,
      body: shape.body, contentType: shape.contentType, tokenField: shape.tokenField
    });
  },
  'authz.self-approval': async (scanner, target, context) => {
    if (!target.raisedThrough) return inconclusive('This approval step carries no request that raises what it approves.');
    // The maker is the account declared as one, else the owner; the checker is the account declared
    // as one, else another account that is neither read-only nor the maker. Both must be able to
    // approve, which the check itself establishes before it claims anything.
    const maker = byRole(context, 'maker') ?? owner(context);
    const checker = byRole(context, 'checker', 'approver')
      ?? [...context.identities.values()].find(i => i !== maker
        && !['readonly', 'read-only', 'viewer', 'auditor'].includes(i.role ?? ''));
    if (!maker || !checker || maker === checker) {
      return inconclusive('Two accounts that may both raise and approve records are needed; only one was available.');
    }
    const shape = requestShapeOf(target);
    return authz.checkSelfApproval(scanner, {
      baseUrl: context.baseUrl, createPath: pathOnly(target.raisedThrough), approvePath: decodeURI(pathOnly(target.identifier)),
      maker: asActor(maker), checker: asActor(checker),
      createBody: shape.body ?? {}, contentType: shape.contentType, tokenField: shape.tokenField
    });
  },
  'authz.missing': async (scanner, target, context) => {
    const a = owner(context);
    if (!a) return inconclusive('An owning identity is needed to establish the control.');
    return authz.checkMissingAuthorization(scanner, {
      baseUrl: context.baseUrl, path: target.identifier,
      owner: { ...asActor(a), resourceId: a.resourceId ?? '' }
    });
  },
  'authz.token': async (scanner, target, context) => authz.checkTokenVerification(scanner, {
    baseUrl: context.baseUrl, path: target.identifier,
    forgedToken: 'qanxt-forged-value-this-application-never-issued'
  }),

  'auth.enumeration': async (scanner, target, context) => {
    const a = owner(context);
    if (!a) return inconclusive('A known username is needed to draw the comparison.');
    return auth.checkUserEnumeration(scanner, {
      baseUrl: context.baseUrl, path: target.identifier, knownUser: a.username
    });
  },
  'auth.lockout': async (scanner, target, context) => {
    const a = owner(context);
    if (!a) return inconclusive('A known username is needed for a bounded lockout probe.');
    return auth.checkAccountLockout(scanner, {
      baseUrl: context.baseUrl, path: target.identifier,
      // The password as well as the name: one correct sign-in is what establishes that the
      // endpoint evaluates credentials, and without it an application that answers a wrong
      // password and an empty submission alike reads as one that is not listening.
      knownUser: a.username, knownPassword: a.password
    });
  },
  'auth.reset-enumeration': async (scanner, _target, context) => {
    const a = owner(context);
    if (!a) return inconclusive('A known account is needed to compare against.');
    return auth.checkResetEnumeration(scanner, { baseUrl: context.baseUrl, knownUser: a.username,
      testId: 'auth.reset-enumeration' });
  },
  'auth.reset-predictable': async (scanner, _target, context) => {
    const a = owner(context);
    if (!a) return inconclusive('A known account is needed to request a reset.');
    // No address is passed: the check finds the application's own reset form, because
    // `/api/password-reset` is one convention and guessing it left the flow unexamined.
    return auth.checkResetTokenPredictable(scanner, {
      baseUrl: context.baseUrl, knownUser: a.username
    });
  },
  'auth.session-logout': async (scanner, _target, context) => {
    const a = owner(context);
    if (!a) return inconclusive('Credentials are needed to observe what sign-out does.');
    return auth.checkSessionInvalidation(scanner, {
      baseUrl: context.baseUrl,
      // What the surface found, rather than a convention. The check establishes which of these
      // actually answers differently with and without a session before it concludes anything.
      probeCandidates: context.authenticatedAddresses,
      credentials: { username: a.username, password: a.password }
    });
  },
  'auth.session-predictable': async (scanner, _target, context) => {
    const a = owner(context);
    if (!a) return inconclusive('Credentials are needed to sign in and compare the session identifiers issued.');
    return auth.checkSessionPredictable(scanner, {
      baseUrl: context.baseUrl,
      credentials: { username: a.username, password: a.password },
      testId: 'auth.session-predictable'
    });
  },
  'auth.session-fixation': async (scanner, _target, context) => {
    const a = owner(context);
    if (!a) return inconclusive('Credentials are needed to sign in with a planted identifier.');
    return auth.checkSessionFixation(scanner, {
      baseUrl: context.baseUrl,
      credentials: { username: a.username, password: a.password },
      probeCandidates: context.authenticatedAddresses
    });
  },
  'auth.default-credentials': async (scanner, _target, context) =>
    auth.checkDefaultCredentials(scanner, {
      baseUrl: context.baseUrl,
      configuredUsernames: [
        ...(context.configuredUsernames ?? []),
        ...[...context.identities.values()].map(identity => identity.username)
      ],
      probeCandidates: context.authenticatedAddresses
    }),
  'auth.session-lifetime': async (scanner, _target, context) => {
    const a = owner(context);
    if (!a) return inconclusive('Credentials are needed to read the declared session lifetime.');
    return auth.checkSessionLifetime(scanner, {
      baseUrl: context.baseUrl, credentials: { username: a.username, password: a.password },
      // The same pages the sign-in uses to find an anti-forgery token, for the same reason.
      tokenPages: context.authenticatedAddresses
    });
  },
  'auth.reset-reuse': async (scanner, target, context) => {
    const a = owner(context);
    if (!a) return inconclusive('A known account is needed to request a reset.');
    return auth.checkResetTokenReuse(scanner, {
      baseUrl: context.baseUrl, confirmPath: target.identifier, knownUser: a.username
    });
  },

  'api.mass-assignment': async (scanner, target, context) => {
    const a = owner(context);
    if (!a) return inconclusive('A signed-in identity owning an object is needed.');
    return api.checkMassAssignment(scanner, {
      baseUrl: context.baseUrl, path: target.identifier,
      actor: { ...asActor(a), resourceId: a.resourceId ?? '' }
    });
  },
  'api.input-validation': async (scanner, target, context) => {
    const a = owner(context);
    const field = target.parameters[0];
    if (!field) return inconclusive('No parameter was discovered on this endpoint to probe.');
    // The form's own request around each probe, so a refusal is about the field under test and
    // not about the fields left out, and a malformed value tried in each field it sends.
    const shape = requestShapeOf(target);
    return api.checkInputValidation(scanner, {
      baseUrl: context.baseUrl, path: target.identifier, field,
      alsoTry: target.parameters.slice(1),
      body: shape.body, contentType: shape.contentType, tokenField: shape.tokenField,
      actor: a ? asActor(a) : undefined
    });
  },
  'api.unsafe-method': async (scanner, target, context) => {
    const a = owner(context);
    return api.checkUnsafeMethods(scanner, {
      baseUrl: context.baseUrl,
      // The object deleted is one the check creates first, never one it found.
      createPath: target.identifier.replace(/\/\{[^}]+\}$/, ''),
      deletePath: target.identifier,
      actor: a ? asActor(a) : undefined
    });
  },
  'api.rate-limit': async (scanner, target, context) => {
    const a = owner(context);
    return api.checkRateLimit(scanner, {
      baseUrl: context.baseUrl, path: target.identifier,
      actor: a ? asActor(a) : undefined
    });
  },
  'api.error-disclosure': async (scanner, target, context) => {
    // With a session where one is available and without one where it is not: an endpoint
    // behind a login answers an anonymous probe with a redirect, and a redirect discloses
    // nothing. The check itself refuses a target with no identifier in it.
    const a = owner(context);
    return api.checkErrorDisclosure(scanner, {
      baseUrl: context.baseUrl, path: target.identifier,
      actor: a ? asActor(a) : undefined
    });
  },
  'api.excessive-data': async (scanner, target, context) => {
    const a = owner(context);
    return api.checkExcessiveData(scanner, {
      baseUrl: context.baseUrl, path: target.identifier,
      actor: a ? asActor(a) : undefined
    });
  },

  'xss.reflected': async (scanner, target, context) => {
    const parameter = target.parameters[0];
    if (!parameter) return inconclusive('No parameter was discovered on this page to reflect.');
    // With an identity where one is available: a search page behind a login answered the
    // anonymous probe with a redirect, and a redirect reflects nothing.
    return xss.checkReflectedXss(scanner, {
      baseUrl: context.baseUrl, path: target.identifier, parameter, identity: owner(context)
    });
  },
  /**
   * Stored XSS is written in one place and read in another.
   *
   * This asked for both at one address, and that is the shape of the lab rather than the shape
   * of the flaw: the XSS lab serves `POST /profile` and `GET /profile`, so the check passed
   * there and nowhere else. Across one container's runs it was dispatched 26 times against four
   * applications and stored nothing — 21 write-refused, 17 of those a 404, and 5 with no field.
   *
   * A write lives at a form's `action`; the value is read back on the screen the form is on.
   * The surface already carries that screen as the witness, put there for `authz.vertical`, so
   * it is used here rather than guessed. Where there is no witness the write address is read
   * back, which is the API case and what this always did.
   */
  'xss.stored': async (scanner, target, context) => {
    const field = target.parameters[0];
    const a = owner(context);
    if (!field) return inconclusive('No field was discovered on this page to store a marker in.');
    // The form's own request, so the write is one the application accepts, and the marker
    // tried in each field the form sends rather than only the first it happened to list.
    const shape = requestShapeOf(target);
    return xss.checkStoredXss(scanner, {
      baseUrl: context.baseUrl,
      writePath: target.identifier,
      readPath: target.witnessUrl ?? target.identifier,
      field, alsoTry: target.parameters.slice(1),
      alsoRead: readBackScreens(context.authenticatedPages ?? context.authenticatedAddresses),
      readers: readersOf(context, a),
      inbox: operatorInbox(),
      body: shape.body, contentType: shape.contentType, tokenField: shape.tokenField,
      actor: a ? asActor(a) : undefined
    });
  },
  /**
   * The one check that cannot be decided from a response.
   *
   * `location.hash` never reaches the server and the sink runs after load, so the vulnerable
   * and the corrected page can answer byte-identically. This drives a real browser and reports
   * only what executed — see `dom-xss.ts`.
   *
   * Without a browser it reports inconclusive. That is the whole point: a runner that answered
   * "nothing found" here would be reporting a clean result it has no basis for.
   */
  'xss.dom': async (scanner, target, context) => {
    if (!context.browser) {
      return inconclusive(
        'A browser is needed to decide DOM-based XSS and none was available. The sink runs in '
        + 'the page, so nothing about it can be read from a response.');
    }
    return checkDomXssInBrowser({
      scanner, context: context.browser,
      baseUrl: context.baseUrl, path: target.identifier, logger: context.logger
    });
  },

  'passive.browser-storage': async (scanner, target, context) => {
    if (!context.browser) {
      return inconclusive('A browser is needed to read what sign-in leaves in browser storage, and none was available.');
    }
    const a = owner(context);
    if (!a) return inconclusive('Credentials are needed to sign in and read what the application stores afterwards.');
    return checkBrowserStorage({
      scanner, context: context.browser, baseUrl: context.baseUrl, path: target.identifier,
      identity: { username: a.username, password: a.password, label: a.label }, logger: context.logger
    });
  },

  'injection.sql': async (scanner, target, context) => {
    const parameter = target.parameters[0];
    if (!parameter) return inconclusive('No parameter was discovered on this endpoint to probe.');
    // With a session where one is available, which is what reaches a parameter behind a
    // sign-in. These three sent no credentials at all, so on an application whose search is
    // behind a login every probe was answered with the same redirect and there was no
    // difference to measure.
    const a = owner(context);
    return injection.checkSqlInjection(scanner, {
      baseUrl: context.baseUrl, path: target.identifier, parameter,
      ...(a ? { actor: asActor(a) } : {})
    });
  },
  'injection.nosql': async (scanner, target, context) => injection.checkNoSqlInjection(scanner, {
    baseUrl: context.baseUrl, path: target.identifier
  }),
  'injection.command': async (scanner, target, context) => {
    const parameter = target.parameters[0];
    if (!parameter) return inconclusive('No parameter was discovered on this endpoint to probe.');
    // With a session where one is available, which is what reaches a parameter behind a
    // sign-in. These three sent no credentials at all, so on an application whose search is
    // behind a login every probe was answered with the same redirect and there was no
    // difference to measure.
    const a = owner(context);
    return injection.checkCommandInjection(scanner, {
      baseUrl: context.baseUrl, path: target.identifier, parameter,
      ...(a ? { actor: asActor(a) } : {})
    });
  },
  'injection.xml': async (scanner, target, context) => {
    const a = owner(context);
    const shape = requestShapeOf(target);
    return injection.checkXmlEntityExpansion(scanner, {
      baseUrl: context.baseUrl, path: target.identifier,
      method: (target.httpMethod ?? 'POST').toUpperCase(),
      fields: [...new Set([...target.parameters, ...Object.keys(shape.body)])],
      ...(a ? { actor: asActor(a) } : {}),
      testId: 'injection.xml'
    });
  },
  'injection.ldap-xpath': async (scanner, target, context) => {
    const parameter = target.parameters[0];
    if (!parameter) return inconclusive('No parameter was discovered on this endpoint to probe.');
    const a = owner(context);
    return injection.checkLdapXpathInjection(scanner, {
      baseUrl: context.baseUrl, path: target.identifier, parameter,
      ...(a ? { actor: asActor(a) } : {}),
      testId: 'injection.ldap-xpath'
    });
  },
  'request.host-header': async (scanner, target, context) => {
    // As the owner where the page needs a session, so the page that is built is the real one
    // and not the redirect every protected page answers a stranger with.
    const a = target.requiresAuthentication ? owner(context) : null;
    return request.checkHostHeaderInjection(scanner, {
      baseUrl: context.baseUrl, path: target.identifier,
      ...(a ? { actor: asActor(a) } : {})
    });
  },
  'injection.path': async (scanner, target, context) => {
    // The surface offers this only where a parameter is named like a file; probe that one,
    // not whichever happened to be first.
    const parameter = target.parameters.find(p => injection.FILE_PARAMETER.test(p));
    if (!parameter) return inconclusive('No parameter on this address is named like a file, so there was nothing to read a file through.');
    const a = owner(context);
    return injection.checkPathTraversal(scanner, {
      baseUrl: context.baseUrl, path: target.identifier, parameter,
      ...(a ? { actor: asActor(a) } : {})
    });
  },
  'injection.template': async (scanner, target, context) => {
    const parameter = target.parameters[0];
    if (!parameter) return inconclusive('No parameter was discovered on this endpoint to probe.');
    // With a session where one is available, which is what reaches a parameter behind a
    // sign-in. These three sent no credentials at all, so on an application whose search is
    // behind a login every probe was answered with the same redirect and there was no
    // difference to measure.
    const a = owner(context);
    return injection.checkTemplateInjection(scanner, {
      baseUrl: context.baseUrl, path: target.identifier, parameter,
      ...(a ? { actor: asActor(a) } : {})
    });
  },

  'request.csrf': async (scanner, target, context) => {
    const a = owner(context);
    if (!a) {
      return inconclusive('No signed-in identity was obtained, so there was nobody to forge a '
        + 'cross-site request on behalf of.');
    }
    if (!a.cookie) {
      return inconclusive(noCrossSiteRequestToForge(a, 'there is no cross-site request here for an '
        + 'anti-forgery token to defend'));
    }
    const shape = requestShapeOf(target);
    return request.checkCsrfToken(scanner, {
      baseUrl: context.baseUrl, path: target.identifier,
      session: { cookie: a.cookie, csrf: a.csrf },
      body: shape.body, contentType: shape.contentType, tokenField: shape.tokenField
    });
  },
  'request.origin': async (scanner, target, context) => {
    const a = owner(context);
    if (!a) {
      return inconclusive('No signed-in identity was obtained, so varying the origin would compare '
        + 'two anonymous requests and establish nothing.');
    }
    if (!a.cookie) {
      return inconclusive(noCrossSiteRequestToForge(a, 'varying the origin would compare two '
        + 'requests neither of which carries credentials'));
    }
    const shape = requestShapeOf(target);
    return request.checkOriginValidation(scanner, {
      baseUrl: context.baseUrl, path: target.identifier,
      session: { cookie: a.cookie, csrf: a.csrf },
      body: shape.body, contentType: shape.contentType, tokenField: shape.tokenField
    });
  },
  'request.upload': async (scanner, target, context) => {
    const a = owner(context);
    return request.checkUploadRestrictions(scanner, {
      baseUrl: context.baseUrl, path: target.identifier,
      actor: a ? asActor(a) : undefined
    });
  },
  'request.safe-verb-state-change': async (scanner, target, context) => {
    // The lowest-privilege signed-in identity available, because "a GET changes state" is a
    // worse finding when the caller holds no privilege at all. With only one identity the
    // check runs as that one and says so in the finding's observedAsRole.
    const a = readOnly(context) ?? intruder(context) ?? owner(context);
    if (!a) {
      return inconclusive('A signed-in identity is needed: an anonymous GET that is refused says '
        + 'nothing about whether a safe verb changes state for someone who is signed in.');
    }
    if (!target.witnessUrl) {
      return inconclusive('Not evaluated: this check establishes a state change by reading a page '
        + 'before and after the request, and discovery recorded no page this address was seen '
        + 'from. Without one the only thing to read is the request\'s own response, which says '
        + 'what the application chose to say rather than what it did.');
    }
    return request.checkStateChangeBySafeVerb(scanner, {
      baseUrl: context.baseUrl,
      path: target.identifier,
      witnessPath: target.witnessUrl,
      actor: asActor(a)
    });
  },
  'request.redirect': async (scanner, target, context) => {
    const parameter = target.parameters.find(p => REDIRECTISH.has(p.toLowerCase()))
      ?? target.parameters[0];
    if (!parameter) return inconclusive('No destination parameter was discovered on this endpoint.');
    return request.checkOpenRedirect(scanner, {
      baseUrl: context.baseUrl, path: target.identifier, parameter
    });
  },
  'request.header-injection': async (scanner, target, context) => {
    const parameter = target.parameters.find(p => REDIRECTISH.has(p.toLowerCase()))
      ?? target.parameters[0];
    if (!parameter) return inconclusive('No destination parameter was discovered on this endpoint.');
    return request.checkHeaderInjection(scanner, {
      baseUrl: context.baseUrl, path: target.identifier, parameter
    });
  },
  'request.ssrf': async (scanner, target, context) => {
    // A form posts its address with a session and a token, which a signed-out GET with the
    // address in the query never reaches (UR_D09: the timetable import answered that GET 404).
    // It is submitted through its page instead, as a person would.
    if (target.witnessUrl && (target.httpMethod ?? 'GET').toUpperCase() === 'POST') {
      const a = owner(context);
      return logic.checkSsrfForm(scanner, { baseUrl: context.baseUrl, page: target.witnessUrl, actor: a ? asActor(a) : null, testId: 'request.ssrf' });
    }
    const parameter = target.parameters.find(p => REDIRECTISH.has(p.toLowerCase()))
      ?? target.parameters[0];
    if (!parameter) return inconclusive('No destination parameter was discovered on this endpoint.');
    return request.checkSsrf(scanner, {
      baseUrl: context.baseUrl, path: target.identifier, parameter
      // allowMetadataPayloads stays false. Cloud metadata is never probed by default, and a
      // worker is the last place to make that an implicit decision.
    });
  },

  'passive.cache-control': async (scanner, target, context) => {
    const a = owner(context);
    return passive.checkCacheablePrivatePage(scanner, url(context.baseUrl, target.identifier),
      { actor: a ? asActor(a) : null, testId: 'passive.cache-control' });
  },
  'passive.session-in-url': async (scanner, target, context) => {
    const a = owner(context);
    return passive.checkSessionInUrl(scanner, url(context.baseUrl, target.identifier),
      { actor: a ? asActor(a) : null, testId: 'passive.session-in-url' });
  },
  'passive.password-change': async (scanner, target, context) => {
    const a = owner(context);
    return passive.checkPasswordChangeWithoutCurrent(scanner, url(context.baseUrl, target.identifier),
      { actor: a ? asActor(a) : null, testId: 'passive.password-change' });
  },
  'auth.reauth-sensitive': async (scanner, target, context) => {
    const a = owner(context);
    return logic.checkSensitiveChangeWithoutPassword(scanner, { baseUrl: context.baseUrl, page: target.identifier, actor: a ? asActor(a) : null, testId: 'auth.reauth-sensitive' });
  },
  'auth.sessions-after-password-change': async (scanner, target, context) => {
    const a = owner(context);
    if (!a?.password) return inconclusive('An account with a known password is needed to change it and put it back.');
    return logic.checkSessionsAfterPasswordChange(scanner, {
      baseUrl: context.baseUrl, page: target.identifier, witness: target.witnessUrl ?? context.mappedPaths?.find(p => p !== target.identifier) ?? '/',
      username: a.username, password: a.password, testId: 'auth.sessions-after-password-change'
    });
  },
  'auth.common-password': async (scanner, target, context) => {
    const a = owner(context);
    if (!a?.password) return inconclusive('An account with a known password is needed to change it and put it back.');
    return logic.checkCommonPasswordAccepted(scanner, {
      baseUrl: context.baseUrl, page: target.identifier, username: a.username, password: a.password, testId: 'auth.common-password'
    });
  },
  'request.websocket-messages': async (scanner, _target, context) =>
    websocket.checkSocketMessageRights(scanner, {
      baseUrl: context.baseUrl, rules: context.socketRules ?? [],
      identities: [...context.identities.values()].map(i => ({ ...asActor(i), role: i.role })),
      testId: 'request.websocket-messages'
    }),
  'auth.reset-host': async (scanner, _target, context) => {
    const a = owner(context);
    if (!a) return inconclusive('A configured account is needed whose reset email can be read.');
    return logic.checkResetHostPoisoning(scanner, {
      baseUrl: context.baseUrl, pages: (context.mappedPaths ?? []).filter(p => !p.includes('{')),
      email: a.username, inbox: operatorInbox(), testId: 'auth.reset-host',
      // FUN-056: with the password, the reset is finished through its link and the original put back.
      password: a.password ?? null, username: a.username
    });
  },
  'auth.signup-verify': async (scanner, _target, context) =>
    logic.checkSignUpVerification(scanner, {
      baseUrl: context.baseUrl, pages: (context.mappedPaths ?? []).filter(p => !p.includes('{')),
      inbox: operatorInbox(), testId: 'auth.signup-verify'
    }),
  // A page listing where the account is signed in, by the words of its address.
  'request.mail-header': async (scanner, _target, context) =>
    logic.checkMailHeaderInjection(scanner, {
      baseUrl: context.baseUrl, pages: (context.mappedPaths ?? []).filter(p => !p.includes('{')),
      inbox: operatorInbox(), testId: 'request.mail-header'
    }),
  'auth.session-revoke': async (scanner, _target, context) => {
    const a = owner(context);
    if (!a?.password) return inconclusive('An account with a known password is needed to sign in twice.');
    const sessionsPage = (context.mappedPaths ?? []).find(p => !p.includes('{') && /(^|\/)(sessions|active-sessions|devices|signed-in|where-signed-in|login-activity)(\/|$|\?)/i.test(p)) ?? null;
    return logic.checkSessionRevocation(scanner, {
      baseUrl: context.baseUrl, username: a.username, password: a.password,
      witness: context.authenticatedPages?.[0] ?? null, sessionsPage, testId: 'auth.session-revoke'
    });
  },
  'auth.session-limits': async (scanner, _target, context) => {
    const a = owner(context);
    if (!a?.password) return inconclusive('An account with a known password is needed to start a session to wait out.');
    return logic.checkSessionLimits(scanner, {
      baseUrl: context.baseUrl, username: a.username, password: a.password,
      witness: context.authenticatedPages?.[0] ?? null,
      idleSeconds: context.sessionLimits?.idleSeconds ?? null, absoluteSeconds: context.sessionLimits?.absoluteSeconds ?? null,
      testId: 'auth.session-limits'
    });
  },
  'auth.second-factor': async (scanner, _target, context) => {
    const a = owner(context);
    if (!a?.password) return inconclusive('An account with a known password is needed to reach the code step.');
    return logic.checkSecondFactor(scanner, {
      baseUrl: context.baseUrl, username: a.username, password: a.password,
      witnesses: (context.mappedPaths ?? []).filter(p => !/sign|log-?in|logout|auth|verify|otp|register|forgot|reset/i.test(p)),
      totpSecret: a.totpSecret ?? null, testId: 'auth.second-factor'
    });
  },
  'auth.refresh-rotation': async (scanner, _target, context) => {
    const a = owner(context);
    if (!a?.password) return inconclusive('An account with a known password is needed to obtain a refresh token.');
    return oauth.checkRefreshRotation(scanner, context.baseUrl, { username: a.username, password: a.password, testId: 'auth.refresh-rotation' });
  },
  'auth.oauth': async (scanner, target, context) =>
    oauth.checkOAuthAuthorize(scanner, context.baseUrl, {
      pages: [target.identifier, ...(context.mappedPaths ?? []).filter(p => /sign|log|auth|account/i.test(p))].slice(0, 4),
      testId: 'auth.oauth'
    }),
  'passive.version': async (scanner, target, context) =>
    passive.checkVersionDisclosure(scanner, url(context.baseUrl, target.identifier), 'passive.version',
      { advisories: operatorAdvisories() }),
  'passive.script-inventory': async (scanner, target, context) =>
    scripts.checkScriptInventory(scanner, url(context.baseUrl, target.identifier),
      { inventory: operatorScriptInventory(), testId: 'passive.script-inventory' }),
  'passive.backup-files': async (scanner, target, context) =>
    passive.checkBackupFiles(scanner, url(context.baseUrl, target.identifier), 'passive.backup-files'),
  // Read as the account the scan holds, so a page behind a sign-in is reviewed for its own
  // scripts and the routes they name are asked as that account.
  'passive.script-review': async (scanner, target, context) => {
    const identity = owner(context);
    return review.checkScriptReview(scanner, url(context.baseUrl, target.identifier),
      { testId: 'passive.script-review', headers: authHeaders(identity), label: identity ? identity.label ?? identity.username ?? null : null });
  },
  'passive.document-metadata': async (scanner, target, context) =>
    review.checkDocumentMetadata(scanner, url(context.baseUrl, target.identifier),
      { testId: 'passive.document-metadata', headers: authHeaders(owner(context)) }),
  'passive.sri': async (scanner, target, context) =>
    passive.checkSubresourceIntegrity(scanner, url(context.baseUrl, target.identifier), 'passive.sri'),
  'passive.cleartext': async (scanner, target, context) =>
    passive.checkCleartextCredentials(scanner, url(context.baseUrl, target.identifier), 'passive.cleartext'),
  'passive.headers': async (scanner, target, context) =>
    passive.checkSecurityHeaders(scanner, url(context.baseUrl, target.identifier), 'passive.headers'),
  // Given an identity, this check signs in and judges the cookies the authentication
  // response sets, once per way the form will authenticate. Without one it can only read the
  // page under test, which is close to the only request that issues no session cookie — so a
  // scan configured with no credentials reports the check inconclusive rather than clean.
  'passive.cookies': async (scanner, target, context) => {
    const identity = owner(context);
    return passive.checkCookies(
      scanner, url(context.baseUrl, target.identifier), 'passive.cookies',
      {
        baseUrl: context.baseUrl,
        credentials: identity?.username
          ? { username: identity.username, password: identity.password }
          : undefined
      });
  },
  'passive.cors': async (scanner, target, context) =>
    passive.checkCors(scanner, url(context.baseUrl, target.identifier), 'passive.cors'),
  // Read as a signed-in identity where the job carries one. Anonymously, this check
  // examined whatever an application shows a stranger — on anything behind a sign-in, the
  // sign-in page — and reported it clean. The data worth finding is the data a user sees.
  'passive.sensitive-data': async (scanner, target, context) => {
    const identity = owner(context);
    return passive.checkSensitiveData(
      scanner, url(context.baseUrl, target.identifier), 'passive.sensitive-data',
      { headers: authHeaders(identity) });
  },
  'api.graphql-introspection': async (scanner, _target, context) => {
    const a = owner(context);
    return passive.checkGraphqlIntrospection(scanner, context.baseUrl,
      { actor: a ? asActor(a) : null, testId: 'api.graphql-introspection' });
  },
  'api.graphql-limits': async (scanner, _target, context) => {
    const a = owner(context);
    return passive.checkGraphqlLimits(scanner, context.baseUrl,
      { actor: a ? asActor(a) : null, testId: 'api.graphql-limits' });
  },
  'request.websocket-origin': async (scanner, target, context) => {
    const a = owner(context);
    if (!a) return inconclusive('A signed-in account is needed: the question is whether another site can open a socket with its session.');
    return websocket.checkWebSocketOrigin(scanner, { baseUrl: context.baseUrl, actor: asActor(a), testId: 'request.websocket-origin',
      observed: target.socketPaths ?? [] });
  },
  'passive.https-redirect': async (scanner, _target, context) =>
    passive.checkHttpsRedirect(scanner, context.baseUrl, { testId: 'passive.https-redirect' }),
  'passive.source-maps': async (scanner, target, context) =>
    passive.checkSourceMaps(scanner, url(context.baseUrl, target.identifier), 'passive.source-maps'),
  'passive.vulnerable-libraries': async (scanner, target, context) =>
    passive.checkVulnerableLibraries(scanner, url(context.baseUrl, target.identifier), 'passive.vulnerable-libraries'),
  'passive.serialised-objects': async (scanner, target, context) =>
    passive.checkSerialisedObjects(scanner, url(context.baseUrl, target.identifier), 'passive.serialised-objects'),
  'passive.storage-listing': async (scanner, target, context) =>
    passive.checkStorageListing(scanner, url(context.baseUrl, target.identifier), 'passive.storage-listing'),
  // One wrong attempt for the configured account, through the sign-in form this surface is.
  'passive.host-variants': async (scanner, _target, context) =>
    variants.checkHostVariants(scanner, context.baseUrl, { testId: 'passive.host-variants' }),
  'passive.old-api-versions': async (scanner, _target, context) =>
    variants.checkOldApiVersions(scanner, context.baseUrl, { endpoints: context.endpointPaths ?? [], testId: 'passive.old-api-versions' }),
  // A refused page, signed out, under other spellings; the signed-in reading is what the
  // protected content looks like, so the check can recognise it in a variant's answer.
  'authz.path-variants': async (scanner, target, context) => {
    const a = owner(context);
    if (!a) return inconclusive('No account signed in, so the protected page could not be read to recognise it under another spelling.');
    let path: string;
    try { path = new URL(target.identifier, context.baseUrl).pathname; } catch { return inconclusive(`${target.identifier} is not an address.`); }
    return variants.checkPathVariants(scanner, context.baseUrl, { path, actor: asActor(a), testId: 'authz.path-variants' });
  },
  // A nonexistent account name, so the guesses never count against a real account's lockout.
  // Headers and the session's own cookies, on the application's root and signed in where an
  // account is configured, so the cookies sent are the ones the application issued.
  'injection.sql-headers': async (scanner, target, context) => {
    const a = owner(context);
    return injection.checkSqlInjectionInHeaders(scanner, {
      baseUrl: context.baseUrl, path: target.identifier, actor: a ? asActor(a) : null, testId: 'injection.sql-headers'
    });
  },
  // Offered on a form that declares a file field: its page (the witness) is read for the form,
  // and the four inert files are posted to the form's address through it.
  'request.active-content-upload': async (scanner, target, context) => {
    const a = owner(context);
    return request.checkActiveContentUpload(scanner, {
      baseUrl: context.baseUrl, path: target.identifier, witnessPath: target.witnessUrl ?? null, actor: a ? asActor(a) : null,
      testId: 'request.active-content-upload'
    });
  },
  'api.page-size': async (scanner, target, context) => {
    const a = target.requiresAuthentication ? owner(context) : null;
    return limits.checkPageSizeLimit(scanner, { baseUrl: context.baseUrl, path: target.identifier, actor: a ? asActor(a) : null, testId: 'api.page-size' });
  },
  'api.payload-limit': async (scanner, target, context) => {
    const a = target.requiresAuthentication ? owner(context) : null;
    const shape = requestShapeOf(target);
    return limits.checkPayloadLimit(scanner, {
      baseUrl: context.baseUrl, path: target.identifier, method: (target.httpMethod ?? 'POST').toUpperCase(),
      actor: a ? asActor(a) : null, sample: shape.body, statedLimitBytes: context.requestLimitBytes ?? null, testId: 'api.payload-limit'
    });
  },
  'passive.guessed-files': async (scanner, _target, context) =>
    limits.checkGuessedFiles(scanner, context.baseUrl, { fileUrls: [...(context.mappedPaths ?? []), ...(context.endpointPaths ?? [])], testId: 'passive.guessed-files' }),
  // Both submit the form through the page it was found on, so they need that page.
  'request.client-price': async (scanner, target, context) => {
    if (!target.witnessUrl) return inconclusive('No page was recorded carrying this form, so it could not be submitted as a person would.');
    const a = owner(context);
    return logic.checkClientDecidedPrice(scanner, { baseUrl: context.baseUrl, page: target.witnessUrl, actor: a ? asActor(a) : null, testId: 'request.client-price' });
  },
  'api.form-rate': async (scanner, target, context) => {
    if (!target.witnessUrl) return inconclusive('No page was recorded carrying this form, so it could not be submitted as a person would.');
    const a = owner(context);
    // A sign-up or reset is asked as a visitor, which is who uses them; a code form as the account.
    return logic.checkFormSubmissionRate(scanner, { baseUrl: context.baseUrl, page: target.witnessUrl,
      actor: a && /verify|otp|code|2fa|mfa/i.test(target.witnessUrl) ? asActor(a) : null, testId: 'api.form-rate' });
  },
  'request.hidden-field': async (scanner, target, context) => {
    if (!target.witnessUrl) return inconclusive('No page was recorded carrying this form, so it could not be submitted as a person would.');
    const a = owner(context);
    return logic.checkHiddenFieldTrusted(scanner, { baseUrl: context.baseUrl, page: target.witnessUrl, actor: a ? asActor(a) : null, testId: 'request.hidden-field' });
  },
  'request.decimals': async (scanner, target, context) => {
    if (!target.witnessUrl) return inconclusive('No page was recorded carrying this form, so it could not be submitted as a person would.');
    const a = owner(context);
    return logic.checkDecimalsKept(scanner, { baseUrl: context.baseUrl, page: target.witnessUrl, actor: a ? asActor(a) : null, testId: 'request.decimals' });
  },
  'auth.undeclared-signin': async (scanner, _target, context) =>
    variants.checkUndeclaredSignIn(scanner, context.baseUrl, { declared: context.mappedPaths ?? [], testId: 'auth.undeclared-signin' }),
  'auth.password-echo': async (scanner, target, context) => {
    const a = owner(context);
    if (!a) return inconclusive('A known account name is needed to make one failed sign-in for a real account.');
    let signInPath: string | null = null;
    try { signInPath = new URL(target.identifier, context.baseUrl).pathname; } catch { signInPath = null; }
    return auth.checkPasswordEcho(scanner, { baseUrl: context.baseUrl, signInPath, knownUser: a.username, testId: 'auth.password-echo' });
  },
  // Destructive: the scope guard refuses it unless destructive testing is authorised and the
  // caller may run it, and the result then says it was not run.
  // Once per application, from the root: TRACE there, SEARCH there and at up to five mapped API addresses.
  'api.method-handling': async (scanner, target, context) => {
    const a = owner(context);
    const api = (context.mappedPaths ?? []).filter(p => /^\/(api|v\d+|rest)\b/i.test(p) && !/\{[^}]*\}/.test(p));
    return pollution.checkMethodHandling(scanner, { baseUrl: context.baseUrl, paths: [target.identifier, ...api.slice(0, 5)],
      actor: a ? asActor(a) : null, testId: 'api.method-handling' });
  },
  'api.error-shape': async (scanner, _target, context) => {
    const a = owner(context);
    return consistency.checkErrorShape(scanner, { baseUrl: context.baseUrl, paths: context.mappedPaths ?? [],
      actor: a ? asActor(a) : null, testId: 'api.error-shape' });
  },
  // As the account whose record the address writes: for a template, the owner's declared record.
  'api.stale-write': async (scanner, target, context) => {
    const a = owner(context);
    if (!a) return inconclusive('A signed-in account that can write its own record is needed.');
    const templated = /\{[^}]*\}/.test(target.identifier);
    const reference = templated ? referencesOf(a)[0] : undefined;
    if (templated && !reference) return inconclusive(`Writing a record needs one ${a.label} is declared to own, and none was declared. Give the identity a resourceId.`);
    return consistency.checkStaleWrite(scanner, { baseUrl: context.baseUrl, path: target.identifier.replace(/\{[^}]*\}/, '{id}'),
      method: (target.httpMethod ?? 'PUT').toUpperCase(), actor: { ...asActor(a), resourceId: reference ?? '' }, testId: 'api.stale-write' });
  },
  'request.parameter-pollution': async (scanner, target, context) => {
    const parameter = target.parameters[0];
    if (!parameter) return inconclusive('No parameter was discovered on this endpoint to send twice.');
    const a = owner(context);
    return pollution.checkParameterPollution(scanner, { baseUrl: context.baseUrl, path: target.identifier, parameter,
      actor: a ? asActor(a) : null, testId: 'request.parameter-pollution' });
  },
  // The endpoint's own JSON sample under two other labels. Without a sample there is no body to relabel.
  'request.content-type': async (scanner, target, context) => {
    const a = owner(context);
    const shape = requestShapeOf(target);
    return pollution.checkContentTypeConfusion(scanner, { baseUrl: context.baseUrl, path: target.identifier,
      method: (target.httpMethod ?? 'POST').toUpperCase(), body: Object.keys(shape.body).length > 0 ? shape.body : null,
      actor: a ? asActor(a) : null, testId: 'request.content-type' });
  },
  'api.prototype-pollution': async (scanner, target, context) => {
    const a = owner(context);
    const shape = requestShapeOf(target);
    return api.checkPrototypePollution(scanner, {
      baseUrl: context.baseUrl, path: target.identifier, method: (target.httpMethod ?? 'POST').toUpperCase(),
      readPath: target.witnessUrl ?? null, body: shape.body,
      actor: a ? asActor(a) : undefined, testId: 'api.prototype-pollution'
    });
  },
  // The form's own request, as the stored-XSS check sends it, and the exports found on the
  // screens a stored value is read back on.
  'request.csv-injection': async (scanner, target, context) => {
    const field = target.parameters[0];
    if (!field) return inconclusive('No field was discovered on this form to store a value in.');
    const a = owner(context);
    const shape = requestShapeOf(target);
    return request.checkCsvInjection(scanner, {
      baseUrl: context.baseUrl, writePath: target.identifier, field, alsoTry: target.parameters.slice(1),
      body: shape.body, contentType: shape.contentType, tokenField: shape.tokenField,
      readPaths: [target.witnessUrl ?? target.identifier,
        ...readBackScreens(context.authenticatedPages ?? context.authenticatedAddresses)],
      actor: a ? asActor(a) : undefined, testId: 'request.csv-injection'
    });
  },
  'passive.tls': async (scanner, _target, context) =>
    transport.checkTls(scanner, context.baseUrl, { testId: 'passive.tls' }),
  'passive.dangling-dns': async (scanner, _target, context) =>
    dnsRecords.checkDanglingDns(scanner, context.baseUrl, { testId: 'passive.dangling-dns' }),
  'passive.misconfiguration': async (scanner, _target, context) =>
    passive.checkMisconfiguration(scanner, context.baseUrl, 'passive.misconfiguration'),
  // Read as a signed-in identity, for the same reason sensitive-data is: the forms that
  // collect personal data are behind the sign-in, and a stranger is shown the login page.
  'passive.pii-in-url': async (scanner, target, context) => {
    const identity = owner(context);
    return passive.checkPersonalDataInUrl(
      scanner, url(context.baseUrl, target.identifier), 'passive.pii-in-url',
      { headers: authHeaders(identity) });
  }
};

const REDIRECTISH = new Set([
  'url', 'uri', 'next', 'redirect', 'redirecturl', 'returnurl', 'return_to', 'continue',
  'callback', 'dest', 'destination', 'target', 'link', 'fetch', 'image', 'src', 'path'
]);

/**
 * Where a check's probe goes, by the same rule every check in the engine uses.
 *
 * This concatenated the target's absolute path onto the base URL, which is right only
 * while the base URL has no path of its own. Registered against
 * `http://host/schedule` — an application whose landing screen is not `/` — it produced
 * `http://host/schedule/patients`, and the twelve missing-header findings a scan of that
 * target raised all named URLs that do not exist. The engine's own forty-three sites had
 * the same fault and were fixed; this one is the worker's copy of it.
 */
const url = (baseUrl: string, path: string): string =>
  path.startsWith('http') ? path : at(baseUrl, path.startsWith('/') ? path : `/${path}`);

/** The checks this worker can run, so the control plane never selects one it cannot. */
export const RUNNABLE_CHECKS: string[] = Object.keys(RUNNERS);
