using System.Text.Json.Serialization;
using QaNxt.Domain.Enums;

namespace QaNxt.Application.Contracts;

/// <summary>The only shape the execution engine will run. AI-produced plans are
/// deserialized into this and then validated by <see cref="BrowserActionValidator"/>
/// before a browser is touched.</summary>
public sealed record BrowserAction
{
    [JsonPropertyName("action")] public BrowserActionType Action { get; init; }
    [JsonPropertyName("description")] public string Description { get; init; } = string.Empty;
    [JsonPropertyName("target")] public LocatorDescriptor? Target { get; init; }

    /// <summary>Literal text, or a reference: <c>${secret:name}</c> or <c>${data:field}</c>.
    /// Literal-looking credentials are rejected by the validator.</summary>
    [JsonPropertyName("value")] public string? Value { get; init; }

    [JsonPropertyName("url")] public string? Url { get; init; }
    [JsonPropertyName("timeoutMs")] public int? TimeoutMs { get; init; }
    [JsonPropertyName("expected")] public string? Expected { get; init; }
    [JsonPropertyName("attribute")] public string? Attribute { get; init; }
    [JsonPropertyName("count")] public int? Count { get; init; }
    [JsonPropertyName("key")] public string? Key { get; init; }
    [JsonPropertyName("filePath")] public string? FilePath { get; init; }

    /// <summary>Required by, and only meaningful for, <see cref="BrowserActionType.ApiRequest"/>.</summary>
    [JsonPropertyName("apiRequest")] public ApiRequestDescriptor? ApiRequest { get; init; }

    [JsonPropertyName("critical")] public bool Critical { get; init; } = true;

    /// <summary>Whether this verb asserts rather than acts.
    ///
    /// An explicit set, not a numeric range. The range it used to be — 20 to 89 — meant
    /// that adding any verb in that band silently became an assertion, and adding
    /// <c>ApiRequest = 30</c> did exactly that: a request that performs a POST would have
    /// been reported as a check that found nothing wrong.</summary>
    public bool IsAssertion => BrowserActionVerbs.IsAssertion(Action);
}

