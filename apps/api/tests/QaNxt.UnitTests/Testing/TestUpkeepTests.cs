using FluentAssertions;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>REG-011: tests listed for review — never run, asserting nothing, or duplicating another.</summary>
public class TestUpkeepTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 25, 0, 0, 0, TimeSpan.Zero);
    private static UpkeepStep Go(string url) => new(BrowserActionType.Navigate, null, null, url, 0);
    private static UpkeepStep Check(string text) => new(BrowserActionType.AssertText, "{\"testId\":\"total\"}", text, null, 0);
    private static UpkeepCase Case(string reference, int ageDays, int runs, int passes, params UpkeepStep[] steps)
        => new(Guid.NewGuid(), reference, $"Test {reference}", Now.AddDays(-ageDays), true, steps, runs, passes, runs > 0 ? Now : null);

    [Fact]
    public void A_test_enabled_for_two_weeks_that_never_ran_is_listed_and_a_newer_or_disabled_one_is_not()
    {
        var old = Case("TC-1", 14, 0, 0, Go("/a"), Check("1"));
        var fresh = Case("TC-2", 13, 0, 0, Go("/b"), Check("2"));
        var disabled = Case("TC-3", 40, 0, 0, Go("/c"), Check("3")) with { Enabled = false };
        var ran = Case("TC-4", 40, 1, 1, Go("/d"), Check("4"));
        var items = TestUpkeep.Review(new[] { old, fresh, disabled, ran }, Now);
        items.Should().ContainSingle().Which.Should().Be(new UpkeepItem(old.Id, "TC-1", "Test TC-1", "never-run", "Enabled for 14 days and never run.", null));
    }

    [Fact]
    public void A_test_that_checks_nothing_is_listed_and_one_that_always_passed_says_so()
    {
        var driving = Case("TC-1", 1, 5, 5, Go("/a"), new UpkeepStep(BrowserActionType.Click, "{\"role\":\"button\"}", null, null, 0));
        var neverRan = Case("TC-2", 1, 0, 0, Go("/b"));
        var withAttachedAssertion = Case("TC-3", 1, 3, 3, Go("/c"), new UpkeepStep(BrowserActionType.Click, "x", null, null, 1));
        var asserting = Case("TC-4", 1, 3, 3, Go("/d"), Check("ok"));
        var empty = Case("TC-5", 1, 0, 0);
        var items = TestUpkeep.Review(new[] { driving, neverRan, withAttachedAssertion, asserting, empty }, Now);
        items.Select(i => (i.Reference, i.Reason)).Should().Equal(("TC-1", "asserts-nothing"), ("TC-2", "asserts-nothing"));
        items[0].Detail.Should().Be("Passed all 5 runs, but none of its 2 steps checks anything, so it would pass whatever the application showed.");
        items[1].Detail.Should().Be("None of its 1 steps checks anything, so a pass would say nothing about the application.");
    }

    [Fact]
    public void The_newer_of_two_tests_with_the_same_steps_is_listed_against_the_older()
    {
        var original = Case("TC-9", 10, 1, 1, Go("/a"), Check("Total 10"));
        var copy = Case("TC-2", 3, 1, 1, Go(" /a "), Check("Total 10")) with { Name = "A different name" };
        var otherValue = Case("TC-3", 3, 1, 1, Go("/a"), Check("Total 11"));
        var otherOrder = Case("TC-4", 3, 1, 1, Check("Total 10"), Go("/a"));
        var items = TestUpkeep.Review(new[] { copy, original, otherValue, otherOrder }, Now);
        var dup = items.Should().ContainSingle().Which;
        (dup.TestCaseId, dup.Reason, dup.DuplicateOf).Should().Be((copy.Id, "duplicate", original.Id));
        dup.Detail.Should().Be("Its 2 steps are the same, in the same order with the same targets and values, as TC-9 (Test TC-9), which is older.");
    }

    [Fact]
    public void Two_tests_made_at_the_same_moment_keep_the_lower_reference_as_the_original()
    {
        var a = Case("TC-1", 3, 1, 1, Go("/a"), Check("x"));
        var b = Case("TC-2", 3, 1, 1, Go("/a"), Check("x")) with { CreatedAt = a.CreatedAt };
        TestUpkeep.Review(new[] { b, a }, Now).Single().DuplicateOf.Should().Be(a.Id);
    }

    [Fact]
    public void Assertion_actions_are_recognised_by_name_or_by_an_attached_assertion()
    {
        TestUpkeep.Asserts(new UpkeepStep(BrowserActionType.AssertUrl, null, null, null, 0)).Should().BeTrue();
        TestUpkeep.Asserts(new UpkeepStep(BrowserActionType.Navigate, null, null, null, 0)).Should().BeFalse();
        TestUpkeep.Asserts(new UpkeepStep(BrowserActionType.Navigate, null, null, null, 2)).Should().BeTrue();
        foreach (var judging in new[] { BrowserActionType.ApiRequest, BrowserActionType.CheckAccessibility, BrowserActionType.CheckVisual })
            TestUpkeep.Asserts(new UpkeepStep(judging, null, null, null, 0)).Should().BeTrue(judging.ToString());
        TestUpkeep.Asserts(new UpkeepStep(BrowserActionType.ExecuteScript, null, null, null, 0)).Should().BeFalse();
    }
}
