using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Diagnosis;
using QaNxt.Application.Quality;
using QaNxt.Application.Security;
using QaNxt.Domain.Common;
using QaNxt.Domain.Diagnosis;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Evidence;
using QaNxt.Domain.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using QaNxt.Application.Text;

namespace QaNxt.Application.Testing;

/// <summary>Receives a worker's execution results and turns them into the record.
///
/// Reporting is where honesty is enforced. A failure is recorded as a failure with its
/// engine message intact; a heal is recorded as Healed rather than Passed; a blocked
/// precondition is not dressed up as a product defect. Analysis is added alongside the raw
/// result, never in place of it.</summary>
public interface IExecutionIngestService
{
    Task<Result> MarkRunningAsync(Guid executionId, string workerId, CancellationToken ct = default);
    Task<Result> RecordActionAsync(Guid executionId, ActionResultPayload action, CancellationToken ct = default);
    Task<Result> CompleteAsync(Guid executionId, ExecutionCompletionPayload completion, CancellationToken ct = default);

    /// <summary>Recounts a run and finishes it if all of its executions have, the same way
    /// the last execution's report would: counts, quality gate, completion event. For the
    /// sweep that catches runs whose completion was missed.</summary>
    Task ReconcileRunAsync(Guid runId, CancellationToken ct = default);
}

public sealed class ExecutionIngestService : IExecutionIngestService
{
    private readonly IQaNxtDbContext _db;
    private readonly IClock _clock;
    private readonly SecretMasker _masker;
    private readonly IExecutionEventPublisher _events;
    private readonly IFailureAnalysisService _failureAnalysis;
    private readonly Diagnosis.IDefectService _defects;
    private readonly IQualityGateEvaluator _qualityGates;
    private readonly Applications.IApiContractService _contracts;
    private readonly Notifications.INotificationService _notifications;
    private readonly ILogger<ExecutionIngestService> _logger;
    private readonly ITestRunService? _runs;

    public ExecutionIngestService(IQaNxtDbContext db, IClock clock, SecretMasker masker,
        IExecutionEventPublisher events, IFailureAnalysisService failureAnalysis, Diagnosis.IDefectService defects,
        IQualityGateEvaluator qualityGates, Applications.IApiContractService contracts,
        Notifications.INotificationService notifications,
        ILogger<ExecutionIngestService> logger, ITestRunService? runs = null)
    {
        _runs = runs;
        _db = db;
        _clock = clock;
        _masker = masker;
        _events = events;
        _failureAnalysis = failureAnalysis;
        _defects = defects;
        _qualityGates = qualityGates;
        _contracts = contracts;
        _notifications = notifications;
        _logger = logger;
    }

    public async Task<Result> MarkRunningAsync(Guid executionId, string workerId, CancellationToken ct = default)
    {
        var execution = await _db.TestExecutions.FirstOrDefaultAsync(e => e.Id == executionId, ct);
        if (execution is null) return Result.Failure(Error.NotFound("The execution"));

        // Cancelling a run marks its queued executions cancelled, but their jobs are still in
        // the queue. Without this a worker that picked one up later set it running again, and
        // a cancelled run carried on testing.
        if (execution.Status == ExecutionStatus.Cancelled)
            return Result.Failure(Error.Conflict("execution_cancelled", "This execution was cancelled before it started."));

        // The same thing happens to a run nobody cancelled.
        //
        // A worker that is killed, or a run that is abandoned, leaves its jobs in the queue;
        // the reaper then ends the executions as Blocked, with a CompletedAt and "No worker
        // picked this test up ... it never ran, so it says nothing about the application".
        // Only Cancelled was refused above, so when a later worker claimed one of those
        // jobs this method set a finished execution back to Running and the test ran for
        // real: 2,742 dead jobs from killed runs came back, queued ahead of live work for
        // about two hours, and each one overwrote a finished record with a second verdict.
        //
        // An execution that has already reported is not restartable, for the same reason a
        // worker token is not renewable for one: a start is for work that is about to
        // happen, never for rewriting work that is done.
        if (!IsStillRunnable(execution.Status))
            return Result.Failure(Error.Conflict("execution_already_finished",
                $"This execution already finished as {execution.Status}, so the job still "
                + "queued for it was not started. Its recorded result stands."));

        execution.Status = ExecutionStatus.Running;
        execution.StartedAt ??= _clock.UtcNow;
        execution.WorkerId = workerId;

        var run = await _db.TestRuns.FirstOrDefaultAsync(r => r.Id == execution.TestRunId, ct);
        if (run is not null && run.Status == ExecutionStatus.Queued)
        {
            run.Status = ExecutionStatus.Running;
            run.StartedAt ??= _clock.UtcNow;
        }

        await _db.SaveChangesAsync(ct);

        await _events.PublishAsync(execution.OrganizationId, new ExecutionEvent(
            ExecutionEventTypes.ExecutionStarted, execution.TestRunId, execution.Id,
            new { workerId, execution.Browser }, _clock.UtcNow), ct);

        return Result.Success();
    }

