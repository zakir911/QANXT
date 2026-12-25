using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Forms;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Projects;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>SMK-018: the smoke tests' time on a run, against the limit the owner stated.</summary>
public sealed class SmokeTimingTests
{
    private static readonly DateTimeOffset T0 = new(2026, 12, 24, 12, 0, 0, TimeSpan.Zero);
    private static SmokeTiming.Timed At(int startS, int endS) => new(T0.AddSeconds(startS), T0.AddSeconds(endS));

    [Fact]
    public void From_the_first_start_to_the_last_finish_against_the_limit()
    {
        SmokeTiming.Note(new[] { At(0, 40), At(30, 200) }, TimeSpan.FromMinutes(3))
            .Should().Be("The smoke tests took 3m 20s, over the stated limit of 3m 00s.");
        SmokeTiming.Note(new[] { At(10, 40), At(30, 70) }, TimeSpan.FromSeconds(60))
            .Should().Be("The smoke tests took 1m 00s, within the stated limit of 1m 00s.");
    }

    [Fact]
    public void An_unfinished_smoke_test_is_said_and_nothing_is_said_without_a_limit_or_a_finished_test()
    {
        SmokeTiming.Note(new[] { At(0, 20), new SmokeTiming.Timed(T0, null) }, TimeSpan.FromSeconds(30))
            .Should().Be("The smoke tests took 20s, within the stated limit of 30s. 1 smoke test has not finished, so the time can only grow.");
        SmokeTiming.Note(new[] { At(0, 20) }, null).Should().BeNull();
        SmokeTiming.Note(new[] { new SmokeTiming.Timed(T0, null) }, TimeSpan.FromSeconds(30)).Should().BeNull();
    }

    [Theory]
    [InlineData("smoke-time 5m", 300)]
    [InlineData("smoke-time 90s", 90)]
    public void The_limit_is_stated_in_the_business_rules(string line, int seconds)
        => OwnerExpectations.Parse(line).SmokeTimeLimit.Should().Be(TimeSpan.FromSeconds(seconds));

    [Fact]
    public void A_zero_or_second_limit_is_refused()
    {
        OwnerExpectations.Parse("smoke-time 0m").Problems.Single().Reason.Should().Be("A smoke time limit has to be more than zero.");
        OwnerExpectations.Parse("smoke-time 1m\nsmoke-time 2m").Problems.Single().Reason.Should().Be("The smoke time limit is already stated, on line 1.");
        OwnerExpectations.Parse("smoke-time soon").Problems.Single().Reason.Should().Be("Write it as: smoke-time 5m (or 90s)");
    }

    [Fact]
    public async Task A_run_counts_only_its_smoke_tests_and_takes_the_strictest_limit_of_its_applications()
    {
        var org = Guid.NewGuid();
        var tenant = new TenantContext();
        var db = new QaNxtDbContext(new DbContextOptionsBuilder<QaNxtDbContext>().UseInMemoryDatabase(Guid.NewGuid().ToString()).Options, tenant, new Clock());
        var project = new Project { OrganizationId = org, Name = "Ledger", Key = "LDG" };
        QaNxt.Domain.Applications.Application App(string rules) => new() { OrganizationId = org, ProjectId = project.Id, Name = rules, BaseUrl = "http://127.0.0.1:4800/", AllowedDomains = "127.0.0.1", BusinessRules = rules };
        var lenient = App("smoke-time 10m"); var strict = App("smoke-time 2m");
        var run = new TestRun { OrganizationId = org, ProjectId = project.Id, Name = "r" };
        TestCase Case(QaNxt.Domain.Applications.Application a, TestCategory c, string tags = "") => new() { OrganizationId = org, ProjectId = project.Id, ApplicationId = a.Id, Name = "t", Category = c, Tags = tags };
        var smokeA = Case(lenient, TestCategory.Smoke); var smokeB = Case(strict, TestCategory.Functional, "checkout,smoke"); var other = Case(strict, TestCategory.Functional);
        TestExecution Ran(TestCase c, int s, int e) => new() { OrganizationId = org, TestRunId = run.Id, TestCaseId = c.Id, StartedAt = T0.AddSeconds(s), CompletedAt = T0.AddSeconds(e) };
        using (tenant.EnterSystemContext("seed"))
        {
            db.Projects.Add(project); db.Applications.AddRange(lenient, strict); db.TestRuns.Add(run);
            db.TestCases.AddRange(smokeA, smokeB, other);
            db.TestExecutions.AddRange(Ran(smokeA, 0, 60), Ran(smokeB, 30, 150), Ran(other, 0, 3600));
            db.SaveChanges();
        }
        tenant.SetOrganization(org);
        (await SmokeTiming.ForRunAsync(db, run.Id, default)).Should().Be("The smoke tests took 2m 30s, over the stated limit of 2m 00s.");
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

    private sealed class Clock : IClock { public DateTimeOffset UtcNow => T0; }
}
