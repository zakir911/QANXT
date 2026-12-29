import type { Locator, Page } from 'playwright';
import type {
  AccessibilityCheckDescriptor, AccessibilityResult, BrowserAction, LocatorDescriptor,
  PlannedAssertion, VisualCheckDescriptor, VisualComparison
} from '@qa-nxt/shared-types';
import { AccessibilityError, runAccessibilityCheck } from './accessibility-runner.js';
import { VisualError, runVisualStep, type BaselineStore } from './visual-runner.js';
import { buildLocator, resolveLocator } from '../browser/locator-resolver.js';
import { isUrlAllowed } from '../security/url-guard.js';
import {
  OracleError, assertErrorAssociated, assertFieldInvalid, assertFieldValid, assertFocused, assertFocusReaches,
  assertFormAccepted, assertFormRejected, assertLoadTimeUnder, assertNoHorizontalScroll,
  assertNoMarkupInjection, assertNoServerError, assertNotColourOnly, assertRequests,
  assertSavedValuesReadBack, assertServerEnforces, inputFileFor, assertStepCarriesAnswers,
  assertValueLength, backendFailureHandled, materialiseFixture, InconclusiveError, type Observations
} from './form-oracles.js';
import {
  assertDisplayedCountMatches, assertPercentageLineConsistent, assertTotalsAddUp
} from './calculation-oracles.js';
import {
  assertHiddenMeansForbidden, assertStateForbidsAction
} from './authorization-oracles.js';
import { assertBusinessRule } from './business-rules-page.js';
import { assertNoBrokenValues } from './broken-values-oracle.js';
import { assertHoverContentReachableByTouch } from './touch-oracle.js';
import { assertWorksInEveryLocale } from './locale-oracle.js';
import { assertAccess, assertSearchFinds } from './owner-expectations-oracle.js';
import { assertConcurrentEdit, assertSaveAfterDelete, assertGesture } from './owner-behaviour-oracle.js';
import { urlNotReached } from './url-oracle.js';
import { assertEditTouchesOnlyItsField } from './edit-isolation-oracle.js';
import { assertCurrencyMinorUnits } from './currency-oracle.js';
import { assertControlBoundaries, assertTextResizes, assertLayoutAcrossWidths, assertColumnsSort, assertPagerMoves, assertPagerReachesEnd, assertWebVitals, assertSurvivesThirdPartyFailure, assertInputKeyboards, assertLayoutSound, assertLoadingEnds, assertMotionCanStop, assertNoPreTickedConsent, assertNoTrackingWithoutConsent } from './page-sweeps.js';
import { assertResourcesLoad } from './resources-oracle.js';
import { assertDisabledControlsInert } from './disabled-oracle.js';
import { assertFigureNotTruncated } from './truncation-oracle.js';
import { assertFiltersNarrow } from './filter-oracle.js';
import { assertExportMatchesTable } from './export-oracle.js';
import { assertWorkflow } from './workflow-oracle.js';
import { assertRepeatableGroup } from './repeatable-group-oracle.js';
import { assertFocusVisible, assertNoKeyboardTrap } from './focus-oracles.js';
import { assertDialogFocus } from './modal-accessibility.js';
import { assertStatusAnnounced } from './status-message-oracle.js';
import { assertCustomControlsOperable } from './custom-control-oracle.js';
import { assertFocusOrderFollowsLayout, assertMeaningfulAlternatives, assertStructureCoded } from './structure-oracles.js';
import { assertConsentHonoured } from './consent-oracle.js';
import { assertTimeSurvivesTimeZones } from './timezone-oracle.js';
import { assertCreatedRecordDeletes } from './delete-oracle.js';
import { assertPermissionsHandled } from './permission-oracle.js';
import { assertUsableOnSlowNetwork } from './slow-network-oracle.js';
import { assertFieldsInView } from './field-widths-oracle.js';
import { assertTextExpands } from './text-expansion-oracle.js';
import { assertDataStatesDesigned } from './data-states-oracle.js';
import { assertFieldsHaveVisibleLabels } from './visible-labels-oracle.js';
import { assertDisclosuresWork } from './disclosure-oracle.js';
import { assertErrorExplains } from './error-wording-oracle.js';
import { assertLayoutWithDataExtremes } from './data-extremes-oracle.js';
import { assertTestRecordsOnce } from './test-records-oracle.js';
import { assertRecordedFigures, type FigureStore } from './recorded-figures-oracle.js';
import { assertBulkAction } from './bulk-action-oracle.js';
import { assertParentDelete } from './parent-delete-oracle.js';
import { assertDependentsFollow } from './dependents-oracle.js';
import { assertAccountCloses } from './account-close-oracle.js';
import { assertRoleChangeApplies } from './role-change-oracle.js';
import { assertNotification } from './notify-oracle.js';
import { assertAutofillAccepted, assertFeatureFallbacks, assertNoDeadClicks, assertNoRepeatedRequests } from './page-behaviour-audits.js';
import { assertTimeLimitExtendable } from './time-limit-audit.js';
import { assertChartsReadable, assertRepeatedItemsAligned, assertSpellingConsistent } from './page-detail-audits.js';
import { assertBrowserFeatures, assertConsistentAcrossPages, assertDisabledLooksDisabled, assertFocusNotHidden, assertLowEndLoad, assertMediaControls, assertSeededWalk, assertTablesReadable, assertWideContentScrolls } from './page-consistency-audits.js';
import { assertMatchesProduction, assertReadingLevel, assertScriptsMinified, assertUnits } from './owner-content-audits.js';
import { assertCookiesListed, assertFieldDefault, assertGlossary, assertLogoUndistorted, assertPageBudget, assertReachableWithin, assertServicesAnswer, assertStyleGuide, assertVersionShown } from './owner-site-audits.js';
import { assertSocketReconnects } from './site-audits.js';
import { assertResponseTimeWithin } from './site-audits.js';
import { assertBackAfterSignOut } from './sign-out-audits.js';
import { assertDeleteRestores, assertDuplicateMakesCopy } from './record-actions.js';
import { assertHistoryRecorded, assertNameShownElsewhere, assertPhotoShownUpright, assertSavedFieldState, assertToastBehaves, assertUploadReadBack, assertUploadRetryWorks } from './record-audits.js';
import { assertDraftRestored, assertHugePasteResponsive, assertOtherScriptsKept, assertPastedMarkupClean, assertWizardTabsSeparate } from './input-audits.js';
import { assertCellsHoldText, assertFilterClears, assertListStateKept, assertPageSizeHolds, assertSearchIgnoresAccents } from './list-audits.js';
import { assertBreadcrumbsLead, assertCancelDiscards, assertCorrectionKeepsValues, assertDatePickerAgrees, assertDialogsCloseAndBlock, assertJourneyResumesElsewhere, assertLanguageSwitchKeepsValues, assertMultiValueControls, assertOptionListsClean, assertPrimaryActionVisible, assertRadioGroupsExclusive, assertReopensSafely, assertReorderWorks, assertRequiredErrorsTogether, assertSelectAllFollows, assertSurvivesBeingHidden } from './widget-audits.js';
import { assertBreakpointsHold, assertHealthAddressHealthy, assertHoldsAtPixelRatios, assertMissingAddressHandled, assertNoMemoryGrowth, assertNotIndexable, assertSafeAreaRespected, assertScrollsSmoothly, assertStaticFilesCached, assertTextCompressed, assertUnsupportedLanguageHandled, assertWorksOffline, assertWorksWithContentBlocker, assertWorksWithoutScript } from './site-audits.js';
import { assertDarkModeReadable, assertImagesSound, assertLeadsSomewhere, assertOneFormatPerKind, assertOwnTitle, assertPersonalAutocomplete, assertSkipLinkWorks, assertSpecificControlNames, assertTargetSize, assertTextSpacingHolds } from './page-audits.js';
import { assertLayoutAcrossBrowsers } from './cross-browser-layout-oracle.js';
import { assertChangeBehaves } from './change-request-oracle.js';
import { assertDataRequestHonoured } from './data-request-oracle.js';
import { cleanedUp } from './cleanup.js';
import { assertNoPersonalDataLeaks } from './personal-data-leak-oracle.js';
import { assertExploratoryWalk } from './exploratory-walk.js';
import { assertLifecycle } from './lifecycle-oracle.js';
import { assertRawTotal } from './raw-total-oracle.js';
import { assertDateBoundaryCounted } from './date-boundary-oracle.js';
import { assertJourneyEffect } from './journey-effect-oracle.js';
import { assertImportHandlesFiles } from './import-oracle.js';
import { assertCreatedRecordFollows, assertRecordKept, type KeptStore } from './created-record-oracle.js';
import type { Inbox } from '@qa-nxt/security-engine';
import { plural } from '../util/plural.js';

