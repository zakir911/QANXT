namespace QaNxt.Domain.Enums;

/// <summary>Built-in roles. Roles are stored as rows so customers can add their own,
/// but these seven are seeded and referenced by the permission matrix.</summary>
public enum SystemRole
{
    SuperAdmin = 0,
    OrganizationAdmin = 1,
    ProjectAdmin = 2,
    QaLead = 3,
    QaEngineer = 4,
    Developer = 5,
    Viewer = 6
}

public enum UserStatus { Invited = 0, Active = 1, Suspended = 2, Disabled = 3 }

public enum AuthenticationStrategy
{
    /// <summary>The application needs no login.</summary>
    None = 0,
    /// <summary>Username/password typed into a form, described declaratively.</summary>
    FormLogin = 1,
    /// <summary>Playwright storage state (cookies + localStorage) supplied up front.</summary>
    StorageState = 2,
    /// <summary>A bearer token injected as an Authorization header.</summary>
    BearerToken = 3,
    /// <summary>HTTP basic authentication.</summary>
    BasicAuth = 4,
    /// <summary>
    /// Credentials exchanged for a token, which is then sent as a header.
    ///
    /// What <see cref="BearerToken"/> is not: that one needs a token somebody has already
    /// obtained and pasted in, which expires. The normal shape of a JSON API is an endpoint
    /// that takes a username and password and answers with a token, and until this existed
    /// an application built that way could only be mapped as an anonymous visitor — three
    /// public pages of a system with none of its screens behind them.
    ///
    /// The endpoint, the field the token comes back in, and the header it goes out in are
    /// described in the login flow rather than guessed, with the common spellings tried
    /// when the description does not say.
    /// </summary>
    TokenLogin = 5
}

public enum DiscoveryStatus { Queued = 0, Running = 1, Completed = 2, Failed = 3, Cancelled = 4, PartiallyCompleted = 5 }

public enum ElementKind
{
    Unknown = 0, Link = 1, Button = 2, TextInput = 3, PasswordInput = 4, NumberInput = 5,
    DateInput = 6, FileInput = 7, Checkbox = 8, Radio = 9, Select = 10, TextArea = 11,
    Form = 12, Table = 13, Dialog = 14, Menu = 15, Tab = 16, Navigation = 17,
    Heading = 18, Image = 19, Alert = 20, Text = 21
}

// Document = 9 is a JSON response a browser rendered, not a screen. Values are stored as
// integers, so these are appended and never reordered.
public enum PageKind { Unknown = 0, Login = 1, Dashboard = 2, List = 3, Detail = 4, Form = 5, Report = 6, Settings = 7, Error = 8, Document = 9 }

public enum TestCaseSource
{
    Manual = 0, AiGenerated = 1, RecordedJourney = 2, Imported = 3,
    /// <summary>Produced by the deterministic form-level test engine. No model was involved,
    /// so it is not labelled AI-generated.</summary>
    RuleGenerated = 4,
    /// <summary>Made from a confirmed defect so that it stays tested.</summary>
    DefectRegression = 5
}

/// <summary>The professional QA taxonomy every test is filed under.
///
/// One category per test, the one its oracle checks. Tags still carry everything else; the
/// category is what coverage is counted by, so a test that is "a bit of everything" would
/// make every coverage number mean nothing.</summary>
public enum TestCategory
{
    Functional = 0, Negative = 1, Boundary = 2, Equivalence = 3, Validation = 4,
    InputValidation = 5, CrossField = 6, Dynamic = 7, MultiStep = 8, Workflow = 9,
    Regression = 10, Accessibility = 11, Security = 12, Api = 13, Performance = 14,
    Compatibility = 15, Responsive = 16, Visual = 17, Usability = 18, Exploratory = 19,
    DataIntegrity = 20, StateTransition = 21, ErrorHandling = 22, Reliability = 23,
    Recovery = 24, Smoke = 25
}

/// <summary>Where a test is in its life. Only Active tests are selected by "run all".</summary>
public enum TestCaseLifecycle { Draft = 0, Active = 1, Disabled = 2, Deprecated = 3, Archived = 4 }

/// <summary>Whether a machine can decide the test's verdict.</summary>
public enum AutomationStatus { Automated = 0, HumanVerification = 1, PartiallyAutomated = 2 }

public enum HumanTaskStatus { Pending = 0, Passed = 1, Failed = 2, Blocked = 3, NotApplicable = 4 }

/// <summary>How much of something could be tested, and why not the rest.</summary>
public enum CoverageGapStatus { PartiallyCovered = 0, NotCovered = 1, HumanRequired = 2, Unsupported = 3, Unknown = 4 }

public enum TestingMode { Quick = 0, Standard = 1, Comprehensive = 2, FullRegression = 3, Custom = 4 }

/// <summary>A finding read from a form's structure rather than from running it. Kept apart
/// from test failures: a heuristic is a reason to look, not a defect.</summary>
public enum FormFindingKind { UsabilityHeuristic = 0, SecurityIndicator = 1, AccessibilityIndicator = 2 }

public enum TestPriority { Critical = 0, High = 1, Medium = 2, Low = 3 }

public enum RiskLevel { Critical = 0, High = 1, Medium = 2, Low = 3 }

