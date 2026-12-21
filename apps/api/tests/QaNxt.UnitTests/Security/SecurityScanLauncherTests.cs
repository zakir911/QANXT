using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Discovery;
using QaNxt.Application.Security;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Projects;
using QaNxt.Domain.Security;
using QaNxt.Infrastructure.Persistence;
using Xunit;
using ApplicationEntity = QaNxt.Domain.Applications.Application;
using EnvironmentEntity = QaNxt.Domain.Projects.Environment;

namespace QaNxt.UnitTests.Security;

/// <summary>
/// Starting a security scan: what has to be true before anything is queued.
/// </summary>
/// <remarks>
/// Every decision about what is permitted happens here, before a job exists. The worker receives
/// a scope it cannot widen, a target list it did not choose and a check list the control plane
/// selected — because a worker that looked up its own scope could be pointed at a different one
/// by whoever enqueued the job.
///
/// So the tests are mostly refusals, and each asserts two things: the request failed, and
/// nothing was written or queued. A refusal that still enqueues a job is not a refusal; a
/// refusal that leaves a Queued scan row behind is a scan that reports as running forever.
///
/// The one non-refusal worth as much: a scan with no targets would issue no requests and still
/// be recorded as a scan, which reads to anybody looking at the console as a clean result. That
/// is the shape of dishonesty this whole file exists to prevent.
/// </remarks>
public class SecurityScanLauncherTests
{
    private static readonly Guid OrgId = Guid.Parse("99999999-9999-9999-9999-999999999999");
    private static readonly Guid UserId = Guid.Parse("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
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
        public Guid? UserId { get; init; } = SecurityScanLauncherTests.UserId;
        public Guid? OrganizationId => OrgId;
        public string? Email => "tester@qanxt.test";
        public bool IsAuthenticated => UserId is not null;
        public IReadOnlySet<string> Permissions { get; init; } = new HashSet<string>();
        public bool HasPermission(string permission) => Permissions.Contains(permission);
        public string? CorrelationId => null;
    }

    private sealed class RecordingQueue : IJobQueue
    {
        public List<(string Queue, string Type, object Payload)> Published { get; } = new();

        public Task<string> EnqueueAsync(string queue, string type, object payload, CancellationToken ct = default)
        {
            Published.Add((queue, type, payload));
            return Task.FromResult($"msg-{Published.Count}");
        }

        public Task<IReadOnlyList<QaNxt.Application.Abstractions.QueuedJob>> DequeueAsync(
            string queue, string consumerGroup, string consumer, int maxCount, TimeSpan blockFor,
            CancellationToken ct = default)
            => Task.FromResult<IReadOnlyList<QaNxt.Application.Abstractions.QueuedJob>>(Array.Empty<QaNxt.Application.Abstractions.QueuedJob>());

        public Task AcknowledgeAsync(string queue, string consumerGroup, string jobId, CancellationToken ct = default)
            => Task.CompletedTask;

        public Task<IReadOnlyList<QaNxt.Application.Abstractions.QueuedJob>> ReclaimStaleAsync(
            string queue, string consumerGroup, string consumer, TimeSpan minIdle, int maxCount,
            CancellationToken ct = default)
            => Task.FromResult<IReadOnlyList<QaNxt.Application.Abstractions.QueuedJob>>(Array.Empty<QaNxt.Application.Abstractions.QueuedJob>());

        public Task<long> GetDepthAsync(string queue, CancellationToken ct = default) => Task.FromResult(0L);
        public Task<long> RemoveAsync(string queue, IReadOnlyCollection<string> jobIds, CancellationToken ct = default) => Task.FromResult(0L);
    }

