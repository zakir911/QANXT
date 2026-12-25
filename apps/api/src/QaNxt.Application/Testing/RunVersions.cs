using System.Globalization;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;

namespace QaNxt.Application.Testing;

/// <summary>TSC-038: which tool versions a run was produced by, so a result can be traced to the
/// browser, the browser driver and the build of QA NXT behind it. Each execution records its browser
/// and driver; the run states every distinct one, because a run split across workers can differ.</summary>
public static class RunVersions
{
    public static string? Note(IEnumerable<string?> browserVersions, DateTimeOffset? builtAt)
    {
        var seen = browserVersions.Where(v => !string.IsNullOrWhiteSpace(v)).Select(v => v!.Trim())
            .Distinct(StringComparer.Ordinal).OrderBy(v => v, StringComparer.Ordinal).ToList();
        if (seen.Count == 0 && builtAt is null) return null;
        var browsers = seen.Count switch
        {
            0 => "no execution recorded its browser",
            1 => seen[0],
            _ => $"{seen.Count} different browser versions ({string.Join("; ", seen)})"
        };
        var build = builtAt is { } at ? $"QA NXT built {at.UtcDateTime.ToString("d MMM yyyy HH:mm", CultureInfo.InvariantCulture)} UTC" : "a QA NXT build of unknown date";
        return $"Tested with {browsers}, by {build}.";
    }

    public static async Task<string?> ForRunAsync(IQaNxtDbContext db, Guid runId, CancellationToken ct)
    {
        var versions = await db.TestExecutions.Where(e => e.TestRunId == runId).Select(e => e.BrowserVersion).Distinct().ToListAsync(ct);
        return Note(versions, DesignAge.ProductBuiltAt);
    }

    /// <summary>The same note for many runs in one query, so the run list says what each run's page says.</summary>
    public static async Task<IReadOnlyDictionary<Guid, string?>> ForRunsAsync(IQaNxtDbContext db, IReadOnlyCollection<Guid> runIds, CancellationToken ct)
    {
        var rows = await db.TestExecutions.Where(e => runIds.Contains(e.TestRunId))
            .Select(e => new { e.TestRunId, e.BrowserVersion }).Distinct().ToListAsync(ct);
        return runIds.ToDictionary(id => id,
            id => Note(rows.Where(r => r.TestRunId == id).Select(r => r.BrowserVersion).ToList(), DesignAge.ProductBuiltAt));
    }
}
