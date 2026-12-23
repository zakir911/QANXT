using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Application.Notifications;
using QaNxt.Application.Security;
using QaNxt.Domain.Common;
using QaNxt.Domain.Diagnosis;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Evidence;
using QaNxt.Domain.Testing;

namespace QaNxt.Application.Reporting;

public interface IRunBugReportService
{
    Task<Result<RunBugReport>> BuildAsync(Guid runId, CancellationToken ct = default);

    /// <summary>The report as a file: <c>html</c> (one self-contained page, screenshots
    /// embedded), <c>zip</c> (that page, a Markdown copy, JSON and every evidence file) or
    /// <c>json</c>.</summary>
    Task<Result<ReportFile>> ExportAsync(Guid runId, string format, CancellationToken ct = default);
}

/// <summary>Assembles <see cref="RunBugReport"/> from what a run stored. Nothing is inferred
/// that the run did not observe: steps are the actions that ran, values are the values
/// typed, requests are the requests recorded, and the "where to look" note says plainly that
/// it is a starting point drawn from the symptom, not a diagnosis of the code, and the report says so once beside the heading.</summary>
public sealed class RunBugReportService : IRunBugReportService
{
    private const int MaxExchangesPerBug = 10;
    private const int MaxConsoleLinesPerBug = 20;
    private const int MaxExtraScreenshotsPerBug = 5;

    private static readonly FailureCategory[] NotProduct =
    {
        FailureCategory.LocatorChange, FailureCategory.TestDefect, FailureCategory.EnvironmentDefect,
        FailureCategory.NetworkIssue, FailureCategory.AuthenticationIssue, FailureCategory.ThirdPartyDependency,
        // The test's own data no longer suits the environment. It was missing from this list
        // while the classifier had no rule that produced it; a stale dropdown option made 26
        // failures on one run, and every one of them would have been filed against the
        // application.
        FailureCategory.DataIssue
    };

    private static readonly ExecutionStatus[] FailedStatuses =
        { ExecutionStatus.Failed, ExecutionStatus.Error, ExecutionStatus.TimedOut };

    private readonly IQaNxtDbContext _db;
    private readonly IArtifactStore _store;
    private readonly IClock _clock;
    private readonly string? _consoleUrl;

    public RunBugReportService(IQaNxtDbContext db, IArtifactStore store, IClock clock, NotificationOptions? options = null)
    {
        _db = db;
        _store = store;
        _clock = clock;
        _consoleUrl = options?.ConsoleBaseUrl?.TrimEnd('/');
    }

    public async Task<Result<ReportFile>> ExportAsync(Guid runId, string format, CancellationToken ct = default)
    {
        format = (format ?? "html").Trim().ToLowerInvariant();
        if (format is not ("html" or "zip" or "json"))
            return Error.Validation("The report format must be html, zip or json.");

        var built = await BuildAsync(runId, ct);
        if (!built.IsSuccess) return built.Error!;
        var report = built.Value!;
        var baseName = $"qanxt-bug-report-{Slug(report.Run.Name)}-{(report.Run.StartedAt ?? report.GeneratedAt):yyyyMMdd-HHmm}";

        switch (format)
        {
            case "json":
                return Result<ReportFile>.Success(new ReportFile($"{baseName}.json", "application/json",
                    JsonSerializer.SerializeToUtf8Bytes(report, RunBugReportRenderer.Json)));
            case "zip":
                return Result<ReportFile>.Success(new ReportFile($"{baseName}.zip", "application/zip",
                    await RunBugReportRenderer.ZipAsync(report, ReadArtifactAsync, ct)));
            default:
                var html = await RunBugReportRenderer.HtmlAsync(report, ReadArtifactAsync, ct);
                return Result<ReportFile>.Success(new ReportFile($"{baseName}.html", "text/html; charset=utf-8", System.Text.Encoding.UTF8.GetBytes(html)));
        }
    }

    private async Task<byte[]?> ReadArtifactAsync(ReportArtifact artifact, CancellationToken ct)
    {
        await using var stream = await _store.GetAsync(artifact.StorageKey, ct);
        if (stream is null) return null;
        using var buffer = new MemoryStream();
        await stream.CopyToAsync(buffer, ct);
        return buffer.ToArray();
    }

