using System.Text.RegularExpressions;
using FluentAssertions;
using QaNxt.Application.Diagnosis;
using QaNxt.Application.Reporting;
using QaNxt.Application.Security;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Security;
using Xunit;

namespace QaNxt.UnitTests.Reporting;

/// <summary>
/// A bug or a finding is read by a tester, a developer and a manager, and each must be able to say
/// what is wrong and what to change without knowing the engine. Asked for after reading the bank's
/// reports: "'q' is concatenated into a SQL query" as a title, a business rule repeated three times
/// in one Actual, "Start from the failing step" as the only advice on every broken rule, and table
/// columns split mid-word ("Severit y", "CRITI CAL").
/// </summary>
public class BugsReadInPlainWordsTests
{
    private static readonly DateTimeOffset At = new(2026, 12, 21, 10, 0, 0, TimeSpan.Zero);

    // ---------- Security findings ----------

    /// <summary>Every category the engine can assign has plain words. A new check whose category
    /// is missing here would publish the engine's own title, which is the thing this replaces.</summary>
    [Fact]
    public void Every_category_the_security_engine_assigns_has_plain_words()
    {
        var engine = Path.Combine(RepoRoot(), "packages", "security-engine", "src");
        var categories = Directory.EnumerateFiles(engine, "*.mjs", SearchOption.AllDirectories)
            .SelectMany(file => Regex.Matches(File.ReadAllText(file), @"category: ?'([A-Za-z]+)'").Select(m => m.Groups[1].Value))
            .Distinct().ToList();

        categories.Should().HaveCountGreaterThan(60, "the engine source was read, not an empty folder");
        categories.Where(c => SecurityPlainLanguage.For(c) is null).Should().BeEmpty();
    }

    [Fact]
    public void Plain_words_are_plain_a_name_a_meaning_and_at_least_one_fix_step_each()
    {
        foreach (var category in SecurityPlainLanguage.Categories)
        {
            var plain = SecurityPlainLanguage.For(category)!;
            plain.Name.Should().NotBeNullOrWhiteSpace(category);
            plain.Name.Should().NotContain("CWE", category).And.NotContain("concatenated", category);
            plain.Meaning.Should().EndWith(".", category);
            plain.FixSteps.Should().NotBeEmpty(category).And.OnlyContain(step => step.EndsWith('.'), category);
        }
    }

    private static SecurityFindingSummary Finding(string category, string title, string? remediation) => new(
        Guid.NewGuid(), "SF-1", "fp", category, title, SecuritySeverity.Critical, SecurityConfidence.High, SecurityFindingStatus.Confirmed,
        "CWE-89", "A03:2021", null, "/payments/transfer?step=3&amount=1", "q", "customer", At, At, null, null,
        null, null, IsNew: true, IsRegression: false, EvidencePath: null, HttpMethod: "GET", TestId: "injection.sql",
        Description: "A quote in 'q' produced a database error.", Impact: "Data can be read.",
        Remediation: remediation, ReproductionSteps: null, SeverityExplanation: null);

    [Fact]
    public void A_finding_leads_with_its_plain_name_and_keeps_the_engine_title_beneath()
    {
        var f = Finding("SqlInjection", "'q' is concatenated into a SQL query", "Bind 'q' as a parameter in the search query.");

        f.PlainTitle.Should().Be("Attackers can run their own database commands");
        f.PlainExplanation.Should().Contain("Text typed into this field becomes part of a database query");
        f.FixSteps.Should().Contain(s => s.Contains("parameterised queries"));
    }

    [Fact]
    public void A_category_with_no_plain_words_falls_back_to_the_engine_text_rather_than_to_nothing()
    {
        var f = Finding("SomethingNew", "Engine title", "Engine fix.");

        f.PlainTitle.Should().Be("Engine title");
        f.PlainExplanation.Should().Be("Data can be read.");
        f.FixSteps.Should().Equal("Engine fix.");
        Finding("SomethingNew", "Engine title", null).FixSteps.Should().BeEmpty();
    }

