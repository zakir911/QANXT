using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Applications;
using QaNxt.Infrastructure.Persistence;

namespace QaNxt.IntegrationTests;

/// <summary>TSC-005, through HTTP and the database: rename and remove a discovered page, see
/// both on the map, and find the removal in the audit trail.</summary>
[Collection(ApiCollection.Name)]
public class PageCorrectionEndpointTests(ApiFactory factory)
{
    private sealed record IdResponse(Guid Id);

    [Fact]
    public async Task A_page_can_be_renamed_removed_with_a_reason_and_restored_and_the_map_shows_it()
    {
        var tenant = await factory.NewTenantAsync();
        var project = await (await tenant.Client.PostAsJsonAsync("/api/v1/projects", new
        {
            name = "Map", key = $"K{Guid.NewGuid():N}"[..8].ToUpperInvariant(), description = string.Empty
        }, ApiFactory.Json)).Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json);
        var application = await (await tenant.Client.PostAsJsonAsync("/api/v1/applications", new
        {
            projectId = project!.Id, name = "Ledger", baseUrl = "https://ledger.example.test/", description = "Created by an integration test", authStrategy = "none"
        }, ApiFactory.Json)).Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json);

        Guid pageId;
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<QaNxtDbContext>();
            using var _ = scope.ServiceProvider.GetRequiredService<ITenantContext>().EnterSystemContext("seeding a page in a test");
            var app = await db.Applications.FirstAsync(a => a.Id == application!.Id);
            var page = new ApplicationPage { OrganizationId = app.OrganizationId, ApplicationId = app.Id, Url = "https://ledger.example.test/old", NormalizedUrl = "https://ledger.example.test/old", Route = "/old", Title = "Old statements" };
            db.ApplicationPages.Add(page);
            await db.SaveChangesAsync();
            pageId = page.Id;
        }
        var path = $"/api/v1/applications/{application!.Id}/pages/{pageId}";

        (await tenant.Client.PatchAsJsonAsync(path, new { removed = true }, ApiFactory.Json)).StatusCode.Should().Be(HttpStatusCode.BadRequest, "a removal needs a reason");
        (await tenant.Client.PatchAsJsonAsync(path, new { displayName = "Statement archive", removed = true, reason = "retired, kept for old links" }, ApiFactory.Json))
            .StatusCode.Should().Be(HttpStatusCode.OK);

        var graph = JsonDocument.Parse(await tenant.Client.GetStringAsync($"/api/v1/applications/{application.Id}/graph")).RootElement;
        var shown = graph.GetProperty("pages").EnumerateArray().Single(p => p.GetProperty("id").GetGuid() == pageId);
        shown.GetProperty("displayName").GetString().Should().Be("Statement archive");
        shown.GetProperty("removedReason").GetString().Should().Be("retired, kept for old links");
        shown.GetProperty("removedAt").ValueKind.Should().Be(JsonValueKind.String);
        var listed = JsonDocument.Parse(await tenant.Client.GetStringAsync($"/api/v1/applications/{application.Id}/pages")).RootElement
            .EnumerateArray().Single(p => p.GetProperty("id").GetGuid() == pageId);
        listed.GetProperty("displayName").GetString().Should().Be("Statement archive");

        var audit = await tenant.Client.GetStringAsync($"/api/v1/audit?projectId={project.Id}&limit=50");
        audit.Should().Contain("removed from the map: retired, kept for old links");

        (await tenant.Client.PatchAsJsonAsync(path, new { removed = false }, ApiFactory.Json)).StatusCode.Should().Be(HttpStatusCode.OK);
        graph = JsonDocument.Parse(await tenant.Client.GetStringAsync($"/api/v1/applications/{application.Id}/graph")).RootElement;
        // The API leaves null fields out, so a restored page carries no removedAt at all.
        var restored = graph.GetProperty("pages").EnumerateArray().Single(p => p.GetProperty("id").GetGuid() == pageId);
        (restored.TryGetProperty("removedAt", out var at) ? at.ValueKind : JsonValueKind.Null).Should().Be(JsonValueKind.Null);
        restored.GetProperty("displayName").GetString().Should().Be("Statement archive", "restoring keeps the name");

        (await tenant.Client.PatchAsJsonAsync($"/api/v1/applications/{application.Id}/pages/{Guid.NewGuid()}", new { displayName = "x" }, ApiFactory.Json))
            .StatusCode.Should().Be(HttpStatusCode.NotFound);
    }
}
