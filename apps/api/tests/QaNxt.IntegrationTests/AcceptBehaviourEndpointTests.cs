using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;

namespace QaNxt.IntegrationTests;

/// <summary>REG-010 through HTTP and the real database.</summary>
[Collection(ApiCollection.Name)]
public class AcceptBehaviourEndpointTests(ApiFactory factory)
{
    private sealed record IdResponse(Guid Id);

    [Fact]
    public async Task A_failing_text_check_is_accepted_through_the_api_and_versioned()
    {
        var tenant = await factory.NewTenantAsync();
        var project = await (await tenant.Client.PostAsJsonAsync("/api/v1/projects", new
        {
            name = "Behaviour", key = $"K{Guid.NewGuid():N}"[..8].ToUpperInvariant(), description = string.Empty
        }, ApiFactory.Json)).Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json);

        Guid actionId, testId;
        using (var scope = factory.Services.CreateScope())
        {
            using var _ = scope.ServiceProvider.GetRequiredService<ITenantContext>().EnterSystemContext("integration test seeding");
            var db = scope.ServiceProvider.GetRequiredService<QaNxtDbContext>();
            var suite = new TestSuite { OrganizationId = tenant.OrganizationId, ProjectId = project!.Id, Name = "Seeded" };
            var test = new TestCase { OrganizationId = tenant.OrganizationId, ProjectId = project.Id, TestSuiteId = suite.Id, Name = "Heading", Reference = $"TC-{Guid.NewGuid():N}"[..10] };
            var step = new TestStep { OrganizationId = tenant.OrganizationId, TestCaseId = test.Id, Order = 1, Description = "Heading", Action = BrowserActionType.AssertText, Value = "Total" };
            var run = new TestRun { OrganizationId = tenant.OrganizationId, ProjectId = project.Id, Name = "r", Status = ExecutionStatus.Failed };
            var execution = new TestExecution { OrganizationId = tenant.OrganizationId, TestRunId = run.Id, TestCaseId = test.Id, Status = ExecutionStatus.Failed };
            var action = new TestAction { OrganizationId = tenant.OrganizationId, TestExecutionId = execution.Id, TestStepId = step.Id, Order = 1, Action = BrowserActionType.AssertText,
                Status = ExecutionStatus.Failed, ErrorMessage = "Expected the element to contain \"Total\" but it read \"Total (incl. VAT)\" (waited 5000ms)." };
            db.AddRange(suite, test, step, run, execution, action);
            await db.SaveChangesAsync();
            actionId = action.Id;
            testId = test.Id;
        }

        (await tenant.Client.PostAsJsonAsync($"/api/v1/test-actions/{actionId}/accept-behaviour", new { reason = "" }, ApiFactory.Json))
            .StatusCode.Should().Be(HttpStatusCode.BadRequest);
        var accepted = await tenant.Client.PostAsJsonAsync($"/api/v1/test-actions/{actionId}/accept-behaviour", new { reason = "CR-118" }, ApiFactory.Json);
        accepted.IsSuccessStatusCode.Should().BeTrue(await accepted.Content.ReadAsStringAsync());
        (await tenant.Client.GetStringAsync($"/api/v1/testcases/{testId}")).Should().Contain("Total (incl. VAT)");
        (await tenant.Client.PostAsJsonAsync($"/api/v1/test-actions/{Guid.NewGuid()}/accept-behaviour", new { reason = "x" }, ApiFactory.Json))
            .StatusCode.Should().Be(HttpStatusCode.NotFound);
    }
}
