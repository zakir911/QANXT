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
        templates.Keys.Should().Contain(new[] { "first-time-user", "outgoing-document", "business-scenario" }, "the full set is asserted in PersonChecklistTemplateTests");
        templates["first-time-user"].ItemsPerEntry.Should().Be(1);
        templates["outgoing-document"].ItemsPerEntry.Should().Be(6);
        templates["business-scenario"].ItemsPerEntry.Should().Be(1);
    }
}

/// <summary>ACC-004/021/024/025, CMP-006/012, LOC-006/007, UAT-009/010, USA-013 to 017, FUN-069,
/// EXP-008/009: the person checks the tool writes down rather than pretends to decide.</summary>
public class PersonChecklistTemplateTests
{
    private static readonly IReadOnlyDictionary<string, ChecklistTemplateView> T = new ChecklistService(null!, null!).Templates().ToDictionary(t => t.Id);

    [Fact]
    public void Every_template_has_a_prompt_an_example_and_its_item_count()
    {
        T.Keys.Should().BeEquivalentTo("first-time-user", "outgoing-document", "business-scenario", "accessibility-judgement", "personal-data",
            "legal-content", "language-review", "own-device", "usability-measure", "findability", "content-review", "heuristic-review",
            "print", "feedback", "trouble-spots", "alerting", "exploratory-session");
        T["accessibility-judgement"].ItemsPerEntry.Should().Be(4);
        T["legal-content"].ItemsPerEntry.Should().Be(3);
        T["language-review"].ItemsPerEntry.Should().Be(4);
        T["content-review"].ItemsPerEntry.Should().Be(2);
        T["heuristic-review"].ItemsPerEntry.Should().Be(10);
        T["trouble-spots"].ItemsPerEntry.Should().Be(4);
        foreach (var id in new[] { "personal-data", "own-device", "usability-measure", "findability", "print", "feedback", "alerting", "exploratory-session" })
            T[id].ItemsPerEntry.Should().Be(1, id);
    }

    [Fact]
    public void Sus_is_scored_by_the_published_rule_and_refuses_anything_but_ten_answers_in_range()
    {
        ChecklistService.SusScore("time 2m40s, errors 1, SUS 5 1 5 1 5 1 5 1 5 1").Should().Be(100);
        ChecklistService.SusScore("SUS: 1 5 1 5 1 5 1 5 1 5").Should().Be(0);
        ChecklistService.SusScore("sus 4,2,5,1,4,2,5,1,4,2").Should().Be(85);
        ChecklistService.SusScore("SUS 3 3 3 3 3 3 3 3 3 3").Should().Be(50);
        ChecklistService.SusScore("SUS 4 2 5 1 4 2 5 1 4").Should().BeNull("nine answers");
        ChecklistService.SusScore("SUS 4 2 5 1 4 2 5 1 4 2 3").Should().BeNull("eleven answers");
        ChecklistService.SusScore("SUS 4 2 5 1 4 2 5 1 4 6").Should().BeNull("6 is out of range");
        ChecklistService.SusScore("SUS 0 2 5 1 4 2 5 1 4 2").Should().BeNull("0 is out of range");
        ChecklistService.SusScore("time 3m").Should().BeNull();
        ChecklistService.SusScore(null).Should().BeNull();
    }

    [Fact]
    public void The_usability_summary_carries_the_mean_sus_and_how_many_reach_68()
    {
        var items = new[]
        {
            new ChecklistItemView(Guid.NewGuid(), "a", HumanTaskStatus.Passed, "SUS 5 1 5 1 5 1 5 1 5 1"),
            new ChecklistItemView(Guid.NewGuid(), "b", HumanTaskStatus.Failed, "time 5m, SUS 3 3 3 3 3 3 3 3 3 3"),
            new ChecklistItemView(Guid.NewGuid(), "c", HumanTaskStatus.Passed, "no answers")
        };
        ChecklistService.View("b", "usability-measure", "Ana", DateTimeOffset.UnixEpoch, items).Summary
            .Should().Be("2 of 3 decided items passed (67%). Mean SUS 75 from 2 answer sets; 1 at or above 68, the published average.");
        ChecklistService.View("b", "first-time-user", "x", DateTimeOffset.UnixEpoch, items).Summary.Should().NotContain("SUS");
    }

    [Fact]
    public void The_alerting_summary_counts_alerts_within_their_own_agreed_time_and_those_that_never_came()
    {
        var items = new[]
        {
            new ChecklistItemView(Guid.NewGuid(), "Alert: Repeated failed sign-ins reaches security on-call (within 15m)", HumanTaskStatus.Passed, "alerted after 6m, said 'brute force'"),
            new ChecklistItemView(Guid.NewGuid(), "Alert: Payment service down reaches ops (within 5m)", HumanTaskStatus.Failed, "Alerted after 12m"),
            new ChecklistItemView(Guid.NewGuid(), "Alert: Run failing reaches QA lead (within 1h)", HumanTaskStatus.Failed, "not alerted at all"),
            new ChecklistItemView(Guid.NewGuid(), "Alert: Disk full reaches ops (within 15m)", HumanTaskStatus.Pending, null),
            new ChecklistItemView(Guid.NewGuid(), "Alert: Exactly on time reaches ops (within 90s)", HumanTaskStatus.Passed, "alerted after 90s"),
            new ChecklistItemView(Guid.NewGuid(), "An item renamed by hand, with no agreed time", HumanTaskStatus.NotApplicable, "alerted after 1m")
        };
        ChecklistService.View("b", "alerting", "x", DateTimeOffset.UnixEpoch, items).Summary
            .Should().Be("2 of 4 decided items passed (50%); 1 still waiting; 1 not applicable. 2 of 4 timed alerts arrived within the agreed time; 1 never arrived.");
        ChecklistService.View("b", "print", "x", DateTimeOffset.UnixEpoch, items).Summary.Should().NotContain("alert");
        ChecklistService.Duration("2h").Should().Be(TimeSpan.FromHours(2));
        ChecklistService.Duration("soon").Should().BeNull();
        ChecklistService.AlertDelay("fine").Should().BeNull();
    }

