namespace QaNxt.Application.Security;

/// <summary>
/// The canonical name of every security check, in one place.
/// </summary>
/// <remarks>
/// These strings are a contract between four things that must agree: the attack surface that
/// says which checks apply to a discovered endpoint, the change-impact selector that says
/// which to run after a change, the scan record that says which executed, and the gate that
/// reads coverage from that record. A check named one way in the selector and another way in
/// the scan record produces a gate that reports full coverage from a scan that ran nothing —
/// which is the failure this whole capability exists to prevent, arriving through a typo.
///
/// The JavaScript engine mirrors these in <c>verification/golden-tests/security/scenarios.mjs</c>,
/// and a golden test asserts the two lists are identical.
/// </remarks>
public static class SecurityChecks
{
    // Authorization
    public const string Bola = "authz.bola";
    public const string VerticalEscalation = "authz.vertical";
    public const string ReadOnlyWrite = "authz.readonly";
    public const string MissingAuthorization = "authz.missing";
    public const string TokenVerification = "authz.token";

    // Authentication and session
    public const string UserEnumeration = "auth.enumeration";
    public const string AccountLockout = "auth.lockout";
    public const string SessionInvalidation = "auth.session-logout";
    public const string SessionLifetime = "auth.session-lifetime";

    /// <summary>Whether the identifier a visitor holds before signing in still identifies the
    /// session afterwards (CWE-384). Decided by sending only the pre-sign-in cookies to an
    /// address that tells signed-in from anonymous, with a never-signed-in visitor's cookies as
    /// the control.</summary>
    public const string SessionFixation = "auth.session-fixation";
    /// <summary>Session identifiers issued in sequence or with too little randomness to resist guessing
    /// (CWE-340, CWE-330). Six samples from separate visitors or sign-ins; values never recorded.</summary>
    public const string SessionPredictable = "auth.session-predictable";

    /// <summary>Whether a default password (admin/admin and two others) signs in, judged by the
    /// session it hands back against a wrong password's (CWE-1392). Never tries a configured
    /// account name; refused by a scope that permits only the configured sign-in.</summary>
    public const string DefaultCredentials = "auth.default-credentials";
    public const string ResetTokenReuse = "auth.reset-reuse";

    /// <summary>Whether a password-reset reference can be guessed from one you were given.
    ///
    /// A different question from reuse, and the one a counter fails. Reuse asks whether a
    /// reference survives being spent; this asks whether the next one is predictable, which
    /// no amount of single-use enforcement helps with. Measured on a registry issuing
    /// reset-4, reset-5, reset-6: reuse was correctly reported as not testable and the
    /// sequential references went unexamined.</summary>
    public const string ResetTokenPredictable = "auth.reset-predictable";
    /// <summary>The password-reset form answering an existing account differently from one that
    /// cannot exist (CWE-204). Each account asked twice, so per-request variation is not read as
    /// the difference.</summary>
    public const string ResetEnumeration = "auth.reset-enumeration";

    // API behaviour
    public const string MassAssignment = "api.mass-assignment";
    public const string InputValidation = "api.input-validation";
    public const string UnsafeMethod = "api.unsafe-method";
    public const string RateLimit = "api.rate-limit";
    public const string ExcessiveData = "api.excessive-data";
    /// <summary>An identifier the endpoint cannot parse: refused cleanly, or answered with
    /// the inside of the application.</summary>
    public const string ErrorDisclosure = "api.error-disclosure";

    // Cross-site scripting
    public const string ReflectedXss = "xss.reflected";
    public const string StoredXss = "xss.stored";
    public const string DomXss = "xss.dom";

    // Injection
    public const string SqlInjection = "injection.sql";
    public const string NoSqlInjection = "injection.nosql";
    public const string CommandInjection = "injection.command";
    /// <summary>A query parameter reaching an LDAP filter or an XPath expression, shown by the
    /// library's own parse error to an unbalanced parenthesis or quote (CWE-90, CWE-643).</summary>
    public const string LdapXpathInjection = "injection.ldap-xpath";
    /// <summary>An endpoint whose XML parser expands an entity its request declares, so DTD
    /// processing is on (CWE-611). Internal entity only; nothing outside the document is named.</summary>
    public const string XmlEntityExpansion = "injection.xml";
    public const string TemplateInjection = "injection.template";
    /// <summary>A parameter that names a file, read back from outside the folder it was meant
    /// to stay in. Offered only where a parameter is called something a file is passed as.</summary>
    public const string PathTraversal = "injection.path";

