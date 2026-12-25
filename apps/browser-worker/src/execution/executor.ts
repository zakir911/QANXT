import { mkdir, rm } from 'node:fs/promises';
import { withDriver } from './driver-version.js';
import { configuredInbox } from './notify-oracle.js';
import type { FigureStore } from './recorded-figures-oracle.js';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import type {
  AccessibilityResult, AuthConfig, VisualComparison,
  ActionResultReport, ExecutionCompletionReport, ExecutionJob, ExecutionStatus,
  ExecutionStepPlan, HealingEventReport, LocatorDescriptor
} from '@qa-nxt/shared-types';
import { ASSERTION_ACTIONS, describeLocator } from '@qa-nxt/shared-types';
import { buildLocator } from '../browser/locator-resolver.js';
import { contextAuthOptions, performLogin } from '../browser/authenticator.js';
import { CONCURRENT_SESSION, checkSessionSurvivesLoad, navigateInApp, performLogout, sessionGate, sessionKey } from '../browser/session.js';
import type { BrowserPool } from '../browser/browser-pool.js';
import { LocatorHealer } from '../healing/healer.js';
import { SecretMasker } from '../security/masker.js';
import type { Logger } from '../util/logger.js';
import { ActionError, PreconditionNotMetError, evaluateAssertion, runAction, type ActionContext } from './action-runner.js';
import { InconclusiveError, textDigest } from './form-oracles.js';
import type { BaselineStore } from './visual-runner.js';
import {
  ApiRequestSession, ApiStatusError, ApiTransportError, evaluateResponseAssertion,
  isResponseAssertion, performApiRequest,
  type ApiRequestContextOptions, type ApiRequestOutcome
} from './api-runner.js';
import { EvidenceCollector } from './evidence-collector.js';

/**
 * Runs one test case end to end in an isolated browser context.
 *
 * The shape of this file is the product's central claim: a plan arrives already validated,
 * the engine executes it deterministically, every step produces evidence, a broken locator
 * is a first-class recoverable event rather than a crash, and the verdict is whatever
 * actually happened. Nothing here decides that a failing test "really" passed.
 */

export interface ExecutorOptions {
  workerId: string;
  artifactRoot: string;
  onActionCompleted?: (result: ActionResultReport) => void | Promise<void>;
  onProgress?: (message: string, stepIndex: number, stepCount: number) => void | Promise<void>;
  /**
   * Where visual baselines live.
   *
   * Passed in rather than built here because it talks to the control plane, and an
   * executor that knew how to do that would be an executor that could not be run against
   * a local directory in a test.
   */
  visualStore?: BaselineStore;
  /** DAT-011: where recorded figures are kept. Passed in for the same reason as visualStore. */
  figureStore?: FigureStore;
}

export class TestExecutor {
  constructor(
    private readonly pool: BrowserPool,
    private readonly logger: Logger
  ) {}

