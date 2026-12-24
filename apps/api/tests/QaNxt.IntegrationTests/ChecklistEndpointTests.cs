using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;

namespace QaNxt.IntegrationTests;

/// <summary>USA-012, UAT-004, UAT-006 through HTTP and the real database: a checklist becomes
/// ordinary person checks, their verdicts follow the usual rules, and the pass share follows them.</summary>
[Collection(ApiCollection.Name)]
public class ChecklistEndpointTests(ApiFactory factory)
{
    private sealed record IdResponse(Guid Id);

    [Fact]
    public async Task A_checklist_is_made_of_person_checks_and_reports_the_share_that_passed()
    {
        var tenant = await factory.NewTenantAsync();
        var project = await (await tenant.Client.PostAsJsonAsync("/api/v1/projects", new
        {
            name = "Lists", key = $"K{Guid.NewGuid():N}"[..8].ToUpperInvariant(), description = string.Empty
        }, ApiFactory.Json)).Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json);

        var docs = await tenant.Client.PostAsJsonAsync("/api/v1/checklists", new
        {
            projectId = project!.Id, template = "outgoing-document", name = "Q4 letters", entries = new[] { "Invoice", "Arrears letter", " ", "Invoice" }
        }, ApiFactory.Json);
        docs.IsSuccessStatusCode.Should().BeTrue(await docs.Content.ReadAsStringAsync());
        var made = JsonDocument.Parse(await docs.Content.ReadAsStringAsync()).RootElement;
        made.GetProperty("total").GetInt32().Should().Be(12, "two document types, six checks each; blanks and repeats are dropped");
        made.GetProperty("name").GetString().Should().Be("Q4 letters");
        var items = made.GetProperty("items").EnumerateArray().ToList();
        items[0].GetProperty("title").GetString().Should().Be("Invoice: figures");

        var tasks = JsonDocument.Parse(await tenant.Client.GetStringAsync($"/api/v1/human-tasks?projectId={project.Id}")).RootElement;
        tasks.GetArrayLength().Should().Be(12, "each item is an ordinary person check");

        var failNoComment = await tenant.Client.PostAsJsonAsync($"/api/v1/human-tasks/{items[1].GetProperty("taskId").GetGuid()}/verdict", new { status = "Failed" }, ApiFactory.Json);
        failNoComment.StatusCode.Should().Be(HttpStatusCode.BadRequest, "a failure must say what was wrong, as for every person check");
        (await tenant.Client.PostAsJsonAsync($"/api/v1/human-tasks/{items[0].GetProperty("taskId").GetGuid()}/verdict", new { status = "Passed" }, ApiFactory.Json)).EnsureSuccessStatusCode();
        (await tenant.Client.PostAsJsonAsync($"/api/v1/human-tasks/{items[1].GetProperty("taskId").GetGuid()}/verdict", new { status = "Failed", comments = "Shows another customer's postcode" }, ApiFactory.Json)).EnsureSuccessStatusCode();

        var scenario = await tenant.Client.PostAsJsonAsync("/api/v1/checklists", new
        {
            projectId = project.Id, template = "business-scenario", name = "UAT", entries = new[] { "Refund: open the order; issue a refund | Order 1001" }
        }, ApiFactory.Json);
        var scenarioItem = JsonDocument.Parse(await scenario.Content.ReadAsStringAsync()).RootElement.GetProperty("items")[0];
        var task = JsonDocument.Parse(await tenant.Client.GetStringAsync($"/api/v1/human-tasks/{scenarioItem.GetProperty("taskId").GetGuid()}")).RootElement;
        task.GetProperty("steps").GetString().Should().Be("1. open the order\n2. issue a refund\nData: Order 1001");

        var stepless = await tenant.Client.PostAsJsonAsync("/api/v1/checklists", new { projectId = project.Id, template = "business-scenario", name = "x", entries = new[] { "Refund" } }, ApiFactory.Json);
        stepless.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await tenant.Client.PostAsJsonAsync("/api/v1/checklists", new { projectId = project.Id, template = "nope", name = "x", entries = new[] { "a" } }, ApiFactory.Json))
            .StatusCode.Should().Be(HttpStatusCode.BadRequest);

        var lists = JsonDocument.Parse(await tenant.Client.GetStringAsync($"/api/v1/checklists?projectId={project.Id}")).RootElement.EnumerateArray().ToList();
        lists.Should().HaveCount(2);
        var letters = lists.Single(l => l.GetProperty("name").GetString() == "Q4 letters");
        letters.GetProperty("passShare").GetDouble().Should().Be(0.5);
        letters.GetProperty("pending").GetInt32().Should().Be(10);
        letters.GetProperty("summary").GetString().Should().Be("1 of 2 decided items passed (50%); 10 still waiting.");
    }
}
