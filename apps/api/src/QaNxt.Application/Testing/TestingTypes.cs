using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;

namespace QaNxt.Application.Testing;

/// <summary>The kind of testing something falls under, shown as a tag beside a test case, a
/// defect or a security finding.</summary>
/// <param name="Name">What the tag says, e.g. "Boundary values" or "Authentication".</param>
/// <param name="Group">The family it belongs to: Functional, Reliability, Non-functional,
/// Lifecycle or Security. The console colours the tag by it.</param>
public sealed record TestingType(string Name, string Group);

/// <summary>
/// One place that decides which kind of testing a record falls under, so a test case, the
/// defect it found and the report row about either all carry the same tag.
///
/// The names are the testing taxonomy's own (<see cref="TestingTaxonomy"/>), the same words the
/// Testing page offers when a user chooses what to test. A security finding is placed by the
/// weakness it reports rather than by the check that found it: the object-level check can
/// report an injection it tripped over, and that finding is input validation, not access
/// control.
///
/// When nothing says what kind a record is, the answer is null and no tag is shown. A guess
/// would put a wrong label on a record a reader then filters by.
/// </summary>
public static class TestingTypes
{
    public const string SecurityGroup = "Security";

    private static readonly IReadOnlyDictionary<TestCategory, TestingType> ByCategory =
        TestingTaxonomy.All.ToDictionary(e => e.Category, e => new TestingType(e.Name, e.Group));

    /// <summary>Words a generated or imported test carries in its tags, and the kind each means.
    /// Read in the order the tags were written, so the first word that names a kind decides.</summary>
    private static readonly IReadOnlyDictionary<string, TestCategory> ByTag = BuildTagWords();

    private static Dictionary<string, TestCategory> BuildTagWords()
    {
        var words = new Dictionary<string, TestCategory>(StringComparer.OrdinalIgnoreCase);
        foreach (var category in Enum.GetValues<TestCategory>())
            words[TestingProfile.CategoryKey(category)] = category;
        foreach (var (word, category) in new (string, TestCategory)[]
        {
            ("positive", TestCategory.Functional), ("functional", TestCategory.Functional),
            ("form", TestCategory.Functional), ("toggle", TestCategory.Functional),
            ("format", TestCategory.Validation), ("a11y", TestCategory.Accessibility),
            ("recorded", TestCategory.Workflow), ("journey", TestCategory.Workflow), ("e2e", TestCategory.Workflow),
            ("load", TestCategory.Performance), ("mobile", TestCategory.Responsive),
            ("cross-field", TestCategory.CrossField), ("state", TestCategory.StateTransition),
            ("error", TestCategory.ErrorHandling), ("duplicate", TestCategory.Reliability)
        })
            words[word] = category;
        return words;
    }

    /// <summary>The tag for a test category, or null when there is none.</summary>
    public static TestingType? For(TestCategory? category)
        => category is { } c && ByCategory.TryGetValue(c, out var type) ? type : null;