/// <summary>The one place that knows which verbs assert.
///
/// It exists because three places used to know it independently, each by the same numeric
/// range, and adding one verb inside that range would have been enough to make a request
/// that performs a POST report itself as a check that found nothing wrong.</summary>
public static class BrowserActionVerbs
{
    private static readonly HashSet<BrowserActionType> Assertions = new()
    {
        BrowserActionType.AssertText, BrowserActionType.AssertVisible, BrowserActionType.AssertHidden,
        BrowserActionType.AssertUrl, BrowserActionType.AssertValue, BrowserActionType.AssertCount,
        BrowserActionType.AssertAttribute, BrowserActionType.AssertEnabled, BrowserActionType.AssertDisabled,
        BrowserActionType.AssertFormRejected, BrowserActionType.AssertFormAccepted,
        BrowserActionType.AssertFieldInvalid, BrowserActionType.AssertFieldValid,
        BrowserActionType.AssertErrorAssociated, BrowserActionType.AssertFocused,
        BrowserActionType.AssertNoServerError, BrowserActionType.AssertRequests,
        BrowserActionType.AssertLoadTimeUnder, BrowserActionType.AssertNoMarkupInjection,
        BrowserActionType.AssertPresent, BrowserActionType.AssertValueLength,
        BrowserActionType.AssertNoHorizontalScroll, BrowserActionType.AssertServerEnforces,
        BrowserActionType.AssertNotColourOnly,
        BrowserActionType.AssertTotalsAddUp,
        BrowserActionType.AssertDisplayedCountMatches,
        BrowserActionType.AssertPercentageLineConsistent,
        BrowserActionType.AssertHiddenMeansForbidden,
        BrowserActionType.AssertStateForbidsAction,
        BrowserActionType.AssertSavedValuesReadBack,
        BrowserActionType.AssertBusinessRule,
        BrowserActionType.AssertPreconditionMet,
        BrowserActionType.AssertStepCarriesAnswers,
        BrowserActionType.AssertNoBrokenValues,
        BrowserActionType.AssertResourcesLoad,
        BrowserActionType.AssertLayoutSound,
        BrowserActionType.AssertLoadingEnds,
        BrowserActionType.AssertNoPreTickedConsent,
        BrowserActionType.AssertInputKeyboards,
        BrowserActionType.AssertMotionCanStop,
        BrowserActionType.AssertNoTrackingWithoutConsent,
        BrowserActionType.AssertColumnsSort,
        BrowserActionType.AssertPagerMoves,
        BrowserActionType.AssertWebVitals,
        BrowserActionType.AssertSurvivesThirdPartyFailure,
        BrowserActionType.AssertLayoutAcrossWidths,
        BrowserActionType.AssertCurrencyMinorUnits,
        BrowserActionType.AssertEditTouchesOnlyItsField,
        BrowserActionType.AssertHoverContentReachableByTouch,
        BrowserActionType.AssertWorksInEveryLocale, BrowserActionType.AssertAccess, BrowserActionType.AssertSearchFinds,
        BrowserActionType.AssertConcurrentEdit, BrowserActionType.AssertGesture, BrowserActionType.AssertUrlNotReached, BrowserActionType.AssertHandlesBackendFailure,
        BrowserActionType.AssertDisabledControlsInert,
        BrowserActionType.AssertFigureNotTruncated,
        BrowserActionType.AssertFiltersNarrow,
        BrowserActionType.AssertExportMatchesTable,
        BrowserActionType.AssertWorkflow,
        BrowserActionType.AssertRepeatableGroup,
        BrowserActionType.AssertTextResizes,
        BrowserActionType.AssertControlBoundaries,
        BrowserActionType.AssertFocusVisible,
        BrowserActionType.AssertNoKeyboardTrap,
        BrowserActionType.AssertDialogFocus,
        BrowserActionType.AssertStatusAnnounced,
        BrowserActionType.AssertCustomControlsOperable,
        BrowserActionType.AssertMeaningfulAlternatives,
        BrowserActionType.AssertStructureCoded,
        BrowserActionType.AssertFocusOrderFollowsLayout,
        BrowserActionType.AssertConsentHonoured,
        BrowserActionType.AssertTimeSurvivesTimeZones,
        BrowserActionType.AssertCreatedRecordDeletes,
        BrowserActionType.AssertPermissionsHandled,
        BrowserActionType.AssertUsableOnSlowNetwork,
        BrowserActionType.AssertFieldsInView,
        BrowserActionType.AssertTextExpands,
        BrowserActionType.AssertDataStatesDesigned,
        BrowserActionType.AssertFieldsHaveVisibleLabels,
        BrowserActionType.AssertDisclosuresWork,
        BrowserActionType.AssertErrorExplains,
        BrowserActionType.AssertLayoutWithDataExtremes,
        BrowserActionType.AssertTestRecordsOnce,
        BrowserActionType.AssertRecordedFigures,
        BrowserActionType.AssertSaveAfterDelete,
        BrowserActionType.AssertBulkAction,
        BrowserActionType.AssertParentDelete,
        BrowserActionType.AssertDependentsFollow,
        BrowserActionType.AssertAccountCloses,
        BrowserActionType.AssertRoleChangeApplies,
        BrowserActionType.AssertNotification,
        BrowserActionType.AssertCreatedRecordFollows,
        BrowserActionType.AssertRecordKept,
        BrowserActionType.AssertImportHandlesFiles,
        BrowserActionType.AssertJourneyEffect,
        BrowserActionType.AssertDateBoundaryCounted,
        BrowserActionType.AssertRawTotal,
        BrowserActionType.AssertLifecycle,
        BrowserActionType.AssertExploratoryWalk,
        BrowserActionType.AssertNoPersonalDataLeaks,
        BrowserActionType.AssertDataRequestHonoured,
        BrowserActionType.AssertChangeBehaves,
        BrowserActionType.AssertLayoutAcrossBrowsers,
        BrowserActionType.AssertPersonalAutocomplete,
        BrowserActionType.AssertTextSpacingHolds,
        BrowserActionType.AssertSkipLinkWorks,
        BrowserActionType.AssertTargetSize,
        BrowserActionType.AssertDarkModeReadable,
        BrowserActionType.AssertOneFormatPerKind,
        BrowserActionType.AssertImagesSound,
        BrowserActionType.AssertOwnTitle,
        BrowserActionType.AssertSpecificControlNames,
        BrowserActionType.AssertLeadsSomewhere,
        BrowserActionType.AssertWorksWithoutScript,
        BrowserActionType.AssertStaticFilesCached,
        BrowserActionType.AssertTextCompressed,
        BrowserActionType.AssertBreakpointsHold,
        BrowserActionType.AssertSafeAreaRespected,
        BrowserActionType.AssertHoldsAtPixelRatios,
        BrowserActionType.AssertWorksWithContentBlocker,
        BrowserActionType.AssertUnsupportedLanguageHandled,
        BrowserActionType.AssertNoMemoryGrowth,
        BrowserActionType.AssertScrollsSmoothly,
        BrowserActionType.AssertMissingAddressHandled,
        BrowserActionType.AssertHealthAddressHealthy,
        BrowserActionType.AssertNotIndexable,
        BrowserActionType.AssertWorksOffline,
        BrowserActionType.AssertRadioGroupsExclusive,
        BrowserActionType.AssertSelectAllFollows,
        BrowserActionType.AssertOptionListsClean,
        BrowserActionType.AssertMultiValueControls,
        BrowserActionType.AssertDatePickerAgrees,
        BrowserActionType.AssertReorderWorks,
        BrowserActionType.AssertDialogsCloseAndBlock,
        BrowserActionType.AssertPrimaryActionVisible,
        BrowserActionType.AssertRequiredErrorsTogether,
        BrowserActionType.AssertCorrectionKeepsValues,
        BrowserActionType.AssertCancelDiscards,
        BrowserActionType.AssertSurvivesBeingHidden,
        BrowserActionType.AssertReopensSafely,
        BrowserActionType.AssertJourneyResumesElsewhere,
        BrowserActionType.AssertLanguageSwitchKeepsValues,
        BrowserActionType.AssertBreadcrumbsLead,
        BrowserActionType.AssertFilterClears,
        BrowserActionType.AssertSearchIgnoresAccents,
        BrowserActionType.AssertPageSizeHolds,
        BrowserActionType.AssertListStateKept,
        BrowserActionType.AssertCellsHoldText,
        BrowserActionType.AssertOtherScriptsKept,
        BrowserActionType.AssertHugePasteResponsive,
        BrowserActionType.AssertPastedMarkupClean,
        BrowserActionType.AssertDraftRestored,
        BrowserActionType.AssertWizardTabsSeparate,
        BrowserActionType.AssertSavedFieldState,
        BrowserActionType.AssertToastBehaves,
        BrowserActionType.AssertHistoryRecorded,
        BrowserActionType.AssertNameShownElsewhere,
        BrowserActionType.AssertUploadReadBack,
        BrowserActionType.AssertPhotoShownUpright,
        BrowserActionType.AssertUploadRetryWorks,
        BrowserActionType.AssertDuplicateMakesCopy,
        BrowserActionType.AssertDeleteRestores,
        BrowserActionType.AssertBackAfterSignOut,
        BrowserActionType.AssertResponseTimeWithin,
        BrowserActionType.AssertSocketReconnects,
        BrowserActionType.AssertVersionShown,
        BrowserActionType.AssertPageBudget,
        BrowserActionType.AssertReachableWithin,
        BrowserActionType.AssertGlossary,
        BrowserActionType.AssertStyleGuide,
        BrowserActionType.AssertLogoUndistorted,
        BrowserActionType.AssertFieldDefault,
        BrowserActionType.AssertCookiesListed,
        BrowserActionType.AssertServicesAnswer,
        BrowserActionType.AssertReadingLevel,
        BrowserActionType.AssertUnits,
        BrowserActionType.AssertScriptsMinified,
        BrowserActionType.AssertMatchesProduction,
        BrowserActionType.AssertFocusNotHidden,
        BrowserActionType.AssertMediaControls,
        BrowserActionType.AssertWideContentScrolls,
        BrowserActionType.AssertTablesReadable,
        BrowserActionType.AssertConsistentAcrossPages,
        BrowserActionType.AssertDisabledLooksDisabled,
        BrowserActionType.AssertBrowserFeatures,
        BrowserActionType.AssertSeededWalk,
        BrowserActionType.AssertLowEndLoad,
        BrowserActionType.AssertRepeatedItemsAligned,
        BrowserActionType.AssertSpellingConsistent,
        BrowserActionType.AssertChartsReadable,
        BrowserActionType.AssertTimeLimitExtendable,
        BrowserActionType.AssertNoRepeatedRequests,
        BrowserActionType.AssertAutofillAccepted,
        BrowserActionType.AssertNoDeadClicks,
        BrowserActionType.AssertPagerReachesEnd,
        BrowserActionType.AssertFeatureFallbacks
    };

