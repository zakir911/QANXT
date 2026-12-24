using FluentAssertions;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>USA-012, UAT-004, UAT-006: guided person checks and their pass share.</summary>
public class ChecklistTests
{
    private static ChecklistItemView Item(HumanTaskStatus status) => new(Guid.NewGuid(), "x", status, null);

    [Fact]
    public void The_pass_share_counts_only_items_that_passed_or_failed()
    {
        var view = ChecklistService.View("b", "first-time-user", "Launch", DateTimeOffset.UnixEpoch, new[]
        {
            Item(HumanTaskStatus.Passed), Item(HumanTaskStatus.Passed), Item(HumanTaskStatus.Passed), Item(HumanTaskStatus.Failed),
            Item(HumanTaskStatus.Blocked), Item(HumanTaskStatus.NotApplicable), Item(HumanTaskStatus.Pending)
        });
        view.PassShare.Should().Be(0.75);
        view.Summary.Should().Be("3 of 4 decided items passed (75%); 1 still waiting; 1 blocked; 1 not applicable.");
        view.TemplateLabel.Should().Be("First-time user tasks");
        (view.Passed, view.Failed, view.Blocked, view.NotApplicable, view.Pending, view.Total).Should().Be((3, 1, 1, 1, 1, 7));
    }

    [Fact]
    public void A_checklist_with_no_verdict_has_no_share_rather_than_zero()
    {
        var view = ChecklistService.View("b", "outgoing-document", "Docs", DateTimeOffset.UnixEpoch, new[] { Item(HumanTaskStatus.Pending), Item(HumanTaskStatus.Blocked) });
        view.PassShare.Should().BeNull();
        view.Summary.Should().Be("No item has a verdict yet; 1 of 2 waiting.");
    }

    [Fact]
    public void A_business_scenario_line_gives_its_name_steps_and_data()
    {
        var (name, steps, data) = ChecklistService.Scenario("Month-end close: post invoices; run the close ;; check balances | March, 2 invoices");
        name.Should().Be("Month-end close");
        steps.Should().Equal("post invoices", "run the close", "check balances");
        data.Should().Be("March, 2 invoices");
        ChecklistService.Scenario("No steps here").Steps.Should().BeEmpty();
        ChecklistService.Scenario("Refund: issue a refund").Data.Should().BeEmpty();
    }

    [Fact]
    public void The_key_round_trips_and_anything_else_is_not_a_checklist_item()
    {
        var key = ChecklistService.Key("outgoing-document", "abc", 7, "Q4 letters");
        key.Should().Be("checklist|outgoing-document|abc|0007|Q4 letters");
        ChecklistService.Parse(key).Should().Be(("outgoing-document", "abc", 7, "Q4 letters"));
        ChecklistService.Parse("gap-dispute|abc").Should().BeNull();
        ChecklistService.Parse("generated|t|b|0001|n").Should().BeNull("five parts are not enough without the checklist prefix");
        ChecklistService.Parse("checklist|t|b|x|n").Should().BeNull();
    }

    [Fact]
    public void Each_template_says_how_many_checks_one_entry_makes()
    {
        var templates = new ChecklistService(null!, null!).Templates().ToDictionary(t => t.Id);
        templates.Keys.Should().BeEquivalentTo("first-time-user", "outgoing-document", "business-scenario");
        templates["first-time-user"].ItemsPerEntry.Should().Be(1);
        templates["outgoing-document"].ItemsPerEntry.Should().Be(6);
        templates["business-scenario"].ItemsPerEntry.Should().Be(1);
    }
}
