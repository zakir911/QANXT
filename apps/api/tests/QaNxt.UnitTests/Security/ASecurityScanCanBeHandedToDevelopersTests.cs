using FluentAssertions;
using QaNxt.Application.Security;
using QaNxt.Domain.Security;
using Xunit;

namespace QaNxt.UnitTests.Security;

/// <summary>
/// The Security page offered a CSV of findings and nothing a developer could read from top to
/// bottom. A scan is now one HTML file: each open finding with what was seen, why it matters,
/// how to fix it and how to see it again, and what the scan did not test.
/// </summary>
public class ASecurityScanCanBeHandedToDevelopersTests
{
    private static readonly DateTimeOffset At = new(2026, 12, 19, 10, 0, 0, TimeSpan.Zero);

    private static SecurityFindingSummary Finding(string reference, string title, SecuritySeverity severity,
        SecurityFindingStatus status = SecurityFindingStatus.Confirmed, string? note = null) => new(
        Guid.NewGuid(), reference, "fp-" + reference, "passive.headers", title, severity, SecurityConfidence.High, status,
        "CWE-693", "A05:2021", null, "/settings", "Content-Security-Policy", "unauthenticated", At, At, null, null,
        note, null, IsNew: true, IsRegression: false, EvidencePath: null,
        HttpMethod: "GET", TestId: "passive.headers",
        Description: "The response carries no <script> policy.", Impact: "Injected script runs unchallenged.",
        Remediation: "Send a Content-Security-Policy header.", ReproductionSteps: "curl -I https://app.test/settings",
        SeverityExplanation: "Reachable without signing in.");

    private static SecurityScanSummary Scan(IReadOnlyList<SecurityFindingSummary> findings, int executed = 13, int configured = 32,
        IReadOnlyList<string>? untested = null, string? refusals = null) => new(
        Guid.NewGuid(), "SEC-0042", Guid.NewGuid(), Guid.NewGuid(), null, SecurityProfile.Standard, "completed", null,
        120, 0, executed, configured - executed, At, At.AddMinutes(3), 180_000, findings,
        new SecurityGateResult(SecurityGateOutcome.Review, "summary text",
            new[] { new SecurityGateRuleResult("No critical findings", true, true, "None found.") }, Array.Empty<string>()),
        UntestedAreas: untested,
        ChecksExecuted: Enumerable.Range(0, executed).Select(i => $"c{i}").ToList(),
        ChecksConfigured: Enumerable.Range(0, configured).Select(i => $"c{i}").ToList(),
        RefusalExplanation: refusals);

    [Fact]
    public void Each_open_finding_says_what_why_how_to_fix_and_how_to_see_it_again_ordered_by_severity()
    {
        var html = SecurityScanReport.Html(Scan(new[]
        {
            Finding("SF-2", "Missing content policy", SecuritySeverity.Medium),
            Finding("SF-1", "SQL injection in search", SecuritySeverity.Critical)
        }), "IdentitySense", "https://app.test", At);

        html.Should().Contain("Send a Content-Security-Policy header.")
            .And.Contain("Injected script runs unchallenged.")
            .And.Contain("curl -I https://app.test/settings")
            .And.Contain("Reachable without signing in.")
            .And.Contain("GET /settings")
            .And.Contain("Needs review: 1 of 1 rules passed");
        html.IndexOf("SQL injection in search", StringComparison.Ordinal)
            .Should().BeLessThan(html.IndexOf("Missing content policy", StringComparison.Ordinal));
        html.Should().Contain("2 open findings, and only 13 of 32 checks ran, so there may be more.");
    }

    [Fact]
    public void Every_report_advises_a_manual_test_and_says_it_is_evidence_not_certification()
    {
        var withHigh = SecurityScanReport.Html(Scan(new[] { Finding("SF-1", "SQL injection in search", SecuritySeverity.High) }), "App", null, At);
        withHigh.Should().Contain("With 1 critical or high finding open, a manual penetration test is recommended before release")
            .And.Contain("test evidence from automated checks, not a legal or compliance certification");

        // A clean scan is the one most likely to be read as "secure".
        var clean = SecurityScanReport.Html(Scan(new[] { Finding("SF-2", "Missing content policy", SecuritySeverity.Medium) }), "App", null, At);
        clean.Should().Contain("No critical or high finding is open, which is not the same as secure")
            .And.NotContain("With 1 critical");
    }

