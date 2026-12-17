using QaNxt.Domain.Enums;

namespace QaNxt.Application.Diagnosis;

/// <summary>Whose problem a failed test is: the application's, the test's, or the environment's.
///
/// One rule, read by defect filing, the run's counts, its downloads and its report. A run that
/// said "110 failed" beside "8 bugs" left a team to work out that 87 of the 110 were one test
/// problem; the counts now say so themselves, and they cannot disagree with the bug list because
/// they come from the same place.</summary>
public static class FailureKinds
{
    public const string Application = "application";
    public const string Test = "test";
    public const string Environment = "environment";

    /// <summary>The test itself is wrong, or the page changed under it, or its data went stale.</summary>
    public static readonly FailureCategory[] TestProblems =
        { FailureCategory.TestDefect, FailureCategory.LocatorChange, FailureCategory.DataIssue };

    /// <summary>The application could not be reached or used as configured.</summary>
    public static readonly FailureCategory[] EnvironmentProblems =
    {
        FailureCategory.EnvironmentDefect, FailureCategory.NetworkIssue,
        FailureCategory.AuthenticationIssue, FailureCategory.ThirdPartyDependency
    };

    /// <summary>Categories that are never filed as a bug against the application.</summary>
    public static readonly FailureCategory[] NotTheApplication = TestProblems.Concat(EnvironmentProblems).ToArray();

    public static string KindOf(FailureCategory? category)
        => category is { } c && TestProblems.Contains(c) ? Test
            : category is { } e && EnvironmentProblems.Contains(e) ? Environment
            : Application;
}
