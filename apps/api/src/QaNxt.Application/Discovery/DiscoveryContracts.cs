using System.Text.Json.Serialization;
using QaNxt.Domain.Enums;

namespace QaNxt.Application.Discovery;

/// <summary>Mirrors the TypeScript `DiscoveryJob`. Field names are camel-cased on the
/// wire; the cross-language contract test keeps the two definitions aligned.</summary>
public sealed record DiscoveryJobPayload
{
    [JsonPropertyName("jobId")] public string JobId { get; init; } = string.Empty;
    [JsonPropertyName("discoveryRunId")] public Guid DiscoveryRunId { get; init; }
    [JsonPropertyName("organizationId")] public Guid OrganizationId { get; init; }
    [JsonPropertyName("projectId")] public Guid ProjectId { get; init; }
    [JsonPropertyName("applicationId")] public Guid ApplicationId { get; init; }
    [JsonPropertyName("baseUrl")] public string BaseUrl { get; init; } = string.Empty;
    [JsonPropertyName("browser")] public string Browser { get; init; } = "chromium";
    [JsonPropertyName("headless")] public bool Headless { get; init; } = true;
    [JsonPropertyName("auth")] public AuthConfigPayload Auth { get; init; } = new();
    [JsonPropertyName("budget")] public CrawlBudgetPayload Budget { get; init; } = new();
    /// <summary>When the run began, so the crawl measures its time budget from there
    /// rather than from the moment a worker picks the job up.</summary>
    [JsonPropertyName("runStartedAt")] public string? RunStartedAt { get; init; }
    [JsonPropertyName("callbackToken")] public string CallbackToken { get; init; } = string.Empty;
    [JsonPropertyName("callbackBaseUrl")] public string CallbackBaseUrl { get; init; } = string.Empty;
    [JsonPropertyName("correlationId")] public string CorrelationId { get; init; } = string.Empty;
}

/// <summary>Optional hints about the sign-in page, stored as the application's login-flow JSON.</summary>
public static class LoginFlowHints
{
    public static string? Read(string? loginFlowJson, string property)
    {
        if (string.IsNullOrWhiteSpace(loginFlowJson)) return null;
        try
        {
            using var document = System.Text.Json.JsonDocument.Parse(loginFlowJson);
            return document.RootElement.TryGetProperty(property, out var value)
                   && value.ValueKind == System.Text.Json.JsonValueKind.String
                   && !string.IsNullOrWhiteSpace(value.GetString())
                ? value.GetString()!.Trim() : null;
        }
        catch (System.Text.Json.JsonException)
        {
            return null;
        }
    }

    /// <summary>A CSS selector the owner gave for one sign-in control, as the worker's locator
    /// shape; null leaves the worker to find the control itself.</summary>
    public static object? CssLocator(string? loginFlowJson, string property)
        => Read(loginFlowJson, property) is { } selector ? new { strategy = "css", value = selector } : null;
}

/// <summary>
/// A further account discovery maps the application as, after the primary crawl.
///
/// It exists because a crawl holds one identity and what an application shows depends on who
/// is asking. A registrar-only screen is not in a lecturer's navigation at all — not refused,
/// not greyed out, absent — so neither the screen nor the endpoint behind it is ever mapped,
/// and a privilege escalation is exactly the defect that lives there.
///
/// The label travels in the job and into evidence. The credentials are resolved at dispatch
/// from encrypted storage, like the primary account's, and are masked wherever the worker
/// writes.
/// </summary>
public sealed record AdditionalIdentityPayload
{
    [JsonPropertyName("label")] public string Label { get; init; } = string.Empty;
    [JsonPropertyName("username")] public string Username { get; init; } = string.Empty;
    [JsonPropertyName("password")] public string Password { get; init; } = string.Empty;
    /// <summary>What this account is, when the owner said. Decides which accounts are mapped
    /// as when more are configured than the worker's bound allows: one per distinct role
    /// reaches more of the application than the first few on a list.</summary>
    [JsonPropertyName("role")] public string? Role { get; init; }
}

