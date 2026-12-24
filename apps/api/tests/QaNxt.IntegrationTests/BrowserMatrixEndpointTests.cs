using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;

namespace QaNxt.IntegrationTests;

/// <summary>CBR-015 through HTTP and the real database.</summary>
[Collection(ApiCollection.Name)]
public class BrowserMatrixEndpointTests(ApiFactory factory)
{
    private sealed record IdResponse(Guid Id);

    [Fact]
    public async Task The_matrix_fills_cells_from_executions_and_names_the_untested_ones()
    {
        var tenant = await factory.NewTenantAsync();
        var project = await (await tenant.Client.PostAsJsonAsync("/api/v1/projects", new
        {
            name = "Matrix", key = $"M{Guid.NewGuid():N}"[..8].ToUpperInvariant(), description = string.Empty
        }, ApiFactory.Json)).Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json);
        var application = await (await tenant.Client.PostAsJsonAsync("/api/v1/applications", new
        {
            projectId = project!.Id, name = "Shop", baseUrl = "https://shop.example.test/", description = string.Empty
        }, ApiFactory.Json)).Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json);

        using (var scope = factory.Services.CreateScope())
        {
            using var _ = scope.ServiceProvider.GetRequiredService<ITenantContext>().EnterSystemContext("integration test seeding");
            var db = scope.ServiceProvider.GetRequiredService<QaNxtDbContext>();
            var suite = new TestSuite { OrganizationId = tenant.OrganizationId, ProjectId = project.Id, Name = "Seeded" };
            db.Add(suite);
            TestCase Test(string name, string? keys = null) => new() { OrganizationId = tenant.OrganizationId, ProjectId = project.Id, ApplicationId = application!.Id, TestSuiteId = suite.Id, Name = name, Reference = $"TC-{Guid.NewGuid():N}"[..10], CoverageKeysJson = keys };
            var plain = Test("Opens");
            var phone = Test("Fits a phone", "[\"viewport:390x844\"]");
            var retired = Test("Retired");
            retired.Lifecycle = TestCaseLifecycle.Archived;
            db.AddRange(plain, phone, retired);
            var run = new TestRun { OrganizationId = tenant.OrganizationId, ProjectId = project.Id, Name = "r", Status = ExecutionStatus.Failed, CompletedAt = DateTimeOffset.UtcNow };
            db.Add(run);
            TestExecution Exec(TestCase t, BrowserType b, ExecutionStatus s) => new() { OrganizationId = tenant.OrganizationId, TestRunId = run.Id, TestCaseId = t.Id, Browser = b, Status = s, CompletedAt = run.CompletedAt };
            db.AddRange(Exec(plain, BrowserType.Chromium, ExecutionStatus.Passed), Exec(phone, BrowserType.Chromium, ExecutionStatus.Failed),
                Exec(retired, BrowserType.Firefox, ExecutionStatus.Passed));
            // Queued and cancelled say nothing about the cell.
            db.Add(new TestExecution { OrganizationId = tenant.OrganizationId, TestRunId = run.Id, TestCaseId = plain.Id, Browser = BrowserType.Webkit, Status = ExecutionStatus.Cancelled, CompletedAt = run.CompletedAt });
            await db.SaveChangesAsync();
        }

        var matrix = JsonDocument.Parse(await tenant.Client.GetStringAsync($"/api/v1/applications/{application!.Id}/browser-matrix")).RootElement;
        var cells = matrix.GetProperty("cells").EnumerateArray()
            .ToDictionary(c => $"{c.GetProperty("browser").GetString()}@{c.GetProperty("size").GetString()}", c => c.GetProperty("status").GetString());
        cells["chromium@1440x900"].Should().Be("passing");
        cells["chromium@390x844"].Should().Be("failing");
        cells["firefox@1440x900"].Should().Be("untested", "the only Firefox run belongs to an archived test");
        cells["webkit@1440x900"].Should().Be("untested", "a cancelled execution is not a result");
        matrix.GetProperty("summary").GetString().Should().Contain("untested");
        (await tenant.Client.GetAsync($"/api/v1/applications/{Guid.NewGuid()}/browser-matrix")).StatusCode.Should().Be(HttpStatusCode.NotFound);
    }
}