/// <summary>Verbs the execution engine understands. AI-authored plans are validated
/// against exactly this closed set before anything touches a browser.</summary>
public enum BrowserActionType
{
    Navigate = 0, Click = 1, DoubleClick = 2, Fill = 3, Select = 4, Check = 5, Uncheck = 6,
    Hover = 7, Press = 8, Upload = 9, Download = 10, Wait = 11, Screenshot = 12, Scroll = 13,
    /// <summary>Browser-state actions the form engine's state, recovery and exploratory
    /// tests need: reload, history, clearing a field, the viewport, the session, the network.</summary>
    Reload = 14, GoBack = 15, GoForward = 16, Clear = 17, SetViewport = 18, ClearCookies = 19,
    SetOffline = 40,
    AssertText = 20, AssertVisible = 21, AssertHidden = 22, AssertUrl = 23, AssertValue = 24,
    AssertCount = 25, AssertAttribute = 26, AssertEnabled = 27, AssertDisabled = 28,
    /// <summary>Performs an HTTP request against the application's API rather than driving
    /// the browser. It is a step verb rather than a separate execution model so that runs,
    /// evidence, failure analysis, healing policy and quality gates all apply unchanged.
    /// Its request is described by <c>TestStep.ApiRequestJson</c>.</summary>
    ApiRequest = 30,
    /// <summary>Runs axe-core against the page and reports what it finds.
    ///
    /// A step verb rather than a separate mode, for the same reason as ApiRequest: runs,
    /// evidence, failure analysis and quality gates all apply unchanged. Its configuration
    /// is described by <c>TestStep.AccessibilityJson</c>.
    ///
    /// Automated checks find roughly a third of WCAG issues, so a clean result is reported
    /// as "no violations found by these rules" and never as "accessible".</summary>
    CheckAccessibility = 31,
    /// <summary>Captures the page and compares it with a stored baseline.
    ///
    /// The verdict defaults to REVIEW rather than FAIL, because most visual differences
    /// are intentional — somebody changed the design. A check that fails the build on every
    /// deliberate change is one a team switches off within a fortnight, and a switched-off
    /// check finds nothing.</summary>
    CheckVisual = 32,
    /// <summary>Form oracles. Each answers one question about the application's behaviour
    /// without needing to know its wording: was the submission refused or accepted, is this
    /// field reported invalid, is its error programmatically tied to it, did the server
    /// error, how many requests did a submit send, did input come back as live markup.
    /// Configuration, where a verb takes any, travels as JSON in the step's value.</summary>
    AssertFormRejected = 50, AssertFormAccepted = 51, AssertFieldInvalid = 52, AssertFieldValid = 53,
    AssertErrorAssociated = 54, AssertFocused = 55, AssertNoServerError = 56, AssertRequests = 57,
    AssertLoadTimeUnder = 58, AssertNoMarkupInjection = 59, AssertPresent = 60, AssertValueLength = 61,
    AssertNoHorizontalScroll = 62,
    /// <summary>Asks whether the server enforces the rule the browser enforces.
    ///
    /// Sends the same submission straight to the form's endpoint, with the session's own
    /// cookies and without the DOM in the way, and reports whether it was refused. It is
    /// only meaningful after a step has shown the browser refusing the same values, which
    /// is why the designer always emits the pair: on its own, a server that accepts a value
    /// nothing else objects to is not a defect. Its configuration travels as JSON in the
    /// step's value.</summary>
    AssertServerEnforces = 63,
    /// <summary>Looks for information a page carries by colour alone.
    ///
    /// axe-core does not report this: it checks colour contrast, which is a different
    /// question from whether a colour is the only thing saying what a row is. Reported only
    /// where a column's text-free cells disagree about colour, because one colour is
    /// decoration and two or more is data.</summary>
    AssertNotColourOnly = 64,
    /// <summary>Checks that a stated total equals the sum of the lines above it.
    ///
    /// The cheapest arithmetic question there is, and one almost no generated suite asks:
    /// a table that shows its own total is asserting something checkable, and a total that
    /// does not tie out is a defect whatever the business rules are.</summary>
    AssertTotalsAddUp = 65,
    /// <summary>Checks that a count a page states matches the rows it actually shows.
    ///
    /// "42 shipments" above three rows is either a wrong count or a wrong list, and the
    /// usual cause is a count taken before the filter was applied. Paginated pages are read
    /// through their own "showing X to Y of N" wording rather than guessed at.</summary>
    AssertDisplayedCountMatches = 66,
    /// <summary>Checks that an amount labelled with a percentage derives from a figure
    /// stated before it.
    ///
    /// A line that says "VAT (20%)" or "Fuel surcharge (11.5%)" is claiming to be that
    /// percentage of something. If it is that percentage of nothing on the page the
    /// arithmetic does not tie out; if it is only that percentage of a figure printed
    /// below it, it was computed from a total that did not exist yet.</summary>
    AssertPercentageLineConsistent = 67,
    /// <summary>Checks that a control this identity cannot see is also refused by the
    /// server.
    ///
    /// The authorization counterpart of <see cref="AssertServerEnforces"/>. Hiding a button
    /// is presentation; refusing the request is authorization, and an application that does
    /// only the first is open to anyone who can use a terminal. Its configuration travels
    /// as JSON in the step's value.</summary>
    AssertHiddenMeansForbidden = 68,
    /// <summary>Checks that an entity in a terminal state refuses an action that would
    /// advance it.
    ///
    /// A cancelled order that can still be shipped, or a rejected declaration that can
    /// still be released, is a state machine enforced only by which buttons are drawn. Its
    /// configuration travels as JSON in the step's value.</summary>
    AssertStateForbidsAction = 69,
    /// <summary>Checks that the values a submission carried are still there when the record
    /// the application moved to is opened again.
    ///
    /// The thing a tester does after pressing Save. The engine used to declare it out of
    /// reach — "a stored record is only observable where the application shows it back" —
    /// which is true of the database and not of the page: an application that redirects
    /// after a save is showing the record back by its own choice. Where the application
    /// stays on the form instead, the oracle concludes nothing rather than guessing at
    /// which page holds the record. The values travel as JSON in the step's value.</summary>
    AssertSavedValuesReadBack = 70,
    /// <summary>Checks one business rule the application's owner stated against the figures a
    /// screen shows.
    ///
    /// The only verb here that needs to be told something. Everything else asks a question the
    /// application answers about itself — does this total equal its lines, does this count match
    /// these rows — and so finds a defect whatever the business is. A surcharge applied to the
    /// gross rather than the net answers every one of those correctly and is still wrong. The
    /// rule travels in the step's value, in the owner's own words, and the worker parses it:
    /// never eval, and a field the screen does not show makes the step inconclusive rather than
    /// passed.</summary>
    AssertBusinessRule = 71,
    /// <summary>Only permitted when the project explicitly allows scripting AND the caller
    /// holds the execution:script permission. Rejected by default.</summary>
    /// <summary>Checks that a screen a test needs was actually reached, and ends the
    /// execution as <b>blocked</b> rather than failed when it was not.
    ///
    /// A wizard spread across addresses is driven to its later steps by filling and
    /// submitting the steps before them, so every test of such a step carries a prologue.
    /// If the prologue does not arrive, the test's own question was never asked: letting
    /// the oracle run anyway would judge the application from whatever screen it happened
    /// to be on, and reporting that as a failure would file a defect against behaviour
    /// nothing observed. Blocked is the one verdict that says this says nothing about the
    /// application, and it is counted in its own column rather than as coverage.</summary>
    AssertPreconditionMet = 72,
    /// <summary>Checks that a step of a wizard still holds what the steps before it were
    /// given. Three outcomes, including no verdict for a step that shows nothing back —
    /// see <c>assertStepCarriesAnswers</c> in the worker's form oracles.</summary>
    AssertStepCarriesAnswers = 73,
    /// <summary>Checks that the page prints no value a program failed to produce: £NaN,
    /// "undefined" where a figure belongs, [object Object], Invalid Date, a template
    /// placeholder that was never filled. See <c>assertNoBrokenValues</c> in the worker.</summary>
    AssertNoBrokenValues = 74,
    /// <summary>Checks that the page's own document answered 2xx and that every script,
    /// stylesheet, font, image and media file it asked for from its own origin loaded. See
    /// <c>assertResourcesLoad</c> in the worker. Configuration travels as JSON in the value,
    /// where document false or resources false asks only the other half.</summary>
    AssertResourcesLoad = 75,
    /// <summary>Controls drawn over each other, covered, cut off at the window edge, or text clipped by its box. See <c>assertLayoutSound</c> in the worker.</summary>
    AssertLayoutSound = 76,
    /// <summary>A spinner, skeleton, indefinite progress bar or aria-busy region that is still showing after a time limit (milliseconds in the value).</summary>
    AssertLoadingEnds = 77,
    /// <summary>A marketing-consent checkbox already ticked when the page opens.</summary>
    AssertNoPreTickedConsent = 78,
    /// <summary>A field whose label says it holds an email, phone number, code or amount, with markup that brings up a full text keyboard on a phone.</summary>
    AssertInputKeyboards = 79,
    /// <summary>Large content moving for more than five seconds with no pause, stop or hide control (WCAG 2.2.2).</summary>
    AssertMotionCanStop = 80,
    /// <summary>Analytics or advertising requests and cookies before consent, and email addresses sent to another site in a request address.</summary>
    AssertNoTrackingWithoutConsent = 81,
    /// <summary>A number or date column offered as sortable that is out of order after its header is pressed, or a text column whose header changes nothing.</summary>
    AssertColumnsSort = 82,
    /// <summary>Next showing the same rows, an empty page or overlapping rows, or Previous not bringing back the first page.</summary>
    AssertPagerMoves = 83,
    /// <summary>Largest contentful paint, layout shift and responsiveness past Google's "poor" boundaries, on two loads.</summary>
    AssertWebVitals = 84,
    /// <summary>The page's own content gone, or a spinner left, when every other site it loads from is unreachable.</summary>
    AssertSurvivesThirdPartyFailure = 85,
    /// <summary>Overlapping, covered or cut-off controls, clipped text or sideways scrolling at any of eight common widths from 320 to 1920px.</summary>
    AssertLayoutAcrossWidths = 86,
    /// <summary>An amount whose currency is named shown with decimals that currency does not have (ISO 4217).</summary>
    AssertCurrencyMinorUnits = 87,
    /// <summary>Saving a change to one field of an edit form changed another field of the record.</summary>
    AssertEditTouchesOnlyItsField = 88,
    /// <summary>A menu hovering reveals that a tap on a touch screen cannot reach.</summary>
    AssertHoverContentReachableByTouch = 89,
    ExecuteScript = 90,
    /// <summary>The page prints a broken value or throws in another locale and time zone, and
    /// not in the default one.</summary>
    AssertWorksInEveryLocale = 91,
    /// <summary>What the owner stated about access, read as the signed-in account: the page it
    /// lands on, a screen open to it or refused, a control offered or withheld.</summary>
    AssertAccess = 92,
    /// <summary>A search the owner stated on known data shows the expected row, and a search for
    /// something that cannot exist does not.</summary>
    AssertSearchFinds = 93,
    /// <summary>The owner's policy for the same record saved from two tabs: the later save, made
    /// from a screen opened before the earlier one was saved, is refused or wins.</summary>
    AssertConcurrentEdit = 94,
    /// <summary>A swipe or pinch the owner described, sent as real touch input, and its result
    /// read off the screen.</summary>
    AssertGesture = 95,
    /// <summary>The page must not arrive at the address in Expected, waited for briefly in case a
    /// navigation is in flight. Used when a wizard's later step is submitted out of order.</summary>
    AssertUrlNotReached = 96,
    /// <summary>The form's own request is answered by the test with a 500 or a dropped connection,
    /// and the page must not report success. Target: the form; value: JSON naming the submit
    /// control and the failure. Blocked where the form submits by a page load.</summary>
    AssertHandlesBackendFailure = 97,
    /// <summary>Every control on the page marked aria-disabled="true" is clicked and, where it
    /// takes focus, pressed with Enter, with writes intercepted; none may navigate, send a write
    /// or open a dialog or window.</summary>
    AssertDisabledControlsInert = 98,
    /// <summary>An amount typed with a third decimal (Value: entered, truncated and rounded
    /// figures) is refused, kept or rounded, never cut off. A confirmation step it leads to is
    /// submitted first, because many applications only work the figure out when it is committed.</summary>
    AssertFigureNotTruncated = 99,
    /// <summary>Each select filter on a listing (Value: their names) is applied alone and two
    /// together; no row kept may show, in a cell of its own, another option of a filter applied
    /// and not the chosen one.</summary>
    AssertFiltersNarrow = 100,
    /// <summary>The page's export control is pressed and the file read: for a CSV, every row on
    /// screen (by its first cell) and every column heading must be in it. Other formats are not
    /// read and report not evaluated.</summary>
    AssertExportMatchesTable = 101,
    /// <summary>A workflow the owner stated is walked on one record: every allowed move is taken
    /// and must land where the table says, every move the table does not allow from a state is
    /// sent there and must leave the state as it was, and every stated refusal must be
    /// refused.</summary>
    AssertWorkflow = 102,
    AssertRepeatableGroup = 103,
    AssertTextResizes = 104,
    AssertControlBoundaries = 105,
    AssertFocusVisible = 106,
    AssertNoKeyboardTrap = 107,
    AssertDialogFocus = 108,
    AssertStatusAnnounced = 109,
    AssertCustomControlsOperable = 110,
    AssertMeaningfulAlternatives = 111,
    AssertStructureCoded = 112,
    AssertFocusOrderFollowsLayout = 113,
    /// <summary>CMP-002: reject, accept and withdraw consent in fresh windows, reading trackers after each.</summary>
    AssertConsentHonoured = 114,
    /// <summary>FUN-052, DAT-004: the saved record read in two more time zones shows the same day, and the same time or the same moment.</summary>
    AssertTimeSurvivesTimeZones = 115,
    /// <summary>FUN-033: delete the record the test just created; a confirmation is asked, refusing it keeps the record, and confirming removes it from its page, the list and search.</summary>
    AssertCreatedRecordDeletes = 116,
    /// <summary>MOB-013: the page read with location, camera and notifications granted and refused; what refusal adds is judged.</summary>
    AssertPermissionsHandled = 117,
    /// <summary>MOB-009: the page read normally and over Slow 3G; what the slow link adds is judged and both load times are recorded.</summary>
    AssertUsableOnSlowNetwork = 118,
    /// <summary>MOB-017: every field the form draws at this size is inside the window, not clipped by a container and not covered.</summary>
    AssertFieldsInView = 119,
    /// <summary>LOC-003: every text on the page made 40% longer in place; controls and headings it cuts off, and new sideways scrolling, fail.</summary>
    AssertTextExpands = 120,
    /// <summary>UIV-020: the page's own data requests failed, then slowed; it must say so, not spin, claim emptiness or lose its content.</summary>
    AssertDataStatesDesigned = 121,
    /// <summary>USA-003: every drawn field has a visible label beside or above it, not only a placeholder or aria-label.</summary>
    AssertFieldsHaveVisibleLabels = 122,
    /// <summary>UIV-034: menus, accordions, tabs, details, tooltips and carousels opened, read and closed.</summary>
    AssertDisclosuresWork = 123,
    /// <summary>USA-004: the field's error message says what is wrong and how to fix it, not only that it is wrong.</summary>
    AssertErrorExplains = 124,
    /// <summary>UIV-030: the layout holds with the page's own data emptied and made very long.</summary>
    AssertLayoutWithDataExtremes = 125,
    /// <summary>DAT-006: on a listing, a value made for one execution is on one row only, and a
    /// listed record QA NXT made still opens. Not evaluated where no such record is listed.</summary>
    AssertTestRecordsOnce = 126,
    AssertRecordedFigures = 127,
    AssertSaveAfterDelete = 128,
    AssertBulkAction = 129,
    AssertParentDelete = 130,
    AssertDependentsFollow = 131,
    AssertAccountCloses = 132,
    AssertRoleChangeApplies = 133,
    AssertNotification = 134,
    AssertCreatedRecordFollows = 135,
    AssertRecordKept = 136,
    AssertImportHandlesFiles = 137,
    AssertJourneyEffect = 138,
    AssertDateBoundaryCounted = 139,
    AssertRawTotal = 140,
    AssertLifecycle = 141,
    AssertExploratoryWalk = 142,
    AssertNoPersonalDataLeaks = 143,
    AssertDataRequestHonoured = 144,
    AssertChangeBehaves = 145,
    AssertLayoutAcrossBrowsers = 146,
    AssertPersonalAutocomplete = 147,
    AssertTextSpacingHolds = 148,
    AssertSkipLinkWorks = 149,
    AssertTargetSize = 150,
    AssertDarkModeReadable = 151,
    AssertOneFormatPerKind = 152,
    AssertImagesSound = 153,
    AssertOwnTitle = 154,
    AssertSpecificControlNames = 155,
    AssertLeadsSomewhere = 156,
    AssertWorksWithoutScript = 157,
    AssertStaticFilesCached = 158,
    AssertTextCompressed = 159,
    AssertBreakpointsHold = 160,
    AssertSafeAreaRespected = 161,
    AssertHoldsAtPixelRatios = 162,
    AssertWorksWithContentBlocker = 163,
    AssertUnsupportedLanguageHandled = 164,
    AssertNoMemoryGrowth = 165,
    AssertScrollsSmoothly = 166,
    AssertMissingAddressHandled = 167,
    AssertHealthAddressHealthy = 168,
    AssertNotIndexable = 169,
    AssertWorksOffline = 170,
    AssertRadioGroupsExclusive = 171,
    AssertSelectAllFollows = 172,
    AssertOptionListsClean = 173,
    AssertMultiValueControls = 174,
    AssertDatePickerAgrees = 175,
    AssertReorderWorks = 176,
    AssertDialogsCloseAndBlock = 177,
    AssertPrimaryActionVisible = 178,
    AssertRequiredErrorsTogether = 179,
    AssertCorrectionKeepsValues = 180,
    AssertCancelDiscards = 181,
    AssertSurvivesBeingHidden = 182,
    AssertReopensSafely = 183,
    AssertJourneyResumesElsewhere = 184,
    AssertLanguageSwitchKeepsValues = 185,
    AssertBreadcrumbsLead = 186,
    AssertFilterClears = 187,
    AssertSearchIgnoresAccents = 188,
    AssertPageSizeHolds = 189,
    AssertListStateKept = 190,
    AssertCellsHoldText = 191,
    AssertOtherScriptsKept = 192,
    AssertHugePasteResponsive = 193,
    AssertPastedMarkupClean = 194,
    AssertDraftRestored = 195,
    AssertWizardTabsSeparate = 196,
    AssertSavedFieldState = 197,
    AssertToastBehaves = 198,
    AssertHistoryRecorded = 199,
    AssertNameShownElsewhere = 200,
    AssertUploadReadBack = 201,
    AssertPhotoShownUpright = 202,
    AssertUploadRetryWorks = 203,
    AssertDuplicateMakesCopy = 204,
    AssertDeleteRestores = 205,
    AssertBackAfterSignOut = 206,
    AssertResponseTimeWithin = 207,
    AssertSocketReconnects = 208,
    AssertVersionShown = 209,
    AssertPageBudget = 210,
    AssertReachableWithin = 211,
    AssertGlossary = 212,
    AssertStyleGuide = 213,
    AssertLogoUndistorted = 214,
    AssertFieldDefault = 215,
    AssertCookiesListed = 216,
    AssertServicesAnswer = 217,
    AssertReadingLevel = 218,
    AssertUnits = 219,
    AssertScriptsMinified = 220,
    AssertMatchesProduction = 221,
    AssertFocusNotHidden = 222,
    AssertMediaControls = 223,
    AssertWideContentScrolls = 224,
    AssertTablesReadable = 225,
    AssertConsistentAcrossPages = 226,
    AssertDisabledLooksDisabled = 227,
    AssertBrowserFeatures = 228,
    AssertSeededWalk = 229,
    AssertLowEndLoad = 230,
    AssertRepeatedItemsAligned = 231,
    AssertSpellingConsistent = 232,
    AssertChartsReadable = 233,
    AssertTimeLimitExtendable = 234,
    AssertNoRepeatedRequests = 235,
    AssertAutofillAccepted = 236,
    AssertNoDeadClicks = 237,
    AssertPagerReachesEnd = 238,
    AssertFeatureFallbacks = 239
}

