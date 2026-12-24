using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>DAT-011: `snapshot NAME on /listing` designs one test that records the listing's figures
/// once and holds every later run to them.</summary>
public class SnapshotStatementTests
{
    private static readonly IReadOnlySet<string> Accounts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static OwnerExpectations.Design Plan(string text)
        => OwnerExpectations.Plan(OwnerExpectations.Parse(text), "http://bank.test/", true, Accounts, "c.okafor");

    [Fact]
    public void A_snapshot_opens_the_listing_and_compares_it_with_the_figures_recorded_under_its_name()
    {
        var test = Plan("snapshot accounts-before-v3 on /accounts").Tests.Single();
        test.Technique.Should().Be("owner-snapshot");
        test.Category.Should().Be(TestCategory.DataIntegrity);
        test.Steps.Select(s => s.Action).Should().Equal(BrowserActionType.Navigate, BrowserActionType.AssertRecordedFigures);
        test.Steps[0].Url.Should().Be("http://bank.test/accounts");
        test.Steps[1].Value.Should().Be("accounts-before-v3");
    }

    [Fact]
    public void Two_snapshots_under_one_name_are_refused_because_they_would_share_one_recording()
    {
        var s = OwnerExpectations.Parse("snapshot totals on /accounts\nsnapshot TOTALS on /payments");
        s.Snapshots.Should().ContainSingle(x => x.Path == "/accounts");
        s.Problems.Should().ContainSingle(p => p.Line == 2 && p.Reason.Contains("already used"));
    }

    [Fact]
    public void A_snapshot_line_written_wrongly_is_a_problem_that_says_how_to_write_it()
        => OwnerExpectations.Parse("snapshot totals /accounts").Problems.Should().ContainSingle(p => p.Reason.Contains("snapshot <name> on /listing-path"));

    [Fact]
    public void A_listing_named_by_its_shape_is_a_gap_not_a_test()
    {
        var design = Plan("snapshot one on /accounts/{id}");
        design.Tests.Should().BeEmpty();
        design.Gaps.Should().ContainSingle(g => g.Missing.Contains("the one snapshot"));
    }

    [Fact]
    public void A_file_with_only_a_snapshot_counts_as_stating_something()
        => OwnerExpectations.Parse("snapshot totals on /accounts").Any.Should().BeTrue();
}
