using FluentAssertions;
using QaNxt.Application.Security;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Security;

using PageInput = SecurityAttackSurfaceBuilder.PageInput;
using ElementInput = SecurityAttackSurfaceBuilder.ElementInput;
using EndpointInput = SecurityAttackSurfaceBuilder.EndpointInput;
using FormInput = SecurityAttackSurfaceBuilder.FormInput;
using SignInInput = SecurityAttackSurfaceBuilder.SignInInput;
using StateChangingLinkInput = SecurityAttackSurfaceBuilder.StateChangingLinkInput;

/// <summary>
/// Which surfaces each check is pointed at, written down so a gap is a visible decision.
///
/// Four defects in this project have the same shape, and it is the most expensive shape there
/// is because every one of them reads as a working run:
///
///   54  — the error-disclosure check required `{id}`, which only an endpoint carries, so it
///         was never asked of a page. A registry answering a malformed student id with a stack
///         trace: the page was mapped, the check existed, and the two never met.
///   98  — the rule that an invented address is not a page was written one function away and
///         applied to endpoints only.
///   106 — two checks that existed and were only ever asked of the JSON surface.
///   124 — object-level authorization, OWASP API1, the first item on that list, asked only of
///         observed API calls. An application serving its records as HTML got none of it.
///
/// Each time: a check that works, a surface nobody pointed it at, nothing red, and a report
/// that looks complete. Nothing in the codebase made the omission visible, because the
/// selection is spread across two long branches of prose and nobody reads both at once.
///
/// So this test is a **table, not an assertion about correctness**. It freezes which checks
/// each shape of surface is offered today. It cannot know whether a question applies to a
/// shape — that is judgement — but it makes the answer impossible to change by accident:
/// adding a check, or changing a branch, fails here and the diff says exactly which shape
/// gained or lost which question. A reviewer reading "endpoints only" can then ask why.
///
/// When this test fails, the fix is usually to update the table. The point is that somebody
/// looks.
/// </summary>
public sealed class WhichSurfacesEachCheckReachesTests
{
    private static readonly DateTimeOffset Seen = new(2026, 12, 8, 0, 0, 0, TimeSpan.Zero);

    private static PageInput Page(string route, bool authenticated)
        => new(Guid.NewGuid(), route, $"https://app.test{route}", PageKind.Detail, authenticated,
               Seen, Array.Empty<ElementInput>(), $"https://app.test{route}");

    /// <summary>A page carrying a text input, which is what a search box or a filter is.</summary>
    private static PageInput PageWithAnInput(string route)
        => new(Guid.NewGuid(), route, $"https://app.test{route}", PageKind.List, true,
               Seen, new[] { new ElementInput(ElementKind.TextInput, "q", "text", "Search") },
               $"https://app.test{route}");

    private static SecurityAttackSurface Build(params PageInput[] pages)
        => SecurityAttackSurfaceBuilder.Build(
            Guid.NewGuid(), pages.ToList(), new List<EndpointInput>(), new List<FormInput>(),
            null, new List<StateChangingLinkInput>());

    /// <summary>
    /// The checks a page of this shape is offered, which is what every frozen list below
    /// describes.
    ///
    /// The application's root is in the surface alongside it, because one check — the probes
    /// for files that should not be served — is attached once per application rather than
    /// derived from a page's shape, and with a one-page surface that one page is where it
    /// lands. Keeping a root here means each list below still says only "this is what a page
    /// like this gets", which is the thing these tests exist to freeze.
    /// </summary>
    private static string[] ChecksFor(string route, bool authenticated)
    {
        var surface = Build(Page("/", authenticated), Page(route, authenticated));
        var item = surface.Items.Single(i => i.Identifier == route);
        return item.RelevantChecks.OrderBy(c => c, StringComparer.Ordinal).ToArray();
    }

    [Fact]
    public void An_authenticated_page_naming_one_record()
    {
        // The banking target's /accounts/acc-1001. BOLA belongs here and was absent until 124.
        ChecksFor("/accounts/acc-1001", authenticated: true).Should().Equal(
            "api.error-disclosure",
            "authz.bola",
            "authz.missing",
            "authz.path-variants",
            "passive.cache-control",
            "passive.cleartext",
            "passive.cookies",
            "passive.document-metadata",
            "passive.headers",
            "passive.pii-in-url",
            "passive.script-inventory",
            "passive.script-review",
            "passive.sensitive-data",
            "passive.serialised-objects",
            "passive.session-in-url",
            "passive.source-maps",
            "passive.sri",
            "passive.storage-listing",
            "passive.version",
            "passive.vulnerable-libraries",
            "request.host-header",
            "xss.dom");
    }

    [Fact]
    public void A_public_page_naming_one_record()
    {
        // No BOLA: it compares two signed-in identities. No authz.missing: an address that
        // answers an anonymous caller is an observation, not a finding — defect 108.
        ChecksFor("/accounts/acc-1001", authenticated: false).Should().Equal(
            "api.error-disclosure",
            "passive.cleartext",
            "passive.cookies",
            "passive.document-metadata",
            "passive.headers",
            "passive.pii-in-url",
            "passive.script-inventory",
            "passive.script-review",
            "passive.sensitive-data",
            "passive.serialised-objects",
            "passive.source-maps",
            "passive.sri",
            "passive.storage-listing",
            "passive.version",
            "passive.vulnerable-libraries",
            "request.host-header",
            "xss.dom");
    }

