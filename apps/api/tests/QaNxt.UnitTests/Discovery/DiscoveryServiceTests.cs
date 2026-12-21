using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Applications;
using QaNxt.Application.Discovery;
using QaNxt.Domain.Common;
using QaNxt.Domain.Applications;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Projects;
using QaNxt.Infrastructure.Persistence;
using Xunit;
using ApplicationEntity = QaNxt.Domain.Applications.Application;

namespace QaNxt.UnitTests.Discovery;

/// <summary>
/// Starting a crawl of somebody's application.
/// </summary>
/// <remarks>
/// The control plane decides whether exploration may happen and within what bounds; the worker
/// decides nothing, because it receives a frozen budget and an allowlist it cannot widen.
///
/// Three things here each prevent a specific way of being wrong about an application that is
/// not ours to hammer. A second concurrent crawl would double the load on the target and race
/// on the page rows both runs write. A budget read at run time rather than frozen onto the run
/// makes a historical crawl unexplainable the moment somebody edits the configuration. And a
/// run left Queued because the queue was unreachable looks exactly like a worker that never
/// picked it up, so a person waits instead of being told.
/// </remarks>
public class DiscoveryServiceTests
{
    private static readonly Guid OrgId = Guid.Parse("ffffffff-ffff-ffff-ffff-ffffffffffff");
    private static readonly Guid UserId = Guid.Parse("12121212-1212-1212-1212-121212121212");
    private static readonly DateTimeOffset Now = new(2026, 11, 30, 12, 0, 0, TimeSpan.Zero);

    private sealed class TestTenantContext : ITenantContext
    {
        private int _depth;
        public Guid? OrganizationId { get; private set; } = OrgId;
        public bool IsSystemContext => _depth > 0;
        public void SetOrganization(Guid organizationId) => OrganizationId = organizationId;
        public IDisposable EnterSystemContext(string reason) { _depth++; return new Scope(() => _depth--); }
        private sealed class Scope(Action onDispose) : IDisposable { public void Dispose() => onDispose(); }
    }

    private sealed class FixedClock : IClock { public DateTimeOffset UtcNow => Now; }

    private sealed class TestCurrentUser : ICurrentUser
    {
        public Guid? UserId => DiscoveryServiceTests.UserId;
        public Guid? OrganizationId => OrgId;
        public string? Email => "tester@qanxt.test";
        public bool IsAuthenticated => true;
        public IReadOnlySet<string> Permissions => new HashSet<string>();
        public bool HasPermission(string permission) => true;
        public string? CorrelationId => null;
    }

    private sealed class TestCorrelation : ICorrelationContext
    {
        public string CorrelationId => "corr-1";
        public string? RequestId => "req-1";
    }

    private sealed class StubUrls : IPlatformUrls
    {
        public string ApiBaseUrl => "http://api.internal:5080";
        public string ConsoleBaseUrl => "http://console.internal:3000";
    }

    private sealed class StubTokens : ITokenService
    {
        public IssuedTokens Issue(QaNxt.Domain.Identity.User user, IReadOnlyCollection<string> permissions,
            IReadOnlyCollection<string> roles) => throw new NotSupportedException();
        public string HashRefreshToken(string refreshToken) => refreshToken;
        public string IssueWorkerToken(Guid organizationId, Guid jobId, string scope, TimeSpan lifetime)
            => "worker-token";
    }

    /// <summary>Only the one method discovery calls; the rest would be noise.</summary>
    private sealed class StubApplications : IApplicationService
    {
        public Task<IReadOnlyList<ApplicationSummary>> ListAsync(Guid? projectId, CancellationToken ct = default)
            => throw new NotSupportedException();
        public Task<Result<ApplicationDetail>> GetAsync(Guid id, CancellationToken ct = default)
            => throw new NotSupportedException();
        public Task<Result<ApplicationDetail>> CreateAsync(CreateApplicationRequest request, CancellationToken ct = default)
            => throw new NotSupportedException();
        public Task<Result<ApplicationDetail>> UpdateAsync(Guid id, UpdateApplicationRequest request, CancellationToken ct = default)
            => throw new NotSupportedException();
        public Task<Result> DeleteAsync(Guid id, CancellationToken ct = default)
            => throw new NotSupportedException();
        public Task<ApplicationCredentials> ResolveCredentialsAsync(ApplicationEntity application, CancellationToken ct = default)
            => Task.FromResult(new ApplicationCredentials("ops.lead", "secret", null, null));
    }

    private sealed class RecordingQueue : IJobQueue
    {
        public List<(string Queue, string Type, object Payload)> Published { get; } = new();
        public bool Unreachable { get; set; }

