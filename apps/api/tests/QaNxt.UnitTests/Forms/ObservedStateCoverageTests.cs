using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Forms;
using AppEntity = QaNxt.Domain.Applications.Application;
using QaNxt.Domain.Applications;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Projects;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>TSC-050: the states discovery saw pages in count in the States dimension. A loading or
/// error state is tested where its page has the data-states test; an empty state is not, and the
/// detail says so. A removed page's states do not count.</summary>
public class ObservedStateCoverageTests
{
    private static readonly Guid OrgId = Guid.Parse("50505050-5050-5050-5050-505050505050");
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

    [Fact]
    public async Task Seen_states_count_and_only_forced_ones_on_a_tested_page_count_as_tested()
    {
        var db = new QaNxtDbContext(new DbContextOptionsBuilder<QaNxtDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .ConfigureWarnings(w => w.Ignore(Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning))
            .Options, new Tenant(), new Clock());
        var project = new Project { OrganizationId = OrgId, Name = "Bank", Key = "BK" };
        var application = new AppEntity { OrganizationId = OrgId, ProjectId = project.Id, Name = "Bank", BaseUrl = "http://127.0.0.1:4400", AllowedDomains = "127.0.0.1" };
        ApplicationPage Page(string route, string? states, bool removed = false) => new()
        {
            OrganizationId = OrgId, ApplicationId = application.Id, Url = $"http://127.0.0.1:4400{route}", NormalizedUrl = $"http://127.0.0.1:4400{route}",
            Route = route, Title = route, ObservedStates = states, RemovedAt = removed ? Noon : null, RemovedReason = removed ? "retired" : null
        };
        var payees = Page("/payees", "empty: \"No payees yet\"\nloading: div.spinner showed while the page loaded");
        var statements = Page("/statements", "error: the page answered 500");
        var orders = Page("/orders", "loading: div.spinner showed while the page loaded");
        var gone = Page("/gone", "error: the page answered 500", removed: true);
        TestCase DataStates(ApplicationPage page, ExecutionStatus? status, string technique = "data-states") => new()
        {
            OrganizationId = OrgId, ProjectId = project.Id, ApplicationId = application.Id, Name = $"{page.Route} {technique}", Category = TestCategory.ErrorHandling,
            Lifecycle = TestCaseLifecycle.Active, Technique = technique, CoverageKeysJson = $"[\"page:{page.Id:N}\"]",
            LastStatus = status, LastExecutedAt = status is null ? null : Noon
        };
        db.Projects.Add(project); db.Applications.Add(application);
        db.ApplicationPages.AddRange(payees, statements, orders, gone);
        db.TestCases.AddRange(DataStates(payees, ExecutionStatus.Passed), DataStates(statements, null), DataStates(orders, ExecutionStatus.Passed, "page-opens"));
        db.SaveChanges();

        var states = (await new CoverageService(db).ForApplicationAsync(application.Id)).Value!.Dimensions.Single(d => d.Dimension == "States");
        states.Discovered.Should().Be(4, "two on /payees, one on /statements, one on /orders; the removed page's does not count");
        states.Tested.Should().Be(2, "the loading state on /payees and the error state on /statements; /orders has no data-states test, and an empty state has no check");
        states.Executed.Should().Be(1, "only /payees's data-states test has run");
        states.Detail.Should().Be("Form and application states the tests drive through, plus 4 page states discovery saw (2 loading, 1 empty, 1 error); "
            + "a loading or error state counts as tested where its page has the data-states test, and no check reads an empty state yet, so each one counts as untested.");
    }
}
