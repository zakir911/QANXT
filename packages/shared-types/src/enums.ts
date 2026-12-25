/**
 * Enum vocabularies mirrored from the .NET domain. The API serialises enums as
 * camelCase strings, so these unions are what actually travels on the wire.
 *
 * `packages/shared-types/test/contract.test.ts` asserts these stay in step with
 * `apps/api/src/QaNxt.Domain/Enums/Enums.cs`; if that test fails, the two sides
 * of the wire have drifted.
 */

export const BROWSER_ACTION_TYPES = [
  'navigate', 'click', 'doubleClick', 'fill', 'select', 'check', 'uncheck',
  'hover', 'press', 'upload', 'download', 'wait', 'screenshot', 'scroll',
  'reload', 'goBack', 'goForward', 'clear', 'setViewport', 'clearCookies', 'setOffline',
  'assertText', 'assertVisible', 'assertHidden', 'assertUrl', 'assertValue',
  'assertCount', 'assertAttribute', 'assertEnabled', 'assertDisabled',
  'assertFormRejected', 'assertFormAccepted', 'assertFieldInvalid', 'assertFieldValid',
  'assertErrorAssociated', 'assertFocused', 'assertNoServerError', 'assertRequests',
  'assertLoadTimeUnder', 'assertNoMarkupInjection', 'assertPresent', 'assertValueLength',
  'assertNoHorizontalScroll', 'assertServerEnforces', 'assertNotColourOnly',
  'assertTotalsAddUp', 'assertDisplayedCountMatches', 'assertPercentageLineConsistent',
  'assertHiddenMeansForbidden', 'assertStateForbidsAction', 'assertSavedValuesReadBack',
  'assertBusinessRule',
  'assertPreconditionMet', 'assertStepCarriesAnswers', 'assertNoBrokenValues', 'assertResourcesLoad',
  'assertLayoutSound', 'assertLoadingEnds', 'assertNoPreTickedConsent', 'assertInputKeyboards', 'assertMotionCanStop', 'assertNoTrackingWithoutConsent', 'assertColumnsSort', 'assertPagerMoves', 'assertWebVitals', 'assertSurvivesThirdPartyFailure', 'assertLayoutAcrossWidths', 'assertCurrencyMinorUnits', 'assertEditTouchesOnlyItsField', 'assertHoverContentReachableByTouch', 'assertWorksInEveryLocale', 'assertAccess', 'assertSearchFinds', 'assertConcurrentEdit', 'assertGesture', 'assertUrlNotReached', 'assertHandlesBackendFailure', 'assertDisabledControlsInert', 'assertFigureNotTruncated', 'assertFiltersNarrow', 'assertExportMatchesTable', 'assertWorkflow', 'assertRepeatableGroup', 'assertTextResizes', 'assertControlBoundaries', 'assertFocusVisible', 'assertNoKeyboardTrap', 'assertDialogFocus', 'assertStatusAnnounced', 'assertCustomControlsOperable', 'assertMeaningfulAlternatives', 'assertStructureCoded', 'assertFocusOrderFollowsLayout', 'assertConsentHonoured', 'assertTimeSurvivesTimeZones', 'assertCreatedRecordDeletes', 'assertPermissionsHandled', 'assertUsableOnSlowNetwork', 'assertFieldsInView', 'assertTextExpands', 'assertDataStatesDesigned', 'assertFieldsHaveVisibleLabels', 'assertDisclosuresWork', 'assertErrorExplains', 'assertLayoutWithDataExtremes', 'assertTestRecordsOnce', 'assertRecordedFigures', 'assertSaveAfterDelete', 'assertBulkAction', 'assertParentDelete', 'assertDependentsFollow', 'assertAccountCloses', 'assertRoleChangeApplies', 'assertNotification', 'assertCreatedRecordFollows', 'assertRecordKept', 'assertImportHandlesFiles', 'assertJourneyEffect', 'assertDateBoundaryCounted', 'assertRawTotal', 'assertLifecycle', 'assertExploratoryWalk', 'assertNoPersonalDataLeaks', 'assertDataRequestHonoured', 'assertChangeBehaves', 'assertLayoutAcrossBrowsers', 'assertPersonalAutocomplete', 'assertTextSpacingHolds', 'assertSkipLinkWorks', 'assertTargetSize', 'assertDarkModeReadable', 'assertOneFormatPerKind', 'assertImagesSound', 'assertOwnTitle', 'assertSpecificControlNames', 'assertLeadsSomewhere', 'assertWorksWithoutScript', 'assertStaticFilesCached', 'assertTextCompressed', 'assertBreakpointsHold', 'assertSafeAreaRespected', 'assertHoldsAtPixelRatios', 'assertWorksWithContentBlocker', 'assertUnsupportedLanguageHandled', 'assertNoMemoryGrowth', 'assertScrollsSmoothly', 'assertMissingAddressHandled', 'assertHealthAddressHealthy', 'assertNotIndexable', 'assertWorksOffline', 'assertRadioGroupsExclusive', 'assertSelectAllFollows', 'assertOptionListsClean', 'assertMultiValueControls', 'assertDatePickerAgrees', 'assertReorderWorks', 'assertDialogsCloseAndBlock', 'assertPrimaryActionVisible', 'assertRequiredErrorsTogether', 'assertCorrectionKeepsValues', 'assertCancelDiscards', 'assertSurvivesBeingHidden', 'assertReopensSafely', 'assertJourneyResumesElsewhere', 'assertLanguageSwitchKeepsValues', 'assertBreadcrumbsLead', 'assertFilterClears', 'assertSearchIgnoresAccents', 'assertPageSizeHolds', 'assertListStateKept', 'assertCellsHoldText', 'assertOtherScriptsKept', 'assertHugePasteResponsive', 'assertPastedMarkupClean', 'assertDraftRestored', 'assertWizardTabsSeparate', 'assertSavedFieldState', 'assertToastBehaves', 'assertHistoryRecorded', 'assertNameShownElsewhere', 'assertUploadReadBack', 'assertPhotoShownUpright', 'assertUploadRetryWorks', 'assertDuplicateMakesCopy', 'assertDeleteRestores', 'assertBackAfterSignOut', 'assertResponseTimeWithin', 'assertSocketReconnects', 'assertVersionShown', 'assertPageBudget', 'assertReachableWithin', 'assertGlossary', 'assertStyleGuide', 'assertLogoUndistorted', 'assertFieldDefault', 'assertCookiesListed', 'assertServicesAnswer', 'assertReadingLevel', 'assertUnits', 'assertScriptsMinified', 'assertMatchesProduction', 'assertFocusNotHidden', 'assertMediaControls', 'assertWideContentScrolls', 'assertTablesReadable', 'assertConsistentAcrossPages', 'assertDisabledLooksDisabled', 'assertBrowserFeatures', 'assertSeededWalk', 'assertLowEndLoad', 'assertRepeatedItemsAligned', 'assertSpellingConsistent', 'assertChartsReadable', 'assertTimeLimitExtendable', 'assertNoRepeatedRequests', 'assertAutofillAccepted', 'assertNoDeadClicks', 'assertPagerReachesEnd', 'assertFeatureFallbacks',
  'apiRequest',
  'checkAccessibility',
  'checkVisual',
  'executeScript'
] as const;
export type BrowserActionType = (typeof BROWSER_ACTION_TYPES)[number];