public sealed record AuthConfigPayload
{
    [JsonPropertyName("strategy")] public AuthenticationStrategy Strategy { get; init; } = AuthenticationStrategy.None;
    [JsonPropertyName("loginUrl")] public string? LoginUrl { get; init; }
    [JsonPropertyName("usernameLocator")] public object? UsernameLocator { get; init; }
    [JsonPropertyName("passwordLocator")] public object? PasswordLocator { get; init; }
    [JsonPropertyName("submitLocator")] public object? SubmitLocator { get; init; }
    [JsonPropertyName("successLocator")] public object? SuccessLocator { get; init; }
    [JsonPropertyName("successUrlContains")] public string? SuccessUrlContains { get; init; }
    [JsonPropertyName("username")] public string? Username { get; init; }
    [JsonPropertyName("password")] public string? Password { get; init; }
    [JsonPropertyName("bearerToken")] public string? BearerToken { get; init; }
    [JsonPropertyName("storageStateJson")] public string? StorageStateJson { get; init; }
    /// <summary>none, fixed or totp: the second step after the password, when there is one.</summary>
    [JsonPropertyName("otpMode")] public string? OtpMode { get; init; }
    /// <summary>The fixed code, or the authenticator secret the worker makes a code from.</summary>
    [JsonPropertyName("otpValue")] public string? OtpValue { get; init; }

    /// <summary>Further accounts to map the application as. Empty on almost every run; the
    /// primary account stays the authority on the page model either way.</summary>
    [JsonPropertyName("additionalIdentities")]
    public IReadOnlyList<AdditionalIdentityPayload>? AdditionalIdentities { get; init; }

    // ---- Token sign-in ---------------------------------------------------------------
    // Where the credentials go, what comes back, and how it is sent afterwards. Every one is
    // optional: an unset field means "try the usual spellings", which covers the APIs that
    // follow the convention and leaves the ones that do not describable rather than
    // unsupported.

    /// <summary>The endpoint that exchanges credentials for a token, absolute or relative to
    /// the base URL.</summary>
    [JsonPropertyName("tokenEndpoint")] public string? TokenEndpoint { get; init; }
    /// <summary>The field in the answer that holds the token.</summary>
    [JsonPropertyName("tokenField")] public string? TokenField { get; init; }
    /// <summary>The field the username is sent in.</summary>
    [JsonPropertyName("tokenUsernameField")] public string? TokenUsernameField { get; init; }
    /// <summary>The field the password is sent in.</summary>
    [JsonPropertyName("tokenPasswordField")] public string? TokenPasswordField { get; init; }
    /// <summary>The header the token is sent in afterwards. Authorization unless said.</summary>
    [JsonPropertyName("tokenHeader")] public string? TokenHeader { get; init; }
    /// <summary>The word before the token in that header. Bearer unless said; an empty
    /// string sends the token alone, which is what an X-Api-Key style header wants.</summary>
    [JsonPropertyName("tokenPrefix")] public string? TokenPrefix { get; init; }
}

public sealed record CrawlBudgetPayload
{
    [JsonPropertyName("allowedHosts")] public string[] AllowedHosts { get; init; } = Array.Empty<string>();
    [JsonPropertyName("excludedPathPrefixes")] public string[] ExcludedPathPrefixes { get; init; } = Array.Empty<string>();
    [JsonPropertyName("maxDepth")] public int MaxDepth { get; init; } = 3;
    [JsonPropertyName("maxPages")] public int MaxPages { get; init; } = 50;
    [JsonPropertyName("maxActions")] public int MaxActions { get; init; } = 400;
    [JsonPropertyName("maxInstancesPerRouteShape")] public int MaxInstancesPerRouteShape { get; init; } = 3;
    [JsonPropertyName("timeoutSeconds")] public int TimeoutSeconds { get; init; } = 600;
    [JsonPropertyName("allowPrivateNetworks")] public bool AllowPrivateNetworks { get; init; }
    [JsonPropertyName("respectRobotsTxt")] public bool RespectRobotsTxt { get; init; } = true;
    [JsonPropertyName("seedUrls")] public string[] SeedUrls { get; init; } = Array.Empty<string>();
    [JsonPropertyName("useSitemap")] public bool UseSitemap { get; init; } = true;
    [JsonPropertyName("interactionMode")] public string InteractionMode { get; init; } = "links";
    [JsonPropertyName("allowStateChangingClicks")] public bool AllowStateChangingClicks { get; init; }
}