    /// <summary>Whether an execution may still be set running.
    ///
    /// Pending and Queued have not started. Running has, and stays runnable on purpose: a
    /// job whose browser crashed is released and redelivered, and that retry reports started
    /// again, so refusing Running would refuse every legitimate retry. Every other status is
    /// a reported result, and a result is not overwritten by a job that outlived its run.</summary>
    private static bool IsStillRunnable(ExecutionStatus status)
        => status is ExecutionStatus.Pending or ExecutionStatus.Queued or ExecutionStatus.Running;

    public async Task<Result> RecordActionAsync(Guid executionId, ActionResultPayload action, CancellationToken ct = default)
    {
        var execution = await _db.TestExecutions.FirstOrDefaultAsync(e => e.Id == executionId, ct);
        if (execution is null) return Result.Failure(Error.NotFound("The execution"));

        await UpsertActionAsync(execution, action, ct);
        await _db.SaveChangesAsync(ct);

        // The console renders this as the live step-by-step view.
        await _events.PublishAsync(execution.OrganizationId, new ExecutionEvent(
            ExecutionEventTypes.ActionCompleted, execution.TestRunId, execution.Id,
            new
            {
                action.Order, action.Action, action.Description,
                status = action.Status.ToString(), action.DurationMs, action.Url,
                action.WasHealed, action.HealingConfidence, action.ErrorMessage
            }, _clock.UtcNow), ct);

        return Result.Success();
    }

