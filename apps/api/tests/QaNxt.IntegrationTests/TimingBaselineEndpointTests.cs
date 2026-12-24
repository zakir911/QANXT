using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;

namespace QaNxt.IntegrationTests;

/// <summary>PER-023, through HTTP and the real database: each build's timings against the earlier builds'.</summary>
[Collection(ApiCollection.Name)]
public class TimingBaselineEndpointTests(ApiFactory factory)
{
    private sealed record IdResponse(Guid Id);

    [Fact]
    public async Task A_test_slower_than_its_baseline_is_named_and_failures_do_not_count()
    {
        var tenant = await factory.NewTenantAsync();
        var project = await (await tenant.Client.PostAsJsonAsync("/api/v1/projects", new
        {
            name = "Timing", key = $"K{Guid.NewGuid():N}"[..8].ToUpperInvariant(), description = string.Empty
        }, ApiFactory.Json)).Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json);

        Guid latest;
        using (var scope = factory.Services.CreateScope())
        {
            using var _ = scope.ServiceProvider.GetRequiredService<ITenantContext>().EnterSystemContext("integration test seeding");
            var db = scope.ServiceProvider.GetRequiredService<QaNxtDbContext>();
            var suite = new TestSuite { OrganizationId = tenant.OrganizationId, ProjectId = project!.Id, Name = "Seeded" };
            db.Add(suite);
            TestCase Test(string name) => new() { OrganizationId = tenant.OrganizationId, ProjectId = project.Id, TestSuiteId = suite.Id, Name = name, Reference = $"TC-{Guid.NewGuid():N}"[..10] };
            var payees = Test("Payees opens");
            var statement = Test("Statement opens");
            var fresh = Test("New page opens");
            // Passed twice before and failed once: two samples, not three, so it is not judged.
            var rarely = Test("Rarely passes");
            db.AddRange(payees, statement, fresh, rarely);
            var start = DateTimeOffset.UtcNow.AddDays(-10);
            TestRun Run(int day, string build) => new() { OrganizationId = tenant.OrganizationId, ProjectId = project.Id, Name = build, Status = ExecutionStatus.Passed, ApplicationBuildRef = build, CompletedAt = start.AddDays(day) };
            TestExecution Exec(TestRun run, TestCase test, int ms, ExecutionStatus status = ExecutionStatus.Passed)
                => new() { OrganizationId = tenant.OrganizationId, TestRunId = run.Id, TestCaseId = test.Id, Status = status, DurationMs = ms, CompletedAt = run.CompletedAt };
            var builds = new[] { Run(1, "1.0"), Run(2, "1.1"), Run(3, "1.2") };
            db.AddRange(builds);
            foreach (var b in builds)
            {
                db.Add(Exec(b, payees, 400));
                db.Add(Exec(b, statement, 1000));
            }
            db.AddRange(Exec(builds[0], rarely, 300), Exec(builds[1], rarely, 300));
            // A failed run of the statement test that waited out a timeout: not part of its baseline.
            var flaky = Run(4, "1.3");
            db.Add(flaky);
            db.Add(Exec(flaky, statement, 30000, ExecutionStatus.Failed));
            db.Add(Exec(flaky, rarely, 300, ExecutionStatus.Failed));
            var now = Run(5, "1.4");
            db.Add(now);
            db.AddRange(Exec(now, payees, 1400), Exec(now, statement, 1100), Exec(now, fresh, 700), Exec(now, rarely, 2000));
            // A run finished after the one asked about is not its history.
            var later = Run(6, "1.5");
            db.Add(later);
            db.Add(Exec(later, rarely, 300));
            await db.SaveChangesAsync();
            latest = now.Id;
        }

        var report = JsonDocument.Parse(await tenant.Client.GetStringAsync($"/api/v1/release/timing?run={latest}")).RootElement;
        report.GetProperty("summary").GetString().Should().Be("1 of 2 passing tests are slower in build 1.4 than their baseline, 0 faster; 2 have too little history to judge.");
        var tests = report.GetProperty("tests").EnumerateArray().ToList();
        tests[0].GetProperty("name").GetString().Should().Be("Payees opens", "the slower test comes first");
        tests[0].GetProperty("baselineMs").GetInt32().Should().Be(400);
        tests[0].GetProperty("samples").GetInt32().Should().Be(3);
        tests[0].GetProperty("baselineBuilds").EnumerateArray().Select(b => b.GetString()).Should().Equal("1.2", "1.1", "1.0");
        var steady = tests.Single(t => t.GetProperty("name").GetString() == "Statement opens");
        steady.GetProperty("baselineMs").GetInt32().Should().Be(1000, "the 30s failure is not a sample");
        steady.GetProperty("verdict").GetString().Should().Be("steady");

        var rare = tests.Single(t => t.GetProperty("name").GetString() == "Rarely passes");
        rare.GetProperty("samples").GetInt32().Should().Be(2, "its failure and the later run are not samples");
        rare.GetProperty("verdict").GetString().Should().Be("notEnoughHistory");

        (await tenant.Client.GetAsync($"/api/v1/release/timing?run={Guid.NewGuid()}")).StatusCode.Should().Be(System.Net.HttpStatusCode.NotFound);
    }
}
