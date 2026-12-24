using System.Text.RegularExpressions;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Testing;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Identity;
using QaNxt.Domain.Projects;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>UAT-011, UAT-013: a release sign-off is a named person's decision on one build, and the
/// tool cannot make it.</summary>
public class ReleaseSignOffTests
{
    private static readonly Guid OrgId = Guid.Parse("71717171-7171-7171-7171-717171717171");
    private static readonly DateTimeOffset Noon = new(2026, 12, 24, 12, 0, 0, TimeSpan.Zero);

    private sealed class Tenant : ITenantContext
    {
        private int _depth;
        public Guid? OrganizationId { get; private set; } = OrgId;
        public bool IsSystemContext => _depth > 0;
        public void SetOrganization(Guid organizationId) => OrganizationId = organizationId;
        public IDisposable EnterSystemContext(string reason) { _depth++; return new Scope(() => _depth--); }
        private sealed class Scope(Action onDispose) : IDisposable { public void Dispose() => onDispose(); }
    }
    private sealed class Clock : IClock { public DateTimeOffset UtcNow => Noon; }
    private sealed class Person(Guid? id) : ICurrentUser
    {
        public Guid? UserId => id;
        public Guid? OrganizationId => OrgId;
        public string? Email => "lead@qanxt.test";
        public bool IsAuthenticated => id is not null;
        public IReadOnlySet<string> Permissions => new HashSet<string>();
        public bool HasPermission(string permission) => true;
        public string? CorrelationId => null;
    }
    private sealed class Audit : IAuditLogger
    {
        public List<(AuditAction Action, string Summary)> Lines { get; } = new();
        public Task LogAsync(AuditAction action, string entityType, Guid? entityId, string summary,
            object? changes = null, bool succeeded = true, Guid? organizationId = null,
            Guid? projectId = null, Guid? userId = null, string? userEmail = null, CancellationToken ct = default)
        { Lines.Add((action, summary)); return Task.CompletedTask; }
    }

    private sealed class Harness
    {
        public QaNxtDbContext Db { get; }
        public Audit Trail { get; } = new();
        public Guid ProjectId { get; }
        public User Lead { get; }
        public HumanVerificationService As(Guid? user) => new(Db, new Person(user), new Clock(), Trail, null!);

