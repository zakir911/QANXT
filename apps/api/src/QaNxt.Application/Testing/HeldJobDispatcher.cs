using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Enums;

namespace QaNxt.Application.Testing;

/// <summary>
/// Tops each run that is holding tests back up to its window on the queue, every run in turn
/// (defect 273). Fairness comes from the window being the same for every run: with two runs
/// holding, each has at most a window waiting, so neither waits behind more than the other's
/// window however large it is.
///
/// "Waiting" is queued and not yet taken by a worker: a worker that takes one marks it Running.
/// A test a worker is running does not count against the window, so a run's own pace is set by its workers, not by this.
/// </summary>
public sealed class HeldJobDispatcher
{
    private readonly IQaNxtDbContext _db;
    private readonly IJobQueue _queue;
    private readonly IHeldJobs _held;
    private readonly ILogger _logger;

    public HeldJobDispatcher(IQaNxtDbContext db, IJobQueue queue, IHeldJobs held, ILogger logger)
    {
        _db = db;
        _queue = queue;
        _held = held;
        _logger = logger;
    }

    /// <summary>One round over the holding runs. Returns how many tests it queued.</summary>
    public async Task<int> PumpAsync(DispatchWindow window, CancellationToken ct = default)
    {
        var sent = 0;
        foreach (var runId in await _held.RunsAsync(ct))
        {
            var finished = await _db.TestRuns.Where(r => r.Id == runId).Select(r => (bool?)(r.CompletedAt != null)).FirstOrDefaultAsync(ct);
            if (finished is null or true)
            {
                // A cancelled or completed run, or one that no longer exists: what it holds is
                // never wanted.
                await _held.ForgetAsync(runId, ct);
                continue;
            }

            var waiting = await _db.TestExecutions.CountAsync(e => e.TestRunId == runId
                && e.Status == ExecutionStatus.Queued && e.QueueMessageId != null, ct);
            var room = window.PerRun - waiting;
            if (room <= 0) continue;

            var payloads = await _held.TakeAsync(runId, room, ct);
            if (payloads.Count == 0)
            {
                await _held.ForgetAsync(runId, ct);
                continue;
            }

            var byId = new List<(Guid Id, JsonElement Payload)>();
            foreach (var json in payloads)
            {
                using var document = JsonDocument.Parse(json);
                var root = document.RootElement.Clone();
                if (root.TryGetProperty("executionId", out var id) && id.TryGetGuid(out var executionId))
                    byId.Add((executionId, root));
            }
            var ids = byId.Select(p => p.Id).ToList();
            var executions = await _db.TestExecutions.Where(e => ids.Contains(e.Id)).ToDictionaryAsync(e => e.Id, ct);

            foreach (var (id, payload) in byId)
            {
                // Only a test still waiting to be told. One the user cancelled, or the reaper
                // ended, has an answer already and must not be run on top of it (defect 135).
                if (!executions.TryGetValue(id, out var execution)
                    || execution.Status != ExecutionStatus.Queued || execution.QueueMessageId is not null) continue;
                try
                {
                    execution.QueueMessageId = await _queue.EnqueueAsync(QueueNames.Execution, "execution", payload, ct);
                    sent++;
                }
                catch (Exception ex)
                {
                    execution.Status = ExecutionStatus.Error;
                    execution.ErrorMessage = "The execution could not be queued. Check that the job queue is reachable.";
                    execution.CompletedAt = DateTimeOffset.UtcNow;
                    _logger.LogError(ex, "Failed to queue held execution {ExecutionId}", id);
                }
            }
            await _db.SaveChangesAsync(ct);
        }
        return sent;
    }
}
