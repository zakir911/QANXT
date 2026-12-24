using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>FUN-034: `delete-parent` designs a test for the owner's rule on deleting a record others
/// depend on; with no rule stated, the plan says it needs review.</summary>
public class DeleteParentStatementTests
{
    private static readonly IReadOnlySet<string> Accounts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static OwnerExpectations.Design Plan(string text)
        => OwnerExpectations.Plan(OwnerExpectations.Parse(text), "http://shop.test/", true, Accounts, "c.okafor");

    [Theory]
    [InlineData("blocked", "Deleting /customers/c-9 is refused while /orders/o-77 depends on it")]
    [InlineData("cascade", "Deleting /customers/c-9 also deletes /orders/o-77")]
    public void The_test_carries_the_control_the_dependent_and_the_rule(string rule, string name)
    {
        var test = Plan($"delete-parent /customers/c-9 press \"Delete customer\" with child /orders/o-77 {rule}").Tests.Single();
        test.Name.Should().Be(name);
        test.Technique.Should().Be("owner-delete-parent");
        test.Tags.Should().Contain("destructive");
        test.Steps.Select(s => s.Action).Should().Equal(BrowserActionType.Navigate, BrowserActionType.AssertParentDelete);
        test.Steps[0].Url.Should().Be("http://shop.test/customers/c-9");
        var value = JsonDocument.Parse(test.Steps[1].Value!).RootElement;
        value.GetProperty("press").GetString().Should().Be("Delete customer");
        value.GetProperty("child").GetString().Should().Be("http://shop.test/orders/o-77");
        value.GetProperty("expect").GetString().Should().Be(rule);
    }

    [Fact]
    public void With_no_rule_stated_the_plan_says_it_needs_review()
    {
        Plan("search /x \"a\" finds \"b\"").Gaps.Should().ContainSingle(g => g.Missing == "deleting a record others depend on" && g.Reason.StartsWith("Needs review"));
        Plan("delete-parent /customers/c-9 press \"Delete\" with child /orders/o-77 blocked").Gaps
            .Should().NotContain(g => g.Missing == "deleting a record others depend on");
    }

    [Theory]
    [InlineData("delete-parent /customers/c-9 press \"Delete\" with child /customers/c-9 blocked", "The child is the record being deleted")]
    [InlineData("delete-parent /customers/c-9 press \"Delete\" with child /orders/o-77 maybe", "Write it as: delete-parent")]
    public void A_rule_that_cannot_be_tested_is_a_problem(string line, string why)
        => OwnerExpectations.Parse(line).Problems.Should().ContainSingle(p => p.Reason.StartsWith(why));

    [Fact]
    public void Addresses_named_by_their_shape_are_a_gap()
        => Plan("delete-parent /customers/{id} press \"Delete\" with child /orders/o-77 cascade").Gaps
            .Should().ContainSingle(g => g.Missing.StartsWith("deleting /customers/{id}"));
}
