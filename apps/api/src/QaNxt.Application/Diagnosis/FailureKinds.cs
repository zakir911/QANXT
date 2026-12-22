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

    // ---- What a failed test is, as a reader of a run is told it ------------------------
    //
    // "Failed because of the application" used to be every failure that was not a test or
    // environment problem, which included timeouts and failures nobody could explain. Those are
    // never filed as bugs, so a run read "Bugs found 8" over a list of 39 tests "failed because
    // of the application" and nobody could say what the other 31 were (an IdentitySense run).
    // Now a failed test is exactly one of these, and only a test filed under a bug says "Bug".

    /// <summary>Filed under a bug: the application did something wrong.</summary>
    public const string Bug = "bug";
    /// <summary>Failed, and the evidence does not say whose fault it is: a timeout, an
    /// unexplained error, a check held back because its form's valid submission failed first.
    /// A person decides.</summary>
    public const string Review = "review";
    /// <summary>Filed under a bug a person has marked "not a bug".</summary>
    public const string Dismissed = "dismissed";

    /// <summary>The outcome of one failed test. <paramref name="defectRejected"/> is whether the
    /// bug it was filed under was marked "not a bug"; null when it was filed under none.</summary>
    public static string OutcomeOf(FailureCategory? category, bool? defectRejected)
        => defectRejected is true ? Dismissed
            : defectRejected is false ? Bug
            : KindOf(category) is var kind && kind != Application ? kind
            : Review;
}