// ---- Worker callbacks -------------------------------------------------------

public sealed record DiscoveryProgressPayload(
    [property: JsonPropertyName("pagesVisited")] int PagesVisited,
    [property: JsonPropertyName("pagesQueued")] int PagesQueued,
    [property: JsonPropertyName("elementsFound")] int ElementsFound,
    [property: JsonPropertyName("currentUrl")] string? CurrentUrl,
    [property: JsonPropertyName("message")] string Message);

/// <summary>
/// The control plane's answer to a progress report, which is how a crawl learns it should
/// stop.
///
/// Cancelling a run had no way to reach the worker: the run row was marked cancelled and
/// the crawl carried on opening and clicking pages until it ran out of budget. On a real
/// application that means the tool keeps touching a system after being told to stop, which
/// is the one thing this product promises it will not do. The progress feed is the only
/// channel that already exists between a running crawl and the control plane, so the answer
/// to it is where the instruction belongs.
/// </summary>
public sealed record DiscoveryProgressAck(
    [property: JsonPropertyName("shouldStop")] bool ShouldStop,
    [property: JsonPropertyName("reason")] string? Reason);

public sealed record DiscoveryCompletionPayload
{
    [JsonPropertyName("status")] public string Status { get; init; } = "completed";
    [JsonPropertyName("startedAt")] public DateTimeOffset StartedAt { get; init; }
    [JsonPropertyName("completedAt")] public DateTimeOffset CompletedAt { get; init; }
    [JsonPropertyName("workerId")] public string WorkerId { get; init; } = string.Empty;
    [JsonPropertyName("pages")] public List<DiscoveredPagePayload> Pages { get; init; } = new();
    [JsonPropertyName("transitions")] public List<DiscoveredTransitionPayload> Transitions { get; init; } = new();
    [JsonPropertyName("apiEndpoints")] public List<DiscoveredApiEndpointPayload> ApiEndpoints { get; init; } = new();
    [JsonPropertyName("consoleErrors")] public List<ConsoleErrorPayload> ConsoleErrors { get; init; } = new();
    [JsonPropertyName("pagesBlockedByPolicy")] public int PagesBlockedByPolicy { get; init; }
    /// <summary>Links the crawl refused to follow because their own words say they change
    /// something. One per route shape, so a register of a thousand rows reports its approve
    /// link once.</summary>
    [JsonPropertyName("stateChangingLinks")] public List<StateChangingLinkPayload> StateChangingLinks { get; init; } = new();
    /// <summary>Per page, which named controls each account was shown. Only pages more than one
    /// account was asked about: a single reading cannot support a comparison.</summary>
    [JsonPropertyName("controlsOfferedTo")] public List<ControlsOfferedPayload> ControlsOfferedTo { get; init; } = new();
    /// <summary>The same-origin sockets the browser opened while mapping, by path.</summary>
    [JsonPropertyName("webSockets")] public List<WebSocketPayload> WebSockets { get; init; } = new();
    /// <summary>TSC-004, TSC-056: each limit the crawl reached, recorded as a gap.</summary>
    [JsonPropertyName("limitsReached")] public List<DiscoveryLimitPayload> LimitsReached { get; init; } = new();
    [JsonPropertyName("errorMessage")] public string? ErrorMessage { get; init; }
    [JsonPropertyName("progressLog")] public string ProgressLog { get; init; } = string.Empty;
}

public sealed record DiscoveryLimitPayload
{
    /// <summary>route-cap, budget or unreached-route.</summary>
    [JsonPropertyName("kind")] public string Kind { get; init; } = string.Empty;
    [JsonPropertyName("subject")] public string Subject { get; init; } = string.Empty;
    [JsonPropertyName("count")] public int Count { get; init; }
    [JsonPropertyName("examples")] public List<string> Examples { get; init; } = new();
    [JsonPropertyName("reason")] public string Reason { get; init; } = string.Empty;
}

public sealed record WebSocketPayload
{
    [JsonPropertyName("path")] public string Path { get; init; } = string.Empty;
    [JsonPropertyName("foundOnUrl")] public string FoundOnUrl { get; init; } = string.Empty;
}