        public Harness(params TestRun[] runs)
        {
            var tenant = new Tenant();
            Db = new QaNxtDbContext(new DbContextOptionsBuilder<QaNxtDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString())
                .ConfigureWarnings(w => w.Ignore(Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning))
                .Options, tenant, new Clock());
            var project = new Project { OrganizationId = OrgId, Name = "Shop", Key = "SH" };
            ProjectId = project.Id;
            Lead = new User { OrganizationId = OrgId, Email = "lead@qanxt.test", NormalizedEmail = "LEAD@QANXT.TEST", DisplayName = "Asha Rao" };
            using (tenant.EnterSystemContext("seed"))
            {
                Db.Projects.Add(project); Db.Users.Add(Lead);
                foreach (var r in runs) { r.OrganizationId = OrgId; r.ProjectId = project.Id; Db.TestRuns.Add(r); }
                Db.SaveChanges();
            }
        }
    }

    private static TestRun Run(string build, ExecutionStatus status, int failed, int hoursAgo = 1, bool finished = true) => new()
    {
        Name = $"run {build}", ApplicationBuildRef = build, Status = status, PassedCount = 10 - failed, FailedCount = failed,
        TotalCount = 10, CompletedAt = finished ? Noon.AddHours(-hoursAgo) : null
    };

    [Fact]
    public async Task A_named_person_approving_a_clean_build_is_recorded_with_name_date_build_and_run()
    {
        var clean = Run("1.4.0", ExecutionStatus.Passed, 0);
        var h = new Harness(clean, Run("1.3.9", ExecutionStatus.Failed, 2, hoursAgo: 0));
        var result = await h.As(h.Lead.Id).SignOffReleaseAsync(new(h.ProjectId, " 1.4.0 ", true, null));
        result.IsSuccess.Should().BeTrue();
        result.Value!.Should().BeEquivalentTo(new
        {
            Build = "1.4.0", Decision = "Approved", SignedByUserId = h.Lead.Id, SignedBy = "Asha Rao", SignedAt = Noon, TestRunId = (Guid?)clean.Id
        }, "the run for that build is the one it rests on, not the latest run of any build");
        result.Value.RunSummary.Should().Be("Run \"run 1.4.0\" finished Passed: 10 passed, 0 failed, 0 blocked, 0 skipped of 10.");
        h.Trail.Lines.Should().ContainSingle(l => l.Action == AuditAction.ReleaseSignedOff && l.Summary.StartsWith("Asha Rao approved build 1.4.0 for release."));
        (await h.As(h.Lead.Id).ListSignOffsAsync(h.ProjectId)).Should().ContainSingle(s => s.Build == "1.4.0" && s.SignedBy == "Asha Rao");
        (await h.As(h.Lead.Id).ListAsync(h.ProjectId, null, null)).Should().BeEmpty("a sign-off is not a check waiting for somebody");
    }

    [Fact]
    public async Task Without_a_person_behind_the_call_nothing_is_signed_off()
    {
        var h = new Harness(Run("1.4.0", ExecutionStatus.Passed, 0));
        var result = await h.As(null).SignOffReleaseAsync(new(h.ProjectId, "1.4.0", true, "looks good"));
        result.IsSuccess.Should().BeFalse();
        result.Error!.Kind.Should().Be(ErrorKind.Forbidden);
        h.Db.HumanVerificationTasks.Should().BeEmpty();
        h.Trail.Lines.Should().BeEmpty();
    }

    [Theory]
    [InlineData(ExecutionStatus.Failed, 2, true, "1.4.0")]
    [InlineData(ExecutionStatus.Passed, 0, false, "1.4.0")]
    [InlineData(ExecutionStatus.Passed, 0, true, "1.3.9")]
    public async Task Approving_a_build_whose_run_is_not_clean_needs_the_persons_reason(ExecutionStatus status, int failed, bool finished, string runBuild)
    {
        var h = new Harness(Run(runBuild, status, failed, finished: finished));
        var refused = await h.As(h.Lead.Id).SignOffReleaseAsync(new(h.ProjectId, "1.4.0", true, "  "));
        refused.IsSuccess.Should().BeFalse();
        refused.Error!.Message.Should().EndWith("Approving the release anyway is a decision only you can make, so write down why.");
        var accepted = await h.As(h.Lead.Id).SignOffReleaseAsync(new(h.ProjectId, "1.4.0", true, "Known issue ACME-12 accepted by product"));
        accepted.IsSuccess.Should().BeTrue();
        accepted.Value!.Comments.Should().Be("Known issue ACME-12 accepted by product");
    }

    [Fact]
    public async Task A_run_named_by_id_must_have_finished_and_passed_whatever_it_failed()
    {
        // Passed with no completion time: a status written before the run was closed.
        var unfinished = Run("1.4.0", ExecutionStatus.Passed, 0, finished: false);
        var cancelled = Run("1.4.0", ExecutionStatus.Cancelled, 0);
        var h = new Harness(unfinished, cancelled);
        foreach (var run in new[] { unfinished, cancelled })
        {
            var refused = await h.As(h.Lead.Id).SignOffReleaseAsync(new(h.ProjectId, "1.4.0", true, null, run.Id));
            refused.IsSuccess.Should().BeFalse($"a {run.Status} run with nothing failed is not a clean run");
        }
        (await h.As(h.Lead.Id).SignOffReleaseAsync(new(h.ProjectId, "1.4.0", true, null, Guid.NewGuid()))).Error!.Kind.Should().Be(ErrorKind.NotFound);
    }

    [Fact]
    public async Task With_no_finished_run_there_is_nothing_clean_to_approve_on()
    {
        var h = new Harness(Run("1.4.0", ExecutionStatus.Running, 0, finished: false));
        var refused = await h.As(h.Lead.Id).SignOffReleaseAsync(new(h.ProjectId, "1.4.0", true, null));
        refused.Error!.Message.Should().StartWith("No run of this project has finished.");
    }

    [Fact]
    public async Task A_rejection_says_why_and_an_unnamed_build_is_refused()
    {
        var h = new Harness(Run("1.4.0", ExecutionStatus.Passed, 0));
        (await h.As(h.Lead.Id).SignOffReleaseAsync(new(h.ProjectId, "1.4.0", false, null))).Error!.Message.Should().Contain("Say why");
        (await h.As(h.Lead.Id).SignOffReleaseAsync(new(h.ProjectId, " ", true, "x"))).Error!.Message.Should().Contain("Name the build");
        var rejected = await h.As(h.Lead.Id).SignOffReleaseAsync(new(h.ProjectId, "1.4.0", false, "Checkout copy not approved by legal"));
        rejected.Value!.Decision.Should().Be("Rejected");
    }

    [Fact]
    public void Only_the_sign_off_path_writes_the_sign_off_origin()
    {
        // UAT-013: the tool cannot sign off by another route. Any other assignment of the origin
        // in the control plane would be a way round the person check above.
        var root = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "../../../../../src"));
        var writers = Directory.EnumerateFiles(root, "*.cs", SearchOption.AllDirectories)
            .Where(f => !f.Contains($"{Path.DirectorySeparatorChar}obj{Path.DirectorySeparatorChar}"))
            .Where(f => Regex.IsMatch(File.ReadAllText(f), @"Origin\s*=\s*(ReleaseSignOffOrigin|""release-signoff"")"))
            .Select(Path.GetFileName).ToList();
        writers.Should().Equal("HumanVerificationService.cs");
    }
}
