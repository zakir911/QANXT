using FluentAssertions;
using QaNxt.Application.Diagnosis;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Diagnosis;

/// <summary>TSC-030: severity is rated by rules a person can read and change.</summary>
public class SeverityRulesTests
{
    private static readonly SeverityRule[] None = Array.Empty<SeverityRule>();

    [Theory]
    [InlineData(TestCategory.Security, TestPriority.Low, DefectSeverity.Critical)]
    [InlineData(TestCategory.Functional, TestPriority.Critical, DefectSeverity.Critical)]
    [InlineData(TestCategory.Functional, TestPriority.High, DefectSeverity.Major)]
    [InlineData(TestCategory.Functional, TestPriority.Medium, DefectSeverity.Major)]
    [InlineData(TestCategory.Functional, TestPriority.Low, DefectSeverity.Minor)]
    public void The_built_in_rules_rate_as_before(TestCategory category, TestPriority priority, DefectSeverity expected)
        => SeverityRules.Rate(None, category, priority).Should().Match<(DefectSeverity S, SeverityRule R, bool C)>(r => r.S == expected && !r.C);

    [Fact]
    public void The_applications_own_rule_is_tried_first_and_only_where_both_halves_match()
    {
        var own = new[] { new SeverityRule("usability", "high", "trivial"), new SeverityRule("dataIntegrity", null, "blocker") };

        var usability = SeverityRules.Rate(own, TestCategory.Usability, TestPriority.High);
        usability.Severity.Should().Be(DefectSeverity.Trivial);
        usability.Custom.Should().BeTrue();
        SeverityRules.Rate(own, TestCategory.Usability, TestPriority.Medium).Should()
            .Match<(DefectSeverity S, SeverityRule R, bool C)>(r => r.S == DefectSeverity.Major && !r.C, "the priority half does not match");
        SeverityRules.Rate(own, TestCategory.Functional, TestPriority.High).Severity.Should().Be(DefectSeverity.Major, "the category half does not match");
        SeverityRules.Rate(own, TestCategory.DataIntegrity, TestPriority.Low).Severity.Should().Be(DefectSeverity.Blocker);
        SeverityRules.Rate(own, null, TestPriority.High).Severity.Should().Be(DefectSeverity.Major, "a test with no category matches no category rule");
    }

    [Fact]
    public void Each_rule_reads_as_a_sentence()
    {
        SeverityRules.Describe(new SeverityRule("security", null, "critical")).Should().Be("a failing security test files a critical defect");
        SeverityRules.Describe(new SeverityRule(null, "high", "Major")).Should().Be("a failing high-priority test files a major defect");
        SeverityRules.Describe(new SeverityRule("usability", "low", "trivial")).Should().Be("a failing low-priority usability test files a trivial defect");
        SeverityRules.Describe(new SeverityRule(null, null, "minor")).Should().Be("any failing test files a minor defect");
    }

    [Fact]
    public void A_rule_that_names_nothing_real_is_refused_when_the_profile_is_saved()
    {
        var profile = new TestingProfile { SeverityRules = new() {
            new("usabilty", null, "minor"), new(null, "urgent", "minor"), new(null, null, "7"), new("usability", "low", "trivial") } };

        profile.Validate().Should().Contain(new[]
        {
            "Severity rule category 'usabilty' is not a testing category.",
            "Severity rule priority 'urgent' is not one of critical, high, medium, low.",
            "Severity rule severity '7' is not one of blocker, critical, major, minor, trivial.",
        }).And.HaveCount(3);
    }
}
