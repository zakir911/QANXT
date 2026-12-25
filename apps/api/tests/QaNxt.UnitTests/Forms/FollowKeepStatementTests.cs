using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>FUN-030 / INT-001: `follow` names how a record is created and every screen that must
/// show it. REG-014 / DEP-002: `keep` names a record created once and reopened on every later run.</summary>
public class FollowKeepStatementTests
{
    private static readonly IReadOnlySet<string> Accounts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static OwnerExpectations.Design Plan(string text)
        => OwnerExpectations.Plan(OwnerExpectations.Parse(text), "http://shop.test/", true, Accounts, "c.okafor");

    private const string Follow = "follow /orders/new \"Customer\" with \"Amount\" = \"12.50\", \"Region\" = \"North\" press \"Save order\" shows on /orders, /orders?q={value}, /invoices";
    private const string Keep = "keep a kept order /orders/new \"Customer\" with \"Amount\" = \"5\" press \"Save order\" edit \"Edit\" save \"Save order\"";

    [Fact]
    public void Follow_carries_the_creation_and_every_screen()
    {
        var test = Plan(Follow).Tests.Single();
        test.Technique.Should().Be("owner-follow");
        test.Tags.Should().Contain("destructive").And.Contain("integration");
        var step = test.Steps.Single();
        step.Action.Should().Be(BrowserActionType.AssertCreatedRecordFollows);
        var v = JsonDocument.Parse(step.Value!).RootElement;
        v.GetProperty("create").GetString().Should().Be("http://shop.test/orders/new");
        v.GetProperty("field").GetString().Should().Be("Customer");
        v.GetProperty("press").GetString().Should().Be("Save order");
        v.GetProperty("with").EnumerateArray().Select(w => $"{w.GetProperty("field").GetString()}={w.GetProperty("value").GetString()}").Should().Equal("Amount=12.50", "Region=North");
        v.GetProperty("shows").EnumerateArray().Select(x => x.GetString()).Should().Equal("http://shop.test/orders", "http://shop.test/orders?q={value}", "http://shop.test/invoices");
    }

    [Fact]
    public void Keep_carries_the_name_the_creation_and_the_edit()
    {
        var test = Plan(Keep).Tests.Single();
        test.Technique.Should().Be("owner-keep");
        test.Category.Should().Be(TestCategory.Regression);
        var v = JsonDocument.Parse(test.Steps.Single(s => s.Action == BrowserActionType.AssertRecordKept).Value!).RootElement;
        v.GetProperty("name").GetString().Should().Be("a kept order");
        v.GetProperty("create").GetString().Should().Be("http://shop.test/orders/new");
        v.GetProperty("edit").GetProperty("press").GetString().Should().Be("Edit");
        v.GetProperty("edit").GetProperty("save").GetString().Should().Be("Save order");
        var read = JsonDocument.Parse(Plan("keep old order /orders/new \"Customer\" press \"Save\"").Tests.Single().Steps.Single().Value!).RootElement;
        (read.TryGetProperty("edit", out var edit) ? edit.ValueKind : JsonValueKind.Null).Should().Be(JsonValueKind.Null);
        read.GetProperty("with").GetArrayLength().Should().Be(0);
    }

    [Fact]
    public void With_neither_stated_each_is_listed_as_needing_review()
    {
        var none = Plan("search /x \"a\" finds \"b\"").Gaps;
        none.Should().ContainSingle(g => g.Missing == "where a created record must appear: lists, search, reports and other modules" && g.Reason.StartsWith("Needs review"));
        none.Should().ContainSingle(g => g.Missing == "records made on an earlier build, after an upgrade" && g.Reason.StartsWith("Needs review"));
        Plan(Follow).Gaps.Should().NotContain(g => g.Missing.StartsWith("where a created record"));
        Plan(Keep).Gaps.Should().NotContain(g => g.Missing.StartsWith("records made on an earlier build"));
    }

    [Theory]
    [InlineData("follow /orders/new Customer press \"Save\" shows on /orders", "Write the record's creation")]
    [InlineData("follow /orders/new \"Customer\" press \"Save\" shows on orders list", "List the screens")]
    [InlineData("follow /orders/new \"Customer\" press \"Save\" twice shows on /orders", "Write the record's creation")]
    [InlineData("follow /orders/new \"Customer\" press \"Save\"", "Write it as: follow")]
    [InlineData("keep old /orders/new Customer press \"Save\"", "Write the record's creation")]
    [InlineData("keep", "Write it as: keep")]
    public void A_line_that_cannot_be_tested_is_a_problem(string line, string why)
        => OwnerExpectations.Parse(line).Problems.Should().ContainSingle(p => p.Reason.StartsWith(why));

    [Fact]
    public void A_screen_named_by_its_shape_is_a_gap_but_the_marker_is_not()
    {
        Plan("follow /orders/new \"Customer\" press \"Save\" shows on /orders/{id}").Gaps.Should().ContainSingle(g => g.Missing.StartsWith("a record created on /orders/new") && g.Reason.Contains("{placeholder}"));
        Plan("follow /orders/new \"Customer\" press \"Save\" shows on /orders?q={value}").Tests.Should().ContainSingle();
    }
}
