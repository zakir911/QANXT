using QaNxt.Application.Abstractions;
using QaNxt.Application.Dashboard;
using QaNxt.Application.Security;
using QaNxt.Domain.Projects;
using QaNxt.Infrastructure.Persistence;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Xunit;

namespace QaNxt.UnitTests.Dashboard;

/// <summary>
/// What the dashboard says it covers.
///
/// The service behind the first screen every user opens had no test of any kind. These cover
/// the two counts the KPI row rests on — how many projects and how many applications are in
/// view — because a figure nobody asserts is a figure that drifts, and these two in
/// particular are the difference between "this project is empty" and "this deployment is
/// empty". Those are not the same problem and the console could not tell them apart.
/// </summary>
public class DashboardScopeTests
{
    private static readonly Guid OrgId = Guid.Parse("11111111-1111-1111-1111-111111111111");
    private static readonly DateTimeOffset Noon = new(2026, 9, 24, 12, 0, 0, TimeSpan.Zero);

    private sealed class TestTenantContext : ITenantContext
    {
        private int _depth;
        public Guid? OrganizationId { get; private set; }
        public bool IsSystemContext => _depth > 0;
        public void SetOrganization(Guid organizationId) => OrganizationId = organizationId;
        public IDisposable EnterSystemContext(string reason) { _depth++; return new Scope(() => _depth--); }
        private sealed class Scope(Action onDispose) : IDisposable { public void Dispose() => onDispose(); }
    }

    private sealed class FixedClock : IClock { public DateTimeOffset UtcNow => Noon; }

    private sealed class Harness
    {
        public required DashboardService Service { get; init; }
        public required QaNxtDbContext Db { get; init; }
        public required TestTenantContext Tenant { get; init; }

        public async Task<Guid> ProjectAsync(string name, int applications)
        {
            var project = new Project { OrganizationId = OrgId, Name = name, Key = name[..3].ToUpperInvariant() };
            await SeedAsync(project);
            for (var i = 0; i < applications; i++)
            {
                await SeedAsync(new Domain.Applications.Application
                {
                    OrganizationId = OrgId, ProjectId = project.Id,
                    Name = $"{name} app {i}", BaseUrl = "http://127.0.0.1:4401"
                });
            }
            return project.Id;
        }

        public async Task SeedAsync(object entity)
        {
            using (Tenant.EnterSystemContext("seed"))
            {
                Db.Add(entity);
                await Db.SaveChangesAsync();
            }
        }
    }

    private static Harness Create()
    {
        var tenant = new TestTenantContext();
        var options = new DbContextOptionsBuilder<QaNxtDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .ConfigureWarnings(w => w.Ignore(Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning))
            .Options;
        var db = new QaNxtDbContext(options, tenant, new FixedClock());
        tenant.SetOrganization(OrgId);
        return new Harness
        {
            Service = new DashboardService(db, new FixedClock(), new SecurityOverviewService(db)),
            Db = db, Tenant = tenant
        };
    }

    [Fact]
    public async Task With_no_project_selected_it_counts_every_project_and_application()
    {
        var harness = Create();
        await harness.ProjectAsync("Retail Banking", applications: 2);
        await harness.ProjectAsync("Payments", applications: 3);

        var view = await harness.Service.GetAsync(projectId: null, windowDays: 30);

        view.Summary.TotalProjects.Should().Be(2);
        view.Summary.TotalApplications.Should().Be(5);
    }

    [Fact]
    public async Task With_one_project_selected_it_counts_only_that_project_s_applications()
    {
        var harness = Create();
        var retail = await harness.ProjectAsync("Retail Banking", applications: 2);
        await harness.ProjectAsync("Payments", applications: 3);

        var view = await harness.Service.GetAsync(retail, windowDays: 30);

        // One project, because one is selected: the tile says what is in view, not what exists.
        view.Summary.TotalProjects.Should().Be(1);
        view.Summary.TotalApplications.Should().Be(2);
    }

    [Fact]
    public async Task An_empty_deployment_reports_zero_rather_than_omitting_the_figure()
    {
        var harness = Create();

        var view = await harness.Service.GetAsync(projectId: null, windowDays: 30);

        view.Summary.TotalProjects.Should().Be(0);
        view.Summary.TotalApplications.Should().Be(0);
    }

    [Fact]
    public async Task A_project_with_no_applications_is_distinguishable_from_no_project()
    {
        var harness = Create();
        var empty = await harness.ProjectAsync("Retail Banking", applications: 0);

        var view = await harness.Service.GetAsync(empty, windowDays: 30);

        // The whole point of the pair: one project exists, nothing has been added to it.
        view.Summary.TotalProjects.Should().Be(1);
        view.Summary.TotalApplications.Should().Be(0);
    }
}
