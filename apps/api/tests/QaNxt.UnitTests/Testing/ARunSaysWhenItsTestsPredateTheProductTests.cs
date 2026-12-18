using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Testing;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>
/// A run says when its tests were designed by an earlier build of QA NXT.
///
/// An IdentitySense run re-filed three false bugs the previous day's fixes had removed, because
/// it re-ran tests the earlier version designed, and nothing said so: the reader could only
/// conclude the fixes had not worked. A test's own updated time is moved by every run that saves
/// its counters, so the design time is read from its steps.
/// </summary>
[Collection("DesignAge")]
public class ARunSaysWhenItsTestsPredateTheProductTests
{
    private static readonly Guid Org = Guid.Parse("11111111-1111-1111-1111-111111111111");
    private static readonly DateTimeOffset Built = new(2026, 12, 18, 9, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task Tests_designed_before_the_build_are_counted_and_said()
    {
        var (db, run) = Seed(
            (stepWrittenAt: Built.AddDays(-1), caseUpdatedAt: Built.AddHours(5)),
            (stepWrittenAt: Built.AddHours(1), caseUpdatedAt: Built.AddHours(5)));
        using var _ = DesignAge.BuiltAt(Built);

        var age = await DesignAge.ForRunAsync(db, run, CancellationToken.None);

        age.DesignedBeforeUpdate.Should().Be(1,
            "the first test's steps predate the build; that its counters were saved afterwards says nothing about its design");
        age.Tests.Should().Be(2);
        age.OldestDesignAt.Should().Be(Built.AddDays(-1));
        age.Note.Should().StartWith("1 of these 2 tests were designed before QA NXT was last updated")
            .And.Contain("Discover the application again and design its tests again");
    }

    [Fact]
    public async Task A_healing_approved_after_the_build_counts_as_a_new_design()
    {
        var (db, run) = Seed((stepWrittenAt: Built.AddDays(-3), caseUpdatedAt: Built.AddDays(-3)));
        // Approving a healing rewrites a step; the context stamps the time it was saved.
        db.TestSteps.OrderByDescending(s => s.CreatedAt).First().Description = "healed";
        await db.SaveChangesAsync();
        using var _ = DesignAge.BuiltAt(Built);

        (await DesignAge.ForRunAsync(db, run, CancellationToken.None)).Note.Should().BeNull();
    }

    [Fact]
    public async Task Tests_designed_by_this_build_say_nothing()
    {
        // The paired case: no note is the ordinary state, not something to be told about.
        var (db, run) = Seed((stepWrittenAt: Built.AddMinutes(1), caseUpdatedAt: Built.AddMinutes(1)));
        using var _ = DesignAge.BuiltAt(Built);

        var age = await DesignAge.ForRunAsync(db, run, CancellationToken.None);

        age.DesignedBeforeUpdate.Should().Be(0);
        age.Note.Should().BeNull();
    }

    [Fact]
    public async Task An_unknown_build_time_claims_nothing()
    {
        var (db, run) = Seed((stepWrittenAt: Built.AddDays(-1), caseUpdatedAt: Built));
        using var _ = DesignAge.BuiltAt(null);

        (await DesignAge.ForRunAsync(db, run, CancellationToken.None)).Should().Be(RunDesignAge.Unknown);
    }

    private static (QaNxtDbContext Db, Guid RunId) Seed(params (DateTimeOffset stepWrittenAt, DateTimeOffset caseUpdatedAt)[] tests)
    {
        var tenant = new Tenant();
        var db = new QaNxtDbContext(new DbContextOptionsBuilder<QaNxtDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString()).Options, tenant, new Clock());
        tenant.SetOrganization(Org);
        var runId = Guid.NewGuid();
        foreach (var (stepWrittenAt, caseUpdatedAt) in tests)
        {
            var caseId = Guid.NewGuid();
            db.TestCases.Add(new TestCase { Id = caseId, OrganizationId = Org, Name = "t", CreatedAt = stepWrittenAt, UpdatedAt = caseUpdatedAt });
            db.TestSteps.Add(new TestStep { OrganizationId = Org, TestCaseId = caseId, CreatedAt = stepWrittenAt });
            db.TestSteps.Add(new TestStep { OrganizationId = Org, TestCaseId = caseId, CreatedAt = stepWrittenAt.AddSeconds(-5) });
            db.TestExecutions.Add(new TestExecution { OrganizationId = Org, TestRunId = runId, TestCaseId = caseId });
        }
        db.SaveChanges();
        return (db, runId);
    }

    private sealed class Clock : IClock { public DateTimeOffset UtcNow => Built.AddDays(1); }

    private sealed class Tenant : ITenantContext
    {
        public Guid? OrganizationId { get; private set; }
        public bool IsSystemContext => false;
        public void SetOrganization(Guid organizationId) => OrganizationId = organizationId;
        public IDisposable EnterSystemContext(string reason) => new Nothing();
        private sealed class Nothing : IDisposable { public void Dispose() { } }
    }
}

[CollectionDefinition("DesignAge", DisableParallelization = true)]
public class DesignAgeCollection { }