    [Fact]
    public void An_authenticated_page_naming_no_record()
    {
        // A collection. Nothing object-level applies, and there is no identifier to malform.
        ChecksFor("/payees", authenticated: true).Should().Equal(
            "authz.missing",
            "authz.path-variants",
            "passive.cache-control",
            "passive.cleartext",
            "passive.cookies",
            "passive.document-metadata",
            "passive.headers",
            "passive.pii-in-url",
            "passive.script-inventory",
            "passive.script-review",
            "passive.sensitive-data",
            "passive.serialised-objects",
            "passive.session-in-url",
            "passive.source-maps",
            "passive.sri",
            "passive.storage-listing",
            "passive.version",
            "passive.vulnerable-libraries",
            "request.host-header",
            "xss.dom");
    }

    /// <summary>
    /// Every check in the catalogue is either reachable from some surface, or named here as
    /// one that is not and why.
    ///
    /// This is the half that would have caught 54, 106 and 124 at the moment they were written
    /// rather than years later on a banking target: a check nothing can reach is dead code that
    /// reads as coverage, and the list below is short enough that an addition to it is a
    /// conversation.
    /// </summary>
    private static SignInInput SignIn() => new("https://app.test/sign-in", Seen);

    private static SecurityAttackSurface BuildAll(
        IEnumerable<PageInput>? pages = null,
        IEnumerable<EndpointInput>? endpoints = null,
        IEnumerable<FormInput>? forms = null,
        IEnumerable<StateChangingLinkInput>? links = null,
        SignInInput? signIn = null)
        => SecurityAttackSurfaceBuilder.Build(
            Guid.NewGuid(),
            (pages ?? Array.Empty<PageInput>()).ToList(),
            (endpoints ?? Array.Empty<EndpointInput>()).ToList(),
            (forms ?? Array.Empty<FormInput>()).ToList(),
            signIn,
            (links ?? Array.Empty<StateChangingLinkInput>()).ToList());

    /// <summary>Every check any surface of any shape is offered, across the shapes the lab
    /// targets actually contain.</summary>
    private static HashSet<string> ChecksAnySurfaceReaches()
    {
        var surfaces = new[]
        {
            // Pages: a record by id, the same unauthenticated, a collection, one carrying a
            // query to inject into, and a sign-in page.
            BuildAll(pages: new[]
            {
                Page("/accounts/acc-1001", true), Page("/accounts/acc-1001", false),
                Page("/payees", true), Page("/transactions?q=x", true), Page("/sign-in", false),
                // A change-password screen: behind a sign-in, carrying a password field. The
                // guard's find for `passive.password-change`, which is offered to that shape
                // alone and which no page here had.
                new PageInput(Guid.NewGuid(), "/account/password", "https://app.test/account/password",
                    PageKind.Form, true, Seen,
                    new[] { new ElementInput(ElementKind.PasswordInput, "newPassword", "password", "New password") },
                    "https://app.test/account/password"),
                // The account's own details: behind a sign-in, carrying an email field, which is
                // the only shape `auth.reauth-sensitive` is offered to.
                new PageInput(Guid.NewGuid(), "/account/details", "https://app.test/account/details",
                    PageKind.Form, true, Seen,
                    new[] { new ElementInput(ElementKind.TextInput, "email", "email", "Email address") },
                    "https://app.test/account/details"),
                // A page served under a file name, the only shape `passive.backup-files` is
                // offered to: a route has no copy name to guess.
                Page("/reports/export.php", true)
            }),
            // A JSON endpoint, authenticated, taking an identifier and a body.
            BuildAll(endpoints: new[]
            {
                new EndpointInput(Guid.NewGuid(), "POST", "/api/payments/transfer",
                    "https://app.test/api/payments/transfer", true, "application/json",
                    "{\"amount\":1}", Seen, "https://app.test/payments/transfer", "csrf"),
                new EndpointInput(Guid.NewGuid(), "GET", "/api/accounts/{id}",
                    "https://app.test/api/accounts/acc-1001", true, null, null, Seen),
                new EndpointInput(Guid.NewGuid(), "PATCH", "/api/customers/{id}",
                    "https://app.test/api/customers/c-1", true, "application/json",
                    "{\"name\":\"x\"}", Seen),
                // One carrying query parameters. A parameter is what the injection checks
                // have to put a payload into, and it is what the rate-limit probe counts
                // against — the guard found this shape missing from the set on its first run,
                // which is the whole point of asking the question of the catalogue.
                new EndpointInput(Guid.NewGuid(), "GET", "/api/transactions",
                    "https://app.test/api/transactions?q=tea&page=2", true, null, null, Seen),
                // A destructive verb. `api.unsafe-method` is offered to DELETE and to nothing
                // else, and this set did not contain one — the guard's second find, and the
                // same kind as the query-parameter shape above. A missing fixture and a
                // missing surface read identically from inside the check catalogue, which is
                // why the list below has to be short enough to argue about.
                new EndpointInput(Guid.NewGuid(), "DELETE", "/api/payees/{id}",
                    "https://app.test/api/payees/p-7", true, null, null, Seen),
                // A parameter naming a destination. `request.redirect` and `request.ssrf` are
                // offered to this shape alone, and the guard's third find was that the set had
                // no endpoint carrying one — a sign-in returnUrl, which is where open redirect
                // lives on almost every real application.
                new EndpointInput(Guid.NewGuid(), "GET", "/api/session/resume",
                    "https://app.test/api/session/resume?returnUrl=/dashboard", true, null, null, Seen)
            }),
            // A form that declares a token and one that does not, and a file upload.
            BuildAll(forms: new[]
            {
                new FormInput(Guid.NewGuid(), "/payees", "/payees", "post",
                    "https://app.test/payees", true, true, Seen),
                new FormInput(Guid.NewGuid(), "/disputes", "/disputes", "post",
                    "https://app.test/disputes", false, true, Seen,
                    "{\"fields\":[{\"key\":\"doc\",\"controlType\":\"file\",\"required\":true}]}"),
                // A checkout: a hidden price the server should decide, and an amount typed with pence.
                new FormInput(Guid.NewGuid(), "/checkout", "/checkout", "post",
                    "https://app.test/checkout", true, true, Seen,
                    "{\"hiddenFieldNames\":[\"unitPrice\",\"sku\"],\"fields\":[{\"key\":\"amount\",\"controlType\":\"number\"}]}"),
                // A sign-up, whose every submission creates an account.
                new FormInput(Guid.NewGuid(), "/register", "/register", "post",
                    "https://app.test/register", true, false, Seen,
                    "{\"fields\":[{\"key\":\"email\",\"controlType\":\"email\"},{\"key\":\"password\",\"controlType\":\"password\"}]}")
            }),
            // A link whose own words say it changes something.
            BuildAll(links: new[] { new StateChangingLinkInput("https://app.test/permits/42/approve", Seen) }),
            // The sign-in endpoint the owner configured, which no crawl can find.
            BuildAll(signIn: SignIn()),
            // An approval step the owner declared, with the request that raises what it approves.
            SecurityAttackSurfaceBuilder.Build(Guid.NewGuid(), new List<PageInput>(), new List<EndpointInput>(),
                declaredApprovals: new[] { Approval() })
        };

        return surfaces
            .SelectMany(surface => surface.Items)
            .SelectMany(item => item.RelevantChecks)
            .ToHashSet(StringComparer.Ordinal);
    }

