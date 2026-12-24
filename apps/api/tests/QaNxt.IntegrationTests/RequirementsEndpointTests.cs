using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;

namespace QaNxt.IntegrationTests;

/// <summary>UAT-003, through HTTP and the real database: a requirement list is imported, re-importing
/// updates rather than duplicates, and the traceability report finds orphans in both directions.</summary>
[Collection(ApiCollection.Name)]
public class RequirementsEndpointTests(ApiFactory factory)
{
    private sealed record IdResponse(Guid Id);

    [Fact]
    public async Task Requirements_are_imported_with_owners_and_traced_to_the_tests_naming_them()
    {
        var tenant = await factory.NewTenantAsync();
        var project = await (await tenant.Client.PostAsJsonAsync("/api/v1/projects", new
        {
            name = "Reqs", key = $"K{Guid.NewGuid():N}"[..8].ToUpperInvariant(), description = string.Empty
        }, ApiFactory.Json)).Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json);

        var first = await tenant.Client.PostAsJsonAsync($"/api/v1/projects/{project!.Id}/requirements/import",
            new { csv = "key,title,owner\nPAY-1,Pay a payee,Asha\nPAY-2,Daily limit,Ben\nPAY-3,Statement,Chen\nPAY-4,,\n" }, ApiFactory.Json);
        first.IsSuccessStatusCode.Should().BeTrue(await first.Content.ReadAsStringAsync());
        var imported = JsonDocument.Parse(await first.Content.ReadAsStringAsync()).RootElement;
        imported.GetProperty("added").GetInt32().Should().Be(3);
        imported.GetProperty("rejected")[0].GetProperty("reason").GetString().Should().Be("PAY-4 has no owner");

        var again = JsonDocument.Parse(await (await tenant.Client.PostAsJsonAsync($"/api/v1/projects/{project.Id}/requirements/import",
            new { csv = "key,title,owner\npay-1,Pay a payee,Asha Rao\n" }, ApiFactory.Json)).Content.ReadAsStringAsync()).RootElement;
        again.GetProperty("added").GetInt32().Should().Be(0);
        again.GetProperty("updated").GetInt32().Should().Be(1);

        var refused = await tenant.Client.PostAsJsonAsync($"/api/v1/projects/{project.Id}/requirements/import", new { csv = "key,title\nX,y\n" }, ApiFactory.Json);
        refused.StatusCode.Should().Be(System.Net.HttpStatusCode.BadRequest);

        using (var scope = factory.Services.CreateScope())
        {
            using var _ = scope.ServiceProvider.GetRequiredService<ITenantContext>().EnterSystemContext("integration test seeding");
            var db = scope.ServiceProvider.GetRequiredService<QaNxtDbContext>();
            var suite = new TestSuite { OrganizationId = tenant.OrganizationId, ProjectId = project.Id, Name = "Seeded" };
            db.Add(suite);
            TestCase Test(string name, string? requirement) => new() { OrganizationId = tenant.OrganizationId, ProjectId = project.Id, TestSuiteId = suite.Id, Name = name, Reference = $"TC-{Guid.NewGuid():N}"[..10], RequirementReference = requirement };
            var pays = Test("Pay a payee", "PAY-1");
            var limit = Test("Limit", "PAY-2, PAY-9");
            var none = Test("Generated", null);
            var run = new TestRun { OrganizationId = tenant.OrganizationId, ProjectId = project.Id, Name = "Nightly", Status = ExecutionStatus.Failed };
            db.AddRange(pays, limit, none, run);
            db.AddRange(
                new TestExecution { OrganizationId = tenant.OrganizationId, TestRunId = run.Id, TestCaseId = pays.Id, Status = ExecutionStatus.Failed, CompletedAt = DateTimeOffset.UtcNow.AddHours(-2) },
                new TestExecution { OrganizationId = tenant.OrganizationId, TestRunId = run.Id, TestCaseId = pays.Id, Status = ExecutionStatus.Passed, CompletedAt = DateTimeOffset.UtcNow.AddHours(-1) },
                new TestExecution { OrganizationId = tenant.OrganizationId, TestRunId = run.Id, TestCaseId = limit.Id, Status = ExecutionStatus.Failed, CompletedAt = DateTimeOffset.UtcNow });
            await db.SaveChangesAsync();
        }

        var trace = JsonDocument.Parse(await tenant.Client.GetStringAsync($"/api/v1/projects/{project.Id}/requirements/traceability")).RootElement;
        var byKey = trace.GetProperty("requirements").EnumerateArray().ToDictionary(r => r.GetProperty("key").GetString()!);
        byKey["PAY-1"].GetProperty("status").GetString().Should().Be("passing", "its latest run passed, after an earlier failure");
        byKey["PAY-1"].GetProperty("owner").GetString().Should().Be("Asha Rao");
        byKey["PAY-2"].GetProperty("status").GetString().Should().Be("failing");
        byKey["PAY-3"].GetProperty("status").GetString().Should().Be("untested");
        var orphan = trace.GetProperty("testsNamingUnknownRequirements").EnumerateArray().Should().ContainSingle().Subject;
        orphan.GetProperty("namesRequirement").GetString().Should().Be("PAY-9");
        trace.GetProperty("testsNamingNoRequirement").GetInt32().Should().Be(1);
        trace.GetProperty("summary").GetString().Should().Be("2 of 3 requirements are named by a test and 1 by none; 1 with a failing test. 1 test reference names a requirement that is not on the list.");

        (await tenant.Client.GetAsync($"/api/v1/projects/{Guid.NewGuid()}/requirements/traceability")).StatusCode.Should().Be(System.Net.HttpStatusCode.NotFound);
    }
}
