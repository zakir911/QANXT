using QaNxt.Application.Abstractions;
using QaNxt.Domain.Enums;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Text;

namespace QaNxt.Application.Dashboard;

public sealed record DashboardSummary(
    /// <summary>
    /// How many projects and applications this view covers. With a project selected both
    /// describe that project; with none, the whole tenant. The console showed neither, so a
    /// reader could not tell an empty dashboard from an empty deployment.
    /// </summary>
    int TotalProjects, int TotalApplications,
    int TotalTests, int EnabledTests, int ExecutionsInWindow,
    int Passed, int Failed, int Skipped, int Blocked, int Healed, int Flaky,
    decimal PassRatePercent, decimal FailureRatePercent, int AverageDurationMs,
    int NewFailures, int OpenDefects, int PendingHealingProposals,
    int RegressionRiskScore, string RegressionRiskRationale,
    /// <summary>
    /// <see cref="Failed"/> split by whose problem each failure is, by the rule the run page,
    /// its downloads and its report read (<see cref="Diagnosis.FailureKinds"/>). A bare "Failed
    /// 15" beside "Open defects 8" left a reader to guess where the other seven went.
    /// </summary>
    int ApplicationFailures = 0, int TestProblems = 0, int EnvironmentProblems = 0,
    /// <summary>Bugs filed by a run and waiting for a person to confirm or reject them. Not
    /// open until confirmed, by design; but a dashboard reading "Open defects 0" with eight of
    /// these waiting told nobody there was anything to review.</summary>
    int ProposedDefects = 0,
    /// <summary>Of <see cref="ApplicationFailures"/>: failed tests filed under a bug, and failed
    /// tests whose cause the evidence does not settle. See <see cref="Diagnosis.FailureKinds.OutcomeOf"/>.</summary>
    int BugFailures = 0, int ReviewFailures = 0);

public sealed record TrendPoint(DateOnly Date, int Passed, int Failed, int Healed, int Flaky, decimal PassRatePercent);

public sealed record FailingTest(Guid TestCaseId, string Reference, string Name, int FailureCount,
    int ExecutionCount, string? LastMessage, FailureCategory? Category, DateTimeOffset? LastFailedAt);

public sealed record UnstableTest(Guid TestCaseId, string Reference, string Name, int FlakinessScore,
    int ExecutionCount, int PassCount, int FailCount);

public sealed record CategoryCount(FailureCategory Category, int Count);

public sealed record HealingStatistics(int Total, int Applied, int Proposed, int Approved, int Rejected,
    int AverageConfidence, int VerifiedCount);

public sealed record DashboardView(
    DashboardSummary Summary,
    IReadOnlyList<TrendPoint> Trend,
    IReadOnlyList<FailingTest> TopFailingTests,
    IReadOnlyList<UnstableTest> TopUnstableTests,
    IReadOnlyList<CategoryCount> FailureCategories,
    HealingStatistics Healing,
    IReadOnlyList<DurationPoint> SlowestTests,
    /// <summary>Security, always present.</summary>
    /// <remarks>
    /// Not nullable, for the same reason the release report's posture is not: a dashboard that
    /// shows a security section only when a scan exists reads as though security is fine
    /// whenever it is missing. Absence of a section and absence of a problem look identical,
    /// and only one of them is usually true.
    ///
    /// This is also what "first-class alongside UI testing and API testing" has to mean in
    /// practice. Everything else the brief lists is on this view; security was the one thing
    /// somebody could look at the overview and never learn anything about.
    /// </remarks>
    QaNxt.Application.Security.SecurityOverview Security);

public sealed record DurationPoint(Guid TestCaseId, string Reference, string Name, int AverageDurationMs);

public interface IDashboardService
{
    Task<DashboardView> GetAsync(Guid? projectId, int windowDays, CancellationToken ct = default);
}

/// <summary>Aggregates the numbers the dashboard shows.
///
/// Every figure here is computed from stored executions — nothing is estimated, sampled or
/// placeholder. Where a number cannot be computed honestly (no executions in the window),
/// it is reported as zero with the window stated, rather than filled in.</summary>
public sealed class DashboardService : IDashboardService
{
    private readonly IQaNxtDbContext _db;
    private readonly IClock _clock;

    private readonly QaNxt.Application.Security.ISecurityOverviewService _security;

    public DashboardService(
        IQaNxtDbContext db, IClock clock, QaNxt.Application.Security.ISecurityOverviewService security)
    {
        _db = db;
        _clock = clock;
        _security = security;
    }