    [Fact]
    public void Every_check_in_the_catalogue_is_reached_by_some_surface_or_named_as_one_that_is_not()
    {
        // The page-only guard this extends was the answer to defect 124, and it covered one
        // shape of surface. The fault class it exists for has now bitten five times — 54, 98,
        // 106, 124 and 138 — and four of those were not about pages: a check that works, a
        // surface nobody pointed it at, nothing red, and a report that reads as complete.
        //
        // So the question is asked of the whole surface builder rather than of pages: across
        // pages, endpoints, forms, state-changing links and the configured sign-in, is every
        // check in the catalogue offered to something? What genuinely reaches nothing is
        // listed below with the reason, and the list is short on purpose — a long one is the
        // defect wearing a comment.
        var reached = ChecksAnySurfaceReaches();

        var reachesNoSurface = new[]
        {
            // Asked of a response's own headers rather than of a surface: the scan reads
            // these off whatever it already fetched, so they are never offered as work.
            //
            // `Misconfiguration` was on this list and did not belong on it. The reason above
            // is true of Cors and false of it: that check issues four GET requests of its own,
            // to /debug, /files, /app.js.map and /.env, and reads no header off anything. So it
            // reached no surface, never ran on any application, and the guard built to catch
            // exactly that excused it with another check's reason — the dead check hiding
            // inside its own detector. It is now attached once per application, to the root
            // page, and is asserted below rather than excused here.
            SecurityChecks.Cors
        };

        var unaccounted = SecurityChecks.All
            .Where(check => !reached.Contains(check) && !reachesNoSurface.Contains(check))
            .OrderBy(check => check, StringComparer.Ordinal)
            .ToArray();

        unaccounted.Should().BeEmpty(
            "a check nothing in the attack surface is offered, and that is not listed above "
            + "with a reason, is the shape of defects 54, 98, 106, 124 and 138: a working "
            + "check nobody pointed at a surface, which reads as coverage and finds nothing");
    }

