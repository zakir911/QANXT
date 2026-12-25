using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Common;

namespace QaNxt.Application.Testing;

public sealed record ConsoleMessageChange(string Level, string Message, int Count, string? Page);

public sealed record ConsoleChangeReport(Guid RunId, Guid? PreviousRunId, string? PreviousRunName, int TestsCompared,
    IReadOnlyList<ConsoleMessageChange> New, IReadOnlyList<ConsoleMessageChange> Gone, string Summary);

/// <summary>SAN-012: console errors and warnings that are new since the previous run of the same
/// tests, and the ones that went away. Only tests present in both runs are compared, so a test added
/// since cannot make its messages look new. Messages are compared with their numbers, ids and query
/// strings taken out, so the same error with another record id is the same error.</summary>
public static partial class ConsoleChanges
{
    private static readonly string[] Levels = { "error", "pageerror", "warn", "warning" };

    public static string Normalize(string message)
    {
        var text = QueryString().Replace(message, "?…");
        text = Guid().Replace(text, "{id}");
        text = Hex().Replace(text, "{hex}");
        text = Number().Replace(text, "{n}");
        return Space().Replace(text, " ").Trim();
    }

    public static (List<ConsoleMessageChange> New, List<ConsoleMessageChange> Gone) Diff(
        IEnumerable<(string Level, string Message, string? Url)> previous, IEnumerable<(string Level, string Message, string? Url)> current)
    {
        static string LevelOf(string level) => level is "pageerror" ? "error" : level is "warning" ? "warn" : level;
        static Dictionary<string, (string Level, string Message, int Count, string? Url)> Group(IEnumerable<(string Level, string Message, string? Url)> rows)
            => rows.Where(r => Levels.Contains(r.Level))
                .GroupBy(r => $"{LevelOf(r.Level)}|{Normalize(r.Message)}", StringComparer.Ordinal)
                .ToDictionary(g => g.Key, g => (LevelOf(g.First().Level), g.First().Message, g.Count(), g.First().Url), StringComparer.Ordinal);
        var before = Group(previous); var after = Group(current);
        ConsoleMessageChange Change((string Level, string Message, int Count, string? Url) m)
            => new(m.Level, m.Message.Length > 300 ? m.Message[..300] + "…" : m.Message, m.Count, m.Url);
        return (after.Where(kv => !before.ContainsKey(kv.Key)).Select(kv => Change(kv.Value)).OrderBy(c => c.Level).ThenBy(c => c.Message).ToList(),
                before.Where(kv => !after.ContainsKey(kv.Key)).Select(kv => Change(kv.Value)).OrderBy(c => c.Level).ThenBy(c => c.Message).ToList());
    }

    public static async Task<Result<ConsoleChangeReport>> ForRunAsync(IQaNxtDbContext db, Guid runId, CancellationToken ct = default)
    {
        var run = await db.TestRuns.FirstOrDefaultAsync(r => r.Id == runId, ct);
        if (run is null) return Error.NotFound("The run");
        var tests = await db.TestExecutions.Where(e => e.TestRunId == run.Id).Select(e => e.TestCaseId).Distinct().ToListAsync(ct);
        var previous = await db.TestRuns
            .Where(r => r.ProjectId == run.ProjectId && r.Id != run.Id && r.CreatedAt < run.CreatedAt && r.CompletedAt != null
                        && db.TestExecutions.Any(e => e.TestRunId == r.Id && tests.Contains(e.TestCaseId)))
            .OrderByDescending(r => r.CreatedAt).FirstOrDefaultAsync(ct);
        if (previous is null)
            return Result<ConsoleChangeReport>.Success(new ConsoleChangeReport(run.Id, null, null, 0, Array.Empty<ConsoleMessageChange>(), Array.Empty<ConsoleMessageChange>(),
                "No earlier run of these tests to compare the console with."));

        var shared = await db.TestExecutions.Where(e => e.TestRunId == previous.Id && tests.Contains(e.TestCaseId)).Select(e => e.TestCaseId).Distinct().ToListAsync(ct);
        async Task<List<(string, string, string?)>> Messages(Guid id) => (await (
                from c in db.ConsoleEvents
                join e in db.TestExecutions on c.TestExecutionId equals e.Id
                where e.TestRunId == id && shared.Contains(e.TestCaseId)
                select new { c.Level, c.Message, c.Url }).ToListAsync(ct))
            .Select(m => (m.Level, m.Message, m.Url)).ToList();
        var (added, gone) = Diff(await Messages(previous.Id), await Messages(run.Id));
        var summary = added.Count == 0
            ? $"No console error or warning is new since {previous.Name}, across the {shared.Count} test(s) both runs ran."
            : $"{added.Count} console message(s) are new since {previous.Name}, across the {shared.Count} test(s) both runs ran.";
        return Result<ConsoleChangeReport>.Success(new ConsoleChangeReport(run.Id, previous.Id, previous.Name, shared.Count, added, gone, summary));
    }

    [GeneratedRegex(@"\?[^\s""')]*")] private static partial Regex QueryString();
    [GeneratedRegex(@"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", RegexOptions.IgnoreCase)] private static partial Regex Guid();
    [GeneratedRegex(@"\b[0-9a-f]{12,}\b", RegexOptions.IgnoreCase)] private static partial Regex Hex();
    [GeneratedRegex(@"\d+")] private static partial Regex Number();
    [GeneratedRegex(@"\s+")] private static partial Regex Space();
}