public enum AssertionType
{
    TextEquals = 0, TextContains = 1, Visible = 2, Hidden = 3, UrlEquals = 4, UrlContains = 5,
    ValueEquals = 6, CountEquals = 7, AttributeEquals = 8, Enabled = 9, Disabled = 10,
    HttpStatusEquals = 11, NoConsoleErrors = 12,

    // ---- Assertions over an HTTP response (the ApiRequest verb) ----
    // Each of these is evaluated by the worker's API runner. Nothing is added here that the
    // runner cannot evaluate: an assertion type that silently maps to "visible" is worse
    // than one that does not exist, which is what BUG-0017 was.

    /// <summary>The status is one of a comma-separated list, or within an <c>NNN-NNN</c>
    /// range. Written separately from <see cref="HttpStatusEquals"/> because "any 2xx" is a
    /// legitimate expectation and encoding it as six equality rules is not.</summary>
    ResponseStatusIn = 13,
    /// <summary>The response arrived within N milliseconds. This is a functional
    /// expectation on one call, not a performance measurement.</summary>
    ResponseTimeUnderMs = 14,
    ResponseBodyContains = 15,
    /// <summary>A JSON value at a path equals the expected value. The path grammar is a
    /// deliberately small subset: <c>a.b[0].c</c>.</summary>
    ResponseJsonPathEquals = 16,
    /// <summary>A JSON value at a path is present and not null.</summary>
    ResponseJsonPathExists = 17,
    /// <summary>A JSON value at a path matches a regular expression.</summary>
    ResponseJsonPathMatches = 18,
    ResponseHeaderEquals = 19,
    /// <summary>The response body's shape matches a stored baseline. What "matches" means
    /// is the contract comparison: a field that vanished is a breaking change, a field that
    /// appeared is not.</summary>
    ResponseSchemaMatches = 20,
    /// <summary>The step's own verb is the check — a form oracle — and this records it so
    /// that a report can count what a test asserts. The engine evaluates the verb; this
    /// assertion holds exactly when the step did.</summary>
    StepVerdict = 21,
    /// <summary>A 2xx response whose JSON body does not report a failure: no GraphQL
    /// <c>errors</c> list, no <c>success: false</c>, <c>ok: false</c>, <c>status: "error"</c>
    /// or non-empty <c>error</c> at the top level. Needs no expected value.</summary>
    ResponseCarriesNoError = 22,
    /// <summary>The array at the path is in order by one field of its items. Subject: the
    /// array's path (<c>$</c> for a top-level array). Expected: <c>field asc</c> or
    /// <c>field desc</c>. Numbers compare as numbers, dates as dates, text by locale.</summary>
    ResponseJsonArrayOrdered = 23,
    /// <summary>Every item of the array at the path has one field equal to a value: what a
    /// filter promises. Subject: the array's path. Expected: <c>field=value</c>.</summary>
    ResponseJsonArrayAllEqual = 24,
    /// <summary>The array at the path holds at most N items: what a page size promises.</summary>
    ResponseJsonArrayAtMost = 25,
    /// <summary>The field at the path has one of the listed JSON types. Expected: types joined
    /// by <c>|</c> from string, number, integer, boolean, array, object, null, and <c>absent</c>
    /// where the field may be left out.</summary>
    ResponseJsonPathType = 26
}

