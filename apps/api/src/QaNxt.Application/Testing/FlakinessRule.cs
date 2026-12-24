using QaNxt.Domain.Enums;

namespace QaNxt.Application.Testing;

/// <summary>
/// How flaky a test has been across its recent runs (REG-006). Moved out of ingest so the rule is
/// tested by itself.
/// </summary>
/// <remarks>
/// Flakiness is how often the verdict changes across recent runs, not how often the test fails: a
/// test that fails consistently is broken, not flaky. The bar is deliberately high. One verdict
/// change is what happens when a defect is fixed or introduced, and calling that flaky would teach
/// people to ignore the label. A test earns it by oscillating repeatedly: at least five recent
/// runs and a majority of them changing their mind. Only a pass is ever relabelled. A failure is
/// never softened into flaky, because that is exactly how a real defect gets dismissed.
/// </remarks>
public static class FlakinessRule
{
    public static bool IsPass(ExecutionStatus status) => status is ExecutionStatus.Passed or ExecutionStatus.Healed or ExecutionStatus.Flaky;

    /// <param name="recentNewestFirst">The test's last ten finished executions, this one included, newest first.</param>
    /// <returns>The flakiness score (null with fewer than three runs) and whether this execution is relabelled flaky.</returns>
    public static (int? Score, bool Relabel) Judge(IReadOnlyList<ExecutionStatus> recentNewestFirst, ExecutionStatus current)
    {
        if (recentNewestFirst.Count < 3) return (null, false);
        var changes = 0;
        for (var i = 1; i < recentNewestFirst.Count; i++)
            if (IsPass(recentNewestFirst[i]) != IsPass(recentNewestFirst[i - 1])) changes++;
        var score = (int)Math.Round(changes * 100.0 / (recentNewestFirst.Count - 1));
        var sustained = recentNewestFirst.Count >= 5 && changes >= 3 && score >= 50;
        return (score, sustained && current == ExecutionStatus.Passed);
    }
}
