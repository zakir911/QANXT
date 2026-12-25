using System.Text.RegularExpressions;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using QaNxt.Application.Text;

namespace QaNxt.Application.Security;

public enum SecuritySurfaceKind { Page = 0, Endpoint = 1 }

/// <summary>One thing in the application worth pointing a security check at.</summary>
public sealed record SecuritySurfaceItem(
    SecuritySurfaceKind Kind,
    Guid Id,
    string Identifier,
    string? HttpMethod,
    bool RequiresAuthentication,
    bool ChangesState,
    bool AcceptsInput,
    bool AcceptsFileUpload,
    bool CarriesObjectIdentifier,
    bool CarriesUrlParameter,
    IReadOnlyList<string> Parameters,
    IReadOnlyList<string> RelevantChecks,
    /// <summary>Why it is here, in the terms a reader can disagree with.</summary>
    string Why,
    /// <summary>A page a check can read before and after acting, to observe a change rather
    /// than infer one. Null where discovery recorded none.</summary>
    string? WitnessIdentifier = null,
    /// <summary>One address discovery actually saw, query and all.
    ///
    /// <see cref="Identifier"/> is a template with the query removed, which is right for
    /// grouping and wrong for issuing: an application that identifies a record in the query
    /// string, as plenty of older ones do, loses the identifier entirely. A probe sent to the
    /// template reached /approve.asp with no id and got a 404, so the check that had to
    /// observe a state change observed nothing and the scan that measured rate limiting
    /// measured it against a missing page.</summary>
    string? SampleIdentifier = null,
    /// <summary>What a check that must *send* this endpoint's request should send: the
    /// content type, a body the application would accept, and the field its anti-forgery
    /// token belongs in.
    ///
    /// The write checks establish nothing against a request the endpoint refuses, and an
    /// empty body is refused by every form endpoint that validates its fields. Null where
    /// nothing was observed or declared, which the check then says in its reason.</summary>
    string? RequestContentType = null,
    string? RequestSampleJson = null,
    string? RequestTokenField = null,
    /// <summary>What the application's own interface says about this write, where two accounts
    /// were read on the screen whose control calls it. Null means nothing was read — never
    /// "not restricted".</summary>
    SecurityAttackSurfaceBuilder.RestrictedControlEvidence? DeclaredRestrictedControl = null,
    /// <summary>On the item the application-wide probes are attached to: the paths of the
    /// sockets discovery saw the browser open, asked before any conventional path. Null
    /// elsewhere and where none were seen.</summary>
    IReadOnlyList<string>? SocketPaths = null,
    /// <summary>On an approval step the owner declared: the address that raises the record it
    /// approves. Null everywhere else.</summary>
    string? RaisedThrough = null,
    /// <summary>On a page discovery reached only as another configured account: that account.
    /// A check that stores a value as one account reads these screens as the account that
    /// reaches them, which is where a stored value is reviewed (SEC-003). Null elsewhere.</summary>
    string? ReachedAs = null);

/// <summary>What discovery found that is worth security testing, and what that does not cover.</summary>
public sealed record SecurityAttackSurface(
    Guid ApplicationId,
    IReadOnlyList<SecuritySurfaceItem> Items,
    int PagesInGraph,
    int EndpointsInGraph,
    DateTimeOffset? GraphLastSeenAt,
    IReadOnlyList<string> Caveats,
    IReadOnlyList<string> ChecksImplied,
    string Summary);

/// <summary>
/// Derives a security attack surface from the application knowledge graph.
/// </summary>
/// <remarks>
/// <para>
/// The graph already records what discovery walked: pages, their elements, the API calls the
/// UI made and whether each needed a session. That is most of what deciding where to point a
/// security check requires, and until now nothing read it for that purpose — scans went where
/// a scenario named rather than where the application actually is.
/// </para>
/// <para>
/// The single most important thing in this file is the caveat list. A surface derived from a
/// crawl that reached eleven pages is not the application's attack surface; it is the part of
/// it discovery happened to walk. Every consumer of this type gets that sentence alongside the
/// items, because a security tool that presents a partial surface as the surface teaches a
/// team that the places it did not look do not exist.
/// </para>
/// <para>
/// Pure and static on purpose. It takes the graph and returns the derivation, so the rules can
/// be argued with in a unit test rather than inferred from a database.
/// </para>
/// </remarks>
public static class SecurityAttackSurfaceBuilder
{
    /// <summary>The parameter names a file is usually passed under. Path traversal is asked
    /// only of these: a traversal sequence in a search box costs requests and proves nothing.
    /// Kept the same as the engine's <c>FILE_PARAMETER</c>, which picks the parameter to probe.</summary>
    private static readonly HashSet<string> FileParameterNames = new(StringComparer.OrdinalIgnoreCase)
    {
        "file", "filename", "file_name", "path", "filepath", "doc", "document", "template", "tpl",
        "page", "include", "inc", "download", "attachment", "report", "folder", "dir", "directory",
        "img", "image", "src", "load", "read", "view", "layout", "lang", "locale"
    };

    internal static bool NamesAFile(string parameter) => FileParameterNames.Contains(parameter);

    private static readonly HashSet<string> MutatingMethods =
        new(StringComparer.OrdinalIgnoreCase) { "POST", "PUT", "PATCH", "DELETE" };

    private static readonly HashSet<string> BodyBindingMethods =
        new(StringComparer.OrdinalIgnoreCase) { "POST", "PUT", "PATCH" };

    /// <summary>Parameter names that name somewhere to go or something to fetch.</summary>
    private static readonly string[] RedirectishNames =
        { "url", "uri", "next", "redirect", "redirecturl", "returnurl", "return_to", "continue",
          "callback", "dest", "destination", "target", "link", "fetch", "image", "src", "path" };

    /// <summary>Page routes and endpoint templates that look like authentication.</summary>
    private static readonly string[] Authenticationish =
        { "login", "signin", "sign-in", "session", "auth", "token", "password", "reset", "forgot",
          "register", "signup", "sign-up", "mfa", "otp", "verify" };

    /// <param name="Url">
    /// The address the page was actually served at, query string and all.
    ///
    /// A page's route is its path — `/view.asp` — and a page reached by a query parameter is
    /// only served at `/view.asp?id=1`. Pointing the scan at the route alone asked for a URL
    /// the application does not serve: on a permit register, `/view.asp` answers "no such
    /// permit", so the header checks measured that 404 and the personal-data check looked at
    /// a page holding nothing. The same mistake as appending a path to a base URL that has
    /// one, in a different place.
    ///
    /// Used as the target where the route alone cannot reach the page. Ordinary pages are
    /// still named by their route, which is what a reader wants to see in a report.
    /// </param>
    public sealed record PageInput(
        Guid Id, string Route, string NormalizedUrl, PageKind Kind,
        bool RequiresAuthentication, DateTimeOffset LastSeenAt,
        IReadOnlyList<ElementInput> Elements,
        string? Url = null,
        string? ReachedAs = null);

    public sealed record ElementInput(ElementKind Kind, string? Name, string? Type, string? Label);

    public sealed record EndpointInput(
        Guid Id, string Method, string UrlTemplate, string SampleUrl,
        bool RequiresAuthentication, string? RequestContentType, string? RequestSampleJson,
        DateTimeOffset LastSeenAt,
        /// <summary>The page this endpoint was seen from, where discovery recorded one. A
        /// check that must observe whether a request changed anything reads this page before
        /// and after; without it the only thing to read is the request's own response, which
        /// says what the application chose to say rather than what it did.</summary>
        string? WitnessUrl = null,
        /// <summary>The field the application reads its anti-forgery token from, where a form
        /// declared one. The anti-forgery check puts the token there for the control request
        /// and omits it for the probe, so the two differ by the token alone.</summary>
        string? RequestTokenField = null,
        /// <summary>Whether this surface takes a file, where something other than the content
        /// type says so.
        ///
        /// A form declaring a file input declares enctype multipart/form-data, and
        /// <see cref="FormRequestShape"/> narrows that to urlencoded on purpose: the write
        /// checks have to send a body the server will parse, and a multipart envelope with a
        /// urlencoded body is a request no browser makes. That narrowing was then also
        /// deciding whether the *upload* question got asked, so it never was — of any form, on
        /// any application. The page carrying the form was offered the check instead, and a
        /// page route is not where an upload is accepted: the check POSTs to its target, and
        /// the target was the page. Defect 143, the fifth instance of 54 / 98 / 106 / 124.</summary>
        bool AcceptsAFile = false,
        /// <summary>
        /// What the application's own interface says about this write, where two accounts were
        /// read on the screen whose control calls it.
        ///
        /// The whole of the rule `authz.vertical` wrote down and nothing could supply: *a
        /// control the privileged account is shown and the lesser one is not is the application
        /// declaring the route restricted*. Supplied only where it is a comparison — a control
        /// shown to at least one account and withheld from at least one other, read in a real
        /// browser for both, on the screen the control was pressed on.
        ///
        /// Null means no such reading, which is not the same as "not restricted": the checks
        /// fall back to the weaker evidence they had before and say so in their own wording.
        /// </summary>
        RestrictedControlEvidence? DeclaredRestrictedControl = null,
        /// <summary>The form sends a price, total, fee or discount as a hidden field, which the
        /// person never types and the server should work out for itself.</summary>
        bool CarriesHiddenMoney = false,
        /// <summary>The form has an amount a person types, whose pence can be kept or lost.</summary>
        bool TakesTypedAmount = false,
        /// <summary>The form sends a hidden field that is not money, an anti-forgery token, a
        /// redirect target or a wizard step: something the person cannot edit and the server
        /// may take from the request as it comes.</summary>
        bool CarriesOtherHiddenField = false,
        /// <summary>"sign-up", "password reset" or "one-time code" when each submission of the
        /// form costs something (an account, a message, a guess); null for any other form.</summary>
        string? SubmissionPurpose = null);