    public async Task<Result> CompleteAsync(Guid executionId, ExecutionCompletionPayload completion, CancellationToken ct = default)
    {
        var execution = await _db.TestExecutions
            .Include(e => e.TestCase)
            .FirstOrDefaultAsync(e => e.Id == executionId, ct);
        if (execution is null) return Result.Failure(Error.NotFound("The execution"));

        var run = await _db.TestRuns.FirstOrDefaultAsync(r => r.Id == execution.TestRunId, ct);
        if (run is null) return Result.Failure(Error.NotFound("The test run"));

        await _db.InTransactionAsync(async token =>
        {
            execution.Status = RetryPolicy.PassedOnRetry(completion.Status, execution.Attempt)
                ? ExecutionStatus.Flaky : completion.Status;
            execution.StartedAt ??= completion.StartedAt;
            execution.CompletedAt = completion.CompletedAt;
            execution.DurationMs = completion.DurationMs;
            execution.BrowserVersion = Truncate(completion.BrowserVersion, 60);
            execution.WorkerId = Truncate(completion.WorkerId, 100);
            execution.StepsTotal = completion.StepsTotal;
            execution.StepsPassed = completion.StepsPassed;
            execution.StepsFailed = completion.StepsFailed;
            execution.StepsHealed = completion.StepsHealed;
            execution.ConsoleErrorCount = completion.ConsoleErrorCount;
            execution.NetworkErrorCount = completion.NetworkErrorCount;
            // The engine's own message, masked but otherwise verbatim. Analysis is added
            // beside it, never substituted for it.
            execution.ErrorMessage = Truncate(_masker.MaskText(completion.ErrorMessage), 4000);
            execution.ErrorStack = Truncate(_masker.MaskText(completion.ErrorStack), 20_000);

            foreach (var action in completion.Actions) await UpsertActionAsync(execution, action, token);
            await _db.SaveChangesAsync(token);

            await RecordArtifactsAsync(execution, completion, token);
            await RecordEventsAsync(execution, completion, token);
            await RecordHealingAsync(execution, run, completion, token);
            await UpdateTestCaseStatisticsAsync(execution, token);
            await _db.SaveChangesAsync(token);
            return true;
        }, ct);

        Failure? failure = null;
        if (completion.Status is ExecutionStatus.Failed or ExecutionStatus.Error)
        {
            failure = await _failureAnalysis.RecordFailureAsync(execution, run, completion, ct);
            // Proposed, never asserted: the same symptom in the same place joins an existing
            // defect, a new one proposes one. A test or environment problem proposes nothing.
            try { await _defects.CorrelateAsync(failure, ct); }
            catch (Exception ex) { _logger.LogError(ex, "Could not correlate failure {FailureId} with a defect", failure.Id); }

            // Before the totals: a retry queued here keeps the run open.
            var retried = false;
            if (_runs is not null && RetryPolicy.ShouldRetry(completion.Status, failure.Category, execution.Attempt, run.MaxRetries))
            {
                try { await _runs.RetryAsync(execution.Id, ct); retried = true; }
                catch (Exception ex) { _logger.LogError(ex, "Could not retry execution {ExecutionId}", execution.Id); }
            }
            else if (_runs is not null && RetryPolicy.ShouldRepeatToJudge(completion.Status, failure.Category, execution.Attempt, run.RepeatFailuresToJudgeFlakiness))
            {
                try { await _runs.RetryAsync(execution.Id, ct, flakinessCheck: true); retried = true; }
                catch (Exception ex) { _logger.LogError(ex, "Could not repeat execution {ExecutionId} to judge flakiness", execution.Id); }
            }

            // A failure that is being retried is not final, so it stops nothing yet.
            if (_runs is not null && run.StopOnSmokeFailure && !retried
                && execution.TestCase is { } smoke && RetryPolicy.IsCriticalSmoke(smoke))
            {
                try { await _runs.StopForSmokeFailureAsync(run.Id, execution.Id, ct); }
                catch (Exception ex) { _logger.LogError(ex, "Could not stop run {RunId} after a smoke failure", run.Id); }
            }
        }

        await UpdateRunTotalsAsync(run, ct);

        await _events.PublishAsync(execution.OrganizationId, new ExecutionEvent(
            ExecutionEventTypes.ExecutionCompleted, run.Id, execution.Id,
            new
            {
                status = completion.Status.ToString(),
                completion.DurationMs, completion.StepsPassed, completion.StepsFailed, completion.StepsHealed,
                failureId = failure?.Id
            }, _clock.UtcNow), ct);

        _logger.LogInformation("Execution {ExecutionId} completed as {Status} in {Ms}ms",
            execution.Id, completion.Status, completion.DurationMs);

        return Result.Success();
    }

    private async Task UpsertActionAsync(TestExecution execution, ActionResultPayload payload, CancellationToken ct)
    {
        var action = await _db.TestActions
            .FirstOrDefaultAsync(a => a.TestExecutionId == execution.Id && a.Order == payload.Order, ct);

        if (action is null)
        {
            action = new TestAction
            {
                OrganizationId = execution.OrganizationId,
                TestExecutionId = execution.Id,
                Order = payload.Order,
                CreatedAt = _clock.UtcNow
            };
            _db.TestActions.Add(action);
        }

        action.TestStepId = payload.TestStepId;
        action.Action = ParseAction(payload.Action);
        action.Description = Truncate(payload.Description, 1000) ?? string.Empty;
        action.Status = payload.Status;
        action.StartedAt = payload.StartedAt;
        action.DurationMs = payload.DurationMs;
        action.Url = Truncate(payload.Url, 2048);
        action.LocatorUsedJson = payload.LocatorUsed?.ToJson();
        action.LocatorAlternativesJson = payload.LocatorAlternatives is null
            ? null
            : JsonSerializer.Serialize(payload.LocatorAlternatives, JsonDefaults.Options);
        action.MaskedValue = Truncate(payload.MaskedValue, 2000);
        action.WasHealed = payload.WasHealed;
        action.HealingConfidence = payload.HealingConfidence;
        action.ErrorMessage = Truncate(_masker.MaskText(payload.ErrorMessage), 4000);

        if (payload.Accessibility is { } accessibility)
        {
            action.AccessibilityJson = JsonSerializer.Serialize(accessibility, JsonDefaults.Options);
            action.AccessibilityViolationCount = accessibility.Violations.Count;
            // Critical and serious together, because that is the band a team acts on and
            // the one the step's default threshold fails at. Counting every impact would
            // make the metric move on advisory findings nobody agreed to fix.
            action.AccessibilitySeriousCount = accessibility.Violations
                .Count(violation => violation.Impact is "critical" or "serious");
        }

        if (payload.Visual is { } visual)
        {
            action.VisualJson = JsonSerializer.Serialize(visual, JsonDefaults.Options);
            action.VisualVerdict = visual.Verdict;
            action.VisualDifferencePercent = visual.DifferencePercent;
        }
    }

