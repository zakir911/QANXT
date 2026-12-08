using FluentAssertions;
using QaNxt.Application.Security;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Security;

using PageInput = SecurityAttackSurfaceBuilder.PageInput;
using ElementInput = SecurityAttackSurfaceBuilder.ElementInput;
using EndpointInput = SecurityAttackSurfaceBuilder.EndpointInput;
using FormInput = SecurityAttackSurfaceBuilder.FormInput;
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