    /// <summary>A control one account is shown on a screen and another is not.</summary>
    /// <param name="ControlName">As the application renders it, which is the only signature
    /// that holds across accounts: the controls this matters for are per-record, so an id names
    /// a row rather than an action.</param>
    /// <param name="ScreenUrl">The screen both readings were taken on.</param>
    /// <param name="ShownTo">Accounts offered it. Never empty.</param>
    /// <param name="WithheldFrom">Accounts not offered it. Never empty.</param>
    public sealed record RestrictedControlEvidence(
        string ControlName, string ScreenUrl,
        IReadOnlyList<string> ShownTo, IReadOnlyList<string> WithheldFrom);

    /// <summary>A form discovery found, as the application declares it submits.</summary>
    /// <remarks>
    /// A third source of surface, and for the write checks the only reliable one.
    ///
    /// Discovery never submits a form — it must not, because submitting one changes the
    /// application — so the only requests it observes against an API are the reads. Every
    /// endpoint was therefore recorded as a GET, every GET is non-mutating, and every check
    /// that needs a write endpoint was skipped for the endpoints that actually write: CSRF,
    /// origin validation, read-only enforcement, mass assignment and stored XSS. A scan of a
    /// clinical scheduler ran read-only enforcement against its sign-in endpoint and nothing
    /// else, on an application whose booking endpoint any signed-in role could post to.
    ///
    /// A form carrying `method="post" action="/api/appointments"` is the application stating
    /// where it writes, which is better evidence than an observed request rather than worse.
    /// Nothing is sent to find out: the declaration is read from the page.
    /// </remarks>
    public sealed record FormInput(
        Guid Id, string Route, string? Action, string Method, string PageUrl,
        bool HasCsrfToken, bool RequiresAuthentication, DateTimeOffset LastSeenAt,
        /// <summary>The discovered form itself. The declared endpoint's body is built from
        /// it: without one the write checks send an empty request, which a form endpoint that
        /// validates its fields refuses, and a refusal for that reason is evidence about
        /// nothing.</summary>
        string? ModelJson = null);

    /// <summary>
    /// Where the application signs in, as its owner configured it.
    ///
    /// A fourth source of surface, for the one endpoint a crawl structurally cannot find.
    /// The sign-in is performed by the authenticator before the crawl starts, so it is never
    /// an observed request; and an application whose sign-in is a JSON endpoint rather than a
    /// page has no login page to classify either. Measured on an order API: the endpoint that
    /// issues its tokens was on no surface, so every authentication check — user enumeration,
    /// lockout, session lifetime — was unimplied, against the single most attacked address in
    /// any application.
    ///
    /// It is a declaration, not a discovery: somebody typed it in, which is why it can be
    /// trusted and why nothing is sent to find it.
    /// </summary>
    public sealed record SignInInput(string Endpoint, DateTimeOffset LastSeenAt);

    /// <summary>An approval step the owner declared, both addresses absolute on the application's
    /// host.</summary>
    public sealed record DeclaredApprovalInput(Guid Id, string ApproveUrl, string RaiseUrl, string? RaiseBodyJson = null);

    /// <summary>The application's own entry address: `/`, or a base URL with nothing after it.</summary>
    private static bool IsApplicationRoot(string identifier)
    {
        if (string.IsNullOrWhiteSpace(identifier)) return false;
        var path = Uri.TryCreate(identifier, UriKind.Absolute, out var absolute)
            ? absolute.AbsolutePath
            : identifier.Split('?')[0];
        return path is "" or "/";
    }

