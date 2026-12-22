using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Contracts;
using QaNxt.Domain.Enums;
using QaNxt.Infrastructure.Persistence;

namespace QaNxt.IntegrationTests;

/// <summary>
/// INT-013 to INT-015: a webhook described by its owner becomes three tests, each answered by
/// the delivery's effect, with its event ids made new on every run and its signature computed
/// at run time from a key the test only names.
/// </summary>
[Collection(ApiCollection.Name)]
public class WebhookTestGenerationTests(ApiFactory factory)
{
    private sealed record AppIdResponse(Guid Id);

    private async Task<(TestTenant Tenant, Guid ApplicationId)> ApplicationAsync()
    {
        var tenant = await factory.NewTenantAsync();
        var project = await (await tenant.Client.PostAsJsonAsync("/api/v1/projects", new
        {
            name = "Hooks", key = $"H{Guid.NewGuid():N}"[..8].ToUpperInvariant(), description = string.Empty
        }, ApiFactory.Json)).Content.ReadFromJsonAsync<ProjectResponse>(ApiFactory.Json);
        var application = await (await tenant.Client.PostAsJsonAsync("/api/v1/applications", new
        {
            projectId = project!.Id, name = "Shop", baseUrl = "https://shop.example.test/", description = string.Empty
        }, ApiFactory.Json)).Content.ReadFromJsonAsync<AppIdResponse>(ApiFactory.Json);
        return (tenant, application!.Id);
    }

    private static object Spec(bool signed = true, bool later = true, string readPath = "/api/orders/{{resource}}", string payload = "{\"id\":\"{{event}}\",\"order\":\"{{resource}}\",\"status\":\"paid\"}") => new
    {
        name = "order updated", path = "/hooks/orders", payload,
        laterPayload = later ? "{\"id\":\"{{event}}\",\"order\":\"{{resource}}\",\"status\":\"shipped\"}" : null,
        effect = new { readPath, jsonPath = "status" },
        signature = signed ? new { header = "X-Signature", secretName = "hook_key", prefix = "sha256=" } : null
    };

    [Fact]
    public async Task A_described_webhook_becomes_three_tests_asked_of_its_effect()
    {
        var (tenant, applicationId) = await ApplicationAsync();
        var response = await tenant.Client.PostAsJsonAsync($"/api/v1/testcases/webhooks/{applicationId}/generate", Spec(), ApiFactory.Json);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        json.RootElement.GetProperty("testsCreated").GetInt32().Should().Be(3);

        using var scope = factory.Services.CreateScope();
        using var _ = scope.ServiceProvider.GetRequiredService<ITenantContext>().EnterSystemContext("reading generated tests in a test");
        var db = scope.ServiceProvider.GetRequiredService<QaNxtDbContext>();
        var steps = await db.TestSteps.Where(s => s.TestCase!.ApplicationId == applicationId)
            .Select(s => new { Test = s.TestCase!.Name, s.ApiRequestJson, s.Description }).ToListAsync();

        var twice = steps.Where(s => s.Test.Contains("delivered twice")).Select(s => ApiRequestValidator.Deserialize(s.ApiRequestJson)!).ToList();
        var deliveries = twice.Where(r => r.Method == "POST").ToList();
        deliveries.Should().HaveCount(2);
        deliveries[0].Body.Should().Be(deliveries[1].Body, "the repeat is the same event").And.Contain("${unique:e1}").And.Contain("${unique:r1}");
        deliveries.Should().OnlyContain(r => r.Sign!.Secret == "${secret:hook_key}" && r.Sign.Tamper == null && r.Sign.Prefix == "sha256=");
        twice.Where(r => r.Method == "GET").Should().OnlyContain(r => r.Path == "/api/orders/${unique:r1}");

        var badSignature = steps.Where(s => s.Test.Contains("wrong signature")).Select(s => ApiRequestValidator.Deserialize(s.ApiRequestJson)!).Where(r => r.Method == "POST").ToList();
        badSignature.Select(r => r.Sign!.Tamper).Should().Equal(true, null);
        badSignature[0].Body.Should().Be(badSignature[1].Body, "the control is the same delivery signed correctly");

        var outOfOrder = steps.Where(s => s.Test.Contains("out of order")).Select(s => ApiRequestValidator.Deserialize(s.ApiRequestJson)!).ToList();
        outOfOrder.Where(r => r.Method == "POST").Select(r => r.Body!.Contains("shipped") ? "later" : "earlier")
            .Should().Equal("earlier", "later", "later", "earlier");
        outOfOrder.Where(r => r.Method == "GET").Select(r => r.Path).Should().Equal("/api/orders/${unique:ra}", "/api/orders/${unique:rb}");

        var lastCheck = await db.Assertions.Where(a => a.TestStep!.TestCase!.ApplicationId == applicationId && a.TestStep.TestCase.Name.Contains("delivered twice"))
            .OrderBy(a => a.TestStep!.Order).Select(a => new { a.Type, a.ExpectedValue, a.AttributeName, a.Negate }).ToListAsync();
        lastCheck.Should().ContainEquivalentOf(new { Type = AssertionType.ResponseJsonPathEquals, ExpectedValue = "${data:afterFirst}", AttributeName = "status", Negate = false });
    }

    [Fact]
    public async Task What_cannot_be_asked_is_named_with_the_reason()
    {
        var (tenant, applicationId) = await ApplicationAsync();
        var response = await tenant.Client.PostAsJsonAsync($"/api/v1/testcases/webhooks/{applicationId}/generate",
            Spec(signed: false, later: true, readPath: "/api/orders/count"), ApiFactory.Json);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        json.RootElement.GetProperty("testsCreated").GetInt32().Should().Be(1, "only the duplicate can be asked");
        var skipped = json.RootElement.GetProperty("outcomes").EnumerateArray()
            .Select(o => o.TryGetProperty("skippedBecause", out var why) && why.ValueKind == JsonValueKind.String ? why.GetString() : null)
            .Where(s => s is not null).ToList();
        skipped.Should().Contain(s => s!.Contains("no signature described")).And.Contain(s => s!.Contains("not read per record"));

        using var scope = factory.Services.CreateScope();
        using var _ = scope.ServiceProvider.GetRequiredService<ITenantContext>().EnterSystemContext("reading generated tests in a test");
        var db = scope.ServiceProvider.GetRequiredService<QaNxtDbContext>();
        var checks = await db.Assertions.Where(a => a.TestStep!.TestCase!.ApplicationId == applicationId)
            .Select(a => new { a.Type, a.ExpectedValue, a.Negate }).ToListAsync();
        checks.Should().ContainEquivalentOf(new { Type = AssertionType.ResponseJsonPathEquals, ExpectedValue = "${data:before}", Negate = true },
            "read globally, the first delivery must be seen to change something, or the test passes on a receiver that ignores everything");
    }

    [Fact]
    public async Task A_payload_with_a_fixed_event_id_is_refused()
    {
        var (tenant, applicationId) = await ApplicationAsync();
        var response = await tenant.Client.PostAsJsonAsync($"/api/v1/testcases/webhooks/{applicationId}/generate",
            Spec(payload: "{\"id\":\"evt_1\",\"status\":\"paid\"}"), ApiFactory.Json);
        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await response.Content.ReadAsStringAsync()).Should().Contain("{{event}}");
    }
}