    private async Task RecordArtifactsAsync(TestExecution execution, ExecutionCompletionPayload completion, CancellationToken ct)
    {
        var actions = await _db.TestActions
            .Where(a => a.TestExecutionId == execution.Id)
            .Select(a => new { a.Id, a.Order })
            .ToListAsync(ct);

        foreach (var payload in completion.Artifacts)
        {
            // A storage key that still looks like a path means the upload never happened;
            // storing it would produce an artifact row pointing at a worker's temp folder.
            if (payload.StorageKey.StartsWith('/') || payload.StorageKey.Contains(".."))
            {
                _logger.LogWarning("Ignoring artifact '{Name}' on execution {ExecutionId}: it was never uploaded.",
                    payload.Name, execution.Id);
                continue;
            }

            _db.Artifacts.Add(new Artifact
            {
                OrganizationId = execution.OrganizationId,
                TestExecutionId = execution.Id,
                TestActionId = payload.ActionOrder is null
                    ? null
                    : actions.FirstOrDefault(a => a.Order == payload.ActionOrder)?.Id,
                Kind = ParseArtifactKind(payload.Kind),
                Name = Truncate(payload.Name, 300) ?? "artifact",
                StorageKey = Truncate(payload.StorageKey, 512) ?? string.Empty,
                ContentType = Truncate(payload.ContentType, 120) ?? "application/octet-stream",
                SizeBytes = payload.SizeBytes,
                Sha256 = Truncate(payload.Sha256, 64) ?? string.Empty,
                IsMasked = payload.IsMasked,
                CreatedAt = _clock.UtcNow
            });
        }
    }

    private async Task RecordEventsAsync(TestExecution execution, ExecutionCompletionPayload completion, CancellationToken ct)
    {
        // Which action each event belongs to.
        //
        // The worker has always reported an action order on console and network events, and
        // the columns to hold the link have always existed — but nothing wrote them, so
        // every stored event was orphaned. Diagnosis could therefore never say "this step
        // failed and here is the request underneath it", which is the single most useful
        // thing the evidence can say.
        var actionsByOrder = await _db.TestActions
            .Where(a => a.TestExecutionId == execution.Id)
            .Select(a => new { a.Id, a.Order })
            .ToDictionaryAsync(a => a.Order, a => a.Id, ct);

        Guid? actionFor(int? order) =>
            order is not null && actionsByOrder.TryGetValue(order.Value, out var id) ? id : null;

        // Bounded: a page in a redirect loop can produce tens of thousands of events, and
        // the first few hundred carry the signal.
        foreach (var console in completion.ConsoleEvents.Take(500))
        {
            _db.ConsoleEvents.Add(new ConsoleEvent
            {
                OrganizationId = execution.OrganizationId,
                TestExecutionId = execution.Id,
                TestActionId = actionFor(console.ActionOrder),
                Level = Truncate(console.Level, 20) ?? "log",
                Message = Truncate(_masker.MaskText(console.Message), 8000) ?? string.Empty,
                StackTrace = Truncate(_masker.MaskText(console.StackTrace), 20_000),
                Url = Truncate(console.Url, 2048),
                OccurredAt = console.OccurredAt,
                CreatedAt = _clock.UtcNow
            });
        }

        foreach (var network in completion.NetworkEvents.Take(1000))
        {
            _db.NetworkEvents.Add(new NetworkEvent
            {
                OrganizationId = execution.OrganizationId,
                TestExecutionId = execution.Id,
                TestActionId = actionFor(network.ActionOrder),
                Method = Truncate(network.Method, 10) ?? "GET",
                Url = Truncate(network.Url, 2048) ?? string.Empty,
                ResourceType = Truncate(network.ResourceType, 40),
                StatusCode = network.StatusCode,
                DurationMs = network.DurationMs,
                RequestSizeBytes = network.RequestSizeBytes,
                ResponseSizeBytes = network.ResponseSizeBytes,
                RequestHeadersJson = network.RequestHeaders is null ? null
                    : _masker.MaskJson(JsonSerializer.Serialize(network.RequestHeaders, JsonDefaults.Options)),
                ResponseHeadersJson = network.ResponseHeaders is null ? null
                    : _masker.MaskJson(JsonSerializer.Serialize(network.ResponseHeaders, JsonDefaults.Options)),
                RequestBodyExcerpt = Truncate(_masker.MaskJson(network.RequestBodyExcerpt ?? string.Empty), 8000),
                ResponseBodyExcerpt = Truncate(_masker.MaskJson(network.ResponseBodyExcerpt ?? string.Empty), 8000),
                IsFailed = network.IsFailed,
                FailureText = Truncate(network.FailureText, 1000),
                OccurredAt = network.OccurredAt,
                CreatedAt = _clock.UtcNow
            });
        }

        await Task.CompletedTask;
    }

