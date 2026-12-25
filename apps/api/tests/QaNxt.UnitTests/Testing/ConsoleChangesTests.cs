using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Evidence;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>SAN-012: console messages new since the previous run of the same tests.</summary>
public class ConsoleChangesTests
{
    private static readonly Guid OrgId = Guid.NewGuid();

    [Fact]
    public void The_same_error_with_another_id_or_number_is_the_same_error()
    {
        ConsoleChanges.Normalize("Failed to load /api/orders/1234?ts=99 for 3f2b6c1e-9a4d-4b8e-8f00-1234567890ab")
            .Should().Be(ConsoleChanges.Normalize("Failed to load /api/orders/88?ts=1 for 00000000-1111-2222-3333-444444444444"));
        ConsoleChanges.Normalize("GET /app.js?v=abc failed").Should().Be(ConsoleChanges.Normalize("GET /app.js?v=xyz failed"));
        ConsoleChanges.Normalize("Uncaught TypeError: x is undefined").Should().NotBe(ConsoleChanges.Normalize("Uncaught TypeError: y is undefined"));
    }

    [Fact]
    public void New_and_gone_messages_are_told_apart_and_logs_are_ignored()
    {
        var (added, gone) = ConsoleChanges.Diff(
            new[] { ("error", "Order 12 not found", (string?)"/a"), ("warn", "Deprecated API used", "/a"), ("log", "hello", "/a") },
            new[] { ("error", "Order 99 not found", (string?)"/a"), ("pageerror", "Uncaught TypeError: total is undefined", "/cart"),
                    ("pageerror", "Uncaught TypeError: total is undefined", "/cart"), ("log", "new log", "/a"), ("info", "x", "/a") });

        added.Should().ContainSingle().Which.Should().Be(new ConsoleMessageChange("error", "Uncaught TypeError: total is undefined", 2, "/cart"));
        gone.Should().ContainSingle().Which.Message.Should().Be("Deprecated API used");
    }

    [Fact]
    public void A_warning_and_an_error_with_the_same_words_are_different_messages()
        => ConsoleChanges.Diff(new[] { ("warn", "Slow", (string?)null) }, new[] { ("error", "Slow", (string?)null) }).New.Should().ContainSingle();

    private sealed class Tenant : ITenantContext
    {
        private int _depth;
        public Guid? OrganizationId => OrgId;
        public bool IsSystemContext => _depth > 0;
        public void SetOrganization(Guid organizationId) { }
        public IDisposable EnterSystemContext(string reason) { _depth++; return new Scope(() => _depth--); }
        private sealed class Scope(Action onDispose) : IDisposable { public void Dispose() => onDispose(); }
    }
    private sealed class Clock : IClock { public DateTimeOffset UtcNow => new(2026, 12, 25, 12, 0, 0, TimeSpan.Zero); }

    [Fact]
    public async Task Only_tests_both_runs_ran_are_compared_and_the_previous_run_is_the_latest_earlier_one()
    {
        var tenant = new Tenant();
        var db = new QaNxtDbContext(new DbContextOptionsBuilder<QaNxtDbContext>().UseInMemoryDatabase(Guid.NewGuid().ToString()).Options, tenant, new Clock());
        var project = Guid.NewGuid();
        var shared = Guid.NewGuid(); var addedSince = Guid.NewGuid();
        var t0 = new DateTimeOffset(2026, 12, 20, 9, 0, 0, TimeSpan.Zero);
        TestRun Run(string name, int day) => new() { OrganizationId = OrgId, ProjectId = project, Name = name, CreatedAt = t0.AddDays(day), CompletedAt = t0.AddDays(day).AddHours(1) };
        var oldest = Run("oldest", 0); var previous = Run("previous", 1); var current = Run("current", 2);
        using (tenant.EnterSystemContext("seed"))
        {
            db.TestRuns.AddRange(oldest, previous, current);
            void Exec(TestRun run, Guid test, params (string Level, string Message)[] console)
            {
                var e = new TestExecution { OrganizationId = OrgId, TestRunId = run.Id, TestCaseId = test, Status = ExecutionStatus.Passed, Browser = BrowserType.Chromium };
                db.TestExecutions.Add(e);
                foreach (var (level, message) in console)
                    db.ConsoleEvents.Add(new ConsoleEvent { OrganizationId = OrgId, TestExecutionId = e.Id, Level = level, Message = message, OccurredAt = run.CreatedAt });
            }
            Exec(oldest, shared, ("error", "Very old failure"));
            Exec(previous, shared, ("warn", "Deprecated API used"));
            Exec(current, shared, ("error", "Uncaught TypeError: total is undefined"));
            Exec(current, addedSince, ("error", "From a test the previous run did not have"));
            db.SaveChanges();
        }

        var report = (await ConsoleChanges.ForRunAsync(db, current.Id)).Value!;

        report.PreviousRunId.Should().Be(previous.Id);
        report.TestsCompared.Should().Be(1);
        report.New.Select(n => n.Message).Should().Equal("Uncaught TypeError: total is undefined");
        report.Gone.Select(n => n.Message).Should().Equal("Deprecated API used");
        report.Summary.Should().Be("1 console message(s) are new since previous, across the 1 test(s) both runs ran.");

        (await ConsoleChanges.ForRunAsync(db, oldest.Id)).Value!.Summary.Should().Be("No earlier run of these tests to compare the console with.");
    }
}
