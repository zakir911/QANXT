using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Forms;
using QaNxt.Domain.Applications;
using QaNxt.Domain.Enums;
using QaNxt.Infrastructure.Persistence;

namespace QaNxt.IntegrationTests;

/// <summary>E2E-014: a journey inferred from a click path is filed as a draft when the owner asks to confirm them.</summary>
[Collection(ApiCollection.Name)]
public class InferredJourneyDraftTests(ApiFactory factory)
{
    private sealed record IdResponse(Guid Id);

    private async Task<(TestTenant Tenant, Guid ProjectId, Guid ApplicationId)> SeededAsync(bool confirm)
    {
        var tenant = await factory.NewTenantAsync();
        var project = await (await tenant.Client.PostAsJsonAsync("/api/v1/projects", new
        {
            name = "Journeys", key = $"J{Guid.NewGuid():N}"[..8].ToUpperInvariant(), description = string.Empty
        }, ApiFactory.Json)).Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json);
        var application = await (await tenant.Client.PostAsJsonAsync("/api/v1/applications", new
        {
            projectId = project!.Id, name = "Shop", baseUrl = "https://shop.example.test/", description = string.Empty
        }, ApiFactory.Json)).Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json);

        using var scope = factory.Services.CreateScope();
        using var _ = scope.ServiceProvider.GetRequiredService<ITenantContext>().EnterSystemContext("integration test seeding");
        var db = scope.ServiceProvider.GetRequiredService<QaNxtDbContext>();
        var app = await db.Applications.FirstAsync(a => a.Id == application!.Id);
        app.TestingConfigJson = new TestingProfile { Mode = TestingMode.Custom, Categories = [TestCategory.Workflow, TestCategory.Smoke], ConfirmInferredJourneys = confirm }.ToJson();
        var home = new ApplicationPage
        {
            OrganizationId = tenant.OrganizationId, ApplicationId = app.Id, Url = "https://shop.example.test/", NormalizedUrl = "https://shop.example.test/",
            Route = "/", Title = "Home", Kind = PageKind.Dashboard, Depth = 0, ElementCount = 1
        };
        var orders = new ApplicationPage
        {
            OrganizationId = tenant.OrganizationId, ApplicationId = app.Id, Url = "https://shop.example.test/orders", NormalizedUrl = "https://shop.example.test/orders",
            Route = "/orders", Title = "Orders", Kind = PageKind.List, Depth = 1, ElementCount = 0, ParentPageId = home.Id
        };
        db.ApplicationPages.AddRange(home, orders);
        var link = new ApplicationElement
        {
            OrganizationId = tenant.OrganizationId, ApplicationPageId = home.Id, Kind = ElementKind.Link, TagName = "a", AccessibleName = "Orders",
            AriaRole = "link", TestId = "nav-orders", IsVisible = true, CssSelector = "#nav-orders", StabilityScore = 90,
            PreferredLocatorJson = new QaNxt.Application.Contracts.LocatorDescriptor { Strategy = QaNxt.Application.Contracts.LocatorStrategy.Role, Value = "link", Name = "Orders" }.ToJson()
        };
        db.ApplicationElements.Add(link);
        db.PageTransitions.Add(new PageTransition { OrganizationId = tenant.OrganizationId, ApplicationId = app.Id, FromPageId = home.Id, ToPageId = orders.Id, TriggerElementId = link.Id });
        await db.SaveChangesAsync();
        return (tenant, project.Id, app.Id);
    }

    private async Task<List<QaNxt.Domain.Testing.TestCase>> TestsAsync(Guid applicationId)
    {
        using var scope = factory.Services.CreateScope();
        using var _ = scope.ServiceProvider.GetRequiredService<ITenantContext>().EnterSystemContext("reading tests");
        return await scope.ServiceProvider.GetRequiredService<QaNxtDbContext>().TestCases.AsNoTracking().Where(t => t.ApplicationId == applicationId).ToListAsync();
    }

    private static bool IsJourney(QaNxt.Domain.Testing.TestCase t)
        => t.Category == TestCategory.Workflow && t.Name.Contains("is reached from", StringComparison.Ordinal);

    [Fact]
    public async Task Asked_to_confirm_the_inferred_journey_is_a_draft_and_a_rejection_survives_regeneration()
    {
        var (tenant, projectId, applicationId) = await SeededAsync(confirm: true);
        var generated = await tenant.Client.PostAsJsonAsync($"/api/v1/applications/{applicationId}/form-tests/generate", new { }, ApiFactory.Json);
        var body = await generated.Content.ReadAsStringAsync();
        generated.IsSuccessStatusCode.Should().BeTrue(body);
        body.Should().Contain("filed as drafts");

        var tests = await TestsAsync(applicationId);
        var journey = tests.Should().ContainSingle(t => IsJourney(t), "the click path from Home to Orders is one inferred journey").Subject;
        journey.Lifecycle.Should().Be(TestCaseLifecycle.Draft);
        tests.Where(t => !IsJourney(t)).Should().NotBeEmpty().And.OnlyContain(t => t.Lifecycle == TestCaseLifecycle.Active, "only inferred journeys wait for a person");

        // Rejected by a person, then the application is regenerated: it stays rejected.
        (await tenant.Client.PostAsJsonAsync($"/api/v1/test-cases/{journey.Id}/lifecycle", new { lifecycle = TestCaseLifecycle.Archived }, ApiFactory.Json))
            .IsSuccessStatusCode.Should().BeTrue();
        var again = await tenant.Client.PostAsJsonAsync($"/api/v1/applications/{applicationId}/form-tests/generate", new { }, ApiFactory.Json);
        (await again.Content.ReadAsStringAsync()).Should().NotContain("filed as drafts");
        (await TestsAsync(applicationId)).Single(t => t.Id == journey.Id).Lifecycle.Should().Be(TestCaseLifecycle.Archived);
    }

    [Fact]
    public async Task Without_the_option_the_inferred_journey_is_active_as_before()
    {
        var (tenant, _, applicationId) = await SeededAsync(confirm: false);
        (await tenant.Client.PostAsJsonAsync($"/api/v1/applications/{applicationId}/form-tests/generate", new { }, ApiFactory.Json))
            .StatusCode.Should().Be(HttpStatusCode.OK);
        (await TestsAsync(applicationId)).Single(IsJourney).Lifecycle.Should().Be(TestCaseLifecycle.Active);
    }
}