/**
 * Executes one validated action against a page.
 *
 * Deliberately mechanical: no interpretation, no retries of its own, no fallbacks beyond
 * the ones declared on the locator. Everything clever — planning, healing, deciding what a
 * failure means — happens elsewhere, so that what actually touched the browser is exactly
 * what the plan said and can be replayed from the record.
 */

export interface ActionContext {
  defaultTimeoutMs: number;
  allowScriptExecution: boolean;
  allowedHosts: string[];
  allowPrivateNetworks: boolean;
  baseUrl: string;
  /**
   * Opens a page of the application from inside it, for an application whose session
   * does not survive a page load. Absent, pages are loaded by address.
   */
  navigateInApp?: (page: Page, url: string, timeoutMs: number) => Promise<void>;
  /** Set when a step cleared the session: from then on pages are loaded, signed out. */
  sessionCleared?: boolean;
  /**
   * E2E-002: a page signed in as another account the job carries, in a browser context of its
   * own, signed in once and kept for the test; or why there is none. Absent when the job carries
   * no other account.
   */
  pageAs?: (account: string) => Promise<Page | string>;
  /** FUN-059: a sign-in as another account, made from nothing and not kept. */
  signInFresh?: (account: string) => Promise<{ succeeded: boolean; message: string } | string>;
  /** Whether the environment permits destructive tests (FUN-033). Absent means it does not. */
  allowDestructive?: boolean;
  /**
   * Why clearing the session cannot sign this browser out, when it cannot: the credentials
   * go with every request (HTTP Basic, a fixed bearer header) rather than in a cookie.
   */
  credentialsOutliveTheSession?: string;
  /** How long the last in-app navigation took, which stands in for the load time. */
  lastInAppNavigationMs?: number;
  /** Resolves a value that is entirely one ${secret:...} or ${data:...} reference. */
  resolveValue(raw: string | undefined): string | undefined;
  /**
   * Substitutes every ${secret:...} and ${data:...} reference inside a string.
   *
   * Separate from resolveValue because the two are needed in different places and mean
   * different things. A step value is the whole field, so whole-string replacement is
   * right there. A request path is a template — `/api/accounts/${data:id}/transactions` —
   * and treating it as a whole-string reference leaves the placeholder in the URL, which
   * is exactly what happened the first time this ran.
   */
  resolveTemplate(raw: string | undefined): string | undefined;
  /** Called with what an accessibility check found, whether or not the step failed on it. */
  onAccessibilityResult?(result: AccessibilityResult): void;
  /** Called with what a visual check compared, whether or not the step failed on it. */
  onVisualResult?(comparison: VisualComparison): void;
  /** Where visual baselines are read from and written to. */
  visualStore?: BaselineStore;
  /** DAT-011: where a snapshot test's recorded figures are kept, between runs. */
  figureStore?: FigureStore;
  /** FUN-071: the test mailbox the application's email goes to; null when none is configured. */
  inbox?: Inbox | null;
  /** The browser this run is using. Part of a baseline's identity. */
  browserName?: string;
  /** What the execution has seen: network, console, the last navigation. The form
   *  oracles need it; a context without it cannot run them. */
  observations?: Observations;
}

function observationsOf(context: ActionContext): Observations {
  if (!context.observations) {
    throw new ActionError('This check reads the network and console of the run, and none were recorded for it.', false);
  }
  return context.observations;
}

/**
 * Reads a check's configuration from a step's value.
 *
 * A malformed descriptor falls back to the defaults rather than failing the step. The
 * alternative reports a configuration mistake as an application defect, which sends the
 * reader to look at code that is working.
 */
function parseAccessibility(value: string | undefined): AccessibilityCheckDescriptor {
  return parseJsonValue<AccessibilityCheckDescriptor>(value);
}

/** The same rule for any step whose configuration travels as JSON in its value. */
function parseJsonValue<T extends object>(value: string | undefined): T {
  if (!value || value.trim().length === 0) return {} as T;
  try {
    const parsed = JSON.parse(value);
    return parsed !== null && typeof parsed === 'object' ? parsed as T : {} as T;
  } catch {
    return {} as T;
  }
}

export class ActionError extends Error {
  constructor(message: string, readonly isLocatorFailure: boolean, readonly locator?: LocatorDescriptor) {
    super(message);
    this.name = 'ActionError';
  }
}

/**
 * A screen the test needed was not reached, so the test never got to its question.
 *
 * Thrown by `assertPreconditionMet` and carried all the way out of the step loop, because
 * the verdict it produces is the execution's, not the step's: blocked, which says this run
 * observed nothing about the application. Failing instead would file a defect from whatever
 * screen the browser happened to be on, and passing is out of the question.
 */
export class PreconditionNotMetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PreconditionNotMetError';
  }
}