    private sealed class StubTokens : ITokenService
    {
        public List<(Guid OrganizationId, Guid JobId, string Scope, TimeSpan Lifetime)> Issued { get; } = new();
        public IssuedTokens Issue(QaNxt.Domain.Identity.User user, IReadOnlyCollection<string> permissions,
            IReadOnlyCollection<string> roles) => throw new NotSupportedException();
        public string HashRefreshToken(string refreshToken) => refreshToken;
        public string IssueWorkerToken(Guid organizationId, Guid jobId, string scope, TimeSpan lifetime)
        {
            Issued.Add((organizationId, jobId, scope, lifetime));
            return "worker-token";
        }
    }

    private sealed class StubSurface : ISecuritySurfaceService
    {
        public SecurityAttackSurface? Answer { get; set; }
        public Error? Problem { get; set; }

        public Task<Result<SecurityAttackSurface>> ForApplicationAsync(Guid applicationId, CancellationToken ct = default)
            => Task.FromResult(Problem is not null
                ? Result<SecurityAttackSurface>.Failure(Problem)
                : Result<SecurityAttackSurface>.Success(Answer!));
    }

    private sealed class StubUrls : IPlatformUrls
    {
        public string ApiBaseUrl => "http://api.internal:5080";
        public string ConsoleBaseUrl => "http://console.internal:3000";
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

    private static SecuritySurfaceItem Item(string identifier = "/orders/sales/new") => new(
        SecuritySurfaceKind.Endpoint, Guid.NewGuid(), identifier, "POST",
        RequiresAuthentication: true, ChangesState: true, AcceptsInput: true,
        AcceptsFileUpload: false, CarriesObjectIdentifier: false, CarriesUrlParameter: false,
        Parameters: new[] { "customerId" },
        RelevantChecks: new[] { "request.csrf" },
        Why: "A form that changes state.");

    private static SecurityAttackSurface Surface(
        int items = 1, string[]? implied = null, string[]? caveats = null) => new(
        Guid.NewGuid(),
        Enumerable.Range(0, items).Select(i => Item($"/orders/sales/new/{i}")).ToList(),
        PagesInGraph: 10, EndpointsInGraph: 4, GraphLastSeenAt: Now.AddHours(-1),
        Caveats: caveats ?? new[] { "The adjustment page was not reached." },
        ChecksImplied: implied ?? new[] { "request.csrf", "authz.readonly", "passive.headers" },
        Summary: "1 target.");

    private sealed class Harness
    {
        public QaNxtDbContext Db { get; }
        public ApplicationEntity Application { get; }
        public SecurityScope? Scope { get; private set; }
        public RecordingQueue Queue { get; } = new();
        public StubTokens Tokens { get; } = new();
        public StubSurface Surface { get; } = new();
        public RecordingAudit Audit { get; } = new();
        public SecurityScanLauncher Launcher { get; }
        private readonly TestTenantContext _tenant;

        public Harness(string[]? permissions = null, Guid? organizationId = null)
        {
            _tenant = new TestTenantContext();
            var options = new DbContextOptionsBuilder<QaNxtDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString())
                .ConfigureWarnings(w => w.Ignore(
                    Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning))
                .Options;
            Db = new QaNxtDbContext(options, _tenant, new FixedClock());

            var project = new Project { OrganizationId = organizationId ?? OrgId, Name = "Freight", Key = "FR" };
            Application = new ApplicationEntity
            {
                OrganizationId = organizationId ?? OrgId, ProjectId = project.Id,
                Name = "Meridian Freight", BaseUrl = "https://freight.test"
            };
            using (_tenant.EnterSystemContext("seed"))
            {
                Db.Projects.Add(project);
                Db.Applications.Add(Application);
                Db.SaveChanges();
            }

            Surface.Answer = SecurityScanLauncherTests.Surface();

            Launcher = new SecurityScanLauncher(
                Db, Surface, Queue, Tokens,
                new TestCurrentUser { Permissions = new HashSet<string>(permissions ?? Array.Empty<string>()) },
                Audit, new FixedClock(), NullLogger<SecurityScanLauncher>.Instance, new StubUrls());
        }

