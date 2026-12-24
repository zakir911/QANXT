using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;

namespace QaNxt.IntegrationTests;

/// <summary>TSC-031, through HTTP: the coverage view counts each configured account as a role,
/// read from the stored credentials through the real service wiring, and names the ones no test
/// runs as without ever carrying a credential.</summary>
[Collection(ApiCollection.Name)]
public class RoleCoverageEndpointTests(ApiFactory factory)
{
    private sealed record IdResponse(Guid Id);

    [Fact]
    public async Task Configured_accounts_are_roles_in_coverage_and_no_credential_reaches_the_response()
    {
        var tenant = await factory.NewTenantAsync();
        var project = await (await tenant.Client.PostAsJsonAsync("/api/v1/projects", new
        {
            name = "Roles", key = $"K{Guid.NewGuid():N}"[..8].ToUpperInvariant(), description = string.Empty
        }, ApiFactory.Json)).Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json);
        var created = await tenant.Client.PostAsJsonAsync("/api/v1/applications", new
        {
            projectId = project!.Id, name = "Bank", baseUrl = "https://bank.example.test/", description = "Created by an integration test",
            authStrategy = "formLogin", loginUrl = "https://bank.example.test/login",
            credentials = new
            {
                username = "okafor", password = "primary-secret-1",
                additionalIdentities = new[] { new { label = "teller duarte", username = "duarte", password = "teller-secret-2" } }
            },
            businessRules = "rule NO_OVERDRAFT\n  on /payments\n  means A payment above the balance is refused.\n  submit amount = 999999\n  expect refused\n"
        }, ApiFactory.Json);
        created.IsSuccessStatusCode.Should().BeTrue(await created.Content.ReadAsStringAsync());
        var application = await created.Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json);

        var body = await tenant.Client.GetStringAsync($"/api/v1/applications/{application!.Id}/coverage");
        body.Should().NotContain("secret").And.NotContain("duarte\"", "only the label is shown, never the user name as a field");
        var dimensions = JsonDocument.Parse(body).RootElement.GetProperty("dimensions").EnumerateArray().ToList();
        var roles = dimensions.Single(d => d.GetProperty("dimension").GetString() == "Roles");
        roles.GetProperty("discovered").GetInt32().Should().Be(2);
        roles.GetProperty("tested").GetInt32().Should().Be(0);
        roles.GetProperty("detail").GetString().Should().EndWith(" No test runs as the primary account, teller duarte.");
        var requirements = dimensions.Single(d => d.GetProperty("dimension").GetString() == "Requirements");
        requirements.GetProperty("discovered").GetInt32().Should().Be(1);
        requirements.GetProperty("detail").GetString().Should().Contain("No test checks NO_OVERDRAFT");
    }
}