  async execute(job: ExecutionJob, options: ExecutorOptions, signal?: AbortSignal): Promise<ExecutionCompletionReport> {
    const startedAt = new Date();
    const executionDir = join(options.artifactRoot, job.executionId);
    await mkdir(executionDir, { recursive: true });

    const masker = new SecretMasker()
      .withLiterals(Object.values(job.secrets))
      .withLiteral(job.auth.password)
      .withLiteral(job.auth.bearerToken)
      .withLiteral(job.auth.otpValue);

    const collector = new EvidenceCollector(executionDir, masker, this.logger);
    const healer = new LocatorHealer(job.healing, this.logger);
    const actions: ActionResultReport[] = [];
    const healingEvents: HealingEventReport[] = [];

    let context: BrowserContext | undefined;
    // E2E-002: one context per other account a step acts as, closed with the test's own.
    const actorContexts: BrowserContext[] = [];
    let page: Page | undefined;
    // The application's session gate, left when the job is over; and whether this job signed in.
    let leaveSession: (() => void) | undefined;
    let signedIn = false;
    // One HTTP client for the whole test, so a sequence of API calls behaves like a
    // sequence of calls from one client rather than from a dozen strangers.
    const apiSession = new ApiRequestSession();
    let status: ExecutionStatus = 'running';
    let errorMessage: string | undefined;
    let errorStack: string | undefined;
    let stepsPassed = 0;
    let stepsFailed = 0;
    let stepsSkipped = 0;
    let skippedBecause: string | undefined;
    let stepsHealed = 0;
    let browserVersion = '';
    let tracePath: string | undefined;

    try {
      browserVersion = withDriver(await this.pool.version(job.browser));

      // Credentials may arrive as ${secret:...} references, exactly like step values.
      // They are resolved once, here, and never written to the job record or to evidence.
      const auth = {
        ...job.auth,
        username: resolveReference(job.auth.username, job),
        password: resolveReference(job.auth.password, job),
        bearerToken: resolveReference(job.auth.bearerToken, job)
      };
      masker.withLiterals([auth.password, auth.bearerToken]);
      masker.withLiterals((job.actors ?? []).map(a => a.password));

      context = await this.pool.createContext(job.browser, {
        watch: job.headless === false,
        defaultTimeoutMs: job.defaultTimeoutMs,
        navigationTimeoutMs: Math.max(job.defaultTimeoutMs, 30_000),
        videoDir: job.capture.video ? join(executionDir, 'video') : undefined,
        ...contextAuthOptions(auth)
      });

      if (job.capture.trace) {
        await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
      }

      // A test that only calls APIs still runs in a browser context, because that is
      // where the session, the allowlist and the evidence collector live. The page is
      // what it can do without: opening one costs a second and a process, and an API
      // test that never inherits a UI session has no use for it.
      if (needsPage(job)) {
        page = await context.newPage();
        collector.attach(page);
      } else {
        this.logger.info('No page opened: every step in this test calls an API directly.', { executionId: job.executionId });
      }

      // A test that signs in for itself must not be signed in for.
      //
      // The recorder captures the sign-in a person performed — that is why it substitutes
      // ${secret:...} for the password field — so an imported journey usually begins at the
      // login page. Signing in first and then replaying those steps breaks on every
      // application that redirects an authenticated visitor away from its login screen,
      // which is most of them (BUG-0009). When the test starts by navigating to the
      // configured login URL, it means to do this itself.
      const testSignsInItself = auth.strategy === 'formLogin'
        && auth.loginUrl !== undefined
        && startsAtLoginPage(job.steps, auth.loginUrl);

      if (testSignsInItself) {
        this.logger.info('Skipping the configured sign-in: this test starts at the login page and signs in itself.', { executionId: job.executionId });
      }

      if (auth.strategy === 'formLogin' && !testSignsInItself && page) {
        // One application, one test account: join its sessions, and once it is known to
        // allow only one, wait for the others to finish first.
        const key = sessionKey(auth);
        // Already one at a time when this job started: then it holds the only slot.
        const exclusive = sessionGate.isSingle(key);
        leaveSession = await sessionGate.enter(key);
        const loginOptions = { navigationTimeoutMs: Math.max(job.defaultTimeoutMs, 30_000), actionTimeoutMs: job.defaultTimeoutMs };
        let login = await performLogin(page, auth, loginOptions);
        if (!login.succeeded && CONCURRENT_SESSION.test(login.message) && !exclusive) {
          this.logger.info('The application refused a second session; waiting for its other sessions to end, then signing in again.', { executionId: job.executionId });
          leaveSession = await sessionGate.becomeExclusive(key, leaveSession);
          login = await performLogin(page, auth, loginOptions);
        }
        if (login.succeeded) signedIn = true;
        if (!login.succeeded) {
          // Not a test failure: the test never got a chance to run. Reporting it as one
          // would attribute an environment problem to the application under test.
          status = 'blocked';
          errorMessage = `Preconditions were not met — ${masker.maskText(login.message)}`;
          await collector.screenshot(page, 'login-failure', true);
          throw new PreconditionError(errorMessage);
        }
      }

      // An application whose session lives in the page's memory is signed out by loading
      // any page by its address; its tests move through it from inside instead.
      const inApp = signedIn && page
        ? !(await sessionGate.survivesLoad(sessionKey(auth), () => checkSessionSurvivesLoad(page!, auth, Math.max(job.defaultTimeoutMs, 15_000))))
        : false;
      if (inApp) {
        this.logger.info('The application signs out on a page load; pages are opened from inside it.', { executionId: job.executionId });
        if (job.steps.some(step => step.action.action === 'reload')) {
          status = 'blocked';
          errorMessage = 'Not run: this test reloads the page, and this application signs the user out on any page load (its session lives only in the page), so what the test checks after the reload cannot be observed.';
          throw new PreconditionError(errorMessage);
        }
        // Reading a saved record back means requesting its page again, which on this kind
        // of application is a sign-out. The empty page that follows is not evidence that
        // the record was lost.
        if (job.steps.some(step => step.action.action === 'assertSavedValuesReadBack')) {
          status = 'blocked';
          errorMessage = 'Not run: this test reopens the page the application moved to, and this application signs the user out on any page load (its session lives only in the page), so what it shows afterwards says nothing about the saved record.';
          throw new PreconditionError(errorMessage);
        }
      }

      let navigationMark = 0;
      let resourceMark = 0;
      let navigationUrl: string | undefined;
      // Where the user was before the last thing the test actually did, as opposed to
      // before the last thing it checked. A route change between the two is how a
      // client-rendered application says a submission was accepted.
      let urlBeforeLastAction: string | undefined;
      let textDigestBeforeLastAction: string | undefined;
      let networkMarkBeforeLastAction = 0;
      const actionContext: ActionContext = {
        navigateInApp: inApp ? async (p, url, timeoutMs) => { await navigateInApp(p, url, timeoutMs); } : undefined,
        defaultTimeoutMs: job.defaultTimeoutMs,
        allowScriptExecution: job.allowScriptExecution,
        allowDestructive: job.allowMutatingApiRequests !== false,
        credentialsOutliveTheSession: credentialsSentOnEveryRequest(job.auth),
        allowedHosts: job.allowedHosts,
        allowPrivateNetworks: job.allowPrivateNetworks,
        baseUrl: job.baseUrl,
        pageAs: page && (job.actors?.length ?? 0) > 0
          ? accountPages(auth, job.actors ?? [], async () => {
              const made = await this.pool.createContext(job.browser, { defaultTimeoutMs: job.defaultTimeoutMs, navigationTimeoutMs: Math.max(job.defaultTimeoutMs, 30_000) });
              actorContexts.push(made);
              return made;
            }, { navigationTimeoutMs: Math.max(job.defaultTimeoutMs, 30_000), actionTimeoutMs: job.defaultTimeoutMs })
          : undefined,
        signInFresh: page && (job.actors?.length ?? 0) > 0
          ? freshSignIn(auth, job.actors ?? [], () => this.pool.createContext(job.browser, { defaultTimeoutMs: job.defaultTimeoutMs, navigationTimeoutMs: Math.max(job.defaultTimeoutMs, 30_000) }),
              { navigationTimeoutMs: Math.max(job.defaultTimeoutMs, 30_000), actionTimeoutMs: job.defaultTimeoutMs })
          : undefined,
        resolveValue: raw => resolveReference(raw, job),
        resolveTemplate: raw => interpolateReferences(raw, job),
        visualStore: options.visualStore,
        figureStore: options.figureStore,
        inbox: configuredInbox(),
        browserName: job.browser,
        observations: {
          network: () => collector.getNetworkEvents(),
          console: () => collector.getConsoleEvents(),
          settle: () => collector.settle(),
          networkMarkAtLastNavigation: () => navigationMark,
          resources: () => collector.getResourceLoads(),
          resourceMarkAtLastNavigation: () => resourceMark,
          urlAtLastNavigation: () => navigationUrl,
          urlBeforeLastAction: () => urlBeforeLastAction,
          textDigestBeforeLastAction: () => textDigestBeforeLastAction,
          networkMarkBeforeLastAction: () => networkMarkBeforeLastAction,
          replaySubmission: matches => collector.replaySubmission(matches),
          workDir: executionDir
        }
      };

      const apiOptions: ApiRequestContextOptions = {
        apiBaseUrl: job.apiBaseUrl ?? job.baseUrl,
        allowMutatingRequests: job.allowMutatingApiRequests !== false,
        masker,
        page
      };

      for (const [index, step] of job.steps.entries()) {
        if (signal?.aborted) { status = 'cancelled'; break; }

        // Where the network record stood when the test last navigated, so a check about
        // "what this submission sent" counts this submission and not the whole test.
        if (step.action.action === 'navigate') {
          await collector.settle();
          navigationMark = collector.getNetworkEvents().length;
          resourceMark = collector.getResourceLoads().length;
        }

        if (page && !ASSERTION_ACTIONS.includes(step.action.action)) {
          urlBeforeLastAction = page.url();
          await collector.settle();
          networkMarkBeforeLastAction = collector.getNetworkEvents().length;
          // One page evaluation per acting step, costing a millisecond or two. It is taken
          // for every such step rather than only before a submit, because which step
          // submits is not knowable here — a click, an Enter key and a form submit all do.
          textDigestBeforeLastAction = await textDigest(page);
        }

        collector.setCurrentAction(step.order);
        await options.onProgress?.(step.action.description, index + 1, job.steps.length);

        const result = await this.runStep(page, step, actionContext, apiOptions, apiSession, job, collector, healer, masker);
        if (step.action.action === 'navigate' && page) navigationUrl = page.url();
        actions.push(result.report);
        if (result.healingEvent) healingEvents.push(result.healingEvent);
        await options.onActionCompleted?.(result.report);

        if (result.report.status === 'passed') stepsPassed++;
        else if (result.report.status === 'healed') { stepsPassed++; stepsHealed++; }
        else if (result.report.status === 'skipped') {
          // The step reached no conclusion. The rest of the test still runs — the steps
          // after an inconclusive oracle are often the ones that can be concluded — and
          // the execution ends up skipped unless something in it actually failed.
          stepsSkipped++;
          skippedBecause ??= result.report.errorMessage;
        }
        else {
          stepsFailed++;
          if (step.action.critical !== false && !step.continueOnFailure) {
            status = 'failed';
            errorMessage = result.report.errorMessage;
            break;
          }
        }
      }

      if (status === 'running') {
        status = stepsFailed > 0 ? 'failed'
          : stepsSkipped > 0 ? 'skipped'
          : stepsHealed > 0 ? 'healed' : 'passed';
        if (stepsFailed > 0) {
          errorMessage ??= actions.find(a => a.status === 'failed')?.errorMessage;
        }
        // A test whose verdict was never reached carries the reason, so the run report
        // says why rather than leaving a blank skipped row.
        if (status === 'skipped') errorMessage ??= skippedBecause;
      }
    } catch (error) {
      if (error instanceof PreconditionNotMetError) {
        // A screen the test had to reach first was not reached. Not run, so it says nothing
        // about the application, and reported in the blocked column rather than as coverage.
        status = 'blocked';
        errorMessage = `Not run: ${masker.maskText(error.message)}`;
      } else if (error instanceof PreconditionError) {
        status = 'blocked';
      } else {
        status = 'error';
        errorMessage = masker.maskText(error instanceof Error ? error.message : String(error));
        errorStack = masker.maskText(error instanceof Error ? (error.stack ?? '') : '');
        this.logger.error('The execution failed outside of a test step', error, { executionId: job.executionId });
      }
    } finally {
      collector.setCurrentAction(undefined);
      await apiSession.dispose();

      // A trace and a video are kept for an execution that failed, and for one that was
      // healed or timed out, because somebody is going to open those. They are not kept for
      // a pass.
      //
      // This is not tidiness. A 6,354-test run wrote 7.3GB of them, filled the disk, took
      // the database down twice and left 992 tests with no verdict at all — and not one of
      // the passing traces was ever opened. A pass is evidenced by its step results and its
      // final screenshot, and both are kept either way.
      const keepHeavy = shouldRetainHeavyArtifacts(status, job.capture);

      if (context && job.capture.trace) {
        try {
          tracePath = join(executionDir, 'trace.zip');
          // The trace has to be stopped whether or not it is kept: leaving tracing running
          // leaks the context's buffer for the life of the worker.
          await context.tracing.stop(keepHeavy ? { path: tracePath } : {});
          if (keepHeavy) {
            await collector.registerExternal('trace', 'trace.zip', tracePath, 'application/zip');
          } else {
            tracePath = undefined;
          }
        } catch (error) {
          this.logger.warn('Trace capture failed', { error: String(error) });
        }
      }

      // Sign out, so an application that allows one session per user lets the next test in.
      if (signedIn && page && !page.isClosed()) await performLogout(page).catch(() => false);

      let video: ReturnType<Page['video']> | null = null;
      if (page && !page.isClosed()) {
        await collector.screenshot(page, 'final').catch(() => undefined);
        if (job.capture.video && keepHeavy) video = page.video();
        await page.close().catch(() => undefined);
      }

      await collector.writeLogs('execution').catch(() => undefined);

      // The context must close before the video file is finalised on disk; registering it
      // any earlier records a zero-byte artifact.
      await context?.close().catch(() => undefined);
      for (const other of actorContexts) await other.close().catch(() => undefined);
      leaveSession?.();

      if (video) {
        try {
          const path = await video.path();
          await collector.registerExternal('video', 'execution.webm', path, 'video/webm');
        } catch (error) {
          this.logger.warn('Video capture failed', { error: String(error) });
        }
      }
    }

    const completedAt = new Date();
    return {
      executionId: job.executionId,
      status,
      startedAt: startedAt.toISOString(),
      completedAt: completedAt.toISOString(),
      durationMs: completedAt.getTime() - startedAt.getTime(),
      browserVersion,
      workerId: options.workerId,
      stepsTotal: job.steps.length,
      stepsPassed,
      stepsFailed,
      stepsHealed,
      consoleErrorCount: collector.countConsoleErrors(),
      networkErrorCount: collector.countNetworkErrors(),
      errorMessage,
      errorStack,
      artifacts: collector.getArtifacts(),
      consoleEvents: collector.getConsoleEvents(),
      networkEvents: collector.getNetworkEvents(),
      healingEvents
    };
  }

