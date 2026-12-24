using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Forms;
using AppEntity = QaNxt.Domain.Applications.Application;
using QaNxt.Domain.Applications;
using QaNxt.Domain.Common;
using QaNxt.Domain.Diagnosis;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Projects;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>TSC-051: every page against every page check, each cell saying where that check stands
/// on that page, and the worst of several tests for one check winning the cell.</summary>
public class CheckGridTests
{
    private static readonly Guid OrgId = Guid.Parse("51515151-5151-5151-5151-515151515151");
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

    [Theory]
    [InlineData(ExecutionStatus.Passed, null, "passed", null)]
    [InlineData(ExecutionStatus.Healed, null, "passed", "passed after an approved heal")]
    [InlineData(ExecutionStatus.Flaky, null, "needs-review", "flaky: it passed and failed on the same build")]
    [InlineData(ExecutionStatus.Failed, FailureCategory.ApplicationDefect, "failed", null)]
    [InlineData(ExecutionStatus.Error, FailureCategory.ApplicationDefect, "failed", null)]
    [InlineData(ExecutionStatus.TimedOut, FailureCategory.ApplicationDefect, "failed", null)]
    [InlineData(ExecutionStatus.Failed, FailureCategory.LocatorChange, "needs-review", "failed, classified as locator change rather than the application's")]
    [InlineData(ExecutionStatus.Failed, FailureCategory.Unknown, "needs-review", "failed, and the cause is not classified yet")]
    [InlineData(ExecutionStatus.Failed, null, "needs-review", "failed, and the cause is not classified yet")]
    [InlineData(ExecutionStatus.Blocked, null, "skipped", "blocked, so it says nothing about the page")]
    [InlineData(ExecutionStatus.Skipped, null, "skipped", "skipped, so it says nothing about the page")]
    [InlineData(ExecutionStatus.Cancelled, null, "skipped", "cancelled, so it says nothing about the page")]
    [InlineData(ExecutionStatus.Running, null, "not-run", null)]
    public void Each_result_reads_as_its_cell(ExecutionStatus status, FailureCategory? failure, string cell, string? note)
    {
        var id = Guid.NewGuid();
        CoverageService.Cell(status, Noon, failure, id).Should().Be(new CheckCell(cell, id, note));
    }

    [Fact]
    public void A_test_that_never_ran_is_not_run_whatever_its_stored_status()
        => CoverageService.Cell(ExecutionStatus.Passed, null, null, Guid.Empty).Status.Should().Be("not-run");

