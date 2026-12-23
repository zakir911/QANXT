using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>
/// API-015: the owner's role matrix reaches endpoints as well as screens, each stated cell is a
/// test run as its account, and each cell nobody stated is named as needing review.
/// </summary>
public class WhoMayCallWhichEndpointTests
{
    private static readonly HashSet<string> Accounts = new(StringComparer.OrdinalIgnoreCase) { "teller duarte", "supervisor vance" };
    private static OwnerExpectations.Design Plan(string text)
        => OwnerExpectations.Plan(OwnerExpectations.Parse(text), "https://bank.test", hasSignIn: true, Accounts, "c.okafor");

    private const string Matrix = """
        access teller duarte GET /api/admin/accounts refused
        access supervisor vance GET /api/admin/accounts allowed
        access primary HEAD /api/admin/accounts refused
        """;

    [Fact]
    public void An_endpoint_line_becomes_a_call_with_the_accounts_own_session()
    {
        var design = Plan(Matrix);
        var teller = design.Tests.Single(t => t.Key == "owner:access:teller-duarte:get:/api/admin/accounts:refused");
        teller.RunAsAccount.Should().Be("teller duarte");
        teller.Priority.Should().Be(TestPriority.Critical);
        var step = teller.Steps.Single();
        step.Action.Should().Be(BrowserActionType.AssertAccess);
        step.Value.Should().Be("{\"expect\":\"refused\",\"path\":\"/api/admin/accounts\",\"method\":\"GET\"}");
        design.Tests.Single(t => t.Key.Contains(":supervisor-vance:get:")).Steps.Single().Value.Should().Contain("\"expect\":\"allowed\"");
    }

    [Fact]
    public void A_refusal_pairs_only_with_an_allowance_on_the_same_method()
    {
        var design = Plan(Matrix);
        design.Tests.Should().NotContain(t => t.Key.Contains(":head:"), "nobody is stated to be allowed HEAD, so the refusal would prove nothing");
        design.Gaps.Should().Contain(g => g.Reason.Contains("not paired") && g.Reason.Contains("endpoint"));
    }

    [Fact]
    public void Each_cell_nobody_stated_is_named_with_the_accounts_left_out()
    {
        var gaps = Plan(Matrix).Gaps.Where(g => g.Reason.StartsWith("Needs review")).ToList();
        gaps.Should().Contain(g => g.Missing == "access to GET /api/admin/accounts for primary");
        gaps.Should().Contain(g => g.Missing == "access to HEAD /api/admin/accounts for supervisor vance, teller duarte");
        gaps.Single(g => g.Missing.StartsWith("access to GET")).Action.Should().Be("Add: access primary GET /api/admin/accounts allowed|refused");
    }

    [Fact]
    public void The_primary_written_by_its_username_fills_its_own_cell()
        => Plan(Matrix + "\naccess c.okafor GET /api/admin/accounts refused").Gaps
            .Should().NotContain(g => g.Missing == "access to GET /api/admin/accounts for primary");

    [Theory]
    [InlineData("access teller duarte POST /api/admin/accounts refused", "Only GET and HEAD")]
    [InlineData("access teller duarte GET /api/admin \"Freeze\" withheld", "has no controls")]
    [InlineData("access teller duarte GET /api/admin withheld", "has no controls")]
    public void A_write_or_a_control_on_an_endpoint_is_refused_with_its_reason(string line, string reason)
    {
        var statements = OwnerExpectations.Parse(line);
        statements.Accesses.Should().BeEmpty();
        statements.Problems.Single().Reason.Should().Contain(reason);
    }

    [Fact]
    public void A_screen_line_still_reads_as_a_screen()
    {
        var access = OwnerExpectations.Parse("access teller duarte /admin refused").Accesses.Single();
        (access.Account, access.Path, access.Method).Should().Be(("teller duarte", "/admin", (string?)null));
    }
}