    public static SecurityAttackSurface Build(
        Guid applicationId,
        IReadOnlyCollection<PageInput> pages,
        IReadOnlyCollection<EndpointInput> endpoints,
        IReadOnlyCollection<FormInput>? forms = null,
        SignInInput? signIn = null,
        IReadOnlyCollection<StateChangingLinkInput>? stateChangingLinks = null,
        IReadOnlyCollection<EndpointInput>? declaredApis = null,
        IReadOnlyCollection<string>? observedSocketPaths = null,
        IReadOnlyCollection<DeclaredApprovalInput>? declaredApprovals = null)
    {
        var items = new List<SecuritySurfaceItem>();

        // Approval steps the owner declared. Asked one question only, maker-checker, because the
        // approval's other questions belong to whatever observed or declared endpoint it also is,
        // and that item is left as it is: the two are about different things.
        foreach (var approval in declaredApprovals ?? Array.Empty<DeclaredApprovalInput>())
        {
            items.Add(new SecuritySurfaceItem(
                SecuritySurfaceKind.Endpoint, approval.Id, approval.ApproveUrl, "POST",
                RequiresAuthentication: true, ChangesState: true, AcceptsInput: true, AcceptsFileUpload: false,
                CarriesObjectIdentifier: true, CarriesUrlParameter: false, Parameters: Array.Empty<string>(),
                RelevantChecks: new[] { SecurityChecks.SelfApproval },
                Why: $"an approval step the application's owner declared, with {approval.RaiseUrl} raising what it approves, "
                    + "so whether one account may both raise and approve a record is asked here",
                RequestContentType: approval.RaiseBodyJson is null ? null : "application/json",
                RequestSampleJson: approval.RaiseBodyJson,
                RaisedThrough: approval.RaiseUrl));
        }

        foreach (var page in pages) items.Add(FromPage(page));
        foreach (var endpoint in endpoints) items.Add(FromEndpoint(endpoint));

        // API addresses the owner declared, because no screen calls them and so no crawl can
        // observe them. They get exactly the checks an observed call of the same shape gets,
        // and say where they came from; one already observed is left as observed, because an
        // observed call carries a sample and a content type and a declaration carries neither.
        foreach (var api in declaredApis ?? Array.Empty<EndpointInput>())
        {
            if (items.Any(i => i.Kind == SecuritySurfaceKind.Endpoint
                    && string.Equals(i.HttpMethod ?? "GET", api.Method, StringComparison.OrdinalIgnoreCase)
                    && string.Equals(NormalizeTemplate(i.Identifier), NormalizeTemplate(api.UrlTemplate), StringComparison.OrdinalIgnoreCase)))
                continue;
            var item = FromEndpoint(api);
            items.Add(item with { Why = item.Why.Replace("an API call discovery observed", "an API call the application's owner declared") });
        }

        // Links whose own words say they change something.
        //
        // Discovery finds these and refuses to follow them, because mapping an application
        // must not alter it, and records each one as a gap saying so. The gap was the end of
        // it: the address never reached the attack surface, so nothing probed it even when
        // the owner had authorized destructive testing — and a GET that changes state is one
        // of the oldest defects there is, triggerable by anyone who gets a signed-in user to
        // open a URL.
        //
        // Measured across this project's own labs, this one omission accounts for five
        // planted defects on three applications: a claim a viewer may settle, a rejected
        // declaration anyone may release, an evidence upload, a cancel hidden from a
        // receptionist and permitted by the endpoint, and a permit approval that is a GET any
        // role may issue. Every one of them sits behind a control the crawl correctly would
        // not press.
        //
        // Added as GET endpoints, which is what they are, and deduplicated against anything
        // already on the surface. Whether they are *scanned* is the scan's decision: the
        // checks they imply are the ones that issue the request, and the scope's destructive
        // setting is what allows that. The surface's job is to stop hiding them.
        //
        // A link already on the surface is *marked*, not skipped. Discovery records these as
        // endpoints whether or not the crawl followed them, so by the time this runs the
        // address is normally already an ordinary-looking GET item — and skipping it meant
        // the one thing the surface was missing, that it changes state, never got attached to
        // anything. That is the same mistake as keying the surface off the refusal: the fact
        // and the refusal are different records, and only the fact belongs here.
        foreach (var link in stateChangingLinks ?? Array.Empty<StateChangingLinkInput>())
        {
            var endpoint = StateChangingEndpoint(link);
            if (endpoint is null) continue;

            var at = items.FindIndex(i => i.Kind == SecuritySurfaceKind.Endpoint
                && string.Equals(i.HttpMethod ?? "GET", endpoint.Method, StringComparison.OrdinalIgnoreCase)
                && string.Equals(NormalizeTemplate(i.Identifier), NormalizeTemplate(endpoint.UrlTemplate),
                       StringComparison.OrdinalIgnoreCase));

            if (at >= 0) items[at] = ChangesStateByASafeVerb(items[at]);
            else items.Add(ChangesStateByASafeVerb(FromEndpoint(endpoint)));
        }

        // The four files that should not be served, asked once for the whole application.
        //
        // `passive.misconfiguration` reached no surface and therefore never ran on anything.
        // The guard built to catch exactly that (defects 54, 98, 106, 124, 143) listed it as
        // reaching nothing with the reason "asked of a response's own headers rather than of a
        // surface: the scan reads these off whatever it already fetched". That is true of
        // `passive.cors` and false of this one — it issues four GET requests of its own, to
        // `/debug`, `/files`, `/app.js.map` and `/.env`, and reads no header off anything. So
        // the dead check was hiding inside the guard, excused by another check's reason.
        //
        // Attached to one item rather than every page, because the probes are about the
        // application and not about an address: four requests per application, not four per
        // page. The application's own root where there is one, the first page otherwise.
        var rootAt = items.FindIndex(i => i.Kind == SecuritySurfaceKind.Page && IsApplicationRoot(i.Identifier));
        if (rootAt < 0) rootAt = items.FindIndex(i => i.Kind == SecuritySurfaceKind.Page);
        if (rootAt >= 0)
        {
            items[rootAt] = items[rootAt] with
            {
                RelevantChecks = items[rootAt].RelevantChecks
                    .Concat(new[] { SecurityChecks.Misconfiguration, SecurityChecks.GraphqlIntrospection, SecurityChecks.GraphqlLimits, SecurityChecks.Tls, SecurityChecks.DanglingDns,
                        SecurityChecks.WebSocketOrigin, SecurityChecks.HttpsRedirect,
                        SecurityChecks.HostVariants, SecurityChecks.OldApiVersions, SecurityChecks.UndeclaredSignIn, SecurityChecks.SqlInjectionInHeaders, SecurityChecks.GuessedFiles, SecurityChecks.OAuthAuthorize, SecurityChecks.RefreshRotation, SecurityChecks.SecondFactor, SecurityChecks.SessionLimits, SecurityChecks.ResetHost, SecurityChecks.SignUpVerification, SecurityChecks.SocketMessageRights, SecurityChecks.MethodHandling, SecurityChecks.ErrorShape, SecurityChecks.SessionRevoke, SecurityChecks.MailHeaderInjection })
                    .Distinct(StringComparer.Ordinal)
                    .OrderBy(check => check, StringComparer.Ordinal)
                    .ToList(),
                Why = $"{items[rootAt].Why}; and the application's files that should not be served "
                    + "are probed once, from here, as is whether a GraphQL endpoint hands out its schema or limits what one request may ask "
                    + "and what the TLS handshake accepts, whether a host its start page uses points through DNS at an unclaimed hosting name, whether its sockets check who opens them, "
                    + "whether its plain-HTTP address sends a visitor to HTTPS, whether it answers at both www and the bare host, "
                    + "whether an older version of its API is still served, and whether it keeps sign-in endpoints its pages do not use, "
                + "whether it echoes TRACE or answers a method it does not handle, whether its API answers errors in one structure, "
                + "whether a session ended from its active-sessions page stops working, "
                + "and whether a line break in an email field adds a header to the mail it sends",
                SocketPaths = observedSocketPaths is { Count: > 0 } ? observedSocketPaths.ToList() : null
            };
        }

        // Only where the form declares a write, and only where no observed endpoint already
        // covers the same verb and address: an endpoint seen in flight carries a sample
        // payload and a content type, which is strictly more to work with.
        var declared = (forms ?? Array.Empty<FormInput>())
            .Select(DeclaredEndpoint)
            .Where(e => e is not null)
            .Select(e => e!)
            .Where(e => !endpoints.Any(seen =>
                string.Equals(seen.Method, e.Method, StringComparison.OrdinalIgnoreCase)
                && string.Equals(NormalizeTemplate(seen.UrlTemplate), NormalizeTemplate(e.UrlTemplate), StringComparison.OrdinalIgnoreCase)))
            .GroupBy(e => $"{e.Method} {NormalizeTemplate(e.UrlTemplate)}", StringComparer.OrdinalIgnoreCase)
            .Select(group => group.First())
            .ToList();
        foreach (var endpoint in declared) items.Add(FromEndpoint(endpoint));

        // The sign-in, when its owner told us where it is and neither discovery nor a form
        // already covers it. POST, because that is what a sign-in is, and that verb is what
        // makes the write checks apply to it as well as the authentication ones.
        var signInEndpoint = SignInEndpoint(signIn);
        // A sign-in configured as a page's address is that page, already on the surface with
        // the authentication checks: adding it again as an endpoint listed every one of those
        // checks twice, once under the route and once under the full address.
        if (signInEndpoint is not null
            && !endpoints.Concat(declared).Any(seen =>
                string.Equals(NormalizeTemplate(seen.UrlTemplate), NormalizeTemplate(signInEndpoint.UrlTemplate),
                    StringComparison.OrdinalIgnoreCase))
            && !pages.Any(page => string.Equals(page.Route.TrimEnd('/'), PathOf(signInEndpoint.UrlTemplate).TrimEnd('/'),
                    StringComparison.OrdinalIgnoreCase)))
        {
            items.Add(FromEndpoint(signInEndpoint));
        }
        else
        {
            signInEndpoint = null;
        }

        var implied = items.SelectMany(i => i.RelevantChecks).Distinct().OrderBy(c => c).ToList();
        var lastSeen = pages.Select(p => p.LastSeenAt)
            .Concat(endpoints.Select(e => e.LastSeenAt))
            .Concat(declared.Select(e => e.LastSeenAt))
            .DefaultIfEmpty()
            .Max();
        var extra = declared.Count + (signInEndpoint is null ? 0 : 1);

        var caveats = BuildCaveats(pages, endpoints, implied);

        return new SecurityAttackSurface(
            applicationId, items, pages.Count, endpoints.Count + extra,
            lastSeen == default ? null : lastSeen,
            caveats, implied,
            Summarise(items, pages.Count, endpoints.Count + extra, implied.Count, caveats.Count));
    }

    /// <summary>
    /// The endpoint a form declares it submits to, or null when it declares no write.
    ///
    /// A GET form is left out: it reads, and its page is already surface. A form with no
    /// action submits to the page it is on, which HTML says and this follows.
    /// </summary>
    /// <summary>A link discovery would not follow because its words say it changes
    /// something, as a surface endpoint.
    ///
    /// GET, because that is what a link is, and that verb is the whole point: the checks
    /// worth running here are the ones that ask whether a state change should have needed a
    /// POST, an anti-forgery token and a permission.</summary>
    private static EndpointInput? StateChangingEndpoint(StateChangingLinkInput link)
    {
        if (string.IsNullOrWhiteSpace(link.Url)) return null;
        if (!Uri.TryCreate(link.Url, UriKind.Absolute, out var absolute)) return null;
        if (absolute.Scheme != Uri.UriSchemeHttp && absolute.Scheme != Uri.UriSchemeHttps) return null;

        return new EndpointInput(
            Guid.Empty, "GET", absolute.GetLeftPart(UriPartial.Path), absolute.ToString(),
            // Found while signed in, which is the only way it was found at all.
            RequiresAuthentication: true,
            RequestContentType: null, RequestSampleJson: null, LastSeenAt: link.LastSeenAt);
    }

    /// <summary>The configured sign-in as a surface endpoint, or null when there is none or
    /// it is not an address this can reach.</summary>
    /// <summary>A link the crawl refused to follow, with where it was seen.</summary>
    public sealed record StateChangingLinkInput(string Url, DateTimeOffset LastSeenAt);

    private static EndpointInput? SignInEndpoint(SignInInput? signIn)
    {
        if (signIn is null || string.IsNullOrWhiteSpace(signIn.Endpoint)) return null;
        if (!Uri.TryCreate(signIn.Endpoint, UriKind.Absolute, out var absolute)) return null;
        if (absolute.Scheme != Uri.UriSchemeHttp && absolute.Scheme != Uri.UriSchemeHttps) return null;

        return new EndpointInput(
            Guid.Empty, "POST", absolute.GetLeftPart(UriPartial.Path), absolute.ToString(),
            // Not authenticated: signing in is what a caller does before they have a session,
            // and treating it as authenticated would imply the object-authorization shape on
            // an endpoint that owns no objects.
            RequiresAuthentication: false,
            RequestContentType: null, RequestSampleJson: null, LastSeenAt: signIn.LastSeenAt);
    }

