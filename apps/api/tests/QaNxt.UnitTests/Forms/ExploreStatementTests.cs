using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>EXP-002 / EXP-003 / EXP-006: `explore /start [steps N] [seed S]` asks for an exploratory walk;
/// without one, generation adds a default walk from the home screen (see CriticalFlowResultTests).</summary>
public class ExploreStatementTests
{
    private static readonly IReadOnlySet<string> Accounts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static OwnerExpectations.Design Plan(string text)
        => OwnerExpectations.Plan(OwnerExpectations.Parse(text), "http://shop.test/", true, Accounts, "c.okafor");

    [Fact]
    public void A_walk_carries_its_start_its_steps_and_its_seed()
    {
        var test = Plan("explore /dashboard steps 40 seed 3").Tests.Single();
        test.Technique.Should().Be("exploratory-walk");
        test.Category.Should().Be(TestCategory.Exploratory);
        test.Tags.Should().Contain("owner-stated");
        var v = JsonDocument.Parse(test.Steps.Single(s => s.Action == BrowserActionType.AssertExploratoryWalk).Value!).RootElement;
        v.GetProperty("start").GetString().Should().Be("http://shop.test/dashboard");
        v.GetProperty("steps").GetInt32().Should().Be(40);
        v.GetProperty("seed").GetInt32().Should().Be(3);
    }

    [Fact]
    public void Without_steps_or_seed_a_walk_takes_25_steps_seeded_by_its_line()
    {
        var tests = Plan("explore /\nexplore /orders").Tests;
        tests.Select(t => JsonDocument.Parse(t.Steps.Single().Value!).RootElement.GetProperty("seed").GetInt32()).Should().Equal(1, 2);
        tests.Select(t => JsonDocument.Parse(t.Steps.Single().Value!).RootElement.GetProperty("steps").GetInt32()).Should().Equal(25, 25);
        tests.Select(t => t.Key).Should().OnlyHaveUniqueItems();
    }

    [Fact]
    public void The_default_walk_starts_at_the_home_screen_and_says_why_it_exists()
    {
        var walk = OwnerExpectations.Walk("http://shop.test/", "/", 25, 1, null);
        walk.Tags.Should().Contain("default");
        walk.Objective.Should().StartWith("No line asks for an exploratory walk");
        JsonDocument.Parse(walk.Steps.Single().Value!).RootElement.GetProperty("start").GetString().Should().Be("http://shop.test/");
    }

    [Theory]
    [InlineData("explore /x steps 0", "Take between 1 and 200 steps")]
    [InlineData("explore /x steps 500", "Take between 1 and 200 steps")]
    [InlineData("explore dashboard", "Write it as: explore")]
    public void A_line_that_cannot_be_walked_is_a_problem(string line, string why)
        => OwnerExpectations.Parse(line).Problems.Should().ContainSingle(p => p.Reason.StartsWith(why));

    [Fact]
    public void A_start_named_by_its_shape_is_a_gap()
        => Plan("explore /orders/{id}").Gaps.Should().ContainSingle(g => g.Missing == "an exploratory walk from /orders/{id}" && g.Reason.Contains("{placeholder}"));
}