    public async Task<Result<RunBugReport>> BuildAsync(Guid runId, CancellationToken ct = default)
    {
        var run = await _db.TestRuns.FirstOrDefaultAsync(r => r.Id == runId, ct);
        if (run is null) return Error.NotFound("The test run");

        var project = await _db.Projects.Where(p => p.Id == run.ProjectId).Select(p => p.Name).FirstOrDefaultAsync(ct) ?? "(project)";
        var environment = run.EnvironmentId is null ? null
            : await _db.Environments.Where(e => e.Id == run.EnvironmentId).Select(e => new { e.Name, e.BaseUrl }).FirstOrDefaultAsync(ct);

        // Every attempt, so a test that failed and then passed on retry is reported as such;
        // the verdict is the latest attempt's.
        var attempts = await _db.TestExecutions.Include(e => e.TestCase)
            .Where(e => e.TestRunId == runId).ToListAsync(ct);
        var latest = attempts.GroupBy(e => e.TestCaseId)
            .Select(g => g.OrderByDescending(e => e.Attempt).ThenByDescending(e => e.CreatedAt).First()).ToList();

        var applicationIds = latest.Select(e => e.TestCase?.ApplicationId).Where(id => id is not null).Select(id => id!.Value).Distinct().ToList();
        var applications = await _db.Applications.Where(a => applicationIds.Contains(a.Id))
            .Select(a => new { a.Id, a.Name, a.BaseUrl }).ToListAsync(ct);
        var applicationName = applications.ToDictionary(a => a.Id, a => a.Name);

        var failedExecutions = latest.Where(e => FailedStatuses.Contains(e.Status)).ToList();
        var failedIds = failedExecutions.Select(e => e.Id).ToList();
        var failures = await _db.Failures.Where(f => failedIds.Contains(f.TestExecutionId)).ToListAsync(ct);
        var failureByExecution = failures.GroupBy(f => f.TestExecutionId).ToDictionary(g => g.Key, g => g.OrderBy(f => f.CreatedAt).First());

        var defectIds = failures.Where(f => f.DefectId is not null).Select(f => f.DefectId!.Value).Distinct().ToList();
        var defects = await _db.Defects.Where(d => defectIds.Contains(d.Id)).ToDictionaryAsync(d => d.Id, ct);
        var defectOrder = await _db.Defects.Where(d => d.ProjectId == run.ProjectId).OrderBy(d => d.CreatedAt).Select(d => d.Id).ToListAsync(ct);
        var regressionIds = defects.Values.Where(d => d.RegressionTestCaseId is not null).Select(d => d.RegressionTestCaseId!.Value).ToList();
        var regressionRefs = await _db.TestCases.Where(tc => regressionIds.Contains(tc.Id)).ToDictionaryAsync(tc => tc.Id, tc => tc.Reference, ct);

        var formIds = failedExecutions.Select(e => e.TestCase?.ApplicationFormId).Where(id => id is not null).Select(id => id!.Value).Distinct().ToList();
        var forms = await _db.ApplicationForms.Where(f => formIds.Contains(f.Id)).ToDictionaryAsync(f => f.Id, ct);

        var actions = (await _db.TestActions.Where(a => failedIds.Contains(a.TestExecutionId)).ToListAsync(ct))
            .GroupBy(a => a.TestExecutionId).ToDictionary(g => g.Key, g => g.OrderBy(a => a.Order).ToList());
        var artifacts = (await _db.Artifacts.Where(a => a.TestExecutionId != null && failedIds.Contains(a.TestExecutionId.Value)).ToListAsync(ct))
            .GroupBy(a => a.TestExecutionId!.Value).ToDictionary(g => g.Key, g => g.ToList());
        var testCaseIds = failedExecutions.Select(e => e.TestCaseId).ToList();
        var steps = (await _db.TestSteps.Where(s => testCaseIds.Contains(s.TestCaseId)).ToListAsync(ct))
            .GroupBy(s => s.TestCaseId).ToDictionary(g => g.Key, g => g.OrderBy(s => s.Order).ToList());

        // Group: a failure attached to a live defect is a bug; the rest is somebody else's work.
        var bugGroups = new List<List<TestExecution>>();
        var others = new List<ReportOtherFailure>();
        foreach (var group in failedExecutions.GroupBy(e => failureByExecution.TryGetValue(e.Id, out var f) && f.DefectId is { } d
                     && defects.TryGetValue(d, out var defect) && defect.Status is not (DefectStatus.Rejected or DefectStatus.Duplicate) ? d : (Guid?)null))
        {
            if (group.Key is not null) { bugGroups.Add(group.ToList()); continue; }
            foreach (var execution in group)
            {
                var failure = failureByExecution.GetValueOrDefault(execution.Id);
                var rejected = failure?.DefectId is { } d && defects.TryGetValue(d, out var defect)
                    && defect.Status is DefectStatus.Rejected or DefectStatus.Duplicate;
                if (!rejected && failure is not null && !NotProduct.Contains(failure.Category) && IsProductSymptom(failure, actions.GetValueOrDefault(execution.Id)))
                {
                    // A product failure that was never correlated (the correlation runs on
                    // ingest; an older run predates it). It is still the developer's.
                    bugGroups.Add(new List<TestExecution> { execution });
                    continue;
                }
                others.Add(new ReportOtherFailure(
                    execution.TestCase?.Reference ?? "(test)", execution.TestCase?.Name ?? "(deleted test)",
                    rejected ? "Rejected as a product defect" : Classification(failure?.Category),
                    Masked(failure?.RawMessage ?? execution.ErrorMessage ?? "The test failed without a message."),
                    rejected ? "Nobody — a person reviewed this and decided it is not a defect." : WhoActs(failure?.Category),
                    execution.Id));
            }
        }

        // Network and console only for the execution each bug is shown with: they are the
        // evidence, and loading them for every failing test would make a big run slow.
        var representatives = bugGroups.Select(g => Representative(g)).ToList();
        var repIds = representatives.Select(e => e.Id).ToList();
        var network = (await _db.NetworkEvents.Where(n => n.TestExecutionId != null && repIds.Contains(n.TestExecutionId.Value)).ToListAsync(ct))
            .GroupBy(n => n.TestExecutionId!.Value).ToDictionary(g => g.Key, g => g.OrderBy(n => n.OccurredAt).ToList());
        var consoleEvents = (await _db.ConsoleEvents.Where(c => c.TestExecutionId != null && repIds.Contains(c.TestExecutionId.Value)).ToListAsync(ct))
            .GroupBy(c => c.TestExecutionId!.Value).ToDictionary(g => g.Key, g => g.OrderBy(c => c.OccurredAt).ToList());

        var bugs = new List<(ReportBug Bug, int SeverityRank, int Affected)>();
        foreach (var group in bugGroups)
        {
            var execution = Representative(group);
            var testCase = execution.TestCase!;
            var failure = failureByExecution.GetValueOrDefault(execution.Id);
            var defect = failure?.DefectId is { } id ? defects.GetValueOrDefault(id) : null;
            var executionActions = actions.GetValueOrDefault(execution.Id) ?? new List<TestAction>();
            var failing = failure?.TestActionId is { } fa ? executionActions.FirstOrDefault(a => a.Id == fa)
                : executionActions.FirstOrDefault(a => a.Status == ExecutionStatus.Failed);
            var form = testCase.ApplicationFormId is { } formId ? forms.GetValueOrDefault(formId) : null;
            // Requests the test itself caused. The sign-in before the first step, and anything
            // else with no step of its own, is setup: it is not this bug's evidence, unless the
            // server failed on it.
            var allNetwork = network.GetValueOrDefault(execution.Id) ?? new List<NetworkEvent>();
            var executionNetwork = allNetwork.Any(n => n.TestActionId is not null)
                ? allNetwork.Where(n => n.TestActionId is not null || n.StatusCode >= 500).ToList()
                : allNetwork;
            // Only a bug about what was sent or answered shows requests; a layout or an
            // accessibility finding does not need the login call beside it.
            var aboutRequests = failing?.Action is BrowserActionType.AssertRequests or BrowserActionType.AssertFormAccepted
                    or BrowserActionType.AssertFormRejected or BrowserActionType.AssertNoServerError or BrowserActionType.AssertNoMarkupInjection
                    or BrowserActionType.AssertLoadTimeUnder or BrowserActionType.ApiRequest
                || executionNetwork.Any(n => n.StatusCode >= 500);
            if (!aboutRequests) executionNetwork = executionNetwork.Where(n => n.StatusCode >= 400 || n.IsFailed).ToList();
            var exchanges = Exchanges(executionNetwork);
            var serverError = executionNetwork.FirstOrDefault(n => n.StatusCode >= 500);
            var endpoint = (serverError ?? executionNetwork.FirstOrDefault(n => n.Method != "GET" && n.ResourceType is "xhr" or "fetch" or "document")) is { } e
                ? $"{e.Method} {PathOf(e.Url)}" : null;

            var reportSteps = Steps(executionActions, steps.GetValueOrDefault(testCase.Id), failing);
            var failingStep = reportSteps.FirstOrDefault(s => s.Status == "failed");
            var severity = defect?.Severity ?? SeverityOf(testCase);
            var number = defect is null ? 0 : defectOrder.IndexOf(defect.Id) + 1;
            var affected = group.OrderBy(e2 => e2.TestCase!.Priority).ThenBy(e2 => e2.TestCase!.Reference).Select(e2 =>
            {
                var f = failureByExecution.GetValueOrDefault(e2.Id);
                return new ReportAffectedTest(e2.TestCase!.Reference, e2.TestCase.Name, e2.TestCase.FieldKey, e2.TestCase.Technique,
                    PlainLanguage.Actual(failing?.Action, Masked(f?.RawMessage ?? e2.ErrorMessage ?? string.Empty)), Data(e2.TestCase.TestDataJson), e2.Id);
            }).ToList();

            var screenshots = Screenshots(artifacts.GetValueOrDefault(execution.Id), failing, testCase.Reference, primary: true);
            foreach (var other in group.Where(o => o.Id != execution.Id).Take(MaxExtraScreenshotsPerBug))
            {
                var otherFailure = failureByExecution.GetValueOrDefault(other.Id);
                var otherFailing = otherFailure?.TestActionId is { } ofa ? actions.GetValueOrDefault(other.Id)?.FirstOrDefault(a => a.Id == ofa) : null;
                screenshots.AddRange(Screenshots(artifacts.GetValueOrDefault(other.Id), otherFailing, other.TestCase!.Reference, primary: false)
                    .Where(s => screenshots.All(existing => existing.StorageKey != s.StorageKey)).Take(1));
            }

            // The page's text only when it carries the error: a server's error page, an
            // internal-detail leak, a refusal message. Otherwise it is a dump of whatever the
            // page showed — on an admin page, other people's data.
            var showsError = executionNetwork.Any(n => n.StatusCode >= 500)
                || failing?.Action is BrowserActionType.AssertNoServerError or BrowserActionType.AssertFormAccepted;
            var pageText = showsError ? await PageTextAsync(artifacts.GetValueOrDefault(execution.Id), failing, ct) : null;
            var engineMessage = Masked(failure?.RawMessage ?? failing?.ErrorMessage ?? execution.ErrorMessage ?? "The test failed.");
            // What happened, in a sentence a developer or tester can act on; the engine's own
            // message, with its selectors and rule ids, goes under technical detail.
            var actual = PlainLanguage.Actual(failing?.Action, engineMessage);
            var category = testCase.Category is { } c ? TestingTaxonomy.All.FirstOrDefault(t => t.Category == c)?.Name : null;
            var title = defect?.Title ?? $"{(form is null ? string.Empty : form.Name + ": ")}{FirstSentence(actual)}";
            var refs = string.Join(", ", affected.Select(a => a.Reference));
            var regression = defect?.RegressionTestCaseId is { } rid ? regressionRefs.GetValueOrDefault(rid) : null;

            var bug = new ReportBug(
                Key: string.Empty,
                DefectId: defect?.Id, DefectReference: defect is null ? null : $"DEF-{number:0000}", DefectStatus: defect?.Status.ToString(),
                Title: title, Severity: severity.ToString(), Priority: testCase.Priority.ToString(), Category: category,
                Classification: failure?.Category is null or FailureCategory.Unknown && failing is not null && IsCheck(failing.Action)
                    ? "Application behaviour (a check failed)" : Classification(failure?.Category),
                Confidence: failure?.CategoryConfidence ?? 0,
                Application: testCase.ApplicationId is { } appId ? applicationName.GetValueOrDefault(appId) : null,
                PageUrl: form?.PageUrl ?? failing?.Url ?? executionActions.Select(a => a.Url).FirstOrDefault(u => u is not null),
                Form: form?.Name, Field: testCase.FieldKey, Endpoint: endpoint,
                Browser: execution.Browser.ToString(), BrowserVersion: execution.BrowserVersion, Viewport: ViewportOf(steps.GetValueOrDefault(testCase.Id)),
                FirstSeenAt: defect?.FirstSeenAt ?? failure?.FirstSeenAt, Occurrences: defect?.OccurrenceCount ?? failure?.OccurrenceCount,
                RegressionTest: regression,
                Summary: $"Found by {testCase.Reference} ({testCase.Name})"
                    + (failingStep is null ? "." : $", which fails at step {failingStep.Order}: {failingStep.Description}.")
                    + (affected.Count > 1 ? $" {affected.Count} tests in this run fail the same way ({refs})." : string.Empty),
                Steps: reportSteps,
                TestData: Data(testCase.TestDataJson),
                // A broken business rule is expected to obey the rule; the designer's generic wording
                // ("the endpoint refuses the submission the rule names") made the reader look it up.
                Expected: failing?.Action == BrowserActionType.AssertBusinessRule
                    ? $"The application follows the rule: {PlainLanguage.RuleStatement(engineMessage)}."
                    : string.IsNullOrWhiteSpace(testCase.ExpectedResults) ? defect?.ExpectedBehaviour ?? "(not recorded)" : testCase.ExpectedResults,
                Actual: actual,
                FailingStep: failingStep,
                PageText: pageText,
                WhereToLook: WhereToLook(failing, failure, testCase, form?.Name, serverError, engineMessage),
                Exchanges: exchanges,
                Curl: Curl(serverError ?? executionNetwork.FirstOrDefault(n => n.Method != "GET" && n.ResourceType is "xhr" or "fetch" or "document")
                    ?? executionNetwork.LastOrDefault(n => n.Method == "GET" && n.ResourceType == "document" && n.Url.Contains('?'))),
                Console: (consoleEvents.GetValueOrDefault(execution.Id) ?? new List<ConsoleEvent>())
                    .Where(c => c.Level is "error" or "pageerror" or "warn").Take(MaxConsoleLinesPerBug)
                    .Select(c => new ReportConsoleLine(c.Level, Masked(c.Message), c.Url, c.StackTrace is null ? null : Masked(c.StackTrace))).ToList(),
                Accessibility: Accessibility(failing?.AccessibilityJson),
                Screenshots: screenshots,
                Attachments: Attachments(artifacts.GetValueOrDefault(execution.Id), failing),
                AffectedTests: affected,
                VerifyTheFix: $"Re-run {refs} in QA NXT — open this run and choose Run failed, or run {(affected.Count > 1 ? "the tests" : "the test")} on {(affected.Count > 1 ? "their" : "its")} own. "
                    + "Each passes when the fix is in, and fails again with this report's symptom if it is not."
                    + (regression is null ? string.Empty : $" Regression test {regression} guards against it coming back."),
                TechnicalDetail: actual == engineMessage ? null : engineMessage,
                ExecutionId: execution.Id,
                ExecutionUrl: _consoleUrl is null ? null : $"{_consoleUrl}/executions/{execution.Id}");
            bugs.Add((bug, (int)severity, affected.Count));
        }

        // The security scan run with these tests: its findings are bugs in the same report,
        // tagged with their testing type like every other bug.
        ReportSecurityScan? security = null;
        if (run.SecurityScanId is { } scanId)
        {
            var scan = await _db.SecurityScans.FirstOrDefaultAsync(x => x.Id == scanId, ct);
            if (scan is not null)
            {
                var findings = await (from link in _db.SecurityScanFindings
                                      join f in _db.SecurityFindings on link.SecurityFindingId equals f.Id
                                      where link.SecurityScanId == scanId
                                            && f.Status != Domain.Security.SecurityFindingStatus.FalsePositive
                                            && f.Status != Domain.Security.SecurityFindingStatus.Accepted
                                      select new { f, link.Severity, link.WasNew, link.WasRegression }).ToListAsync(ct);
                var finished = scan.CompletedAt is not null;
                security = new ReportSecurityScan(scan.Reference, scan.Status, scan.Profile.ToString(), scan.TestsExecuted, scan.TestsSkipped,
                    scan.RequestsBlocked, findings.Count,
                    !finished ? "The security scan had not finished when this report was made; download it again once it has to include everything it finds."
                        : scan.ErrorMessage,
                    await Security.SecurityScanService.RefusalExplanationAsync(_db, scan, ct));
                foreach (var item in findings.Where(x => x.Severity != Domain.Security.SecuritySeverity.Informational || x.f.Status == Domain.Security.SecurityFindingStatus.Confirmed))
                    bugs.Add((SecurityBug(item.f, item.Severity, item.WasNew, item.WasRegression, scan), SecurityRank(item.Severity), 1));
            }
        }

        var ordered = bugs.OrderBy(b => b.SeverityRank).ThenByDescending(b => b.Affected).ThenBy(b => b.Bug.Title, StringComparer.Ordinal)
            .Select((b, i) => b.Bug with { Key = $"BUG-{i + 1:00}" }).ToList();

        var flaky = attempts.GroupBy(e => e.TestCaseId)
            .Where(g => g.Count() > 1 && g.OrderByDescending(e => e.Attempt).First().Status is ExecutionStatus.Passed or ExecutionStatus.Flaky or ExecutionStatus.Healed
                && g.Any(e => FailedStatuses.Contains(e.Status)))
            .Select(g => new ReportFlakyTest(g.First().TestCase?.Reference ?? "(test)", g.First().TestCase?.Name ?? "(deleted test)", g.Count(),
                Masked(g.Where(e => FailedStatuses.Contains(e.Status)).OrderBy(e => e.Attempt).First().ErrorMessage ?? "failed")))
            .OrderBy(f => f.Reference).ToList();

        var skipped = latest.Where(e => e.Status is ExecutionStatus.Skipped or ExecutionStatus.Blocked or ExecutionStatus.Cancelled)
            .GroupBy(e => string.IsNullOrWhiteSpace(e.ErrorMessage) ? $"{e.Status} without a recorded reason" : FirstSentence(e.ErrorMessage!))
            .Select(g => new ReportSkipGroup(g.Key, g.Count(), g.Select(e => e.TestCase?.Reference ?? "(test)").OrderBy(r => r).ToList()))
            .OrderByDescending(g => g.Count).ToList();

        var browserVersion = latest.Select(e => e.BrowserVersion).FirstOrDefault(v => !string.IsNullOrEmpty(v));
        var reportRun = new ReportRun(run.Id, run.Name, project, environment?.Name, environment?.BaseUrl,
            applications.Select(a => new ReportApplication(a.Name, a.BaseUrl)).ToList(),
            run.Trigger.ToString(), run.Browser.ToString(), browserVersion, run.StartedAt, run.CompletedAt, run.DurationMs, run.Status.ToString(),
            latest.Count, latest.Count(e => e.Status is ExecutionStatus.Passed or ExecutionStatus.Healed or ExecutionStatus.Flaky),
            failedExecutions.Count, latest.Count(e => e.Status is ExecutionStatus.Skipped or ExecutionStatus.Cancelled),
            latest.Count(e => e.Status == ExecutionStatus.Blocked),
            run.CiCommitSha, run.CiBranch, run.CiBuildId, run.ApplicationBuildRef,
            _consoleUrl is null ? null : $"{_consoleUrl}/runs/{run.Id}",
            (await Testing.DesignAge.ForRunAsync(_db, run.Id, ct)).Note);

        // Pass and fail by testing type, from the latest attempt of every test.
        var byType = latest.GroupBy(e => e.TestCase?.Category is { } c ? TestingTaxonomy.All.FirstOrDefault(t => t.Category == c)?.Name ?? c.ToString() : "Recorded and imported tests")
            .Select(g =>
            {
                var passed = g.Count(e => e.Status is ExecutionStatus.Passed or ExecutionStatus.Healed or ExecutionStatus.Flaky);
                var failed = g.Count(e => FailedStatuses.Contains(e.Status));
                var notRun = g.Count(e => e.Status is ExecutionStatus.Skipped or ExecutionStatus.Blocked or ExecutionStatus.Cancelled);
                var bugsOfType = ordered.Count(b => b.Category == g.Key);
                var verdict = failed > 0 ? (bugsOfType > 0 ? "Failed" : "Failed (not product bugs)") : passed == 0 ? "Not run" : g.Count() - passed - notRun > 0 ? "In progress" : "Passed";
                return new ReportTypeResult(g.Key, g.Count(), passed, failed, notRun, bugsOfType, verdict);
            })
            .OrderBy(t => t.TestingType, StringComparer.Ordinal).ToList();
        if (security is not null)
            byType.Add(new ReportTypeResult("Security scan", security.ChecksExecuted + security.ChecksSkipped, security.Findings == 0 ? security.ChecksExecuted : security.ChecksExecuted - security.Findings,
                security.Findings, security.ChecksSkipped, ordered.Count(b => b.Category == "Security scan"),
                security.Note is not null && security.Status != "completed" ? "In progress" : security.Findings > 0 ? "Failed"
                    // Five checks of thirty-two finding nothing is not a pass: most of the
                    // application was never examined (IdentitySense, SCAN-20261218-D592DD).
                    : security.ChecksSkipped > 0 ? "Partly run" : "Passed"));

        return Result<RunBugReport>.Success(new RunBugReport(reportRun, ordered, others, flaky, skipped, _clock.UtcNow, byType, security));
    }

