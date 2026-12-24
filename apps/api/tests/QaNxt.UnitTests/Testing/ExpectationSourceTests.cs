using FluentAssertions;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>TSC-007: every test says where its expected result comes from.</summary>
public sealed class ExpectationSourceTests
{
    [Theory]
    [InlineData(TestCaseSource.Manual, "happy-path", null, "person")]
    [InlineData(TestCaseSource.Imported, "imported", "REQ-12", "person")]
    [InlineData(TestCaseSource.RecordedJourney, null, null, "person")]
    [InlineData(TestCaseSource.DefectRegression, "defect:abc", null, "defect")]
    [InlineData(TestCaseSource.RuleGenerated, "defect:abc", null, "defect")]
    [InlineData(TestCaseSource.AiGenerated, "happy-path", null, "model")]
    [InlineData(TestCaseSource.RuleGenerated, "business-rule-FUEL_ON_NET", null, "stated")]
    [InlineData(TestCaseSource.RuleGenerated, "stated-check-digit", null, "stated")]
    [InlineData(TestCaseSource.RuleGenerated, "owner-workflow", null, "stated")]
    [InlineData(TestCaseSource.RuleGenerated, "happy-path", "REQ-7", "stated")]
    [InlineData(TestCaseSource.RuleGenerated, "domain-negative-amount", null, "domain")]
    [InlineData(TestCaseSource.RuleGenerated, "domain-check-digit", null, "domain")]
    [InlineData(TestCaseSource.RuleGenerated, "page-baseline", null, "baseline")]
    [InlineData(TestCaseSource.RuleGenerated, "baseline", null, "baseline")]
    [InlineData(TestCaseSource.RuleGenerated, "contrast", null, "general")]
    [InlineData(TestCaseSource.RuleGenerated, null, null, "general")]
    [InlineData(TestCaseSource.RuleGenerated, "data-extremes", null, "general")]
    public void Each_test_is_labelled_with_the_source_of_its_expected_result(TestCaseSource source, string? technique, string? requirement, string expected)
        => ExpectationSource.Of(source, technique, requirement).Key.Should().Be(expected);

    [Fact]
    public void Every_label_explains_itself_in_a_sentence()
    {
        foreach (var label in new[] { ExpectationSource.Person, ExpectationSource.Stated, ExpectationSource.Domain, ExpectationSource.Baseline,
                     ExpectationSource.Defect, ExpectationSource.Model, ExpectationSource.General })
        {
            label.Name.Should().NotBeNullOrWhiteSpace();
            label.Explanation.Should().EndWith(".").And.HaveLength(label.Explanation.Length).And.Match(e => e.Length > 40);
        }
    }
}