    public static bool IsAssertion(BrowserActionType action) => Assertions.Contains(action);

    /// <summary>Verbs that talk to an API instead of driving the page.</summary>
    public static bool IsApi(BrowserActionType action) => action == BrowserActionType.ApiRequest;
}

public sealed record BrowserActionValidationResult(bool IsValid, IReadOnlyList<string> Errors)
{
    public static readonly BrowserActionValidationResult Valid = new(true, Array.Empty<string>());
    public static BrowserActionValidationResult Invalid(params string[] errors) => new(false, errors);
}

/// <summary>Strict, closed-world validation of an action before execution. This is the
/// gate that stops a hijacked or hallucinating model from doing something unintended:
/// unknown verbs, missing targets, forbidden scripting and credential literals are all
/// rejected here rather than in the browser.</summary>
public static class BrowserActionValidator
{
    private static readonly HashSet<BrowserActionType> RequireTarget = new()
    {
        BrowserActionType.Click, BrowserActionType.DoubleClick, BrowserActionType.Fill,
        BrowserActionType.Select, BrowserActionType.Check, BrowserActionType.Uncheck,
        BrowserActionType.Hover, BrowserActionType.Upload, BrowserActionType.Scroll,
        BrowserActionType.AssertText, BrowserActionType.AssertVisible, BrowserActionType.AssertHidden,
        BrowserActionType.AssertValue, BrowserActionType.AssertCount, BrowserActionType.AssertAttribute,
        BrowserActionType.AssertEnabled, BrowserActionType.AssertDisabled,
        BrowserActionType.Clear, BrowserActionType.AssertFormRejected, BrowserActionType.AssertFormAccepted,
        BrowserActionType.AssertFieldInvalid, BrowserActionType.AssertFieldValid,
        BrowserActionType.AssertErrorAssociated, BrowserActionType.AssertFocused,
        BrowserActionType.AssertPresent, BrowserActionType.AssertValueLength
    };

