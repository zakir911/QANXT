using FluentAssertions;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>UAT-003: reading the requirement list and joining it to the tests that name it.</summary>
public class RequirementsTests
{
    [Fact]
    public void A_list_with_a_key_title_and_owner_is_read_row_by_row()
    {
        var parsed = RequirementsService.Parse("Requirement ID,Title,Business Owner\nPAY-1,Pay a payee,Asha (Payments)\nPAY-2,\"Limit, daily\",\"Ben \"\"BJ\"\" Jones\"\n");
        parsed.Error.Should().BeNull();
        parsed.Rows.Should().BeEquivalentTo(new[]
        {
            new RequirementsService.ParsedRow("PAY-1", "Pay a payee", "Asha (Payments)"),
            new RequirementsService.ParsedRow("PAY-2", "Limit, daily", "Ben \"BJ\" Jones")
        });
    }

    [Fact]
    public void A_quoted_field_may_hold_a_line_break_and_line_numbers_still_point_at_the_row()
    {
        var parsed = RequirementsService.Parse("key,title,owner\nA-1,\"two\nlines\",Asha\nA-2,no owner,\n");
        parsed.Rows.Should().ContainSingle().Which.Title.Should().Be("two\nlines");
        parsed.Rejected.Should().ContainSingle().Which.Should().Be(new RejectedRequirementRow(4, "A-2 has no owner"));
    }

    [Fact]
    public void A_header_without_an_owner_column_is_refused_and_says_what_it_read()
    {
        var parsed = RequirementsService.Parse("key,title\nA-1,x\n");
        parsed.Error.Should().Contain("an owner").And.Contain("It reads: key, title");
        parsed.Rows.Should().BeEmpty();
        RequirementsService.Parse("title,owner\nx,y\n").Error.Should().Contain("a key");
        RequirementsService.Parse("  \n\n").Error.Should().Be("The file is empty.");
    }

    [Fact]
    public void Rows_without_a_key_with_a_separator_in_the_key_or_repeated_are_not_imported_and_each_says_why()
    {
        var parsed = RequirementsService.Parse("id,owner\n,Asha\nA 1,Asha\nA-1,Asha\na-1,Ben\n");
        parsed.Rows.Should().ContainSingle().Which.Key.Should().Be("A-1");
        parsed.Rows[0].Title.Should().Be("A-1", "a requirement with no title is shown by its key");
        parsed.Rejected.Select(r => r.Reason).Should().Equal(
            "it has no key",
            "its key \"A 1\" holds a comma, semicolon or space, which separate keys in a test's reference",
            "a-1 appears earlier in the file");
    }

    [Fact]
    public void A_test_may_name_several_requirements_and_blank_names_none()
    {
        RequirementsService.ReferencesIn("PAY-1, PAY-2;PAY-3  pay-1").Should().Equal("PAY-1", "PAY-2", "PAY-3");
        RequirementsService.ReferencesIn("  ").Should().BeEmpty();
        RequirementsService.ReferencesIn(null).Should().BeEmpty();
        RequirementsService.ReferencesIn("PAY-3.1").Should().Equal("PAY-3.1");
    }

    [Theory]
    [InlineData(ExecutionStatus.Passed, "passed")]
    [InlineData(ExecutionStatus.Healed, "passed")]
    [InlineData(ExecutionStatus.Failed, "failed")]
    [InlineData(ExecutionStatus.Flaky, "failed")]
    [InlineData(ExecutionStatus.TimedOut, "failed")]
    [InlineData(ExecutionStatus.Error, "failed")]
    [InlineData(ExecutionStatus.Blocked, "not-run")]
    [InlineData(ExecutionStatus.Cancelled, "not-run")]
    [InlineData(ExecutionStatus.Skipped, "not-run")]
    [InlineData(null, "not-run")]
    public void A_tests_latest_outcome_counts_only_a_verdict_about_the_application(ExecutionStatus? status, string outcome)
        => RequirementsService.OutcomeOf(status).Should().Be(outcome);

    [Fact]
    public void A_requirement_passes_only_when_every_test_naming_it_last_passed()
    {
        RequirementsService.StatusOf(Array.Empty<string>()).Should().Be("untested");
        RequirementsService.StatusOf(new[] { "passed", "passed" }).Should().Be("passing");
        RequirementsService.StatusOf(new[] { "passed", "not-run" }).Should().Be("not-run", "one passing test does not cover for one that never ran");
        RequirementsService.StatusOf(new[] { "passed", "failed", "not-run" }).Should().Be("failing");
    }
}