    /// <summary>
    /// The tag for a test case. Its stored category decides when it has one. Older and
    /// hand-made tests often have none, so the rest is read in order of how much it says:
    /// the words in its tags, then what it is (an API test), then where it came from (a
    /// recorded journey).
    /// </summary>
    public static TestingType? ForTestCase(TestCategory? category, TestCaseKind kind, TestCaseSource source, string? tags)
    {
        if (For(category) is { } stored) return stored;
        foreach (var word in (tags ?? string.Empty).Split(new[] { ',', ';' }, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            if (ByTag.TryGetValue(word, out var fromTag)) return For(fromTag);
        if (kind == TestCaseKind.Api) return For(TestCategory.Api);
        if (source == TestCaseSource.RecordedJourney) return For(TestCategory.Workflow);
        return null;
    }

    /// <summary>
    /// The tag for a security finding: the area of security testing its weakness belongs to,
    /// in the OWASP testing guide's own areas. A category with no area here still reads as
    /// security, and a test fails for any category the engine can assign that has none.
    /// </summary>
    public static TestingType ForSecurityFinding(string? category)
        => new(category is not null && SecurityAreas.TryGetValue(category, out var area) ? area : "Security", SecurityGroup);

    /// <summary>Whether a finding category has its own area rather than the plain fallback.</summary>
    public static bool HasSecurityArea(string category) => SecurityAreas.ContainsKey(category);

    private static readonly IReadOnlyDictionary<string, string> SecurityAreas = BuildSecurityAreas();

    private static Dictionary<string, string> BuildSecurityAreas()
    {
        var areas = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        void Add(string area, params string[] categories) { foreach (var c in categories) areas[c] = area; }

        Add("Access control",
            "BOLA", "BrokenFunctionLevelAuthorization", "PrivilegeEscalation", "MissingAuthorization",
            "BrokenObjectPropertyLevelAuthorization", "AuthorizationBypass", "ForcedBrowsing", "SocketMessageWithoutRight",
            "SegregationOfDuties", "PathTraversal", "PathTraversalInFilename", "HiddenFieldTrusted", "PrivilegedRouteInBundle");
        Add("Authentication",
            "NoAccountLockout", "UserEnumeration", "DefaultCredentials", "WeakPasswordAccepted", "PredictableResetToken",
            "PasswordResetTokenReuse", "ResetLinkHostPoisoning", "PasswordChangeNotApplied", "OldPasswordStillAccepted",
            "PasswordChangeWithoutCurrentPassword", "SensitiveChangeWithoutReauthentication", "SecondFactorSkippable",
            "CleartextCredentials", "CredentialsInUrl", "AccountNotActivated", "OAuthRedirectUriNotValidated",
            "OAuthMissingState", "UnverifiedToken", "BrokenEmailLink", "OneTimeCodeReusable",
            "OneTimeCodeGuessable", "OneTimeCodeNotExpired");
        Add("Session management",
            "SessionNotInvalidatedOnLogout", "SessionFixation", "SessionIdInUrl", "SessionCookieDomainTooBroad",
            "SessionKeptAfterPasswordChange", "SessionOutlivesStatedLimit", "ExcessiveSessionLifetime", "LongLivedSessionCookie",
            "PredictableSessionId", "RevokedSessionStillWorks", "RefreshTokenNotRotated", "InsecureCookieAttributes",
            "MissingCsrfToken", "MissingOriginValidation", "StateChangeBySafeVerb");
        Add("Input validation",
            "SqlInjection", "NoSqlInjection", "CommandInjection", "LdapInjection", "XpathInjection", "TemplateInjection",
            "SsiInjection", "MailHeaderInjection", "HostHeaderInjection", "HttpResponseSplitting", "XmlEntityExpansion",
            "ReflectedXSS", "StoredXSS", "ServerSideRequestForgery", "OpenRedirect", "MissingInputValidation",
            "ParameterPollution", "PrototypePollution", "FormulaInjection", "InsecureDeserialisation", "DoubleDecoding",
            "ContentTypeConfusion", "UnrestrictedFileUpload");
        Add("Error handling", "VerboseErrorDisclosure", "UnhandledInput", "InconsistentErrorShape");
        Add("Data protection",
            "PersonalDataExposure", "PersonalDataInUrl", "SensitiveDataExposure", "CredentialExposure", "HardcodedCredential",
            "SecretInDownload", "SecretInWebAssembly", "InformationInComment", "DocumentMetadata", "TestDataInProduction", "CacheablePrivatePage",
            "WeakTransport", "CleartextTransport", "MixedContent");
        Add("Configuration",
            "MissingSecurityHeader", "DangerousCorsPolicy", "PermissiveCrossDomainPolicy", "DirectoryListing", "SourceMapExposed",
            "SourceCodeExposed", "SourceRepositoryExposed", "ConfigurationFileExposed", "BackupFileExposed", "DatabaseDumpExposed",
            "DebugEndpointExposed", "AdminConsoleExposed", "SampleApplicationExposed", "PublicStorageListing", "TraceEnabled",
            "UnsafeMethodAllowed", "MethodNotChecked", "VersionDisclosure", "VulnerableComponent", "KnownVulnerableComponent",
            "UnsupportedComponent", "MissingSubresourceIntegrity", "SubdomainTakeover", "DuplicateHost", "UnminifiedScript",
            "ObfuscatedScript", "ObfuscatedOwnCode", "DebugCodeShipped", "RetiredApiVersion", "GraphqlIntrospectionEnabled");
        Add("Business logic",
            "ClientDecidedPrice", "NoRateLimit", "StaleWriteAccepted", "PrecisionLoss", "DuplicateNotification",
            "PayloadAboveStatedLimit", "NoPayloadLimit", "NoPageSizeLimit", "NoUploadSizeLimit", "GraphqlNoLimit",
            "NoSubmissionRateLimit", "MalwareNotScanned");
        Add("Client-side", "DomXSS", "MessageListenerWithoutOriginCheck", "CrossSiteWebSocketHijacking",
            "ChangedScript", "CompromisedScriptSource", "UnauthorisedScript");
        // A check the engine names as needing a person: still security, with no narrower area to claim.
        Add("Security", "ManualCheckNeeded");
        return areas;
    }
}