    private static readonly HashSet<BrowserActionType> RequireValue = new()
    {
        BrowserActionType.Fill, BrowserActionType.Select, BrowserActionType.Press,
        BrowserActionType.SetViewport, BrowserActionType.SetOffline, BrowserActionType.AssertRequests,
        BrowserActionType.AssertLoadTimeUnder, BrowserActionType.AssertNoMarkupInjection,
        BrowserActionType.AssertValueLength
    };

    /// <summary>Patterns that suggest a real credential has been inlined into a plan.
    /// Test data must use <c>${secret:...}</c> references instead.</summary>
    private static readonly string[] CredentialHints = { "password=", "apikey=", "api_key=", "bearer ", "authorization:" };

    public static BrowserActionValidationResult Validate(BrowserAction action, BrowserActionPolicy policy)
    {
        var errors = new List<string>();

        if (!Enum.IsDefined(typeof(BrowserActionType), action.Action))
            errors.Add($"Unknown action '{(int)action.Action}'. Only the documented action set may be used.");

        if (action.Action == BrowserActionType.ExecuteScript)
        {
            if (!policy.AllowScriptExecution)
                errors.Add("executeScript is not permitted: enable script execution on the project and grant execution:script.");
            if (string.IsNullOrWhiteSpace(action.Value))
                errors.Add("executeScript requires a script body in 'value'.");
        }

        if (RequireTarget.Contains(action.Action) && action.Target is null)
            errors.Add($"Action '{action.Action}' requires a target locator.");

        if (RequireValue.Contains(action.Action) && string.IsNullOrEmpty(action.Value))
            errors.Add($"Action '{action.Action}' requires a value.");

        if (action.Action == BrowserActionType.Navigate)
        {
            if (string.IsNullOrWhiteSpace(action.Url))
                errors.Add("navigate requires a url.");
            else if (!policy.UrlGuard(action.Url!, out var reason))
                errors.Add($"navigate to '{action.Url}' is not allowed: {reason}");
        }

        if (action.Action == BrowserActionType.AssertUrl && string.IsNullOrWhiteSpace(action.Expected))
            errors.Add("assertUrl requires an expected value.");
        if (action.Action == BrowserActionType.AssertUrlNotReached && string.IsNullOrWhiteSpace(action.Expected))
            errors.Add("assertUrlNotReached requires the address it must not reach.");

        if (action.Action == BrowserActionType.AssertAttribute && string.IsNullOrWhiteSpace(action.Attribute))
            errors.Add("assertAttribute requires an attribute name.");

        if (action.Action == BrowserActionType.AssertCount && action.Count is null)
            errors.Add("assertCount requires a count.");

        // A generated fixture ("fixture:png:2048") is created by the worker inside the
        // execution's own directory, so a test can upload without a path on anybody's disk.
        if (action.Action == BrowserActionType.Upload && string.IsNullOrWhiteSpace(action.FilePath)
            && !UploadFixture.IsValid(action.Value))
            errors.Add("upload requires a filePath from the managed test-file store, or a value of the form fixture:<extension>:<bytes>.");

        if (action.Action == BrowserActionType.SetViewport && !string.IsNullOrEmpty(action.Value)
            && !System.Text.RegularExpressions.Regex.IsMatch(action.Value, @"^\d{2,4}x\d{2,4}$"))
            errors.Add("setViewport requires a value of the form <width>x<height>, e.g. 390x844.");

        if (action.Action == BrowserActionType.Click && !string.IsNullOrEmpty(action.Value)
            && !System.Text.RegularExpressions.Regex.IsMatch(action.Value, @"^repeat:\d{1,2}:\d{1,4}$"))
            errors.Add("click takes no value, or repeat:<count>:<milliseconds> to click repeatedly.");

        if (action.Action == BrowserActionType.SetOffline && action.Value is not (null or "" or "true" or "false"))
            errors.Add("setOffline requires a value of true or false.");

        if (action.Action is BrowserActionType.AssertLoadTimeUnder
            && !string.IsNullOrEmpty(action.Value) && !int.TryParse(action.Value, out _))
            errors.Add("assertLoadTimeUnder requires a number of milliseconds.");

        if (action.Action == BrowserActionType.AssertRequests && !string.IsNullOrEmpty(action.Value))
        {
            try { System.Text.Json.JsonDocument.Parse(action.Value).Dispose(); }
            catch (System.Text.Json.JsonException) { errors.Add("assertRequests requires a JSON description of the requests expected."); }
        }

        if (action.Action == BrowserActionType.ApiRequest)
        {
            if (action.ApiRequest is null)
                errors.Add("apiRequest requires a request description.");
            else
                errors.AddRange(ApiRequestValidator.Validate(action.ApiRequest, policy).Errors);
        }
        else if (action.ApiRequest is not null)
        {
            // Not ignored. A request attached to a click would never be sent, and a test
            // whose author believes otherwise is worse than one that fails to save.
            errors.Add($"Action '{action.Action}' cannot carry a request description; only apiRequest can.");
        }

        if (action.Target is not null)
            ValidateLocator(action.Target, policy, errors, depth: 0);

        if (action.TimeoutMs is < 0 or > 300_000)
            errors.Add("timeoutMs must be between 0 and 300000.");

        if (!string.IsNullOrEmpty(action.Value) && !IsReference(action.Value!))
        {
            var lowered = action.Value!.ToLowerInvariant();
            if (CredentialHints.Any(h => lowered.Contains(h)))
                errors.Add("Credential-like literals are not permitted in a step value; use a ${secret:name} reference.");
        }

        return errors.Count == 0 ? BrowserActionValidationResult.Valid : new BrowserActionValidationResult(false, errors);
    }

