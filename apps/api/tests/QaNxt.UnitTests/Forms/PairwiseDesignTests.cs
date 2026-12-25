using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>NEG-035, EXP-015: an all-pairs set of a form's choices, each submission handled cleanly.</summary>
public class PairwiseDesignTests
{
    private static HashSet<(int, int, int, int)> AllPairs(IReadOnlyList<int> sizes)
    {
        var all = new HashSet<(int, int, int, int)>();
        for (var i = 0; i < sizes.Count; i++) for (var j = i + 1; j < sizes.Count; j++)
            for (var a = 0; a < sizes[i]; a++) for (var b = 0; b < sizes[j]; b++) all.Add((i, a, j, b));
        return all;
    }

    [Theory]
    [InlineData(new[] { 2, 2, 2 }, 4)]
    [InlineData(new[] { 3, 3, 3, 3 }, 9)]
    [InlineData(new[] { 4, 3, 2, 2, 2 }, 12)]
    // The best possible is 6; the greedy set takes 8, still far below the 256 of every combination.
    [InlineData(new[] { 2, 2, 2, 2, 2, 2, 2, 2 }, 8)]
    public void The_rows_meet_every_pair_in_far_fewer_than_every_combination(int[] sizes, int atMost)
    {
        var rows = FormTestDesigner.PairwiseRows(sizes);
        var met = new HashSet<(int, int, int, int)>();
        foreach (var row in rows)
        {
            row.Should().HaveCount(sizes.Length);
            for (var i = 0; i < sizes.Length; i++)
            {
                row[i].Should().BeInRange(0, sizes[i] - 1);
                for (var j = i + 1; j < sizes.Length; j++) met.Add((i, row[i], j, row[j]));
            }
        }
        met.Should().BeEquivalentTo(AllPairs(sizes));
        rows.Count.Should().BeLessThanOrEqualTo(atMost);
    }

    private static FormFieldModel Choice(string name, params string[] options) => new()
    {
        Key = name, Name = name, Label = name, ControlType = "select", HtmlType = "select", HasAssociatedLabel = true, Required = true,
        Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Label, Value = name },
        Options = options.Select(o => new FormOptionModel { Value = o is "Choose…" or "Any" ? "" : o.StartsWith("--") ? "none" : o, Label = o }).ToList()
    };

    private static FormFieldModel Box(string name, bool required = false) => new()
    {
        Key = name, Name = name, Label = name, ControlType = "checkbox", HtmlType = "checkbox", HasAssociatedLabel = true, Required = required,
        Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Label, Value = name }
    };

    private static List<DesignedTest> Design(params FormFieldModel[] fields)
    {
        var form = new DiscoveredFormModel
        {
            Key = "order", Name = "order", Action = "/order", Method = "post", HasFormElement = true,
            Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Css, Value = "form#order" }, Fields = fields.ToList(),
            Buttons = new() { new FormButtonModel { Label = "Place order", Type = "submit", Role = "submit", Visible = true,
                Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "button", Name = "Place order" } } }
        };
        return FormTestDesigner.Design(new FormDesignContext(Guid.NewGuid(), form, "https://app.test/order", "/order", "Order", false,
            Array.Empty<CorrelatedEndpoint>(), new TestingProfile())).Tests.Where(t => t.Technique.StartsWith("pairwise-")).ToList();
    }

    [Fact]
    public void Three_choices_are_submitted_as_a_pairwise_set_and_the_saving_is_stated()
    {
        var tests = Design(Choice("size", "Choose…", "S", "M", "L"), Choice("colour", "-- Select colour --", "Red", "Blue", "Green"), Choice("speed", "Any", "Standard", "Express", "Overnight"), Box("gift"));
        tests.Should().HaveCountGreaterThanOrEqualTo(9).And.HaveCountLessThanOrEqualTo(12);
        tests.Should().OnlyContain(t => t.Category == TestCategory.Equivalence && t.Steps.Last().Action == BrowserActionType.AssertNoServerError);
        tests[0].Objective.Should().Contain($"{tests.Count} submissions meet 45 of the 45 pairs of values of 4 choices (size, colour, speed, gift), in place of the 54 it would take");
        // The placeholder is never a value, and each submission sets every choice.
        var chosen = tests.SelectMany(t => t.Steps.Where(s => s.Action == BrowserActionType.Select).Select(s => s.Value)).ToList();
        chosen.Should().NotContain("").And.NotContain("none").And.Contain(new[] { "S", "M", "L", "Red", "Blue", "Green", "Standard", "Express", "Overnight" });
        tests.Should().OnlyContain(t => t.Steps.Where(s => s.Action == BrowserActionType.Select).Count() == 3);
        tests.Should().Contain(t => t.Steps.Any(s => s.Action == BrowserActionType.Uncheck)).And.Contain(t => t.Steps.Any(s => s.Action == BrowserActionType.Check));
    }

    [Fact]
    public void Fewer_than_three_real_choices_get_no_pairwise_set()
    {
        Design(Choice("size", "S", "M"), Choice("colour", "Red", "Blue")).Should().BeEmpty();
        // A required box can only be ticked and a one-option select has nothing to vary.
        Design(Choice("size", "S", "M"), Choice("colour", "Red", "Blue"), Box("terms", required: true), Choice("only", "One")).Should().BeEmpty();
    }

    [Fact]
    public void A_large_set_is_capped_and_says_how_many_pairs_it_leaves()
    {
        var tests = Design(Choice("a", "1", "2", "3", "4"), Choice("b", "1", "2", "3", "4"), Choice("c", "1", "2", "3", "4"), Choice("d", "1", "2", "3", "4"),
            Choice("e", "1", "2", "3", "4"), Choice("f", "1", "2", "3", "4"));
        tests.Should().HaveCount(12);
        tests[0].Objective.Should().MatchRegex(@"12 submissions meet \d+ of the 240 pairs .* in place of the 4096 it would take to try every combination\. The set is capped at 12, so \d+ pairs are not met\.");
    }
}