    [Fact]
    public void An_alert_line_without_a_time_gets_fifteen_minutes_and_one_without_a_person_names_the_on_call()
    {
        var created = new ChecklistService(null!, null!).Templates().Single(t => t.Id == "alerting");
        created.EntryExample.Should().Be("Repeated failed sign-ins | security on-call | 15m");
        ChecklistService.ItemTitles("alerting", "Card declined spike").Should().Equal("Alert: Card declined spike reaches the person on call (within 15m)");
        ChecklistService.ItemTitles("alerting", "Card declined spike | fraud desk | later").Should().Equal("Alert: Card declined spike reaches fraud desk (within 15m)");
        ChecklistService.ItemTitles("alerting", "Card declined spike |  | 2m").Should().Equal("Alert: Card declined spike reaches the person on call (within 2m)");
        ChecklistService.ItemTitles("alerting", "Card declined spike | fraud desk | 2m").Should().Equal("Alert: Card declined spike reaches fraud desk (within 2m)");
    }

    [Fact]
    public void The_heuristic_summary_counts_problems_by_severity_worst_first_and_leaves_out_zero()
    {
        var items = new[] { "severity 3", "Severity: 4", "severity 3", "severity 0", "fine", "severity=1", "severity 9" }
            .Select(c => new ChecklistItemView(Guid.NewGuid(), "h", HumanTaskStatus.Passed, c)).ToList();
        ChecklistService.View("b", "heuristic-review", "x", DateTimeOffset.UnixEpoch, items).Summary
            .Should().EndWith(" Problems by severity: 1 at 4, 2 at 3, 1 at 1.");
        ChecklistService.Severity("severity 0").Should().Be(0);
        ChecklistService.Severity("severity 9").Should().BeNull();
        ChecklistService.View("b", "print", "x", DateTimeOffset.UnixEpoch, items).Summary.Should().NotContain("severity");
    }

    [Fact]
    public void Feedback_must_name_its_page_and_build_and_trouble_spots_fall_back_to_general_prompts()
    {
        ChecklistService.Feedback("/checkout | 2.4.1 | The total jumped").Should().Be(("/checkout", "2.4.1", "The total jumped"));
        ChecklistService.Feedback("The total jumped").Page.Should().BeEmpty();
        ChecklistService.Feedback("/checkout | 2.4.1").Should().Be(("", "", "/checkout | 2.4.1"), "a line without what happened is not split into a page and build");
        ChecklistService.TroubleSpotsFor("Wizard").Select(t => t.Move).Should().Equal("interrupt", "repeat", "reverse", "overload");
        ChecklistService.TroubleSpotsFor("wizard")[0].Try.Should().Contain("step two");
        ChecklistService.TroubleSpotsFor("calendar")[0].Try.Should().StartWith("leave half way");
    }
}

/// <summary>EXP-008: a recorded session exported as a manual test the import reads.</summary>
public class SessionExportTests
{
    [Fact]
    public void The_numbered_steps_and_expected_lines_become_one_manual_test()
    {
        var comment = "Looked at delivery options.\n1. Open /basket\n 2) Choose next-day delivery\nSaw the total jump by 4.99 twice.\nExpected: Total is 24.99\n3. Press Pay\nexpected: one charge";
        var json = ChecklistService.SessionAsManualTest("Session: Checkout (45m)", "Charter: explore Checkout looking for totals, for 45m.", comment);
        json.IsSuccess.Should().BeTrue();
        var test = System.Text.Json.JsonDocument.Parse(json.Value!).RootElement.GetProperty("tests")[0];
        test.GetProperty("title").GetString().Should().Be("Checkout (45m)");
        test.GetProperty("preconditions").GetString().Should().Be("Charter: explore Checkout looking for totals, for 45m.");
        test.GetProperty("steps").GetString().Should().Be("1. Open /basket\n2) Choose next-day delivery\n3. Press Pay");
        test.GetProperty("expected").GetString().Should().Be("Total is 24.99\none charge");
        foreach (var name in test.EnumerateObject().Select(p => p.Name))
            ManualTestImportColumns.Reads(name).Should().BeTrue($"the import must read \"{name}\", or the field is dropped silently");
    }

    [Fact]
    public void A_session_with_no_numbered_step_is_refused_and_a_number_alone_is_not_a_step()
    {
        ChecklistService.SessionAsManualTest("Session: X", "c", "Nothing broke.\n12\n3.").IsSuccess.Should().BeFalse();
        ChecklistService.SessionAsManualTest("Session: X", "c", null).IsSuccess.Should().BeFalse();
        ChecklistService.SessionAsManualTest("Other check", "c", "1. Do it").Value.Should().Contain("\"title\": \"Other check\"");
    }
}
