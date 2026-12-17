using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Testing;
using QaNxt.Domain.Diagnosis;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Projects;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>
/// A run says whose problem its failures are.
///
/// IdentitySense's run read "110 failed" beside "8 bugs". 87 of the 110 were one problem in
/// the test, which the team had to work out from the report; the counts now carry the split and
/// the bug count themselves, by the same rule that decides what is filed as a bug.
/// </summary>
public class RunFailureCountsTests
{
    private static readonly Guid OrgId = Guid.Parse("99999999-9999-9999-9999-999999999999");
    private static readonly DateTimeOffset Now = new(2026, 12, 17, 12, 0, 0, TimeSpan.Zero);

    private sealed class Tenant : ITenantContext
    {
        private int _depth;
        public Guid? OrganizationId { get; private set; } = OrgId;
        public bool IsSystemContext => _depth > 0;
        public void SetOrganization(Guid organizationId) => OrganizationId = organizationId;
        public IDisposable EnterSystemContext(string reason) { _depth++; return new Scope(() => _depth--); }
        private sealed class Scope(Action onDispose) : IDisposable { public void Dispose() => onDispose(); }
    }

    private sealed class Clock : IClock { public DateTimeOffset UtcNow => Now; }

    [Fact]
    public async Task Failed_tests_are_split_by_whose_problem_they_are_and_bugs_are_counted_once()
    {
        var tenant = new Tenant();
        var db = new QaNxtDbContext(new DbContextOptionsBuilder<QaNxtDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .ConfigureWarnings(w => w.Ignore(Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning))
            .Options, tenant, new Clock());

        var project = new Project { OrganizationId = OrgId, Name = "IdentitySense", Key = "IDS" };
        var testCase = new TestCase { OrganizationId = OrgId, ProjectId = project.Id, Reference = "TC-1", Name = "t", Tags = string.Empty };
        var run = new TestRun { OrganizationId = OrgId, ProjectId = project.Id, Name = "run", Status = ExecutionStatus.Failed, TotalCount = 6, FailedCount = 5, PassedCount = 1 };
        var bug = new Defect { OrganizationId = OrgId, ProjectId = project.Id, Title = "Settings: switches have no name", Signature = "s" };
        using (tenant.EnterSystemContext("seed"))
        {
            db.Projects.Add(project); db.TestCases.Add(testCase); db.TestRuns.Add(run); db.Defects.Add(bug);
            void Execution(ExecutionStatus status, FailureCategory? category, Guid? defect)
            {
                var execution = new TestExecution { OrganizationId = OrgId, TestRunId = run.Id, TestCaseId = testCase.Id, Status = status, Browser = BrowserType.Chromium };
                db.TestExecutions.Add(execution);
                if (category is { } c)
                    db.Failures.Add(new Failure
                    {
                        OrganizationId = OrgId, ProjectId = project.Id, TestExecutionId = execution.Id, TestCaseId = testCase.Id,
                        RawMessage = "x", Signature = Guid.NewGuid().ToString("N"), Category = c, DefectId = defect,
                        FirstSeenAt = Now, LastSeenAt = Now, CreatedAt = Now
                    });
            }
            Execution(ExecutionStatus.Failed, FailureCategory.ApplicationDefect, bug.Id);
            Execution(ExecutionStatus.Failed, FailureCategory.ApplicationDefect, bug.Id);   // same bug, second test
            Execution(ExecutionStatus.Failed, FailureCategory.TestDefect, null);
            Execution(ExecutionStatus.Failed, FailureCategory.LocatorChange, null);
            Execution(ExecutionStatus.Failed, FailureCategory.NetworkIssue, null);
            Execution(ExecutionStatus.Passed, null, null);
            db.SaveChanges();
        }

        var service = new TestRunService(db, null!, null!, new Clock(), null!, null!, null!, null!, null!, null!, null!, null!, null!,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<TestRunService>.Instance);

        var one = (await service.GetAsync(run.Id)).Value!;
        one.ApplicationFailureCount.Should().Be(2);
        one.TestProblemCount.Should().Be(2);
        one.EnvironmentProblemCount.Should().Be(1);
        one.BugCount.Should().Be(1, "two tests failing on one bug are one bug");

        var listed = (await service.ListAsync(project.Id, 10)).Single();
        listed.Should().BeEquivalentTo(one, "the list and the run page must not disagree");
    }
}
