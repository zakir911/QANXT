using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>E2E-004 / TSC-003: `lifecycle` names how a record is created and each move through its states.</summary>
public class LifecycleStatementTests
{
    private static readonly IReadOnlySet<string> Accounts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static OwnerExpectations.Design Plan(string text)
        => OwnerExpectations.Plan(OwnerExpectations.Parse(text), "http://shop.test/", true, Accounts, "c.okafor");

    private const string Line = "lifecycle /orders/new \"Customer\" with \"Amount\" = \"5\" press \"Save\" then \"Approve\" shows \"Approved\", \"Ship\" shows \"Shipped\", \"Archive\" shows \"Archived\"";

    [Fact]
    public void The_test_carries_the_creation_and_every_move_in_order()
    {
        var test = Plan(Line).Tests.Single();
        test.Technique.Should().Be("owner-lifecycle");
        test.Category.Should().Be(TestCategory.Workflow);
        test.Name.Should().Be("A record created on /orders/new goes created → Approved → Shipped → Archived");
        var v = JsonDocument.Parse(test.Steps.Single(s => s.Action == BrowserActionType.AssertLifecycle).Value!).RootElement;
        v.GetProperty("create").GetString().Should().Be("http://shop.test/orders/new");
        v.GetProperty("press").GetString().Should().Be("Save");
        v.GetProperty("with").EnumerateArray().Single().GetProperty("value").GetString().Should().Be("5");
        v.GetProperty("steps").EnumerateArray().Select(s => $"{s.GetProperty("press").GetString()}>{s.GetProperty("shows").GetString()}")
            .Should().Equal("Approve>Approved", "Ship>Shipped", "Archive>Archived");
    }

    [Fact]
    public void With_no_lifecycle_stated_the_plan_says_it_needs_review()
    {
        const string gap = "the whole life of a record: create, change, use, close, archive";
        Plan("search /x \"a\" finds \"b\"").Gaps.Should().ContainSingle(g => g.Missing == gap && g.Reason.StartsWith("Needs review"));
        Plan(Line).Gaps.Should().NotContain(g => g.Missing == gap);
    }

    [Theory]
    [InlineData("lifecycle /o Customer press \"Save\" then \"Approve\" shows \"Approved\"", "Write the record's creation")]
    [InlineData("lifecycle /o \"C\" press \"Save\" then Approve shows Approved", "Write each move")]
    [InlineData("lifecycle /o \"C\" press \"Save\" then \"Approve\" shows \"Done\" and \"Ship\" shows \"Shipped\"", "Write each move")]
    [InlineData("lifecycle /o \"C\" press \"Save\" then \"Approve\" shows \"Done\", \"Ship\" shows \"done\"", "Each state must show a different word")]
    [InlineData("lifecycle /o \"C\" press \"Save\"", "Write it as: lifecycle")]
    public void A_line_that_cannot_be_tested_is_a_problem(string line, string why)
        => OwnerExpectations.Parse(line).Problems.Should().ContainSingle(p => p.Reason.StartsWith(why));

    [Fact]
    public void A_screen_named_by_its_shape_is_a_gap()
        => Plan("lifecycle /customers/{id}/orders/new \"C\" press \"Save\" then \"Approve\" shows \"Approved\"").Gaps
            .Should().ContainSingle(g => g.Missing.StartsWith("the life of a record created on") && g.Reason.Contains("{placeholder}"));
}
