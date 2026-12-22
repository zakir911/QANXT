using System.IO.Compression;
using System.Text;
using FluentAssertions;
using QaNxt.Application.Reporting;
using QaNxt.Domain.Evidence;
using Xunit;

namespace QaNxt.UnitTests.Reporting;

public class RunBugReportRendererTests
{
    private static readonly byte[] Png = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==");

    private static ReportArtifact Shot(string name, string caption) =>
        new(Guid.NewGuid(), "screenshot", name, "image/png", Png.Length, caption, $"key/{name}");

    internal static RunBugReport Report(string actual = "Expected the submission to be refused, but it was accepted.",
        string? pageUrl = "http://app.test/register", string? response = "{\"ok\":true}")
    {
        var run = new ReportRun(Guid.NewGuid(), "Nightly regression", "Retail", "Staging", "http://app.test",
            new[] { new ReportApplication("Shop", "http://app.test") }, "Manual", "Chromium", "141.0",
            DateTimeOffset.Parse("2026-10-12T10:00:00Z"), DateTimeOffset.Parse("2026-10-12T10:05:00Z"), 300_000, "Failed",
            10, 8, 2, 0, 0, "abc123", "main", null, null, null);
        var steps = new[]
        {
            new ReportStep(1, "Open Create an account", "http://app.test/register", "passed", null, false),
            new ReportStep(2, "Enter \"17\" in Age", null, "passed", null, false),
            new ReportStep(3, "Confirm 17 was refused", null, "failed", actual, true)
        };
        var bug = new ReportBug("BUG-01", Guid.NewGuid(), "DEF-0001", "Proposed", "Create an account: accepts an invalid age", "Major", "High", "Boundary values",
            "Application defect", 70, "Shop", pageUrl, "Create an account", "age", "POST /register", "Chromium", "141.0", "1440x900 (default)",
            DateTimeOffset.Parse("2026-10-12T10:01:00Z"), 2, null, "Found by TC-0001.", steps,
            new Dictionary<string, string> { ["age"] = "17", ["notes"] = new string('L', 5000) },
            "The form is refused.", actual, steps[2], "500 Internal Server Error\nat handler (server.js:10:5)", "Add the validation to the server.",
            new[] { new ReportExchange("POST", "http://app.test/register", 200, 120, "content-type: application/x-www-form-urlencoded", "age=17", response, null) },
            "curl -i -X POST 'http://app.test/register'", Array.Empty<ReportConsoleLine>(), Array.Empty<ReportA11yViolation>(),
            new[] { Shot("step-3-failure.png", "The page when step 3 failed"), Shot("step-3-failure.png", "TC-0002: The page when step 3 failed") },
            new[] { new ReportArtifact(Guid.NewGuid(), "trace", "trace.zip", "application/zip", 3, "Playwright trace", "key/trace.zip") },
            new[] { new ReportAffectedTest("TC-0001", "refuses 17", "age", "min-1", actual, null, Guid.NewGuid()) },
            "Re-run TC-0001.", Guid.NewGuid(), null);
        return new RunBugReport(run, new[] { bug },
            new[] { new ReportOtherFailure("TC-0009", "Profile opens", "Locator change", "No element matched.", "QA", Guid.NewGuid()) },
            Array.Empty<ReportFlakyTest>(), new[] { new ReportSkipGroup("Runs only in Firefox", 2, new[] { "TC-0010", "TC-0011" }) },
            DateTimeOffset.Parse("2026-10-12T10:06:00Z"));
    }

    private static Task<byte[]?> Read(ReportArtifact artifact, CancellationToken ct)
        => Task.FromResult<byte[]?>(artifact.Kind == "trace" ? new byte[] { 1, 2, 3 } : Png);

    [Fact]
    public async Task The_html_report_is_one_file_with_its_screenshots_inside_it()
    {
        var html = await RunBugReportRenderer.HtmlAsync(Report(), Read);

        html.Should().Contain("BUG-01").And.Contain("DEF-0001").And.Contain("Enter &quot;17&quot; in Age").And.Contain("← fails here")
            .And.Contain("Steps to reproduce").And.Contain("How to fix it").And.Contain("Verify the fix")
            .And.Contain("Not bugs in the application (1 failed test)").And.Contain("TC-0009");
        html.Should().Contain("data:image/png;base64,");
        html.Should().Contain("What the page showed").And.Contain("at handler (server.js:10:5)");
        html.Should().NotContain("src=\"http", "nothing is loaded from outside the file");
        html.Should().Contain("&quot;L&quot; &#215; 5000", "a 5000-character value is described, not printed");
        html.Should().Contain("alt=\"TC-0002: The page when step 3 failed\"");
    }

