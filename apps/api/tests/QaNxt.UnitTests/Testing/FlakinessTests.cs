using FluentAssertions;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using Xunit;
using S = QaNxt.Domain.Enums.ExecutionStatus;

namespace QaNxt.UnitTests.Testing;

/// <summary>REG-006: the labelling rule, tested by itself, and when a failure is repeated to judge it.</summary>
public class FlakinessTests
{
    [Fact]
    public void Fewer_than_three_runs_give_no_score()
        => FlakinessRule.Judge([S.Passed, S.Failed], S.Passed).Should().Be(((int?)null, false));

    [Fact]
    public void A_test_failing_every_time_is_broken_not_flaky()
        => FlakinessRule.Judge([S.Failed, S.Failed, S.Failed, S.Failed, S.Failed], S.Failed).Should().Be(((int?)0, false));

    [Fact]
    public void One_change_is_a_fix_or_a_new_defect_and_is_not_flaky()
        => FlakinessRule.Judge([S.Passed, S.Passed, S.Failed, S.Failed, S.Failed], S.Passed).Should().Be(((int?)25, false));

    [Fact]
    public void Oscillating_across_five_runs_relabels_a_pass()
        => FlakinessRule.Judge([S.Passed, S.Failed, S.Passed, S.Failed, S.Passed], S.Passed).Should().Be(((int?)100, true));

    [Fact]
    public void A_failure_is_never_softened_into_flaky()
        => FlakinessRule.Judge([S.Failed, S.Passed, S.Failed, S.Passed, S.Failed], S.Failed).Relabel.Should().BeFalse();

    [Fact]
    public void The_bar_needs_five_runs_three_changes_and_half()
    {
        FlakinessRule.Judge([S.Passed, S.Failed, S.Passed, S.Failed], S.Passed).Relabel.Should().BeFalse("four runs is not enough");
        FlakinessRule.Judge([S.Passed, S.Failed, S.Passed, S.Failed, S.Failed, S.Failed, S.Failed], S.Passed)
            .Should().Be(((int?)50, true), "three changes in six gaps is exactly half");
        FlakinessRule.Judge([S.Passed, S.Failed, S.Passed, S.Failed, S.Failed, S.Failed, S.Failed, S.Failed], S.Passed)
            .Should().Be(((int?)43, false), "three changes in seven gaps is under half");
    }

    [Fact]
    public void Healed_and_flaky_count_as_passes_when_counting_changes()
        => FlakinessRule.Judge([S.Healed, S.Flaky, S.Passed], S.Healed).Score.Should().Be(0);

    [Fact]
    public void A_healed_pass_is_not_relabelled()
        => FlakinessRule.Judge([S.Healed, S.Failed, S.Passed, S.Failed, S.Passed], S.Healed).Relabel.Should().BeFalse();

    [Theory]
    [InlineData(S.Failed, FailureCategory.ApplicationDefect, 1, true, true)]
    [InlineData(S.Failed, FailureCategory.TestDefect, 1, true, true)]
    [InlineData(S.TimedOut, FailureCategory.LocatorChange, 1, true, true)]
    [InlineData(S.Failed, FailureCategory.ApplicationDefect, 1, false, false)]
    [InlineData(S.Failed, FailureCategory.ApplicationDefect, 2, true, false)]
    [InlineData(S.Failed, FailureCategory.TimingIssue, 1, true, false)]
    [InlineData(S.Passed, FailureCategory.ApplicationDefect, 1, true, false)]
    [InlineData(S.Blocked, FailureCategory.ApplicationDefect, 1, true, false)]
    public void A_failure_is_repeated_once_to_judge_only_when_asked_and_not_already_retried(
        S status, FailureCategory category, int attempt, bool optedIn, bool expected)
        => RetryPolicy.ShouldRepeatToJudge(status, category, attempt, optedIn).Should().Be(expected);
}
