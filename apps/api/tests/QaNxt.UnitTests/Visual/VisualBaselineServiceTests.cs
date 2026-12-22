using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Visual;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Projects;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;
using Xunit;

namespace QaNxt.UnitTests.Visual;

/// <summary>
/// A baseline becomes "what somebody decided the page should look like" only when a person
/// approves it, the approval is recorded with who and when, and it cannot be given twice.
/// </summary>
public class VisualBaselineServiceTests
{
    private static readonly Guid OrgId = Guid.Parse("77777777-7777-7777-7777-777777777777");
    private static readonly Guid UserId = Guid.Parse("88888888-8888-8888-8888-888888888888");
    private static readonly DateTimeOffset Noon = new(2026, 12, 22, 12, 0, 0, TimeSpan.Zero);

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
        public string? Email => "reviewer@qanxt.test";
        public bool IsAuthenticated => id is not null;
        public IReadOnlySet<string> Permissions => new HashSet<string>();
        public bool HasPermission(string permission) => true;
        public string? CorrelationId => null;
    }
    private sealed class Audit : IAuditLogger
    {
        public List<AuditAction> Entries { get; } = new();
        public Task LogAsync(AuditAction action, string entityType, Guid? entityId, string summary,
            object? changes = null, bool succeeded = true, Guid? organizationId = null,
            Guid? projectId = null, Guid? userId = null, string? userEmail = null, CancellationToken ct = default)
        { Entries.Add(action); return Task.CompletedTask; }
    }
    private sealed class Store : IArtifactStore
    {
        public Dictionary<string, byte[]> Files { get; } = new() { ["k-home"] = new byte[] { 137, 80, 78, 71 } };
        public Task<StoredArtifact> PutAsync(Guid organizationId, string suggestedName, string contentType, Stream content, CancellationToken ct = default) => throw new NotSupportedException();
        public Task<Stream?> GetAsync(string storageKey, CancellationToken ct = default)
            => Task.FromResult<Stream?>(Files.TryGetValue(storageKey, out var b) ? new MemoryStream(b) : null);
        public Task<bool> ExistsAsync(string storageKey, CancellationToken ct = default) => Task.FromResult(Files.ContainsKey(storageKey));
        public Task DeleteAsync(string storageKey, CancellationToken ct = default) => Task.CompletedTask;
        public Task<string?> TryGetSignedUrlAsync(string storageKey, TimeSpan validFor, CancellationToken ct = default) => Task.FromResult<string?>(null);
    }

    private sealed class Harness
    {
        public QaNxtDbContext Db { get; }
        public Audit Trail { get; } = new();
        public Guid ProjectId { get; }
        public VisualBaseline Home { get; }
        public VisualBaseline Agreed { get; }
        public VisualBaselineService ServiceAs(Guid? user)
            => new(Db, new Person(user), new Clock(), Trail, new Store());

        public Harness()
        {
            var tenant = new Tenant();
            Db = new QaNxtDbContext(new DbContextOptionsBuilder<QaNxtDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString())
                .ConfigureWarnings(w => w.Ignore(Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning))
                .Options, tenant, new Clock());
            var project = new Project { OrganizationId = OrgId, Name = "Shop", Key = "SH" };
            ProjectId = project.Id;
            var test = new TestCase { OrganizationId = OrgId, ProjectId = project.Id, Name = "Home page looks right" };
            Home = new VisualBaseline { OrganizationId = OrgId, ProjectId = project.Id, TestCaseId = test.Id,
                Name = "home", ViewportWidth = 1280, ViewportHeight = 720, StorageKey = "k-home" };
            Agreed = new VisualBaseline { OrganizationId = OrgId, ProjectId = project.Id, TestCaseId = test.Id,
                Name = "about", ViewportWidth = 1280, ViewportHeight = 720, StorageKey = "k-about",
                ApprovedByUserId = Guid.NewGuid(), ApprovedAt = Noon.AddDays(-3) };
            using (tenant.EnterSystemContext("seed"))
            {
                Db.Projects.Add(project); Db.TestCases.Add(test);
                Db.VisualBaselines.AddRange(Agreed, Home);
                Db.SaveChanges();
            }
        }
    }

    [Fact]
    public async Task Listing_puts_the_baselines_nobody_approved_first_and_filters_on_approval()
    {
        var h = new Harness();
        var all = await h.ServiceAs(UserId).ListAsync(h.ProjectId, null);
        all.Select(b => (b.Name, b.Approved)).Should().Equal(("home", false), ("about", true));
        (await h.ServiceAs(UserId).ListAsync(h.ProjectId, false)).Select(b => b.Name).Should().Equal("home");
        (await h.ServiceAs(UserId).ListAsync(h.ProjectId, true)).Select(b => b.Name).Should().Equal("about");
    }

    [Fact]
    public async Task Approving_records_who_and_when_and_writes_the_trail()
    {
        var h = new Harness();
        var result = await h.ServiceAs(UserId).ApproveAsync(h.Home.Id);
        result.IsSuccess.Should().BeTrue();
        result.Value.Approved.Should().BeTrue();
        var stored = h.Db.VisualBaselines.AsNoTracking().Single(v => v.Id == h.Home.Id);
        stored.ApprovedByUserId.Should().Be(UserId);
        stored.ApprovedAt.Should().Be(Noon);
        h.Trail.Entries.Should().Equal(AuditAction.VisualBaselineApproved);
    }

    [Fact]
    public async Task An_approved_baseline_is_not_approved_again_and_its_approver_is_kept()
    {
        var h = new Harness();
        var before = h.Agreed.ApprovedByUserId;
        var result = await h.ServiceAs(UserId).ApproveAsync(h.Agreed.Id);
        result.IsSuccess.Should().BeFalse();
        h.Db.VisualBaselines.AsNoTracking().Single(v => v.Id == h.Agreed.Id).ApprovedByUserId.Should().Be(before);
        h.Trail.Entries.Should().BeEmpty();
    }

    [Fact]
    public async Task Nobody_signed_in_cannot_approve()
    {
        var h = new Harness();
        (await h.ServiceAs(null).ApproveAsync(h.Home.Id)).IsSuccess.Should().BeFalse();
        h.Db.VisualBaselines.AsNoTracking().Single(v => v.Id == h.Home.Id).ApprovedByUserId.Should().BeNull();
    }

    [Fact]
    public async Task The_image_is_served_and_a_missing_one_says_so()
    {
        var h = new Harness();
        (await h.ServiceAs(UserId).ImageAsync(h.Home.Id)).IsSuccess.Should().BeTrue();
        (await h.ServiceAs(UserId).ImageAsync(h.Agreed.Id)).IsSuccess.Should().BeFalse();
        (await h.ServiceAs(UserId).ImageAsync(Guid.NewGuid())).IsSuccess.Should().BeFalse();
    }
}