    // ---- Pieces -----------------------------------------------------------------------

    private static int SecurityRank(Domain.Security.SecuritySeverity severity) => severity switch
    {
        Domain.Security.SecuritySeverity.Critical => (int)DefectSeverity.Critical,
        Domain.Security.SecuritySeverity.High or Domain.Security.SecuritySeverity.Medium => (int)DefectSeverity.Major,
        Domain.Security.SecuritySeverity.Low => (int)DefectSeverity.Minor,
        _ => (int)DefectSeverity.Trivial
    };

    /// <summary>A security finding as a bug: the same sections a developer reads for any other,
    /// filled from what the scan recorded.</summary>
    private ReportBug SecurityBug(Domain.Security.SecurityFinding f, Domain.Security.SecuritySeverity severity, bool isNew, bool isRegression,
        Domain.Security.SecurityScan scan)
    {
        var steps = f.ReproductionSteps.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select((line, i) => new ReportStep(i + 1, Masked(System.Text.RegularExpressions.Regex.Replace(line, @"^\d+[.)]\s*", "")), null, "passed", null, false))
            .ToList();
        var standards = string.Join(" · ", new[] { f.Cwe, f.OwaspWebCategory, f.OwaspApiCategory }.Where(x => !string.IsNullOrWhiteSpace(x)));
        var plain = Security.SecurityPlainLanguage.For(f.Category);
        return new ReportBug(
            Key: string.Empty, DefectId: null, DefectReference: f.Reference, DefectStatus: f.Status.ToString(),
            Title: plain?.Name ?? Masked(f.Title), Severity: severity.ToString(), Priority: severity >= Domain.Security.SecuritySeverity.High ? "High" : "Medium",
            Category: "Security scan",
            Classification: $"Security finding · {f.Confidence} confidence{(isRegression ? " · came back after being fixed" : isNew ? " · new in this scan" : string.Empty)}",
            Confidence: f.Confidence switch { Domain.Security.SecurityConfidence.High => 90, Domain.Security.SecurityConfidence.Medium => 60, _ => 30 },
            Application: null, PageUrl: f.Endpoint, Form: null, Field: f.Parameter,
            Endpoint: f.HttpMethod is null || f.Endpoint is null ? f.Endpoint : $"{f.HttpMethod} {f.Endpoint}",
            Browser: "—", BrowserVersion: null, Viewport: "—",
            FirstSeenAt: f.FirstSeenAt, Occurrences: null, RegressionTest: null,
            Summary: $"{(plain is null ? string.Empty : plain.Meaning + " ")}What the scan saw: {Masked(f.Description)}{(standards.Length > 0 ? $" ({standards}; technical name: {Masked(f.Title)})" : string.Empty)}",
            Steps: steps, TestData: f.ObservedAsRole is null ? null : new Dictionary<string, string> { ["signed in as"] = f.ObservedAsRole },
            Expected: plain is null ? $"The application is not open to {Security.SecurityScanReport.Human(f.Category).ToLowerInvariant()}." : $"This should not be possible: {char.ToLowerInvariant(plain.Name[0])}{plain.Name[1..]}.",
            Actual: Masked(string.IsNullOrWhiteSpace(f.Impact) ? f.Description : f.Impact),
            FailingStep: null, PageText: null,
            WhereToLook: SecurityFix(plain, f.Remediation),
            Exchanges: Array.Empty<ReportExchange>(), Curl: null, Console: Array.Empty<ReportConsoleLine>(), Accessibility: Array.Empty<ReportA11yViolation>(),
            Screenshots: Array.Empty<ReportArtifact>(), Attachments: Array.Empty<ReportArtifact>(), AffectedTests: Array.Empty<ReportAffectedTest>(),
            VerifyTheFix: $"Run the security scan again (Testing → Run with security, or Security → {scan.Reference}). The finding is marked resolved once a scan no longer observes it.",
            ExecutionId: Guid.Empty, ExecutionUrl: _consoleUrl is null ? null : $"{_consoleUrl}/security");
    }