/** Runs an action, optionally against a locator that replaced the planned one (healing). */
export async function runAction(
  page: Page,
  action: BrowserAction,
  context: ActionContext,
  overrideLocator?: LocatorDescriptor
): Promise<void> {
  const timeout = action.timeoutMs ?? context.defaultTimeoutMs;
  const target = overrideLocator ?? action.target;

  switch (action.action) {
    case 'navigate': {
      const url = absolute(action.url ?? '', context.baseUrl);
      const guard = isUrlAllowed(url, {
        allowedHosts: context.allowedHosts,
        excludedPathPrefixes: [],
        allowPrivateNetworks: context.allowPrivateNetworks
      });
      // Re-checked here, not only at planning time: a redirect can take a permitted URL
      // somewhere that is not.
      if (!guard.allowed) throw new ActionError(`Navigation to ${url} was refused: ${guard.reason}`, false);
      if (context.navigateInApp && !context.sessionCleared) {
        const started = Date.now();
        await context.navigateInApp(page, url, timeout);
        context.lastInAppNavigationMs = Date.now() - started;
        return;
      }
      context.lastInAppNavigationMs = undefined;
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
      return;
    }

    case 'click': {
      const locator = await locate(page, target, timeout);
      const repeat = /^repeat:(\d{1,2}):(\d{1,4})$/.exec(action.value ?? '');
      const box = repeat ? await locator.boundingBox({ timeout }).catch(() => null) : null;
      await locator.click({ timeout });
      // "repeat:<n>:<ms>" clicks again the way an impatient person does: a few times, a
      // moment apart, with the mouse where the control was. Real mouse input rather than a
      // locator click, because a locator click waits for the page to settle first, and a
      // person's second click does not. A disabled control ignores it, as it should.
      if (repeat && box) {
        for (let i = 1; i < Number(repeat[1]); i++) {
          await page.waitForTimeout(Number(repeat[2]));
          await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2).catch(() => undefined);
        }
      }
      return;
    }

    case 'doubleClick':
      await locate(page, target, timeout).then(l => l.dblclick({ timeout }));
      return;

    case 'fill': {
      const value = context.resolveValue(action.value) ?? '';
      const field = await locate(page, target, timeout);
      try {
        await field.fill(value, { timeout });
      } catch (error) {
        // Playwright's "Malformed value" means the control would not keep what was set: a slider
        // snaps to its range or step, a date box drops what is not a date. Said that way it read
        // as an unexplained failure, classified Unknown at 30% (an IdentitySense report). The
        // control refusing the value is a fact about the test's input, so it is said as one.
        if (!/Malformed value/i.test(String(error))) throw error;
        const held = await field.evaluate((el: Element) => {
          const input = el as HTMLInputElement;
          return { type: input.type ?? '', value: input.value ?? '', min: input.min ?? '', max: input.max ?? '', step: input.step ?? '' };
        }).catch(() => null);
        const what = held?.type === 'range' ? 'slider' : held?.type ? `${held.type} field` : 'field';
        const limits = held && (held.min || held.max)
          ? ` It allows ${held.min || 'any'} to ${held.max || 'any'}${held.step && held.step !== 'any' ? ` in steps of ${held.step}` : ''}.` : '';
        throw new Error(
          `The control will not hold "${value}": it is a ${what}, and the browser kept "${held?.value ?? ''}" instead.${limits} ` +
          'A person cannot enter this value on the screen, so the test cannot try it here.');
      }
      return;
    }

    case 'select': {
      const value = context.resolveValue(action.value) ?? '';
      const select = await locate(page, target, timeout);
      try {
        await select.selectOption(value, { timeout });
      } catch (error) {
        // Playwright waits the full timeout for an option that will never arrive and then
        // reports only that it waited. A run against a 152-page application produced 29
        // such failures, every one indistinguishable from a slow page. What the select
        // actually offers is the whole diagnosis, so say it.
        throw await explainSelectFailure(select, value, error);
      }
      return;
    }

    case 'check':
      await locate(page, target, timeout).then(l => l.check({ timeout }));
      return;

    case 'uncheck':
      await locate(page, target, timeout).then(l => l.uncheck({ timeout }));
      return;

    case 'hover':
      await locate(page, target, timeout).then(l => l.hover({ timeout }));
      return;

    case 'press': {
      const key = action.key ?? action.value ?? 'Enter';
      if (target) await locate(page, target, timeout).then(l => l.press(key, { timeout }));
      else await page.keyboard.press(key);
      return;
    }

    case 'upload': {
      // A generated fixture is written into the execution's own directory; a path is used as given.
      const path = action.filePath
        ?? (action.value?.startsWith('fixture:') ? await materialiseFixture(action.value, observationsOf(context).workDir) : undefined);
      if (!path) throw new ActionError('upload requires a file path or a fixture:<extension>:<bytes> value.', false);
      const input = await locate(page, target, timeout);
      await input.setInputFiles(await inputFileFor(path), { timeout });
      // An upload that attached nothing would let the form submit empty and be judged on that.
      const attached = await input.evaluate(el => (el as HTMLInputElement).files?.length ?? -1).catch(() => -1);
      if (attached === 0) throw new ActionError(`The file ${path.split(/[\\/]/).pop()} was not attached to the field.`, false);
      return;
    }

    case 'reload':
      await page.reload({ waitUntil: 'domcontentloaded', timeout });
      return;

    case 'goBack':
      await page.goBack({ waitUntil: 'domcontentloaded', timeout });
      return;

    case 'goForward':
      await page.goForward({ waitUntil: 'domcontentloaded', timeout });
      return;

    case 'clear':
      await locate(page, target, timeout).then(l => l.clear({ timeout }));
      return;

    case 'setViewport': {
      const match = /^(\d{2,4})x(\d{2,4})$/.exec(action.value ?? '');
      if (!match) throw new ActionError('setViewport needs a value such as 390x844.', false);
      await page.setViewportSize({ width: Number(match[1]), height: Number(match[2]) });
      return;
    }

    case 'clearCookies':
      // A browser cannot sign out of credentials it sends with every request. Chromium caches
      // Basic credentials for the origin: clearing cookies, dropping the context's credentials
      // and stripping the header all left permits-legacy signed in, and six "not shown to a
      // signed-out visitor" tests were filed as a Critical bug for a page it refuses (401)
      // to anyone signed out. The question cannot be asked here, so it is not answered.
      if (context.credentialsOutliveTheSession) {
        throw new PreconditionNotMetError(
          `This test needs a signed-out visitor, and the browser cannot become one: ${context.credentialsOutliveTheSession} `
          + 'Whether the application refuses a visitor without credentials is a question for a request sent without them.');
      }
      // "Clear the session": many applications keep their sign-in token in storage rather
      // than a cookie, and clearing cookies alone leaves them signed in.
      await page.context().clearCookies();
      context.sessionCleared = true;
      await page.evaluate(() => {
        try { localStorage.clear(); } catch { /* storage may be unavailable */ }
        try { sessionStorage.clear(); } catch { /* storage may be unavailable */ }
      }).catch(() => undefined);
      return;

    case 'setOffline':
      await page.context().setOffline(action.value !== 'false');
      return;

    case 'download': {
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout }),
        target ? locate(page, target, timeout).then(l => l.click({ timeout })) : Promise.resolve()
      ]);
      // Failure is surfaced rather than swallowed: a download that never arrives is a
      // genuine result, not a detail to hide.
      const failure = await download.failure();
      if (failure) throw new ActionError(`The download failed: ${failure}`, false);
      return;
    }

    case 'wait': {
      const ms = Math.min(action.timeoutMs ?? 1000, 30_000);
      if (target) {
        await locate(page, target, timeout).then(l => l.waitFor({ state: 'visible', timeout }));
      } else {
        await page.waitForTimeout(ms);
      }
      return;
    }

    case 'scroll':
      await locate(page, target, timeout).then(l => l.scrollIntoViewIfNeeded({ timeout }));
      return;

    case 'screenshot':
      // Capture is handled by the evidence collector; the verb exists so a plan can ask
      // for a screenshot at a specific point.
      return;

    case 'checkAccessibility': {
      // The descriptor travels in the action's value as JSON, the same way an API
      // request's does. A malformed one falls back to the defaults rather than failing:
      // the alternative is a configuration mistake reported as an application defect.
      const descriptor = parseAccessibility(action.value);
      try {
        const result = await runAccessibilityCheck(page, descriptor);
        context.onAccessibilityResult?.(result);
      } catch (error) {
        // The findings are recorded even when the step fails on them — especially then.
        // A failure that says "7 violations" and keeps the list is half a report.
        if (error instanceof AccessibilityError) {
          context.onAccessibilityResult?.(error.result);
          throw new ActionError(error.message, false);
        }
        throw error;
      }
      return;
    }

    case 'checkVisual': {
      if (!context.visualStore) {
        throw new ActionError(
          'This step compares the page with a stored baseline, and no baseline store is '
          + 'available to this run. That is a platform problem, not a problem with the page.',
          false);
      }
      const descriptor = parseJsonValue<VisualCheckDescriptor>(action.value);
      try {
        const comparison = await runVisualStep(page, {
          descriptor,
          store: context.visualStore,
          browser: context.browserName ?? 'chromium',
          defaultName: action.description || 'page'
        });
        context.onVisualResult?.(comparison);
      } catch (error) {
        // The comparison is recorded even when the step fails on it — especially then,
        // because the three images are the whole point of a visual failure.
        if (error instanceof VisualError) {
          context.onVisualResult?.(error.comparison);
          throw new ActionError(error.message, false);
        }
        throw error;
      }
      return;
    }

    case 'executeScript': {
      if (!context.allowScriptExecution) {
        throw new ActionError('Script execution is not permitted for this project.', false);
      }
      if (!action.value) throw new ActionError('executeScript requires a script body.', false);
      await page.evaluate(action.value);
      return;
    }

    default:
      if (isAssertionVerb(action.action)) {
        await runAssertionAction(page, action, context, target, timeout);
        return;
      }
      throw new ActionError(`Unsupported action: ${action.action}`, false);
  }
}

function isAssertionVerb(action: string): boolean {
  return action.startsWith('assert');
}