    [Fact]
    public async Task Content_from_the_application_under_test_cannot_run_in_the_report()
    {
        var hostile = Report(actual: "<script>alert(1)</script> was reflected", pageUrl: "javascript:alert(1)", response: "<img src=x onerror=alert(1)>");
        var html = await RunBugReportRenderer.HtmlAsync(hostile, Read);

        html.Should().NotContain("<script>alert(1)</script>").And.NotContain("<img src=x onerror").And.NotContain("href=\"javascript:");
        html.Should().Contain("&lt;script&gt;alert(1)&lt;/script&gt;");
    }

    [Fact]
    public async Task The_evidence_pack_holds_the_report_in_three_forms_and_every_file_it_refers_to()
    {
        var bytes = await RunBugReportRenderer.ZipAsync(Report(), Read);
        using var zip = new ZipArchive(new MemoryStream(bytes));
        var names = zip.Entries.Select(e => e.FullName).ToList();

        names.Should().Contain(new[] { "bug-report.html", "bug-report.md", "bug-report.json", "README.txt", "evidence/BUG-01/trace.zip", "evidence/BUG-01/step-3-failure.png" });
        names.Should().Contain(n => n.StartsWith("evidence/BUG-01/TC-0002"), "a second test's screenshot is named after it, never overwriting the first");

        string Text(string name) { using var reader = new StreamReader(zip.GetEntry(name)!.Open(), Encoding.UTF8); return reader.ReadToEnd(); }
        Text("bug-report.html").Should().Contain("src=\"evidence/BUG-01/step-3-failure.png\"").And.Contain("href=\"evidence/BUG-01/trace.zip\"");
        Text("bug-report.md").Should().Contain("![The page when step 3 failed](evidence/BUG-01/step-3-failure.png)").And.Contain("**← fails here**");
        Text("bug-report.json").Should().Contain("\"key\": \"BUG-01\"").And.NotContain("key/step-3-failure.png", "storage keys stay on the server");
        Text("README.txt").Should().Contain("npx playwright show-trace");
    }

    [Fact]
    public async Task Failures_with_one_cause_are_shown_once_with_every_test()
    {
        var report = Report();
        var hidden = Enumerable.Range(1, 94).Select(i => new ReportOtherFailure($"TC-{i:0000}", $"Contact form test {i}", "Test defect",
            "locator.click: Timeout 15000ms exceeded. The element is on the page but hidden, so nobody can use it.", "QA", Guid.NewGuid())).ToList();
        report = report with { NotProductBugs = hidden.Append(new ReportOtherFailure("TC-0999", "Profile opens", "Locator change", "No element matched.", "QA", Guid.NewGuid())).ToList() };

        var html = await RunBugReportRenderer.HtmlAsync(report, Read);
        html.Should().Contain("<summary>94 tests</summary>");
        System.Text.RegularExpressions.Regex.Matches(html, "on the page but hidden").Count.Should().Be(1, "one row for one cause");
        html.Should().Contain("personal or customer data");
    }

    [Fact]
    public async Task Every_report_names_the_accessibility_standard_and_says_it_is_evidence_not_certification()
    {
        var html = await RunBugReportRenderer.HtmlAsync(Report(), Read);
        html.Should().Contain("WCAG 2.2 level AA").And.Contain("test evidence, not a legal, compliance or accessibility certification");
        RunBugReportRenderer.Markdown(Report(), _ => null).Should().Contain("WCAG 2.2 level AA");
    }

    [Fact]
    public async Task Every_bug_names_its_testing_type_and_the_report_says_which_types_passed()
    {
        var security = Report().Bugs[0] with
        {
            Key = "BUG-02", Category = "Security scan", Title = "Reflected cross-site scripting in q", Severity = "High",
            AffectedTests = Array.Empty<ReportAffectedTest>(), Screenshots = Array.Empty<ReportArtifact>()
        };
        var report = Report() with
        {
            Bugs = new[] { Report().Bugs[0], security },
            ByTestingType = new[]
            {
                new ReportTypeResult("Boundary values", 12, 11, 1, 0, 1, "Failed"),
                new ReportTypeResult("Functional", 8, 8, 0, 0, 0, "Passed"),
                new ReportTypeResult("Security scan", 40, 39, 1, 0, 1, "Failed")
            },
            Security = new ReportSecurityScan("SEC-0001", "completed", "Standard", 40, 0, 2, 1, null)
        };

        var html = await RunBugReportRenderer.HtmlAsync(report, Read);
        html.Should().Contain("Results by testing type").And.Contain("<span class=\"verdict good\">Passed</span>").And.Contain("<span class=\"verdict bad\">Failed</span>");
        html.Should().Contain("Testing type: Boundary values").And.Contain("Testing type: Security scan");
        html.Should().Contain("Security scan SEC-0001").And.Contain("sev-high");

        var markdown = RunBugReportRenderer.Markdown(report, _ => null);
        markdown.Should().Contain("| Security scan | Failed | 40 | 39 | 1 | 0 | 1 |").And.Contain("**Testing type:** Security scan");
        markdown.Should().NotContain("Affected tests (0)", "a security finding has no failing test to list");
    }