public sealed record StateChangingLinkPayload
{
    [JsonPropertyName("url")] public string Url { get; init; } = string.Empty;
    [JsonPropertyName("accessibleName")] public string? AccessibleName { get; init; }
    [JsonPropertyName("foundOnUrl")] public string FoundOnUrl { get; init; } = string.Empty;
}

public sealed record DiscoveredPagePayload
{
    [JsonPropertyName("url")] public string Url { get; init; } = string.Empty;
    [JsonPropertyName("normalizedUrl")] public string NormalizedUrl { get; init; } = string.Empty;
    [JsonPropertyName("route")] public string Route { get; init; } = string.Empty;
    [JsonPropertyName("title")] public string Title { get; init; } = string.Empty;
    [JsonPropertyName("kind")] public PageKind Kind { get; init; }
    [JsonPropertyName("depth")] public int Depth { get; init; }
    [JsonPropertyName("parentNormalizedUrl")] public string? ParentNormalizedUrl { get; init; }
    [JsonPropertyName("requiresAuthentication")] public bool RequiresAuthentication { get; init; }
    /// <summary>The account this screen was reached as, where only one account reached it.</summary>
    [JsonPropertyName("reachedAs")] public string? ReachedAs { get; init; }
    [JsonPropertyName("foundBy")] public List<string>? FoundBy { get; init; }
    /// <summary>TSC-050: loading, empty and error states the page was seen in.</summary>
    [JsonPropertyName("states")] public List<DiscoveredPageState>? States { get; init; }
    [JsonPropertyName("httpStatus")] public int? HttpStatus { get; init; }
    [JsonPropertyName("loadTimeMs")] public int LoadTimeMs { get; init; }
    [JsonPropertyName("consoleErrorCount")] public int ConsoleErrorCount { get; init; }
    [JsonPropertyName("visibleTextExcerpt")] public string VisibleTextExcerpt { get; init; } = string.Empty;
    [JsonPropertyName("screenshotKey")] public string? ScreenshotKey { get; init; }
    [JsonPropertyName("domKey")] public string? DomKey { get; init; }
    [JsonPropertyName("accessibilityKey")] public string? AccessibilityKey { get; init; }
    [JsonPropertyName("elements")] public List<DiscoveredElementPayload> Elements { get; init; } = new();
    [JsonPropertyName("forms")] public List<Forms.DiscoveredFormModel> Forms { get; init; } = new();
}

/// <summary>One option of a select, so a generated test can choose a real one rather than
/// guess a value that matches nothing.</summary>
public sealed record SelectOptionPayload
{
    [JsonPropertyName("value")] public string Value { get; init; } = string.Empty;
    [JsonPropertyName("label")] public string Label { get; init; } = string.Empty;
}

public sealed record DiscoveredElementPayload
{
    [JsonPropertyName("kind")] public ElementKind Kind { get; init; }
    [JsonPropertyName("tagName")] public string TagName { get; init; } = string.Empty;
    [JsonPropertyName("ariaRole")] public string? AriaRole { get; init; }
    [JsonPropertyName("accessibleName")] public string? AccessibleName { get; init; }
    [JsonPropertyName("text")] public string? Text { get; init; }
    [JsonPropertyName("label")] public string? Label { get; init; }
    [JsonPropertyName("placeholder")] public string? Placeholder { get; init; }
    [JsonPropertyName("testId")] public string? TestId { get; init; }
    [JsonPropertyName("elementId")] public string? ElementId { get; init; }
    [JsonPropertyName("name")] public string? Name { get; init; }
    [JsonPropertyName("type")] public string? Type { get; init; }
    [JsonPropertyName("title")] public string? Title { get; init; }
    [JsonPropertyName("value")] public string? Value { get; init; }
    [JsonPropertyName("cssSelector")] public string? CssSelector { get; init; }
    [JsonPropertyName("xpath")] public string? Xpath { get; init; }
    [JsonPropertyName("domPath")] public string? DomPath { get; init; }
    [JsonPropertyName("parentSignature")] public string? ParentSignature { get; init; }
    [JsonPropertyName("neighbourText")] public string? NeighbourText { get; init; }
    [JsonPropertyName("bounding")] public BoundingPayload Bounding { get; init; } = new(0, 0, 0, 0);
    [JsonPropertyName("isVisible")] public bool IsVisible { get; init; }
    [JsonPropertyName("isEnabled")] public bool IsEnabled { get; init; }
    [JsonPropertyName("isReadOnly")] public bool IsReadOnly { get; init; }
    [JsonPropertyName("isRequired")] public bool IsRequired { get; init; }
    [JsonPropertyName("options")] public SelectOptionPayload[]? Options { get; init; }
    [JsonPropertyName("attributes")] public Dictionary<string, string> Attributes { get; init; } = new();
    [JsonPropertyName("preferredLocator")] public Contracts.LocatorDescriptor PreferredLocator { get; init; } = new();
    [JsonPropertyName("stabilityScore")] public int StabilityScore { get; init; }
}

