using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using QaNxt.Application.Abstractions;
using StackExchange.Redis;

namespace QaNxt.IntegrationTests;

/// <summary>
/// TSC-054: how many pages of one route shape discovery maps is the application's setting, 3
/// unless changed, 0 to map every page, and it travels in the job the worker reads.
/// </summary>
[Collection(ApiCollection.Name)]
public class PagesPerRouteShapeTests(ApiFactory factory)
{
    private async Task<(TestTenant Tenant, Guid ProjectId)> ProjectAsync()
    {
        var tenant = await factory.NewTenantAsync();
        var response = await tenant.Client.PostAsJsonAsync("/api/v1/projects", new
        {
            name = "Samples", key = $"K{Guid.NewGuid():N}"[..8].ToUpperInvariant(), description = string.Empty
        }, ApiFactory.Json);
        var project = await response.Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json);
        return (tenant, project!.Id);
    }

    private static object Body(Guid projectId, int? pagesPerRouteShape) => new
    {
        projectId, name = "Records", baseUrl = "https://records.example.test/", description = "Created by an integration test",
        authStrategy = "none", pagesPerRouteShape
    };

    private sealed record IdResponse(Guid Id);
    private sealed record Detail(Guid Id, int PagesPerRouteShape);

    [Fact]
    public async Task The_setting_defaults_to_three_can_be_zero_and_is_validated()
    {
        var (tenant, projectId) = await ProjectAsync();
        var plain = await (await tenant.Client.PostAsJsonAsync("/api/v1/applications", Body(projectId, null), ApiFactory.Json)).Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json);
        (await tenant.Client.GetFromJsonAsync<Detail>($"/api/v1/applications/{plain!.Id}", ApiFactory.Json))!.PagesPerRouteShape.Should().Be(3);

        var every = await (await tenant.Client.PostAsJsonAsync("/api/v1/applications", Body(projectId, 0), ApiFactory.Json)).Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json);
        (await tenant.Client.GetFromJsonAsync<Detail>($"/api/v1/applications/{every!.Id}", ApiFactory.Json))!.PagesPerRouteShape.Should().Be(0);

        (await tenant.Client.PostAsJsonAsync("/api/v1/applications", Body(projectId, -1), ApiFactory.Json)).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await tenant.Client.PatchAsJsonAsync($"/api/v1/applications/{plain.Id}", new { pagesPerRouteShape = 1001 }, ApiFactory.Json)).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await tenant.Client.PatchAsJsonAsync($"/api/v1/applications/{plain.Id}", new { pagesPerRouteShape = 10 }, ApiFactory.Json)).IsSuccessStatusCode.Should().BeTrue();
        (await tenant.Client.GetFromJsonAsync<Detail>($"/api/v1/applications/{plain.Id}", ApiFactory.Json))!.PagesPerRouteShape.Should().Be(10);
        (await tenant.Client.PatchAsJsonAsync($"/api/v1/applications/{plain.Id}", new { maxPages = 120 }, ApiFactory.Json)).IsSuccessStatusCode.Should().BeTrue();
        (await tenant.Client.GetFromJsonAsync<Detail>($"/api/v1/applications/{plain.Id}", ApiFactory.Json))!.PagesPerRouteShape.Should().Be(10, "editing something else leaves it");
    }

    [Fact]
    public async Task The_setting_is_in_the_job_the_worker_reads()
    {
        var (tenant, projectId) = await ProjectAsync();
        var application = await (await tenant.Client.PostAsJsonAsync("/api/v1/applications", Body(projectId, 0), ApiFactory.Json)).Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json);
        var run = await tenant.Client.PostAsJsonAsync("/api/v1/discovery/runs", new { applicationId = application!.Id, maxDepth = 2, maxPages = 10, timeoutSeconds = 60 }, ApiFactory.Json);
        run.StatusCode.Should().BeOneOf(HttpStatusCode.Created, HttpStatusCode.Accepted, HttpStatusCode.OK);

        var redis = factory.Services.GetRequiredService<IConnectionMultiplexer>().GetDatabase();
        var budgets = (await redis.StreamRangeAsync(QueueNames.Discovery))
            .Select(e => e.Values.FirstOrDefault(v => v.Name == "payload").Value.ToString())
            .Where(p => p.Contains(application.Id.ToString(), StringComparison.OrdinalIgnoreCase))
            .Select(p => JsonDocument.Parse(p).RootElement.GetProperty("budget").GetProperty("maxInstancesPerRouteShape").GetInt32())
            .ToList();
        budgets.Should().Equal(0);
    }
}