    [Fact]
    public void No_check_is_unreachable_without_saying_so()
    {
        // The application's own root among them, because one check is attached per application
        // rather than per page shape and the root is where it lands. A page does reach it — that
        // page — which is the question this test asks.
        var reachableFromAPage = new HashSet<string>(
            ChecksFor("/accounts/acc-1001", true)
                .Concat(ChecksFor("/accounts/acc-1001", false))
                .Concat(ChecksFor("/payees", true))
                // A page under a file name, which is the only page `passive.backup-files` asks.
                .Concat(ChecksFor("/reports/export.php", true))
                // A listing, which is the only page `api.page-size` asks.
                .Concat(Build(PageWithAnInput("/transactions")).Items.Single(i => i.Identifier.EndsWith("/transactions")).RelevantChecks)
                .Concat(Build(Page("/", true)).Items.Single(i => i.Identifier == "/").RelevantChecks));

        // Checks a page is never offered, each for a reason that holds. Forms, endpoints and
        // state-changing links carry the rest; this names only what no page can reach.
        var notFromAPage = new[]
        {
            // A write is needed, which a page is not. Forms and endpoints carry these.
            SecurityChecks.CsrfToken, SecurityChecks.OriginValidation,
            SecurityChecks.ReadOnlyWrite, SecurityChecks.VerticalEscalation,
            SecurityChecks.MassAssignment, SecurityChecks.InputValidation, SecurityChecks.PayloadLimit,
            SecurityChecks.ClientDecidedPrice, SecurityChecks.DecimalsKept, SecurityChecks.HiddenFieldTrusted, SecurityChecks.FormSubmissionRate,
            SecurityChecks.UnsafeMethod, SecurityChecks.RateLimit, SecurityChecks.StaleWrite,
            SecurityChecks.StateChangeBySafeVerb, SecurityChecks.UploadRestrictions, SecurityChecks.ActiveContentUpload,
            SecurityChecks.TokenVerification, SecurityChecks.ExcessiveData,
            // A write whose value comes back out in a CSV export, and a JSON body to merge or relabel.
            SecurityChecks.CsvInjection, SecurityChecks.PrototypePollution, SecurityChecks.ContentTypeConfusion,
            // A parameter to inject into. A page carrying a query gets these; this bare one
            // does not, which is defect 106's lesson rather than a gap.
            SecurityChecks.ReflectedXss, SecurityChecks.StoredXss,
            SecurityChecks.SqlInjection, SecurityChecks.NoSqlInjection,
            SecurityChecks.CommandInjection, SecurityChecks.LdapXpathInjection, SecurityChecks.TemplateInjection,
            SecurityChecks.ParameterPollution,
            // A body to parse, which a page does not send.
            SecurityChecks.XmlEntityExpansion,
            SecurityChecks.PathTraversal,
            SecurityChecks.OpenRedirect, SecurityChecks.HeaderInjection, SecurityChecks.Ssrf,
            // The sign-in page carries these, identified as such rather than by shape.
            SecurityChecks.UserEnumeration, SecurityChecks.AccountLockout,
            SecurityChecks.SessionInvalidation, SecurityChecks.SessionLifetime,
            SecurityChecks.ResetTokenReuse, SecurityChecks.ResetTokenPredictable, SecurityChecks.ResetEnumeration,
            SecurityChecks.SessionFixation, SecurityChecks.SessionPredictable, SecurityChecks.DefaultCredentials,
            SecurityChecks.BrowserStorage, SecurityChecks.PasswordEcho,
            // Only a page behind a sign-in that carries a password field.
            SecurityChecks.PasswordChangeWithoutCurrent, SecurityChecks.SessionsAfterPasswordChange, SecurityChecks.CommonPasswordAccepted,
            // Only a page behind a sign-in that carries an email, phone or bank field.
            SecurityChecks.SensitiveChangeWithoutPassword,
            // Only an approval step the owner declared, with the request that raises its record:
            // nothing a crawl observes says which request approves what another one raised.
            SecurityChecks.SelfApproval,
            // Asked of an API answer rather than a document.
            SecurityChecks.Cors
        };

        var unaccounted = SecurityChecks.All
            .Where(check => !reachableFromAPage.Contains(check) && !notFromAPage.Contains(check))
            .ToArray();

        unaccounted.Should().BeEmpty(
            "a check no page can reach, and that is not listed above with a reason, is the shape "
            + "of defects 54, 106 and 124: a working check nobody pointed at a surface, which "
            + "reads as coverage and finds nothing");
    }

    [Fact]
    public void The_files_that_should_not_be_served_are_probed_once_per_application()
    {
        // Not per page. The four probes are about the application, so attaching them to every
        // page would cost four requests per page and report the same fact once per address —
        // the shape defect 86 was about.
        // The root deliberately not first: a crawl records the page it landed on before the
        // root it later found, and "the first page" and "the root" are the same item only by
        // luck. Written the other way round first, where the mutation replacing the root test
        // with a plain first-page index passed.
        var surface = Build(Page("/accounts", true), Page("/", authenticated: true), Page("/payees", true));

        var offered = surface.Items
            .Where(i => i.RelevantChecks.Contains(SecurityChecks.Misconfiguration))
            .ToArray();

        offered.Should().ContainSingle("the probes are for the application, not for an address");
        offered[0].Identifier.Should().Be("/", "the application's own root is where it belongs");
        offered[0].Why.Should().Contain("probed once, from here");
    }

    [Fact]
    public void Graphql_introspection_is_asked_once_per_application_from_the_root()
    {
        // Same shape as the file probes: a question about the application, asked from one place,
        // so forty pages do not send forty introspection queries and report one fact forty times.
        var surface = Build(Page("/accounts", true), Page("/", authenticated: true), Page("/payees", true));

        var offered = surface.Items
            .Where(i => i.RelevantChecks.Contains(SecurityChecks.GraphqlIntrospection))
            .ToArray();

        offered.Should().ContainSingle();
        offered[0].Identifier.Should().Be("/");
        offered[0].Why.Should().Contain("GraphQL");
    }

