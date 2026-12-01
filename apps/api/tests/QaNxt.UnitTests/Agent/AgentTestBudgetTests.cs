using FluentAssertions;
using QaNxt.Application.Agent;
using Xunit;

namespace QaNxt.UnitTests.Agent;

/// <summary>How a pass's test budget is divided between UI and API generation.
///
/// The phases run in order and the API phase computes what it can afford by subtracting what
/// has already been generated from the run's budget. The UI phase used to ask for the whole
/// budget, which was harmless while the page and form designers produced less than a budget's
/// worth — and stopped being harmless when they did not. The subtraction reached zero, the API
/// phase took its "budget already fully spent" branch on every pass, and an application with a
/// JSON API got no API tests at all.
///
/// The product's own check named this before it happened: "A tight budget trims the API work
/// rather than dropping all of it." The API phase does trim itself. It cannot trim its way out
/// of nothing, which is what the earlier phase was leaving it.</summary>
public class AgentTestBudgetTests
{
    [Fact]
    public void A_pass_with_no_api_category_keeps_its_whole_budget_for_the_ui()
    {
        // The behaviour that must not change: nothing is held back from a pass that was never
        // going to test an API.
        AgentLoop.TestsHeldBackForApi(12, apiInPlan: false).Should().Be(0);
        AgentLoop.TestsHeldBackForApi(200, apiInPlan: false).Should().Be(0);
        AgentLoop.TestsHeldBackForApi(1, apiInPlan: false).Should().Be(0);
    }

    [Theory]
    [InlineData(12, 3)]
    [InlineData(40, 10)]
    [InlineData(200, 50)]
    [InlineData(8, 2)]
    public void A_quarter_is_held_back_when_the_plan_includes_api_testing(int budget, int expected)
    {
        AgentLoop.TestsHeldBackForApi(budget, apiInPlan: true).Should().Be(expected);
    }

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(3)]
    public void A_budget_too_small_to_divide_still_leaves_the_api_phase_one_test(int budget)
    {
        // The floor is the point of the rule, not a rounding detail. A quarter of three is
        // zero, and zero held back is the defect this fixes — the API phase would again be
        // asked to trim its way out of nothing.
        AgentLoop.TestsHeldBackForApi(budget, apiInPlan: true).Should().Be(1);
    }

    [Fact]
    public void The_share_held_back_never_takes_the_whole_budget()
    {
        // The other direction. A rule that starved the UI instead would satisfy every
        // assertion above, and the UI is where most of the value is on most applications.
        foreach (var budget in new[] { 1, 2, 3, 4, 10, 12, 40, 100, 200, 1000 })
        {
            var held = AgentLoop.TestsHeldBackForApi(budget, apiInPlan: true);

            held.Should().BeLessThan(budget + 1, $"budget {budget}");
            // At most a third, so the UI always keeps the larger share of anything divisible.
            if (budget >= 4) held.Should().BeLessOrEqualTo(budget / 3, $"budget {budget}");
        }
    }

    [Fact]
    public void A_budget_of_zero_holds_back_one_rather_than_a_negative_number()
    {
        // Not reachable through the API, which validates the budget above zero, but the
        // arithmetic is the kind that returns -1 and is read as "unlimited" three layers away.
        AgentLoop.TestsHeldBackForApi(0, apiInPlan: true).Should().Be(1);
        AgentLoop.TestsHeldBackForApi(0, apiInPlan: false).Should().Be(0);
    }
}