/// <summary>What a test drives. An API test is still a <c>TestCase</c> — same suites, runs,
/// evidence and gates — but a run needs to be able to count API failures separately, and a
/// regression selector needs to know which tests do not need a browser.</summary>
public enum TestCaseKind { Ui = 0, Api = 1, Mixed = 2 }

/// <summary>How an API request authenticates. Separate from
/// <see cref="AuthenticationStrategy"/>, which describes signing into a UI.</summary>
public enum ApiAuthMode
{
    /// <summary>Send nothing. Used deliberately for negative tests that assert a 401.</summary>
    None = 0,
    /// <summary>Reuse the browser context's cookies — the session a UI login established.
    /// This is what makes an API test able to follow a UI journey.</summary>
    InheritSession = 1,
    Bearer = 2,
    Basic = 3,
    /// <summary>A header whose name the application chooses (X-API-Key and friends).</summary>
    ApiKeyHeader = 4,
    ApiKeyQuery = 5,
    /// <summary>OAuth2 client credentials, exchanged at execution time. The token is never
    /// stored and never appears in evidence.</summary>
    OAuth2ClientCredentials = 6
}

public enum ExecutionStatus
{
    Pending = 0, Queued = 1, Running = 2,
    Passed = 10, Failed = 11, Skipped = 12, Blocked = 13, Healed = 14, Flaky = 15,
    TimedOut = 16, Cancelled = 17, Error = 18
}