    [Fact]
    public void The_security_report_shows_the_plain_name_numbered_fix_steps_and_the_finding_specific_advice()
    {
        var finding = Finding("SqlInjection", "'q' is concatenated into a SQL query", "Bind 'q' as a parameter in the search query.");
        var html = SecurityScanReport.Html(Scan(finding), "Bank", null, At);

        html.Should().Contain("<h2>Attackers can run their own database commands</h2>")
            .And.Contain("Technical name: &#39;q&#39; is concatenated into a SQL query")
            .And.Contain("<h3>In plain words</h3>")
            .And.Contain("<h3>How to fix it</h3><ol><li>Use parameterised queries")
            .And.Contain("<strong>For this finding:</strong> Bind &#39;q&#39; as a parameter in the search query.");
        // The plain name leads in the index too, with the engine's title in small print under it.
        var index = html[html.IndexOf("<table class=\"index findings\"", StringComparison.Ordinal)..html.IndexOf("</table>", StringComparison.Ordinal)];
        index.Should().Contain("<strong>Attackers can run their own database commands</strong>")
            .And.Contain("&#39;q&#39; is concatenated into a SQL query");
    }

    private static SecurityScanSummary Scan(SecurityFindingSummary finding) => new(
        Guid.NewGuid(), "SEC-0001", Guid.NewGuid(), Guid.NewGuid(), null, SecurityProfile.Standard, "completed", null,
        10, 0, 1, 0, At, At, 1000, new[] { finding },
        new SecurityGateResult(SecurityGateOutcome.Fail, "s", Array.Empty<SecurityGateRuleResult>(), Array.Empty<string>()),
        ChecksExecuted: new[] { "c" }, ChecksConfigured: new[] { "c" });

    // ---------- Table wrapping ----------

    /// <summary>
    /// <c>word-break: break-all</c> and <c>overflow-wrap: anywhere</c> on every cell let the
    /// browser size a column narrower than its longest word and then split every word to fit:
    /// "Severit y", "Te sts", "CRITI CAL". Only addresses may break anywhere; words wrap at spaces,
    /// and the short columns do not wrap at all.
    /// </summary>
    [Fact]
    public void Report_tables_wrap_words_at_spaces_and_only_addresses_break_mid_token()
    {
        var finding = Finding("SqlInjection", "t", null);
        var security = SecurityScanReport.Html(Scan(finding), "Bank", null, At);

        foreach (var css in new[] { Css(security) })
        {
            css.Should().NotContain("break-all");
            Regex.IsMatch(css, @"(^|[}\s])(th,td|td|th)\{[^}]*overflow-wrap:anywhere").Should().BeFalse("a whole cell may not break mid-word");
            css.Should().Contain("table-layout:fixed").And.Contain(".nowrap{white-space:nowrap}");
        }
        security.Should().Contain("<td class=\"nowrap\"><span class=\"sev sev-critical\">Critical</span></td>");
    }

    [Fact]
    public void The_run_report_index_keeps_short_columns_whole()
    {
        var source = File.ReadAllText(Path.Combine(RepoRoot(), "apps", "api", "src", "QaNxt.Application", "Reporting", "RunBugReportRenderer.cs"));
        var css = source[source.IndexOf("private const string Css", StringComparison.Ordinal)..];

        css.Should().NotContain("break-all").And.NotContain("th,td{text-align:left;vertical-align:top;padding:8px 10px;border-bottom:1px solid var(--line);overflow-wrap:anywhere}");
        css.Should().Contain("table.index{table-layout:fixed;").And.Contain(".scroll{overflow-x:auto}").And.Contain("td.where,td code{overflow-wrap:anywhere}");
        source.Should().Contain("<td class=\\\"nowrap\\\">{Badge(bug.Severity)}</td>")
            .And.Contain("<td class=\\\"nowrap\\\">{bug.AffectedTests.Count}</td>");
    }

    private static string Css(string html) => Regex.Match(html, "<style>(.*?)</style>", RegexOptions.Singleline).Groups[1].Value;

    // ---------- Business rules ----------

    [Fact]
    public void A_broken_calculation_rule_says_the_two_figures_in_words_and_does_not_repeat_the_rule()
    {
        var raw = "Credit interest accrues on a 360-day year, as the product terms state, not on 365. does not hold: "
            + "interestaccrued == balanceused * annualrate / 100 / 360 * daysaccrued → 56.81 == 57.6, which is out by 0.79 and the rule allows 0.01.";

        var actual = PlainLanguage.Actual(BrowserActionType.AssertBusinessRule, raw);

        actual.Should().Be("The figures on the screen do not satisfy the rule: 56.81 should equal 57.6, a difference of 0.79 where 0.01 is allowed. "
            + "The calculation checked was interestaccrued == balanceused * annualrate / 100 / 360 * daysaccrued.");
    }