/** Verbs that assert rather than act. Used to decide how a step failure is reported. */
export const ASSERTION_ACTIONS: readonly BrowserActionType[] = [
  'assertText', 'assertVisible', 'assertHidden', 'assertUrl', 'assertValue',
  'assertCount', 'assertAttribute', 'assertEnabled', 'assertDisabled',
  'assertFormRejected', 'assertFormAccepted', 'assertFieldInvalid', 'assertFieldValid',
  'assertErrorAssociated', 'assertFocused', 'assertNoServerError', 'assertRequests',
  'assertLoadTimeUnder', 'assertNoMarkupInjection', 'assertPresent', 'assertValueLength',
  'assertNoHorizontalScroll', 'assertServerEnforces', 'assertNotColourOnly',
  'assertTotalsAddUp', 'assertDisplayedCountMatches', 'assertPercentageLineConsistent',
  'assertHiddenMeansForbidden', 'assertStateForbidsAction', 'assertSavedValuesReadBack',
  'assertBusinessRule', 'assertPreconditionMet', 'assertStepCarriesAnswers', 'assertNoBrokenValues',
  'assertResourcesLoad', 'assertLayoutSound', 'assertLoadingEnds', 'assertNoPreTickedConsent', 'assertInputKeyboards', 'assertMotionCanStop', 'assertNoTrackingWithoutConsent', 'assertColumnsSort', 'assertPagerMoves', 'assertWebVitals', 'assertSurvivesThirdPartyFailure', 'assertLayoutAcrossWidths', 'assertCurrencyMinorUnits', 'assertEditTouchesOnlyItsField', 'assertHoverContentReachableByTouch', 'assertWorksInEveryLocale', 'assertAccess', 'assertSearchFinds', 'assertConcurrentEdit', 'assertGesture', 'assertUrlNotReached', 'assertHandlesBackendFailure', 'assertDisabledControlsInert', 'assertFigureNotTruncated', 'assertFiltersNarrow', 'assertExportMatchesTable', 'assertWorkflow', 'assertRepeatableGroup', 'assertTextResizes', 'assertControlBoundaries', 'assertFocusVisible', 'assertNoKeyboardTrap', 'assertDialogFocus', 'assertStatusAnnounced', 'assertCustomControlsOperable', 'assertMeaningfulAlternatives', 'assertStructureCoded', 'assertFocusOrderFollowsLayout', 'assertConsentHonoured', 'assertTimeSurvivesTimeZones', 'assertCreatedRecordDeletes', 'assertPermissionsHandled', 'assertUsableOnSlowNetwork', 'assertFieldsInView', 'assertTextExpands', 'assertDataStatesDesigned', 'assertFieldsHaveVisibleLabels', 'assertDisclosuresWork', 'assertErrorExplains', 'assertLayoutWithDataExtremes', 'assertTestRecordsOnce', 'assertRecordedFigures', 'assertSaveAfterDelete', 'assertBulkAction', 'assertParentDelete', 'assertDependentsFollow', 'assertAccountCloses', 'assertRoleChangeApplies', 'assertNotification', 'assertCreatedRecordFollows', 'assertRecordKept', 'assertImportHandlesFiles', 'assertJourneyEffect', 'assertDateBoundaryCounted', 'assertRawTotal', 'assertLifecycle', 'assertExploratoryWalk', 'assertNoPersonalDataLeaks', 'assertDataRequestHonoured', 'assertChangeBehaves', 'assertLayoutAcrossBrowsers', 'assertPersonalAutocomplete', 'assertTextSpacingHolds', 'assertSkipLinkWorks', 'assertTargetSize', 'assertDarkModeReadable', 'assertOneFormatPerKind', 'assertImagesSound', 'assertOwnTitle', 'assertSpecificControlNames', 'assertLeadsSomewhere', 'assertWorksWithoutScript', 'assertStaticFilesCached', 'assertTextCompressed', 'assertBreakpointsHold', 'assertSafeAreaRespected', 'assertHoldsAtPixelRatios', 'assertWorksWithContentBlocker', 'assertUnsupportedLanguageHandled', 'assertNoMemoryGrowth', 'assertScrollsSmoothly', 'assertMissingAddressHandled', 'assertHealthAddressHealthy', 'assertNotIndexable', 'assertWorksOffline', 'assertRadioGroupsExclusive', 'assertSelectAllFollows', 'assertOptionListsClean', 'assertMultiValueControls', 'assertDatePickerAgrees', 'assertReorderWorks', 'assertDialogsCloseAndBlock', 'assertPrimaryActionVisible', 'assertRequiredErrorsTogether', 'assertCorrectionKeepsValues', 'assertCancelDiscards', 'assertSurvivesBeingHidden', 'assertReopensSafely', 'assertJourneyResumesElsewhere', 'assertLanguageSwitchKeepsValues', 'assertBreadcrumbsLead', 'assertFilterClears', 'assertSearchIgnoresAccents', 'assertPageSizeHolds', 'assertListStateKept', 'assertCellsHoldText', 'assertOtherScriptsKept', 'assertHugePasteResponsive', 'assertPastedMarkupClean', 'assertDraftRestored', 'assertWizardTabsSeparate', 'assertSavedFieldState', 'assertToastBehaves', 'assertHistoryRecorded', 'assertNameShownElsewhere', 'assertUploadReadBack', 'assertPhotoShownUpright', 'assertUploadRetryWorks', 'assertDuplicateMakesCopy', 'assertDeleteRestores', 'assertBackAfterSignOut', 'assertResponseTimeWithin', 'assertSocketReconnects', 'assertVersionShown', 'assertPageBudget', 'assertReachableWithin', 'assertGlossary', 'assertStyleGuide', 'assertLogoUndistorted', 'assertFieldDefault', 'assertCookiesListed', 'assertServicesAnswer', 'assertReadingLevel', 'assertUnits', 'assertScriptsMinified', 'assertMatchesProduction', 'assertFocusNotHidden', 'assertMediaControls', 'assertWideContentScrolls', 'assertTablesReadable', 'assertConsistentAcrossPages', 'assertDisabledLooksDisabled', 'assertBrowserFeatures', 'assertSeededWalk', 'assertLowEndLoad', 'assertRepeatedItemsAligned', 'assertSpellingConsistent', 'assertChartsReadable', 'assertTimeLimitExtendable', 'assertNoRepeatedRequests', 'assertAutofillAccepted', 'assertNoDeadClicks', 'assertPagerReachesEnd', 'assertFeatureFallbacks'
];

