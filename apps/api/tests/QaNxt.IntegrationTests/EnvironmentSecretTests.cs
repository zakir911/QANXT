using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using QaNxt.Application.Abstractions;
using QaNxt.Infrastructure.Persistence;

namespace QaNxt.IntegrationTests;

/// <summary>
/// A run reads <c>${secret:name}</c> from the environment, and nothing could write one: a test
/// naming a signing key failed with "not configured" and there was no way to configure it.
/// </summary>
[Collection(ApiCollection.Name)]
public class EnvironmentSecretTests(ApiFactory factory)
{
    private sealed record IdResponse(Guid Id);

    private async Task<(TestTenant Tenant, Guid EnvironmentId)> EnvironmentAsync()
    {
        var tenant = await factory.NewTenantAsync();
        var project = await (await tenant.Client.PostAsJsonAsync("/api/v1/projects", new
        {
            name = "Keys", key = $"K{Guid.NewGuid():N}"[..8].ToUpperInvariant(), description = string.Empty
        }, ApiFactory.Json)).Content.ReadFromJsonAsync<ProjectResponse>(ApiFactory.Json);
        var created = await tenant.Client.PostAsJsonAsync("/api/v1/environments", new
        {
            projectId = project!.Id, name = "QA", key = "qa", kind = "qa", baseUrl = "https://shop.example.test"
        }, ApiFactory.Json);
        created.StatusCode.Should().Be(HttpStatusCode.OK, await created.Content.ReadAsStringAsync());
        return (tenant, (await created.Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json))!.Id);
    }

    [Fact]
    public async Task A_secret_goes_in_encrypted_and_only_its_name_comes_out()
    {
        var (tenant, environmentId) = await EnvironmentAsync();
        const string value = "hook-key-4c1d9e7a2b";
        var set = await tenant.Client.PutAsJsonAsync($"/api/v1/environments/{environmentId}/secrets/hook_key", new { value }, ApiFactory.Json);
        set.StatusCode.Should().Be(HttpStatusCode.OK, await set.Content.ReadAsStringAsync());
        var body = await set.Content.ReadAsStringAsync();
        body.Should().NotContain(value);
        await tenant.Client.PutAsJsonAsync($"/api/v1/environments/{environmentId}/secrets/api_key", new { value = "second" }, ApiFactory.Json);

        var listed = await tenant.Client.GetStringAsync($"/api/v1/environments/{environmentId}/secrets");
        listed.Should().NotContain(value).And.NotContain("second");
        JsonDocument.Parse(listed).RootElement.GetProperty("names").EnumerateArray().Select(n => n.GetString()).Should().Equal("api_key", "hook_key");

        using var scope = factory.Services.CreateScope();
        using var _ = scope.ServiceProvider.GetRequiredService<ITenantContext>().EnterSystemContext("reading stored secrets in a test");
        var db = scope.ServiceProvider.GetRequiredService<QaNxtDbContext>();
        var stored = await db.Environments.Where(e => e.Id == environmentId).Select(e => e.EncryptedSecretsJson).SingleAsync();
        stored.Should().NotBeNullOrEmpty().And.NotContain(value, "the value is encrypted at rest");
        scope.ServiceProvider.GetRequiredService<ISecretProtector>().Unprotect(stored!).Should().Contain(value, "and is what a run will decrypt");

        var removed = await tenant.Client.DeleteAsync($"/api/v1/environments/{environmentId}/secrets/api_key");
        removed.StatusCode.Should().Be(HttpStatusCode.OK);
        JsonDocument.Parse(await removed.Content.ReadAsStringAsync()).RootElement.GetProperty("names").EnumerateArray()
            .Select(n => n.GetString()).Should().Equal("hook_key");
        (await tenant.Client.DeleteAsync($"/api/v1/environments/{environmentId}/secrets/api_key")).StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Theory]
    [InlineData("app_password", "sign-in credentials")]
    [InlineData("has space", "letters, digits")]
    public async Task A_name_a_test_could_not_reference_or_a_sign_in_already_supplies_is_refused(string name, string reason)
    {
        var (tenant, environmentId) = await EnvironmentAsync();
        var response = await tenant.Client.PutAsJsonAsync($"/api/v1/environments/{environmentId}/secrets/{Uri.EscapeDataString(name)}", new { value = "x" }, ApiFactory.Json);
        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await response.Content.ReadAsStringAsync()).Should().Contain(reason);
    }
}