  /**
   * Runs one step and attaches anything the step produced on the side.
   *
   * A wrapper rather than an attachment at each return site: `runStepInner` returns from a
   * dozen places, and one of them forgetting to carry the finding would mean an
   * accessibility result that exists in the log and not in the report — the kind of gap
   * nobody notices until they go looking for evidence that is not there.
   */
  private async runStep(
    page: Page | undefined,
    step: ExecutionStepPlan,
    context: ActionContext,
    apiOptions: ApiRequestContextOptions,
    apiSession: ApiRequestSession,
    job: ExecutionJob,
    collector: EvidenceCollector,
    healer: LocatorHealer,
    masker: SecretMasker
  ): Promise<{ report: ActionResultReport; healingEvent?: HealingEventReport }> {
    const found: { accessibility?: AccessibilityResult; visual?: VisualComparison } = {};
    const outcome = await this.runStepInner(
      page, step, {
        ...context,
        onAccessibilityResult: result => { found.accessibility = result; },
        onVisualResult: comparison => { found.visual = comparison; }
      },
      apiOptions, apiSession, job, collector, healer, masker);

    if (found.accessibility === undefined && found.visual === undefined) return outcome;

    return {
      ...outcome,
      report: {
        ...outcome.report,
        ...(found.accessibility === undefined ? {} : { accessibility: found.accessibility }),
        ...(found.visual === undefined ? {} : { visual: found.visual })
      }
    };
  }

