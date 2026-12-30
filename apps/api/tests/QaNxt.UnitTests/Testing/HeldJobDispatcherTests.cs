using System.Text.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;

namespace QaNxt.UnitTests.Testing;

/// <summary>Defect 273: a large run no longer puts every other project behind all of its tests.
/// Each run keeps at most a window waiting on the queue, topped up as its tests are taken.</summary>
public class HeldJobDispatcherTests
{
    private static readonly Guid OrgId = Guid.NewGuid();

    private sealed class Tenant : ITenantContext
    {
        private int _depth;
        public Guid? OrganizationId { get; private set; } = OrgId;
        public bool IsSystemContext => _depth > 0;
        public void SetOrganization(Guid organizationId) => OrganizationId = organizationId;
        public IDisposable EnterSystemContext(string reason) { _depth++; return new Scope(() => _depth--); }
        private sealed class Scope(Action onDispose) : IDisposable { public void Dispose() => onDispose(); }
    }

    private sealed class Clock : IClock { public DateTimeOffset UtcNow => new(2026, 12, 30, 12, 0, 0, TimeSpan.Zero); }

    private sealed class RecordingQueue : IJobQueue
    {
        public List<Guid> Queued { get; } = new();
        public Task<string> EnqueueAsync(string queue, string type, object payload, CancellationToken ct = default)
        {
            var element = (JsonElement)payload;
            Queued.Add(element.GetProperty("executionId").GetGuid());
            return Task.FromResult($"{Queued.Count}-0");
        }
        public Task<IReadOnlyList<QueuedJob>> DequeueAsync(string queue, string consumerGroup, string consumer, int maxCount, TimeSpan blockFor, CancellationToken ct = default)
            => Task.FromResult<IReadOnlyList<QueuedJob>>(Array.Empty<QueuedJob>());
        public Task AcknowledgeAsync(string queue, string consumerGroup, string jobId, CancellationToken ct = default) => Task.CompletedTask;
        public Task<IReadOnlyList<QueuedJob>> ReclaimStaleAsync(string queue, string consumerGroup, string consumer, TimeSpan minIdle, int maxCount, CancellationToken ct = default)
            => Task.FromResult<IReadOnlyList<QueuedJob>>(Array.Empty<QueuedJob>());
        public Task<long> GetDepthAsync(string queue, CancellationToken ct = default) => Task.FromResult(0L);
        public Task<long> RemoveAsync(string queue, IReadOnlyCollection<string> jobIds, CancellationToken ct = default) => Task.FromResult(0L);
    }

    private sealed class MemoryHeld : IHeldJobs
    {
        public Dictionary<Guid, Queue<string>> Lists { get; } = new();
        public Task HoldAsync(Guid runId, IReadOnlyList<string> payloadsJson, CancellationToken ct = default)
        {
            if (!Lists.TryGetValue(runId, out var list)) Lists[runId] = list = new Queue<string>();
            foreach (var p in payloadsJson) list.Enqueue(p);
            return Task.CompletedTask;
        }
        public Task<IReadOnlyList<string>> TakeAsync(Guid runId, int count, CancellationToken ct = default)
        {
            var taken = new List<string>();
            if (Lists.TryGetValue(runId, out var list)) while (taken.Count < count && list.Count > 0) taken.Add(list.Dequeue());
            return Task.FromResult<IReadOnlyList<string>>(taken);
        }
        public Task<IReadOnlyList<Guid>> RunsAsync(CancellationToken ct = default) => Task.FromResult<IReadOnlyList<Guid>>(Lists.Keys.OrderBy(k => k).ToList());
        public Task ForgetAsync(Guid runId, CancellationToken ct = default) { Lists.Remove(runId); return Task.CompletedTask; }
    }

    private static QaNxtDbContext NewDb(Tenant tenant) => new(new DbContextOptionsBuilder<QaNxtDbContext>()
        .UseInMemoryDatabase(Guid.NewGuid().ToString())
        .ConfigureWarnings(w => w.Ignore(Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning))
        .Options, tenant, new Clock());

    /// <summary>A run of <paramref name="size"/> tests, all held, as a large run is after dispatch
    /// once its window has gone on the queue and been taken.</summary>
    private static async Task<(TestRun Run, List<TestExecution> Executions)> HoldingRun(QaNxtDbContext db, Tenant tenant, MemoryHeld held, int size)
    {
        var run = new TestRun { OrganizationId = OrgId, ProjectId = Guid.NewGuid(), Name = "run", Status = ExecutionStatus.Running };
        var executions = Enumerable.Range(0, size).Select(_ => new TestExecution
        {
            OrganizationId = OrgId, TestRunId = run.Id, TestCaseId = Guid.NewGuid(), Status = ExecutionStatus.Queued, Browser = BrowserType.Chromium
        }).ToList();
        using (tenant.EnterSystemContext("seed"))
        {
            db.TestRuns.Add(run);
            db.TestExecutions.AddRange(executions);
            await db.SaveChangesAsync();
        }
        await held.HoldAsync(run.Id, executions.Select(e => JsonSerializer.Serialize(new { executionId = e.Id, jobId = "x" })).ToList());
        return (run, executions);
    }

