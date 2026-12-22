using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;

namespace QaNxt.Application.Reporting;

public interface IRunWorkbookService
{
    /// <summary>A run as an Excel workbook: a summary sheet and one row per test execution.</summary>
    Task<Result<ExportedFile>> ForRunAsync(Guid runId, CancellationToken ct = default);
}

/// <summary>
/// A test run as an Excel workbook, for people who report on runs in a spreadsheet.
/// </summary>
/// <remarks>
/// Every attempt is a row, because a retry is part of what happened; the <c>Counted</c> column
/// says which attempt the run's totals and the quality gate use (the latest one for each test),
/// so a sum over the sheet agrees with the run when filtered on it.
/// </remarks>
public sealed class RunWorkbookService : IRunWorkbookService
{
    private readonly IQaNxtDbContext _db;
    public RunWorkbookService(IQaNxtDbContext db) => _db = db;

    public static readonly string[] TestColumns =
    {
        "Reference", "Test", "Suite", "Priority", "Status", "Attempt", "Counted", "Duration (ms)",
        "Steps passed", "Steps failed", "Steps healed", "Failure category", "Confidence (%)",
        "What the platform concluded", "Error message", "Browser", "Browser version", "Started", "Completed"
    };

    public async Task<Result<ExportedFile>> ForRunAsync(Guid runId, CancellationToken ct = default)
    {
        var run = await _db.TestRuns.AsNoTracking().FirstOrDefaultAsync(r => r.Id == runId, ct);
        if (run is null) return Error.NotFound("The test run");

        var executions = await _db.TestExecutions.AsNoTracking()
            .Where(e => e.TestRunId == runId)
            .OrderBy(e => e.TestCase!.Reference).ThenBy(e => e.Attempt)
            .Select(e => new
            {
                e.Id, e.TestCaseId, Reference = e.TestCase!.Reference, Name = e.TestCase.Name,
                Suite = e.TestCase.TestSuite != null ? e.TestCase.TestSuite.Name : null, e.TestCase.Priority,
                e.Status, e.Attempt, e.DurationMs, e.StepsPassed, e.StepsFailed, e.StepsHealed,
                e.ErrorMessage, e.Browser, e.BrowserVersion, e.StartedAt, e.CompletedAt
            }).ToListAsync(ct);
        var ids = executions.Select(e => e.Id).ToList();
        var failures = await _db.Failures.AsNoTracking()
            .Where(f => ids.Contains(f.TestExecutionId))
            .Select(f => new { f.TestExecutionId, f.Category, f.CategoryConfidence, Summary = f.Analysis != null ? f.Analysis.Summary : null })
            .ToListAsync(ct);
        var failureOf = failures.GroupBy(f => f.TestExecutionId).ToDictionary(g => g.Key, g => g.First());
        var latest = executions.GroupBy(e => e.TestCaseId).ToDictionary(g => g.Key, g => g.Max(e => e.Attempt));

        var rows = executions.Select(e =>
        {
            failureOf.TryGetValue(e.Id, out var f);
            return (IReadOnlyList<object?>)new object?[]
            {
                e.Reference, e.Name, e.Suite, e.Priority.ToString(), e.Status.ToString(), e.Attempt, e.Attempt == latest[e.TestCaseId],
                e.DurationMs, e.StepsPassed, e.StepsFailed, e.StepsHealed,
                f?.Category.ToString(), f is null ? null : f.CategoryConfidence, f?.Summary, e.ErrorMessage,
                e.Browser.ToString(), e.BrowserVersion, e.StartedAt, e.CompletedAt
            };
        }).ToList();

        var summary = new List<IReadOnlyList<object?>>
        {
            new object?[] { "Run", run.Name },
            new object?[] { "Status", run.Status.ToString() },
            new object?[] { "Started", run.StartedAt },
            new object?[] { "Completed", run.CompletedAt },
            new object?[] { "Duration (s)", Math.Round(run.DurationMs / 1000.0, 1) },
            new object?[] { "Browser", run.Browser.ToString() },
            new object?[] { "Tests", run.TotalCount },
            new object?[] { "Passed", run.PassedCount },
            new object?[] { "Failed", run.FailedCount },
            new object?[] { "Blocked", run.BlockedCount },
            new object?[] { "Skipped", run.SkippedCount },
            new object?[] { "Healed", run.HealedCount },
            new object?[] { "Flaky (passed on a retry)", run.FlakyCount },
            new object?[] { "Quality gate", run.QualityGatePassed switch { true => "Passed", false => "Failed", null => "Not evaluated" } },
            new object?[] { "Application build", run.ApplicationBuildRef },
            new object?[] { "Commit", run.CiCommitSha },
            new object?[] { "Branch", run.CiBranch }
        };

        var content = XlsxWriter.Write(new[]
        {
            new XlsxSheet("Summary", new[] { "Field", "Value" }, summary),
            new XlsxSheet("Tests", TestColumns, rows)
        });
        var safe = new string(run.Name.Select(ch => char.IsLetterOrDigit(ch) ? ch : '-').ToArray()).Trim('-');
        return Result<ExportedFile>.Success(new ExportedFile(content, XlsxWriter.ContentType, $"qanxt-run-{(safe.Length == 0 ? run.Id.ToString("N")[..8] : safe[..Math.Min(safe.Length, 60)])}.xlsx"));
    }
}