  /** Runs one step: action, healing if the locator broke, then its assertions. */
  private async runStepInner(
    page: Page | undefined,
    step: ExecutionStepPlan,
    context: ActionContext,
    apiOptions: ApiRequestContextOptions,
    apiSession: ApiRequestSession,
    job: ExecutionJob,
    collector: EvidenceCollector,
    healer: LocatorHealer,
    masker: SecretMasker
  ): Promise<{ report: ActionResultReport; healingEvent?: HealingEventReport }> {
    const startedAt = new Date();
    const started = Date.now();

    const before = job.capture.screenshotOnEveryAction && page
      ? await collector.screenshot(page, `step-${step.order}-before`)
      : undefined;

    const base: ActionResultReport = {
      order: step.order,
      testStepId: step.testStepId,
      action: step.action.action,
      description: step.action.description,
      status: 'running',
      startedAt: startedAt.toISOString(),
      durationMs: 0,
      url: page ? safeUrl(page) : step.action.apiRequest?.path,
      locatorUsed: step.action.target,
      maskedValue: masker.maskStepValue(step.action.value, isSensitiveStep(step)),
      wasHealed: false
    };

    let healingEvent: HealingEventReport | undefined;
    let locatorUsed: LocatorDescriptor | undefined = step.action.target;
    let healed = false;
    let healingConfidence: number | undefined;
    let alternatives = base.locatorAlternatives;

    // An API step has no locator, nothing to heal and a different kind of evidence, so it
    // is handled whole rather than threaded through the browser path with null checks.
    if (step.action.action === 'apiRequest') {
      return {
        report: await this.runApiStep(step, context, apiOptions, apiSession, job, collector, masker, base, started)
      };
    }

    if (!page) {
      return {
        report: {
          ...base,
          status: 'error',
          durationMs: Date.now() - started,
          errorMessage: `The step "${step.action.action}" needs a browser page, but this test opened none.`
        }
      };
    }

    try {
      await runAction(page, step.action, context);
    } catch (error) {
      // An oracle that could not reach a conclusion is reported as neither passed nor
      // failed. Calling it a pass would claim the expected behaviour was observed when
      // nothing was; calling it a failure would blame the application for a question the
      // page does not answer.
      if (error instanceof InconclusiveError) {
        return {
          report: {
            ...base,
            status: 'skipped',
            durationMs: Date.now() - started,
            errorMessage: masker.maskText(error.message)
          }
        };
      }
      // A precondition that was not met is the execution's verdict, not this step's, so it
      // leaves here untouched: healing must not try to find the screen a different way, and
      // the steps after it must not run against the page the test did not reach.
      if (error instanceof PreconditionNotMetError) throw error;
      const actionError = error instanceof ActionError ? error : undefined;

      if (actionError?.isLocatorFailure && step.action.target) {
        const outcome = await healer.attempt(page, {
          brokenLocator: step.action.target,
          fingerprint: step.fingerprint,
          testStepId: step.testStepId,
          timeoutMs: job.defaultTimeoutMs
        }, async candidate => {
          // The verification the healing contract demands: the replacement is accepted
          // only if the action it was standing in for actually succeeded.
          try {
            await runAction(page, step.action, context, candidate);
            return true;
          } catch {
            return false;
          }
        });

        alternatives = outcome.alternatives;
        if (outcome.kind === 'healed') {
          healed = true;
          locatorUsed = outcome.locator;
          healingConfidence = outcome.confidence;
          healingEvent = outcome.event;
        } else {
          if (outcome.kind === 'proposed') {
            healingEvent = outcome.event;
            healingConfidence = outcome.confidence;
          }
          return {
            report: {
              ...base,
              status: 'failed',
              durationMs: Date.now() - started,
              errorMessage: masker.maskText(describeFailure(error, step.action.target)),
              locatorAlternatives: alternatives,
              healingConfidence,
              screenshotKeys: await this.failureEvidence(page, step, collector, job, before)
            },
            healingEvent
          };
        }
      } else {
        return {
          report: {
            ...base,
            status: 'failed',
            durationMs: Date.now() - started,
            errorMessage: masker.maskText(await explainTimeout(page, error instanceof Error ? error.message.split('\n')[0] ?? error.message : String(error), step.action.target)),
            screenshotKeys: await this.failureEvidence(page, step, collector, job, before)
          }
        };
      }
    }

    // Assertions run after the action, including after a heal: a healed locator that
    // reaches the wrong element shows up here rather than silently passing.
    for (const assertion of step.assertions) {
      let outcome = await evaluateAssertion(page, assertion, context);

      // An assertion whose own locator broke is healable in the same way an action's is.
      if (outcome.failure && outcome.isLocatorFailure && assertion.target) {
        const assertionHeal = await healer.attempt(page, {
          brokenLocator: assertion.target,
          fingerprint: step.fingerprint,
          testStepId: step.testStepId,
          timeoutMs: job.defaultTimeoutMs
        }, async candidate => {
          const retry = await evaluateAssertion(page, assertion, context, candidate);
          return retry.failure === null;
        });

        if (assertionHeal.kind === 'healed') {
          outcome = await evaluateAssertion(page, assertion, context, assertionHeal.locator);
          if (outcome.failure === null) {
            healed = true;
            healingConfidence = assertionHeal.confidence;
            healingEvent = assertionHeal.event;
            locatorUsed = assertionHeal.locator;
            alternatives = assertionHeal.alternatives;
          }
        } else if (assertionHeal.kind === 'proposed') {
          healingEvent ??= assertionHeal.event;
          healingConfidence ??= assertionHeal.confidence;
          alternatives = assertionHeal.alternatives;
        }
      }

      const failure = outcome.failure;
      if (failure && !assertion.isSoft) {
        return {
          report: {
            ...base,
            status: 'failed',
            durationMs: Date.now() - started,
            wasHealed: healed,
            healingConfidence,
            locatorUsed,
            locatorAlternatives: alternatives,
            errorMessage: masker.maskText(`${assertion.description || 'Assertion failed'}: ${failure}`),
            screenshotKeys: await this.failureEvidence(page, step, collector, job, before)
          },
          healingEvent
        };
      }
      if (failure) {
        this.logger.warn('A soft assertion failed', { testStepId: step.testStepId, failure });
      }
    }

    const after = job.capture.screenshotOnEveryAction
      ? await collector.screenshot(page, `step-${step.order}-after`)
      : undefined;

    return {
      report: {
        ...base,
        status: healed ? 'healed' : 'passed',
        durationMs: Date.now() - started,
        // base.url — the page the action was performed on — is deliberately kept. Reading
        // the URL again here would record where the click landed instead of where it
        // happened, so "Click Sign in" would be filed against the dashboard, and the field
        // would mean one thing on a passing step and another on a failing one.
        wasHealed: healed,
        healingConfidence,
        locatorUsed,
        locatorAlternatives: alternatives,
        screenshotKeys: { before: before?.storageKey, after: after?.storageKey }
      },
      healingEvent
    };
  }

