using FluentAssertions;
using QaNxt.Application.Compliance;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Security;
using Xunit;

namespace QaNxt.UnitTests.Compliance;

/// <summary>CMP-015: a clause's status is never stronger than its evidence.</summary>
public class ComplianceTests
{
    private static readonly ComplianceClause Mixed = new("X", "Mixed", ["SqlInjection"], [BrowserActionType.AssertNoPreTickedConsent]);
    private static readonly ComplianceClause FindingsOnly = new("Y", "Findings", ["SqlInjection"], []);
    private static readonly ComplianceClause ChecksOnly = new("Z", "Checks", [], [BrowserActionType.AssertNoPreTickedConsent]);
    private static readonly Dictionary<string, int> NoFindings = new();
    private static readonly Dictionary<BrowserActionType, (int, int)> NoRuns = new();
    private static Dictionary<BrowserActionType, (int, int)> Consent(int passed, int failed) => new() { [BrowserActionType.AssertNoPreTickedConsent] = (passed, failed) };

    [Fact]
    public void An_open_finding_fails_the_clause_even_beside_passing_checks()
    {
        var status = ComplianceService.Judge(Mixed, new Dictionary<string, int> { ["SqlInjection"] = 2 }, true, Consent(3, 0));
        status.Status.Should().Be("failing");
        status.Evidence.Should().Contain("2 open SqlInjection finding(s)");
    }

    [Fact]
    public void A_failed_browser_check_fails_the_clause()
        => ComplianceService.Judge(ChecksOnly, NoFindings, true, Consent(5, 1)).Status.Should().Be("failing");

    [Fact]
    public void Passing_browser_checks_pass_the_clause()
    {
        var status = ComplianceService.Judge(ChecksOnly, NoFindings, false, Consent(2, 0));
        status.Status.Should().Be("passing");
        status.Evidence.Should().ContainSingle().Which.Should().Contain("2 passed");
    }

    [Fact]
    public void Passing_checks_with_no_scan_say_the_scan_evidence_is_missing()
        => ComplianceService.Judge(Mixed, NoFindings, false, Consent(1, 0)).Explanation.Should().Contain("No security scan has run");

    [Fact]
    public void Passing_checks_after_a_scan_say_nothing_about_a_missing_scan()
        => ComplianceService.Judge(Mixed, NoFindings, true, Consent(1, 0)).Explanation.Should().Be("Its browser checks passed and nothing open contradicts it.");

    [Fact]
    public void No_finding_after_a_scan_is_not_a_pass()
    {
        var status = ComplianceService.Judge(FindingsOnly, NoFindings, true, NoRuns);
        status.Status.Should().Be("no-finding");
        status.Explanation.Should().Contain("not a pass");
    }

    [Fact]
    public void Without_a_scan_or_a_run_the_clause_is_not_tested()
    {
        ComplianceService.Judge(FindingsOnly, NoFindings, false, NoRuns).Status.Should().Be("not-tested");
        ComplianceService.Judge(ChecksOnly, NoFindings, true, NoRuns).Status.Should().Be("not-tested");
        ComplianceService.Judge(ChecksOnly, NoFindings, true, Consent(0, 0)).Status.Should().Be("not-tested");
    }

    [Fact]
    public void A_finding_of_another_kind_does_not_touch_the_clause()
        => ComplianceService.Judge(FindingsOnly, new Dictionary<string, int> { ["StoredXSS"] = 4 }, true, NoRuns).Status.Should().Be("no-finding");

    [Fact]
    public void A_person_check_stays_a_person_check_whatever_was_found()
    {
        var clause = new ComplianceClause("P", "Retention", [], [], "Needs storage.");
        var status = ComplianceService.Judge(clause, new Dictionary<string, int> { ["SqlInjection"] = 1 }, true, Consent(0, 3));
        (status.Status, status.Explanation).Should().Be(("person-check", "Needs storage."));
    }

    [Fact]
    public void Every_pack_names_its_edition_and_every_clause_has_evidence_or_a_reason()
    {
        ComplianceService.Packs.Select(p => p.Id).Should().BeEquivalentTo(["gdpr", "dpdp", "ccpa", "pci-dss", "hipaa", "sox"]);
        foreach (var pack in ComplianceService.Packs)
        {
            pack.Version.Should().NotBeNullOrWhiteSpace();
            foreach (var clause in pack.Clauses)
                (clause.PersonCheck is not null ^ (clause.FindingCategories.Length + clause.BrowserChecks.Length > 0))
                    .Should().BeTrue($"{pack.Id} {clause.Id} must have evidence or a reason a person checks it, not both or neither");
        }
    }

    [Fact]
    public void Every_finding_category_a_clause_names_is_one_the_product_reports()
    {
        var known = QaNxt.Application.Security.SecurityPlainLanguage.Categories;
        var named = ComplianceService.Packs.SelectMany(p => p.Clauses).SelectMany(c => c.FindingCategories).Distinct();
        named.Where(c => !known.Contains(c)).Should().BeEmpty("a clause naming a category nothing reports could never fail");
    }
}
