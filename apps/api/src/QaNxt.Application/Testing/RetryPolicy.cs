using QaNxt.Domain.Enums;

namespace QaNxt.Application.Testing;

/// <summary>
/// Which failures earn another attempt (REG-007).
/// </summary>
/// <remarks>
/// A run has always carried a retry limit, from the project's setting, and nothing used it:
/// the setting read "1 retry" and no test was ever tried twice. It is honoured now, for a
/// narrow set of failures on purpose.
///
/// Only failures the classifier blames on something other than the application and the test
/// are retried: a timeout, a network fault, the environment, a third party. Those are the
/// failures a second attempt can tell apart from a real one. An application defect is never
/// retried: a defect that shows itself one time in two is still a defect, and a retry that
/// happened to pass would file it as a pass. A test defect or a locator change is never
/// retried either, because it fails the same way every time and the retry only costs time.
/// A refused sign-in is not retried, because on an application that polls its session a 401
/// is a matter of timing and the classifier has called real layout faults that before
/// (defect 158).
///
/// Every attempt is kept, with its own result. A test that fails and then passes is labelled
/// flaky, which counts as a pass and is reported separately; the run's verdict, totals and
/// quality gate read each test's latest attempt.
/// </remarks>
public static class RetryPolicy
{
    private static readonly HashSet<FailureCategory> Transient = new()
    {
        FailureCategory.TimingIssue, FailureCategory.NetworkIssue,
        FailureCategory.EnvironmentDefect, FailureCategory.ThirdPartyDependency
    };

    public static bool ShouldRetry(ExecutionStatus status, FailureCategory category, int attempt, int maxRetries)
        => status is ExecutionStatus.Failed or ExecutionStatus.Error or ExecutionStatus.TimedOut
           && Transient.Contains(category)
           && attempt <= maxRetries;

    /// <summary>A smoke test of critical priority: P1 smoke (SMK-017). Smoke by its category or
    /// by a "smoke" tag, so a test a person marked by hand counts too.</summary>
    public static bool IsCriticalSmoke(Domain.Testing.TestCase testCase)
        => testCase.Priority == TestPriority.Critical
           && (testCase.Category == TestCategory.Smoke
               || testCase.Tags.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                   .Contains("smoke", StringComparer.OrdinalIgnoreCase));

    /// <summary>
    /// REG-006: repeat a failure once to judge flakiness, when the run asked for it.
    /// </summary>
    /// <remarks>
    /// For the failures <see cref="ShouldRetry"/> does not already retry: an application defect,
    /// a test defect, a locator change. Once, and only after a first attempt. The repeat's
    /// verdict never replaces the first one. A defect that shows itself one time in two is still
    /// a defect, so a pass on the repeat makes the test flaky <em>and</em> failed.
    /// </remarks>
    public static bool ShouldRepeatToJudge(ExecutionStatus status, FailureCategory category, int attempt, bool optedIn)
        => optedIn
           && status is ExecutionStatus.Failed or ExecutionStatus.Error or ExecutionStatus.TimedOut
           && !Transient.Contains(category)
           && attempt == 1;

    /// <summary>A pass that came after a failed attempt of the same test in the same run.</summary>
    public static bool PassedOnRetry(ExecutionStatus status, int attempt)
        => status == ExecutionStatus.Passed && attempt > 1;
}