  /**
   * Runs one `apiRequest` step: perform the call, record the exchange, evaluate the
   * response assertions.
   *
   * The exchange is written as evidence on every path, including the failing ones. That is
   * the whole point of an API test being a test case: when it fails, the report can show
   * the request that was sent and the response that came back, rather than a message
   * saying an assertion did not hold.
   */
  private async runApiStep(
    step: ExecutionStepPlan,
    context: ActionContext,
    apiOptions: ApiRequestContextOptions,
    apiSession: ApiRequestSession,
    job: ExecutionJob,
    collector: EvidenceCollector,
    masker: SecretMasker,
    base: ActionResultReport,
    started: number
  ): Promise<ActionResultReport> {
    const descriptor = step.action.apiRequest;
    if (!descriptor) {
      return {
        ...base,
        status: 'error',
        durationMs: Date.now() - started,
        errorMessage: 'This step is an API request but carries no request description.'
      };
    }

    const fail = async (outcome: ApiRequestOutcome | undefined, message: string): Promise<ActionResultReport> => {
      if (outcome) {
        collector.recordApiExchange(outcome.record);
        await collector.writeApiExchange(`step-${step.order}-request`, outcome.record);
      }
      return {
        ...base,
        status: 'failed',
        durationMs: Date.now() - started,
        url: outcome?.record.requestUrl ?? base.url,
        errorMessage: masker.maskText(message)
      };
    };

    let outcome: ApiRequestOutcome;
    try {
      outcome = await performApiRequest(descriptor, context, apiOptions, apiSession);
    } catch (error) {
      // A status the test did not expect, and a request that never completed, both carry
      // the exchange with them so the failure is explainable.
      if (error instanceof ApiStatusError || error instanceof ApiTransportError) {
        return fail(error.outcome, error.message);
      }
      const message = error instanceof Error ? error.message.split('\n')[0] ?? error.message : String(error);
      return {
        ...base,
        status: 'failed',
        durationMs: Date.now() - started,
        errorMessage: masker.maskText(message)
      };
    }

    // Captured values become test data for later steps, which is how a chain of calls —
    // create, then read back what was created — is expressed without scripting.
    for (const [name, value] of Object.entries(outcome.captured)) {
      job.data[name] = value;
    }

    collector.recordApiExchange(outcome.record);
    await collector.writeApiExchange(`step-${step.order}-request`, outcome.record);

    for (const assertion of step.assertions) {
      if (!isResponseAssertion(assertion.type)) {
        // Not evaluated as if it had passed. An assertion about the page attached to a
        // step that never touched the page is a defect in the test, and saying so is the
        // only answer that does not hide it.
        return {
          ...base,
          status: 'failed',
          durationMs: Date.now() - started,
          url: outcome.record.requestUrl,
          errorMessage: `The assertion "${assertion.description || assertion.type}" is a page assertion `
            + 'attached to an API request step, so there was nothing to evaluate it against.'
        };
      }

      const result = evaluateResponseAssertion(assertion, outcome, context);
      if (result.failure && !assertion.isSoft) {
        return {
          ...base,
          status: 'failed',
          durationMs: Date.now() - started,
          url: outcome.record.requestUrl,
          errorMessage: masker.maskText(`${assertion.description || 'Assertion failed'}: ${result.failure}`)
        };
      }
      if (result.failure) {
        this.logger.warn('A soft response assertion failed', { testStepId: step.testStepId, failure: result.failure });
      }
    }

    return {
      ...base,
      status: 'passed',
      durationMs: Date.now() - started,
      url: outcome.record.requestUrl,
      // The status and timing belong in the report line, because for an API test they are
      // the result rather than a detail.
      description: `${base.description} — ${outcome.record.statusCode} in ${outcome.record.durationMs}ms`
    };
  }