    private async Task RecordHealingAsync(
        TestExecution execution, TestRun run, ExecutionCompletionPayload completion, CancellationToken ct)
    {
        var project = await _db.Projects.FirstOrDefaultAsync(p => p.Id == run.ProjectId, ct);

        foreach (var payload in completion.HealingEvents)
        {
            var healingEvent = new HealingEvent
            {
                OrganizationId = execution.OrganizationId,
                ProjectId = run.ProjectId,
                TestCaseId = execution.TestCaseId,
                TestStepId = payload.TestStepId,
                TestExecutionId = execution.Id,
                OriginalLocatorJson = payload.OriginalLocator.ToJson(),
                HealedLocatorJson = payload.HealedLocator.ToJson(),
                Reason = Truncate(payload.Reason, 2000) ?? string.Empty,
                Confidence = payload.Confidence,
                ScoreBreakdownJson = JsonSerializer.Serialize(payload.Breakdown, JsonDefaults.Options),
                PolicyAtTime = project?.HealingPolicy ?? HealingPolicy.Suggest,
                // Applied for this run is not the same as applied to the stored test: the
                // worker used the replacement, but the test definition is untouched until
                // a human approves it.
                Outcome = payload.Applied ? HealingOutcome.Applied : HealingOutcome.Proposed,
                OutcomeVerified = payload.OutcomeVerified,
                ApplicationBuildRef = run.ApplicationBuildRef,
                OccurredAt = payload.OccurredAt,
                CreatedAt = _clock.UtcNow
            };
            _db.HealingEvents.Add(healingEvent);

            var step = await _db.TestSteps.FirstOrDefaultAsync(s => s.Id == payload.TestStepId, ct);
            if (step is not null) step.HealCount++;

            await _events.PublishAsync(execution.OrganizationId, new ExecutionEvent(
                ExecutionEventTypes.HealingProposed, run.Id, execution.Id,
                new
                {
                    healingEventId = healingEvent.Id,
                    testStepId = payload.TestStepId,
                    original = payload.OriginalLocator.Describe(),
                    healed = payload.HealedLocator.Describe(),
                    payload.Confidence,
                    payload.Applied
                }, _clock.UtcNow), ct);
        }
    }

