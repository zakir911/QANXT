using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>INT-002: `affects` names the screens that depend on a record and what each shows after a
/// change; with none stated, the plan says it needs review.</summary>
public class AffectsStatementTests
{
    private static readonly IReadOnlySet<string> Accounts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static OwnerExpectations.Design Plan(string text)
        => OwnerExpectations.Plan(OwnerExpectations.Parse(text), "http://shop.test/", true, Accounts, "c.okafor");

    private const string Line = "affects /orders/o-1 press \"Cancel order\" then /invoices/inv-1 shows \"Void\" and /shipments/s-1 shows \"Cancelled and refunded\"";

    [Fact]
    public void Each_dependent_screen_is_carried_with_the_words_it_must_show()
    {
        var test = Plan(Line).Tests.Single();
        test.Technique.Should().Be("owner-affects");
        test.Tags.Should().Contain("destructive");
        test.Steps.Select(s => s.Action).Should().Equal(BrowserActionType.Navigate, BrowserActionType.AssertDependentsFollow);
        test.Steps[0].Url.Should().Be("http://shop.test/orders/o-1");
        var value = JsonDocument.Parse(test.Steps[1].Value!).RootElement;
        value.GetProperty("press").GetString().Should().Be("Cancel order");
        value.GetProperty("then").EnumerateArray().Select(t => $"{t.GetProperty("screen").GetString()}={t.GetProperty("shows").GetString()}")
            .Should().Equal("http://shop.test/invoices/inv-1=Void", "http://shop.test/shipments/s-1=Cancelled and refunded");
    }

    [Fact]
    public void With_no_dependents_stated_the_plan_says_it_needs_review()
    {
        Plan("search /x \"a\" finds \"b\"").Gaps.Should().ContainSingle(g => g.Missing == "the screens that depend on a record, after it changes" && g.Reason.StartsWith("Needs review"));
        Plan(Line).Gaps.Should().NotContain(g => g.Missing == "the screens that depend on a record, after it changes");
    }

    [Theory]
    [InlineData("affects /orders/o-1 press \"Cancel\" then /invoices/inv-1 says Void", "Write each dependent screen")]
    [InlineData("affects /orders/o-1 press \"Cancel\" then /orders/o-1 shows \"Cancelled\"", "A dependent screen is the record being changed")]
    [InlineData("affects /orders/o-1 \"Cancel\"", "Write it as: affects")]
    public void A_line_that_cannot_be_tested_is_a_problem(string line, string why)
        => OwnerExpectations.Parse(line).Problems.Should().ContainSingle(p => p.Reason.StartsWith(why));

    [Fact]
    public void A_dependent_named_by_its_shape_is_a_gap()
        => Plan("affects /orders/o-1 press \"Cancel\" then /invoices/{id} shows \"Void\"").Gaps
            .Should().ContainSingle(g => g.Missing.StartsWith("\"Cancel\" on /orders/o-1") && g.Reason.Contains("{placeholder}"));
}