    [Fact]
    public void Graphql_limits_are_asked_once_per_application_from_the_root()
    {
        var surface = Build(Page("/accounts", true), Page("/", authenticated: true), Page("/payees", true));
        var offered = surface.Items.Where(i => i.RelevantChecks.Contains(SecurityChecks.GraphqlLimits)).ToArray();
        offered.Should().ContainSingle();
        offered[0].Identifier.Should().Be("/");
        offered[0].Why.Should().Contain("limits what one request may ask");
    }

    [Fact]
    public void The_tls_handshake_is_asked_once_per_application_from_the_root()
    {
        var surface = Build(Page("/accounts", true), Page("/", authenticated: true), Page("/payees", true));
        var offered = surface.Items.Where(i => i.RelevantChecks.Contains(SecurityChecks.Tls)).ToArray();
        offered.Should().ContainSingle();
        offered[0].Identifier.Should().Be("/");
        offered[0].Why.Should().Contain("TLS handshake");
    }

    /// <summary>SEC-080: abandoned DNS records are an application-wide question, asked once from the root.</summary>
    [Fact]
    public void Dangling_dns_is_asked_once_per_application_from_the_root()
    {
        var surface = Build(Page("/accounts", true), Page("/", authenticated: true), Page("/payees", true));
        var offered = surface.Items.Where(i => i.RelevantChecks.Contains(SecurityChecks.DanglingDns)).ToArray();
        offered.Should().ContainSingle();
        offered[0].Identifier.Should().Be("/");
        offered[0].Why.Should().Contain("unclaimed hosting name");
    }

    [Fact]
    public void Websocket_origin_is_asked_once_per_application_from_the_root()
    {
        var surface = Build(Page("/accounts", true), Page("/", authenticated: true), Page("/payees", true));
        var offered = surface.Items.Where(i => i.RelevantChecks.Contains(SecurityChecks.WebSocketOrigin)).ToArray();
        offered.Should().ContainSingle();
        offered[0].Identifier.Should().Be("/");
        offered[0].Why.Should().Contain("sockets");
    }

    [Fact]
    public void An_application_with_no_root_page_still_gets_the_probes()
    {
        // A crawl that starts at /dashboard and never records / — which is every application
        // whose sign-in redirects onward. Without the fallback the check would be dead again
        // on exactly those, which is how it was dead in the first place.
        var surface = Build(Page("/dashboard", true));

        surface.Items.Where(i => i.RelevantChecks.Contains(SecurityChecks.Misconfiguration))
            .Should().ContainSingle()
            .Which.Identifier.Should().Be("/dashboard");
    }

    [Fact]
    public void A_page_with_an_input_is_offered_reflected_xss_and_not_stored()
    {
        // A reflected value comes back in the response to the request that carried it, so a page
        // with an input is exactly the right surface for it. A *stored* value is written
        // somewhere and rendered somewhere else, and a page is the somewhere else.
        //
        // This assignment made the stored check POST its marker to the page's own address. On
        // the demo bank that is /payments, /statements, /transactions, /profile and /login, every
        // one answering 404 to the write, every run — and across one container's runs the check
        // was dispatched 26 times against four applications and stored nothing.
        var surface = Build(Page("/", true), PageWithAnInput("/transactions"));
        var page = surface.Items.Single(i => i.Identifier == "/transactions");

        page.RelevantChecks.Should().Contain(SecurityChecks.ReflectedXss);
        page.RelevantChecks.Should().NotContain(SecurityChecks.StoredXss,
            "a page is where a stored value is read, and the write address is the form's action");
    }

    [Fact]
    public void The_form_that_accepts_the_write_carries_stored_xss_and_names_the_screen_to_read()
    {
        // The paired case, and the one that keeps the check alive: the write address is the
        // form's action, which reaches the surface as a declared endpoint, and it carries the
        // page the form lives on as its witness — put there for authz.vertical and read here as
        // the screen to look for the marker on.
        var surface = SecurityAttackSurfaceBuilder.Build(
            Guid.NewGuid(),
            new[] { Page("/", true), Page("/statements", true) },
            new List<EndpointInput>(),
            new List<FormInput>
            {
                new(Guid.NewGuid(), "/transfers", "https://app.test/api/transfers", "post",
                    "https://app.test/statements", true, true, Seen, null)
            },
            null, null);

        var write = surface.Items.Single(i => i.Identifier.Contains("/api/transfers"));
        write.RelevantChecks.Should().Contain(SecurityChecks.StoredXss);
        write.WitnessIdentifier.Should().Be("https://app.test/statements",
            "the marker is read back where a person would see it");
    }

    // -----------------------------------------------------------------------------------------
    // The same freeze for forms, endpoints, links and the sign-in endpoint.
    //
    // The catalogue-wide guard above says every check reaches *some* surface. It cannot say a
    // shape lost a question it used to be asked, as long as another shape still asks it: defect
    // 143's file upload moved from the form to the page and the catalogue guard stayed green. A
    // table per shape is what makes that a visible diff.
    // -----------------------------------------------------------------------------------------