        public Task<string> EnqueueAsync(string queue, string type, object payload, CancellationToken ct = default)
        {
            if (Unreachable) throw new InvalidOperationException("the queue is not reachable");
            Published.Add((queue, type, payload));
            return Task.FromResult($"msg-{Published.Count}");
        }

        public Task<IReadOnlyList<QueuedJob>> DequeueAsync(string queue, string consumerGroup,
            string consumer, int maxCount, TimeSpan blockFor, CancellationToken ct = default)
            => Task.FromResult<IReadOnlyList<QueuedJob>>(Array.Empty<QueuedJob>());
        public Task AcknowledgeAsync(string queue, string consumerGroup, string jobId, CancellationToken ct = default)
            => Task.CompletedTask;
        public Task<IReadOnlyList<QueuedJob>> ReclaimStaleAsync(string queue, string consumerGroup,
            string consumer, TimeSpan minIdle, int maxCount, CancellationToken ct = default)
            => Task.FromResult<IReadOnlyList<QueuedJob>>(Array.Empty<QueuedJob>());
        public Task<long> GetDepthAsync(string queue, CancellationToken ct = default) => Task.FromResult(0L);
        public Task<long> RemoveAsync(string queue, IReadOnlyCollection<string> jobIds, CancellationToken ct = default) => Task.FromResult(0L);
    }

    private sealed class TestTargetPolicy : ITargetPolicy
    {
        public HashSet<string> Forbidden { get; } = new(StringComparer.OrdinalIgnoreCase);
        public bool AllowPrivateNetworks => true;
        public bool IsAllowed(string url, IReadOnlyCollection<string> applicationAllowlist, out string reason)
        {
            var host = Uri.TryCreate(url, UriKind.Absolute, out var uri) ? uri.Host : url;
            if (Forbidden.Contains(host))
            {
                reason = $"{host} is not on the deployment's target list.";
                return false;
            }
            reason = string.Empty;
            return true;
        }
    }

    private sealed class RecordingAudit : IAuditLogger
    {
        public List<(AuditAction Action, string Summary)> Entries { get; } = new();
        public Task LogAsync(AuditAction action, string entityType, Guid? entityId, string summary,
            object? changes = null, bool succeeded = true, Guid? organizationId = null,
            Guid? projectId = null, Guid? userId = null, string? userEmail = null,
            CancellationToken ct = default)
        {
            Entries.Add((action, summary));
            return Task.CompletedTask;
        }
    }

    private sealed class Harness
    {
        public QaNxtDbContext Db { get; }
        public ApplicationEntity Application { get; }
        public RecordingQueue Queue { get; } = new();
        public TestTargetPolicy Policy { get; } = new();
        public RecordingAudit Audit { get; } = new();
        public DiscoveryService Service { get; }
        private readonly TestTenantContext _tenant;

        public Harness(int maxCrawlDepth = 3, int maxPages = 50, int maxActions = 400,
            int timeoutSeconds = 600)
        {
            _tenant = new TestTenantContext();
            var options = new DbContextOptionsBuilder<QaNxtDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString())
                .ConfigureWarnings(w => w.Ignore(
                    Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning))
                .Options;
            Db = new QaNxtDbContext(options, _tenant, new FixedClock());

            var project = new Project { OrganizationId = OrgId, Name = "Freight", Key = "FR" };
            Application = new ApplicationEntity
            {
                OrganizationId = OrgId, ProjectId = project.Id,
                Name = "Meridian Freight", BaseUrl = "https://freight.test",
                AllowedDomains = "freight.test,api.freight.test",
                MaxCrawlDepth = maxCrawlDepth, MaxPages = maxPages, MaxActions = maxActions,
                ExplorationTimeoutSeconds = timeoutSeconds
            };
            using (_tenant.EnterSystemContext("seed"))
            {
                Db.Projects.Add(project);
                Db.Applications.Add(Application);
                Db.SaveChanges();
            }

            Service = new DiscoveryService(Db, Queue, new TestCurrentUser(), new FixedClock(),
                new StubTokens(), new StubApplications(), Policy, new TestCorrelation(),
                Audit, new StubUrls(), NullLogger<DiscoveryService>.Instance);
        }