    /// <summary>Maintains the rolling statistics the dashboard and the flakiness signal are
    /// built from. Computed on write so a dashboard query never has to scan history.</summary>
    private async Task UpdateTestCaseStatisticsAsync(TestExecution execution, CancellationToken ct)
    {
        var testCase = await _db.TestCases.FirstOrDefaultAsync(tc => tc.Id == execution.TestCaseId, ct);
        if (testCase is null) return;

        testCase.ExecutionCount++;
        testCase.LastExecutedAt = execution.CompletedAt ?? _clock.UtcNow;
        testCase.LastStatus = execution.Status;

        if (execution.Status is ExecutionStatus.Passed or ExecutionStatus.Healed) testCase.PassCount++;
        else if (execution.Status is ExecutionStatus.Failed or ExecutionStatus.Error) testCase.FailCount++;
        if (execution.Status == ExecutionStatus.Healed) testCase.HealCount++;

        testCase.AverageDurationMs = testCase.AverageDurationMs == 0
            ? execution.DurationMs
            : (int)((testCase.AverageDurationMs * 0.7) + (execution.DurationMs * 0.3));

        // Flakiness is how often the verdict changes across recent runs, not how often the
        // test fails: a test that fails consistently is broken, not flaky.
        var recent = await _db.TestExecutions
            .Where(e => e.TestCaseId == testCase.Id && e.CompletedAt != null)
            .OrderByDescending(e => e.CompletedAt)
            .Take(10)
            .Select(e => e.Status)
            .ToListAsync(ct);

        // The rule, with its reasons, is FlakinessRule's.
        var (score, relabel) = FlakinessRule.Judge(recent, execution.Status);
        if (score is { } s) testCase.FlakinessScore = s;
        if (relabel) execution.Status = ExecutionStatus.Flaky;
    }

    public async Task ReconcileRunAsync(Guid runId, CancellationToken ct = default)
    {
        var run = await _db.TestRuns.FirstOrDefaultAsync(r => r.Id == runId, ct);
        if (run is null || run.CompletedAt is not null) return;
        await UpdateRunTotalsAsync(run, ct);
    }

