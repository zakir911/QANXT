using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Security;
using QaNxt.Domain.Applications;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Projects;
using QaNxt.Infrastructure.Persistence;
using Xunit;

namespace QaNxt.UnitTests.Security;

/// <summary>TSC-005: a page a person removed from the map is not on the attack surface, so the
/// security scan does not probe it; the page beside it still is.</summary>
public sealed class RemovedPageSurfaceTests
{
    private static readonly Guid OrgId = Guid.NewGuid();
    private static readonly DateTimeOffset Noon = new(2026, 12, 24, 12, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task A_removed_page_is_left_off_the_attack_surface()
    {
        var tenant = new TenantContext();
        var db = new QaNxtDbContext(new DbContextOptionsBuilder<QaNxtDbContext>().UseInMemoryDatabase(Guid.NewGuid().ToString()).Options, tenant, new Clock());
        var project = new Project { OrganizationId = OrgId, Name = "Ledger", Key = "LDG" };
        var application = new QaNxt.Domain.Applications.Application { OrganizationId = OrgId, ProjectId = project.Id, Name = "Ledger", BaseUrl = "http://127.0.0.1:4800/", AllowedDomains = "127.0.0.1" };
        ApplicationPage Page(string route) => new() { OrganizationId = OrgId, ApplicationId = application.Id, Url = $"http://127.0.0.1:4800{route}", NormalizedUrl = $"http://127.0.0.1:4800{route}", Route = route, Title = route, Kind = PageKind.Detail, LastSeenAt = Noon };
        var kept = Page("/kept");
        var gone = Page("/gone");
        gone.RemovedAt = Noon; gone.RemovedReason = "retired";
        using (tenant.EnterSystemContext("seed"))
        {
            db.Projects.Add(project); db.Applications.Add(application); db.ApplicationPages.AddRange(kept, gone); db.SaveChanges();
        }
        tenant.SetOrganization(OrgId);

        var surface = (await new SecuritySurfaceService(db).ForApplicationAsync(application.Id)).Value!;
        surface.PagesInGraph.Should().Be(1);
        surface.Items.Select(i => i.Identifier).Should().Contain(i => i.Contains("/kept"));
        surface.Items.Select(i => i.Identifier).Should().NotContain(i => i.Contains("/gone"));
    }

    private sealed class TenantContext : ITenantContext
    {
        private int _depth;
        public Guid? OrganizationId { get; private set; }
        public bool IsSystemContext => _depth > 0;
        public void SetOrganization(Guid organizationId) => OrganizationId = organizationId;
        public IDisposable EnterSystemContext(string reason) { _depth++; return new Scope(() => _depth--); }
        private sealed class Scope(Action onDispose) : IDisposable { public void Dispose() => onDispose(); }
    }

    private sealed class Clock : IClock { public DateTimeOffset UtcNow => Noon; }
}