    private static async Task<int> Pump(QaNxtDbContext db, Tenant tenant, RecordingQueue queue, MemoryHeld held, int window)
    {
        using (tenant.EnterSystemContext("pump"))
            return await new HeldJobDispatcher(db, queue, held, NullLogger.Instance).PumpAsync(new DispatchWindow(window));
    }

    [Fact]
    public async Task Two_holding_runs_each_get_one_window_however_large_either_is()
    {
        var tenant = new Tenant(); var db = NewDb(tenant); var queue = new RecordingQueue(); var held = new MemoryHeld();
        var (_, large) = await HoldingRun(db, tenant, held, 2_000);
        var (_, small) = await HoldingRun(db, tenant, held, 15);

        (await Pump(db, tenant, queue, held, 10)).Should().Be(20);

        queue.Queued.Count(large.Select(e => e.Id).Contains).Should().Be(10);
        queue.Queued.Count(small.Select(e => e.Id).Contains).Should().Be(10, "the small run is not put behind the large one's 2,000");
        // In the order they were held, so a run's tests still start in the order designed.
        queue.Queued.Where(large.Select(e => e.Id).Contains).Should().Equal(large.Take(10).Select(e => e.Id));
    }

    [Fact]
    public async Task A_window_still_waiting_is_not_topped_up_and_a_taken_test_makes_room_for_one()
    {
        var tenant = new Tenant(); var db = NewDb(tenant); var queue = new RecordingQueue(); var held = new MemoryHeld();
        var (_, executions) = await HoldingRun(db, tenant, held, 100);
        await Pump(db, tenant, queue, held, 10);

        (await Pump(db, tenant, queue, held, 10)).Should().Be(0, "ten are still waiting for a worker");

        using (tenant.EnterSystemContext("worker"))
        {
            foreach (var taken in executions.Take(4)) { taken.Status = ExecutionStatus.Running; taken.StartedAt = new Clock().UtcNow; }
            await db.SaveChangesAsync();
        }
        (await Pump(db, tenant, queue, held, 10)).Should().Be(4);
        queue.Queued.Should().Equal(executions.Take(14).Select(e => e.Id));
    }

    [Fact]
    public async Task A_test_that_already_has_an_answer_is_not_queued_on_top_of_it()
    {
        var tenant = new Tenant(); var db = NewDb(tenant); var queue = new RecordingQueue(); var held = new MemoryHeld();
        var (_, executions) = await HoldingRun(db, tenant, held, 5);
        using (tenant.EnterSystemContext("cancel"))
        {
            executions[0].Status = ExecutionStatus.Cancelled;
            executions[1].Status = ExecutionStatus.Blocked;
            await db.SaveChangesAsync();
        }

        (await Pump(db, tenant, queue, held, 10)).Should().Be(3);

        queue.Queued.Should().Equal(executions.Skip(2).Select(e => e.Id));
        executions.Skip(2).Should().OnlyContain(e => e.QueueMessageId != null);
        executions.Take(2).Should().OnlyContain(e => e.QueueMessageId == null);
    }

    [Fact]
    public async Task A_finished_run_is_forgotten_and_what_it_held_is_never_queued()
    {
        var tenant = new Tenant(); var db = NewDb(tenant); var queue = new RecordingQueue(); var held = new MemoryHeld();
        var (run, _) = await HoldingRun(db, tenant, held, 50);
        using (tenant.EnterSystemContext("cancel")) { run.CompletedAt = new Clock().UtcNow; await db.SaveChangesAsync(); }

        (await Pump(db, tenant, queue, held, 10)).Should().Be(0);

        queue.Queued.Should().BeEmpty();
        held.Lists.Should().NotContainKey(run.Id);
    }

    [Fact]
    public async Task A_run_that_has_handed_over_everything_it_held_is_forgotten()
    {
        var tenant = new Tenant(); var db = NewDb(tenant); var queue = new RecordingQueue(); var held = new MemoryHeld();
        var (run, _) = await HoldingRun(db, tenant, held, 3);

        (await Pump(db, tenant, queue, held, 10)).Should().Be(3);
        held.Lists.Should().ContainKey(run.Id, "the list is empty but the next round is what notices");
        (await Pump(db, tenant, queue, held, 10)).Should().Be(0);
        held.Lists.Should().NotContainKey(run.Id);
    }
}