public enum RunTrigger { Manual = 0, Scheduled = 1, Cicd = 2, Api = 3, Agent = 4 }

public enum BrowserType { Chromium = 0, Firefox = 1, Webkit = 2 }

public enum ArtifactKind
{
    Screenshot = 0, Video = 1, Trace = 2, Har = 3, DomSnapshot = 4, AccessibilityTree = 5,
    ConsoleLog = 6, NetworkLog = 7, Download = 8, Report = 9, Other = 10
}

/// <summary>Deterministic classification produced by the failure analyser. The AI may
/// refine the explanation but may not invent a category outside this set.</summary>
public enum FailureCategory
{
    Unknown = 0,
    ApplicationDefect = 1,
    TestDefect = 2,
    EnvironmentDefect = 3,
    LocatorChange = 4,
    TimingIssue = 5,
    NetworkIssue = 6,
    AuthenticationIssue = 7,
    DataIssue = 8,
    ThirdPartyDependency = 9
}

public enum HealingPolicy { Never = 0, Suggest = 1, Auto = 2 }

public enum HealingOutcome { Proposed = 0, Applied = 1, Rejected = 2, Approved = 3, Reverted = 4, Failed = 5 }

public enum DefectStatus { Proposed = 0, Open = 1, Triaged = 2, InProgress = 3, Resolved = 4, Rejected = 5, Duplicate = 6 }