    /// <summary>The general steps for the category, numbered, then the engine's advice for this exact finding.</summary>
    internal static string SecurityFix(Security.PlainFinding? plain, string? remediation)
    {
        var specific = string.IsNullOrWhiteSpace(remediation) ? null : Masked(remediation);
        if (plain is null) return specific ?? "See the finding in QA NXT's Security page.";
        var steps = string.Join(" ", plain.FixSteps.Select((step, i) => $"{i + 1}. {step}"));
        return specific is null || plain.FixSteps.Contains(specific) ? steps : $"{steps} For this finding: {specific}";
    }

    private const int MaxPageSnapshotBytes = 512 * 1024;
    private const int MaxPageTextChars = 3000;

    /// <summary>The visible text of the page when the step failed, read from the DOM snapshot
    /// the worker took (already masked). A server's error page, a validation message or a
    /// stack trace the application printed is often the fastest clue there is.</summary>
    private async Task<string?> PageTextAsync(List<Artifact>? artifacts, TestAction? failing, CancellationToken ct)
    {
        var snapshot = artifacts?.Where(a => a.Kind == ArtifactKind.DomSnapshot && (failing is null || a.TestActionId == failing.Id))
            .OrderByDescending(a => a.CreatedAt).FirstOrDefault();
        if (snapshot is null || snapshot.SizeBytes > MaxPageSnapshotBytes) return null;
        try
        {
            await using var stream = await _store.GetAsync(snapshot.StorageKey, ct);
            if (stream is null) return null;
            using var reader = new StreamReader(stream);
            var text = VisibleText(await reader.ReadToEndAsync(ct));
            if (text.Length == 0) return null;
            return Masked(text.Length > MaxPageTextChars ? text[..MaxPageTextChars] + "…" : text);
        }
        catch (IOException)
        {
            return null;
        }
    }

    /// <summary>Text a person would see: scripts, styles and tags removed, entities decoded,
    /// blank runs collapsed, line structure kept.</summary>
    public static string VisibleText(string html)
    {
        var text = Regex.Replace(html, @"<(script|style|noscript|template|head)\b[^>]*>.*?</\1\s*>", " ", RegexOptions.IgnoreCase | RegexOptions.Singleline);
        text = Regex.Replace(text, @"<!--.*?-->", " ", RegexOptions.Singleline);
        text = Regex.Replace(text, @"<(br|/p|/div|/li|/tr|/h[1-6]|/pre|/label|/section|/form|/table|/ul|/ol)\b[^>]*>", "\n", RegexOptions.IgnoreCase);
        text = Regex.Replace(text, @"<[^>]+>", " ");
        text = System.Net.WebUtility.HtmlDecode(text);
        var lines = text.Split('\n').Select(l => Regex.Replace(l, @"[ \t\r\f\v]+", " ").Trim()).Where(l => l.Length > 0);
        return string.Join("\n", lines);
    }