    private static bool IsReference(string value) =>
        value.StartsWith("${secret:", StringComparison.Ordinal) || value.StartsWith("${data:", StringComparison.Ordinal);

    private static void ValidateLocator(LocatorDescriptor locator, BrowserActionPolicy policy, List<string> errors, int depth)
    {
        if (depth > 3) { errors.Add("Locator nesting is limited to 3 levels."); return; }
        if (!Enum.IsDefined(typeof(LocatorStrategy), locator.Strategy))
            errors.Add("Unknown locator strategy.");
        if (string.IsNullOrWhiteSpace(locator.Value))
            errors.Add($"Locator of strategy '{locator.Strategy}' requires a value.");
        if (locator.Value.Length > 512)
            errors.Add("Locator value exceeds 512 characters.");
        if (locator.Nth is < 0)
            errors.Add("Locator 'nth' must be zero or greater.");
        if (locator.Strategy == LocatorStrategy.Xpath && !policy.AllowXPathLocators)
            errors.Add("XPath locators are disabled for this project because they are the least stable strategy.");
        if (locator.Within is not null) ValidateLocator(locator.Within, policy, errors, depth + 1);
        if (locator.Fallbacks.Count > 8)
            errors.Add("At most 8 fallback locators are allowed.");
        foreach (var fb in locator.Fallbacks) ValidateLocator(fb, policy, errors, depth + 1);
    }
}