    private static string[] Offered(SecurityAttackSurface surface)
        => surface.Items.Single().RelevantChecks.OrderBy(c => c, StringComparer.Ordinal).ToArray();

    private static string[] EndpointOffered(string method, string template, string sample, bool authenticated,
        string? contentType = null, string? body = null, string? witness = null, string? csrf = null)
        => Offered(BuildAll(endpoints: new[]
        {
            new EndpointInput(Guid.NewGuid(), method, template, sample, authenticated, contentType, body,
                Seen, witness, csrf)
        }));

    private static FormInput PostForm(string route, bool hasToken, string? model = null)
        => new(Guid.NewGuid(), route, $"https://app.test{route}", "post", $"https://app.test{route}",
               hasToken, true, Seen, model);

    /// <summary>The write checks every state-changing request with a body is asked.</summary>
    private static readonly string[] WriteWithBody =
    {
        "api.excessive-data", "api.input-validation", "api.mass-assignment", "api.payload-limit", "authz.missing",
        "authz.readonly", "authz.token", "authz.vertical", "injection.nosql", "injection.xml",
        "passive.cors", "passive.sensitive-data", "request.csrf", "request.csv-injection", "request.origin", "xss.stored"
    };

    /// <summary>A write whose body is JSON is also asked whether it can reach the object
    /// prototype; a form's urlencoded body cannot carry a nested key.</summary>
    private static readonly string[] JsonWriteWithBody = WriteWithBody.Append("api.prototype-pollution").Append("request.content-type")
        .OrderBy(c => c, StringComparer.Ordinal).ToArray();

    [Fact]
    public void A_json_endpoint_taking_a_body()
    {
        EndpointOffered("POST", "/api/payments/transfer", "https://app.test/api/payments/transfer", true,
                "application/json", "{\"amount\":1}", "https://app.test/payments/transfer", "csrf")
            .Should().Equal(JsonWriteWithBody);
    }

    [Fact]
    public void An_endpoint_changing_one_record()
    {
        // A PATCH by id is a write with a body *and* a record: object-level authorization on
        // writes (defect 199) and the malformed identifier both belong here, and so does a write
        // carrying a stale ETag, which only an edit of an existing record can be asked.
        EndpointOffered("PATCH", "/api/customers/{id}", "https://app.test/api/customers/c-1", true,
                "application/json", "{\"name\":\"x\"}")
            .Should().Equal(JsonWriteWithBody.Append("api.error-disclosure").Append("authz.bola").Append("api.stale-write")
                .OrderBy(c => c, StringComparer.Ordinal));
    }

    [Fact]
    public void An_authenticated_endpoint_reading_one_record()
    {
        EndpointOffered("GET", "/api/accounts/{id}", "https://app.test/api/accounts/acc-1001", true)
            .Should().Equal("api.error-disclosure", "api.excessive-data", "authz.bola", "authz.missing",
                "authz.token", "passive.cors", "passive.sensitive-data");
    }

    [Fact]
    public void A_public_endpoint_reading_one_record()
    {
        // Nothing that compares identities, and no authz.missing: defect 108.
        EndpointOffered("GET", "/api/accounts/{id}", "https://app.test/api/accounts/acc-1001", false)
            .Should().Equal("api.error-disclosure", "passive.cors", "passive.sensitive-data");
    }

    [Fact]
    public void An_endpoint_taking_query_parameters()
    {
        // The injection family is asked of a parameter, and only of one.
        EndpointOffered("GET", "/api/transactions", "https://app.test/api/transactions?q=tea&page=2", true)
            .Should().Equal("api.excessive-data", "api.page-size", "api.rate-limit", "authz.missing", "authz.token",
                "authz.vertical", "injection.command", "injection.ldap-xpath", "injection.path",
                "injection.sql", "injection.template", "passive.cors", "passive.sensitive-data",
                "request.parameter-pollution", "xss.reflected");
    }

    [Fact]
    public void An_endpoint_deleting_one_record()
    {
        // No body, so none of the body checks; the destructive verb is the only home of
        // api.unsafe-method.
        EndpointOffered("DELETE", "/api/payees/{id}", "https://app.test/api/payees/p-7", true)
            .Should().Equal("api.error-disclosure", "api.excessive-data", "api.unsafe-method", "authz.bola",
                "authz.missing", "authz.readonly", "authz.token", "authz.vertical", "passive.cors",
                "passive.sensitive-data", "request.csrf", "request.origin");
    }

    [Fact]
    public void An_endpoint_whose_address_names_a_session_and_carries_a_destination()
    {
        // Two things at once, both deliberate: an address naming a session is an
        // authentication surface, so the auth family is asked of it; and a parameter naming a
        // destination is the only home of request.redirect and request.ssrf.
        EndpointOffered("GET", "/api/session/resume", "https://app.test/api/session/resume?returnUrl=/dashboard", true)
            .Should().Equal("api.excessive-data", "api.rate-limit", "auth.default-credentials",
                "auth.enumeration", "auth.lockout", "auth.password-echo", "auth.reset-enumeration", "auth.reset-predictable",
                "auth.reset-reuse", "auth.session-fixation", "auth.session-lifetime", "auth.session-logout",
                "auth.session-predictable", "authz.missing", "authz.token", "authz.vertical",
                "injection.command", "injection.ldap-xpath", "injection.sql", "injection.template",
                "passive.cors", "passive.sensitive-data", "request.header-injection", "request.parameter-pollution",
                "request.redirect", "request.ssrf", "xss.reflected");
    }