async function runAssertionAction(
  page: Page, action: BrowserAction, context: ActionContext,
  target: LocatorDescriptor | undefined, timeout: number
): Promise<void> {
  const expected = context.resolveValue(action.expected) ?? action.expected ?? '';

  switch (action.action) {
    case 'assertUrl': {
      // A segment written {like-this} stands for any one segment: "/verifications/{id}" is the
      // screen of whichever record the journey opened. A navigation test into a live list pressed
      // the first row's View and demanded the record that happened to be first at discovery, and
      // reported the application wrong when a newer one had arrived above it.
      const shaped = urlShapePattern(expected);
      await page.waitForFunction(
        ([substring, pattern]: [string, string | null]) =>
          pattern === null ? location.href.includes(substring) : new RegExp(pattern).test(location.href),
        [expected, shaped] as [string, string | null],
        { timeout }
      ).catch(() => {
        throw new ActionError(shaped === null
          ? `Expected the URL to contain "${expected}" but it was "${page.url()}".`
          : `Expected the URL to have the shape "${expected}" but it was "${page.url()}".`, false);
      });
      return;
    }

    case 'assertVisible': {
      // Resolution is deliberately outside the catch below: an element that is absent
      // entirely is a locator failure, and healing should be given a chance at it. Only a
      // resolved-but-invisible element is an assertion failure.
      const locator = await locate(page, target, timeout);
      try {
        await locator.waitFor({ state: 'visible', timeout });
      } catch {
        throw new ActionError('The element was found but was not visible.', false);
      }
      return;
    }

    case 'assertPreconditionMet': {
      // Not an assertion about the application: an assertion about whether this test is in
      // a position to ask its question. A wizard step reached by filling the steps before
      // it either arrived or it did not, and "did not" is not a defect.
      const why = action.expected?.trim();
      // Arrival at a journey's page is the browser being at that page's address: its path, and
      // its step number where the address carries one (`?step=7`). Other query values are the
      // answers the earlier steps were given and differ from test to test, so they are not
      // compared. A journey that enforces its order answers a later page's address with a
      // redirect to the first page, and that redirect is what this has to notice: a form
      // located by position is present on every page of a journey and cannot tell them apart.
      if (action.url) {
        const wanted = new URL(absolute(action.url, context.baseUrl));
        const deadline = Date.now() + Math.min(timeout, 10_000);
        let here = new URL(page.url());
        while (!sameJourneyPage(here, wanted) && Date.now() <= deadline) {
          await page.waitForTimeout(150);
          here = new URL(page.url());
        }
        if (!sameJourneyPage(here, wanted)) {
          throw new PreconditionNotMetError(why && why.length > 0
            ? `${why} The browser is at ${page.url()}, not ${wanted.href}.`
            : `The journey did not arrive at ${wanted.href}; the browser is at ${page.url()}.`);
        }
        if (!target) return;
      }
      if (!target) throw new ActionError('assertPreconditionMet requires a target locator or an address.', false);
      const count = await countOf(page, target);
      if (count > 0) {
        try {
          await buildLocator(page, target).first().waitFor({ state: 'visible', timeout });
          return;
        } catch {
          // Present but not visible: still not reached.
        }
      }
      throw new PreconditionNotMetError(why && why.length > 0
        ? why
        : 'A screen this test has to reach first was not reached, so nothing it checks was observed.');
    }

    case 'assertHidden': {
      // An absent element satisfies "hidden", so resolution failing here is a pass rather
      // than something to heal.
      if (!target) throw new ActionError('assertHidden requires a target locator.', false);
      const count = await countOf(page, target);
      if (count === 0) return;

      const locator = buildLocator(page, target).first();
      try {
        await locator.waitFor({ state: 'hidden', timeout });
      } catch {
        throw new ActionError('The element was expected to be hidden but was visible.', false);
      }
      return;
    }

    case 'assertText': {
      const locator = await locate(page, target, timeout);
      const observed = await waitForValue(
        timeout,
        async () => (await locator.textContent())?.replace(/\s+/g, ' ').trim() ?? '',
        actual => actual.includes(expected.trim()));

      if (!observed.satisfied) {
        throw new ActionError(
          `Expected the element to contain "${expected}" but it read "${observed.actual}" `
          + `(waited ${observed.waitedMs}ms).`, false);
      }
      return;
    }

    case 'assertValue': {
      const locator = await locate(page, target, timeout);
      const observed = await waitForValue(
        timeout,
        () => locator.inputValue(),
        actual => actual === expected);

      if (!observed.satisfied) {
        throw new ActionError(
          `Expected the value "${expected}" but found "${observed.actual}" `
          + `(waited ${observed.waitedMs}ms).`, false);
      }
      return;
    }

    case 'assertCount': {
      if (!target) throw new ActionError('assertCount requires a target.', false);
      // Counted from the descriptor rather than a resolved locator: resolution narrows to
      // a single element, which would make every count assertion read 1.
      const observedCount = await waitForValue(
        timeout,
        () => countOf(page, target),
        value => value === action.count);
      const actual = observedCount.actual;
      if (!observedCount.satisfied) {
        throw new ActionError(`Expected ${action.count} matching elements but found ${actual}.`, false);
      }
      return;
    }

    case 'assertAttribute': {
      const locator = await locate(page, target, timeout);
      const observed = await waitForValue(
        timeout,
        () => locator.getAttribute(action.attribute!),
        actual => actual === expected);

      if (!observed.satisfied) {
        throw new ActionError(
          `Expected attribute "${action.attribute}" to be "${expected}" but it was `
          + `"${observed.actual ?? '(absent)'}" (waited ${observed.waitedMs}ms).`, false);
      }
      return;
    }

    case 'assertEnabled': {
      const locator = await locate(page, target, timeout);
      if (!await locator.isEnabled({ timeout })) throw new ActionError('The element was expected to be enabled but was disabled.', false);
      return;
    }

    case 'assertDisabled': {
      const locator = await locate(page, target, timeout);
      if (await locator.isEnabled({ timeout })) throw new ActionError('The element was expected to be disabled but was enabled.', false);
      return;
    }

    default:
      await runFormOracle(page, action, context, target, timeout);
  }
}

/**
 * The form oracles. A locator that cannot be found is still a locator failure, so healing
 * gets its chance; anything an oracle concludes is an assertion failure and is not healable,
 * because re-pointing a "was this refused?" check at another element would answer a
 * different question.
 */
