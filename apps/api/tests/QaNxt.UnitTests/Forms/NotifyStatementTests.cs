using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>FUN-071: `notify` names an action, the address its email goes to and what it says;
/// with no such line the plan says notifications need review.</summary>
public class NotifyStatementTests
{
    private static readonly IReadOnlySet<string> Accounts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static OwnerExpectations.Design Plan(string text)
        => OwnerExpectations.Plan(OwnerExpectations.Parse(text), "http://shop.test/", true, Accounts, "c.okafor");

    private const string Line = "notify /orders/o-1 press \"Approve\" sends to \"Buyer@Shop.test\" containing \"o-1\", \"has been approved\"";

    [Fact]
    public void The_test_carries_the_control_the_address_and_every_word()
    {
        var test = Plan(Line).Tests.Single();
        test.Technique.Should().Be("owner-notify");
        test.Tags.Should().Contain("destructive");
        test.Steps.Select(s => s.Action).Should().Equal(BrowserActionType.Navigate, BrowserActionType.AssertNotification);
        test.Steps[0].Url.Should().Be("http://shop.test/orders/o-1");
        var value = JsonDocument.Parse(test.Steps[1].Value!).RootElement;
        value.GetProperty("press").GetString().Should().Be("Approve");
        value.GetProperty("to").GetString().Should().Be("Buyer@Shop.test");
        value.GetProperty("contains").EnumerateArray().Select(w => w.GetString()).Should().Equal("o-1", "has been approved");
    }

    [Fact]
    public void With_no_notification_stated_the_plan_says_it_needs_review()
    {
        Plan("search /x \"a\" finds \"b\"").Gaps.Should().ContainSingle(g => g.Missing == "the emails and notifications actions send" && g.Reason.StartsWith("Needs review"));
        Plan(Line).Gaps.Should().NotContain(g => g.Missing == "the emails and notifications actions send");
    }

    [Theory]
    [InlineData("notify /orders/o-1 press \"Approve\" sends to \"the buyer\" containing \"o-1\"", "Name the email address")]
    [InlineData("notify /orders/o-1 press \"Approve\" sends to \"b@shop.test\" containing o-1, approved", "Write the words the email must carry in quotes")]
    [InlineData("notify /orders/o-1 press \"Approve\" sends to \"b@shop.test\" containing \"o-1\" and \"approved\"", "Write the words the email must carry in quotes")]
    [InlineData("notify /orders/o-1 press \"Approve\"", "Write it as: notify")]
    public void A_line_that_cannot_be_tested_is_a_problem(string line, string why)
        => OwnerExpectations.Parse(line).Problems.Should().ContainSingle(p => p.Reason.StartsWith(why));

    [Fact]
    public void A_screen_named_by_its_shape_is_a_gap()
        => Plan("notify /orders/{id} press \"Approve\" sends to \"b@shop.test\" containing \"o-1\"").Gaps
            .Should().ContainSingle(g => g.Missing.StartsWith("the email \"Approve\"") && g.Reason.Contains("{placeholder}"));

    [Fact]
    public void FUN072_an_opted_out_notification_is_stated_as_sending_nothing_beside_one_still_sent()
    {
        var plan = Plan("notify /settings press \"Post a comment\" sends nothing to \"c@shop.test\"\n" + Line);
        plan.Tests.Should().HaveCount(2, "the opted-out type and the one still sent are two tests");
        var nothing = plan.Tests.Single(t => t.Key.EndsWith(":nothing"));
        nothing.Name.Should().Be("\"Post a comment\" on /settings emails nothing to c@shop.test");
        nothing.Expected.Should().Be("No new email reaches c@shop.test within 15 seconds of the press.");
        var value = JsonDocument.Parse(nothing.Steps[1].Value!).RootElement;
        value.GetProperty("nothing").GetBoolean().Should().BeTrue();
        value.GetProperty("to").GetString().Should().Be("c@shop.test");
        JsonDocument.Parse(plan.Tests.Single(t => !t.Key.EndsWith(":nothing")).Steps[1].Value!).RootElement.TryGetProperty("nothing", out _).Should().BeFalse();
        OwnerExpectations.Parse("notify /s press \"X\" sends nothing to \"nobody\"").Problems.Single().Reason.Should().StartWith("Name the email address");
    }
}