        public DiscoveryRun WithRun(DiscoveryStatus status, DateTimeOffset? createdAt = null,
            int timeoutSeconds = 600)
        {
            var run = new DiscoveryRun
            {
                OrganizationId = OrgId, ProjectId = Application.ProjectId,
                ApplicationId = Application.Id, Status = status,
                TimeoutSeconds = timeoutSeconds, MaxDepth = 3, MaxPages = 50, MaxActions = 400,
                Browser = BrowserType.Chromium, CreatedAt = createdAt ?? Now
            };
            using (_tenant.EnterSystemContext("seed"))
            {
                Db.DiscoveryRuns.Add(run);
                Db.SaveChanges();
            }
            return run;
        }

        public Task<Result<DiscoveryRunSummary>> Start(
            int? depth = null, int? pages = null, int? timeout = null, int? actions = null,
            BrowserType? browser = null)
            => Service.StartAsync(new StartDiscoveryRequest(
                Application.Id, browser, depth, pages, timeout, actions));
    }

    // ---- one crawl at a time -------------------------------------------------------

    [Theory]
    [InlineData(DiscoveryStatus.Queued)]
    [InlineData(DiscoveryStatus.Running)]
    public async Task A_second_crawl_of_the_same_application_is_refused(DiscoveryStatus status)
    {
        // Two crawls would double the load on somebody's application and race on the page rows
        // both are writing.
        var harness = new Harness();
        harness.WithRun(status);

        var started = await harness.Start();

        started.IsSuccess.Should().BeFalse();
        started.Error!.Code.Should().Be("discovery_in_progress");
        harness.Queue.Published.Should().BeEmpty();
    }

    [Fact]
    public async Task A_finished_crawl_does_not_block_the_next_one()
    {
        var harness = new Harness();
        harness.WithRun(DiscoveryStatus.Completed);
        harness.WithRun(DiscoveryStatus.Failed);

        (await harness.Start()).IsSuccess.Should().BeTrue();
    }

    [Fact]
    public async Task A_crawl_whose_worker_died_is_marked_failed_rather_than_blocking_forever()
    {
        // Past its own budget plus a margin, a run nobody has reported on is abandoned rather
        // than in progress. Without this a dead worker locks the application out permanently.
        var harness = new Harness();
        var abandoned = harness.WithRun(DiscoveryStatus.Running,
            createdAt: Now.AddHours(-2), timeoutSeconds: 600);

        var started = await harness.Start();

        started.IsSuccess.Should().BeTrue();
        var stale = harness.Db.DiscoveryRuns.AsNoTracking().First(r => r.Id == abandoned.Id);
        stale.Status.Should().Be(DiscoveryStatus.Failed);
        stale.ErrorMessage.Should().Contain("abandoned");
        stale.CompletedAt.Should().Be(Now);
    }

    [Fact]
    public async Task A_crawl_still_inside_its_budget_is_not_declared_abandoned()
    {
        // The margin matters in this direction too: declaring a live crawl dead would start a
        // second one against the same application, which is what the lock exists to prevent.
        var harness = new Harness();
        harness.WithRun(DiscoveryStatus.Running, createdAt: Now.AddMinutes(-1), timeoutSeconds: 600);

        var started = await harness.Start();

        started.IsSuccess.Should().BeFalse();
        started.Error!.Code.Should().Be("discovery_in_progress");
    }

    [Fact]
    public async Task A_crawl_of_a_different_application_does_not_block_this_one()
    {
        var harness = new Harness();
        var other = new DiscoveryRun
        {
            OrganizationId = OrgId, ProjectId = harness.Application.ProjectId,
            ApplicationId = Guid.NewGuid(), Status = DiscoveryStatus.Running,
            TimeoutSeconds = 600, Browser = BrowserType.Chromium, CreatedAt = Now
        };
        harness.Db.DiscoveryRuns.Add(other);
        harness.Db.SaveChanges();

        (await harness.Start()).IsSuccess.Should().BeTrue();
    }

    // ---- whose application it is ---------------------------------------------------

    [Fact]
    public async Task An_application_that_does_not_exist_starts_nothing()
    {
        var harness = new Harness();
        var started = await harness.Service.StartAsync(
            new StartDiscoveryRequest(Guid.NewGuid(), null, null, null, null));

        started.IsSuccess.Should().BeFalse();
        harness.Queue.Published.Should().BeEmpty();
        harness.Db.DiscoveryRuns.AsNoTracking().Should().BeEmpty();
    }

    [Fact]
    public async Task A_base_url_the_deployment_forbids_starts_nothing()
    {
        var harness = new Harness();
        harness.Policy.Forbidden.Add("freight.test");

        var started = await harness.Start();

        started.IsSuccess.Should().BeFalse();
        started.Error!.Message.Should().Contain("Discovery cannot start");
        started.Error.Message.Should().Contain("not on the deployment's target list");
        harness.Queue.Published.Should().BeEmpty();
        harness.Db.DiscoveryRuns.AsNoTracking().Should().BeEmpty();
    }

    // ---- the budget is frozen onto the run -----------------------------------------

    [Fact]
    public async Task The_applications_configured_budget_is_copied_onto_the_run()
    {
        // Read at run time instead, a later configuration change makes a historical crawl
        // unexplainable: the pages it visited no longer match the budget it reports.
        var harness = new Harness(maxCrawlDepth: 6, maxPages: 160, maxActions: 1500,
            timeoutSeconds: 900);

        await harness.Start();

        var run = harness.Db.DiscoveryRuns.AsNoTracking().Single();
        run.MaxDepth.Should().Be(6);
        run.MaxPages.Should().Be(160);
        run.MaxActions.Should().Be(1500);
        run.TimeoutSeconds.Should().Be(900);
    }

    [Fact]
    public async Task A_budget_given_on_the_request_overrides_the_applications_own()
    {
        var harness = new Harness(maxCrawlDepth: 3, maxPages: 50);

        await harness.Start(depth: 5, pages: 300, timeout: 1200, actions: 2000);

        var run = harness.Db.DiscoveryRuns.AsNoTracking().Single();
        run.MaxDepth.Should().Be(5);
        run.MaxPages.Should().Be(300);
        run.TimeoutSeconds.Should().Be(1200);
        run.MaxActions.Should().Be(2000);
    }

    [Fact]
    public async Task Editing_the_application_afterwards_does_not_change_what_a_finished_run_reports()
    {
        var harness = new Harness(maxPages: 50);
        await harness.Start();

        harness.Application.MaxPages = 1000;
        harness.Db.SaveChanges();

        harness.Db.DiscoveryRuns.AsNoTracking().Single().MaxPages.Should().Be(50);
    }

    [Theory]
    [InlineData(0, 1)]
    [InlineData(99, 10)]
    public async Task A_depth_outside_its_range_is_clamped_rather_than_refused(int asked, int expected)
    {
        var harness = new Harness();
        await harness.Start(depth: asked);

        harness.Db.DiscoveryRuns.AsNoTracking().Single().MaxDepth.Should().Be(expected);
    }

    [Theory]
    [InlineData(0, 1)]
    [InlineData(99_999, 1000)]
    public async Task A_page_budget_outside_its_range_is_clamped(int asked, int expected)
    {
        var harness = new Harness();
        await harness.Start(pages: asked);

        harness.Db.DiscoveryRuns.AsNoTracking().Single().MaxPages.Should().Be(expected);
    }

    [Theory]
    [InlineData(1, 30)]
    [InlineData(99_999, 7200)]
    public async Task A_timeout_outside_its_range_is_clamped(int asked, int expected)
    {
        var harness = new Harness();
        await harness.Start(timeout: asked);

        harness.Db.DiscoveryRuns.AsNoTracking().Single().TimeoutSeconds.Should().Be(expected);
    }

    [Theory]
    [InlineData(0, 1)]
    [InlineData(999_999, 100_000)]
    public async Task An_action_budget_outside_its_range_is_clamped(int asked, int expected)
    {
        var harness = new Harness();
        await harness.Start(actions: asked);

        harness.Db.DiscoveryRuns.AsNoTracking().Single().MaxActions.Should().Be(expected);
    }

    [Fact]
    public async Task Chromium_is_the_browser_unless_one_is_asked_for()
    {
        var harness = new Harness();
        await harness.Start();
        harness.Db.DiscoveryRuns.AsNoTracking().Single().Browser.Should().Be(BrowserType.Chromium);

        var other = new Harness();
        await other.Start(browser: BrowserType.Firefox);
        other.Db.DiscoveryRuns.AsNoTracking().Single().Browser.Should().Be(BrowserType.Firefox);
    }

    // ---- a run nobody will pick up says so -----------------------------------------

    [Fact]
    public async Task An_unreachable_queue_fails_the_run_rather_than_leaving_it_queued()
    {
        // Left Queued, it looks exactly like a worker that never picked it up, so somebody
        // waits for a result that is never coming.
        var harness = new Harness();
        harness.Queue.Unreachable = true;

        var started = await harness.Start();

        started.IsSuccess.Should().BeFalse();
        started.Error!.Code.Should().Be("queue_unavailable");
        var run = harness.Db.DiscoveryRuns.AsNoTracking().Single();
        run.Status.Should().Be(DiscoveryStatus.Failed);
        run.ErrorMessage.Should().Contain("could not be queued");
        run.CompletedAt.Should().Be(Now);
    }

    [Fact]
    public async Task A_failed_queueing_does_not_block_the_next_attempt()
    {
        var harness = new Harness();
        harness.Queue.Unreachable = true;
        await harness.Start();

        harness.Queue.Unreachable = false;
        (await harness.Start()).IsSuccess.Should().BeTrue();
    }

    // ---- what the worker is handed --------------------------------------------------

    [Fact]
    public async Task The_job_goes_on_the_discovery_queue_and_carries_the_allowlist()
    {
        var harness = new Harness();
        await harness.Start();

        harness.Queue.Published.Should().ContainSingle();
        var (queue, type, payload) = harness.Queue.Published[0];
        queue.Should().Be(QueueNames.Discovery);
        type.Should().Be("discovery");

        var json = System.Text.Json.JsonSerializer.Serialize(payload);
        json.Should().Contain("freight.test");
        json.Should().Contain("api.freight.test");
    }

    [Fact]
    public async Task The_base_urls_own_host_is_in_the_allowlist_the_worker_receives()
    {
        // Even when the owner listed nothing, the worker has to be allowed to reach the
        // application it was pointed at.
        var harness = new Harness();
        harness.Application.AllowedDomains = string.Empty;
        harness.Db.SaveChanges();

        await harness.Start();

        System.Text.Json.JsonSerializer.Serialize(harness.Queue.Published[0].Payload)
            .Should().Contain("freight.test");
    }

    [Fact]
    public async Task The_run_is_queued_and_attributed_to_whoever_asked()
    {
        var harness = new Harness();
        var started = await harness.Start();

        var run = harness.Db.DiscoveryRuns.AsNoTracking().Single();
        run.Status.Should().Be(DiscoveryStatus.Queued);
        run.CreatedByUserId.Should().Be(UserId);
        run.CreatedAt.Should().Be(Now);
        started.Value!.Status.Should().Be(DiscoveryStatus.Queued);
        started.Value.ApplicationName.Should().Be("Meridian Freight");
    }

    [Fact]
    public async Task Starting_a_crawl_leaves_a_trail_naming_the_application_and_its_address()
    {
        // Pointing a crawler at a system is a thing somebody has to be accountable for.
        var harness = new Harness();
        await harness.Start();

        harness.Audit.Entries.Should().ContainSingle(e => e.Action == AuditAction.DiscoveryStarted)
            .Which.Summary.Should().Contain("Meridian Freight").And.Contain("https://freight.test");
    }

    [Fact]
    public async Task A_refused_start_leaves_no_trail_of_a_crawl_that_never_happened()
    {
        var harness = new Harness();
        harness.Policy.Forbidden.Add("freight.test");

        await harness.Start();

        harness.Audit.Entries.Should().NotContain(e => e.Action == AuditAction.DiscoveryStarted);
    }

    // ---- reading runs back ----------------------------------------------------------

    [Fact]
    public async Task Runs_are_listed_newest_first_and_the_limit_is_honoured()
    {
        var harness = new Harness();
        harness.WithRun(DiscoveryStatus.Completed, createdAt: Now.AddHours(-3));
        harness.WithRun(DiscoveryStatus.Completed, createdAt: Now.AddHours(-1));
        harness.WithRun(DiscoveryStatus.Completed, createdAt: Now.AddHours(-2));

        var all = await harness.Service.ListAsync(harness.Application.Id, 10);
        all.Should().HaveCount(3);
        all.Should().BeInDescendingOrder(r => r.CreatedAt);
        (await harness.Service.ListAsync(harness.Application.Id, 2)).Should().HaveCount(2);
    }

    [Fact]
    public async Task Runs_filter_by_application_and_by_project()
    {
        var harness = new Harness();
        harness.WithRun(DiscoveryStatus.Completed);

        (await harness.Service.ListAsync(harness.Application.Id, 10)).Should().ContainSingle();
        (await harness.Service.ListAsync(Guid.NewGuid(), 10)).Should().BeEmpty();
        (await harness.Service.ListAsync(null, 10, default, harness.Application.ProjectId))
            .Should().ContainSingle();
    }

    [Fact]
    public async Task A_run_that_does_not_exist_is_not_found()
    {
        var harness = new Harness();
        (await harness.Service.GetAsync(Guid.NewGuid())).IsSuccess.Should().BeFalse();
    }

    [Fact]
    public async Task A_run_can_be_read_back_by_its_own_id()
    {
        var harness = new Harness();
        var started = await harness.Start();

        var detail = await harness.Service.GetAsync(started.Value!.Id);

        detail.IsSuccess.Should().BeTrue();
    }
}
