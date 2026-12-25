using FluentAssertions;
using QaNxt.Application.Testing;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>EXP-007: charters suggested from low-coverage and high-change areas.</summary>
public class CharterSuggestionTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 25, 0, 0, 0, TimeSpan.Zero);
    private static CharterArea Area(string name, int ageDays = 200, int tests = 5, int gaps = 0, int failing = 0, int healed = 0)
        => new(name, $"/{name.ToLowerInvariant()}", Now.AddDays(-ageDays), tests, gaps, failing, healed);

    [Fact]
    public void A_well_covered_quiet_area_gets_no_charter()
    {
        CharterSuggestions.Suggest(new[] { Area("Settled", ageDays: 30) }, Now).Should().BeEmpty("thirty days old is no longer recent");
    }

    [Fact]
    public void Each_signal_is_scored_and_named_and_the_line_is_in_the_session_format()
    {
        var s = CharterSuggestions.Suggest(new[] { Area("Checkout", ageDays: 3, tests: 0, gaps: 2, failing: 1, healed: 2) }, Now).Single();
        s.Score.Should().Be(3 + 4 + 2 + 2 + 2);
        s.Because.Should().Equal("no automated test reaches it", "2 coverage gaps open", "first seen 3 days ago", "1 test failing on its last run",
            "2 tests have had a locator healed, so its screen moved");
        s.Line.Should().Be("Checkout (/checkout) | anything the automated tests would have caught; the behaviour the open gaps name; what is new and untried; problems near the failing tests; what moved on the screen | 75m");
        var parts = s.Line.Split('|');
        parts.Should().HaveCount(3, "the exploratory-session template reads area | risk | time limit");
    }

    [Fact]
    public void The_time_limit_grows_with_gaps_and_failures_up_to_ninety_minutes()
    {
        CharterSuggestions.Suggest(new[] { Area("A", healed: 1) }, Now).Single().Line.Should().EndWith("| 30m");
        CharterSuggestions.Suggest(new[] { Area("B", gaps: 1) }, Now).Single().Line.Should().EndWith("| 45m");
        CharterSuggestions.Suggest(new[] { Area("C", gaps: 3, failing: 1) }, Now).Single().Line.Should().EndWith("| 90m");
        CharterSuggestions.Suggest(new[] { Area("D", gaps: 9) }, Now).Single().Line.Should().EndWith("| 90m");
    }

    [Fact]
    public void Suggestions_are_ranked_by_score_and_capped_at_ten()
    {
        var areas = Enumerable.Range(1, 12).Select(i => Area($"F{i:D2}", gaps: i)).ToList();
        var got = CharterSuggestions.Suggest(areas, Now);
        got.Should().HaveCount(10);
        got[0].Line.Should().StartWith("F12 ");
        got.Select(g => g.Score).Should().BeInDescendingOrder();
        got.Should().NotContain(g => g.Line.StartsWith("F01 ") || g.Line.StartsWith("F02 "));
    }

    [Fact]
    public void A_vertical_bar_in_a_name_cannot_break_the_line_and_a_nameless_form_is_named_by_route()
    {
        CharterSuggestions.Suggest(new[] { Area("Pay | confirm", tests: 0) }, Now).Single().Line.Split('|').Should().HaveCount(3);
        CharterSuggestions.Suggest(new[] { new CharterArea("", "/x", Now.AddDays(-400), 0, 0, 0, 0) }, Now).Single().Line.Should().StartWith("/x | ");
    }
}
