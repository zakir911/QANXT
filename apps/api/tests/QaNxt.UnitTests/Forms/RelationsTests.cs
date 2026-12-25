using FluentAssertions;
using QaNxt.Application.Forms;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>TSC-010: the general relations are listed with how far each was tested.</summary>
public class RelationsTests
{
    [Fact]
    public void Each_relation_counts_its_tests_runs_and_failures_and_one_not_offered_reads_zero()
    {
        var coverage = Relations.Coverage(new (string?, bool, bool)[]
        {
            ("filters-narrow", true, true), ("filters-narrow", true, false), ("filters-narrow", false, false),
            ("count-matches", true, true), ("sort", true, true), (null, true, false),
        });

        coverage.Single(r => r.Technique == "filters-narrow").Should().Be(new RelationCoverage("filters-narrow",
            "Applying a filter keeps only rows that match it, and never adds a row.", 3, 2, 1));
        coverage.Single(r => r.Technique == "count-matches").Should().BeEquivalentTo(new { Tests = 1, Executed = 1, Failed = 0 });
        coverage.Single(r => r.Technique == "round-trip").Should().BeEquivalentTo(new { Tests = 0, Executed = 0, Failed = 0 },
            "a relation the application gave no chance to test is listed, not dropped");
        coverage.Should().HaveCount(Relations.All.Count).And.NotContain(r => r.Technique == "sort");
    }

    [Fact]
    public void Every_listed_relation_is_a_technique_a_designer_really_produces()
    {
        var root = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "../../../../../src/QaNxt.Application/Forms"));
        var source = string.Concat(new[] { "PageTestDesigner.cs", "FormTestDesigner.cs" }.Select(f => File.ReadAllText(Path.Combine(root, f))));
        foreach (var (technique, _) in Relations.All)
            source.Should().Contain($"\"{technique}\"", $"{technique} is listed as a relation the tool tests");
    }
}