public enum DefectSeverity { Blocker = 0, Critical = 1, Major = 2, Minor = 3, Trivial = 4 }

public enum LlmProviderKind { Local = 0, OpenAi = 1, Anthropic = 2, Gemini = 3 }

public enum AiRequestKind
{
    TestPlanGeneration = 0, TestCaseGeneration = 1, FailureAnalysis = 2, RootCauseAnalysis = 3,
    LocatorHealing = 4, JourneyNaming = 5, RiskAssessment = 6, DefectProposal = 7,
    QualityInsight = 8, ElementSemantics = 9
}

public enum AiRequestStatus { Pending = 0, Succeeded = 1, Failed = 2, SchemaRejected = 3, CacheHit = 4, BudgetExceeded = 5 }

public enum IntegrationKind { GitHubActions = 0, AzureDevOps = 1, Jira = 2, Slack = 3, Webhook = 4 }

/// <summary>What happened that somebody might want to be told about.</summary>
/// <remarks>
/// Kept short on purpose. Every value here is a message somebody receives, and a channel
/// carrying an event nobody acts on trains its readers to ignore the ones they should.
/// </remarks>
public enum NotificationEventKind
{
    RunFailed = 0,
    QualityGateBlocked = 1,
    BreakingContractChange = 2,
    ScheduleDisabled = 3,
    /// <summary>Off by default: for most teams a green build is not news.</summary>
    RunPassed = 4,

    // Security. A finding nobody is told about is a finding nobody acts on, and the two
    // below are the ones worth interrupting somebody for.
    /// <summary>A scan found something Critical that nobody has seen before.</summary>
    SecurityCriticalFinding = 5,
    /// <summary>Something that was fixed has been detected again. Worth its own event rather
    /// than folding into the above: a regression says a repair came undone, which is a
    /// different fact from a new flaw and usually goes to a different person.</summary>
    SecurityRegression = 6
}

public enum QualityGateOperator { LessThan = 0, LessThanOrEqual = 1, GreaterThan = 2, GreaterThanOrEqual = 3, Equal = 4, NotEqual = 5 }