  private async failureEvidence(
    page: Page, step: ExecutionStepPlan, collector: EvidenceCollector,
    job: ExecutionJob, before?: { storageKey: string }
  ): Promise<{ before?: string; after?: string }> {
    // A failure is the one moment where evidence is never optional.
    const after = await collector.screenshot(page, `step-${step.order}-failure`, true);
    if (job.capture.domSnapshotOnFailure) {
      await collector.domSnapshot(page, `step-${step.order}-failure`);
      await collector.accessibilitySnapshot(page, `step-${step.order}-failure`);
    }
    return { before: before?.storageKey, after: after?.storageKey };
  }
}

class PreconditionError extends Error {}

/**
 * Says why an action on an element timed out. Playwright reports only that it waited; the
 * reason — the element is hidden in a closed dialog, disabled, or covered by a banner — is
 * what separates "the application is slow" from "the test cannot reach this control", and
 * a timeout without it was being read as the first.
 */
export async function explainTimeout(page: Page, message: string, target: LocatorDescriptor | undefined): Promise<string> {
  if (!target || !/Timeout \d+ms exceeded/i.test(message)) return message;
  try {
    const all = buildLocator(page, target);
    const count = await all.count();
    if (count === 0) return `${message} No element on the page matches it.`;
    const element = all.first();
    if (!(await element.isVisible())) {
      return `${message} The element is on the page but hidden, so nobody can use it — it may be inside a closed dialog or a collapsed section that has to be opened first.`;
    }
    if (!(await element.isEnabled())) return `${message} The element is disabled.`;
    const cover = await element.evaluate(el => {
      const box = el.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      if (!top || top === el || el.contains(top) || top.contains(el)) return null;
      const id = top.id ? `#${top.id}` : '';
      const classes = typeof top.className === 'string' ? top.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).map(c => `.${c}`).join('') : '';
      return `${top.tagName.toLowerCase()}${id}${classes}`;
    });
    if (cover) return `${message} Another element (${cover}) covers it, so a click cannot reach it.`;
  } catch {
    // The diagnosis is a courtesy; the original message stands without it.
  }
  return message;
}