    [Fact]
    public void A_posting_form_is_asked_what_its_endpoint_would_be()
    {
        // With a token or without: whether the token is enforced is the question, so having
        // one cannot be what decides it is asked.
        Offered(BuildAll(forms: new[] { PostForm("/payees", hasToken: true) })).Should().Equal(WriteWithBody);
        Offered(BuildAll(forms: new[] { PostForm("/payees", hasToken: false) })).Should().Equal(WriteWithBody);
    }

    [Fact]
    public void A_form_declaring_a_file_input_is_also_asked_about_uploads()
    {
        // Defect 143: the form, not its page, is where an upload is accepted.
        Offered(BuildAll(forms: new[]
            {
                PostForm("/disputes", hasToken: false,
                    "{\"fields\":[{\"key\":\"doc\",\"controlType\":\"file\",\"required\":true}]}")
            }))
            // And posted through as a person would: the four inert files of active-content-upload.
            .Should().Equal(WriteWithBody.Append("request.upload").Append("request.active-content-upload").OrderBy(c => c, StringComparer.Ordinal));
    }

    [Fact]
    public void A_form_sending_a_hidden_price_and_a_typed_amount_is_asked_about_both()
    {
        // SEC-014 and SEC-015: read off the form's own declaration, never off the route's name.
        Offered(BuildAll(forms: new[]
            {
                PostForm("/checkout", hasToken: true,
                    "{\"hiddenFieldNames\":[\"_token\",\"unitPrice\"],\"fields\":[{\"key\":\"amount\",\"controlType\":\"number\"}]}")
            }))
            .Should().Equal(WriteWithBody.Append("request.client-price").Append("request.decimals").OrderBy(c => c, StringComparer.Ordinal));
        // A token alone in a hidden field, and a quantity, are neither.
        Offered(BuildAll(forms: new[]
            {
                PostForm("/checkout", hasToken: true,
                    "{\"hiddenFieldNames\":[\"_token\"],\"fields\":[{\"key\":\"quantity\",\"controlType\":\"number\"}]}")
            }))
            .Should().Equal(WriteWithBody);
    }

    [Fact]
    public void A_form_sending_a_hidden_field_that_is_not_money_a_token_a_redirect_or_a_step_is_asked_whether_the_server_trusts_it()
    {
        // NEG-032. A hidden sku used to be asked nothing; it is what a person cannot edit and
        // a server might take from the request as it comes.
        Offered(BuildAll(forms: new[]
            {
                PostForm("/checkout", hasToken: true,
                    "{\"hiddenFieldNames\":[\"_token\",\"sku\"],\"fields\":[{\"key\":\"quantity\",\"controlType\":\"number\"}]}")
            }))
            .Should().Equal(WriteWithBody.Append("request.hidden-field").OrderBy(c => c, StringComparer.Ordinal));
        // Tokens, redirects and steps have their own checks, and money is SEC-014's.
        Offered(BuildAll(forms: new[]
            {
                PostForm("/checkout", hasToken: true,
                    "{\"hiddenFieldNames\":[\"_csrf\",\"returnUrl\",\"step\",\"unitPrice\"]}")
            }))
            .Should().NotContain("request.hidden-field");
        // FUN-032: a read-only or a disabled field is one a person cannot change either.
        foreach (var locked in new[] { "\"readOnly\":true", "\"disabled\":true" })
            Offered(BuildAll(forms: new[]
                {
                    PostForm("/profile", hasToken: true,
                        "{\"hiddenFieldNames\":[\"_csrf\"],\"fields\":[{\"key\":\"memberNo\",\"name\":\"memberNo\",\"controlType\":\"text\"," + locked + "}]}")
                }))
                .Should().Contain("request.hidden-field", locked);
        Offered(BuildAll(forms: new[]
            {
                PostForm("/profile", hasToken: true,
                    "{\"hiddenFieldNames\":[\"_csrf\"],\"fields\":[{\"key\":\"memberNo\",\"name\":\"memberNo\",\"controlType\":\"text\"}]}")
            }))
            .Should().NotContain("request.hidden-field", "an ordinary field a person types into is not asked");
    }

