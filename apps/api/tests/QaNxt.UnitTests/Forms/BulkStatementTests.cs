using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>FUN-038: `bulk /listing select "a", "b" press "X" sets "Column" to "Value"` designs one
/// test that runs the action on exactly the named rows.</summary>
public class BulkStatementTests
{
    private static readonly IReadOnlySet<string> Accounts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static OwnerExpectations.Design Plan(string text)
        => OwnerExpectations.Plan(OwnerExpectations.Parse(text), "http://shop.test/", true, Accounts, "c.okafor");

    private const string Line = "bulk /orders select \"ord-1\", \"ord-10\" press \"Approve selected\" sets \"Status\" to \"Approved\"";

    [Fact]
    public void The_test_opens_the_listing_and_carries_the_rows_the_control_and_the_expected_value()
    {
        var test = Plan(Line).Tests.Single();
        test.Technique.Should().Be("owner-bulk");
        test.Tags.Should().Contain("destructive");
        test.Steps.Select(s => s.Action).Should().Equal(BrowserActionType.Navigate, BrowserActionType.AssertBulkAction);
        test.Steps[0].Url.Should().Be("http://shop.test/orders");
        var value = JsonDocument.Parse(test.Steps[1].Value!).RootElement;
        value.GetProperty("select").EnumerateArray().Select(e => e.GetString()).Should().Equal("ord-1", "ord-10");
        value.GetProperty("press").GetString().Should().Be("Approve selected");
        value.GetProperty("column").GetString().Should().Be("Status");
        value.GetProperty("to").GetString().Should().Be("Approved");
    }

    [Theory]
    [InlineData("bulk /orders select \"ord-1\" press \"Approve\" sets \"Status\" to \"Approved\"", "at least two rows")]
    [InlineData("bulk /orders select \"ord-1\", \"ORD-1\" press \"Approve\" sets \"Status\" to \"Approved\"", "selected twice")]
    [InlineData("bulk /orders select ord-1, ord-2 press Approve", "Write it as: bulk /listing")]
    public void A_selection_that_cannot_test_a_bulk_action_is_a_problem(string line, string why)
    {
        var s = OwnerExpectations.Parse(line);
        s.Bulks.Should().BeEmpty();
        s.Problems.Should().ContainSingle(p => p.Reason.Contains(why));
    }

    [Fact]
    public void A_listing_named_by_its_shape_is_a_gap()
        => Plan(Line.Replace("/orders", "/orders/{id}")).Gaps.Should().ContainSingle(g => g.Missing.Contains("\"Approve selected\" on /orders/{id}"));

    [Fact]
    public void A_file_with_only_a_bulk_line_states_something()
        => OwnerExpectations.Parse(Line).Any.Should().BeTrue();
}
