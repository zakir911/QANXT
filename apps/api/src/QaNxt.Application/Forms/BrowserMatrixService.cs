using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;

namespace QaNxt.Application.Forms;

/// <summary>One browser at one screen size: what ran there, or that nothing did.</summary>
public sealed record MatrixCell(string Browser, string Viewport, string Size, bool Configured, int Tests, int Passed, int Failed, string Status, string Detail);

public sealed record BrowserMatrix(Guid ApplicationId, IReadOnlyList<string> Browsers, IReadOnlyList<string> Viewports, IReadOnlyList<MatrixCell> Cells, string Summary);

public interface IBrowserMatrixService
{
    Task<Result<BrowserMatrix>> ForApplicationAsync(Guid applicationId, CancellationToken ct = default);
}

/// <summary>
/// CBR-015: the browser and screen-size matrix the user configured, each cell filled from what
/// actually ran there, and the cells nothing ran in named as untested.
/// </summary>
/// <remarks>
/// The browser is read from each execution. The size is read from the test: a test that sets a
/// screen size carries a <c>viewport:WxH</c> key, and one that sets none runs at the worker's
/// default, <see cref="WorkerDefaultSize"/>. Each test counts once per cell, by its latest
/// finished result in that browser. A combination that ran but is not configured is shown as
/// well, marked as outside the matrix, so nothing that ran is hidden.
/// </remarks>
public sealed class BrowserMatrixService : IBrowserMatrixService
{
    /// <summary>The size the browser worker opens a page at when a test sets none (browser-pool.ts).</summary>
    public const string WorkerDefaultSize = "1440x900";

    private static readonly ExecutionStatus[] Verdicts =
        [ExecutionStatus.Passed, ExecutionStatus.Healed, ExecutionStatus.Flaky, ExecutionStatus.Failed, ExecutionStatus.Error, ExecutionStatus.TimedOut];

    private readonly IQaNxtDbContext _db;
    public BrowserMatrixService(IQaNxtDbContext db) => _db = db;

    public static IReadOnlyList<string> SizesOf(string? coverageKeysJson)
    {
        var keys = new List<string>();
        if (!string.IsNullOrWhiteSpace(coverageKeysJson))
        {
            try { keys = System.Text.Json.JsonSerializer.Deserialize<List<string>>(coverageKeysJson) ?? keys; }
            catch (System.Text.Json.JsonException) { }
        }
        var sizes = keys.Where(k => k.StartsWith("viewport:", StringComparison.Ordinal))
            .Select(k => k["viewport:".Length..])
            .Where(s => System.Text.RegularExpressions.Regex.IsMatch(s, @"^\d+x\d+$"))
            .Distinct().ToList();
        return sizes.Count == 0 ? [WorkerDefaultSize] : sizes;
    }

    public static BrowserMatrix Build(Guid applicationId, TestingProfile profile,
        IEnumerable<(Guid TestCaseId, BrowserType Browser, ExecutionStatus Status, DateTimeOffset CompletedAt, string? Keys)> executions)
    {
        var latest = executions
            .GroupBy(e => (e.TestCaseId, e.Browser))
            .Select(g => g.OrderBy(e => e.CompletedAt).Last())
            .SelectMany(e => SizesOf(e.Keys).Select(size => (e.Browser, Size: size, e.Status)))
            .ToList();

        var columns = profile.Viewports.Select(v => (v.Name, v.Size, Configured: true)).ToList();
        foreach (var size in latest.Select(l => l.Size).Distinct().Where(s => columns.All(c => c.Size != s)).OrderBy(s => s, StringComparer.Ordinal))
            columns.Add((size == WorkerDefaultSize ? "default" : size, size, false));
        var rows = profile.Browsers.Select(b => (Browser: b, Configured: true)).ToList();
        foreach (var browser in latest.Select(l => l.Browser).Distinct().Where(b => rows.All(r => r.Browser != b)).OrderBy(b => b))
            rows.Add((browser, false));

        var cells = new List<MatrixCell>();
        foreach (var row in rows)
        foreach (var column in columns)
        {
            var here = latest.Where(l => l.Browser == row.Browser && l.Size == column.Size).ToList();
            var configured = row.Configured && column.Configured;
            var passed = here.Count(h => h.Status is ExecutionStatus.Passed or ExecutionStatus.Healed);
            var failed = here.Count - passed;
            var name = row.Browser.ToString().ToLowerInvariant();
            var (status, detail) = here.Count switch
            {
                0 when configured => ("untested", $"Configured, and no test has run in {name} at {column.Size}."),
                0 => ("outside", "Not configured and not run."),
                _ when !configured => ("ran-outside", $"{here.Count} test(s) ran here although this combination is not in the configured matrix."),
                _ when failed > 0 => ("failing", $"{failed} of {here.Count} test(s) failed on their latest run here."),
                _ => ("passing", $"All {here.Count} test(s) passed on their latest run here.")
            };
            cells.Add(new MatrixCell(name, column.Name, column.Size, configured, here.Count, passed, failed, status, detail));
        }

        var configuredCells = cells.Where(c => c.Configured).ToList();
        var untested = configuredCells.Count(c => c.Status == "untested");
        var summary = $"{configuredCells.Count - untested} of {configuredCells.Count} configured browser and screen-size combinations have run; "
            + (untested == 0 ? "none is untested." : $"{untested} untested: {string.Join(", ", configuredCells.Where(c => c.Status == "untested").Select(c => $"{c.Browser} at {c.Viewport} {c.Size}"))}.");
        return new BrowserMatrix(applicationId, rows.Select(r => r.Browser.ToString().ToLowerInvariant()).ToList(),
            columns.Select(c => $"{c.Name} {c.Size}").ToList(), cells, summary);
    }

    public async Task<Result<BrowserMatrix>> ForApplicationAsync(Guid applicationId, CancellationToken ct = default)
    {
        var application = await _db.Applications.AsNoTracking().FirstOrDefaultAsync(a => a.Id == applicationId, ct);
        if (application is null) return Error.NotFound("The application");
        var profile = TestingProfile.FromJson(application.TestingConfigJson);
        var rows = await _db.TestExecutions.AsNoTracking()
            .Where(e => e.TestCase!.ApplicationId == applicationId && e.TestCase.Lifecycle == TestCaseLifecycle.Active
                        && e.CompletedAt != null && Verdicts.Contains(e.Status))
            .Select(e => new { e.TestCaseId, e.Browser, e.Status, CompletedAt = e.CompletedAt!.Value, e.TestCase!.CoverageKeysJson })
            .ToListAsync(ct);
        return Result<BrowserMatrix>.Success(Build(applicationId, profile, rows.Select(r => (r.TestCaseId, r.Browser, r.Status, r.CompletedAt, r.CoverageKeysJson))));
    }
}