    private static EndpointInput? DeclaredEndpoint(FormInput form)
    {
        if (!MutatingMethods.Contains(form.Method)) return null;

        var target = string.IsNullOrWhiteSpace(form.Action) ? form.PageUrl : form.Action!;
        // Only an http address is taken as absolute. On Linux "/payees" parses as
        // file:///payees, which every write check would then have been pointed at; a relative
        // action resolves against the page, as a browser resolves it (the same trap PathOf
        // guards against).
        if (!Uri.TryCreate(target, UriKind.Absolute, out var absolute)
            || (absolute.Scheme != Uri.UriSchemeHttp && absolute.Scheme != Uri.UriSchemeHttps))
        {
            if (!Uri.TryCreate(form.PageUrl, UriKind.Absolute, out var page)) return null;
            if (!Uri.TryCreate(page, target, out absolute)) return null;
        }

        // The body the form declares it submits, filled the way the form test designer fills
        // a valid submission. Null where a field the form requires has no value the engine
        // believes in: a guessed body would be refused, and a check cannot tell a refusal it
        // caused from one the application would have made anyway.
        var shape = FormRequestShape.Of(DiscoveredFormModel.FromJson(form.ModelJson));

        return new EndpointInput(
            form.Id,
            form.Method.ToUpperInvariant(),
            absolute.GetLeftPart(UriPartial.Path),
            absolute.ToString(),
            form.RequiresAuthentication,
            // A form posts its fields as a URL-encoded body unless it says otherwise.
            shape?.ContentType ?? "application/x-www-form-urlencoded",
            shape is null ? null : FormRequestShape.ToSampleJson(shape),
            form.LastSeenAt,
            // The screen this form lives on, which is the evidence a privilege check needs.
            //
            // `authz.vertical` could only ever ask whether a route's *name* looked
            // administrative, and said so in its own code: "the stronger version of this
            // check is the application's own interface — a control the privileged user is
            // shown and the lesser user is not is the application declaring the route
            // restricted." That page is exactly this one, so it is handed over instead of
            // being thrown away. A grade-override endpoint whose screen answers 200 to a
            // registrar and 403 to a lecturer is declared restricted by the application,
            // with no guessing from words in the path.
            WitnessUrl: form.PageUrl,
            RequestTokenField: shape?.TokenField,
            // Read from the fields the form declares rather than from the content type, which
            // is narrowed above for a reason that has nothing to do with uploads.
            AcceptsAFile: DeclaresAFileField(form),
            CarriesHiddenMoney: DeclaresHiddenMoney(form),
            TakesTypedAmount: DeclaresTypedAmount(form),
            CarriesOtherHiddenField: DeclaresOtherHiddenField(form),
            SubmissionPurpose: SubmissionPurposeOf(form));
    }