    public async Task<DashboardView> GetAsync(Guid? projectId, int windowDays, CancellationToken ct = default)
    {
        var window = Math.Clamp(windowDays, 1, 365);
        var since = _clock.UtcNow.AddDays(-window);

        var executions = _db.TestExecutions.Where(e => e.CompletedAt >= since);
        var testCases = _db.TestCases.AsQueryable();
        var failures = _db.Failures.Where(f => f.LastSeenAt >= since);
        var healing = _db.HealingEvents.Where(h => h.OccurredAt >= since);
        var defects = _db.Defects.AsQueryable();

        if (projectId is not null)
        {
            executions = executions.Where(e => e.TestCase!.ProjectId == projectId);
            testCases = testCases.Where(tc => tc.ProjectId == projectId);
            failures = failures.Where(f => f.ProjectId == projectId);
            healing = healing.Where(h => h.ProjectId == projectId);
            defects = defects.Where(d => d.ProjectId == projectId);
        }

        var statuses = await executions
            .Select(e => new { e.Status, e.DurationMs, e.CompletedAt, e.TestCaseId })
            .ToListAsync(ct);

        var passed = statuses.Count(s => s.Status is ExecutionStatus.Passed or ExecutionStatus.Flaky);
        var failed = statuses.Count(s => s.Status is ExecutionStatus.Failed or ExecutionStatus.Error);
        var healed = statuses.Count(s => s.Status == ExecutionStatus.Healed);
        var flaky = statuses.Count(s => s.Status == ExecutionStatus.Flaky);
        var skipped = statuses.Count(s => s.Status == ExecutionStatus.Skipped);
        var blocked = statuses.Count(s => s.Status == ExecutionStatus.Blocked);

        var failedOutcomes = (await executions
            .Where(e => e.Status == ExecutionStatus.Failed || e.Status == ExecutionStatus.Error)
            .Select(e => new
            {
                Category = _db.Failures.Where(f => f.TestExecutionId == e.Id).Select(f => (FailureCategory?)f.Category).FirstOrDefault(),
                Rejected = _db.Failures.Where(f => f.TestExecutionId == e.Id && f.DefectId != null)
                    .Select(f => (bool?)_db.Defects.Any(d => d.Id == f.DefectId && d.Status == DefectStatus.Rejected)).FirstOrDefault()
            })
            .ToListAsync(ct))
            .Select(f => Diagnosis.FailureKinds.OutcomeOf(f.Category, f.Rejected)).ToList();
        int OfKind(string kind) => failedOutcomes.Count(o => o == kind);

        var bugFailures = OfKind(Diagnosis.FailureKinds.Bug);
        var reviewFailures = OfKind(Diagnosis.FailureKinds.Review);
        var applicationFailures = bugFailures + reviewFailures;

        // Blocked and skipped executions never reached a verdict, so including them in the
        // pass rate would make an unreachable environment look like a quality problem. A test
        // that failed as a test or environment problem did not reach one about the application
        // either: counting it put this rate at 90.9% beside the run page's 94.4% for one run.
        var verdicts = passed + applicationFailures + healed;
        var passRate = verdicts == 0 ? 0m : Math.Round((passed + healed) * 100m / verdicts, 1);
        var failureRate = verdicts == 0 ? 0m : Math.Round(applicationFailures * 100m / verdicts, 1);

        var totalTests = await testCases.CountAsync(ct);
        var enabledTests = await testCases.CountAsync(tc => tc.IsEnabled, ct);
        var notTheApplication = Diagnosis.FailureKinds.NotTheApplication;
        var newFailures = await failures.CountAsync(f => f.IsNewFailure && !notTheApplication.Contains(f.Category), ct);
        var openDefects = await defects.CountAsync(d =>
            d.Status == DefectStatus.Open || d.Status == DefectStatus.Triaged || d.Status == DefectStatus.InProgress, ct);
        var proposedDefects = await defects.CountAsync(d => d.Status == DefectStatus.Proposed, ct);
        var pendingHealing = await healing.CountAsync(h => h.Outcome == HealingOutcome.Proposed, ct);

        // What this view covers. Scoped the same way everything else here is: one project
        // when one is selected, the whole tenant when none is. Without these a reader could
        // not tell "this project has nothing yet" from "this deployment has nothing yet",
        // and the console had no figure for either.
        var totalProjects = projectId is null ? await _db.Projects.CountAsync(ct) : 1;
        var totalApplications = projectId is null
            ? await _db.Applications.CountAsync(ct)
            : await _db.Applications.CountAsync(a => a.ProjectId == projectId, ct);

        var (riskScore, rationale) = ComputeRegressionRisk(passRate, applicationFailures, newFailures, flaky, verdicts);

        return new DashboardView(
            new DashboardSummary(
                totalProjects, totalApplications,
                totalTests, enabledTests, statuses.Count, passed, failed, skipped, blocked, healed, flaky,
                passRate, failureRate,
                statuses.Count == 0 ? 0 : (int)statuses.Average(s => s.DurationMs),
                newFailures, openDefects, pendingHealing, riskScore, rationale,
                applicationFailures, OfKind(Diagnosis.FailureKinds.Test),
                OfKind(Diagnosis.FailureKinds.Environment), proposedDefects, bugFailures, reviewFailures),
            await BuildTrendAsync(statuses, window),
            await TopFailingAsync(projectId, since, ct),
            await TopUnstableAsync(testCases, ct),
            await FailureCategoriesAsync(failures, ct),
            await HealingStatisticsAsync(healing, ct),
            await SlowestAsync(testCases, ct),
            // Not conditional on anything. A project nobody has scanned gets a security
            // section saying exactly that, rather than no section at all.
            await _security.ForProjectAsync(projectId, ct));
    }

