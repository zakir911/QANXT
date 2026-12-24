using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;

namespace QaNxt.IntegrationTests;

/// <summary>SAN-004, through HTTP and the real database: a defect a person reports is resolved
/// only once a person has repeated its steps and passed the retest.</summary>
[Collection(ApiCollection.Name)]
public class ManualDefectEndpointTests(ApiFactory factory)
{
    private sealed record IdResponse(Guid Id);

    [Fact]
    public async Task A_reported_defect_waits_for_its_retest_before_it_can_be_resolved()
    {
        var tenant = await factory.NewTenantAsync();
        var project = await (await tenant.Client.PostAsJsonAsync("/api/v1/projects", new
        {
            name = "Manual", key = $"K{Guid.NewGuid():N}"[..8].ToUpperInvariant(), description = string.Empty
        }, ApiFactory.Json)).Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json);

        var refused = await tenant.Client.PostAsJsonAsync("/api/v1/defects", new { projectId = project!.Id, title = "x", stepsToReproduce = "", expectedBehaviour = "", actualBehaviour = "" }, ApiFactory.Json);
        refused.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        var made = await tenant.Client.PostAsJsonAsync("/api/v1/defects", new
        {
            projectId = project.Id, title = "Discount ignored", stepsToReproduce = "Apply 10% to invoice 12",
            expectedBehaviour = "Total is 90.00", actualBehaviour = "Total is 100.00", severity = "major"
        }, ApiFactory.Json);
        made.IsSuccessStatusCode.Should().BeTrue(await made.Content.ReadAsStringAsync());
        var detail = JsonDocument.Parse(await made.Content.ReadAsStringAsync()).RootElement;
        var id = detail.GetProperty("summary").GetProperty("id").GetGuid();
        detail.GetProperty("retest").GetString().Should().Be("Its retest is waiting for a person to repeat the steps.");

        var early = await tenant.Client.PostAsJsonAsync($"/api/v1/defects/{id}/status", new { status = "resolved" }, ApiFactory.Json);
        early.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await early.Content.ReadAsStringAsync()).Should().Contain("waiting for a person to repeat the steps");

        var tasks = JsonDocument.Parse(await tenant.Client.GetStringAsync($"/api/v1/human-tasks?projectId={project.Id}")).RootElement;
        var task = tasks.EnumerateArray().Single(t => t.GetProperty("title").GetString()!.StartsWith("Retest DEF-"));
        var verdict = await tenant.Client.PostAsJsonAsync($"/api/v1/human-tasks/{task.GetProperty("id").GetGuid()}/verdict",
            new { status = "passed", comments = "Total is 90.00 on 2.3" }, ApiFactory.Json);
        verdict.IsSuccessStatusCode.Should().BeTrue(await verdict.Content.ReadAsStringAsync());

        var resolved = await tenant.Client.PostAsJsonAsync($"/api/v1/defects/{id}/status", new { status = "resolved", note = "fixed in 2.3" }, ApiFactory.Json);
        resolved.IsSuccessStatusCode.Should().BeTrue(await resolved.Content.ReadAsStringAsync());
        JsonDocument.Parse(await resolved.Content.ReadAsStringAsync()).RootElement.GetProperty("status").GetString().Should().Be("resolved");
    }
}