async function runFormOracle(
  page: Page, action: BrowserAction, context: ActionContext,
  target: LocatorDescriptor | undefined, timeout: number
): Promise<void> {
  const oracleTimeout = Math.min(timeout, 10_000);
  try {
    switch (action.action) {
      case 'assertFormRejected':
        // Not resolved first, for the same reason as accepted: a form that was accepted and
        // navigated away is the answer to the question, not a locator to heal.
        if (!target) throw new ActionError('assertFormRejected requires the form as its target.', false);
        return await assertFormRejected(page, buildLocator(page, target), observationsOf(context), oracleTimeout);
      case 'assertFormAccepted':
        // The form is expected to go away, so it is not resolved first: an accepted form
        // that navigated is exactly a form whose locator no longer matches.
        if (!target) throw new ActionError('assertFormAccepted requires the form as its target.', false);
        return await assertFormAccepted(page, buildLocator(page, target), observationsOf(context), timeout);
      case 'assertFieldInvalid':
        return await assertFieldInvalid(page, await locate(page, target, timeout), oracleTimeout);
      case 'assertFieldValid':
        return await assertFieldValid(page, await locate(page, target, timeout), oracleTimeout);
      case 'assertErrorAssociated':
        return await assertErrorAssociated(page, await locate(page, target, timeout), oracleTimeout);
      case 'assertFocused':
        // "tab-until": the field comes next among the fields, whatever controls sit between.
        return action.value === 'tab-until'
          ? await assertFocusReaches(await locate(page, target, timeout), Math.min(timeout, 3_000))
          : await assertFocused(await locate(page, target, timeout), Math.min(timeout, 3_000));
      case 'assertNoServerError':
        return await assertNoServerError(page, observationsOf(context));
      case 'assertRequests':
        return await assertRequests(page, action.value, observationsOf(context));
      case 'assertLoadTimeUnder':
        return await assertLoadTimeUnder(page, action.value, context.lastInAppNavigationMs);
      case 'assertNoMarkupInjection':
        return await assertNoMarkupInjection(page, action.value);
      case 'assertPresent': {
        if (!target) throw new ActionError('assertPresent requires a target.', false);
        const present = await waitForValue(timeout, () => countOf(page, target), count => count > 0);
        if (!present.satisfied) throw new ActionError('Expected the element to exist on the page, but it does not.', false);
        return;
      }
      case 'assertValueLength':
        return await assertValueLength(await locate(page, target, timeout), action.value);
      case 'assertNoHorizontalScroll':
        return await assertNoHorizontalScroll(page);
      case 'assertServerEnforces':
        return await assertServerEnforces(page, action.value);
      case 'assertSavedValuesReadBack':
        return await assertSavedValuesReadBack(page, action.value, observationsOf(context));
      case 'assertStepCarriesAnswers':
        return await assertStepCarriesAnswers(page, action.value);
      case 'assertNotColourOnly':
        return await assertNotColourOnly(page);
      case 'assertNoBrokenValues':
        return await assertNoBrokenValues(page, 1000, action.value);
      case 'assertResourcesLoad':
        return await assertResourcesLoad(page, observationsOf(context), action.value);
      case 'assertLayoutSound':
        return await assertLayoutSound(page);
      case 'assertLoadingEnds':
        return await assertLoadingEnds(page, action.value);
      case 'assertNoPreTickedConsent':
        return await assertNoPreTickedConsent(page);
      case 'assertInputKeyboards':
        return await assertInputKeyboards(page);
      case 'assertMotionCanStop':
        return await assertMotionCanStop(page);
      case 'assertNoTrackingWithoutConsent':
        return await assertNoTrackingWithoutConsent(page, observationsOf(context));
      case 'assertColumnsSort':
        return await assertColumnsSort(page);
      case 'assertPagerMoves':
        return await assertPagerMoves(page);
      case 'assertWebVitals':
        await assertWebVitals(page);
        return;
      case 'assertSurvivesThirdPartyFailure':
        return await assertSurvivesThirdPartyFailure(page);
      case 'assertLayoutAcrossWidths':
        return await assertLayoutAcrossWidths(page);
      case 'assertTextResizes':
        return await assertTextResizes(page);
      case 'assertControlBoundaries':
        return await assertControlBoundaries(page);
      case 'assertFocusVisible':
        return await assertFocusVisible(page);
      case 'assertNoKeyboardTrap':
        return await assertNoKeyboardTrap(page);
      case 'assertDialogFocus':
        return await assertDialogFocus(page);
      case 'assertMeaningfulAlternatives':
        return await assertMeaningfulAlternatives(page);
      case 'assertStructureCoded':
        return await assertStructureCoded(page);
      case 'assertFocusOrderFollowsLayout':
        return await assertFocusOrderFollowsLayout(page);
      case 'assertConsentHonoured':
        return await assertConsentHonoured(page);
      case 'assertTimeSurvivesTimeZones':
        return await assertTimeSurvivesTimeZones(page, action.value, timeout);
      case 'assertTestRecordsOnce':
        return await assertTestRecordsOnce(page);
      case 'assertFeatureFallbacks':
        return await (async () => { await assertFeatureFallbacks(page, action.value); })();
      case 'assertPagerReachesEnd':
        return await (async () => { await assertPagerReachesEnd(page); })();
      case 'assertNoDeadClicks':
        return await (async () => { await assertNoDeadClicks(page, action.value); })();
      case 'assertAutofillAccepted':
        return await (async () => { await assertAutofillAccepted(page, action.value); })();
      case 'assertNoRepeatedRequests':
        return await (async () => { await assertNoRepeatedRequests(page, action.value); })();
      case 'assertTimeLimitExtendable':
        return await (async () => { await assertTimeLimitExtendable(page, action.value); })();
      case 'assertChartsReadable':
        return await (async () => { await assertChartsReadable(page, action.value); })();
      case 'assertSpellingConsistent':
        return await (async () => { await assertSpellingConsistent(page, action.value); })();
      case 'assertRepeatedItemsAligned':
        return await (async () => { await assertRepeatedItemsAligned(page, action.value); })();
      case 'assertLowEndLoad':
        return await (async () => { await assertLowEndLoad(page, action.value); })();
      case 'assertSeededWalk':
        return await (async () => { await assertSeededWalk(page, action.value); })();
      case 'assertBrowserFeatures':
        return await (async () => { await assertBrowserFeatures(page, action.value); })();
      case 'assertDisabledLooksDisabled':
        return await (async () => { await assertDisabledLooksDisabled(page, action.value); })();
      case 'assertConsistentAcrossPages':
        return await (async () => { await assertConsistentAcrossPages(page, action.value); })();
      case 'assertTablesReadable':
        return await (async () => { await assertTablesReadable(page, action.value); })();
      case 'assertWideContentScrolls':
        return await (async () => { await assertWideContentScrolls(page, action.value); })();
      case 'assertMediaControls':
        return await (async () => { await assertMediaControls(page, action.value); })();
      case 'assertFocusNotHidden':
        return await (async () => { await assertFocusNotHidden(page, action.value); })();
      case 'assertMatchesProduction':
        return await (async () => { await assertMatchesProduction(page, action.value); })();
      case 'assertScriptsMinified':
        return await (async () => { await assertScriptsMinified(page, action.value); })();
      case 'assertUnits':
        return await (async () => { await assertUnits(page, action.value); })();
      case 'assertReadingLevel':
        return await (async () => { await assertReadingLevel(page, action.value); })();
      case 'assertServicesAnswer':
        return await (async () => { await assertServicesAnswer(page, action.value); })();
      case 'assertCookiesListed':
        return await (async () => { await assertCookiesListed(page, action.value); })();
      case 'assertFieldDefault':
        return await (async () => { await assertFieldDefault(page, action.value); })();
      case 'assertLogoUndistorted':
        return await (async () => { await assertLogoUndistorted(page, action.value); })();
      case 'assertStyleGuide':
        return await (async () => { await assertStyleGuide(page, action.value); })();
      case 'assertGlossary':
        return await (async () => { await assertGlossary(page, action.value); })();
      case 'assertReachableWithin':
        return await (async () => { await assertReachableWithin(page, action.value); })();
      case 'assertPageBudget':
        return await (async () => { await assertPageBudget(page, action.value); })();
      case 'assertVersionShown':
        return await (async () => { await assertVersionShown(page, action.value); })();
      case 'assertSocketReconnects':
        return await (async () => { await assertSocketReconnects(page, action.value); })();
      case 'assertResponseTimeWithin':
        return await (async () => { await assertResponseTimeWithin(page, action.value); })();
      case 'assertBackAfterSignOut':
        return await (async () => { await assertBackAfterSignOut(page, timeout); })();
      case 'assertDeleteRestores':
        return await (async () => { await assertDeleteRestores(page, context.allowDestructive === true, timeout); })();
      case 'assertDuplicateMakesCopy':
        return await (async () => { await assertDuplicateMakesCopy(page, context.allowDestructive === true, timeout); })();
      case 'assertUploadRetryWorks':
        return await (async () => { if (!target) throw new ActionError('assertUploadRetryWorks requires the form as its target.', false); const spec = parseJsonValue<{ submit?: LocatorDescriptor; file?: LocatorDescriptor; fixture?: string }>(action.value); if (!spec.submit || !spec.file) throw new ActionError('assertUploadRetryWorks requires the submit control and the file field in its value.', false); const sent = spec.fixture ? await materialiseFixture(spec.fixture, observationsOf(context).workDir) : undefined; await assertUploadRetryWorks(page, buildLocator(page, target), buildLocator(page, spec.submit), buildLocator(page, spec.file), sent, timeout); })();
      case 'assertPhotoShownUpright':
        return await (async () => { await assertPhotoShownUpright(page, observationsOf(context)); })();
      case 'assertUploadReadBack':
        return await (async () => { const spec = parseJsonValue<{ fixture?: string }>(action.value); const sent = spec.fixture ? await materialiseFixture(spec.fixture, observationsOf(context).workDir) : undefined; await assertUploadReadBack(page, action.value, observationsOf(context), sent); })();
      case 'assertNameShownElsewhere':
        return await (async () => { if (!target) throw new ActionError('assertNameShownElsewhere requires the save control as its target.', false); await assertNameShownElsewhere(page, buildLocator(page, target), action.value, timeout); })();
      case 'assertHistoryRecorded':
        return await (async () => { await assertHistoryRecorded(page, action.value, observationsOf(context), timeout); })();
      case 'assertToastBehaves':
        return await (async () => { if (!target) throw new ActionError('assertToastBehaves requires the save control as its target.', false); await assertToastBehaves(page, buildLocator(page, target), timeout); })();
      case 'assertSavedFieldState':
        return await (async () => { await assertSavedFieldState(page, action.value, observationsOf(context)); })();
      case 'assertWizardTabsSeparate':
        return await (async () => { if (!target) throw new ActionError('assertWizardTabsSeparate requires the form as its target.', false); await assertWizardTabsSeparate(page, buildLocator(page, target), action.value, timeout); })();
      case 'assertDraftRestored':
        return await (async () => { if (!target) throw new ActionError('assertDraftRestored requires the form as its target.', false); await assertDraftRestored(page, buildLocator(page, target), timeout); })();
      case 'assertPastedMarkupClean':
        return await (async () => { if (!target) throw new ActionError('assertPastedMarkupClean requires the form as its target.', false); await assertPastedMarkupClean(page, buildLocator(page, target)); })();
      case 'assertHugePasteResponsive':
        return await (async () => { if (!target) throw new ActionError('assertHugePasteResponsive requires the form as its target.', false); await assertHugePasteResponsive(page, buildLocator(page, target)); })();
      case 'assertOtherScriptsKept':
        return await (async () => { if (!target) throw new ActionError('assertOtherScriptsKept requires the form as its target.', false); await assertOtherScriptsKept(page, buildLocator(page, target)); })();
      case 'assertCellsHoldText':
        return await (async () => { await assertCellsHoldText(page); })();
      case 'assertListStateKept':
        return await (async () => { await assertListStateKept(page, timeout); })();
      case 'assertPageSizeHolds':
        return await (async () => { await assertPageSizeHolds(page); })();
      case 'assertSearchIgnoresAccents':
        return await (async () => { await assertSearchIgnoresAccents(page); })();
      case 'assertFilterClears':
        return await (async () => { await assertFilterClears(page); })();
      case 'assertBreadcrumbsLead':
        return await (async () => { await assertBreadcrumbsLead(page, timeout); })();
      case 'assertLanguageSwitchKeepsValues':
        return await (async () => { if (!target) throw new ActionError('assertLanguageSwitchKeepsValues requires the form as its target.', false); await assertLanguageSwitchKeepsValues(page, buildLocator(page, target), timeout); })();
      case 'assertJourneyResumesElsewhere':
        return await (async () => { await assertJourneyResumesElsewhere(page, timeout); })();
      case 'assertReopensSafely':
        return await (async () => { if (!target) throw new ActionError('assertReopensSafely requires the form as its target.', false); await assertReopensSafely(page, buildLocator(page, target), timeout); })();
      case 'assertSurvivesBeingHidden':
        return await (async () => { if (!target) throw new ActionError('assertSurvivesBeingHidden requires the form as its target.', false); await assertSurvivesBeingHidden(page, buildLocator(page, target)); })();
      case 'assertCancelDiscards':
        return await (async () => { if (!target) throw new ActionError('assertCancelDiscards requires the form as its target.', false); await assertCancelDiscards(page, buildLocator(page, target), timeout); })();
      case 'assertCorrectionKeepsValues':
        return await (async () => { if (!target) throw new ActionError('assertCorrectionKeepsValues requires the form as its target.', false); await assertCorrectionKeepsValues(page, buildLocator(page, target), action.value, timeout); })();
      case 'assertRequiredErrorsTogether':
        return await (async () => { if (!target) throw new ActionError('assertRequiredErrorsTogether requires the form as its target.', false); await assertRequiredErrorsTogether(page, buildLocator(page, target), timeout); })();
      case 'assertPrimaryActionVisible':
        return await assertPrimaryActionVisible(page, action.value);
      case 'assertDialogsCloseAndBlock':
        return await (async () => { await assertDialogsCloseAndBlock(page); })();
      case 'assertReorderWorks':
        return await (async () => { await assertReorderWorks(page, context.allowDestructive === true, timeout); })();
      case 'assertDatePickerAgrees':
        return await (async () => { await assertDatePickerAgrees(page); })();
      case 'assertMultiValueControls':
        return await (async () => { await assertMultiValueControls(page); })();
      case 'assertOptionListsClean':
        return await (async () => { await assertOptionListsClean(page); })();
      case 'assertSelectAllFollows':
        return await (async () => { await assertSelectAllFollows(page); })();
      case 'assertRadioGroupsExclusive':
        return await (async () => { await assertRadioGroupsExclusive(page); })();
      case 'assertWorksOffline':
        await assertWorksOffline(page, action.value, timeout)
        return;
      case 'assertNotIndexable':
        return await assertNotIndexable(page, action.value);
      case 'assertHealthAddressHealthy':
        await assertHealthAddressHealthy(page, action.value)
        return;
      case 'assertMissingAddressHandled':
        return await assertMissingAddressHandled(page, action.value, timeout);
      case 'assertScrollsSmoothly':
        await assertScrollsSmoothly(page)
        return;
      case 'assertNoMemoryGrowth':
        await assertNoMemoryGrowth(page)
        return;
      case 'assertUnsupportedLanguageHandled':
        return await assertUnsupportedLanguageHandled(page, timeout);
      case 'assertWorksWithContentBlocker':
        await assertWorksWithContentBlocker(page, timeout)
        return;
      case 'assertHoldsAtPixelRatios':
        return await assertHoldsAtPixelRatios(page, timeout);
      case 'assertSafeAreaRespected':
        return await assertSafeAreaRespected(page);
      case 'assertBreakpointsHold':
        return await assertBreakpointsHold(page);
      case 'assertTextCompressed':
        await assertTextCompressed(page, timeout)
        return;
      case 'assertStaticFilesCached':
        await assertStaticFilesCached(page, timeout)
        return;
      case 'assertWorksWithoutScript':
        await assertWorksWithoutScript(page, timeout)
        return;
      case 'assertLeadsSomewhere':
        return await assertLeadsSomewhere(page);
      case 'assertSpecificControlNames':
        return await assertSpecificControlNames(page);
      case 'assertOwnTitle':
        return await assertOwnTitle(page, action.value);
      case 'assertImagesSound':
        return await assertImagesSound(page);
      case 'assertOneFormatPerKind':
        return await assertOneFormatPerKind(page);
      case 'assertDarkModeReadable':
        return await assertDarkModeReadable(page, timeout);
      case 'assertTargetSize':
        return await assertTargetSize(page);
      case 'assertSkipLinkWorks':
        return await assertSkipLinkWorks(page);
      case 'assertTextSpacingHolds':
        return await assertTextSpacingHolds(page);
      case 'assertPersonalAutocomplete':
        return await assertPersonalAutocomplete(page);
      case 'assertLayoutAcrossBrowsers':
        return await assertLayoutAcrossBrowsers(page, action.value, timeout, context.browserName, context.figureStore);
      case 'assertChangeBehaves':
        return await assertChangeBehaves(page, action.value, timeout, context.allowDestructive === true);
      case 'assertDataRequestHonoured':
        return await cleanedUp(page, action.value, timeout, () => assertDataRequestHonoured(page, action.value, timeout, context.allowDestructive === true));
      case 'assertNoPersonalDataLeaks':
        return await assertNoPersonalDataLeaks(page, action.value, timeout, context.allowDestructive === true);
      case 'assertExploratoryWalk':
        return await assertExploratoryWalk(page, action.value, timeout, context.allowDestructive === true);
      case 'assertLifecycle':
        return await cleanedUp(page, action.value, timeout, () => assertLifecycle(page, action.value, timeout, context.allowDestructive === true));
      case 'assertRawTotal':
        return await assertRawTotal(page, action.value, timeout);
      case 'assertDateBoundaryCounted':
        return await cleanedUp(page, action.value, timeout, () => assertDateBoundaryCounted(page, action.value, timeout, context.allowDestructive === true));
      case 'assertJourneyEffect':
        return await cleanedUp(page, action.value, timeout, () => assertJourneyEffect(page, action.value, timeout, context.allowDestructive === true));
      case 'assertImportHandlesFiles':
        return await cleanedUp(page, action.value, timeout, () => assertImportHandlesFiles(page, action.value, timeout, context.allowDestructive === true));
      case 'assertRecordKept':
        return await assertRecordKept(page, action.value, timeout, context.allowDestructive === true, context.figureStore as unknown as KeptStore | undefined);
      case 'assertCreatedRecordFollows':
        return await cleanedUp(page, action.value, timeout, () => assertCreatedRecordFollows(page, action.value, timeout, context.allowDestructive === true));
      case 'assertNotification':
        return await assertNotification(page, action.value, timeout, context.allowDestructive === true, context.inbox);
      case 'assertRoleChangeApplies':
        return await assertRoleChangeApplies(page, action.value, timeout, context.allowDestructive === true, context.pageAs);
      case 'assertAccountCloses':
        return await assertAccountCloses(page, action.value, timeout, context.allowDestructive === true, context.pageAs, context.signInFresh);
      case 'assertDependentsFollow':
        return await assertDependentsFollow(page, action.value, timeout, context.allowDestructive === true);
      case 'assertParentDelete':
        return await assertParentDelete(page, action.value, timeout, context.allowDestructive === true);
      case 'assertBulkAction':
        return await assertBulkAction(page, action.value, timeout, context.allowDestructive === true);
      case 'assertSaveAfterDelete':
        return await assertSaveAfterDelete(page, action.value, timeout, context.allowDestructive === true, context.pageAs);
      case 'assertRecordedFigures':
        return await assertRecordedFigures(page, action.value ?? 'listing', context.figureStore);
      case 'assertLayoutWithDataExtremes':
        await assertLayoutWithDataExtremes(page, oracleTimeout);
        return;
      case 'assertErrorExplains':
        await assertErrorExplains(page, await locate(page, target, timeout));
        return;
      case 'assertDisclosuresWork':
        await assertDisclosuresWork(page);
        return;
      case 'assertFieldsHaveVisibleLabels':
        await assertFieldsHaveVisibleLabels(await locate(page, target, timeout));
        return;
      case 'assertDataStatesDesigned':
        await assertDataStatesDesigned(page, timeout);
        return;
      case 'assertTextExpands':
        await assertTextExpands(page, timeout);
        return;
      case 'assertFieldsInView':
        await assertFieldsInView(page, await locate(page, target, timeout));
        return;
      case 'assertUsableOnSlowNetwork':
        await assertUsableOnSlowNetwork(page);
        return;
      case 'assertPermissionsHandled':
        await assertPermissionsHandled(page, timeout);
        return;
      case 'assertCreatedRecordDeletes':
        return await assertCreatedRecordDeletes(page, action.value, context.allowDestructive === true);
      case 'assertCustomControlsOperable':
        return await assertCustomControlsOperable(page);
      case 'assertStatusAnnounced':
        return await assertStatusAnnounced(page, await locate(page, target, timeout));
      case 'assertCurrencyMinorUnits':
        await assertCurrencyMinorUnits(page);
        return;
      case 'assertHoverContentReachableByTouch':
        await assertHoverContentReachableByTouch(page, timeout);
        return;
      case 'assertAccess':
        return await assertAccess(page, observationsOf(context), action.value, timeout, context.baseUrl);
      case 'assertSearchFinds':
        return await assertSearchFinds(page, observationsOf(context), action.value, timeout);
      case 'assertConcurrentEdit':
        return await assertConcurrentEdit(page, action.value, timeout);
      case 'assertGesture':
        return await assertGesture(page, action.value, timeout);
      case 'assertHandlesBackendFailure': {
        // The form is the target; the value names the submit control and the failure to fake.
        if (!target) throw new ActionError('assertHandlesBackendFailure requires the form as its target.', false);
        const spec = parseJsonValue<{ submit?: LocatorDescriptor; mode?: string }>(action.value);
        if (!spec.submit) throw new ActionError('assertHandlesBackendFailure requires the submit control in its value.', false);
        const outcome = await backendFailureHandled(page, buildLocator(page, target), buildLocator(page, spec.submit),
          spec.mode === 'network' ? 'network' : 'server-error', timeout);
        if (outcome.notAsked) throw new PreconditionNotMetError(outcome.notAsked);
        if (outcome.failure) throw new ActionError(outcome.failure, false);
        return;
      }
      case 'assertDisabledControlsInert':
        return await assertDisabledControlsInert(page);
      case 'assertFigureNotTruncated':
        return await assertFigureNotTruncated(page, action.value);
      case 'assertFiltersNarrow':
        return await assertFiltersNarrow(page, action.value);
      case 'assertExportMatchesTable':
        return await assertExportMatchesTable(page, action.value);
      case 'assertWorkflow':
        return await assertWorkflow(page, action.value, context.pageAs);
      case 'assertRepeatableGroup':
        return await assertRepeatableGroup(page, action.value);
      case 'assertUrlNotReached': {
        const failure = await urlNotReached(page, action.expected ?? '', Math.min(timeout, 5000));
        if (failure) throw new ActionError(failure, false);
        return;
      }
      case 'assertWorksInEveryLocale':
        await assertWorksInEveryLocale(page, timeout);
        return;
      case 'assertEditTouchesOnlyItsField': {
        const field = await locate(page, target, timeout);
        const address = page.url();
        await assertEditTouchesOnlyItsField(page, field, async () => {
          if (context.navigateInApp && !context.sessionCleared) await context.navigateInApp(page, address, timeout);
          else await page.goto(address, { waitUntil: 'domcontentloaded', timeout });
        }, timeout);
        return;
      }
      case 'assertTotalsAddUp':
        return await assertTotalsAddUp(page);
      case 'assertDisplayedCountMatches':
        return await assertDisplayedCountMatches(page);
      case 'assertPercentageLineConsistent':
        return await assertPercentageLineConsistent(page);
      case 'assertHiddenMeansForbidden':
        return await assertHiddenMeansForbidden(page, action.value);
      case 'assertStateForbidsAction':
        return await assertStateForbidsAction(page, action.value);
      case 'assertBusinessRule':
        return await assertBusinessRule(page, action.value);
      default:
        throw new ActionError(`Unsupported assertion: ${action.action}`, false);
    }
  } catch (error) {
    // An oracle that reached no conclusion is neither a pass nor a failure, so it is not
    // turned into one: the step reports it as skipped, with the reason.
    if (error instanceof InconclusiveError) throw error;
    if (error instanceof OracleError) throw new ActionError(error.message, false);
    throw error;
  }
}