    // Request handling
    public const string CsrfToken = "request.csrf";
    public const string OriginValidation = "request.origin";
    public const string UploadRestrictions = "request.upload";
    public const string OpenRedirect = "request.redirect";
    /// <summary>Whether a destination parameter copied into a response header can start a header of
    /// its own with a line break: response splitting (CWE-113).</summary>
    public const string HeaderInjection = "request.header-injection";
    /// <summary>A state change reachable with a safe verb: a GET that changes something, so
    /// no anti-forgery token is required and any third party can trigger it. Raised from a
    /// witness page observed before and after, never from the shape of the URL.</summary>
    public const string StateChangeBySafeVerb = "request.safe-verb-state-change";
    public const string Ssrf = "request.ssrf";
    /// <summary>An absolute address — a redirect, a canonical link — built from a host named in
    /// X-Forwarded-Host. Asked of every page, with the same request sent without the header as
    /// the control.</summary>
    public const string HostHeaderInjection = "request.host-header";

    // Passive
    public const string SecurityHeaders = "passive.headers";
    public const string Cookies = "passive.cookies";
    public const string Cors = "passive.cors";
    public const string SensitiveData = "passive.sensitive-data";
    public const string Misconfiguration = "passive.misconfiguration";
    /// <summary>Personal data in a query string: an address that takes it, or a form that will
    /// submit it by GET. A query string reaches access logs, proxy logs, browser history and
    /// the Referer header, which is a different exposure from the same data in a body.</summary>
    public const string PersonalDataInUrl = "passive.pii-in-url";
    /// <summary>A page that needs a sign-in, sent without Cache-Control no-store or private, so a
    /// shared cache may keep one account's page and serve it to the next visitor.</summary>
    public const string CacheablePrivatePage = "passive.cache-control";
    /// <summary>A response header naming the exact version of the software serving the application.</summary>
    public const string VersionDisclosure = "passive.version";
    /// <summary>A script or stylesheet loaded from another site with no integrity hash, so whoever
    /// controls that file runs code in this application's pages (CWE-829).</summary>
    public const string SubresourceIntegrity = "passive.sri";
    /// <summary>A form with a password field that submits it to a plain-HTTP address off this
    /// machine (CWE-319).</summary>
    public const string CleartextCredentials = "passive.cleartext";
    /// <summary>A form shown only to a signed-in account that sets a new password without asking
    /// for the current one (CWE-620). Read off the markup; nothing is submitted.</summary>
    public const string PasswordChangeWithoutCurrent = "passive.password-change";
    /// <summary>The account's own session value, or a ;jsessionid= parameter, written into the
    /// links of a page it is shown (CWE-598).</summary>
    public const string SessionInUrl = "passive.session-in-url";
    /// <summary>A GraphQL endpoint that answers an introspection query with its whole schema
    /// (CWE-200). Asked once per application, read-only, by GET first.</summary>
    public const string GraphqlIntrospection = "api.graphql-introspection";
    /// <summary>A GraphQL endpoint with no limit on query depth (along a relation the schema names),
    /// on aliases in one query, or on queries batched in one request (CWE-770, API4:2023). Each large
    /// request is paired with a small one that must be answered first. Asked once per application.</summary>
    public const string GraphqlLimits = "api.graphql-limits";
    /// <summary>A backup copy of a page (<c>.bak</c>, <c>.old</c>, <c>.orig</c>, <c>~</c>,
    /// <c>.zip</c>) served beside it as source (CWE-530). Asked only of a page with a file name.</summary>
    public const string BackupFiles = "passive.backup-files";
    /// <summary>The TLS handshake of an HTTPS application: TLS 1.0 or 1.1 still accepted (CWE-327), or a
    /// certificate out of date, naming another host or not trusted (CWE-298, CWE-297, CWE-295).
    /// Asked once per application.</summary>
    public const string Tls = "passive.tls";
    /// <summary>A session credential the application writes into localStorage or sessionStorage at
    /// sign-in, readable by every script the page runs (CWE-922). Needs a browser.</summary>
    public const string BrowserStorage = "passive.browser-storage";
    /// <summary>A WebSocket that needs the session cookie and accepts a handshake from any origin, so
    /// any site can open it as the user (CWE-1385). Asked once per application; no message is sent.</summary>
    public const string WebSocketOrigin = "request.websocket-origin";
    /// <summary>An HTTPS application that also answers its plain-HTTP address with its content
    /// instead of a redirect to HTTPS (CWE-319). Asked once per application.</summary>
    public const string HttpsRedirect = "passive.https-redirect";
    /// <summary>A script of the page's own declaring a source map that carries the original source
    /// (CWE-540). Follows what each script declares, inline or as a file.</summary>
    public const string SourceMaps = "passive.source-maps";
    /// <summary>A failed sign-in that writes the typed password back into the page (CWE-200). One
    /// wrong attempt for the configured account.</summary>
    public const string PasswordEcho = "auth.password-echo";
    /// <summary>A JSON body merged into the object prototype, changing every later answer of the
    /// process (CWE-1321). Destructive: asked only where destructive testing is authorised.</summary>
    public const string PrototypePollution = "api.prototype-pollution";
    /// <summary>A value typed into a form written into the application's CSV export as a live
    /// spreadsheet formula (CWE-1236).</summary>
    public const string CsvInjection = "request.csv-injection";
    /// <summary>An approver approving a record they raised themselves (CWE-863). Asked only of an
    /// approval step the owner declared, with the request that raises what it approves.</summary>
    public const string SelfApproval = "authz.self-approval";
    /// <summary>A client library the page loads at a version a published advisory covers
    /// (CWE-1395). The version is read from the address or the file's banner, never guessed.</summary>
    public const string VulnerableLibraries = "passive.vulnerable-libraries";
    /// <summary>A Java, .NET, PHP, Python or Ruby serialised object in a cookie, hidden field or
    /// link parameter (CWE-502), recognised by its format header. Nothing altered is sent.</summary>
    public const string SerialisedObjects = "passive.serialised-objects";
    /// <summary>A cloud storage bucket the page links to that lists its contents without
    /// credentials (CWE-732). Asked only where the scope includes the storage host.</summary>
    public const string StorageListing = "passive.storage-listing";
    /// <summary>The host with and without <c>www.</c> both serving the application instead of one
    /// redirecting to the other. Asked once per application.</summary>
    public const string HostVariants = "passive.host-variants";
    /// <summary>An older version of a versioned API (<c>/v1/</c> beside <c>/v2/</c>) still answering,
    /// and above all answering signed out where the current one refuses (CWE-862).</summary>
    public const string OldApiVersions = "passive.old-api-versions";
    /// <summary>A page refused signed out that is served when its path is spelt differently:
    /// capitals, a doubled or trailing slash, <c>;.css</c>, an encoded letter (CWE-863).</summary>
    public const string PathVariants = "authz.path-variants";
    /// <summary>A sign-in endpoint the pages do not use (an old mobile or API login) that accepts
    /// unlimited guesses (CWE-307). Bounded attempts with a nonexistent account name.</summary>
    public const string UndeclaredSignIn = "auth.undeclared-signin";
    /// <summary>A single quote in a request header (User-Agent, Referer, X-Forwarded-For,
    /// Accept-Language) or a session cookie producing a database error (CWE-89).</summary>
    public const string SqlInjectionInHeaders = "injection.sql-headers";
    /// <summary>An upload form that keeps the anti-virus test file, a macro-enabled type, or an
    /// SVG or HTML file it then serves inline from the application's own origin (CWE-434, CWE-79).</summary>
    public const string ActiveContentUpload = "request.active-content-upload";
    /// <summary>A listing that reads a page-size parameter and returns more rows than its own
    /// default when asked for 5,000 (CWE-770).</summary>
    public const string PageSizeLimit = "api.page-size";
    /// <summary>A write that accepts a 12 MB body after accepting an ordinary one (CWE-770).
    /// Destructive: sent only where destructive testing is authorised.</summary>
    public const string PayloadLimit = "api.payload-limit";
    /// <summary>A file served without a sign-in whose numbered neighbours are served too, beside a
    /// control far off that is not (CWE-425). Asked once per application.</summary>
    public const string GuessedFiles = "passive.guessed-files";
    /// <summary>A form's hidden price, total or fee taken from the request: changed to a penny,
    /// the screen that follows shows it (CWE-472).</summary>
    public const string ClientDecidedPrice = "request.client-price";
    /// <summary>An amount typed with pence (12.34) shown back without them (CWE-681).</summary>
    public const string DecimalsKept = "request.decimals";
    /// <summary>A form's hidden field (not money, not a token, not a redirect) taken from the
    /// request: changed to a value nobody could type, the screen that follows shows it (CWE-472).</summary>
    public const string HiddenFieldTrusted = "request.hidden-field";
    /// <summary>A form holding the account's own email, phone or bank detail that changes it with
    /// no password field, and is not shown to a visitor (CWE-306). Read off the markup.</summary>
    public const string SensitiveChangeWithoutPassword = "auth.reauth-sensitive";
    /// <summary>Two sessions for one account; the first changes the password; the second still
    /// reads a protected page (CWE-613). Destructive, and the password is put back.</summary>
    public const string SessionsAfterPasswordChange = "auth.sessions-after-password-change";
    /// <summary>The change-password form accepting <c>password1</c>, with a strong password
    /// accepted as the control when it is refused (CWE-521). Destructive, and put back.</summary>
    public const string CommonPasswordAccepted = "auth.common-password";
    /// <summary>The OAuth or OpenID Connect authorize link the application offers: without a
    /// state value (CWE-352), or redirected by the provider to a swapped redirect_uri (CWE-601).
    /// Asked once per application, only where such a link is found.</summary>
    public const string OAuthAuthorize = "auth.oauth";
    /// <summary>A refresh token handed out at sign-in that can be spent twice (CWE-613). Asked
    /// once per application, only where signing in hands one back.</summary>
    public const string RefreshRotation = "auth.refresh-rotation";
    /// <summary>A sign-up, password-reset or one-time-code form submitted twelve times with
    /// distinct values and never slowed (CWE-307 for codes, CWE-799 otherwise).</summary>
    public const string FormSubmissionRate = "api.form-rate";
    /// <summary>The scripts a page runs against the owner's approved inventory: one not listed,
    /// or a listed one whose digest changed (CWE-829); and, with or without an inventory, one
    /// carrying a strong obfuscation signature (CWE-506). PCI DSS 6.4.3.</summary>
    public const string ScriptInventory = "passive.script-inventory";
    /// <summary>A one-time-code sign-in: whether the session from the password step is served a
    /// protected page before any code (CWE-287), and, with the test account's TOTP seed, whether a
    /// used code (CWE-294) or a five-minute-old one (CWE-613) is accepted. Once per application.</summary>
    public const string SecondFactor = "auth.second-factor";
    /// <summary>A session against the idle and absolute limits the owner states in the business
    /// rules, waited out up to thirty minutes each (CWE-613). Not asked without a stated limit.</summary>
    public const string SessionLimits = "auth.session-limits";
    /// <summary>The account signed in twice; one session ends the other from the active-sessions
    /// page, which must then stop working while the first still works (SEC-037). Only the scan's
    /// own two sessions are touched, and an ambiguous row is never ended.</summary>
    public const string SessionRevoke = "auth.session-revoke";
    /// <summary>A contact or password-reset form sent with an address followed by a line break
    /// and a Bcc header; a message reaching that address in the test mailbox means the value
    /// became a header (SEC-007). Needs QANXT_INBOX_URL.</summary>
    public const string MailHeaderInjection = "request.mail-header";
    /// <summary>A host on the application's domain that its start page uses, whose CNAME points at a
    /// hosting name nobody holds any more, so anyone can claim it (CWE-350). Asked once per application.</summary>
    public const string DanglingDns = "passive.dangling-dns";
    /// <summary>The password-reset email read from the test mailbox (QANXT_INBOX_URL), once as a
    /// person requests it and once with a forged X-Forwarded-Host: a link to that host is
    /// CWE-640. Not asked without a mailbox. With the account's password and destructive testing
    /// allowed, the reset is also finished through the email's link: the old password must stop
    /// signing in and the new one start (FUN-056), and the original is put back by a second reset.</summary>
    public const string ResetHost = "auth.reset-host";
    /// <summary>FUN-054: sign up as a new address the test mailbox (QANXT_INBOX_URL) receives,
    /// follow the verification email, and sign in. A link that does not open, or an account that
    /// cannot sign in after following it, is reported (CWE-840). Destructive: it creates an
    /// account it cannot remove, and names it. Not asked without a mailbox.</summary>
    public const string SignUpVerification = "auth.signup-verify";
    /// <summary>A socket message the business rules restrict to one role, sent as that role (the
    /// control) and as another account (CWE-285). Not asked without a statement.</summary>
    public const string SocketMessageRights = "request.websocket-messages";
    /// <summary>The page's own scripts reviewed the way a security tester reads them: unminified
    /// source, debugging code and mock data shipped, a message listener that never checks the
    /// sender's origin, privileged routes named in the bundle (asked once each beside a control),
    /// secrets in a WebAssembly module, obfuscation as advice, WebAuthn as a manual note, and
    /// third-party scripts from domains that were taken over (SEC-030, 059, 061, 108, 115, 116,
    /// 120, 123).</summary>
    public const string ScriptReview = "passive.script-review";
    /// <summary>Documents and photos the page links to on its own site, read for the author,
    /// software, device and GPS position held in their metadata (SEC-099, CWE-212).</summary>
    public const string DocumentMetadata = "passive.document-metadata";
    /// <summary>A query parameter sent twice, a refused value beside an accepted copy, and a
    /// double-encoded marker: validation and use reading different copies (CWE-235) or the value
    /// decoded twice (CWE-174). Asked only where a value is refused alone (SEC-011).</summary>
    public const string ParameterPollution = "request.parameter-pollution";
    /// <summary>A JSON write endpoint that also accepts its body labelled text/plain or sent as a
    /// form, which another site can send without a preflight (CWE-352). A garbage body first, so an
    /// endpoint that ignores its body is not mistaken for one that parses it. Destructive.</summary>
    public const string ContentTypeConfusion = "request.content-type";
    /// <summary>TRACE must not echo the request, and SEARCH (which almost nothing handles) must not
    /// be answered like GET. Nothing that could change state is sent (API-010).</summary>
    public const string MethodHandling = "api.method-handling";
    /// <summary>A record that cannot exist, asked of up to ten mapped API addresses; the error
    /// structures are compared and the ones differing from the rest named (API-013).</summary>
    public const string ErrorShape = "api.error-shape";
    /// <summary>A write carrying the record's ETag, then the original value written back with
    /// that now stale ETag, which must be refused with 409 or 412; restored and read back
    /// either way (API-019). Destructive.</summary>
    public const string StaleWrite = "api.stale-write";