/**
 * Whether this job needs a browser page at all.
 *
 * Only a test whose every step is an API request can do without one, and only when none of
 * those requests reuses the UI session — which is the case that needs a page to have signed
 * in. A missing auth mode is treated as session-reuse, because that is the default the
 * runner applies, and guessing the cheaper answer here would break the test instead.
 */
export function needsPage(job: ExecutionJob): boolean {
  if (job.steps.length === 0) return true;
  return job.steps.some(step =>
    step.action.action !== 'apiRequest'
    || (step.action.apiRequest?.auth?.mode ?? 'inheritSession') === 'inheritSession');
}

/**
 * A value made for this execution: the same everywhere `${unique:name}` appears in it, and new
 * on every run. A webhook test needs it, because an event id a previous run already delivered
 * is a duplicate the second time, and the test that sends it would be asking a different
 * question than it says.
 */
export function uniqueValue(name: string, job: ExecutionJob): string {
  const key = `unique.${name}`;
  job.data[key] ??= `qanxt-${randomBytes(6).toString('hex')}`;
  return job.data[key]!;
}

/** Resolves ${secret:x} and ${data:x} references against the job's resolved values. */
export function resolveReference(raw: string | undefined, job: ExecutionJob): string | undefined {
  if (raw === undefined) return undefined;

  const secret = /^\$\{secret:([A-Za-z0-9_.-]+)\}$/.exec(raw);
  if (secret?.[1]) {
    const value = job.secrets[secret[1]];
    if (value === undefined) {
      throw new ActionError(`The step references the secret "${secret[1]}", which is not configured for this environment.`, false);
    }
    return value;
  }

  const unique = /^\$\{unique:([A-Za-z0-9_.-]+)\}$/.exec(raw);
  if (unique?.[1]) return uniqueValue(unique[1], job);

  const data = /^\$\{data:([A-Za-z0-9_.-]+)\}$/.exec(raw);
  if (data?.[1]) {
    const value = job.data[data[1]];
    if (value === undefined) {
      throw new ActionError(`The step references the test data field "${data[1]}", which is not present in the selected data set.`, false);
    }
    return value;
  }

  return raw;
}

/**
 * Substitutes every reference inside a string.
 *
 * An unknown name throws rather than being left in place, for the same reason
 * resolveReference throws: a request sent to `/api/accounts/${data:accountId}/transactions`
 * with the placeholder intact produces a 404 that reads as an application defect, and the
 * team spends the morning looking for a route that was never missing.
 */
export function interpolateReferences(raw: string | undefined, job: ExecutionJob): string | undefined {
  if (raw === undefined) return undefined;
  if (!raw.includes('${')) return raw;

  return raw.replace(/\$\{(secret|data|unique):([A-Za-z0-9_.-]+)\}/g, (_match, kind: string, name: string) => {
    if (kind === 'unique') return uniqueValue(name, job);
    const source = kind === 'secret' ? job.secrets : job.data;
    const value = source[name];
    if (value === undefined) {
      throw new ActionError(
        kind === 'secret'
          ? `The step references the secret "${name}", which is not configured for this environment.`
          : `The step references the test data field "${name}", which is not present in the selected data set.`,
        false);
    }
    return value;
  });
}

function isSensitiveStep(step: ExecutionStepPlan): boolean {
  const value = step.action.value ?? '';
  if (value.startsWith('${secret:')) return true;
  const target = step.action.target;
  return target?.strategy === 'css' && target.value.includes('password')
    || (target?.name ?? '').toLowerCase().includes('password')
    || (step.fingerprint?.type ?? '') === 'password';
}

function describeFailure(error: unknown, locator: LocatorDescriptor): string {
  const message = error instanceof Error ? error.message.split('\n')[0] ?? error.message : String(error);
  return `${describeLocator(locator)} could not be used: ${message}`;
}

function safeUrl(page: Page): string | undefined {
  try { return page.url(); } catch { return undefined; }
}

