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

    private static SecurityAttackSurface Build(params PageInput[] pages)
        => SecurityAttackSurfaceBuilder.Build(
            Guid.NewGuid(), pages.ToList(), new List<EndpointInput>(), new List<FormInput>(),
            null, new List<StateChangingLinkInput>());

    private static string[] ChecksFor(string route, bool authenticated)
    {
        var surface = Build(Page(route, authenticated));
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
            "passive.cookies",
            "passive.headers",
            "passive.pii-in-url",
            "passive.sensitive-data",
            "xss.dom");
    }

    [Fact]
    public void A_public_page_naming_one_record()
    {
        // No BOLA: it compares two signed-in identities. No authz.missing: an address that
        // answers an anonymous caller is an observation, not a finding — defect 108.
        ChecksFor("/accounts/acc-1001", authenticated: false).Should().Equal(
            "api.error-disclosure",
            "passive.cookies",
            "passive.headers",
            "passive.pii-in-url",
            "passive.sensitive-data",
            "xss.dom");
    }

    [Fact]
    public void An_authenticated_page_naming_no_record()
    {
        // A collection. Nothing object-level applies, and there is no identifier to malform.
        ChecksFor("/payees", authenticated: true).Should().Equal(
            "authz.missing",
            "passive.cookies",
            "passive.headers",
            "passive.pii-in-url",
            "passive.sensitive-data",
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
                Page("/payees", true), Page("/transactions?q=x", true), Page("/sign-in", false)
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
                    "{\"fields\":[{\"key\":\"doc\",\"controlType\":\"file\",\"required\":true}]}")
            }),
            // A link whose own words say it changes something.
            BuildAll(links: new[] { new StateChangingLinkInput("https://app.test/permits/42/approve", Seen) }),
            // The sign-in endpoint the owner configured, which no crawl can find.
            BuildAll(signIn: SignIn())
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
            SecurityChecks.Cors, SecurityChecks.Misconfiguration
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
        var reachableFromAPage = new HashSet<string>(
            ChecksFor("/accounts/acc-1001", true)
                .Concat(ChecksFor("/accounts/acc-1001", false))
                .Concat(ChecksFor("/payees", true)));

        // Checks a page is never offered, each for a reason that holds. Forms, endpoints and
        // state-changing links carry the rest; this names only what no page can reach.
        var notFromAPage = new[]
        {
            // A write is needed, which a page is not. Forms and endpoints carry these.
            SecurityChecks.CsrfToken, SecurityChecks.OriginValidation,
            SecurityChecks.ReadOnlyWrite, SecurityChecks.VerticalEscalation,
            SecurityChecks.MassAssignment, SecurityChecks.InputValidation,
            SecurityChecks.UnsafeMethod, SecurityChecks.RateLimit,
            SecurityChecks.StateChangeBySafeVerb, SecurityChecks.UploadRestrictions,
            SecurityChecks.TokenVerification, SecurityChecks.ExcessiveData,
            // A parameter to inject into. A page carrying a query gets these; this bare one
            // does not, which is defect 106's lesson rather than a gap.
            SecurityChecks.ReflectedXss, SecurityChecks.StoredXss,
            SecurityChecks.SqlInjection, SecurityChecks.NoSqlInjection,
            SecurityChecks.CommandInjection, SecurityChecks.TemplateInjection,
            SecurityChecks.OpenRedirect, SecurityChecks.Ssrf,
            // The sign-in page carries these, identified as such rather than by shape.
            SecurityChecks.UserEnumeration, SecurityChecks.AccountLockout,
            SecurityChecks.SessionInvalidation, SecurityChecks.SessionLifetime,
            SecurityChecks.ResetTokenReuse, SecurityChecks.ResetTokenPredictable,
            // Asked of an API answer rather than a document.
            SecurityChecks.Cors, SecurityChecks.Misconfiguration
        };

        var unaccounted = SecurityChecks.All
            .Where(check => !reachableFromAPage.Contains(check) && !notFromAPage.Contains(check))
            .ToArray();

        unaccounted.Should().BeEmpty(
            "a check no page can reach, and that is not listed above with a reason, is the shape "
            + "of defects 54, 106 and 124: a working check nobody pointed at a surface, which "
            + "reads as coverage and finds nothing");
    }
}
