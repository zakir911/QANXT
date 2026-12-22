using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Security;
using QaNxt.Domain.Security;
using Xunit;

namespace QaNxt.UnitTests.Security;

/// <summary>
/// A scan as SARIF 2.1.0, so a pipeline or GitHub code scanning can read what was found. The
/// properties a consumer relies on are what is asserted: one rule per check, the level and score
/// from the severity, a stable fingerprint, the address as a location, set-aside findings carrying
/// a suppression with the note, resolved findings absent, and how many checks ran.
/// </summary>
public class ScanAsSarifTests
{
    private static readonly DateTimeOffset At = new(2026, 12, 22, 10, 0, 0, TimeSpan.Zero);

    private static SecurityFindingSummary Finding(string reference, string testId, SecuritySeverity severity,
        SecurityFindingStatus status = SecurityFindingStatus.Confirmed, string? endpoint = "/settings", string? note = null, string cwe = "CWE-693") => new(
        Guid.NewGuid(), reference, "fp-" + reference, testId, $"Title {reference}", severity, SecurityConfidence.High, status,
        cwe, "A05:2021", null, endpoint, "q", "unauthenticated", At, At, null, null,
        note, null, IsNew: true, IsRegression: false, EvidencePath: null,
        HttpMethod: "POST", TestId: testId, Description: "What was seen.", Remediation: "How to fix it.");

    private static SecurityScanSummary Scan(params SecurityFindingSummary[] findings) => new(
        Guid.NewGuid(), "SEC-0042", Guid.NewGuid(), Guid.NewGuid(), null, SecurityProfile.Standard, "completed", null,
        120, 3, 13, 19, At, At.AddMinutes(3), 180_000, findings,
        new SecurityGateResult(SecurityGateOutcome.Review, "summary", Array.Empty<SecurityGateRuleResult>(), Array.Empty<string>()));

    private static JsonElement Run(SecurityScanSummary scan, string? baseUrl = "https://app.test/portal")
        => JsonDocument.Parse(SecurityScanSarif.Json(scan, "Portal", baseUrl)).RootElement.GetProperty("runs")[0];

    [Fact]
    public void The_document_is_sarif_2_1_0_with_one_rule_per_check_and_results_pointing_at_them()
    {
        var root = JsonDocument.Parse(SecurityScanSarif.Json(Scan(
            Finding("F1", "passive.headers", SecuritySeverity.Medium),
            Finding("F2", "passive.headers", SecuritySeverity.Low),
            Finding("F3", "injection.sql", SecuritySeverity.Critical, cwe: "CWE-89")), "Portal", "https://app.test")).RootElement;
        root.GetProperty("version").GetString().Should().Be("2.1.0");
        var run = root.GetProperty("runs")[0];
        var rules = run.GetProperty("tool").GetProperty("driver").GetProperty("rules").EnumerateArray().Select(r => r.GetProperty("id").GetString()).ToList();
        rules.Should().Equal("injection.sql", "passive.headers");
        foreach (var result in run.GetProperty("results").EnumerateArray())
            rules[result.GetProperty("ruleIndex").GetInt32()].Should().Be(result.GetProperty("ruleId").GetString());
        run.GetProperty("tool").GetProperty("driver").GetProperty("rules")[0].GetProperty("helpUri").GetString()
            .Should().Be("https://cwe.mitre.org/data/definitions/89.html");
    }

    [Theory]
    [InlineData(SecuritySeverity.Critical, "error", "9.5")]
    [InlineData(SecuritySeverity.High, "error", "8.0")]
    [InlineData(SecuritySeverity.Medium, "warning", "5.5")]
    [InlineData(SecuritySeverity.Low, "note", "2.0")]
    [InlineData(SecuritySeverity.Informational, "note", "0.0")]
    public void The_level_and_score_follow_the_severity(SecuritySeverity severity, string level, string score)
    {
        var result = Run(Scan(Finding("F1", "x.check", severity))).GetProperty("results")[0];
        result.GetProperty("level").GetString().Should().Be(level);
        result.GetProperty("properties").GetProperty("security-severity").GetString().Should().Be(score);
    }

    [Fact]
    public void A_finding_carries_its_fingerprint_and_its_address_relative_to_the_application()
    {
        var run = Run(Scan(Finding("F1", "x.check", SecuritySeverity.High, endpoint: "/api/orders/{id}")));
        run.GetProperty("originalUriBaseIds").GetProperty("APP").GetProperty("uri").GetString().Should().Be("https://app.test/");
        var result = run.GetProperty("results")[0];
        result.GetProperty("partialFingerprints").GetProperty("qanxtFingerprint/v1").GetString().Should().Be("fp-F1");
        var artifact = result.GetProperty("locations")[0].GetProperty("physicalLocation").GetProperty("artifactLocation");
        artifact.GetProperty("uri").GetString().Should().Be("api/orders/{id}");
        artifact.GetProperty("uriBaseId").GetString().Should().Be("APP");
        result.GetProperty("webRequest").GetProperty("method").GetString().Should().Be("POST");
    }

    [Fact]
    public void An_address_on_another_host_stays_absolute_and_a_finding_with_none_has_no_location()
    {
        var results = Run(Scan(Finding("F1", "x.check", SecuritySeverity.High, endpoint: "https://cdn.other.test/lib.js"),
            Finding("F2", "y.check", SecuritySeverity.Low, endpoint: null))).GetProperty("results");
        var artifact = results[0].GetProperty("locations")[0].GetProperty("physicalLocation").GetProperty("artifactLocation");
        artifact.GetProperty("uri").GetString().Should().Be("https://cdn.other.test/lib.js");
        artifact.TryGetProperty("uriBaseId", out _).Should().BeFalse();
        results[1].TryGetProperty("locations", out _).Should().BeFalse("a web finding with no address has no location, and none is invented");
    }