public enum QualityGateMetric
{
    PassRatePercent = 0, FailedCount = 1, CriticalFailedCount = 2, FlakyCount = 3,
    NewFailureCount = 4, HighConfidenceDefectCount = 5, CriticalJourneyFailedCount = 6,
    HealedCount = 7, AverageDurationMs = 8,
    // Added for continuous quality. Each is measured from stored results; a metric nothing
    // can measure yet is not added, because a rule over an always-zero value reads like a
    // guarantee and is not one.
    HighFailedCount = 9, MediumFailedCount = 10, FlakyRatePercent = 11,
    ApiFailedCount = 12, ContractBreakingChangeCount = 13, SecurityFailedCount = 14,
    RegressionFailedCount = 15, BlockedCount = 16,
    /// <summary>Accessibility violations found across this run, at critical or serious impact.</summary>
    /// <remarks>
    /// Critical and serious rather than every impact, because that is the band a team acts
    /// on. A metric that moved on advisory findings nobody agreed to fix would make the
    /// rule noise, and a noisy rule gets switched off.
    ///
    /// Measured only from steps that actually ran a check. A run with no accessibility
    /// step measures zero and says so — the gate reports the metric as unmeasured rather
    /// than passing a rule nothing tested.
    /// </remarks>
    AccessibilitySeriousCount = 17,
    /// <summary>Visual checks whose verdict was not a match.</summary>
    /// <remarks>
    /// Counts differences and size changes together — both mean the page no longer looks
    /// the way somebody agreed it should, and both need a person. A new baseline is not
    /// counted: nothing was compared, so nothing changed.
    ///
    /// Measured only from steps that actually compared something. A run with no visual
    /// step reports the metric as unmeasured rather than zero.
    /// </remarks>
    VisualDifferenceCount = 18,
    /// <summary>USA-019: failed usability tests. They are advice: left out of FailedCount and the pass
    /// rate, so they do not fail a run unless a rule over this metric says they should.</summary>
    UsabilityAdviceCount = 19
}

/// <summary>What a failing rule should do to the pipeline.
///
/// REVIEW exists because "a person must look at this" is a real third answer, and folding it
/// into either PASS or FAIL loses information a release decision needs. A rule that heals
/// tests is the obvious case: the journey completed, so failing the build would be wrong,
/// and passing silently would hide that a locator was rewritten.</summary>
public enum QualityGateAction { Fail = 0, Review = 1, Warn = 2 }

/// <summary>Where an application is deployed. Production is refused by default and needs a
/// deliberate, recorded authorization on the environment itself.</summary>
public enum EnvironmentKind { Development = 0, Qa = 1, Staging = 2, Uat = 3, Production = 4 }

/// <summary>The gate's verdict for a whole run.</summary>
public enum QualityGateOutcome { Pass = 0, Review = 1, Fail = 2 }

/// <summary>What a project wants to happen when a test only passed because a locator was
/// repaired. Configurable because the right answer differs between a team that wants speed
/// and a team that wants every rewrite seen.</summary>
public enum SelfHealingGatePolicy
{
    /// <summary>A healed test counts as a pass and nothing is said about it in the gate.</summary>
    Pass = 0,
    /// <summary>Counts as a pass, and the gate records a warning naming the healed tests.</summary>
    PassWithWarning = 1,
    /// <summary>The gate returns REVIEW: the build need not stop, but a person must look.</summary>
    RequireReview = 2,
    /// <summary>The gate fails. For teams that treat any silent locator change as a defect.</summary>
    Fail = 3
}

/// <summary>What a difference between a stored API contract and an observed response means
/// for the people calling that API.
///
/// Three values rather than two, because "this might break a caller" is a real answer and
/// folding it into either of the others loses the information a release decision needs. A
/// field that can now be null is the clear case: every caller that null-checks is fine and
/// every caller that does not is broken, and which of those a team has is not something the
/// platform can know.</summary>
public enum ContractChangeKind
{
    /// <summary>Safe for every existing caller. A new field, most often.</summary>
    NonBreaking = 0,
    /// <summary>Safe for some callers and not others.</summary>
    PotentiallyBreaking = 1,
    /// <summary>No reading of this is safe for someone who was using the old shape.</summary>
    Breaking = 2
}

/// <summary>What a changed file is taken to affect.</summary>
public enum ImpactKind
{
    /// <summary>A page route in the application under test: <c>/accounts</c>.</summary>
    Route = 0,
    /// <summary>An API path template: <c>/api/accounts/{id}</c>.</summary>
    ApiEndpoint = 1,
    /// <summary>A tag on the tests that cover this area.</summary>
    Tag = 2,
    /// <summary>One named test, by reference. The blunt instrument, for the cases a
    /// pattern cannot express.</summary>
    TestCase = 3,
    /// <summary>Everything. For a change to shared infrastructure, where narrowing the
    /// regression set would be a guess dressed up as an optimisation.</summary>
    Everything = 4
}

/// <summary>How a regression set was chosen.</summary>
public enum RegressionMode
{
    /// <summary>Tests the change reaches, plus the ones a project always runs.</summary>
    Impacted = 0,
    /// <summary>The smoke set only.</summary>
    Smoke = 1,
    /// <summary>Every enabled test. What a nightly run does, and what an impacted
    /// selection falls back to when it cannot establish what a change reaches.</summary>
    Full = 2
}

/// <summary>Where a stored contract came from.</summary>
public enum ApiContractSource
{
    /// <summary>Inferred from a response observed while crawling the application.</summary>
    Discovery = 0,
    /// <summary>Inferred from a response an API test received.</summary>
    TestRun = 1,
    /// <summary>Supplied by a person or a pipeline.</summary>
    Declared = 2
}

