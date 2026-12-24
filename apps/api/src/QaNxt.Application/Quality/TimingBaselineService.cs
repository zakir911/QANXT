using QaNxt.Application.Abstractions;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using Microsoft.EntityFrameworkCore;

namespace QaNxt.Application.Quality;

public enum TimingVerdict
{
    /// <summary>Fewer earlier passing runs than a baseline needs; nothing is claimed.</summary>
    NotEnoughHistory = 0,
    Steady = 1,
    Slower = 2,
    Faster = 3
}

public sealed record TestTiming(
    Guid TestCaseId, string Reference, string Name,
    int CurrentMs, int? BaselineMs, int Samples, TimingVerdict Verdict,
    IReadOnlyList<string> BaselineBuilds);

public sealed record RunTimingReport(
    Guid RunId, string? Build, int Compared, int Slower, int Faster, int WithoutHistory,
    IReadOnlyList<TestTiming> Tests, string Summary);

public interface ITimingBaselineService
{
    /// <summary>Each passing test's time in this run against the same test's time in earlier runs.</summary>
    Task<Result<RunTimingReport>> CompareAsync(Guid runId, CancellationToken ct = default);
}

/// <summary>
/// PER-023: a baseline per build instead of one fixed budget.
/// </summary>
/// <remarks>
/// <para>
/// A fixed budget catches a submission that takes 3.5s against a 2s budget. It cannot catch a
/// page that took 400ms in every earlier build and takes 1.4s in this one, which is still under
/// any budget a person would write and is the regression a build introduced.
/// </para>
/// <para>
/// The baseline is the median of the same test's time over the last <see cref="Window"/> earlier
/// finished runs of the project in which it passed. Only passes count, on both sides: a failing
/// test stops early or waits out a timeout, so its time says nothing about how fast the page is.
/// The median, because one slow run on a busy machine should not move the baseline. A test is
/// slower only when it is both half again as slow and at least <see cref="MinimumChangeMs"/>
/// slower, so a 40ms test taking 70ms is not reported.
/// </para>
/// </remarks>
public sealed class TimingBaselineService : ITimingBaselineService
{
    public const int Window = 5;
    public const int MinimumSamples = 3;
    public const int MinimumChangeMs = 500;
    public const decimal SlowerRatio = 1.5m;

    private readonly IQaNxtDbContext _db;
    public TimingBaselineService(IQaNxtDbContext db) => _db = db;

    public static (TimingVerdict Verdict, int? BaselineMs) Judge(int currentMs, IReadOnlyList<int> earlier)
    {
        if (earlier.Count < MinimumSamples) return (TimingVerdict.NotEnoughHistory, null);
        var sorted = earlier.OrderBy(x => x).ToList();
        var mid = sorted.Count / 2;
        var median = sorted.Count % 2 == 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
        if (currentMs >= median * SlowerRatio && currentMs - median >= MinimumChangeMs) return (TimingVerdict.Slower, median);
        if (median >= currentMs * SlowerRatio && median - currentMs >= MinimumChangeMs) return (TimingVerdict.Faster, median);
        return (TimingVerdict.Steady, median);
    }

    private static bool Passed(ExecutionStatus s) => s is ExecutionStatus.Passed or ExecutionStatus.Healed;

    public async Task<Result<RunTimingReport>> CompareAsync(Guid runId, CancellationToken ct = default)
    {
        var run = await _db.TestRuns.AsNoTracking().FirstOrDefaultAsync(r => r.Id == runId, ct);
        if (run is null) return Error.NotFound("The run");

        var earlierRuns = await _db.TestRuns.AsNoTracking()
            .Where(r => r.ProjectId == run.ProjectId && r.Id != run.Id && r.CompletedAt != null
                     && r.CompletedAt < (run.CompletedAt ?? DateTimeOffset.MaxValue))
            .OrderByDescending(r => r.CompletedAt)
            .Select(r => new { r.Id, r.ApplicationBuildRef })
            .ToListAsync(ct);
        var earlierIds = earlierRuns.Select(r => r.Id).ToList();
        var buildOf = earlierRuns.ToDictionary(r => r.Id, r => r.ApplicationBuildRef);
        var order = earlierIds.Select((id, i) => (id, i)).ToDictionary(x => x.id, x => x.i);

        var current = await _db.TestExecutions.AsNoTracking()
            .Where(e => e.TestRunId == run.Id)
            .Select(e => new { e.TestCaseId, e.TestCase!.Reference, e.TestCase.Name, e.Status, e.DurationMs, e.CompletedAt })
            .ToListAsync(ct);
        var passing = current.Where(e => Passed(e.Status) && e.DurationMs > 0)
            .GroupBy(e => e.TestCaseId).Select(g => g.OrderBy(e => e.CompletedAt).Last()).ToList();
        var testIds = passing.Select(e => e.TestCaseId).ToList();

        var history = await _db.TestExecutions.AsNoTracking()
            .Where(e => earlierIds.Contains(e.TestRunId) && testIds.Contains(e.TestCaseId)
                     && (e.Status == ExecutionStatus.Passed || e.Status == ExecutionStatus.Healed) && e.DurationMs > 0)
            .Select(e => new { e.TestCaseId, e.TestRunId, e.DurationMs })
            .ToListAsync(ct);

        var tests = passing.Select(e =>
        {
            // One sample per earlier run, the most recent runs first, at most Window of them.
            var samples = history.Where(h => h.TestCaseId == e.TestCaseId)
                .GroupBy(h => h.TestRunId).Select(g => (Run: g.Key, Ms: g.Max(h => h.DurationMs)))
                .OrderBy(s => order[s.Run]).Take(Window).ToList();
            var (verdict, baseline) = Judge(e.DurationMs, samples.Select(s => s.Ms).ToList());
            var builds = samples.Select(s => buildOf[s.Run] ?? "(no build reference)").Distinct().ToList();
            return new TestTiming(e.TestCaseId, e.Reference, e.Name, e.DurationMs, baseline, samples.Count, verdict, builds);
        })
        .OrderBy(t => t.Verdict == TimingVerdict.Slower ? 0 : t.Verdict == TimingVerdict.Faster ? 1 : 2)
        .ThenByDescending(t => t.CurrentMs - (t.BaselineMs ?? t.CurrentMs))
        .ToList();

        var slower = tests.Count(t => t.Verdict == TimingVerdict.Slower);
        var faster = tests.Count(t => t.Verdict == TimingVerdict.Faster);
        var without = tests.Count(t => t.Verdict == TimingVerdict.NotEnoughHistory);
        var compared = tests.Count - without;
        var build = run.ApplicationBuildRef is null ? "this run" : $"build {run.ApplicationBuildRef}";
        var summary = compared == 0
            ? $"No passing test in {build} has {MinimumSamples} earlier passing runs to compare with, so no timing is judged."
            : $"{slower} of {compared} passing tests are slower in {build} than their baseline, {faster} faster"
              + (without > 0 ? $"; {without} have too little history to judge." : ".");
        return Result<RunTimingReport>.Success(new RunTimingReport(run.Id, run.ApplicationBuildRef, compared, slower, faster, without, tests, summary));
    }
}