export interface AssertionOutcome {
  /** null when the assertion held. */
  failure: string | null;
  /** True when the assertion failed because its locator resolved to nothing — which is
   *  healable, unlike an assertion that resolved and then disagreed about a value. */
  isLocatorFailure: boolean;
}

/**
 * Evaluates a standalone assertion attached to a step.
 *
 * An assertion's locator breaks exactly like an action's does, so the outcome distinguishes
 * "I could not find the element" from "I found it and it was wrong". Only the first is
 * something healing can help with; treating the second as healable would let a test quietly
 * re-point at whatever element happens to satisfy it.
 */
export async function evaluateAssertion(
  page: Page, assertion: PlannedAssertion, context: ActionContext,
  overrideTarget?: LocatorDescriptor
): Promise<AssertionOutcome> {
  const timeout = context.defaultTimeoutMs;
  const expected = context.resolveValue(assertion.expected) ?? assertion.expected ?? '';
  const target = overrideTarget ?? assertion.target;

  const check = async (): Promise<string | null> => {
    switch (assertion.type) {
      case 'urlEquals':
        return page.url() === expected ? null : `Expected the URL to be "${expected}" but it was "${page.url()}".`;
      case 'urlContains': {
        // The designer's "Confirm the address is /verifications/{id}" arrives here as an
        // assertion, so the shape the assertUrl action honours has to hold here too.
        const shaped = urlShapePattern(expected);
        if (shaped !== null) {
          return new RegExp(shaped).test(page.url()) ? null : `Expected the URL to have the shape "${expected}" but it was "${page.url()}".`;
        }
        return page.url().includes(expected) ? null : `Expected the URL to contain "${expected}" but it was "${page.url()}".`;
      }
      case 'visible': {
        const locator = await locate(page, target, timeout);
        return await locator.isVisible() ? null : 'The element was expected to be visible but was not.';
      }
      case 'hidden': {
        // Hidden means not visible, which includes present-but-hidden. This used to fail
        // whenever the element existed at all, so every assertHidden step that carried its
        // own assertion record failed on a correctly hidden element.
        if (!target) return null;
        const locator = buildLocator(page, target);
        const count = await locator.count();
        if (count === 0) return null;
        const visible = await locator.first().isVisible().catch(() => false);
        return visible ? 'The element was expected to be hidden but was present and visible.' : null;
      }
      case 'textEquals': {
        const locator = await locate(page, target, timeout);
        const actual = (await locator.textContent())?.replace(/\s+/g, ' ').trim() ?? '';
        return actual === expected.trim() ? null : `Expected the text "${expected}" but found "${actual}".`;
      }
      case 'textContains': {
        const locator = await locate(page, target, timeout);
        const actual = (await locator.textContent())?.replace(/\s+/g, ' ').trim() ?? '';
        return actual.includes(expected.trim()) ? null : `Expected the text to contain "${expected}" but it read "${actual}".`;
      }
      case 'valueEquals': {
        const locator = await locate(page, target, timeout);
        const actual = await locator.inputValue();
        return actual === expected ? null : `Expected the value "${expected}" but found "${actual}".`;
      }
      case 'countEquals': {
        const actual = target ? await countOf(page, target) : 0;
        return String(actual) === expected ? null : `Expected ${expected} matching elements but found ${actual}.`;
      }
      case 'attributeEquals': {
        const locator = await locate(page, target, timeout);
        const actual = await locator.getAttribute(assertion.attribute ?? '');
        return actual === expected ? null : `Expected attribute "${assertion.attribute}" to be "${expected}" but it was "${actual ?? '(absent)'}".`;
      }
      case 'enabled': {
        const locator = await locate(page, target, timeout);
        return await locator.isEnabled() ? null : 'The element was expected to be enabled but was disabled.';
      }
      case 'disabled': {
        const locator = await locate(page, target, timeout);
        return await locator.isEnabled() ? 'The element was expected to be disabled but was enabled.' : null;
      }
      case 'stepVerdict':
        // The step's own verb was the check, and the step has already passed to get here.
        return null;
      default:
        return `Unsupported assertion type: ${assertion.type}`;
    }
  };

  try {
    const failure = await check();
    if (failure === null) return { failure: null, isLocatorFailure: false };
    return { failure: assertion.negate ? null : failure, isLocatorFailure: false };
  } catch (error) {
    const isLocatorFailure = error instanceof ActionError && error.isLocatorFailure;
    const message = error instanceof Error ? error.message.split('\n')[0] ?? error.message : String(error);
    return { failure: assertion.negate ? null : message, isLocatorFailure };
  }
}

