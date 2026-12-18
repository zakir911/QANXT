using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;

namespace QaNxt.Application.Testing;

/// <summary>How many of a run's tests were designed before this build of QA NXT.</summary>
/// <param name="DesignedBeforeUpdate">Tests whose steps were last written before the product was built.</param>
/// <param name="Tests">Tests in the run with steps to judge by.</param>
/// <param name="OldestDesignAt">When the oldest of them was designed.</param>
/// <param name="ProductBuiltAt">When this build of QA NXT was compiled.</param>
public sealed record RunDesignAge(int DesignedBeforeUpdate, int Tests, DateTimeOffset? OldestDesignAt, DateTimeOffset? ProductBuiltAt)
{
    public static readonly RunDesignAge Unknown = new(0, 0, null, null);

    /// <summary>One sentence for a reader, or null when nothing in the run predates the build.</summary>
    public string? Note => DesignedBeforeUpdate == 0 || ProductBuiltAt is null ? null
        : $"{DesignedBeforeUpdate} of these {Tests} tests were designed before QA NXT was last updated "
          + $"({ProductBuiltAt:yyyy-MM-dd HH:mm} UTC), the oldest on {OldestDesignAt:yyyy-MM-dd}. They still carry what "
          + "the earlier version produced, including any mistakes it has since stopped making. Discover the "
          + "application again and design its tests again to bring them up to date.";
}

/// <summary>
/// Whether a run's tests were designed by the build of QA NXT that is reporting on them.
///
/// Re-running a test re-runs what was designed when it was designed. An IdentitySense run on
/// 2026-12-18 re-filed three false bugs that the previous day's fixes had removed — the sign-in
/// form tested against the sign-out address, a settings form whose locator matched two fields,
/// fields named "field-0" — because the run reused tests the earlier version had designed, and
/// nothing on the run or in its report said so. A reader could only conclude the fixes had not
/// worked.
///
/// A test case's own updated time cannot answer this: its pass and fail counters are saved after
/// every run. Its steps change only when it is designed or a healing is approved, so the newest
/// step is when the test was last designed.
/// </summary>
public static class DesignAge
{
    private static DateTimeOffset? _override;
    private static bool _overridden;

    /// <summary>When the running build was compiled: the time its assembly was written, which an
    /// incremental build leaves alone when nothing changed.</summary>
    public static DateTimeOffset? ProductBuiltAt
    {
        get
        {
            if (_overridden) return _override;
            try
            {
                var location = typeof(DesignAge).Assembly.Location;
                return string.IsNullOrEmpty(location) || !File.Exists(location)
                    ? null : new DateTimeOffset(File.GetLastWriteTimeUtc(location), TimeSpan.Zero);
            }
            catch (IOException) { return null; }
            catch (UnauthorizedAccessException) { return null; }
        }
    }

    /// <summary>For tests: pretend the product was built at this time until disposed.</summary>
    public static IDisposable BuiltAt(DateTimeOffset? at)
    {
        _override = at;
        _overridden = true;
        return new Restore();
    }

    private sealed class Restore : IDisposable
    {
        public void Dispose() { _overridden = false; _override = null; }
    }

    public static async Task<RunDesignAge> ForRunAsync(IQaNxtDbContext db, Guid runId, CancellationToken ct)
    {
        var builtAt = ProductBuiltAt;
        if (builtAt is null) return RunDesignAge.Unknown;

        var caseIds = db.TestExecutions.Where(e => e.TestRunId == runId).Select(e => e.TestCaseId).Distinct();
        var designed = await db.TestSteps
            .Where(s => caseIds.Contains(s.TestCaseId))
            .GroupBy(s => s.TestCaseId)
            .Select(g => g.Max(s => s.UpdatedAt ?? s.CreatedAt))
            .ToListAsync(ct);

        var older = designed.Where(at => at < builtAt.Value).ToList();
        return new RunDesignAge(older.Count, designed.Count, older.Count == 0 ? null : older.Min(), builtAt);
    }
}