    [Theory]
    [InlineData("/register", "{\"fields\":[{\"key\":\"email\",\"controlType\":\"email\"},{\"key\":\"password\",\"controlType\":\"password\"}]}", "sign-up")]
    [InlineData("/forgot-password", "{\"fields\":[{\"key\":\"email\",\"controlType\":\"email\"}]}", "password reset")]
    [InlineData("/account/verify", "{\"fields\":[{\"key\":\"otp\",\"controlType\":\"text\"}]}", "one-time code")]
    [InlineData("/login", "{\"fields\":[{\"key\":\"email\",\"controlType\":\"email\"},{\"key\":\"password\",\"controlType\":\"password\"}]}", null)]
    [InlineData("/login", "{\"fields\":[{\"key\":\"pin\",\"controlType\":\"text\"},{\"key\":\"password\",\"controlType\":\"password\"}]}", null)]
    [InlineData("/contact", "{\"fields\":[{\"key\":\"email\",\"controlType\":\"email\"}]}", null)]
    public void A_form_whose_submissions_cost_something_is_asked_whether_it_is_slowed(string route, string model, string? purpose)
    {
        // SEC-019: read off the form's fields and address, the same reading the engine makes.
        var offered = Offered(BuildAll(forms: new[] { PostForm(route, hasToken: true, model) }));
        if (purpose is null) offered.Should().NotContain(SecurityChecks.FormSubmissionRate);
        else offered.Should().Contain(SecurityChecks.FormSubmissionRate);
        SecurityAttackSurfaceBuilder.SubmissionPurposeOf(new FormInput(Guid.NewGuid(), route, route, "post", $"https://app.test{route}", true, false, Seen, model))
            .Should().Be(purpose);
        // A GET form costs nothing to submit, whatever its fields.
        SecurityAttackSurfaceBuilder.SubmissionPurposeOf(new FormInput(Guid.NewGuid(), route, route, "get", $"https://app.test{route}", true, false, Seen, model))
            .Should().BeNull();
    }

    [Fact]
    public void A_get_form_is_not_a_write_surface()
    {
        // Its query is asked through the page it lands on, which the crawl maps by submitting it.
        BuildAll(forms: new[]
            {
                new FormInput(Guid.NewGuid(), "/transactions", "https://app.test/transactions", "get",
                    "https://app.test/transactions", false, true, Seen)
            })
            .Items.Should().BeEmpty();
    }

    [Fact]
    public void A_relative_form_action_resolves_against_its_page()
    {
        // On Linux "/payees" parses as an absolute file:///payees, and every write check would
        // have been pointed at it. Discovery stores absolute actions today; nothing else must
        // be able to depend on that.
        var form = new FormInput(Guid.NewGuid(), "/payees", "/payees", "post",
            "https://app.test/payees", true, true, Seen);
        BuildAll(forms: new[] { form }).Items.Single().Identifier.Should().Be("https://app.test/payees");
    }

    [Fact]
    public void A_link_whose_words_say_it_changes_something()
    {
        Offered(BuildAll(links: new[] { new StateChangingLinkInput("https://app.test/permits/42/approve", Seen) }))
            .Should().Equal("api.error-disclosure", "api.excessive-data", "authz.missing", "authz.token",
                "authz.vertical", "passive.cors", "passive.sensitive-data", "request.safe-verb-state-change");
    }

    [Fact]
    public void The_configured_sign_in_endpoint()
    {
        // Everything about signing in, resetting and the session it hands out, plus the write
        // checks a POST with a body takes. Not authz.missing or authz.token: a sign-in is
        // reached without a session by design. authz.readonly and authz.vertical are offered
        // and answer nothing here, because every account is shown the sign-in alike (defect 153).
        Offered(BuildAll(signIn: SignIn()))
            .Should().Equal("api.input-validation", "api.mass-assignment", "api.payload-limit", "auth.default-credentials",
                "auth.enumeration", "auth.lockout", "auth.password-echo", "auth.reset-enumeration", "auth.reset-predictable",
                "auth.reset-reuse", "auth.session-fixation", "auth.session-lifetime", "auth.session-logout",
                "auth.session-predictable", "authz.readonly", "authz.vertical", "injection.nosql",
                "injection.xml", "passive.cors", "passive.sensitive-data", "request.csrf", "request.csv-injection",
                "request.origin", "xss.stored");
    }

    private static SecurityAttackSurfaceBuilder.DeclaredApprovalInput Approval()
        => new(Guid.NewGuid(), "https://app.test/api/refunds/{id}/approve", "https://app.test/api/refunds");

    [Fact]
    public void A_declared_approval_step_is_asked_maker_checker_and_nothing_else()
    {
        var item = SecurityAttackSurfaceBuilder.Build(Guid.NewGuid(), new List<PageInput>(), new List<EndpointInput>(),
            declaredApprovals: new[] { Approval() }).Items.Single();
        item.RelevantChecks.Should().Equal("authz.self-approval");
        item.HttpMethod.Should().Be("POST");
        item.RaisedThrough.Should().Be("https://app.test/api/refunds");
    }

    [Fact]
    public void No_other_surface_is_offered_maker_checker()
    {
        var surfaces = new[]
        {
            BuildAll(pages: new[] { Page("/refunds/rf-1", true) }),
            BuildAll(links: new[] { new StateChangingLinkInput("https://app.test/refunds/7/approve", Seen) }),
            BuildAll(endpoints: new[] { new EndpointInput(Guid.NewGuid(), "POST", "/api/refunds/{id}/approve",
                "https://app.test/api/refunds/rf-1/approve", true, "application/json", "{}", Seen) })
        };
        surfaces.SelectMany(s => s.Items).SelectMany(i => i.RelevantChecks).Should().NotContain("authz.self-approval");
    }
}