    [Fact]
    public void An_absolute_address_on_the_applications_own_host_is_made_relative_to_it()
    {
        var artifact = Run(Scan(Finding("F1", "x.check", SecuritySeverity.High, endpoint: "https://app.test/api/me")))
            .GetProperty("results")[0].GetProperty("locations")[0].GetProperty("physicalLocation").GetProperty("artifactLocation");
        artifact.GetProperty("uri").GetString().Should().Be("api/me");
        artifact.GetProperty("uriBaseId").GetString().Should().Be("APP");
    }

    [Fact]
    public void A_set_aside_finding_is_suppressed_with_its_note_and_a_resolved_one_is_left_out()
    {
        var results = Run(Scan(
            Finding("F1", "x.check", SecuritySeverity.High, SecurityFindingStatus.FalsePositive, note: "Served by the CDN, not us"),
            Finding("F2", "x.check", SecuritySeverity.High, SecurityFindingStatus.Accepted),
            Finding("F3", "x.check", SecuritySeverity.High, SecurityFindingStatus.Resolved),
            Finding("F4", "x.check", SecuritySeverity.High))).GetProperty("results").EnumerateArray().ToList();
        results.Select(r => r.GetProperty("properties").GetProperty("reference").GetString()).Should().BeEquivalentTo("F1", "F2", "F4");
        var byRef = results.ToDictionary(r => r.GetProperty("properties").GetProperty("reference").GetString()!);
        byRef["F1"].GetProperty("suppressions")[0].GetProperty("justification").GetString().Should().Be("Marked a false positive: Served by the CDN, not us");
        byRef["F2"].GetProperty("suppressions")[0].GetProperty("justification").GetString().Should().Be("Risk accepted.");
        byRef["F4"].TryGetProperty("suppressions", out _).Should().BeFalse();
    }

    [Fact]
    public void The_run_says_how_many_checks_ran_so_an_empty_result_list_is_not_read_as_clean()
    {
        var invocation = Run(Scan()).GetProperty("invocations")[0];
        invocation.GetProperty("executionSuccessful").GetBoolean().Should().BeTrue();
        invocation.GetProperty("properties").GetProperty("checksRun").GetInt32().Should().Be(13);
        invocation.GetProperty("properties").GetProperty("checksSkipped").GetInt32().Should().Be(19);
        invocation.GetProperty("properties").GetProperty("gate").GetString().Should().Be("Review");
    }

    [Fact]
    public void A_scan_that_failed_says_so_as_an_error_notification()
    {
        var failed = Scan() with { Status = "failed", ErrorMessage = "No worker reported this scan." };
        var invocation = Run(failed).GetProperty("invocations")[0];
        invocation.GetProperty("executionSuccessful").GetBoolean().Should().BeFalse();
        invocation.GetProperty("toolExecutionNotifications")[0].GetProperty("message").GetProperty("text").GetString().Should().Be("No worker reported this scan.");
    }
}

/// <summary>The same scan as a workbook: a sheet of what the scan did and a row per finding, by severity.</summary>
public class ScanAsWorkbookTests
{
    private static readonly DateTimeOffset At = new(2026, 12, 22, 10, 0, 0, TimeSpan.Zero);

    private static SecurityFindingSummary Finding(string reference, SecuritySeverity severity, SecurityFindingStatus status) => new(
        Guid.NewGuid(), reference, "fp-" + reference, "passive.headers", $"Title {reference}", severity, SecurityConfidence.High, status,
        "CWE-693", "A05:2021", null, "/settings", null, "customer", At, At, null, null, "a note", null, true, false, null,
        HttpMethod: "GET", TestId: "passive.headers", Description: "What was seen.", Remediation: "How to fix it.", ReproductionSteps: "curl -I /settings");

    [Fact]
    public void Every_finding_is_a_row_by_severity_with_its_fix_and_the_scan_sheet_says_how_many_checks_ran()
    {
        var scan = new SecurityScanSummary(Guid.NewGuid(), "SEC-7", Guid.NewGuid(), Guid.NewGuid(), null, SecurityProfile.Standard, "completed", null,
            10, 2, 13, 19, At, At, 1, new[] { Finding("F1", SecuritySeverity.Low, SecurityFindingStatus.Confirmed), Finding("F2", SecuritySeverity.High, SecurityFindingStatus.FalsePositive) },
            new SecurityGateResult(SecurityGateOutcome.Review, "s", Array.Empty<SecurityGateRuleResult>(), Array.Empty<string>()));
        var sheets = SecurityScanWorkbook.Sheets(scan, "Portal", "https://app.test");
        var summary = sheets[0].Rows.ToDictionary(r => (string)r[0]!, r => r[1]);
        (summary["Checks run"], summary["Checks skipped"], summary["Findings"]).Should().Be((13, 19, 2));
        var findings = sheets[1];
        findings.Rows.Select(r => r[0]).Should().Equal("F2", "F1");
        var row = findings.Rows[0];
        row[Array.IndexOf(SecurityScanWorkbook.FindingColumns, "Status")].Should().Be("FalsePositive", "a set-aside finding is listed with its status");
        row[Array.IndexOf(SecurityScanWorkbook.FindingColumns, "How to fix it")].Should().Be("How to fix it.");
        row[Array.IndexOf(SecurityScanWorkbook.FindingColumns, "How to see it again")].Should().Be("curl -I /settings");
        row[Array.IndexOf(SecurityScanWorkbook.FindingColumns, "Note")].Should().Be("a note");
        findings.Rows.Should().OnlyContain(r => r.Count == SecurityScanWorkbook.FindingColumns.Length);
    }
}