    /// <summary>A composite of the signals that actually predict a bad release: how much is
    /// failing, how much of it is new, and how much of the suite cannot be trusted.</summary>
    private static (int Score, string Rationale) ComputeRegressionRisk(
        decimal passRate, int failed, int newFailures, int flaky, int verdicts)
    {
        if (verdicts == 0)
            return (0, "No executions completed in this window, so there is nothing to assess.");

        var reasons = new List<string>();
        var score = 0;

        var failureWeight = (int)Math.Min(40, (100 - passRate) * 0.8m);
        if (failureWeight > 0)
        {
            score += failureWeight;
            reasons.Add($"the pass rate is {passRate}%");
        }

        if (newFailures > 0)
        {
            // New failures matter more than familiar ones: they correlate with the change
            // that was just made.
            var weight = Math.Min(35, newFailures * 7);
            score += weight;
            reasons.Add($"{Say.CountIs(newFailures, "failure")} new");
        }

        if (flaky > 0)
        {
            var weight = Math.Min(15, flaky * 3);
            score += weight;
            reasons.Add($"{Say.CountWas(flaky, "execution")} unstable");
        }

        if (verdicts < 5)
        {
            score += 10;
            reasons.Add($"only {Say.Count(verdicts, "execution")} ran, so coverage of this window is thin");
        }

        score = Math.Clamp(score, 0, 100);
        var rationale = reasons.Count == 0
            ? $"All {Say.Count(verdicts, "execution")} passed and nothing is unstable."
            : $"Scored {score}/100 because {string.Join(", and ", reasons)}.";

        return (score, rationale);
    }

    private Task<IReadOnlyList<TrendPoint>> BuildTrendAsync(
        IReadOnlyList<dynamic> statuses, int window)
    {
        var byDay = statuses
            .Where(s => s.CompletedAt != null)
            .GroupBy(s => DateOnly.FromDateTime(((DateTimeOffset)s.CompletedAt!).UtcDateTime))
            .OrderBy(g => g.Key)
            .Select(g =>
            {
                var dayPassed = g.Count(x => x.Status == ExecutionStatus.Passed || x.Status == ExecutionStatus.Flaky);
                var dayFailed = g.Count(x => x.Status == ExecutionStatus.Failed || x.Status == ExecutionStatus.Error);
                var dayHealed = g.Count(x => x.Status == ExecutionStatus.Healed);
                var dayFlaky = g.Count(x => x.Status == ExecutionStatus.Flaky);
                var dayVerdicts = dayPassed + dayFailed + dayHealed;
                return new TrendPoint(g.Key, dayPassed, dayFailed, dayHealed, dayFlaky,
                    dayVerdicts == 0 ? 0m : Math.Round((dayPassed + dayHealed) * 100m / dayVerdicts, 1));
            })
            .ToList();

        return Task.FromResult<IReadOnlyList<TrendPoint>>(byDay);
    }