    private static readonly System.Text.RegularExpressions.Regex CodeName =
        new(@"otp|one.?time|verif\w*.?code|^code$|auth.?code|pin|2fa|mfa|totp|sms.?code", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
    private static readonly System.Text.RegularExpressions.Regex SignUpPath =
        new(@"sign-?up|register|registration|join|create-?account|enrol", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
    private static readonly System.Text.RegularExpressions.Regex ResetPath =
        new(@"forgot|reset|recover", System.Text.RegularExpressions.RegexOptions.IgnoreCase);

    /// <summary>
    /// What a form is for when each submission costs something. The same reading the engine
    /// makes off the markup (<c>submissionPurposeOf</c>), so the check is only offered where it
    /// will find the form it asks about.
    /// </summary>
    public static string? SubmissionPurposeOf(FormInput form)
    {
        var model = DiscoveredFormModel.FromJson(form.ModelJson);
        if (model is null || !string.Equals(form.Method, "post", StringComparison.OrdinalIgnoreCase)) return null;
        var visible = model.Fields.Where(f => !string.Equals(f.ControlType, "hidden", StringComparison.OrdinalIgnoreCase)).ToList();
        var passwords = visible.Count(f => string.Equals(f.ControlType, "password", StringComparison.OrdinalIgnoreCase));
        var emailish = visible.Any(f => string.Equals(f.ControlType, "email", StringComparison.OrdinalIgnoreCase)
            || System.Text.RegularExpressions.Regex.IsMatch(f.Key, "e-?mail|user", System.Text.RegularExpressions.RegexOptions.IgnoreCase));
        var where = $"{form.PageUrl} {form.Action}";
        if (passwords == 0 && visible.Any(f => CodeName.IsMatch(f.Key)
            && !System.Text.RegularExpressions.Regex.IsMatch(f.Key, "csrf|token", System.Text.RegularExpressions.RegexOptions.IgnoreCase))) return "one-time code";
        if (passwords >= 1 && emailish && SignUpPath.IsMatch(where)) return "sign-up";
        if (passwords == 0 && emailish && ResetPath.IsMatch(where)) return "password reset";
        return null;
    }

    private static readonly System.Text.RegularExpressions.Regex SensitiveDetailName =
        new(@"e-?mail|iban|sort.?code|account.?(number|no)\b|bank|routing|swift|bic|payout|phone|mobile", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
    private static readonly System.Text.RegularExpressions.Regex MoneyName =
        new("price|total|amount|cost|fee|discount|subtotal|charge|rate|premium", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
    private static readonly System.Text.RegularExpressions.Regex AmountName =
        new("amount|price|total|value|sum|payment", System.Text.RegularExpressions.RegexOptions.IgnoreCase);

    /// <summary>Whether the form sends a money figure in a hidden field.</summary>
    private static bool DeclaresHiddenMoney(FormInput form)
    {
        var model = DiscoveredFormModel.FromJson(form.ModelJson);
        return model is not null && model.HiddenFieldNames.Any(n => MoneyName.IsMatch(n));
    }

    /// <summary>Hidden fields with checks of their own or none worth asking. The same list as
    /// the engine's HIDDEN_NOT_ASKED, so a form is only offered the check when it would ask.</summary>
    private static readonly System.Text.RegularExpressions.Regex HiddenNotAsked =
        new("csrf|xsrf|token|nonce|authenticity|_method|viewstate|eventvalidation|requestverification|captcha|^utm_|redirect|return|^next$|callback|^step$|^stage$|^phase$", System.Text.RegularExpressions.RegexOptions.IgnoreCase);

    /// <summary>Whether the form sends a hidden field, or shows a read-only or disabled one, that
    /// the hidden-field check would ask about.</summary>
    private static bool DeclaresOtherHiddenField(FormInput form)
    {
        var model = DiscoveredFormModel.FromJson(form.ModelJson);
        if (model is null) return false;
        if (model.HiddenFieldNames.Any(n => !string.IsNullOrWhiteSpace(n) && !MoneyName.IsMatch(n) && !HiddenNotAsked.IsMatch(n))) return true;
        // FUN-032: a field drawn read-only or disabled is one a person cannot change either.
        return model.Fields.Any(f => (f.ReadOnly || f.Disabled) && !string.IsNullOrWhiteSpace(f.Name ?? f.Key) && !HiddenNotAsked.IsMatch(f.Name ?? f.Key));
    }

    /// <summary>Whether the form has an amount a person types.</summary>
    private static bool DeclaresTypedAmount(FormInput form)
    {
        var model = DiscoveredFormModel.FromJson(form.ModelJson);
        return model is not null && model.Fields.Any(f =>
            (string.Equals(f.ControlType, "text", StringComparison.OrdinalIgnoreCase)
             || string.Equals(f.ControlType, "number", StringComparison.OrdinalIgnoreCase))
            && AmountName.IsMatch(f.Key));
    }

    /// <summary>Whether the form declares a control that takes a file.</summary>
    private static bool DeclaresAFileField(FormInput form)
    {
        var model = DiscoveredFormModel.FromJson(form.ModelJson);
        return model is not null
            && model.Fields.Any(f =>
                string.Equals(f.ControlType, "file", StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>Where to point a check at this page: an address that serves it.</summary>
    private static string PageTarget(PageInput page, bool carriesQuery)
    {
        // A page the route alone cannot reach is named by the address it was served at.
        if (carriesQuery && !string.IsNullOrWhiteSpace(page.Url)) return page.Url!;
        if (!string.IsNullOrWhiteSpace(page.Route)) return page.Route;
        return page.NormalizedUrl;
    }

    private static bool HasFileName(PageInput page)
    {
        var address = page.Route ?? page.NormalizedUrl ?? "";
        if (Uri.TryCreate(address, UriKind.Absolute, out var parsed)) address = parsed.AbsolutePath;
        address = address.Split('?', '#')[0];
        var last = address[(address.LastIndexOf('/') + 1)..];
        return System.Text.RegularExpressions.Regex.IsMatch(last, @"^[^.{}]+\.[A-Za-z0-9]{1,6}$");
    }

    private static string NormalizeTemplate(string template)
        => Uri.TryCreate(template, UriKind.Absolute, out var parsed)
            ? parsed.GetLeftPart(UriPartial.Path).TrimEnd('/')
            : template.TrimEnd('/');

    // -----------------------------------------------------------------------

    private static SecuritySurfaceItem FromPage(PageInput page)
    {
        var inputs = page.Elements.Where(IsInput).ToList();
        var files = page.Elements.Any(e => e.Kind == ElementKind.FileInput
            || string.Equals(e.Type, "file", StringComparison.OrdinalIgnoreCase));
        // A page's own query string is part of its input surface.
        //
        // This read only the page's form elements, and declared CarriesUrlParameter false
        // for every page. So a search results page at /shipments?q=... was described as a
        // page that takes no URL parameter, the reflected-XSS check was only ever pointed
        // at API endpoints carrying a {v} placeholder, and a search term written into the
        // results unescaped — among the commonest vulnerabilities there is — was invisible
        // to the scan by construction.
        var queryParameters = QueryParametersOf(page.NormalizedUrl);
        var parameters = inputs.Select(e => e.Name ?? e.Label ?? e.Type ?? "unnamed")
            .Concat(queryParameters)
            .Where(n => !string.IsNullOrWhiteSpace(n)).Distinct().ToList();

        var checks = new SortedSet<string>
        {
            // Every page a browser can reach carries headers and, usually, a cookie.
            SecurityChecks.SecurityHeaders,
            SecurityChecks.Cookies,
            SecurityChecks.SensitiveData,
            // Every page may take personal data in its query string or declare a form that
            // will put it there. Implying this only where a query parameter was already
            // discovered would miss the form nobody has used yet, which is the whole point of
            // reading the markup rather than waiting for a request.
            SecurityChecks.PersonalDataInUrl,
            // And every page can read the fragment it was opened with. DOM XSS takes its
            // source from location.hash, location.search, document.referrer or window.name —
            // none of which is a form input — so implying it only where a form was found
            // missed exactly the pages this check exists for: the ones whose only input
            // arrives through the URL.
            SecurityChecks.DomXss,
            // And every page is built by code that may take its own address from a forwarded
            // header: a redirect to the sign-in screen, a canonical link, a reset link. Two
            // requests, one with the header forged.
            SecurityChecks.HostHeaderInjection,
            // And every response may name the software behind it. Read off the headers the page
            // already sends; nothing is probed.
            SecurityChecks.VersionDisclosure,
            // And every page may load code from another site. Read off the markup it already
            // serves; the third-party file itself is never fetched.
            SecurityChecks.SubresourceIntegrity,
            // And every page's scripts against the approved inventory, when the operator keeps one;
            // a strongly obfuscated script is reported either way. Each script fetched once per scan.
            SecurityChecks.ScriptInventory,
            // And the same scripts read the way a tester reads them: what was left in, what they
            // name, what they listen to. Privileged routes they name are asked once each.
            SecurityChecks.ScriptReview,
            // And the documents and photos the page links to on its own site, for their metadata.
            SecurityChecks.DocumentMetadata,
            // And any page may carry a password form — sign-in, change-password, re-enter to
            // confirm — that submits it unencrypted. Read off the markup.
            SecurityChecks.CleartextCredentials,
            // And every page's own scripts may declare a source map that carries the original
            // source. Follows what each script declares; a map holding no source is not reported.
            SecurityChecks.SourceMaps,
            // And every page loads client libraries, which may be releases with published
            // advisories. Read from the address or banner; nothing is guessed.
            SecurityChecks.VulnerableLibraries,
            // And what the page hands the browser to send back may be a serialised object, and
            // the storage it links to may list its contents to anyone.
            SecurityChecks.SerialisedObjects,
            SecurityChecks.StorageListing
        };

        // A page served under a file name may have a copy of itself beside it — an editor's `~`, a
        // deploy's `.bak` — that the server sends as text. A route with no file name has no copy
        // name to guess, so it is not asked.
        if (HasFileName(page)) checks.Add(SecurityChecks.BackupFiles);

        var reasons = new List<string> { "a page discovery reached" };

        if (inputs.Count > 0)
        {
            // Reflected, not stored.
            //
            // A reflected value comes back in the response to the request that carried it, so a
            // page with an input is exactly the right surface for it. A *stored* value is written
            // somewhere and rendered somewhere else, and a page is the somewhere else — this
            // assignment made the check POST its marker to the page's own address. On the demo
            // bank that is `/payments`, `/statements`, `/transactions`, `/profile` and `/login`,
            // every one answering 404 to the write, every run. The write address is the form's
            // `action`, which reaches the surface as a declared endpoint and carries the page as
            // its witness.
            checks.Add(SecurityChecks.ReflectedXss);
            reasons.Add($"{Say.Count(inputs.Count, "input element")}");
        }
        if (queryParameters.Count > 0)
        {
            // A value that arrives in the URL is reflected back by whatever renders the
            // page, with no form involved at all.
            checks.Add(SecurityChecks.ReflectedXss);
            checks.Add(SecurityChecks.SqlInjection);
            // The same parameter sent twice and double-encoded, beside a plain-value control.
            checks.Add(SecurityChecks.ParameterPollution);
            if (queryParameters.Any(NamesAFile)) checks.Add(SecurityChecks.PathTraversal);
            reasons.Add($"the {Say.Word(queryParameters.Count, "query parameter", "query parameters")} {string.Join(", ", queryParameters)}");
        }
        if (files)
        {
            checks.Add(SecurityChecks.UploadRestrictions);
            reasons.Add("a file input");
        }
        // A listing rendered on the server is where most business software pages its records,
        // so whether the caller can raise the page size is asked of it as of a JSON collection.
        if (page.Kind == PageKind.List && !IsAuthenticationish(page.Route))
        {
            checks.Add(SecurityChecks.PageSizeLimit);
            reasons.Add("a listing");
        }
        if (IsAuthenticationish(page.Route) || page.Kind == PageKind.Login)
        {
            checks.Add(SecurityChecks.UserEnumeration);
            checks.Add(SecurityChecks.AccountLockout);
            // One wrong attempt, to see whether the page writes the typed password back.
            checks.Add(SecurityChecks.PasswordEcho);
            checks.Add(SecurityChecks.SessionInvalidation);
            checks.Add(SecurityChecks.SessionLifetime);
            checks.Add(SecurityChecks.SessionFixation);
            checks.Add(SecurityChecks.SessionPredictable);
            // Read in a browser after signing in through this page: what the application keeps
            // where every script can read it. A page, because it needs the form a person uses.
            checks.Add(SecurityChecks.BrowserStorage);
            checks.Add(SecurityChecks.DefaultCredentials);
            // The reset checks were offered to authentication-ish *endpoints* and not to
            // authentication-ish pages, which is the wrong half: a reset flow reached from a
            // "Forgotten your password?" link is a page with a form far more often than it is
            // a JSON endpoint. On a registry whose reset lives at `POST /account/reset`,
            // neither reset check was ever assigned to it.
            checks.Add(SecurityChecks.ResetTokenReuse);
            checks.Add(SecurityChecks.ResetTokenPredictable);
            checks.Add(SecurityChecks.ResetEnumeration);
            reasons.Add("it looks like authentication");
        }
        if (page.RequiresAuthentication)
        {
            checks.Add(SecurityChecks.MissingAuthorization);
            // The refusal a signed-out request meets is only as good as the spelling it was
            // written for: /ADMIN and //admin are the same page to many routers.
            checks.Add(SecurityChecks.PathVariants);
            // A page built for one account is the page a shared cache must not keep.
            checks.Add(SecurityChecks.CacheablePrivatePage);
            // And the page the session is used on is where an application that rewrites URLs
            // writes it into the links.
            checks.Add(SecurityChecks.SessionInUrl);
            // A password field on a page only an account reaches is a change-password form
            // far more often than anything else, and that form should ask for the old one.
            if (page.Elements.Any(e => e.Kind == ElementKind.PasswordInput
                    || string.Equals(e.Type, "password", StringComparison.OrdinalIgnoreCase)))
            {
                checks.Add(SecurityChecks.PasswordChangeWithoutCurrent);
                // And whether changing it there ends the account's other sessions. Destructive:
                // the scope decides whether it is sent, and the password is put back after.
                checks.Add(SecurityChecks.SessionsAfterPasswordChange);
                // And whether the same form lets the account choose a password every guessing
                // list starts with. Destructive too, and put back the same way.
                checks.Add(SecurityChecks.CommonPasswordAccepted);
            }
            // An email, phone or bank field on a page only an account reaches is usually the
            // account's own details, which should not change without the password.
            if (page.Elements.Any(e => SensitiveDetailName.IsMatch($"{e.Name} {e.Label}")))
            {
                checks.Add(SecurityChecks.SensitiveChangeWithoutPassword);
            }
            reasons.Add("it needs a session");
        }
        else
        {
            // Said rather than left silent, for the same reason as the endpoint branch below:
            // a reader looking at a public page and wondering why it was not asked for
            // missing authorization should find the answer here. Discovery establishes this
            // by asking the application — one request carrying no credentials per mapped
            // address — rather than assuming every page in an authenticated crawl is behind
            // the session, which is what it used to do.
            reasons.Add("it answered a caller with no session, so being public is an "
                + "observation rather than a finding");
        }

        // A page that takes an identifier gets the same question an endpoint does.
        //
        // The reasoning two hundred lines below, where this check is added for endpoints, is
        // not about endpoints: "an endpoint that takes an identifier will be given one it
        // cannot parse, by a client with a bug long before anyone malicious tries. Whether it
        // refuses cleanly or answers with a stack trace is the cheapest question in security
        // testing." All of that is true of `/students/stu-1001`.
        //
        // It was never asked of a page, because a page's target is its literal route and the
        // check required a `{id}` template. Measured on a registry that answers a malformed
        // student id with a stack trace naming its source files: the page was mapped, the
        // check existed, and the two never met. The engine now derives the template from the
        // literal route; this decides the page is worth offering it.
        if (TakesAnIdentifier(page.Route) || HasPlaceholder(page.NormalizedUrl))
        {
            checks.Add(SecurityChecks.ErrorDisclosure);
            reasons.Add("its address carries an identifier that can be made unparseable");

            // An authenticated page that takes an object id is the BOLA shape, in HTML.
            //
            // The endpoint branch below says it in as many words — "an authenticated endpoint
            // that takes an object id is the BOLA shape, and BOLA is the highest-priority
            // capability in the brief" — and nothing in that sentence is about JSON. It was
            // asked only of observed API calls, so an application that serves its records as
            // pages got no object-level authorization testing at all, which is the same
            // one-function-away shape as the error-disclosure check immediately above.
            //
            // Measured on a retail banking target: five identities with declared resources,
            // four authenticated account pages each carrying an account id, a planted defect
            // serving any customer's account to any signed-in customer, and `authz.bola` not
            // in the configured set for that scan. Three of its thirty-four planted defects
            // are object-level authorization.
            if (page.RequiresAuthentication)
            {
                checks.Add(SecurityChecks.Bola);
                reasons.Add("it is behind a session and its address names one record, which is "
                    + "the object-level authorization question");
            }
        }

        return new SecuritySurfaceItem(
            SecuritySurfaceKind.Page, page.Id,
            PageTarget(page, queryParameters.Count > 0),
            HttpMethod: "GET",
            RequiresAuthentication: page.RequiresAuthentication,
            ChangesState: false,
            AcceptsInput: inputs.Count > 0,
            AcceptsFileUpload: files,
            CarriesObjectIdentifier: HasPlaceholder(page.NormalizedUrl),
            CarriesUrlParameter: queryParameters.Count > 0,
            Parameters: parameters,
            RelevantChecks: checks.ToList(),
            Why: string.Join("; ", reasons),
            ReachedAs: string.IsNullOrWhiteSpace(page.ReachedAs) ? null : page.ReachedAs);
    }

    /// <summary>The query parameter names a discovered URL carries, if any.
    ///
    /// Read from the URL discovery recorded rather than inferred: a page reached as
    /// <c>/shipments?q=exception&amp;status=open</c> takes two values through its address,
    /// and those are as injectable as any form field.</summary>
    private static List<string> QueryParametersOf(string? normalizedUrl)
    {
        if (string.IsNullOrWhiteSpace(normalizedUrl)) return new List<string>();

        var question = normalizedUrl.IndexOf('?');
        if (question < 0 || question == normalizedUrl.Length - 1) return new List<string>();

        var names = new List<string>();
        foreach (var pair in normalizedUrl[(question + 1)..].Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var name = pair.Split('=', 2)[0].Trim();
            // A placeholder discovery substituted is a parameter name too, but an empty or
            // absurd one is not worth sending payloads at.
            if (name.Length is > 0 and <= 64 && !names.Contains(name, StringComparer.Ordinal))
                names.Add(name);
        }
        return names;
    }

    private static SecuritySurfaceItem FromEndpoint(EndpointInput endpoint)
    {
        var method = endpoint.Method.ToUpperInvariant();
        var mutates = MutatingMethods.Contains(method);
        var takesBody = BodyBindingMethods.Contains(method);
        var identifier = HasPlaceholder(endpoint.UrlTemplate);
        // A literal reference is a reference. An address the application linked to, such as a
        // statement download at /api/statements/stm-2001-11/download, is recorded literally
        // because there was only ever one of it; the page branch learned this (defect 124) and
        // this one had not, so a download any customer could fetch by reference was offered
        // only the vertical-escalation question and never the object-level one.
        var literalIdentifier = !identifier && TakesAnIdentifier(PathOf(endpoint.UrlTemplate));
        var query = QueryParameters(endpoint.SampleUrl);
        var bodyFields = BodyFields(endpoint.RequestSampleJson);
        var parameters = query.Concat(bodyFields).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        var redirectish = parameters.Any(p => RedirectishNames.Contains(p.ToLowerInvariant()));
        var multipart = endpoint.RequestContentType?.Contains("multipart", StringComparison.OrdinalIgnoreCase) == true;

        var checks = new SortedSet<string> { SecurityChecks.SensitiveData, SecurityChecks.Cors };
        var reasons = new List<string> { $"an API call discovery observed ({method})" };

        // An endpoint that takes an identifier will be given one it cannot parse, by a
        // client with a bug long before anyone malicious tries. Whether it refuses cleanly
        // or answers with a stack trace is the cheapest question in security testing, and
        // it does not depend on having a session: an anonymous caller can ask it too.
        if (identifier || literalIdentifier)
        {
            checks.Add(SecurityChecks.ErrorDisclosure);
            reasons.Add("it takes an identifier that can be made unparseable");
        }

        // A collection read: whether the caller can raise its page size past the default.
        if (method == "GET" && !identifier && !literalIdentifier && !IsAuthenticationish(PathOf(endpoint.UrlTemplate)))
        {
            checks.Add(SecurityChecks.PageSizeLimit);
        }

        if (endpoint.RequiresAuthentication)
        {
            checks.Add(SecurityChecks.MissingAuthorization);
            checks.Add(SecurityChecks.TokenVerification);
            checks.Add(SecurityChecks.ExcessiveData);
            reasons.Add("it needs a session");

            if (identifier)
            {
                // An authenticated endpoint that takes an object id is the BOLA shape, and
                // BOLA is the highest-priority capability in the brief.
                checks.Add(SecurityChecks.Bola);
                reasons.Add("it takes an object identifier");
            }
            else
            {
                // An authenticated collection is where a lesser role reaching a privileged
                // route shows up.
                checks.Add(SecurityChecks.VerticalEscalation);

                // And a literal reference is asked the object-level question as well, keeping
                // the vertical one it always had. Only for a read: the comparison requests the
                // address as two identities, and an address that changes something is asked
                // nothing twice.
                if (literalIdentifier && SafeVerb(method) && !ReadsAsMutating(endpoint.UrlTemplate))
                {
                    checks.Add(SecurityChecks.Bola);
                    reasons.Add("its address carries a record's reference");
                }
                // A literal address that edits the record it names is asked whether a stranger
                // can change it. Discovery records a profile save as PATCH /api/students/stu-1001,
                // literally, because the form only ever sent it for one record; the safe-verb
                // condition above kept that write from the object-level question altogether.
                else if (literalIdentifier && (string.Equals(method, "PUT", StringComparison.OrdinalIgnoreCase)
                                               || string.Equals(method, "PATCH", StringComparison.OrdinalIgnoreCase)))
                {
                    checks.Add(SecurityChecks.Bola);
                    reasons.Add("it edits the record its address names");
                }
            }
        }
        else
        {
            // No missing-authorization check here, and the reason is what the flag now means.
            //
            // The thinking used to be that an address answering without a session is exactly
            // what missing authorization looks like from outside, so it was worth asking.
            // But `authz.missing` does not ask a question; it publishes "Protected data is
            // served to an unauthenticated caller", a CWE-862 claim that the data is
            // protected. Nothing on this branch establishes that. The branch is reached
            // precisely because the address was observed answering a caller with no
            // credentials, which is the evidence for the opposite conclusion.
            //
            // Measured on a university registry whose password-reset page is public by
            // design: a page whose whole purpose is to be reachable by somebody who cannot
            // sign in was reported as leaking protected data, twice — once as a page and
            // once as the endpoint its own form declares. A tool that reports a public
            // sign-up page as a critical is not used twice.
            //
            // So the check is assigned only where its claim can hold: an address observed to
            // need a session that nonetheless answers an anonymous caller with data. That is
            // missing authorization, and the branch above is where it is asked.
            reasons.Add("it answered a caller with no session, so being public is an "
                + "observation rather than a finding");
        }

        if (mutates)
        {
            checks.Add(SecurityChecks.CsrfToken);
            checks.Add(SecurityChecks.OriginValidation);
            checks.Add(SecurityChecks.ReadOnlyWrite);
            // A privileged *function* is a write, not a read. This check was offered only to
            // authenticated collections that take no identifier — the read shape — so the one
            // place broken function-level authorization actually lives was never asked. A
            // grade-override endpoint offered in the interface to a registrar alone, and
            // accepted from a lecturer, is the defect in its textbook form and nothing
            // pointed at it.
            checks.Add(SecurityChecks.VerticalEscalation);
            reasons.Add("it changes state");
        }
        if (takesBody)
        {
            checks.Add(SecurityChecks.InputValidation);
            checks.Add(SecurityChecks.MassAssignment);
            // One 12 MB body after an ordinary one. Destructive, so the scope decides whether it is sent.
            checks.Add(SecurityChecks.PayloadLimit);
            // Read off the form's own declaration: a hidden price the server should decide, and an
            // amount whose pence should survive. Both submit the form through its page.
            if (endpoint.CarriesHiddenMoney) checks.Add(SecurityChecks.ClientDecidedPrice);
            if (endpoint.TakesTypedAmount) checks.Add(SecurityChecks.DecimalsKept);
            if (endpoint.CarriesOtherHiddenField) checks.Add(SecurityChecks.HiddenFieldTrusted);
            // Twelve submissions with distinct values, looking for any sign of a limit.
            if (endpoint.SubmissionPurpose is not null) checks.Add(SecurityChecks.FormSubmissionRate);
            checks.Add(SecurityChecks.NoSqlInjection);
            checks.Add(SecurityChecks.StoredXss);
            // A value written here may come back out in a CSV export. The check finds the
            // exports itself on the screens it reads, and says so when there are none.
            checks.Add(SecurityChecks.CsvInjection);
            // A JSON body may be merged into an object without refusing __proto__. Only a JSON
            // request: a form's urlencoded body cannot carry a nested key. Destructive, so the
            // scope decides whether it runs.
            if (endpoint.RequestContentType?.Contains("json", StringComparison.OrdinalIgnoreCase) == true)
            {
                checks.Add(SecurityChecks.PrototypePollution);
                // And the same JSON body under another label, which a form on another site can
                // send. Destructive for the same reason.
                checks.Add(SecurityChecks.ContentTypeConfusion);
            }
            // A body may be parsed as XML whatever the form or sample sent: many frameworks
            // choose the parser from the Content-Type the caller sets.
            checks.Add(SecurityChecks.XmlEntityExpansion);
        }
        // A record replaced or edited by this address may carry an ETag; a write with a stale one
        // must be refused. Destructive, and it writes the original value back.
        if (string.Equals(method, "PUT", StringComparison.OrdinalIgnoreCase) || string.Equals(method, "PATCH", StringComparison.OrdinalIgnoreCase))
            checks.Add(SecurityChecks.StaleWrite);
        if (string.Equals(method, "DELETE", StringComparison.OrdinalIgnoreCase))
        {
            checks.Add(SecurityChecks.UnsafeMethod);
            reasons.Add("it is a destructive verb");
        }
        if (query.Count > 0)
        {
            checks.Add(SecurityChecks.ReflectedXss);
            checks.Add(SecurityChecks.SqlInjection);
            checks.Add(SecurityChecks.CommandInjection);
            checks.Add(SecurityChecks.LdapXpathInjection);
            checks.Add(SecurityChecks.TemplateInjection);
            checks.Add(SecurityChecks.ParameterPollution);
            if (query.Any(NamesAFile)) checks.Add(SecurityChecks.PathTraversal);
            checks.Add(SecurityChecks.RateLimit);
            reasons.Add($"{Say.Count(query.Count, "query parameter")}");
        }
        if (redirectish)
        {
            checks.Add(SecurityChecks.OpenRedirect);
            // The value that becomes a Location header is the one a line break can split.
            checks.Add(SecurityChecks.HeaderInjection);
            checks.Add(SecurityChecks.Ssrf);
            reasons.Add("a parameter names a destination");
        }
        if (multipart || endpoint.AcceptsAFile)
        {
            checks.Add(SecurityChecks.UploadRestrictions);
            // A form declaring a file field: its page is read for the form and four inert files
            // are posted through it as a person would, multipart and with its token.
            if (endpoint.AcceptsAFile) checks.Add(SecurityChecks.ActiveContentUpload);
            reasons.Add("it accepts a file");
        }
        // A GET whose own address says it does something: /approve, /cancel, /revoke.
        //
        // The name is what selects it for probing, and nothing more. The finding the check
        // raises comes from reading a witness page before and after the request, so a link
        // called /approve that approves nothing produces no finding, and one called /view
        // that quietly writes is missed here rather than misreported. Selecting by name and
        // concluding by observation is the same division the crawler already uses.
        if (SafeVerb(method) && ReadsAsMutating(endpoint.UrlTemplate))
        {
            checks.Add(SecurityChecks.StateChangeBySafeVerb);

            // Said on the item, not only in the reasons, because the worker floors the risk of
            // every probe against an address that changes state and reads that flag to decide.
            // Derived from the verb alone it is false here — a GET — which is exactly the
            // wrong answer for an address whose own words say otherwise.
            mutates = true;

            // And the repeated probe comes off, for the reason it comes off a link discovery
            // reported: fifteen requests to establish that no threshold exists below that
            // number is a fair probe against a read and fifteen real approvals against this.
            //
            // This was withdrawn on the other path and not on this one, which would have left
            // a GET /shipments/{id}/cancel recognised by its name alone still carrying it.
            // Two paths reach the same conclusion about an address and both have to act on it.
            checks.Remove(SecurityChecks.RateLimit);

            reasons.Add("its address says it changes something, which a GET should not");
        }

        if (IsAuthenticationish(endpoint.UrlTemplate))
        {
            checks.Add(SecurityChecks.UserEnumeration);
            checks.Add(SecurityChecks.AccountLockout);
            // One wrong attempt, to see whether the page writes the typed password back.
            checks.Add(SecurityChecks.PasswordEcho);
            checks.Add(SecurityChecks.SessionInvalidation);
            checks.Add(SecurityChecks.SessionLifetime);
            checks.Add(SecurityChecks.SessionFixation);
            checks.Add(SecurityChecks.SessionPredictable);
            checks.Add(SecurityChecks.DefaultCredentials);
            checks.Add(SecurityChecks.ResetTokenReuse);
            checks.Add(SecurityChecks.ResetTokenPredictable);
            checks.Add(SecurityChecks.ResetEnumeration);
            reasons.Add("it looks like authentication");
        }

        return new SecuritySurfaceItem(
            SecuritySurfaceKind.Endpoint, endpoint.Id, endpoint.UrlTemplate, method,
            endpoint.RequiresAuthentication, mutates,
            AcceptsInput: parameters.Count > 0,
            AcceptsFileUpload: multipart,
            CarriesObjectIdentifier: identifier,
            CarriesUrlParameter: redirectish,
            Parameters: parameters,
            RelevantChecks: checks.ToList(),
            Why: string.Join("; ", reasons),
            WitnessIdentifier: endpoint.WitnessUrl,
            SampleIdentifier: string.IsNullOrWhiteSpace(endpoint.SampleUrl) ? null : endpoint.SampleUrl,
            RequestContentType: endpoint.RequestContentType,
            RequestSampleJson: endpoint.RequestSampleJson,
            RequestTokenField: endpoint.RequestTokenField,
            DeclaredRestrictedControl: endpoint.DeclaredRestrictedControl);
    }

    /// <summary>Records on a surface item what discovery observed about it: that the
    /// application's own words say this address does something, and that a safe verb reaches
    /// it. The check added is the one that issues the request and establishes, from a witness
    /// page read before and after, whether anything actually changed.
    ///
    /// <c>api.unsafe-method</c> reads as the right check and is not: it creates an object and
    /// then tries to DELETE it, so pointing it at an approve link would probe something else
    /// and report confidently about it.</summary>
    private static SecuritySurfaceItem ChangesStateByASafeVerb(SecuritySurfaceItem item) => item with
    {
        RelevantChecks = item.RelevantChecks.Append(SecurityChecks.StateChangeBySafeVerb)
            // And the repeated probe is withdrawn. `api.rate-limit` sends fifteen requests to
            // establish that no threshold exists below that number, which is a fair probe
            // against a read and fifteen real approvals against this. It is withdrawn here
            // rather than left to the scope guard because the honest reason is specific: the
            // product will not perform an action fifteen times to find out whether it is
            // throttled, and saying so is better coverage than a finding bought that way.
            //
            // Measured, and this matters: before the address a check issues was resolved
            // properly, this check was hitting /approve.asp with the query stripped, getting
            // 404 fifteen times, and reporting "never rate limited" about a page that does
            // not exist. Giving every check the working address is what turned a meaningless
            // finding into a destructive one, so the two changes belong together.
            .Where(c => c != SecurityChecks.RateLimit)
            .Distinct(StringComparer.Ordinal).OrderBy(c => c, StringComparer.Ordinal).ToList(),
        // Said plainly, because a reader seeing an authorization check against a
        // plain-looking GET deserves to know why it is being probed at all.
        ChangesState = true,
        Why = item.Why.Contains("changes something", StringComparison.OrdinalIgnoreCase)
            ? item.Why
            : $"{item.Why}; and its own words say it changes something, which discovery "
              + "would not follow"
    };

    /// <summary>A verb the HTTP specification says has no side effects, and which therefore
    /// needs no anti-forgery token, survives in history and is followed by prefetchers.</summary>
    private static bool SafeVerb(string method)
        => string.Equals(method, "GET", StringComparison.OrdinalIgnoreCase)
        || string.Equals(method, "HEAD", StringComparison.OrdinalIgnoreCase);

    /// <summary>Words an address uses when it does something rather than shows something.
    /// Deliberately verbs, not nouns: a page at /approvals lists them, a link at /approve
    /// performs one.</summary>
    private static readonly string[] MutatingWords =
    {
        "approve", "reject", "revoke", "cancel", "delete", "remove", "destroy", "archive",
        "activate", "deactivate", "disable", "enable", "suspend", "publish", "unpublish",
        "confirm", "accept", "decline", "submit", "send", "reset", "clear", "purge",
        "assign", "unassign", "close", "reopen", "complete", "void", "refund", "promote"
    };

    /// <summary>Whether a path segment reads as an instruction. Matched on whole segments so
    /// that /send does and /sender does not, and never on the query, where a value the caller
    /// chose would otherwise decide what gets probed.</summary>
    private static bool ReadsAsMutating(string urlTemplate)
    {
        var path = urlTemplate;
        var query = path.IndexOf('?');
        if (query >= 0) path = path[..query];

        foreach (var raw in path.Split('/', StringSplitOptions.RemoveEmptyEntries))
        {
            // /approve.asp and /cancel-order both count; the extension and the separators
            // are not part of the word.
            foreach (var word in raw.Split(new[] { '.', '-', '_' }, StringSplitOptions.RemoveEmptyEntries))
            {
                if (MutatingWords.Contains(word, StringComparer.OrdinalIgnoreCase)) return true;
            }
        }

        return false;
    }

    // -----------------------------------------------------------------------

    /// <summary>
    /// What this surface does not cover.
    /// </summary>
    /// <remarks>
    /// Always non-empty. The first caveat is unconditional, because the most misleading thing
    /// this type could do is present the part of an application discovery walked as the
    /// application. A reader who takes the list of items as complete will treat everywhere
    /// else as safe, and nothing here has looked at anywhere else.
    /// </remarks>
    private static List<string> BuildCaveats(
        IReadOnlyCollection<PageInput> pages,
        IReadOnlyCollection<EndpointInput> endpoints,
        IReadOnlyCollection<string> implied)
    {
        var caveats = new List<string>
        {
            "This is what discovery walked, not the application. Anything a crawl did not reach "
            + "is absent from this surface and is untested rather than safe."
        };

        if (pages.Count == 0 && endpoints.Count == 0)
        {
            caveats.Add("The knowledge graph is empty. Run discovery before reading anything into "
                      + "this surface.");
            return caveats;
        }
        if (endpoints.Count == 0)
        {
            caveats.Add("No API calls were observed. Either the application makes none, or discovery "
                      + "did not exercise the journeys that do — and those are very different.");
        }
        if (pages.All(p => !p.RequiresAuthentication) && endpoints.All(e => !e.RequiresAuthentication))
        {
            caveats.Add("Nothing in the graph required a session, so no authenticated surface was "
                      + "discovered. If the application has one, discovery did not sign in.");
        }
        if (!implied.Contains(SecurityChecks.UserEnumeration))
        {
            caveats.Add("No authentication surface was recognised, so the authentication and session "
                      + "checks are not implied by anything here.");
        }
        if (implied.Contains(SecurityChecks.DomXss))
        {
            caveats.Add("DOM-based XSS is decided in a browser rather than from a response, so it "
                      + "executes only where a scan has one. A scan that could not start a browser "
                      + "reports it untested rather than clean.");
        }

        return caveats;
    }

    private static string Summarise(
        IReadOnlyCollection<SecuritySurfaceItem> items,
        int pages, int endpoints, int checks, int caveats)
    {
        if (items.Count == 0)
        {
            return "Nothing has been discovered for this application, so there is no attack surface "
                 + "to describe. That is a statement about discovery, not about the application.";
        }

        var authenticated = items.Count(i => i.RequiresAuthentication);
        var mutating = items.Count(i => i.ChangesState);
        var withInput = items.Count(i => i.AcceptsInput);

        return $"{Say.Count(items.Count, "item")} from {Say.Count(pages, "page")} and {Say.Count(endpoints, "endpoint")}: "
             + $"{authenticated} behind a session, {mutating} that change state, {withInput} that take "
             + $"input. Together they imply {Say.Count(checks, "security check")}. {Say.Count(caveats, "caveat")} apply, and "
             + "the first of them is that this describes what discovery walked rather than the "
             + "application.";
    }

    // -----------------------------------------------------------------------

    private static bool IsInput(ElementInput element) => element.Kind is
        ElementKind.TextInput or ElementKind.PasswordInput or ElementKind.NumberInput
        or ElementKind.DateInput or ElementKind.TextArea or ElementKind.Select
        or ElementKind.FileInput or ElementKind.Checkbox or ElementKind.Radio;

    private static bool HasPlaceholder(string? template)
        => template?.Contains('{') == true && template.Contains('}');

    /// <summary>Whether a literal route carries a record identifier in a path segment.
    ///
    /// The same rule the engine uses to derive a template from a literal path, and
    /// deliberately as narrow: a segment counts only where it could not plausibly be a word
    /// somebody chose for a route. `stu-1001`, `4821` and a uuid do; `about`, `settings` and
    /// a version marker like `v1` do not, which is why the mixed case needs two digits rather
    /// than one.
    ///
    /// Being wrong costs a probe against an address that was never parameterised, which
    /// answers 404 and discloses nothing. Being wrong the other way costs the finding.</summary>
    private static bool TakesAnIdentifier(string? route)
    {
        if (string.IsNullOrWhiteSpace(route)) return false;
        var segments = route.Split('?')[0].Split('/');
        if (segments.Length < 3) return false;

        for (var index = 1; index < segments.Length; index++)
        {
            var segment = segments[index];
            if (segment.Length == 0) continue;
            if (IdentifierSegment.IsMatch(segment)) return true;
        }
        return false;
    }

    private static readonly Regex IdentifierSegment = new(
        @"^(\d+|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
        + @"|[0-9a-fA-F]{16,}|[A-Za-z]{1,6}(?:[-_]\d+)+|[A-Za-z]{0,4}\d{2,}[A-Za-z0-9]*)$",
        RegexOptions.Compiled);

    /// <summary>
    /// Whether an address's own path says it signs in, resets a password or holds a session.
    ///
    /// Matched as whole words of the path, never of the query string, and never on a sign-out.
    /// It was a substring match, so IdentitySense's <c>getsessionimages/{guid}</c> and a report
    /// filtered by <c>?include_session_id=</c> read as sessions and <c>auth/logout</c> as a
    /// sign-in, and each was offered lockout, enumeration and password-reset probes that could
    /// only abstain — thirty lines of a report saying nothing.
    /// </summary>
    internal static bool IsAuthenticationish(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return false;
        var words = PathWords(PathOf(value));
        if (words.Overlaps(SignOutWords)) return false;
        return words.Overlaps(Authenticationish) || words.Overlaps(AuthenticationishCompounds);
    }

    private static readonly string[] SignOutWords = { "logout", "signout", "logoff", "sign-out", "log-out" };
    private static readonly string[] AuthenticationishCompounds =
        { "authenticate", "authentication", "logon", "signon", "oauth", "sso", "passwordreset", "resetpassword",
          "forgotpassword", "changepassword", "twofactor", "2fa" };

    /// <summary>The path of an address or template, without scheme, host or query.</summary>
    private static string PathOf(string value)
    {
        // Only an http address is read as one: on Linux "/api/x?y" parses as an absolute file
        // URI whose path swallows the query, escaped, so the query's words were read as path.
        var path = Uri.TryCreate(value, UriKind.Absolute, out var absolute)
                   && (absolute.Scheme == Uri.UriSchemeHttp || absolute.Scheme == Uri.UriSchemeHttps)
            ? absolute.AbsolutePath
            : value;
        var query = path.IndexOfAny(new[] { '?', '#' });
        return query < 0 ? path : path[..query];
    }

    /// <summary>"/api/auth/sign-in.aspx" gives auth, sign-in, sign, in; "/forgotPassword" gives
    /// forgotpassword, forgot, password.</summary>
    private static HashSet<string> PathWords(string path)
    {
        var words = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var raw in path.Split('/', StringSplitOptions.RemoveEmptyEntries))
        {
            var segment = Regex.Replace(raw, @"\.(aspx?|php|jsp|html?|do|action)$", "", RegexOptions.IgnoreCase);
            words.Add(segment.ToLowerInvariant());
            words.Add(segment.Replace("-", "").Replace("_", "").ToLowerInvariant());
            foreach (var part in Regex.Split(Regex.Replace(segment, "([a-z0-9])([A-Z])", "$1 $2"), @"[\s\-_.]+"))
                if (part.Length > 0) words.Add(part.ToLowerInvariant());
        }
        return words;
    }

    private static List<string> QueryParameters(string? sampleUrl)
    {
        if (string.IsNullOrWhiteSpace(sampleUrl)) return new List<string>();
        var index = sampleUrl.IndexOf('?');
        if (index < 0 || index == sampleUrl.Length - 1) return new List<string>();

        return sampleUrl[(index + 1)..]
            .Split('&', StringSplitOptions.RemoveEmptyEntries)
            .Select(pair => pair.Split('=')[0])
            .Where(name => !string.IsNullOrWhiteSpace(name))
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
    }

    /// <summary>
    /// Top-level field names from a captured request body.
    /// </summary>
    /// <remarks>
    /// Names only, never values. The sample is already masked at capture, and reading values
    /// here would put them in a second place that has to be masked correctly — one is enough.
    /// </remarks>
    private static List<string> BodyFields(string? requestSampleJson)
    {
        if (string.IsNullOrWhiteSpace(requestSampleJson)) return new List<string>();
        try
        {
            using var document = System.Text.Json.JsonDocument.Parse(requestSampleJson);
            if (document.RootElement.ValueKind != System.Text.Json.JsonValueKind.Object)
                return new List<string>();
            return document.RootElement.EnumerateObject().Select(p => p.Name).ToList();
        }
        catch (System.Text.Json.JsonException)
        {
            // A body that is not JSON tells us nothing about its fields, and guessing at them
            // would put invented parameter names into a security report.
            return new List<string>();
        }
    }
}