export const LOCATOR_STRATEGIES = [
  'role', 'testId', 'label', 'placeholder', 'text', 'altText', 'title', 'css', 'xpath'
] as const;
export type LocatorStrategy = (typeof LOCATOR_STRATEGIES)[number];

export const RUN_TRIGGERS = ['manual', 'scheduled', 'cicd', 'api', 'agent'] as const;
export type RunTrigger = (typeof RUN_TRIGGERS)[number];

export const BROWSER_TYPES = ['chromium', 'firefox', 'webkit'] as const;
export type BrowserType = (typeof BROWSER_TYPES)[number];

export const EXECUTION_STATUSES = [
  'pending', 'queued', 'running', 'passed', 'failed', 'skipped', 'blocked',
  'healed', 'flaky', 'timedOut', 'cancelled', 'error'
] as const;
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];

export const FAILURE_CATEGORIES = [
  'unknown', 'applicationDefect', 'testDefect', 'environmentDefect', 'locatorChange',
  'timingIssue', 'networkIssue', 'authenticationIssue', 'dataIssue', 'thirdPartyDependency'
] as const;
export type FailureCategory = (typeof FAILURE_CATEGORIES)[number];

export const ELEMENT_KINDS = [
  'unknown', 'link', 'button', 'textInput', 'passwordInput', 'numberInput', 'dateInput',
  'fileInput', 'checkbox', 'radio', 'select', 'textArea', 'form', 'table', 'dialog',
  'menu', 'tab', 'navigation', 'heading', 'image', 'alert', 'text'
] as const;
export type ElementKind = (typeof ELEMENT_KINDS)[number];