    private async Task<IReadOnlyList<FailingTest>> TopFailingAsync(Guid? projectId, DateTimeOffset since, CancellationToken ct)
    {
        var query = _db.Failures.Where(f => f.LastSeenAt >= since);
        if (projectId is not null) query = query.Where(f => f.ProjectId == projectId);

        // Aggregate in the database, keeping the shape to primitives EF can translate.
        var aggregated = await query
            .GroupBy(f => f.TestCaseId)
            .Select(g => new
            {
                TestCaseId = g.Key,
                FailureCount = g.Sum(f => f.OccurrenceCount),
                LastFailedAt = g.Max(f => f.LastSeenAt)
            })
            .OrderByDescending(x => x.FailureCount)
            .Take(10)
            .ToListAsync(ct);

        if (aggregated.Count == 0) return System.Array.Empty<FailingTest>();

        var testCaseIds = aggregated.Select(a => a.TestCaseId).ToList();

        // The most recent failure per test supplies the message and category shown.
        var latest = await query
            .Where(f => testCaseIds.Contains(f.TestCaseId))
            .OrderByDescending(f => f.LastSeenAt)
            .Select(f => new { f.TestCaseId, f.RawMessage, f.Category, f.LastSeenAt })
            .ToListAsync(ct);

        var cases = await _db.TestCases
            .Where(tc => testCaseIds.Contains(tc.Id))
            .Select(tc => new { tc.Id, tc.Reference, tc.Name, tc.ExecutionCount })
            .ToListAsync(ct);

        return aggregated
            .Select(a =>
            {
                var testCase = cases.FirstOrDefault(c => c.Id == a.TestCaseId);
                var mostRecent = latest.FirstOrDefault(l => l.TestCaseId == a.TestCaseId);
                return new FailingTest(
                    a.TestCaseId,
                    testCase?.Reference ?? "(deleted)",
                    testCase?.Name ?? "(deleted test)",
                    a.FailureCount,
                    testCase?.ExecutionCount ?? 0,
                    mostRecent?.RawMessage,
                    mostRecent?.Category,
                    a.LastFailedAt);
            })
            .Where(f => f.Reference != "(deleted)")
            .ToList();
    }

    private async Task<IReadOnlyList<UnstableTest>> TopUnstableAsync(IQueryable<Domain.Testing.TestCase> testCases, CancellationToken ct)
        => await testCases
            .Where(tc => tc.FlakinessScore > 0)
            .OrderByDescending(tc => tc.FlakinessScore)
            .Take(10)
            .Select(tc => new UnstableTest(tc.Id, tc.Reference, tc.Name, tc.FlakinessScore,
                tc.ExecutionCount, tc.PassCount, tc.FailCount))
            .ToListAsync(ct);

    private async Task<IReadOnlyList<CategoryCount>> FailureCategoriesAsync(IQueryable<Domain.Diagnosis.Failure> failures, CancellationToken ct)
    {
        // Grouped in the database, then shaped into the record in memory: EF cannot
        // translate a projection into a type with a constructor at the tail of a GroupBy.
        var grouped = await failures
            .GroupBy(f => f.Category)
            .Select(g => new { Category = g.Key, Count = g.Count() })
            .ToListAsync(ct);

        return grouped
            .OrderByDescending(g => g.Count)
            .Select(g => new CategoryCount(g.Category, g.Count))
            .ToList();
    }

    private async Task<HealingStatistics> HealingStatisticsAsync(IQueryable<Domain.Diagnosis.HealingEvent> healing, CancellationToken ct)
    {
        var events = await healing.Select(h => new { h.Outcome, h.Confidence, h.OutcomeVerified }).ToListAsync(ct);

        return new HealingStatistics(
            events.Count,
            events.Count(e => e.Outcome == HealingOutcome.Applied),
            events.Count(e => e.Outcome == HealingOutcome.Proposed),
            events.Count(e => e.Outcome == HealingOutcome.Approved),
            events.Count(e => e.Outcome == HealingOutcome.Rejected),
            events.Count == 0 ? 0 : (int)events.Average(e => e.Confidence),
            events.Count(e => e.OutcomeVerified));
    }

    private async Task<IReadOnlyList<DurationPoint>> SlowestAsync(IQueryable<Domain.Testing.TestCase> testCases, CancellationToken ct)
        => await testCases
            .Where(tc => tc.AverageDurationMs > 0)
            .OrderByDescending(tc => tc.AverageDurationMs)
            .Take(10)
            .Select(tc => new DurationPoint(tc.Id, tc.Reference, tc.Name, tc.AverageDurationMs))
            .ToListAsync(ct);
}