    public static IReadOnlyList<string> All { get; } = new[]
    {
        Bola, VerticalEscalation, ReadOnlyWrite, MissingAuthorization, TokenVerification,
        UserEnumeration, AccountLockout, SessionInvalidation, SessionLifetime, ResetTokenReuse,
        ResetTokenPredictable, ResetEnumeration, SessionFixation, SessionPredictable, DefaultCredentials,
        MassAssignment, InputValidation, UnsafeMethod, RateLimit, ExcessiveData, ErrorDisclosure,
        ReflectedXss, StoredXss, DomXss,
        SqlInjection, NoSqlInjection, CommandInjection, LdapXpathInjection, XmlEntityExpansion, TemplateInjection, PathTraversal,
        CsrfToken, OriginValidation, UploadRestrictions, OpenRedirect, HeaderInjection, StateChangeBySafeVerb, Ssrf, HostHeaderInjection,
        SecurityHeaders, Cookies, Cors, SensitiveData, Misconfiguration, PersonalDataInUrl,
        CacheablePrivatePage, VersionDisclosure, SubresourceIntegrity, CleartextCredentials,
        PasswordChangeWithoutCurrent, SessionInUrl, GraphqlIntrospection, GraphqlLimits, BackupFiles, Tls, DanglingDns, BrowserStorage, WebSocketOrigin,
        HttpsRedirect, SourceMaps, PasswordEcho, PrototypePollution, CsvInjection, SelfApproval,
        VulnerableLibraries, SerialisedObjects, StorageListing,
        HostVariants, OldApiVersions, PathVariants, UndeclaredSignIn, SqlInjectionInHeaders, ActiveContentUpload,
        PageSizeLimit, PayloadLimit, GuessedFiles, ClientDecidedPrice, DecimalsKept, HiddenFieldTrusted,
        SensitiveChangeWithoutPassword, SessionsAfterPasswordChange, CommonPasswordAccepted, OAuthAuthorize, RefreshRotation, FormSubmissionRate, ScriptInventory, SecondFactor, SessionLimits, ResetHost, SignUpVerification, SocketMessageRights,
        ScriptReview, DocumentMetadata, ParameterPollution, ContentTypeConfusion, MethodHandling, ErrorShape, StaleWrite, SessionRevoke, MailHeaderInjection
    };

    /// <summary>Checks that only a browser-driven scan can perform. Named so a response-only
    /// scan can report them as untested rather than silently omitting them.</summary>
    public static IReadOnlySet<string> RequiresBrowser { get; } = new HashSet<string> { DomXss };
}