    [Fact]
    public async Task Pages_by_checks_with_the_worst_test_winning_and_an_undesigned_check_not_applicable()
    {
        var db = new QaNxtDbContext(new DbContextOptionsBuilder<QaNxtDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .ConfigureWarnings(w => w.Ignore(Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning))
            .Options, new Tenant(), new Clock());
        var project = new Project { OrganizationId = OrgId, Name = "Bank", Key = "BK" };
        var application = new AppEntity { OrganizationId = OrgId, ProjectId = project.Id, Name = "Bank", BaseUrl = "http://127.0.0.1:4400", AllowedDomains = "127.0.0.1" };
        ApplicationPage Page(string route, string? name = null, bool removed = false) => new()
        {
            OrganizationId = OrgId, ApplicationId = application.Id, Url = $"http://127.0.0.1:4400{route}", NormalizedUrl = $"http://127.0.0.1:4400{route}",
            Route = route, Title = route.Trim('/'), DisplayName = name, RemovedAt = removed ? Noon : null, RemovedReason = removed ? "retired" : null
        };
        var payments = Page("/payments", "Make a payment");
        var statements = Page("/statements");
        var gone = Page("/gone", removed: true);
        var form = new ApplicationForm { OrganizationId = OrgId, ApplicationId = application.Id, Name = "Pay", Route = "/payments", PageUrl = "http://127.0.0.1:4400/payments", FormKey = "pay", IsPresent = true };
        TestCase Test(ApplicationPage page, string technique, ExecutionStatus? status, Guid? formId = null) => new()
        {
            OrganizationId = OrgId, ProjectId = project.Id, ApplicationId = application.Id, ApplicationFormId = formId, Name = $"{page.Route} {technique}",
            Category = TestCategory.Functional, Lifecycle = TestCaseLifecycle.Active, Technique = technique, CoverageKeysJson = $"[\"page:{page.Id:N}\",\"category:functional\"]",
            LastStatus = status, LastExecutedAt = status is null ? null : Noon
        };
        var rulePasses = Test(payments, "business-rule-LIMIT", ExecutionStatus.Passed);
        var ruleFails = Test(payments, "business-rule-OVERDRAFT", ExecutionStatus.Failed);
        var opens = Test(payments, "page-opens", ExecutionStatus.Passed);
        var opensStatements = Test(statements, "page-opens", ExecutionStatus.Failed);
        var dataStates = Test(statements, "data-states", null);
        var formTest = Test(payments, "required-field", ExecutionStatus.Failed, form.Id);
        var onRemoved = Test(gone, "accessibility", ExecutionStatus.Passed);
        var retired = Test(statements, "visual", ExecutionStatus.Failed);
        retired.Lifecycle = TestCaseLifecycle.Deprecated;
        db.Projects.Add(project); db.Applications.Add(application); db.ApplicationForms.Add(form);
        db.ApplicationPages.AddRange(payments, statements, gone);
        db.TestCases.AddRange(rulePasses, ruleFails, opens, opensStatements, dataStates, formTest, onRemoved, retired);
        Failure Failed(TestCase test, FailureCategory category, int minutesAgo) => new()
        {
            OrganizationId = OrgId, ProjectId = project.Id, TestCaseId = test.Id, TestExecutionId = Guid.NewGuid(), Category = category,
            RawMessage = "x", Signature = Guid.NewGuid().ToString(), FirstSeenAt = Noon.AddMinutes(-minutesAgo), LastSeenAt = Noon.AddMinutes(-minutesAgo)
        };
        db.Failures.AddRange(Failed(ruleFails, FailureCategory.ApplicationDefect, 1), Failed(ruleFails, FailureCategory.TimingIssue, 30),
            Failed(opensStatements, FailureCategory.LocatorChange, 1), Failed(opensStatements, FailureCategory.ApplicationDefect, 30));
        db.SaveChanges();

        var grid = (await new CoverageService(db).CheckGridAsync(application.Id)).Value!;
        grid.Checks.Should().Equal("page-opens", "business-rule", "data-states");
        grid.Pages.Select(p => (p.Route, p.Name)).Should().Equal(("/payments", "Make a payment"), ("/statements", "statements"));

        var pay = grid.Pages[0].Cells;
        pay["business-rule"].Should().Be(new CheckCell("failed", ruleFails.Id, null), "one failing rule is not hidden behind a passing one, and its latest failure is the application's");
        pay["page-opens"].Status.Should().Be("passed");
        pay["data-states"].Should().Be(new CheckCell("not-applicable", null, "no such check was designed for this page"));

        var st = grid.Pages[1].Cells;
        st["page-opens"].Should().Be(new CheckCell("needs-review", opensStatements.Id, "failed, classified as locator change rather than the application's"), "the latest failure decides");
        st["data-states"].Should().Be(new CheckCell("not-run", dataStates.Id, null));
        st["business-rule"].Status.Should().Be("not-applicable");

        grid.Totals.Should().BeEquivalentTo(new Dictionary<string, int> { ["failed"] = 1, ["passed"] = 1, ["not-applicable"] = 2, ["needs-review"] = 1, ["not-run"] = 1 });
        (await new CoverageService(db).CheckGridAsync(Guid.NewGuid())).Error!.Code.Should().Be(Error.NotFound("x").Code);
    }
}
