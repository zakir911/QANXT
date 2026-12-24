using FluentAssertions;
using QaNxt.Application.Forms;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>E2E-003: `alternative "recording" for "critical flow"` names a recorded failure or
/// alternative path; a critical flow with none needs review.</summary>
public class AlternativeStatementTests
{
    private static readonly IReadOnlySet<string> Accounts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static OwnerExpectations.Design Plan(string text)
        => OwnerExpectations.Plan(OwnerExpectations.Parse(text), "http://shop.test/", true, Accounts, "c.okafor");

    private const string Missing = "the alternative and failure paths of the critical flow \"Pay a payee\"";

    [Fact]
    public void A_critical_flow_with_no_alternative_needs_review_and_one_with_an_alternative_does_not()
    {
        Plan("critical \"Pay a payee\"").Gaps.Should().ContainSingle(g => g.Missing == Missing && g.Reason.StartsWith("Needs review: line 1 names \"Pay a payee\" as critical"));
        var both = Plan("critical \"Pay a payee\"\nalternative \"Pay with a declined card\" for \"pay a PAYEE\"");
        both.Gaps.Should().NotContain(g => g.Missing == Missing);
        both.AlternativeTests.Should().ContainSingle(a => a.Name == "Pay with a declined card" && a.For == "pay a PAYEE" && a.Line == 2);
    }

    [Fact]
    public void An_alternative_of_a_flow_no_critical_line_names_is_a_gap_and_not_marked()
    {
        var design = Plan("alternative \"Pay with a declined card\" for \"Pay a payee\"");
        design.AlternativeTests.Should().BeEmpty();
        design.Gaps.Should().ContainSingle(g => g.Missing == "the alternative path \"Pay with a declined card\"" && g.Reason.Contains("which no critical line names"));
    }

    [Theory]
    [InlineData("alternative \"Pay a payee\" for \"pay a payee\"", "An alternative path is a different recording")]
    [InlineData("alternative \"Pay with a declined card\"", "Write it as: alternative")]
    public void A_line_that_cannot_be_used_is_a_problem(string line, string why)
        => OwnerExpectations.Parse(line).Problems.Should().ContainSingle(p => p.Reason.StartsWith(why));
}