    [Fact]
    public void The_text_a_page_showed_is_read_without_its_markup_scripts_or_styles()
    {
        var text = RunBugReportService.VisibleText(
            "<html><head><title>x</title><style>p{}</style></head><body><h1>500 Internal Server Error</h1><script>var s=1</script>"
            + "<pre>Error: boom\n    at handler (server.js:10:5)</pre><p>Tom &amp; Jerry</p></body></html>");
        text.Should().Be("500 Internal Server Error\nError: boom\nat handler (server.js:10:5)\nTom & Jerry");
    }

    [Fact]
    public void A_request_is_replayed_with_its_body_and_quotes_escaped()
    {
        var curl = RunBugReportService.Curl(new NetworkEvent
        {
            Method = "POST", Url = "http://app.test/register", RequestBodyExcerpt = "name=O'Brien&password=hunter22",
            RequestHeadersJson = "{\"content-type\":\"application/x-www-form-urlencoded\"}"
        })!;

        curl.Should().StartWith("curl -i -X POST 'http://app.test/register'");
        curl.Should().Contain("-H 'Content-Type: application/x-www-form-urlencoded'");
        curl.Should().Contain("O'\\''Brien", "a single quote cannot end the shell argument early");
        curl.Should().NotContain("hunter22", "a password in the body is masked");
    }

    [Fact]
    public void An_anti_forgery_token_is_masked_in_a_replayed_request()
    {
        var curl = RunBugReportService.Curl(new NetworkEvent
        {
            Method = "POST", Url = "http://app.test/contact", RequestBodyExcerpt = "_csrf=fl-csrf-7c1e9a&subject=Hello&message=null"
        })!;
        curl.Should().Contain("_csrf=***REDACTED***&subject=Hello&message=null");

        var json = RunBugReportService.Curl(new NetworkEvent
        {
            Method = "POST", Url = "http://app.test/api", RequestBodyExcerpt = "{\"csrfToken\":\"abc123\",\"name\":\"x\"}"
        })!;
        json.Should().NotContain("abc123").And.Contain("\"name\":\"x\"");
    }

    [Fact]
    public async Task The_report_opens_with_what_to_fix_and_never_adds_failures_that_were_not_the_application()
    {
        var report = Report();
        var suggestion = report.Bugs[0] with
        {
            Key = "BUG-02", Title = "Contrast is low in the footer", Severity = "Trivial", Category = "Accessibility",
            AffectedTests = Array.Empty<ReportAffectedTest>()
        };
        var unsure = report.Bugs[0] with { Key = "BUG-03", Title = "Saving shows no confirmation", Confidence = 55 };
        var others = Enumerable.Range(1, 87).Select(i => new ReportOtherFailure($"TC-{i:0000}", $"Settings test {i}", "Test defect",
            "The test could not tell which of 4 matching elements to use.", "QA", Guid.NewGuid())).ToList();
        report = report with
        {
            Run = report.Run with { Total = 120, Passed = 10, Failed = 110 },
            Bugs = new[] { report.Bugs[0], suggestion, unsure }, NotProductBugs = others
        };

        var html = await RunBugReportRenderer.HtmlAsync(report, Read);
        var lede = System.Text.RegularExpressions.Regex.Match(html, "<p class=\"lede\">(.*?)</p>").Groups[1].Value;
        lede.Should().StartWith("1 bug to fix and 2 findings worth checking");
        lede.Should().Contain("87 failed for reasons that are not the application").And.NotContain("110");

        html.Should().Contain("Bugs to fix (1)").And.Contain("Worth checking (2)");
        html.IndexOf("Bugs to fix (1)").Should().BeLessThan(html.IndexOf("About this run"), "the verdict comes before the run's particulars");
        var fixTable = html[html.IndexOf("Bugs to fix (1)")..html.IndexOf("Worth checking (2)")];
        fixTable.Should().Contain("BUG-01").And.NotContain("BUG-02").And.NotContain("BUG-03");
        html.Should().Contain("<article class=\"bug check\" id=\"BUG-02\">").And.Contain("<article class=\"bug check\" id=\"BUG-03\">")
            .And.Contain("<article class=\"bug\" id=\"BUG-01\">");

        var first = html[html.IndexOf("<article class=\"bug\" id=\"BUG-01\">")..];
        first.IndexOf("<h3>Expected</h3>").Should().BeLessThan(first.IndexOf("Steps to reproduce"), "what is wrong is said before how to get there");
        first.IndexOf("<details class=\"evidence\">").Should().BeLessThan(first.IndexOf("API exchange"), "request bodies are folded away");
        first.IndexOf("<details class=\"evidence\">").Should().BeLessThan(first.IndexOf("What the page showed"));
    }
}