/** Removes an execution's temporary artifact directory once the files are uploaded. */
/**
 * Whether this execution's trace and video are worth keeping.
 *
 * A trace and a video are kept for an execution that failed, was healed, timed out or
 * errored, because somebody is going to open those. They are not kept for a pass.
 *
 * This is not tidiness. A 6,354-test run wrote 7.3GB of them - 4.4GB of traces and 2.7GB
 * of video - filled the disk, took the database down twice, and left 992 tests with no
 * verdict at all. Not one of the passing traces was ever opened. A pass is evidenced by its
 * step results and its final screenshot, and both are kept either way.
 *
 * The setting exists for the person debugging a test that passes when it should not, who
 * can turn it on knowing what it costs per execution.
 */
export function shouldRetainHeavyArtifacts(
  status: string,
  capture: { retainHeavyArtifactsOnPass?: boolean }
): boolean {
  if (capture.retainHeavyArtifactsOnPass === true) return true;
  // Skipped and cancelled executions did not run, so there is nothing in a trace of one.
  return status !== 'passed' && status !== 'skipped' && status !== 'cancelled';
}

export async function cleanupExecutionArtifacts(artifactRoot: string, executionId: string): Promise<void> {
  await rm(join(artifactRoot, executionId), { recursive: true, force: true });
}

/**
 * True when the test's own first navigation goes to the application's login page.
 *
 * Compared by origin and path so that a query string or a trailing slash does not change
 * the answer, and only the first step counts: a journey that visits the login page halfway
 * through (to sign out and back in, say) still wants the session it started with.
 */
function startsAtLoginPage(steps: ExecutionJob['steps'], loginUrl: string): boolean {
  const first = steps.find(step => step.action.action === 'navigate');
  if (!first) return false;

  const target = first.action.url ?? first.action.value;
  if (!target) return false;

  try {
    const a = new URL(target);
    const b = new URL(loginUrl);
    return a.origin === b.origin && a.pathname.replace(/\/$/, '') === b.pathname.replace(/\/$/, '');
  } catch {
    return false;
  }
}

/**
 * Why this application's sign-in cannot be cleared from inside the browser, or undefined
 * when it can. Both strategies here send their credentials on every request rather than
 * keeping them in a cookie or storage, which is what clearing the session reaches.
 */
export function credentialsSentOnEveryRequest(auth: AuthConfig | undefined): string | undefined {
  if (auth?.strategy === 'basicAuth' && auth.username && auth.password) {
    return 'it signs in through the browser\'s own credentials prompt (HTTP Basic), which the browser keeps answering once it has been accepted.';
  }
  if (auth?.strategy === 'bearerToken' && auth.bearerToken) {
    return 'it is signed in by a bearer token sent as a header with every request.';
  }
  return undefined;
}

/**
 * FUN-059: a sign-in made from nothing, each time it is asked for, in a browser context that is
 * closed straight after. Unlike accountPages nothing is kept, because the question is whether the
 * application lets this account in now, not whether a session made earlier still works.
 */
export function freshSignIn(
  auth: AuthConfig, actors: ReadonlyArray<{ account: string; username: string; password: string }>,
  newContext: () => Promise<BrowserContext>, options: { navigationTimeoutMs: number; actionTimeoutMs: number }
): (account: string) => Promise<{ succeeded: boolean; message: string } | string> {
  return async account => {
    const actor = actors.find(a => a.account.trim().toLowerCase() === account.trim().toLowerCase());
    if (auth.strategy !== 'formLogin') return `this application signs in by ${auth.strategy}, so a sign-in cannot be tried for another account`;
    if (!actor) return `the account "${account}" was not sent with this test, so it is not configured on the application`;
    const context = await newContext();
    try {
      const login = await performLogin(await context.newPage(), { ...auth, username: actor.username, password: actor.password }, options);
      return { succeeded: login.succeeded, message: login.message };
    } finally { await context.close().catch(() => undefined); }
  };
}

/**
 * E2E-002: pages signed in as the job's other accounts, by the name the owner wrote. Each account
 * gets a browser context of its own, signed in once, so nothing of one account's session goes
 * with another's requests and the test's own session is never touched. Only a form sign-in can
 * be made for another account: a header or saved-state session belongs to the primary account.
 */
export function accountPages(
  auth: AuthConfig, actors: ReadonlyArray<{ account: string; username: string; password: string }>,
  newContext: () => Promise<BrowserContext>, options: { navigationTimeoutMs: number; actionTimeoutMs: number }
): (account: string) => Promise<Page | string> {
  const opened = new Map<string, Page | string>();
  return async account => {
    const key = account.trim().toLowerCase();
    const known = opened.get(key);
    if (known !== undefined) return known;
    const actor = actors.find(a => a.account.trim().toLowerCase() === key);
    let result: Page | string;
    if (auth.strategy !== 'formLogin') {
      result = `this application signs in by ${auth.strategy}, which belongs to the primary account, so a step cannot act as another`;
    } else if (!actor) {
      result = `the account "${account}" was not sent with this test, so it is not configured on the application`;
    } else {
      const page = await (await newContext()).newPage();
      const login = await performLogin(page, { ...auth, username: actor.username, password: actor.password }, options);
      result = login.succeeded ? page : `signing in as ${account} failed: ${login.message}`;
    }
    opened.set(key, result);
    return result;
  };
}