/// <summary>Project-scoped rules applied during validation.</summary>
public sealed record BrowserActionPolicy(
    bool AllowScriptExecution,
    bool AllowXPathLocators,
    UrlGuardDelegate UrlGuard);

public delegate bool UrlGuardDelegate(string url, out string reason);

/// <summary>A file the worker generates for an upload step: <c>fixture:png:2048</c> is a
/// 2048-byte PNG. Bounded, so a test cannot ask a worker to write gigabytes.</summary>
public static class UploadFixture
{
    public const int MaxBytes = 20 * 1024 * 1024;
    private static readonly System.Text.RegularExpressions.Regex Shape =
        new(@"^fixture:([a-z0-9]{1,8}):(\d{1,9})(:disguised)?$", System.Text.RegularExpressions.RegexOptions.Compiled);

    public static bool IsValid(string? value)
    {
        if (string.IsNullOrEmpty(value)) return false;
        var match = Shape.Match(value);
        return match.Success && long.Parse(match.Groups[2].Value) is >= 0 and <= MaxBytes;
    }

    /// <summary>A file of this type with nothing in it (FUN-064).</summary>
    public static string Empty(string extension) => $"fixture:{extension}:0";

    /// <summary>A file named as this type whose content is a Windows program (FUN-064): the
    /// name says one thing and the bytes another, which only a server reading the content sees.</summary>
    public static string Disguised(string extension, int bytes) => $"fixture:{extension}:{bytes}:disguised";

    public static string For(string extension, int bytes) => $"fixture:{extension}:{bytes}";
}
