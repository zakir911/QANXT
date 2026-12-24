using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Evidence;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;

namespace QaNxt.IntegrationTests;

/// <summary>TSC-023, through HTTP and the real database: a run's created records are listed, and
/// the clean-up test is accepted by the real API-test validator and stored, not run.</summary>
[Collection(ApiCollection.Name)]
public class CreatedRecordsEndpointTests(ApiFactory factory)
{
    private sealed record IdResponse(Guid Id);

    [Fact]
    public async Task A_runs_created_records_are_listed_and_its_clean_up_test_is_stored_not_run()
    {
        var tenant = await factory.NewTenantAsync();
        var project = await (await tenant.Client.PostAsJsonAsync("/api/v1/projects", new
        {
            name = "Records", key = $"K{Guid.NewGuid():N}"[..8].ToUpperInvariant(), description = string.Empty
        }, ApiFactory.Json)).Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json);
        var application = await (await tenant.Client.PostAsJsonAsync("/api/v1/applications", new
        {
            projectId = project!.Id, name = "Records", baseUrl = "https://records.example.test/", description = "Created by an integration test", authStrategy = "none"
        }, ApiFactory.Json)).Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json);

        var runId = Guid.NewGuid();
        using (var scope = factory.Services.CreateScope())
        {
            using var _ = scope.ServiceProvider.GetRequiredService<ITenantContext>().EnterSystemContext("integration test seeding");
            var db = scope.ServiceProvider.GetRequiredService<QaNxtDbContext>();
            var suite = new TestSuite { OrganizationId = tenant.OrganizationId, ProjectId = project.Id, Name = "Seeded" };
            db.Add(suite);
            var test = new TestCase { OrganizationId = tenant.OrganizationId, ProjectId = project.Id, TestSuiteId = suite.Id, ApplicationId = application!.Id, Name = "Add a payee", Reference = $"TC-{Guid.NewGuid():N}"[..10], Category = TestCategory.Functional };
            var run = new TestRun { Id = runId, OrganizationId = tenant.OrganizationId, ProjectId = project.Id, Name = "Nightly", Status = ExecutionStatus.Passed };
            var execution = new TestExecution { OrganizationId = tenant.OrganizationId, TestRunId = runId, TestCaseId = test.Id, Status = ExecutionStatus.Passed };
            db.AddRange(test, run, execution);
            db.NetworkEvents.AddRange(
                new NetworkEvent { OrganizationId = tenant.OrganizationId, TestExecutionId = execution.Id, Method = "POST", Url = "https://records.example.test/api/payees", StatusCode = 201, ResponseHeadersJson = "{\"location\":\"/api/payees/p-1\"}", OccurredAt = DateTimeOffset.UtcNow },
                new NetworkEvent { OrganizationId = tenant.OrganizationId, TestExecutionId = execution.Id, Method = "POST", Url = "https://records.example.test/api/payees", StatusCode = 422, IsFailed = true, OccurredAt = DateTimeOffset.UtcNow });
            await db.SaveChangesAsync();
        }

        var listed = JsonDocument.Parse(await tenant.Client.GetStringAsync($"/api/v1/testruns/{runId}/created-records")).RootElement;
        var records = listed.GetProperty("records").EnumerateArray().ToList();
        records.Should().ContainSingle();
        records[0].GetProperty("address").GetString().Should().Be("https://records.example.test/api/payees/p-1");
        records[0].GetProperty("canDelete").GetBoolean().Should().BeTrue();

        var made = await tenant.Client.PostAsync($"/api/v1/testruns/{runId}/created-records/cleanup-test", null);
        made.IsSuccessStatusCode.Should().BeTrue(await made.Content.ReadAsStringAsync());
        var testCaseId = JsonDocument.Parse(await made.Content.ReadAsStringAsync()).RootElement.GetProperty("testCaseId").GetGuid();

        using (var scope = factory.Services.CreateScope())
        {
            using var _ = scope.ServiceProvider.GetRequiredService<ITenantContext>().EnterSystemContext("integration test inspection");
            var db = scope.ServiceProvider.GetRequiredService<QaNxtDbContext>();
            var steps = await db.TestSteps.AsNoTracking().Where(s => s.TestCaseId == testCaseId).ToListAsync();
            steps.Should().ContainSingle().Which.ApiRequestJson.Should().Contain("\"DELETE\"").And.Contain("/api/payees/p-1");
            (await db.TestExecutions.AnyAsync(e => e.TestCaseId == testCaseId)).Should().BeFalse("it is made, not run");
        }
        (await tenant.Client.GetAsync($"/api/v1/testruns/{Guid.NewGuid()}/created-records")).StatusCode.Should().Be(System.Net.HttpStatusCode.NotFound);
    }
}
