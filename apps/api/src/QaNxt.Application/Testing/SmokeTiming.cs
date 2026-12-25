using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Enums;

namespace QaNxt.Application.Testing;

/// <summary>
/// SMK-018: how long a run's smoke tests took, from the first one starting to the last one
/// finishing, against the limit the owner stated with <c>smoke-time 5m</c>. A smoke suite is the
/// thing a team waits on before anything else runs, so going over it is said on the run.
/// </summary>
public static class SmokeTiming
{
    public sealed record Timed(DateTimeOffset? StartedAt, DateTimeOffset? CompletedAt);

    /// <summary>Null when the run has no smoke test that both started and finished, or no limit
    /// was stated: nothing is said that was not measured against something stated.</summary>
    public static string? Note(IReadOnlyCollection<Timed> smoke, TimeSpan? limit)
    {
        if (limit is null) return null;
        var done = smoke.Where(t => t.StartedAt is not null && t.CompletedAt is not null).ToList();
        if (done.Count == 0) return null;
        var took = done.Max(t => t.CompletedAt!.Value) - done.Min(t => t.StartedAt!.Value);
        var unfinished = smoke.Count - done.Count;
        var tail = unfinished == 0 ? "" : $" {unfinished} smoke test{(unfinished == 1 ? " has" : "s have")} not finished, so the time can only grow.";
        return took > limit
            ? $"The smoke tests took {Say(took)}, over the stated limit of {Say(limit.Value)}.{tail}"
            : $"The smoke tests took {Say(took)}, within the stated limit of {Say(limit.Value)}.{tail}";
    }

    private static string Say(TimeSpan t) => t.TotalSeconds < 60 ? $"{Math.Round(t.TotalSeconds)}s" : $"{(int)t.TotalMinutes}m {t.Seconds:00}s";

    public static async Task<string?> ForRunAsync(IQaNxtDbContext db, Guid runId, CancellationToken ct)
    {
        var smoke = await db.TestExecutions
            .Where(e => e.TestRunId == runId && (e.TestCase!.Category == TestCategory.Smoke || e.TestCase.Tags.Contains("smoke")))
            .Select(e => new { e.TestCaseId, e.StartedAt, e.CompletedAt, e.TestCase!.ApplicationId })
            .ToListAsync(ct);
        if (smoke.Count == 0) return null;
        var applicationIds = smoke.Select(s => s.ApplicationId).OfType<Guid>().Distinct().ToList();
        var rules = await db.Applications.Where(a => applicationIds.Contains(a.Id)).Select(a => a.BusinessRules).ToListAsync(ct);
        // The strictest stated limit, when the run covers more than one application.
        var limit = rules.Select(r => Forms.OwnerExpectations.Parse(r).SmokeTimeLimit).OfType<TimeSpan>().DefaultIfEmpty().Min();
        return Note(smoke.Select(s => new Timed(s.StartedAt, s.CompletedAt)).ToList(), limit == default ? null : limit);
    }
}
