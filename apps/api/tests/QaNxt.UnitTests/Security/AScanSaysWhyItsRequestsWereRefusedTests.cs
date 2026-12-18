using FluentAssertions;
using QaNxt.Application.Reporting;
using QaNxt.Application.Security;
using QaNxt.Domain.Security;
using Xunit;

namespace QaNxt.UnitTests.Security;

/// <summary>
/// IdentitySense's Standard scan ran 5 of 32 checks, said "120 requests blocked by the
/// authorised scope" and was reported as passed. Every refusal was the scope not permitting
/// active testing, the default, and nothing said so or how to change it. Reproduced on the
/// permits lab: 4 of 23 checks, 38 refusals, all ActiveTestingNotAllowed.
/// </summary>
public class AScanSaysWhyItsRequestsWereRefusedTests
{
    [Fact]
    public void Refusals_for_want_of_active_testing_say_so_and_where_to_change_it()
    {
        var text = ScopeRefusals.Explain(new Dictionary<SecurityDenialReason, int>
        {
            [SecurityDenialReason.ActiveTestingNotAllowed] = 38
        }, checksSkipped: 19)!;

        text.Should().Be("38 requests were refused by this application's security scope: 38 because the scope does not permit active testing. "
            + "19 checks could not run as a result, so this scan says nothing about what they cover. "
            + "To run them, open Security, choose Edit authorization and tick Active testing, once you are authorized to send probes to this application.");
    }

    [Fact]
    public void The_commonest_reason_leads_and_its_fix_is_the_one_given()
    {
        var text = ScopeRefusals.Explain(new Dictionary<SecurityDenialReason, int>
        {
            [SecurityDenialReason.ActiveTestingNotAllowed] = 2,
            [SecurityDenialReason.DomainNotAllowed] = 9
        }, checksSkipped: 0)!;

        text.Should().StartWith("11 requests were refused by this application's security scope: 9 because the address is on a domain the scope does not list; 2 because");
        text.Should().Contain("add their domains").And.NotContain("tick Active testing").And.NotContain("could not run");
    }

    [Fact]
    public void Nothing_refused_says_nothing()
        => ScopeRefusals.Explain(new Dictionary<SecurityDenialReason, int>(), 3).Should().BeNull();

    [Theory]
    [InlineData(SecurityProfile.Standard, false, true)]
    [InlineData(SecurityProfile.Deep, false, true)]
    [InlineData(SecurityProfile.Standard, true, false)]
    [InlineData(SecurityProfile.Passive, false, false)]
    public void A_launch_says_up_front_when_the_scope_will_refuse_its_probes(SecurityProfile profile, bool active, bool warns)
        => (ScopeRefusals.BeforeLaunch(profile, active) is not null).Should().Be(warns);

    [Fact]
    public async Task The_report_carries_the_explanation_beside_the_scan()
    {
        var report = QaNxt.UnitTests.Reporting.RunBugReportRendererTests.Report() with
        {
            ByTestingType = new[] { new ReportTypeResult("Security scan", 32, 5, 0, 27, 0, "Partly run") },
            Security = new ReportSecurityScan("SCAN-1", "completed", "Standard", 5, 27, 120, 0, null,
                "120 requests were refused by this application's security scope: 120 because the scope does not permit active testing.")
        };
        var html = await RunBugReportRenderer.HtmlAsync(report, (_, _) => Task.FromResult<byte[]?>(null));
        html.Should().Contain("<p class=\"notice stale\">120 requests were refused by this application").And.Contain("does not permit active testing");
        html.Should().NotContain("blocked by the authorised scope").And.Contain("<span class=\"verdict\">Partly run</span>");
        RunBugReportRenderer.Markdown(report, _ => null).Should().Contain("5 checks run, 27 skipped").And.Contain("does not permit active testing");
    }
}