    [Fact]
    public void What_the_application_said_is_encoded_never_rendered()
    {
        var html = SecurityScanReport.Html(Scan(new[] { Finding("SF-1", "<img src=x onerror=alert(1)>", SecuritySeverity.High) }),
            "<b>App</b>", null, At);

        html.Should().NotContain("<img src=x").And.NotContain("<b>App</b>").And.NotContain("<script> policy");
        html.Should().Contain("&lt;img src=x onerror=alert(1)&gt;");
    }

    [Fact]
    public void A_clean_scan_that_ran_part_of_its_checks_does_not_read_as_secure()
    {
        var html = SecurityScanReport.Html(Scan(Array.Empty<SecurityFindingSummary>(),
            untested: new[] { "authz.bola on /accounts/{id}: no second identity configured" },
            refusals: "38 requests were refused by this application's security scope."), "App", null, At);

        html.Should().Contain("No open findings, and only 13 of 32 checks ran, so there may be more.")
            .And.Contain("19 of the 32 checks did not run")
            .And.Contain("What this scan could not test (1)")
            .And.Contain("<summary>no second identity configured.</summary>")
            .And.Contain("<code>authz.bola on /accounts/{id}</code>")
            .And.Contain("38 requests were refused");
    }

    [Fact]
    public void A_finding_set_aside_is_listed_with_its_reason_and_not_counted()
    {
        var html = SecurityScanReport.Html(Scan(new[]
        {
            Finding("SF-1", "Header missing", SecuritySeverity.Low, SecurityFindingStatus.FalsePositive, "Set by the proxy in production.")
        }, executed: 32), "App", null, At);

        html.Should().Contain("No open findings from all 32 checks.")
            .And.Contain("Set aside (1)")
            .And.Contain("Set by the proxy in production.")
            .And.NotContain("id=\"F01\"");
    }

    [Fact]
    public void What_was_not_tested_is_grouped_by_reason_rather_than_listed_line_by_line()
    {
        var groups = SecurityScanReport.GroupUntested(new[]
        {
            "injection.sql on /search: Refused by the scope guard: The scope does not permit active testing..",
            "xss.reflected on /search: Refused by the scope guard: The scope does not permit active testing..",
            "authz.bola on /orders/{id}: Not evaluated: no second identity."
        });

        groups.Should().HaveCount(2);
        groups[0].Reason.Should().Be("Refused by the scope guard: The scope does not permit active testing.");
        groups[0].Places.Should().Equal("injection.sql on /search", "xss.reflected on /search");
        groups[1].Places.Should().Equal("authz.bola on /orders/{id}");
    }

    [Fact]
    public void Addresses_that_answered_with_no_sign_in_are_listed_for_a_person_to_check()
    {
        const string reason = ": Inconclusive: Answered without credentials: 200 to a request carrying no sign-in at all. Whether that is data anyone can read";
        var html = SecurityScanReport.Html(Scan(Array.Empty<SecurityFindingSummary>(), untested: new[]
        {
            "authz.token on https://app.test/api/admin/logs" + reason,
            "authz.token on https://app.test/api/admin/logs" + reason,
            "authz.token on https://app.test/api/admin/reports" + reason,
            "authz.bola on /orders/{id}: Not evaluated: no second identity."
        }), "App", null, At);

        html.Should().Contain("Worth checking by hand (2)")
            .And.Contain("<li><code>https://app.test/api/admin/logs</code></li>")
            .And.Contain("<li><code>https://app.test/api/admin/reports</code></li>");
        html.IndexOf("Worth checking by hand", StringComparison.Ordinal).Should().BeLessThan(html.IndexOf("What this scan could not test", StringComparison.Ordinal));
    }

    [Fact]
    public void A_scan_with_nothing_answering_unsigned_has_no_such_section()
        => SecurityScanReport.Html(Scan(Array.Empty<SecurityFindingSummary>(), untested: new[] { "authz.bola on /a: Not evaluated: x." }), "App", null, At)
            .Should().NotContain("Worth checking by hand");

    [Fact]
    public void A_scan_that_has_not_reported_says_so()
        => SecurityScanReport.Headline(0, 0, 32, "running").Should().Be("This scan has not reported, so it says nothing about the application yet.");

    [Fact]
    public void The_file_is_named_for_the_scan()
        => SecurityScanReport.FileName(Scan(Array.Empty<SecurityFindingSummary>())).Should().Be("qanxt-security-report-SEC-0042.html");

    [Theory]
    [InlineData("NeedsReview", "Needs review")]
    [InlineData("needs_review", "Needs review")]
    [InlineData("completed", "Completed")]
    public void Status_words_read_as_words(string raw, string expected) => SecurityScanReport.Human(raw).Should().Be(expected);
}