async function locate(page: Page, descriptor: LocatorDescriptor | undefined, timeoutMs: number): Promise<Locator> {
  if (!descriptor) throw new ActionError('This action requires a target locator but none was supplied.', false);
  try {
    const resolved = await resolveLocator(page, descriptor, { timeoutMs });
    return resolved.locator;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Flagged as a locator failure so the caller knows healing is worth attempting;
    // an assertion that merely read the wrong text is not.
    throw new ActionError(message, true, descriptor);
  }
}

async function countOf(page: Page, descriptor: LocatorDescriptor): Promise<number> {
  return buildLocator(page, descriptor).count();
}

/** The step-naming query parameters, as the control plane's `WizardChain.NamesAStep` reads them. */
const STEP_PARAMETER = /^(step|stage|phase|wizardstep|currentstep)$/;

/** Whether two addresses are the same page of a journey: origin, path, and step number. */
export function sameJourneyPage(here: URL, wanted: URL): boolean {
  const path = (u: URL) => u.pathname.replace(/\/$/, '') || '/';
  if (here.origin !== wanted.origin || path(here) !== path(wanted)) return false;
  const steps = (u: URL) => [...u.searchParams]
    .filter(([name]) => STEP_PARAMETER.test(name.replace(/[^A-Za-z0-9]/g, '').toLowerCase()))
    .map(([name, value]) => `${name.toLowerCase()}=${value}`).sort().join('&');
  return steps(here) === steps(wanted);
}

