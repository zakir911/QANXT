using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Diagnosis;
using QaNxt.Domain.Enums;
using QaNxt.Infrastructure.Persistence;

namespace QaNxt.IntegrationTests;

/// <summary>Sending a defect to Jira or Azure DevOps through the real API: what a tracker
/// integration must carry, and that its address goes through the same target policy as every
/// other outbound request.</summary>
[Collection(ApiCollection.Name)]
public class DefectExportTests(ApiFactory factory)
{
    private sealed record IdResponse(Guid Id);

    private async Task<(TestTenant Tenant, Guid ProjectId)> ProjectAsync()
    {
        var tenant = await factory.NewTenantAsync();
        var project = await (await tenant.Client.PostAsJsonAsync("/api/v1/projects", new
        {
            name = "Trackers", key = $"T{Guid.NewGuid():N}"[..8].ToUpperInvariant(), description = string.Empty
        }, ApiFactory.Json)).Content.ReadFromJsonAsync<ProjectResponse>(ApiFactory.Json);
        return (tenant, project!.Id);
    }

    private async Task<Guid> DefectAsync(TestTenant tenant, Guid projectId, DefectStatus status)
    {
        using var scope = factory.Services.CreateScope();
        using var _ = scope.ServiceProvider.GetRequiredService<ITenantContext>().EnterSystemContext("seeding a defect in a test");
        var db = scope.ServiceProvider.GetRequiredService<QaNxtDbContext>();
        var organizationId = await db.Projects.Where(p => p.Id == projectId).Select(p => p.OrganizationId).SingleAsync();
        var defect = new Defect { OrganizationId = organizationId, ProjectId = projectId, Title = "Total ignores the discount", Status = status, Confidence = 90 };
        db.Defects.Add(defect);
        await db.SaveChangesAsync();
        return defect.Id;
    }

    [Theory]
    [InlineData("jira", """{"baseUrl":"https://acme.atlassian.net"}""", """{"token":"t"}""", "settings.projectKey")]
    [InlineData("jira", """{"baseUrl":"https://acme.atlassian.net","projectKey":"ACME"}""", """{"email":"qa@acme.test"}""", "credentials.apiToken")]
    [InlineData("azureDevOps", """{"organizationUrl":"https://dev.azure.com/acme","project":"Shop"}""", "{}", "credentials.pat")]
    public async Task A_tracker_integration_that_could_never_create_an_issue_is_refused(string kind, string settings, string credentials, string named)
    {
        var (tenant, projectId) = await ProjectAsync();
        var response = await tenant.Client.PostAsJsonAsync("/api/v1/integrations", new
        {
            projectId, kind, name = "Tracker",
            settings = JsonSerializer.Deserialize<Dictionary<string, string>>(settings),
            credentials = JsonSerializer.Deserialize<Dictionary<string, string>>(credentials)
        }, ApiFactory.Json);
        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await response.Content.ReadAsStringAsync()).Should().Contain(named);
    }

    [Fact]
    public async Task An_export_goes_through_the_target_policy_and_a_refused_address_leaves_the_defect_unexported()
    {
        var (tenant, projectId) = await ProjectAsync();
        var created = await tenant.Client.PostAsJsonAsync("/api/v1/integrations", new
        {
            projectId, kind = "jira", name = "Jira",
            settings = new Dictionary<string, string> { ["baseUrl"] = "http://127.0.0.1:9", ["projectKey"] = "ACME" },
            credentials = new Dictionary<string, string> { ["email"] = "qa@acme.test", ["apiToken"] = "tok-secret-1" }
        }, ApiFactory.Json);
        created.StatusCode.Should().Be(HttpStatusCode.Created, await created.Content.ReadAsStringAsync());
        var integrationId = (await created.Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json))!.Id;
        (await tenant.Client.GetStringAsync($"/api/v1/integrations?projectId={projectId}")).Should().NotContain("tok-secret-1");

        var proposed = await DefectAsync(tenant, projectId, DefectStatus.Proposed);
        var refused = await tenant.Client.PostAsJsonAsync($"/api/v1/defects/{proposed}/export", new { integrationId }, ApiFactory.Json);
        refused.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await refused.Content.ReadAsStringAsync()).Should().Contain("still proposed");

        var open = await DefectAsync(tenant, projectId, DefectStatus.Open);
        var blocked = await tenant.Client.PostAsJsonAsync($"/api/v1/defects/{open}/export", new { integrationId }, ApiFactory.Json);
        blocked.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await blocked.Content.ReadAsStringAsync()).Should().Contain("address was refused");

        using var scope = factory.Services.CreateScope();
        using var _ = scope.ServiceProvider.GetRequiredService<ITenantContext>().EnterSystemContext("reading a defect in a test");
        (await scope.ServiceProvider.GetRequiredService<QaNxtDbContext>().Defects.SingleAsync(d => d.Id == open)).ExternalKey.Should().BeNull();
    }
}