    private async Task UpdateRunTotalsAsync(TestRun run, CancellationToken ct)
    {
        // Each test's latest attempt. An earlier attempt that was retried is kept, with its
        // own result, and is not the test's verdict.
        var statuses = (await _db.TestExecutions
            .Where(e => e.TestRunId == run.Id)
            .Select(e => new { e.TestCaseId, e.Attempt, e.Status, e.DurationMs, e.IsFlakinessCheck })
            .ToListAsync(ct))
            .GroupBy(e => e.TestCaseId)
            .SelectMany(g => g.Where(e => e.Attempt == g.Max(x => x.Attempt)))
            // REG-006: a repeat made only to judge flakiness passed, so the test is flaky. Its
            // first attempt failed for a reason a retry is not trusted to clear, so the verdict
            // stays failed: counted as failed and as flaky, never as passed.
            .Select(e => new
            {
                e.TestCaseId, e.Attempt, e.DurationMs,
                Status = e.IsFlakinessCheck && e.Status == ExecutionStatus.Flaky ? ExecutionStatus.Failed : e.Status,
                Flaky = e.Status == ExecutionStatus.Flaky
            })
            .ToList();

        // Flaky and healed executions did pass; they are counted in the pass total and
        // also reported separately, so a run's headline number is not misleading.
        run.PassedCount = statuses.Count(s => s.Status is ExecutionStatus.Passed or ExecutionStatus.Flaky);
        run.FailedCount = statuses.Count(s => s.Status is ExecutionStatus.Failed or ExecutionStatus.Error);
        run.SkippedCount = statuses.Count(s => s.Status == ExecutionStatus.Skipped);
        run.BlockedCount = statuses.Count(s => s.Status == ExecutionStatus.Blocked);
        run.HealedCount = statuses.Count(s => s.Status == ExecutionStatus.Healed);
        run.FlakyCount = statuses.Count(s => s.Flaky);

        var finished = statuses.Count(s => s.Status is not (ExecutionStatus.Queued or ExecutionStatus.Pending or ExecutionStatus.Running));
        if (finished < statuses.Count)
        {
            await _db.SaveChangesAsync(ct);
            return;
        }

        var completedAt = _clock.UtcNow;
        var durationMs = run.StartedAt is null ? 0 : (int)(completedAt - run.StartedAt.Value).TotalMilliseconds;
        var status = run.FailedCount > 0 ? ExecutionStatus.Failed
            : run.BlockedCount > 0 && run.PassedCount == 0 && run.HealedCount == 0 ? ExecutionStatus.Blocked
            : ExecutionStatus.Passed;

        // The counts first, unconditionally. They are computed from the same query over the
        // same rows by every caller, so writing them twice writes the same numbers, and
        // writing them before the claim means the run's figures are right even for the
        // caller that loses it.
        await _db.SaveChangesAsync(ct);

        // Claiming completion. Every execution reports independently and the worker runs
        // them in parallel, so when the last two finish close enough together both see
        // every execution as terminal and both reach here (BUG-0031). Without this, the
        // gate was evaluated twice, the contract check ran twice, the completion event was
        // published twice and two identical notifications went out.
        //
        // The database serialises the two updates: exactly one caller sees a row affected.
        var claimed = await _db.TestRuns
            .Where(r => r.Id == run.Id && r.CompletedAt == null)
            .ExecuteUpdateAsync(set => set
                .SetProperty(r => r.CompletedAt, completedAt)
                .SetProperty(r => r.Status, status)
                .SetProperty(r => r.DurationMs, durationMs), ct);

        if (claimed == 0)
        {
            _logger.LogDebug("Run {RunId} is already being finished by another callback", run.Id);
            return;
        }

        // ExecuteUpdate does not touch the change tracker, so the tracked entity is brought
        // in line with what was just written. Everything below reads these.
        run.CompletedAt = completedAt;
        run.DurationMs = durationMs;
        run.Status = status;

        // Contract checking happens before the gate, because the gate has a rule about what
        // it finds. It is skipped silently when the application has no baselines: a check
        // with nothing to compare against would record "no breaking changes", and that
        // sentence would be read as an assurance rather than as an absence of information.
        await CheckContractsAsync(run, ct);

        var gate = await _qualityGates.EvaluateAsync(run.Id, ct);
        run.QualityGatePassed = gate.Passed;
        run.QualityGateSummaryJson = JsonSerializer.Serialize(gate, JsonDefaults.Options);
        await _db.SaveChangesAsync(ct);

        await _events.PublishAsync(run.OrganizationId, new ExecutionEvent(
            ExecutionEventTypes.RunCompleted, run.Id, null,
            new
            {
                status = run.Status.ToString(), run.PassedCount, run.FailedCount, run.HealedCount,
                run.FlakyCount, run.BlockedCount, qualityGatePassed = gate.Passed
            }, _clock.UtcNow), ct);

        _logger.LogInformation("Run {RunId} finished: {Passed} passed, {Failed} failed, {Healed} healed; gate {Gate}",
            run.Id, run.PassedCount, run.FailedCount, run.HealedCount, gate.Passed ? "passed" : "failed");

        // Last, and never in a way that can fail the run. NotifyAsync does not throw; the
        // ordering is what matters — the run is already saved with its verdict, so a
        // message and the record it links to cannot disagree.
        await NotifyAsync(run, gate, ct);
    }