        public Harness WithScope(bool enabled = true, string? note = "Signed off by the CTO on 2026-11-01.",
            bool destructive = false, Guid? environmentId = null)
        {
            Scope = new SecurityScope
            {
                OrganizationId = Application.OrganizationId, ApplicationId = Application.Id,
                Enabled = enabled, AuthorizationNote = note,
                AllowDestructiveTesting = destructive, AllowActiveTesting = true,
                EnvironmentId = environmentId,
                MaxScanDurationMinutes = 30
            };
            using (_tenant.EnterSystemContext("seed"))
            {
                Db.SecurityScopes.Add(Scope);
                Db.SaveChanges();
            }
            return this;
        }

        public Guid WithEnvironment(EnvironmentKind kind)
        {
            var environment = new EnvironmentEntity
            {
                OrganizationId = Application.OrganizationId, ProjectId = Application.ProjectId,
                Name = kind.ToString(), Key = kind.ToString().ToLowerInvariant(),
                BaseUrl = "https://freight.test", Kind = kind
            };
            using (_tenant.EnterSystemContext("seed"))
            {
                Db.Environments.Add(environment);
                Db.SaveChanges();
            }
            return environment.Id;
        }

        public Task<Result<StartedSecurityScan>> Start(
            IReadOnlyList<string>? checks = null, SecurityScanTrigger? trigger = null,
            string? buildRef = null)
            => Launcher.StartAsync(new StartSecurityScanRequest(
                Application.Id, SecurityProfile.Standard, checks, null, trigger, buildRef));

        public int ScanCount() => Db.SecurityScans.AsNoTracking().Count();
    }

    // ---- nothing is queued unless everything is in order ----------------------------

    [Fact]
    public async Task An_application_that_does_not_exist_starts_nothing()
    {
        var harness = new Harness();
        var started = await harness.Launcher.StartAsync(new StartSecurityScanRequest(Guid.NewGuid()));

        started.IsSuccess.Should().BeFalse();
        harness.Queue.Published.Should().BeEmpty();
        harness.ScanCount().Should().Be(0);
    }

    [Fact]
    public async Task Without_a_security_scope_at_all_no_scan_can_be_started()
    {
        var harness = new Harness();
        var started = await harness.Start();

        started.IsSuccess.Should().BeFalse();
        started.Error!.Message.Should().Contain("no enabled security scope");
        started.Error.Message.Should().Contain("security:authorize");
        harness.Queue.Published.Should().BeEmpty();
        harness.ScanCount().Should().Be(0);
    }