public sealed record BoundingPayload(
    [property: JsonPropertyName("x")] int X,
    [property: JsonPropertyName("y")] int Y,
    [property: JsonPropertyName("width")] int Width,
    [property: JsonPropertyName("height")] int Height);

public sealed record DiscoveredTransitionPayload(
    [property: JsonPropertyName("fromNormalizedUrl")] string FromNormalizedUrl,
    [property: JsonPropertyName("toNormalizedUrl")] string ToNormalizedUrl,
    [property: JsonPropertyName("action")] string Action,
    [property: JsonPropertyName("triggerAccessibleName")] string? TriggerAccessibleName);

public sealed record DiscoveredApiEndpointPayload
{
    [JsonPropertyName("method")] public string Method { get; init; } = "GET";
    [JsonPropertyName("urlTemplate")] public string UrlTemplate { get; init; } = string.Empty;
    [JsonPropertyName("sampleUrl")] public string SampleUrl { get; init; } = string.Empty;
    [JsonPropertyName("timesObserved")] public int TimesObserved { get; init; } = 1;
    [JsonPropertyName("statusCode")] public int? StatusCode { get; init; }
    [JsonPropertyName("durationMs")] public int DurationMs { get; init; }
    [JsonPropertyName("requestSample")] public string? RequestSample { get; init; }
    [JsonPropertyName("responseSample")] public string? ResponseSample { get; init; }
    [JsonPropertyName("requestContentType")] public string? RequestContentType { get; init; }
    [JsonPropertyName("responseContentType")] public string? ResponseContentType { get; init; }
    [JsonPropertyName("requiresAuthentication")] public bool RequiresAuthentication { get; init; }
    [JsonPropertyName("triggeredByNormalizedUrl")] public string? TriggeredByNormalizedUrl { get; init; }
    /// <summary>The control whose press this address was first seen after, where one was
    /// pressed. An observation; see <see cref="QaNxt.Domain.Applications.ApiEndpoint
    /// .TriggeredByControlName"/> for what it does and does not claim.</summary>
    [JsonPropertyName("triggeredByControl")] public TriggeringControlPayload? TriggeredByControl { get; init; }
}

public sealed record TriggeringControlPayload
{
    [JsonPropertyName("accessibleName")] public string AccessibleName { get; init; } = string.Empty;
    [JsonPropertyName("onNormalizedUrl")] public string OnNormalizedUrl { get; init; } = string.Empty;
}

/// <summary>Which named controls each account was shown on one page.</summary>
public sealed record ControlsOfferedPayload
{
    [JsonPropertyName("normalizedUrl")] public string NormalizedUrl { get; init; } = string.Empty;
    [JsonPropertyName("byAccount")] public Dictionary<string, List<string>> ByAccount { get; init; } = new();
}

public sealed record ConsoleErrorPayload(
    [property: JsonPropertyName("level")] string Level,
    [property: JsonPropertyName("message")] string Message,
    [property: JsonPropertyName("url")] string? Url,
    [property: JsonPropertyName("occurredAt")] DateTimeOffset OccurredAt);

/// <summary>TSC-050: a state a page was seen in while it was mapped, and what showed it.</summary>
public sealed record DiscoveredPageState
{
    [JsonPropertyName("kind")] public string Kind { get; init; } = string.Empty;
    [JsonPropertyName("evidence")] public string Evidence { get; init; } = string.Empty;
}