export const PAGE_KINDS = [
  // Appended, never reordered: the kind is stored as this list's index.
  // `document` is not a screen — it is a JSON (or other machine-readable) response that a
  // browser happened to render. It is already recorded on the API surface, where contract
  // checks belong; keeping it in the page list as well is what put accessibility, contrast,
  // viewport and load-time tests on responses that have no layout to be wrong about.
  'unknown', 'login', 'dashboard', 'list', 'detail', 'form', 'report', 'settings', 'error',
  'document'
] as const;
export type PageKind = (typeof PAGE_KINDS)[number];

export type BrowserName = 'chromium' | 'firefox' | 'webkit';
export type HealingPolicy = 'never' | 'suggest' | 'auto';
export type AuthenticationStrategy = 'none' | 'formLogin' | 'storageState' | 'bearerToken' | 'basicAuth' | 'tokenLogin';
export type TestPriority = 'critical' | 'high' | 'medium' | 'low';
export type RiskLevel = 'critical' | 'high' | 'medium' | 'low';
export const ASSERTION_TYPES = [
  'textEquals', 'textContains', 'visible', 'hidden', 'urlEquals', 'urlContains',
  'valueEquals', 'countEquals', 'attributeEquals', 'enabled', 'disabled',
  'httpStatusEquals', 'noConsoleErrors',
  'responseStatusIn', 'responseTimeUnderMs', 'responseBodyContains',
  'responseJsonPathEquals', 'responseJsonPathExists', 'responseJsonPathMatches',
  'responseHeaderEquals', 'responseSchemaMatches', 'stepVerdict', 'responseCarriesNoError',
  'responseJsonArrayOrdered', 'responseJsonArrayAllEqual', 'responseJsonArrayAtMost', 'responseJsonPathType'
] as const;
export type AssertionType = (typeof ASSERTION_TYPES)[number];

/** Assertion types evaluated against an HTTP response rather than a page. */
export const RESPONSE_ASSERTION_TYPES: readonly AssertionType[] = [
  'httpStatusEquals', 'responseStatusIn', 'responseTimeUnderMs', 'responseBodyContains',
  'responseJsonPathEquals', 'responseJsonPathExists', 'responseJsonPathMatches',
  'responseHeaderEquals', 'responseSchemaMatches', 'responseCarriesNoError',
  'responseJsonArrayOrdered', 'responseJsonArrayAllEqual', 'responseJsonArrayAtMost', 'responseJsonPathType'
];

export const TEST_CASE_KINDS = ['ui', 'api', 'mixed'] as const;
export type TestCaseKind = (typeof TEST_CASE_KINDS)[number];

export const API_AUTH_MODES = [
  'none', 'inheritSession', 'bearer', 'basic', 'apiKeyHeader', 'apiKeyQuery',
  'oAuth2ClientCredentials'
] as const;
export type ApiAuthMode = (typeof API_AUTH_MODES)[number];
