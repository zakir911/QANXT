using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Applications;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;

namespace QaNxt.Application.Forms;

/// <summary>TSC-051: every page against every page-level check.
///
/// A coverage percentage says how much ran; it does not say which page missed which check. The
/// grid does. Each cell is the page's result for that check, from the latest execution of its
/// test:
///
/// - <c>passed</c>: it passed (or passed after an approved heal);
/// - <c>failed</c>: it failed and the failure was classified as the application's;
/// - <c>needs-review</c>: it failed for a reason not yet pinned on the application (the
///   classifier said test, environment, timing or unknown), or it was flaky;
/// - <c>skipped</c>: it was blocked, skipped or cancelled, so it says nothing about the page;
/// - <c>not-run</c>: it exists and has not run;
/// - <c>not-applicable</c>: no such check was designed for this page.
///
/// Where a page has more than one test for a check (one per stated rule), the cell is the worst
/// of them, so a single failing rule is never hidden behind a passing one.</summary>
public sealed partial class CoverageService
{
    internal const string BusinessRuleCheck = "business-rule";

    private static readonly string[] CellOrder = { "failed", "needs-review", "skipped", "not-run", "passed" };

    /// <summary>Stated-rule tests are one per rule; they share a column.</summary>
    internal static string CheckOf(string technique)
        => technique.StartsWith("business-rule-", StringComparison.Ordinal) ? BusinessRuleCheck : technique;

    public static CheckCell Cell(ExecutionStatus? status, DateTimeOffset? executedAt, FailureCategory? failure, Guid testCaseId)
    {
        if (executedAt is null || status is null or ExecutionStatus.Pending or ExecutionStatus.Queued or ExecutionStatus.Running)
            return new CheckCell("not-run", testCaseId, null);
        return status switch
        {
            ExecutionStatus.Passed => new CheckCell("passed", testCaseId, null),
            ExecutionStatus.Healed => new CheckCell("passed", testCaseId, "passed after an approved heal"),
            ExecutionStatus.Flaky => new CheckCell("needs-review", testCaseId, "flaky: it passed and failed on the same build"),
            ExecutionStatus.Failed or ExecutionStatus.Error or ExecutionStatus.TimedOut => failure == FailureCategory.ApplicationDefect
                ? new CheckCell("failed", testCaseId, null)
                : new CheckCell("needs-review", testCaseId, failure is null or FailureCategory.Unknown
                    ? "failed, and the cause is not classified yet"
                    : $"failed, classified as {System.Text.RegularExpressions.Regex.Replace(failure.Value.ToString(), "(?<!^)([A-Z])", " $1").ToLowerInvariant()} rather than the application's"),
            _ => new CheckCell("skipped", testCaseId, $"{status.Value.ToString().ToLowerInvariant()}, so it says nothing about the page")
        };
    }

    public async Task<Result<CheckGrid>> CheckGridAsync(Guid applicationId, CancellationToken ct = default)
    {
        if (!await _db.Applications.AnyAsync(a => a.Id == applicationId, ct)) return Error.NotFound("The application");
        var pages = await _db.ApplicationPages.Active().Where(p => p.ApplicationId == applicationId)
            .OrderBy(p => p.Route).Select(p => new { p.Id, p.Route, p.Title, p.DisplayName }).ToListAsync(ct);
        var tests = await _db.TestCases
            .Where(tc => tc.ApplicationId == applicationId && tc.Lifecycle == TestCaseLifecycle.Active && tc.Technique != null && tc.ApplicationFormId == null)
            .Select(tc => new { tc.Id, tc.Technique, tc.CoverageKeysJson, tc.LastStatus, tc.LastExecutedAt }).ToListAsync(ct);
        var testIds = tests.Select(t => t.Id).ToList();
        var latestFailure = (await _db.Failures.Where(f => testIds.Contains(f.TestCaseId))
                .Select(f => new { f.TestCaseId, f.Category, f.LastSeenAt }).ToListAsync(ct))
            .GroupBy(f => f.TestCaseId).ToDictionary(g => g.Key, g => g.OrderByDescending(f => f.LastSeenAt).First().Category);

        var byPage = new Dictionary<Guid, Dictionary<string, CheckCell>>();
        foreach (var test in tests)
        {
            var check = CheckOf(test.Technique!);
            var cell = Cell(test.LastStatus, test.LastExecutedAt, latestFailure.TryGetValue(test.Id, out var category) ? category : null, test.Id);
            foreach (var key in CoverageKeys(test.CoverageKeysJson).Where(k => k.StartsWith("page:", StringComparison.Ordinal)))
            {
                if (!Guid.TryParseExact(key["page:".Length..], "N", out var pageId)) continue;
                var cells = byPage.TryGetValue(pageId, out var c) ? c : byPage[pageId] = new Dictionary<string, CheckCell>(StringComparer.Ordinal);
                if (!cells.TryGetValue(check, out var held) || Array.IndexOf(CellOrder, cell.Status) < Array.IndexOf(CellOrder, held.Status))
                    cells[check] = cell;
            }
        }

        var shown = pages.Select(p => p.Id).ToHashSet();
        var checks = byPage.Where(kv => shown.Contains(kv.Key)).SelectMany(kv => kv.Value.Keys)
            .GroupBy(k => k, StringComparer.Ordinal).OrderByDescending(g => g.Count()).ThenBy(g => g.Key, StringComparer.Ordinal)
            .Select(g => g.Key).ToList();
        var notApplicable = new CheckCell("not-applicable", null, "no such check was designed for this page");
        var rows = pages.Select(p => new CheckGridRow(p.Id, p.Route, p.DisplayName ?? p.Title,
            checks.ToDictionary(check => check, check => byPage.TryGetValue(p.Id, out var cells) && cells.TryGetValue(check, out var cell) ? cell : notApplicable,
                StringComparer.Ordinal))).ToList();
        var totals = rows.SelectMany(r => r.Cells.Values).GroupBy(c => c.Status).ToDictionary(g => g.Key, g => g.Count());
        return Result<CheckGrid>.Success(new CheckGrid(checks, rows, totals));
    }
}