    /// <summary>The failing test a bug is shown with: the most important one, so the report
    /// leads with the clearest reproduction.</summary>
    private static TestExecution Representative(IEnumerable<TestExecution> group)
        => group.OrderBy(e => e.TestCase!.Priority).ThenBy(e => e.TestCase!.Reference, StringComparer.Ordinal).First();

    private static bool IsCheck(BrowserActionType action)
        => BrowserActionVerbs.IsAssertion(action) || action is BrowserActionType.CheckAccessibility or BrowserActionType.CheckVisual;

    private static bool IsProductSymptom(Failure failure, List<TestAction>? actions)
    {
        if (failure.Category == FailureCategory.ApplicationDefect) return true;
        var action = failure.TestActionId is { } id ? actions?.FirstOrDefault(a => a.Id == id) : null;
        return action is not null && (BrowserActionVerbs.IsAssertion(action.Action)
            || action.Action is BrowserActionType.CheckAccessibility or BrowserActionType.CheckVisual);
    }

    private static List<ReportStep> Steps(List<TestAction> actions, List<TestStep>? planned, TestAction? failing)
    {
        // The actions are what ran, with the values actually typed; steps after the failure
        // never ran, so they come from the test's plan and are marked as not reached.
        // A navigation's recorded URL is where the page was before it (about:blank for the
        // first step); the planned URL is where it went, which is what a person needs.
        string? NavigationUrl(TestAction a)
        {
            var plannedUrl = planned?.FirstOrDefault(s => s.Id == a.TestStepId || s.Order == a.Order && s.Action == BrowserActionType.Navigate)?.Url;
            return plannedUrl ?? (a.Url is null || a.Url.StartsWith("about:", StringComparison.Ordinal) ? null : a.Url);
        }
        var result = actions.Select(a => new ReportStep(a.Order, Readable(a.Description), a.Action == BrowserActionType.Navigate ? NavigationUrl(a) : null,
            a.Id == failing?.Id ? "failed" : a.Status switch
            {
                ExecutionStatus.Passed or ExecutionStatus.Healed => "passed",
                ExecutionStatus.Failed => "failed",
                ExecutionStatus.Skipped => "skipped",
                _ => a.Status.ToString().ToLowerInvariant()
            },
            a.Id == failing?.Id || a.Status == ExecutionStatus.Failed ? a.ErrorMessage : null,
            BrowserActionVerbs.IsAssertion(a.Action) || a.Action is BrowserActionType.CheckAccessibility or BrowserActionType.CheckVisual)).ToList();

        if (planned is not null)
        {
            var last = result.Count == 0 ? 0 : result.Max(s => s.Order);
            result.AddRange(planned.Where(s => s.Order > last).Select(s => new ReportStep(s.Order, Readable(s.Description),
                s.Action == BrowserActionType.Navigate ? s.Url : null, "not reached", null, BrowserActionVerbs.IsAssertion(s.Action))));
            if (actions.Count == 0) result = result.OrderBy(s => s.Order).ToList();
        }
        // Only the first failure is "the" failing step; later failed checks are consequences.
        var firstFailed = result.FindIndex(s => s.Status == "failed");
        for (var i = 0; i < result.Count; i++)
            if (i != firstFailed && result[i].Status == "failed") result[i] = result[i] with { Status = "failed (after the first failure)" };
        return result;
    }

    private static string Readable(string description)
    {
        var text = Regex.Replace(description, @"\$\{secret:([A-Za-z0-9_.-]+)\}", m => $"[secret \"{m.Groups[1].Value}\" — the value configured in QA NXT]");
        // A 5000-character value reads as a wall of letters; say what it is.
        return Regex.Replace(text, @"""([^""]{120,})""", m =>
        {
            var value = m.Groups[1].Value;
            var repeated = value.Distinct().Count() == 1;
            return repeated ? $"\"{value[0]}\" × {value.Length}" : $"\"{value[..60]}…\" ({value.Length} characters; full value in the test data)";
        });
    }