    /// <summary>
    /// Tells whoever asked to be told, once the run's verdict is final.
    /// </summary>
    /// <remarks>
    /// One message per run, not one per condition. A run that failed tests <em>and</em> was
    /// blocked by the gate is one event to a reader, and sending both would train them to
    /// skim. Failure wins over a block, because "three tests failed" is the more actionable
    /// sentence and the gate's reasons travel in the body either way.
    /// </remarks>
    private async Task NotifyAsync(TestRun run, Quality.QualityGateResult gate, CancellationToken ct)
    {
        var project = await _db.Projects
            .Where(p => p.Id == run.ProjectId)
            .Select(p => p.Name)
            .FirstOrDefaultAsync(ct) ?? "Unknown project";

        var outcome = gate.Outcome;
        var blocked = outcome is QualityGateOutcome.Fail or QualityGateOutcome.Review;

        var (kind, title) = run.FailedCount > 0
            ? (NotificationEventKind.RunFailed,
               $"{Say.Count(run.FailedCount, "test")} failed in {project}")
            : blocked
                ? (NotificationEventKind.QualityGateBlocked,
                   outcome == QualityGateOutcome.Review
                       ? $"A run in {project} needs a person to look at it"
                       : $"The quality gate blocked a run in {project}")
                : (NotificationEventKind.RunPassed, $"All tests passed in {project}");

        var facts = new Dictionary<string, object?>
        {
            ["passed"] = run.PassedCount,
            ["failed"] = run.FailedCount,
            ["blocked"] = run.BlockedCount,
            ["healed"] = run.HealedCount,
            ["flaky"] = run.FlakyCount,
            ["qualityGate"] = outcome.ToString(),
            ["branch"] = run.CiBranch,
            ["commit"] = run.CiCommitSha is { Length: > 8 } sha ? sha[..8] : run.CiCommitSha
        };

        await _notifications.NotifyAsync(new Notifications.NotificationMessage(
            kind, title, gate.Summary, run.ProjectId, project, run.Id, run.Name, Facts: facts), ct);

        // A breaking contract change is its own event, because it reaches a different
        // audience: whoever owns the callers of that API, who may not be watching this
        // project's runs at all.
        if (run.ContractBreakingChangeCount > 0)
        {
            await _notifications.NotifyAsync(new Notifications.NotificationMessage(
                NotificationEventKind.BreakingContractChange,
                $"{Say.Count(run.ContractBreakingChangeCount, "breaking API change")} in {project}",
                $"A contract check on this run found {run.ContractBreakingChangeCount} breaking "
                + $"and {Say.Count(run.ContractPotentiallyBreakingChangeCount, "potentially breaking change")} "
                + "against the stored baselines. Callers of those endpoints may already be broken.",
                run.ProjectId, project, run.Id, run.Name,
                Facts: new Dictionary<string, object?>
                {
                    ["breaking"] = run.ContractBreakingChangeCount,
                    ["potentiallyBreaking"] = run.ContractPotentiallyBreakingChangeCount
                }), ct);
        }
    }

    /// <summary>Compares the responses this run observed against the stored contract
    /// baselines, and records on the run that it did.
    ///
    /// A failure here never fails the run. The contract check is an observation about the
    /// application's interface; if it cannot be made, the right outcome is that the run
    /// says so, not that a working release is reported as broken.</summary>
    private async Task CheckContractsAsync(TestRun run, CancellationToken ct)
    {
        try
        {
            var applicationIds = await _db.TestExecutions
                .Where(e => e.TestRunId == run.Id)
                .Select(e => e.TestCase!.ApplicationId)
                .Where(id => id != null)
                .Distinct()
                .ToListAsync(ct);

            var hasBaseline = await _db.ApiContracts
                .AnyAsync(c => c.IsBaseline && applicationIds.Contains(c.ApplicationId), ct);

            if (!hasBaseline)
            {
                _logger.LogDebug("Run {RunId}: no contract baselines, so no contract check was performed.", run.Id);
                return;
            }

            var result = await _contracts.CheckRunAsync(run.Id, ct);
            if (!result.IsSuccess)
            {
                _logger.LogWarning("Run {RunId}: the contract check could not be performed: {Error}",
                    run.Id, result.Error!.Message);
                return;
            }

            run.ContractCheckedAt = _clock.UtcNow;
            run.ContractBreakingChangeCount = result.Value!.BreakingCount;
            run.ContractPotentiallyBreakingChangeCount = result.Value.PotentiallyBreakingCount;
            await _db.SaveChangesAsync(ct);

            if (result.Value.BreakingCount > 0)
            {
                _logger.LogWarning(
                    "Run {RunId}: the contract check found {Breaking} breaking and {Potential} potentially "
                    + "breaking change(s) across {Endpoints} endpoint(s).",
                    run.Id, result.Value.BreakingCount, result.Value.PotentiallyBreakingCount,
                    result.Value.EndpointsWithBaseline);
            }
        }
        catch (Exception error)
        {
            // Reported, not swallowed, and not turned into a test failure.
            _logger.LogError(error, "Run {RunId}: the contract check threw.", run.Id);
        }
    }

    private static BrowserActionType ParseAction(string value)
        => Enum.TryParse<BrowserActionType>(value, ignoreCase: true, out var parsed) ? parsed : BrowserActionType.Wait;

    private static ArtifactKind ParseArtifactKind(string value)
        => Enum.TryParse<ArtifactKind>(value, ignoreCase: true, out var parsed) ? parsed : ArtifactKind.Other;

    private static string? Truncate(string? value, int max)
        => string.IsNullOrEmpty(value) ? null : value.Length <= max ? value : value[..max];
}