    [Fact]
    public async Task A_scope_that_exists_but_is_switched_off_is_refused()
    {
        var harness = new Harness().WithScope(enabled: false);
        var started = await harness.Start();

        started.IsSuccess.Should().BeFalse();
        harness.Queue.Published.Should().BeEmpty();
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    public async Task A_scope_carrying_no_written_authorization_is_refused(string? note)
    {
        // Somebody has to have said, in writing, that this application may be tested. An
        // enabled scope with a blank note is a checkbox nobody signed.
        var harness = new Harness().WithScope(note: note);
        var started = await harness.Start();

        started.IsSuccess.Should().BeFalse();
        started.Error!.Message.Should().Contain("written authorization");
        harness.Queue.Published.Should().BeEmpty();
    }

    [Fact]
    public async Task A_scope_permitting_destructive_testing_needs_the_permission_as_well()
    {
        // Both are required and neither grants the other: the scope says the application may
        // be tested that way, the permission says this person may do it.
        var harness = new Harness().WithScope(destructive: true);
        var started = await harness.Start();

        started.IsSuccess.Should().BeFalse();
        started.Error!.Message.Should().Contain("security:scan:destructive");
        started.Error.Message.Should().Contain("neither grants the other");
        harness.Queue.Published.Should().BeEmpty();
        harness.ScanCount().Should().Be(0);
    }

    [Fact]
    public async Task With_the_destructive_permission_held_a_destructive_scope_starts()
    {
        var harness = new Harness(permissions: new[] { Permissions.SecurityScanDestructive })
            .WithScope(destructive: true);

        (await harness.Start()).IsSuccess.Should().BeTrue();
    }

    [Fact]
    public async Task Scanning_production_needs_the_production_permission()
    {
        var harness = new Harness();
        var environmentId = harness.WithEnvironment(EnvironmentKind.Production);
        harness.WithScope(environmentId: environmentId);

        var started = await harness.Start();

        started.IsSuccess.Should().BeFalse();
        started.Error!.Message.Should().Contain("security:production");
        started.Error.Message.Should().Contain("off by default");
        harness.Queue.Published.Should().BeEmpty();
        harness.ScanCount().Should().Be(0);
    }

    [Fact]
    public async Task A_non_production_environment_needs_no_such_permission()
    {
        var harness = new Harness();
        var environmentId = harness.WithEnvironment(EnvironmentKind.Staging);
        harness.WithScope(environmentId: environmentId);

        (await harness.Start()).IsSuccess.Should().BeTrue();
    }

    [Fact]
    public async Task With_the_production_permission_held_a_production_scan_starts()
    {
        var harness = new Harness(permissions: new[] { Permissions.SecurityProduction });
        var environmentId = harness.WithEnvironment(EnvironmentKind.Production);
        harness.WithScope(environmentId: environmentId);

        (await harness.Start()).IsSuccess.Should().BeTrue();
    }

    // ---- a scan with nothing to scan is worse than no scan --------------------------

    [Fact]
    public async Task An_undiscovered_application_is_refused_rather_than_scanned_empty()
    {
        // The whole point. A scan with no targets issues no requests, completes, and is
        // recorded as a scan — which reads in the console as a clean result.
        var harness = new Harness().WithScope();
        harness.Surface.Answer = Surface(items: 0);

        var started = await harness.Start();

        started.IsSuccess.Should().BeFalse();
        started.Error!.Message.Should().Contain("Run discovery first");
        started.Error.Message.Should().Contain("reads as a clean result");
        harness.Queue.Published.Should().BeEmpty();
        harness.ScanCount().Should().Be(0);
    }

    [Fact]
    public async Task A_surface_implying_no_checks_is_refused_too()
    {
        var harness = new Harness().WithScope();
        harness.Surface.Answer = Surface(items: 3, implied: Array.Empty<string>());

        (await harness.Start()).IsSuccess.Should().BeFalse();
        harness.Queue.Published.Should().BeEmpty();
    }

    [Fact]
    public async Task A_surface_that_could_not_be_built_fails_with_its_own_reason()
    {
        var harness = new Harness().WithScope();
        harness.Surface.Problem = Error.NotFound("The knowledge graph");

        var started = await harness.Start();

        started.IsSuccess.Should().BeFalse();
        started.Error!.Message.Should().Contain("knowledge graph");
        harness.Queue.Published.Should().BeEmpty();
    }

    [Fact]
    public async Task Asking_only_for_checks_nothing_implies_is_refused_and_lists_what_does_apply()
    {
        // Running nothing and calling it a scan is the failure mode; the message has to say
        // what would have been possible so the caller can correct the request.
        var harness = new Harness().WithScope();
        var started = await harness.Start(checks: new[] { "injection.sqli", "nonexistent.check" });

        started.IsSuccess.Should().BeFalse();
        started.Error!.Message.Should().Contain("would run nothing");
        started.Error.Message.Should().Contain("request.csrf");
        harness.Queue.Published.Should().BeEmpty();
    }

    [Fact]
    public async Task A_narrowed_request_runs_only_what_was_asked_for_and_still_reports_the_whole_implied_set()
    {
        // Otherwise the gate reads the narrowed list as the coverage that was available, and a
        // scan of one check out of three looks complete.
        var harness = new Harness().WithScope();
        var started = await harness.Start(checks: new[] { "request.csrf", "injection.sqli" });

        started.IsSuccess.Should().BeTrue();
        started.Value!.ChecksToRun.Should().Be(1);
        started.Value.ChecksConfigured.Should().Be(3);
    }

    [Fact]
    public async Task Asking_for_nothing_in_particular_runs_everything_the_surface_implies()
    {
        var harness = new Harness().WithScope();
        var started = await harness.Start();

        started.Value!.ChecksToRun.Should().Be(3);
        started.Value.ChecksConfigured.Should().Be(3);
    }

    // ---- what the scan row records --------------------------------------------------

    [Fact]
    public async Task The_organization_comes_from_the_application_and_not_from_ambient_context()
    {
        // A scheduled scan runs in a cross-tenant sweep where the context's tenant enforcement
        // deliberately stands back, so there is no ambient organization to inherit. Left to it,
        // the scan was written with an empty organization: belonging to nobody, invisible to the
        // tenant whose application it scanned, and visible to any query that runs without a
        // filter.
        var tenant = new TestTenantContext();
        var options = new DbContextOptionsBuilder<QaNxtDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .ConfigureWarnings(w => w.Ignore(
                Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning))
            .Options;
        var db = new QaNxtDbContext(options, tenant, new FixedClock());

        var otherOrg = Guid.Parse("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb");
        var project = new Project { OrganizationId = otherOrg, Name = "Another tenant", Key = "AT" };
        var application = new ApplicationEntity
        {
            OrganizationId = otherOrg, ProjectId = project.Id,
            Name = "Somebody else's application", BaseUrl = "https://other.test"
        };
        using (tenant.EnterSystemContext("seed"))
        {
            db.Projects.Add(project);
            db.Applications.Add(application);
            db.SecurityScopes.Add(new SecurityScope
            {
                OrganizationId = otherOrg, ApplicationId = application.Id, Enabled = true,
                AuthorizationNote = "Signed off.", MaxScanDurationMinutes = 30
            });
            db.SaveChanges();
        }

        var launcher = new SecurityScanLauncher(
            db, new StubSurface { Answer = Surface() }, new RecordingQueue(), new StubTokens(),
            new TestCurrentUser { UserId = null }, new RecordingAudit(), new FixedClock(),
            NullLogger<SecurityScanLauncher>.Instance, new StubUrls());

        // In the sweep's own context, which is where the bug lived.
        Result<StartedSecurityScan> started;
        using (tenant.EnterSystemContext("scheduled sweep"))
        {
            started = await launcher.StartAsync(new StartSecurityScanRequest(application.Id));
        }

        started.IsSuccess.Should().BeTrue();

        // Read as that tenant would. The scan is invisible from this test's own context, which
        // is the tenant filter doing its job and the clearest proof the row is stamped: a scan
        // written with an empty organization would be invisible to everybody and visible to any
        // query that forgets to filter.
        db.SecurityScans.AsNoTracking().Should().BeEmpty("it belongs to another tenant");

        using (tenant.EnterSystemContext("read back"))
        {
            var scan = db.SecurityScans.AsNoTracking().Single();
            scan.OrganizationId.Should().Be(otherOrg);
            scan.OrganizationId.Should().NotBe(Guid.Empty);
        }
    }

    [Fact]
    public async Task The_scan_is_queued_and_its_reference_carries_the_date()
    {
        var harness = new Harness().WithScope();
        var started = await harness.Start();

        var scan = harness.Db.SecurityScans.AsNoTracking().Single();
        scan.Status.Should().Be(SecurityScanStatus.Queued);
        scan.Reference.Should().StartWith("SCAN-20261130-");
        started.Value!.Reference.Should().Be(scan.Reference);
        harness.Queue.Published.Should().ContainSingle();
    }

    [Fact]
    public async Task The_authorization_is_copied_onto_the_scan_so_a_later_reader_sees_what_was_signed()
    {
        var harness = new Harness().WithScope(note: "Signed off by the CTO on 2026-11-01.");
        await harness.Start();

        harness.Db.SecurityScans.AsNoTracking().Single()
            .AuthorizationNote.Should().Be("Signed off by the CTO on 2026-11-01.");
    }

    [Fact]
    public async Task The_scope_is_snapshotted_as_authorized_now_rather_than_read_again_later()
    {
        // A gate evaluated next week has to read what this scan was permitted, not what the
        // scope happens to say by then.
        var harness = new Harness().WithScope();
        await harness.Start();

        var snapshot = harness.Db.SecurityScans.AsNoTracking().Single().ScopeSnapshotJson;
        snapshot.Should().Contain("authorizationNote").And.Contain("Signed off by the CTO");
        snapshot.Should().Contain("checksConfigured");
        // The caveats travel too: what the scan could not reach is part of what it means.
        snapshot.Should().Contain("adjustment page was not reached");
    }

    [Fact]
    public async Task The_snapshot_is_written_in_one_casing_throughout()
    {
        // It used to come out in two at once: the scope's own properties as PascalCase and the
        // fields added beside them camelCase. Nothing read it, which is the only reason that was
        // harmless — the first reader would have had to know both.
        var harness = new Harness().WithScope();
        await harness.Start();

        var snapshot = harness.Db.SecurityScans.AsNoTracking().Single().ScopeSnapshotJson;
        snapshot.Should().Contain("\"allowedDomains\"").And.NotContain("\"AllowedDomains\"");
        snapshot.Should().Contain("\"maxRequestsPerSecond\"").And.NotContain("\"MaxRequestsPerSecond\"");
        snapshot.Should().Contain("\"authorizedByUserId\"");
    }

    [Fact]
    public async Task A_null_in_the_snapshot_stays_visible_rather_than_being_dropped()
    {
        // "The scope named no environment" has to stay distinguishable from "this version did
        // not record one". A null that disappears is a fact that disappears, which is why the
        // snapshot is not written with the platform's usual options.
        var harness = new Harness().WithScope(environmentId: null);
        await harness.Start();

        var snapshot = harness.Db.SecurityScans.AsNoTracking().Single().ScopeSnapshotJson;
        snapshot.Should().Contain("\"environmentId\":null");
        snapshot.Should().Contain("\"authorizedAt\":null");
    }

    [Fact]
    public async Task The_snapshot_records_the_full_implied_set_even_when_fewer_checks_run()
    {
        var harness = new Harness().WithScope();
        await harness.Start(checks: new[] { "request.csrf" });

        var snapshot = harness.Db.SecurityScans.AsNoTracking().Single().ScopeSnapshotJson;
        snapshot.Should().Contain("authz.readonly");
        snapshot.Should().Contain("passive.headers");
    }

    [Fact]
    public async Task A_person_who_asked_is_named_on_the_scan()
    {
        var harness = new Harness().WithScope();
        await harness.Start();

        harness.Db.SecurityScans.AsNoTracking().Single().CreatedByUserId.Should().Be(UserId);
    }

    [Fact]
    public async Task A_scheduled_scan_names_whoever_set_the_schedule_up_rather_than_nobody()
    {
        // Attribution, not authority. A scan with no user otherwise loses the answer to "who
        // is accountable for this having run" entirely.
        var configuredBy = Guid.Parse("cccccccc-cccc-cccc-cccc-cccccccccccc");
        var tenant = new TestTenantContext();
        var options = new DbContextOptionsBuilder<QaNxtDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .ConfigureWarnings(w => w.Ignore(
                Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning))
            .Options;
        var db = new QaNxtDbContext(options, tenant, new FixedClock());
        var project = new Project { OrganizationId = OrgId, Name = "Freight", Key = "FR" };
        var application = new ApplicationEntity
        {
            OrganizationId = OrgId, ProjectId = project.Id,
            Name = "Meridian Freight", BaseUrl = "https://freight.test"
        };
        using (tenant.EnterSystemContext("seed"))
        {
            db.Projects.Add(project);
            db.Applications.Add(application);
            db.SecurityScopes.Add(new SecurityScope
            {
                OrganizationId = OrgId, ApplicationId = application.Id, Enabled = true,
                AuthorizationNote = "Signed off.", MaxScanDurationMinutes = 30
            });
            db.SaveChanges();
        }

        var surface = new StubSurface { Answer = Surface() };
        var launcher = new SecurityScanLauncher(
            db, surface, new RecordingQueue(), new StubTokens(),
            // No user at all, which is what a schedule's sweep looks like.
            new TestCurrentUser { UserId = null },
            new RecordingAudit(), new FixedClock(),
            NullLogger<SecurityScanLauncher>.Instance, new StubUrls());

        var started = await launcher.StartAsync(new StartSecurityScanRequest(
            application.Id, SecurityProfile.Standard, null, null,
            new SecurityScanTrigger(Guid.NewGuid(), "Nightly sweep", configuredBy)));

        started.IsSuccess.Should().BeTrue();
        db.SecurityScans.AsNoTracking().Single().CreatedByUserId.Should().Be(configuredBy);
    }

    [Fact]
    public async Task A_build_reference_is_recorded_so_a_release_assessment_need_not_guess_from_timestamps()
    {
        var harness = new Harness().WithScope();
        await harness.Start(buildRef: "  v2026.11.30-rc1  ");

        harness.Db.SecurityScans.AsNoTracking().Single()
            .ApplicationBuildRef.Should().Be("v2026.11.30-rc1");
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    public async Task A_blank_build_reference_is_stored_as_none_rather_than_as_empty_text(string? given)
    {
        var harness = new Harness().WithScope();
        await harness.Start(buildRef: given);

        harness.Db.SecurityScans.AsNoTracking().Single().ApplicationBuildRef.Should().BeNull();
    }

    // ---- what the worker is handed --------------------------------------------------

    [Fact]
    public async Task The_worker_is_given_a_token_scoped_to_this_scan_and_outliving_the_scan_budget()
    {
        var harness = new Harness().WithScope();
        await harness.Start();

        var scan = harness.Db.SecurityScans.AsNoTracking().Single();
        harness.Tokens.Issued.Should().ContainSingle();
        var issued = harness.Tokens.Issued[0];
        issued.JobId.Should().Be(scan.Id);
        issued.Scope.Should().Be("security");
        issued.OrganizationId.Should().Be(harness.Application.OrganizationId);
        // Twice the scan's own budget, so the token cannot expire mid-run.
        issued.Lifetime.Should().BeGreaterThanOrEqualTo(TimeSpan.FromMinutes(60));
    }

    [Fact]
    public async Task A_very_short_scan_budget_still_gets_a_token_that_lasts_half_an_hour()
    {
        var harness = new Harness();
        harness.WithScope();
        harness.Scope!.MaxScanDurationMinutes = 1;
        harness.Db.SaveChanges();

        await harness.Start();

        harness.Tokens.Issued[0].Lifetime.Should().Be(TimeSpan.FromMinutes(30));
    }

    [Fact]
    public async Task The_job_carries_the_scope_the_worker_may_not_widen()
    {
        var harness = new Harness().WithScope();
        await harness.Start();

        var payload = System.Text.Json.JsonSerializer.Serialize(harness.Queue.Published[0].Payload);
        payload.Should().Contain("authorizationNote");
        payload.Should().Contain("maxRequestsPerSecond");
        payload.Should().Contain("allowDestructiveTesting");
        payload.Should().Contain("targets");
    }

    [Fact]
    public async Task The_job_reports_the_target_count_the_caller_was_told_about()
    {
        var harness = new Harness().WithScope();
        harness.Surface.Answer = Surface(items: 4);

        var started = await harness.Start();

        started.Value!.Targets.Should().Be(4);
    }

    [Fact]
    public async Task Starting_a_scan_leaves_a_trail()
    {
        var harness = new Harness().WithScope();
        await harness.Start();

        harness.Audit.Entries.Should().NotBeEmpty();
    }
}
