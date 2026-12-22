using FluentAssertions;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>Which failures earn another attempt (REG-007). Frozen category by category, because
/// adding one to the retried set turns an intermittent defect into a pass.</summary>
public class RetryPolicyTests
{
    [Theory]
    [InlineData(FailureCategory.TimingIssue, true)]
    [InlineData(FailureCategory.NetworkIssue, true)]
    [InlineData(FailureCategory.EnvironmentDefect, true)]
    [InlineData(FailureCategory.ThirdPartyDependency, true)]
    [InlineData(FailureCategory.ApplicationDefect, false)]
    [InlineData(FailureCategory.TestDefect, false)]
    [InlineData(FailureCategory.LocatorChange, false)]
    [InlineData(FailureCategory.AuthenticationIssue, false)]
    [InlineData(FailureCategory.DataIssue, false)]
    [InlineData(FailureCategory.Unknown, false)]
    public void Only_a_failure_a_second_attempt_can_tell_apart_is_retried(FailureCategory category, bool retried)
        => RetryPolicy.ShouldRetry(ExecutionStatus.Failed, category, attempt: 1, maxRetries: 1).Should().Be(retried);

    [Fact]
    public void Every_category_is_decided_here_so_a_new_one_cannot_be_retried_by_accident()
        => Enum.GetValues<FailureCategory>().Should().HaveCount(10, "a new category needs a line in the theory above");

    [Fact]
    public void The_limit_counts_retries_not_attempts_and_zero_means_never()
    {
        RetryPolicy.ShouldRetry(ExecutionStatus.Failed, FailureCategory.TimingIssue, attempt: 2, maxRetries: 2).Should().BeTrue();
        RetryPolicy.ShouldRetry(ExecutionStatus.Failed, FailureCategory.TimingIssue, attempt: 3, maxRetries: 2).Should().BeFalse();
        RetryPolicy.ShouldRetry(ExecutionStatus.Failed, FailureCategory.TimingIssue, attempt: 1, maxRetries: 0).Should().BeFalse();
    }

    [Theory]
    [InlineData(ExecutionStatus.Error, true)]
    [InlineData(ExecutionStatus.TimedOut, true)]
    [InlineData(ExecutionStatus.Blocked, false)]
    [InlineData(ExecutionStatus.Passed, false)]
    [InlineData(ExecutionStatus.Cancelled, false)]
    public void A_test_that_did_not_fail_is_not_retried(ExecutionStatus status, bool retried)
        => RetryPolicy.ShouldRetry(status, FailureCategory.TimingIssue, 1, 1).Should().Be(retried);

    [Fact]
    public void Only_a_pass_after_an_earlier_attempt_is_flaky()
    {
        RetryPolicy.PassedOnRetry(ExecutionStatus.Passed, 2).Should().BeTrue();
        RetryPolicy.PassedOnRetry(ExecutionStatus.Passed, 1).Should().BeFalse();
        RetryPolicy.PassedOnRetry(ExecutionStatus.Healed, 2).Should().BeFalse("a healed pass is reported as healed");
    }

    [Theory]
    [InlineData(TestPriority.Critical, TestCategory.Smoke, "", true)]
    [InlineData(TestPriority.Critical, null, "ui, smoke", true)]
    [InlineData(TestPriority.Critical, null, "SMOKE", true)]
    [InlineData(TestPriority.High, TestCategory.Smoke, "smoke", false)]
    [InlineData(TestPriority.Critical, TestCategory.Functional, "smokescreen", false)]
    public void Only_a_critical_smoke_test_can_stop_a_run(TestPriority priority, TestCategory? category, string tags, bool stops)
        => RetryPolicy.IsCriticalSmoke(new QaNxt.Domain.Testing.TestCase { Priority = priority, Category = category, Tags = tags })
            .Should().Be(stops);
}