    private static IReadOnlyDictionary<string, string>? Data(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return null;
        try
        {
            var data = JsonSerializer.Deserialize<Dictionary<string, string>>(json);
            return data?.ToDictionary(kv => kv.Key, kv => Regex.IsMatch(kv.Value, @"^\$\{secret:")
                ? "[secret — the value configured in QA NXT]" : kv.Value);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static List<ReportExchange> Exchanges(List<NetworkEvent> events)
    {
        var masker = new SecretMasker();
        // Submissions, failures, and page loads that carried input in their query string —
        // which is how a search box's value reaches the server.
        return events.Where(n => n.StatusCode >= 400 || n.IsFailed || n.Method != "GET" && n.ResourceType is "xhr" or "fetch" or "document"
                || n.ResourceType == "document" && n.Url.Contains('?'))
            .Take(MaxExchangesPerBug)
            .Select(n => new ReportExchange(n.Method, masker.MaskText(n.Url), n.StatusCode, n.DurationMs,
                Headers(n.RequestHeadersJson, masker),
                n.RequestBodyExcerpt is null ? null : MaskSessionFields(masker.MaskJson(n.RequestBodyExcerpt)),
                n.ResponseBodyExcerpt is null ? null : masker.MaskJson(n.ResponseBodyExcerpt),
                n.FailureText)).ToList();
    }

    private static string? Headers(string? json, SecretMasker masker)
    {
        var headers = ParseHeaders(json);
        if (headers is null) return null;
        // Browser fingerprint headers (sec-ch-*, user-agent) say nothing about the bug.
        var masked = masker.MaskHeaders(headers.Where(h => !h.Key.StartsWith("sec-", StringComparison.OrdinalIgnoreCase)
            && !h.Key.Equals("user-agent", StringComparison.OrdinalIgnoreCase)).ToDictionary(h => h.Key, h => h.Value));
        return masked.Count == 0 ? null : string.Join("\n", masked.Select(h => $"{h.Key}: {h.Value}"));
    }

    private static Dictionary<string, string>? ParseHeaders(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return null;
        try
        {
            using var document = JsonDocument.Parse(json);
            if (document.RootElement.ValueKind != JsonValueKind.Object) return null;
            return document.RootElement.EnumerateObject().ToDictionary(p => p.Name, p => p.Value.ValueKind == JsonValueKind.String ? p.Value.GetString() ?? string.Empty : p.Value.ToString(),
                StringComparer.OrdinalIgnoreCase);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /// <summary>A command that replays the request outside the browser. Masked values stay
    /// masked: the developer substitutes their own, and the note says so.</summary>
    public static string? Curl(NetworkEvent? request)
    {
        if (request is null) return null;
        var masker = new SecretMasker();
        static string Quote(string value) => "'" + value.Replace("'", "'\\''") + "'";
        var lines = new List<string> { $"curl -i -X {request.Method} {Quote(masker.MaskText(request.Url))}" };
        var headers = ParseHeaders(request.RequestHeadersJson);
        var contentType = headers?.GetValueOrDefault("content-type");
        var body = request.RequestBodyExcerpt;
        if (body is not null)
        {
            contentType ??= body.TrimStart().StartsWith('{') || body.TrimStart().StartsWith('[') ? "application/json" : "application/x-www-form-urlencoded";
            if (contentType.StartsWith("multipart/", StringComparison.OrdinalIgnoreCase))
                return string.Join(" \\\n  ", lines) + "\n# The request was a file upload (multipart); repeat it with -F field=@file for each part shown under the request.";
            lines.Add($"-H {Quote("Content-Type: " + contentType)}");
            lines.Add($"--data-raw {Quote(MaskSessionFields(masker.MaskJson(body)))}");
        }
        return string.Join(" \\\n  ", lines);
    }

    /// <summary>Anti-forgery tokens belong to the tester's session; a report shared beyond the
    /// team must not carry one, and a replay needs a fresh one anyway.</summary>
    internal static string MaskSessionFields(string body)
        => SessionField().Replace(body, m => $"{m.Groups[1].Value}{m.Groups[2].Value}{SecretMasker.Redacted}");

    private static Regex SessionField() => new(
        @"((?:^|[&""\s{,])[""]?(?:_?csrf[\w-]*|_?xsrf[\w-]*|authenticity_token|__RequestVerificationToken|_token)[""]?)(\s*[=:]\s*[""]?)([^&""\s,}]+)",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static List<ReportA11yViolation> Accessibility(string? json)
    {
        var result = new List<ReportA11yViolation>();
        if (string.IsNullOrWhiteSpace(json)) return result;
        try
        {
            using var document = JsonDocument.Parse(json);
            if (!document.RootElement.TryGetProperty("violations", out var violations) || violations.ValueKind != JsonValueKind.Array) return result;
            foreach (var v in violations.EnumerateArray())
            {
                string? Text(string name) => v.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() : null;
                var nodes = v.TryGetProperty("nodes", out var n) && n.ValueKind == JsonValueKind.Array
                    ? n.EnumerateArray().Select(node => node.TryGetProperty("target", out var t) ? t.ValueKind == JsonValueKind.String ? t.GetString() ?? string.Empty : t.ToString() : string.Empty)
                        .Where(t => t.Length > 0).Take(10).ToList()
                    : new List<string>();
                result.Add(new ReportA11yViolation(Text("id") ?? "(rule)", Text("impact"), Text("help") ?? Text("description") ?? string.Empty, Text("helpUrl"), nodes));
            }
        }
        catch (JsonException)
        {
            // Not the shape the worker writes; the failure message still names the rules.
        }
        return result;
    }

    private static List<ReportArtifact> Screenshots(List<Artifact>? artifacts, TestAction? failing, string reference, bool primary)
    {
        if (artifacts is null) return new List<ReportArtifact>();
        var shots = artifacts.Where(a => a.Kind == ArtifactKind.Screenshot).ToList();
        var chosen = shots.Where(a => failing is not null && (a.TestActionId == failing.Id || a.Id == failing.BeforeScreenshotId || a.Id == failing.AfterScreenshotId))
            .OrderBy(a => a.Name.Contains("before", StringComparison.OrdinalIgnoreCase) ? 0 : 1).ThenBy(a => a.Name).ToList();
        if (chosen.Count == 0) chosen = shots.Where(a => a.Name.StartsWith("final", StringComparison.OrdinalIgnoreCase)).Take(1).ToList();
        if (chosen.Count == 0) chosen = shots.OrderByDescending(a => a.CreatedAt).Take(1).ToList();
        return chosen.DistinctBy(a => a.StorageKey).Select(a => new ReportArtifact(a.Id, "screenshot", a.Name, a.ContentType, a.SizeBytes, Caption(a, failing, reference, primary), a.StorageKey)).ToList();
    }

    private static string Caption(Artifact artifact, TestAction? failing, string reference, bool primary)
    {
        var prefix = primary ? string.Empty : $"{reference}: ";
        var name = artifact.Name.ToLowerInvariant();
        if (name.Contains("before")) return $"{prefix}Before step {failing?.Order}";
        if (name.Contains("failure")) return $"{prefix}The page when step {failing?.Order} failed";
        if (name.Contains("baseline")) return $"{prefix}Approved baseline";
        if (name.Contains("diff")) return $"{prefix}Visual difference (changed pixels highlighted)";
        if (name.StartsWith("final")) return $"{prefix}The page at the end of the test";
        return prefix + artifact.Name;
    }

    private static List<ReportArtifact> Attachments(List<Artifact>? artifacts, TestAction? failing)
    {
        if (artifacts is null) return new List<ReportArtifact>();
        return artifacts.Where(a => a.Kind is ArtifactKind.Trace or ArtifactKind.Video or ArtifactKind.Har
                || a.Kind is ArtifactKind.DomSnapshot or ArtifactKind.AccessibilityTree && (failing is null || a.TestActionId == failing.Id))
            .OrderBy(a => a.Kind).ThenBy(a => a.Name)
            .Select(a => new ReportArtifact(a.Id, a.Kind.ToString().ToLowerInvariant(), a.Name, a.ContentType, a.SizeBytes, a.Kind switch
            {
                ArtifactKind.Trace => "Playwright trace: every action with a DOM snapshot, the network and the console. Open it with `npx playwright show-trace trace.zip` or at https://trace.playwright.dev.",
                ArtifactKind.Video => "Video of the whole test.",
                ArtifactKind.Har => "Every request and response (HAR), masked.",
                ArtifactKind.DomSnapshot => "The page's HTML when the step failed, with secrets masked.",
                ArtifactKind.AccessibilityTree => "The accessibility tree when the step failed — what a screen reader is given.",
                _ => a.Name
            }, a.StorageKey)).ToList();
    }

    private static string ViewportOf(List<TestStep>? steps)
        => steps?.Where(s => s.Action == BrowserActionType.SetViewport).Select(s => s.Value).LastOrDefault(v => !string.IsNullOrEmpty(v)) ?? "1440x900 (default)";

    /// <summary>A starting point for the developer, read from the symptom the test observed.</summary>
    public static string WhereToLook(TestAction? failing, Failure? failure, TestCase testCase, string? form, NetworkEvent? serverError, string actual)
    {
        var field = testCase.FieldKey is null ? "the field" : $"\"{testCase.FieldKey}\"";
        string hint;
        if (serverError is not null)
        {
            hint = $"The server failed: {serverError.Method} {PathOf(serverError.Url)} returned HTTP {serverError.StatusCode}. "
                + "Start in the server handler for that route. The request that triggered it, with the values sent, is under API exchange, and the curl command replays it without a browser. "
                + (Regex.IsMatch(actual, "internal error detail|stack trace|SQL", RegexOptions.IgnoreCase)
                    ? "The page also showed internal error detail to the user — catch the error and show a generic message as well as fixing the cause." : string.Empty);
        }
        else
        {
            hint = failing?.Action switch
            {
                BrowserActionType.AssertFormRejected when actual.Contains("accepted", StringComparison.OrdinalIgnoreCase) => testCase.Category switch
                {
                    TestCategory.CrossField => "The application accepted a combination of values it should refuse. The rule between these fields is not enforced on the server: add the check to the submit handler and return an error attached to the second field.",
                    TestCategory.Dynamic => $"{field} is shown and required on the page once its trigger is answered, but the server accepts the submission without it. Enforce the same conditional requirement on the server.",
                    _ => $"The application accepted a value it should refuse for {field} (technique: {testCase.Technique}). The page declares the rule, so the browser would stop a normal user — but the server does not enforce it, and anything that skips the page's checks gets through. Add the same validation to the server-side handler and return an error tied to {field}."
                },
                BrowserActionType.AssertFormRejected => "The submission was refused, but nothing told the user what was wrong. Show a message next to the field at fault and mark the field aria-invalid=\"true\".",
                BrowserActionType.AssertFormAccepted => "A valid submission was not accepted. Compare the values under Test data with the server's validation rules; the server's answer is under API exchange.",
                BrowserActionType.AssertErrorAssociated => $"The error for {field} is shown but not tied to the field: set aria-invalid=\"true\" on it and reference the error's id from aria-describedby (WCAG 3.3.1, 4.1.2), so a screen reader announces it with the field.",
                BrowserActionType.AssertRequests when actual.Contains("at most", StringComparison.Ordinal) =>
                    "The submission was sent more than once. Disable the submit control while the request is in flight, and make the endpoint idempotent (an idempotency key, or a unique constraint on the business key) so a repeat cannot create a second record.",
                BrowserActionType.AssertRequests when actual.Contains("new reference", StringComparison.Ordinal) =>
                    "Sending the same submission twice creates two records. Make the endpoint idempotent: give each form an idempotency key (a hidden one-time token) and refuse a second request carrying the same key, or add a unique constraint on the business key. Disabling the button in the page is not enough, because a retry or a replay bypasses it.",
                BrowserActionType.AssertRequests when actual.Contains("within", StringComparison.Ordinal) =>
                    "The response took longer than its budget. The timing of each request is under API exchange; profile the server handler for the slowest one.",
                BrowserActionType.AssertRequests => "The request the page should send was not sent, or did not carry what was typed. Check the form's submit handler and the field names it posts.",
                BrowserActionType.AssertNoMarkupInjection => $"Input from {field} is written into the page as live HTML (reflected cross-site scripting, CWE-79). Encode output in the template, or set textContent rather than innerHTML.",
                BrowserActionType.AssertServerEnforces => "The rule is checked in the browser and not behind it. "
                    + "The endpoint accepted a submission the form itself refuses, which means anything that is not a "
                    + "browser can ignore the rule: a script, a replayed request, an older client. Move the check into "
                    + "the handler, keeping the client-side one for the message it gives. Where the answer was a 5xx "
                    + "instead, the handler reaches the value and then breaks on it, so validate before use.",
                BrowserActionType.AssertNotColourOnly => "A column distinguishes its rows by colour and nothing else, "
                    + "so what it says is unavailable to anyone who cannot tell those colours apart — about one man in "
                    + "twelve. Contrast tools do not catch this, because the colours may well contrast perfectly. Add "
                    + "text beside the mark, or an aria-label, title or visually-hidden label on it.",
                BrowserActionType.AssertSavedValuesReadBack => "The submission was accepted and the application "
                    + "moved to a page of its own choosing, and opening that page again does not show the values that "
                    + "were submitted. The usual causes are a field read from the request and never written, a write "
                    + "that silently failed after the response had already been sent, and a read path that returns a "
                    + "cached copy of the record from before the write. The page was re-requested rather than read "
                    + "off the screen, so a value echoed into a confirmation does not count as stored.",
                BrowserActionType.AssertStepCarriesAnswers => "A wizard spread across several addresses dropped one "
                    + "of the answers given to an earlier step. Nothing else shows it: the step renders, its form is "
                    + "valid and its submit works, so the customer completes the flow carrying a value they never "
                    + "entered. The usual causes are part-finished state rebuilt from defaults rather than from the "
                    + "draft when a step is re-entered, a field written to the draft under one name and read under "
                    + "another, and a step handler that clears what it does not itself collect. The earlier steps were "
                    + "driven by this test, so the values looked for are ones it entered.",
                BrowserActionType.AssertResourcesLoad => "The page answered with an error status, or a script, stylesheet, font "
                    + "or image it asks for from its own site did not load. A missing script is usually a control that "
                    + "does nothing; a missing stylesheet is a page drawn as plain text; a page answering 404 with normal "
                    + "content is invisible to anyone reading only the screen. The usual causes are a file left out of "
                    + "the deployment, a path that changed with a build hash, and a route that renders content while "
                    + "returning the wrong status. The failure names each address and what it answered.",
                BrowserActionType.AssertLayoutSound => "Something on the page cannot be used or read as it is drawn: two controls overlap, a control sits under another element so a click lands on that instead, part of a control is past the edge of a window that cannot scroll to it, or text is cut off by a box that hides the rest with no ellipsis. The usual causes are absolute positioning that ignores the content around it, a fixed width on a box whose text grew, and a layer left above the page. The failure names each element and what is wrong with it.",
                BrowserActionType.AssertLoadingEnds => "A loading indicator was still showing well after the page loaded. A spinner or skeleton that never ends is almost always a request that failed or never answered while the page kept waiting without telling the user. The usual causes are an error path that does not clear the loading state and a request with no timeout.",
                BrowserActionType.AssertNoPreTickedConsent => "A box asking for marketing consent is ticked before the person touches it. Consent has to be an action the person takes, so a pre-ticked box records an agreement nobody made and is not valid consent under GDPR and the ePrivacy rules. Leave it unticked by default.",
                BrowserActionType.AssertInputKeyboards => "A field that holds an email address, phone number, code or amount brings up the full text keyboard on a phone. Typing digits or an @ on it takes extra taps and invites mistakes. Set type email or tel, or inputmode numeric or decimal, or a matching autocomplete value.",
                BrowserActionType.AssertMotionCanStop => "Content on the page moves on its own for more than five seconds and nothing offers to pause, stop or hide it. WCAG 2.2.2 requires that control; without it, people who are distracted or made unwell by motion cannot read the rest of the page. Add a pause button, or stop the motion after five seconds, and respect prefers-reduced-motion.",
                BrowserActionType.AssertNoTrackingWithoutConsent => "The page loads analytics or advertising trackers, or sets their cookies, before anyone has agreed to it, or sends an email address to another site in the address of a request. Trackers need consent first under GDPR and the ePrivacy rules, and personal data in an address is kept in the other site's logs. Load trackers only after consent and keep personal data out of addresses.",
                BrowserActionType.AssertColumnsSort => "A column the table offers to sort is not in order after its header is pressed, or pressing it changes nothing. Numbers sorted as text put 1,250 before 75; a header wired to nothing leaves the user believing the list is ordered. Sort numbers and dates by value, and connect every sortable header to the sort.",
                BrowserActionType.AssertPagerMoves => "Moving to the next page shows the same rows again, an empty page, or rows already shown, or Previous does not return to the first page. The usual causes are an offset computed from the wrong page size, a page number that is not sent, and a total that counts rows the list does not show.",
                BrowserActionType.AssertWebVitals => "On two separate loads the page was past the poor boundary for a Core Web Vital: its largest element appeared after 4 seconds (LCP), its content jumped while loading (CLS over 0.25), or it took more than half a second to answer a key press (INP). Users leave slow and jumpy pages, and search engines rank by these figures. Reserve space for late content, defer scripts that block rendering, and break up long tasks.",
                BrowserActionType.AssertSurvivesThirdPartyFailure => "With every other site the page loads from made unreachable, the page lost its own text or headings, or was left loading. When an analytics, font, chat or widget provider has an outage, the application goes down with it. Load outside scripts asynchronously, render your own content first, and give each outside dependency a timeout and a fallback.",
                BrowserActionType.AssertLayoutAcrossWidths => "At one or more common screen widths between 320 and 1920 pixels, controls overlap or are cut off, text is clipped, or the page scrolls sideways. WCAG 1.4.10 requires content to fit a 320 pixel width without sideways scrolling, and breakpoints that are only tried at a few sizes leave gaps between them. Use fluid widths and check each breakpoint edge.",
                BrowserActionType.AssertCurrencyMinorUnits => "An amount is shown with a number of decimals its currency does not have: the yen has none, the Kuwaiti dinar three, most currencies two. Customers read it as a different amount, and a payment settled in the smallest unit cannot match it.",
                BrowserActionType.AssertEditTouchesOnlyItsField => "Saving a change to one field of this form changed another field of the record that nobody touched. A user who corrects one detail loses another, and nothing on the screen tells them.",
                BrowserActionType.AssertAccess => "The application's owner stated what this account may see and do, and the application did otherwise: a screen shown that should be refused, refused that should be open, a control offered that should be withheld, or a landing page other than the one stated. Check the role's permissions on the server as well as what the screen draws.",
                BrowserActionType.AssertSearchFinds => "A search for a record the owner said exists did not show it. The usual causes are a search that matches the whole value rather than part of it, one that is case sensitive, or one that searches a different field from the one people type into.",
                BrowserActionType.AssertConcurrentEdit => "Two people, or one person in two tabs, opened the same record and saved it one after the other. The owner stated what should happen to the second save, and the application did otherwise. Silently keeping the second save loses the first person's change; dropping it without a message loses the second person's. The usual fix is a version or timestamp sent with the form and checked on save.",
                BrowserActionType.AssertGesture => "A touch gesture the owner described did not do what it should. The usual causes are a carousel or map that listens only for mouse events, a gesture handler on an element covered by another, or a page that blocks zoom.",
                BrowserActionType.AssertWorksInEveryLocale => "The page works in the browser's default language and breaks for a person whose browser is set to another one: it shows a value its code failed to produce or its script stops. The usual cause is a date or number written in one locale's format and read back as if it were another's.",
                BrowserActionType.AssertHoverContentReachableByTouch => "A menu that opens when the mouse hovers over it cannot be opened on a phone or tablet: a tap either does nothing or follows the menu heading away to a page that does not offer the same links.",
                BrowserActionType.AssertNoBrokenValues => "The page prints a value the program failed to produce — "
                    + "NaN or undefined where a figure belongs, [object Object], Invalid Date, or a template "
                    + "placeholder that was never filled. The usual causes are arithmetic on a value that arrived as "
                    + "text or not at all, a field read under a name the response does not use, and an object "
                    + "rendered where one of its properties was meant. The customer reads it as the figure; handle the "
                    + "missing value and show what is actually known.",
                BrowserActionType.AssertTotalsAddUp => "A total the page prints is not the sum of the lines above it. "
                    + "The usual causes are a total computed from a different collection than the one rendered, a "
                    + "rounding step applied to the total rather than to each line, or a line excluded from the sum "
                    + "but not from the table. Compute the total from the same rows the page shows.",
                BrowserActionType.AssertDisplayedCountMatches => "The count the page states does not match the rows it "
                    + "shows. The usual cause is counting before filtering: the heading and the pager are built from "
                    + "the unfiltered collection while the rows come from the filtered one, so a filter that matches "
                    + "three rows still advertises the whole set. Count the same collection you render.",
                BrowserActionType.AssertPercentageLineConsistent => "A line labelled with a percentage is not that "
                    + "percentage of any figure stated before it. Where it matches a figure printed below it instead, "
                    + "the amount was derived from a total that does not exist yet at that point in the document — a "
                    + "surcharge computed on the gross rather than the net is the common case, and it overcharges "
                    + "every row. Derive each line from the subtotal above it.",
                BrowserActionType.AssertHiddenMeansForbidden => "A control this identity cannot see is not refused by "
                    + "the server when the request is made directly. Hiding a button is presentation; it stops nobody "
                    + "who can use a terminal, replay a request or edit the DOM. Check the permission in the handler, "
                    + "and keep hiding the control for the message it gives (CWE-285).",
                BrowserActionType.AssertStateForbidsAction => "An action that should be impossible in this entity's "
                    + "current state was accepted. The state machine is enforced by which buttons are drawn rather "
                    + "than by the handler, so a cancelled, rejected or closed record can still be advanced by anyone "
                    + "who sends the request. Check the current state in the handler before applying the transition.",
                BrowserActionType.AssertBusinessRule => BusinessRuleFix(actual),
                BrowserActionType.AssertNoHorizontalScroll => "An element is wider than the viewport. Look for fixed widths (width or min-width in px), and images or tables without max-width: 100%.",
                BrowserActionType.AssertPresent when (testCase.Technique ?? string.Empty).Contains("csrf", StringComparison.OrdinalIgnoreCase) || testCase.Name.Contains("forgery", StringComparison.OrdinalIgnoreCase) =>
                    "The form carries no anti-forgery token. Add a per-session token as a hidden field and verify it on the server (CWE-352).",
                BrowserActionType.AssertPresent => "Something the test expects on this page is missing. Compare the screenshot with the page as it should be, and check whether the element was removed, renamed or hidden.",
                BrowserActionType.AssertValue => $"The value of {field} was lost. For a multi-step form, check that each step's answers are kept when the user goes back.",
                // Only a test about a field that appears on an answer is about show/hide logic.
                // A page's own heading not being there is a different thing, and telling a
                // developer to check show/hide logic for "Live Monitor" sent them the wrong way.
                BrowserActionType.AssertHidden or BrowserActionType.AssertVisible when testCase.Category == TestCategory.Dynamic =>
                    $"The visibility of {field} does not follow the answer that controls it. Check the show/hide logic for it.",
                BrowserActionType.AssertHidden => "Something the test expected to be hidden is shown.",
                BrowserActionType.AssertVisible => "Something the test expected on this page is not there: it was removed, renamed, or had not loaded when the test looked. Compare the screenshot with the page as it should be.",
                BrowserActionType.AssertFocused => "Keyboard focus does not move in the expected order. Check the DOM order and any tabindex values.",
                BrowserActionType.AssertLoadTimeUnder => "The page loaded more slowly than its budget. The request timings are under API exchange.",
                BrowserActionType.AssertNoServerError => "The page showed an error or an uncaught script error. See Console below.",
                BrowserActionType.CheckAccessibility => "Fix the accessibility rules listed below; each links to guidance on what the rule requires.",
                BrowserActionType.CheckVisual => "The page differs from its approved baseline. If the change is intended, approve the new baseline in QA NXT instead of changing the page.",
                _ => failure?.Category == FailureCategory.TimingIssue
                    ? "The page did not reach the expected state in time. Check for slow responses under API exchange and for elements that appear late."
                    : "Start from the failing step and the evidence below."
            };
        }
        return hint.Trim();
    }

    /// <summary>
    /// What to change when a rule the owner stated is broken. The worker's message says which way
    /// it broke: a submission the rule refuses was accepted, one it allows was refused, a refusal
    /// still moved a figure, or the figures on a screen do not satisfy the rule's calculation.
    /// </summary>
    public static string BusinessRuleFix(string actual)
    {
        if (actual.Contains("must stay unchanged", StringComparison.Ordinal))
            return "The submission was refused, but it still changed data the rule says must stay the same. "
                + "Validate everything before writing anything, or make the write a transaction that is rolled back when the request is refused.";
        if (actual.Contains("accepted where the rule says it must be refused", StringComparison.Ordinal))
            return "The server accepted a submission that breaks your stated rule. Add the rule to the server-side handler for this form, "
                + "not only to the page, and refuse the request with a message that says which limit was broken. "
                + "The exact values sent are under Test data, and the server's answer is under API exchange.";
        if (actual.Contains("refused where the rule says it must be accepted", StringComparison.Ordinal))
            return "The server refused a submission your rule says is allowed. Compare the values sent (under Test data) with the server's validation; "
                + "either the validation is stricter than the rule, or the rule as written is out of date.";
        if (actual.Contains("does not hold", StringComparison.Ordinal) || actual.Contains("do not satisfy", StringComparison.Ordinal))
            return "A figure on the screen does not match the calculation your rule states. Find where the application calculates that figure "
                + "and compare its formula with the rule: check the rate or day count used, the rounding, and whether every item is included. "
                + "Both values and the difference between them are shown above.";
        return "The application does not follow the business rule you stated. Compare what the test saw (above) with the rule, and change whichever is wrong.";
    }

    private static string Classification(FailureCategory? category) => category switch
    {
        FailureCategory.ApplicationDefect => "Application defect",
        FailureCategory.TestDefect => "Test defect",
        FailureCategory.EnvironmentDefect => "Environment problem",
        FailureCategory.LocatorChange => "Locator change (the page changed under the test)",
        FailureCategory.TimingIssue => "Timing",
        FailureCategory.NetworkIssue => "Network problem",
        FailureCategory.AuthenticationIssue => "Authentication problem",
        FailureCategory.DataIssue => "Test data problem",
        FailureCategory.ThirdPartyDependency => "Third-party dependency",
        _ => "Not yet classified"
    };

    private static string WhoActs(FailureCategory? category) => category switch
    {
        FailureCategory.LocatorChange => "QA: the page changed and the test must follow it. A healing suggestion may be waiting in QA NXT.",
        FailureCategory.TestDefect => "QA: the test itself is wrong.",
        FailureCategory.EnvironmentDefect or FailureCategory.NetworkIssue => "Whoever runs the test environment: it was unavailable or unhealthy.",
        FailureCategory.AuthenticationIssue => "QA: the test could not sign in. Check the credentials configured in QA NXT.",
        FailureCategory.ThirdPartyDependency => "Whoever owns the integration: a third-party service failed.",
        FailureCategory.DataIssue => "QA: the test's data does not suit the environment.",
        FailureCategory.TimingIssue => "QA first: re-run it. If it keeps failing, it is a slow or racy page and becomes a developer's.",
        _ => "QA, to triage before it goes to a developer."
    };

    private static DefectSeverity SeverityOf(TestCase testCase) => (testCase.Category, testCase.Priority) switch
    {
        (TestCategory.Security, _) => DefectSeverity.Critical,
        (_, TestPriority.Critical) => DefectSeverity.Critical,
        (_, TestPriority.High or TestPriority.Medium) => DefectSeverity.Major,
        _ => DefectSeverity.Minor
    };

    private static string PathOf(string url) => Uri.TryCreate(url, UriKind.Absolute, out var uri) ? uri.AbsolutePath : url;

    private static string Masked(string? text) => new SecretMasker().MaskText(text);

    private static string FirstSentence(string message)
    {
        var match = Regex.Match(message, @"^(.+?)(?:[.:](?:\s|$)|\n)");
        var sentence = match.Success ? match.Groups[1].Value : message;
        return sentence.Length > 160 ? sentence[..160] + "…" : sentence;
    }

    private static string Slug(string value)
    {
        var slug = Regex.Replace(value.ToLowerInvariant(), "[^a-z0-9]+", "-").Trim('-');
        return slug.Length == 0 ? "run" : slug.Length > 40 ? slug[..40].TrimEnd('-') : slug;
    }
}