/// <summary>Where a bounded agent pass has got to.</summary>
public enum AgentPhase
{
    Pending = 0, Exploring = 1, Modelling = 2, Prioritizing = 3, Generating = 4,
    Executing = 5, Investigating = 6, Proposing = 7, Done = 8,
    /// <summary>Drawing up what it intends to test, before testing any of it.</summary>
    Planning = 9,
    /// <summary>Comparing what the application can do against what is tested.</summary>
    AnalysingGaps = 10,
    /// <summary>Asking the security engine to scan what it selected.</summary>
    SecurityTesting = 11,
    /// <summary>Walking areas the existing tests do not reach.</summary>
    ExploratoryTesting = 12,
    /// <summary>Grouping failures that share a cause.</summary>
    Correlating = 13,
    /// <summary>Waiting for a person to answer a question it cannot answer itself.</summary>
    AwaitingApproval = 14
}

public enum AgentRunStatus
{
    Queued = 0, Running = 1, Completed = 2, Failed = 3, Cancelled = 4, Stopped = 5,
    /// <summary>
    /// The pass has a plan and is waiting for somebody to approve it.
    /// </summary>
    /// <remarks>
    /// A state of its own rather than a flag on Running, because the two need different
    /// answers to "is anything happening". A run waiting on a person is not stuck and is not
    /// working, and a dashboard that cannot tell them apart will show one as the other.
    /// </remarks>
    AwaitingApproval = 6
}

/// <summary>What an agent concluded. Every one of these is a proposal for a person.</summary>
public enum AgentFindingKind
{
    CoverageGap = 0, RiskArea = 1, SuspectedDefect = 2, Regression = 3,
    UnstableTest = 4, BrokenLocator = 5, Observation = 6
}

public enum JourneySource { Discovered = 0, Recorded = 1, Manual = 2, AiProposed = 3 }

/// <summary>
/// How well established a journey is, as distinct from who produced it.
/// </summary>
/// <remarks>
/// The distinction the platform relies on when it describes an application. <c>Observed</c>
/// means the steps were seen to work end to end. <c>UserProvided</c> means a person said so.
/// <c>Inferred</c> means the platform guessed from structure — a form with these fields is
/// probably a registration — and a guess is never reported as confirmed functionality.
/// </remarks>
public enum JourneyEvidence { Observed = 0, UserProvided = 1, Inferred = 2 }

public enum TestDataKind { Static = 0, Generated = 1, Random = 2, SeededRandom = 3, SecretReference = 4, EnvironmentSpecific = 5 }

public enum AuditAction
{
    Login = 0, LoginFailed = 1, Logout = 2, UserCreated = 3, UserUpdated = 4, RoleChanged = 5,
    OrganizationCreated = 6, ProjectCreated = 7, ProjectUpdated = 8, ProjectDeleted = 9,
    ApplicationCreated = 10, ApplicationUpdated = 11, DiscoveryStarted = 12,
    TestCaseCreated = 13, TestCaseUpdated = 14, TestCaseDeleted = 15,
    TestRunStarted = 16, TestRunCompleted = 17, HealingProposed = 18, HealingApproved = 19,
    HealingRejected = 20, HealingApplied = 21, AiGeneration = 22, IntegrationConfigured = 23,
    SecretConfigured = 24, ConfigurationChanged = 25, QualityGateChanged = 26, DefectCreated = 27,
    AgentRunStarted = 28, AgentRunCompleted = 29,
    // Schedules run without anybody present, so who changed one and when it fired are the
    // only record of why a run exists at all.
    ScheduleCreated = 30, ScheduleUpdated = 31, ScheduleDeleted = 32,
    ScheduleFired = 33, ScheduleDisabledAutomatically = 34,
    // Security testing. Every one of these is a thing somebody has to be accountable for:
    // authorizing an application to be tested, running a scan against it, and setting a
    // finding aside. An audit trail is the whole reason a suppression needs a name.
    SecurityScopeAuthorized = 35, SecurityScopeDisabled = 36,
    SecurityScanRecorded = 37, SecurityFindingTriaged = 38,
    // Distinct from Recorded: started is somebody asking for traffic to be sent at an
    // application, which is the moment authorization is spent. A scan that starts and never
    // reports leaves only this line behind, and that is exactly when it is wanted.
    SecurityScanStarted = 39,
    // A scan that was authorized and then never ran is a gap in what somebody believes was
    // tested. Nothing else records it: the row's own status says what happened, but only the
    // trail says it happened while someone was expecting a result.
    SecurityScanAbandoned = 40,
    /// <summary>A person approved what an autonomous pass proposed to test.</summary>
    AgentPlanApproved = 41,
    /// <summary>A person refused it. Recorded as prominently as an approval: a plan nobody
    /// ran is a coverage decision too.</summary>
    AgentPlanRejected = 42,
    /// <summary>A person answered a question the agent stopped to ask mid-run.</summary>
    AgentApprovalDecided = 43,
    /// <summary>A person confirmed, rejected or resolved a proposed defect.
    ///
    /// Distinct from <see cref="DefectCreated"/>, which this used to be recorded as. A defect
    /// somebody set aside and a defect the platform proposed are different events, and reading
    /// the trail to count either one has to be able to tell them apart.</summary>
    DefectStatusChanged = 44,
    /// <summary>A person accepted a visual baseline as the appearance later runs are held to.</summary>
    VisualBaselineApproved = 45,
    /// <summary>A person sent a defect to the team's tracker (Jira, Azure DevOps). Recorded with
    /// the key the tracker gave it, because that is where the defect lives from then on.</summary>
    DefectExported = 46,
    /// <summary>UAT-011: a named person approved or rejected a build for release. The tool never
    /// records one itself.</summary>
    ReleaseSignedOff = 47
}