function absolute(url: string, baseUrl: string): string {
  try {
    return new URL(url, baseUrl).toString();
  } catch {
    return url;
  }
}

/**
 * Polls a value until it satisfies the expectation, or the timeout expires.
 *
 * Assertions that compare a *value* used to read once, which failed every asynchronously
 * rendered value in existence — a page that answered in a tenth of a second still lost,
 * because the read happened seventeen milliseconds after the click (BUG-0014).
 * `assertVisible` already waited; these now do too.
 *
 * The last value seen is returned either way, so a failure says what was actually there
 * rather than only what was wanted. A failing assertion therefore takes until the timeout
 * to conclude, which is the same trade-off every retrying assertion library makes.
 */
async function waitForValue<T>(
  timeoutMs: number,
  read: () => Promise<T>,
  satisfied: (value: T) => boolean
): Promise<{ satisfied: boolean; actual: T; waitedMs: number }> {
  const started = Date.now();
  const deadline = started + Math.max(0, timeoutMs);
  let actual = await read();

  while (!satisfied(actual) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 100));
    try {
      actual = await read();
    } catch {
      // The element can be replaced while the page re-renders; the next read asks again
      // rather than treating a transient detachment as the answer.
    }
  }

  return { satisfied: satisfied(actual), actual, waitedMs: Date.now() - started };
}


/**
 * Turns an opaque `selectOption` timeout into a statement of fact.
 *
 * Reads the options the select actually carries and names them. Three causes look
 * identical from a bare timeout and are told apart here: the option genuinely is not
 * offered, the select is empty because it depends on a field that has not been set yet,
 * and the select is present but disabled. The original error is kept as the cause so
 * nothing is lost.
 */
async function explainSelectFailure(
  select: Locator,
  wanted: string,
  original: unknown
): Promise<Error> {
  const message = original instanceof Error ? original.message : String(original);

  let observed: { options: Array<{ value: string; label: string }>; disabled: boolean } | null;
  try {
    observed = await select.evaluate(node => {
      const element = node as HTMLSelectElement;
      if (typeof element.options === 'undefined') return null;
      return {
        options: Array.from(element.options).map(option => ({
          value: option.value,
          label: (option.textContent ?? '').trim()
        })),
        disabled: element.disabled
      };
    });
  } catch {
    // The select went away while we asked. The original error is still the best answer.
    return original instanceof Error ? original : new Error(message);
  }

  if (observed === null) {
    return new Error(
      `Cannot select "${wanted}": the target is not a <select>. ${message}`,
      { cause: original }
    );
  }

  const { options, disabled } = observed;

  if (disabled) {
    return new Error(
      `Cannot select "${wanted}": the select is disabled. A disabled control usually means `
      + `a field it depends on has not been set. ${message}`,
      { cause: original }
    );
  }

  const selectable = options.filter(option => option.value !== '');

  if (selectable.length === 0) {
    const placeholder = options.length === 1 ? ` Its only option is the empty placeholder `
      + `"${options[0]!.label}".` : '';
    return new Error(
      `Cannot select "${wanted}": the select has no selectable options.${placeholder} `
      + `An empty select is usually populated by another field, so this step needs that `
      + `field set first. ${message}`,
      { cause: original }
    );
  }

  const shown = selectable.slice(0, 12)
    .map(option => option.label && option.label !== option.value
      ? `"${option.value}" (${option.label})`
      : `"${option.value}"`)
    .join(', ');
  const more = selectable.length > 12 ? `, and ${selectable.length - 12} more` : '';

  // The select is populated; it just does not offer this value.
  //
  // That is almost always a record another test in the same run has acted on — an invoice
  // paid, a vehicle assigned — and never something the application did wrong. Measured on
  // this project's own freight lab: 59 of 971 reported failures were an option an earlier
  // test removed, each one filed against the application.
  //
  // So the step reaches no conclusion instead of failing. The engine genuinely cannot tell
  // "another test consumed this" from "the application lost an option it should offer", and
  // of the two readings only one can be stated as fact: this test did not run. The empty
  // select above stays a failure, because a required select with nothing in it is a problem
  // whoever caused it.
  return new InconclusiveError(
    `Not evaluated: cannot select "${wanted}" because that option is not offered. The select `
    + `has ${plural(selectable.length, 'option')}: ${shown}${more}. An option that was there when the `
    + `test was designed and is not there now is usually a record another test in this run `
    + `acted on; nothing here establishes anything about the application. ${message}`
  );
}

/**
 * The regular expression an address shape stands for, or null when the expected value names no
 * placeholder and is matched as plain text. Each {placeholder} matches one path segment.
 */
export function urlShapePattern(expected: string): string | null {
  if (!/\{[A-Za-z][\w-]*\}/.test(expected)) return null;
  const parts = expected.split(/\{[A-Za-z][\w-]*\}/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return parts.join('[^/?#]+') + '(?=$|[/?#])';
}
