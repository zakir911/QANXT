using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;

namespace QaNxt.UnitTests.Testing;

/// <summary>A cancelled run's queued tests are taken off the queue, and only those (task 27).</summary>
public class CancelRemovesQueuedJobsTests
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

    private sealed class Clock : IClock { public DateTimeOffset UtcNow => new(2026, 12, 21, 12, 0, 0, TimeSpan.Zero); }

    private sealed class RecordingQueue(bool throws = false) : IJobQueue
    {
        public List<(string Queue, IReadOnlyCollection<string> Ids)> Removed { get; } = new();
        public Task<string> EnqueueAsync(string queue, string type, object payload, CancellationToken ct = default) => Task.FromResult("1-0");
        public Task<IReadOnlyList<QueuedJob>> DequeueAsync(string queue, string consumerGroup, string consumer, int maxCount, TimeSpan blockFor, CancellationToken ct = default)
            => Task.FromResult<IReadOnlyList<QueuedJob>>(Array.Empty<QueuedJob>());
        public Task AcknowledgeAsync(string queue, string consumerGroup, string jobId, CancellationToken ct = default) => Task.CompletedTask;
        public Task<IReadOnlyList<QueuedJob>> ReclaimStaleAsync(string queue, string consumerGroup, string consumer, TimeSpan minIdle, int maxCount, CancellationToken ct = default)
            => Task.FromResult<IReadOnlyList<QueuedJob>>(Array.Empty<QueuedJob>());
        public Task<long> GetDepthAsync(string queue, CancellationToken ct = default) => Task.FromResult(0L);
        public Task<long> RemoveAsync(string queue, IReadOnlyCollection<string> jobIds, CancellationToken ct = default)
        {
            if (throws) throw new InvalidOperationException("redis is having a bad minute");
            Removed.Add((queue, jobIds.ToList()));
            return Task.FromResult((long)jobIds.Count);
        }
    }

    private static (TestRunService Service, QaNxtDbContext Db, TestRun Run) Seed(IJobQueue queue)
    {
        var tenant = new Tenant();
        var db = new QaNxtDbContext(new DbContextOptionsBuilder<QaNxtDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .ConfigureWarnings(w => w.Ignore(Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning))
            .Options, tenant, new Clock());
        var run = new TestRun { OrganizationId = OrgId, ProjectId = Guid.NewGuid(), Name = "run", Status = ExecutionStatus.Running };
        using (tenant.EnterSystemContext("seed"))
        {
            db.TestRuns.Add(run);
            void Add(ExecutionStatus status, string? id) => db.TestExecutions.Add(new TestExecution
            {
                OrganizationId = OrgId, TestRunId = run.Id, TestCaseId = Guid.NewGuid(), Status = status,
                Browser = BrowserType.Chromium, QueueMessageId = id
            });
            Add(ExecutionStatus.Queued, "11-0");
            Add(ExecutionStatus.Pending, "12-0");
            Add(ExecutionStatus.Running, "13-0");     // already started: it finishes and reports
            Add(ExecutionStatus.Passed, "14-0");
            Add(ExecutionStatus.Queued, null);       // queued before the id was kept
            db.SaveChanges();
        }
        var service = new TestRunService(db, queue, null!, new Clock(), null!, null!, null!, null!, null!, null!, null!, null!, null!,
            NullLogger<TestRunService>.Instance);
        return (service, db, run);
    }

    [Fact]
    public async Task Cancelling_removes_the_jobs_of_executions_that_will_never_start_and_no_others()
    {
        var queue = new RecordingQueue();
        var (service, db, run) = Seed(queue);

        (await service.CancelAsync(run.Id)).IsSuccess.Should().BeTrue();

        queue.Removed.Should().ContainSingle();
        queue.Removed[0].Queue.Should().Be(QueueNames.Execution);
        queue.Removed[0].Ids.Should().BeEquivalentTo(new[] { "11-0", "12-0" },
            "the running test's job is its worker's, and a finished one's is already gone");
    }

    [Fact]
    public async Task A_queue_that_cannot_remove_does_not_undo_the_cancellation()
    {
        var (service, db, run) = Seed(new RecordingQueue(throws: true));

        (await service.CancelAsync(run.Id)).IsSuccess.Should().BeTrue();

        db.TestExecutions.Count(e => e.Status == ExecutionStatus.Cancelled).Should().Be(3);
        db.TestRuns.Single().Status.Should().Be(ExecutionStatus.Cancelled);
    }
}