    [Fact]
    public void A_broken_submission_rule_starts_at_what_happened()
    {
        var raw = "A payment amount below a penny is refused. A negative amount would move money the wrong way. — submitting payeeId=pay-1, "
            + "amount=-250.00 was accepted where the rule says it must be refused.";

        PlainLanguage.Actual(BrowserActionType.AssertBusinessRule, raw)
            .Should().Be("Submitting payeeId=pay-1, amount=-250.00 was accepted where the rule says it must be refused.");
        // The same text from any other step is not touched.
        PlainLanguage.Actual(BrowserActionType.AssertText, raw).Should().Be(raw);
    }

    [Theory]
    [InlineData("x — submitting a was accepted where the rule says it must be refused.", "Add the rule to the server-side handler")]
    [InlineData("x — submitting a was refused where the rule says it must be accepted.", "refused a submission your rule says is allowed")]
    [InlineData("x — it still changed what the application holds: y. The rule says it must stay unchanged.", "rolled back")]
    [InlineData("The figures on the screen do not satisfy the rule: 1 should equal 2.", "compare its formula with the rule")]
    public void A_broken_business_rule_gets_advice_for_the_way_it_broke(string actual, string advice)
        => RunBugReportService.BusinessRuleFix(actual).Should().Contain(advice);

    /// <summary>Through the step's own type, as the report asks it, not only the helper: the
    /// advice used to be "Start from the failing step" for every broken rule.</summary>
    [Fact]
    public void The_report_gives_a_broken_business_rule_its_advice_and_a_duplicate_its_idempotency_fix()
    {
        var testCase = new QaNxt.Domain.Testing.TestCase { Name = "rule", Reference = "TC-1", Tags = string.Empty };
        string Advice(BrowserActionType kind, string actual) => RunBugReportService.WhereToLook(
            new QaNxt.Domain.Testing.TestAction { Action = kind, Description = "the step" }, null, testCase, null, null, actual);

        Advice(BrowserActionType.AssertBusinessRule, "x — submitting a was accepted where the rule says it must be refused.")
            .Should().Contain("Add the rule to the server-side handler").And.NotContain("Start from the failing step");
        Advice(BrowserActionType.AssertRequests, "the server accepted the same submission when it was resubmitted (HTTP 200) and answered with a new reference, NW2")
            .Should().Contain("idempotency key");
    }

    [Theory]
    [InlineData("A payment amount below a penny is refused. More. — submitting x was accepted where the rule says it must be refused.",
        "breaks the business rule \"A payment amount below a penny is refused\" (the server accepted what it must refuse)")]
    [InlineData("A statement balances. does not hold: a == b → 1 == 2, which is out by 1 and the rule allows 0.01.",
        "breaks the business rule \"A statement balances\" (the figures shown do not match)")]
    public void A_broken_business_rule_is_titled_by_the_rule_and_how_it_broke(string raw, string title)
        => DefectService.BusinessRuleSymptom(raw).Should().Be(title);

    [Fact]
    public void The_rule_statement_is_the_owners_first_sentence()
    {
        PlainLanguage.RuleStatement("A payment amount below a penny is refused. A negative amount would move money. — submitting x was accepted.")
            .Should().Be("A payment amount below a penny is refused");
        PlainLanguage.RuleStatement("A statement balances. does not hold: a == b → 1 == 2, which is out by 1 and the rule allows 0.01.")
            .Should().Be("A statement balances");
    }

    // From this source file rather than the build output, which may be built anywhere.
    private static string RepoRoot([System.Runtime.CompilerServices.CallerFilePath] string here = "")
    {
        var dir = new DirectoryInfo(Path.GetDirectoryName(here)!);
        while (dir is not null && !Directory.Exists(Path.Combine(dir.FullName, "packages", "security-engine"))) dir = dir.Parent;
        return dir?.FullName ?? throw new DirectoryNotFoundException("repository root not found from " + here);
    }
}
