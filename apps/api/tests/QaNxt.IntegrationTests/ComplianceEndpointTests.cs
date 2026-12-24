using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Security;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;

namespace QaNxt.IntegrationTests;

/// <summary>CMP-015 through HTTP and the real database.</summary>
[Collection(ApiCollection.Name)]
public class ComplianceEndpointTests(ApiFactory factory)
{
    private sealed record IdResponse(Guid Id);

    private static Dictionary<string, JsonElement> Clauses(JsonElement report, string pack)
        => report.GetProperty("packs").EnumerateArray().Single(p => p.GetProperty("id").GetString() == pack)
            .GetProperty("clauses").EnumerateArray().ToDictionary(c => c.GetProperty("id").GetString()!);

    [Fact]
    public async Task Chosen_packs_are_judged_against_the_projects_own_findings_and_checks()
    {
        var tenant = await factory.NewTenantAsync();
        var project = await (await tenant.Client.PostAsJsonAsync("/api/v1/projects", new
        {
            name = "Compliance", key = $"C{Guid.NewGuid():N}"[..8].ToUpperInvariant(), description = string.Empty
        }, ApiFactory.Json)).Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json);
        var application = await (await tenant.Client.PostAsJsonAsync("/api/v1/applications", new
        {
            projectId = project!.Id, name = "Shop", baseUrl = "https://shop.example.test/", description = string.Empty
        }, ApiFactory.Json)).Content.ReadFromJsonAsync<IdResponse>(ApiFactory.Json);

        var none = JsonDocument.Parse(await tenant.Client.GetStringAsync($"/api/v1/projects/{project.Id}/compliance")).RootElement;
        none.GetProperty("summary").GetString().Should().StartWith("No rule pack is chosen");

        (await tenant.Client.PutAsJsonAsync($"/api/v1/projects/{project.Id}/compliance", new { packs = new[] { "gdpr", "nope" } }, ApiFactory.Json))
            .StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await tenant.Client.PutAsJsonAsync($"/api/v1/projects/{project.Id}/compliance", new { packs = new[] { "pci-dss", "gdpr" } }, ApiFactory.Json))
            .IsSuccessStatusCode.Should().BeTrue();

        using (var scope = factory.Services.CreateScope())
        {
            using var _ = scope.ServiceProvider.GetRequiredService<ITenantContext>().EnterSystemContext("integration test seeding");
            var db = scope.ServiceProvider.GetRequiredService<QaNxtDbContext>();
            // A scan still running, and one that failed, have not looked: neither counts as scanned.
            db.Add(new SecurityScan { OrganizationId = tenant.OrganizationId, ProjectId = project.Id, ApplicationId = application!.Id, Reference = "SEC-R", Status = "running", StartedAt = DateTimeOffset.UtcNow });
            db.Add(new SecurityScan { OrganizationId = tenant.OrganizationId, ProjectId = project.Id, ApplicationId = application.Id, Reference = "SEC-F", Status = "failed", StartedAt = DateTimeOffset.UtcNow.AddMinutes(-9), CompletedAt = DateTimeOffset.UtcNow.AddMinutes(-8) });
            await db.SaveChangesAsync();
        }
        var before = JsonDocument.Parse(await tenant.Client.GetStringAsync($"/api/v1/projects/{project.Id}/compliance")).RootElement;
        Clauses(before, "pci-dss")["Req. 6.2.4"].GetProperty("status").GetString().Should().Be("not-tested", "no scan has finished");

        using (var scope = factory.Services.CreateScope())
        {
            using var _ = scope.ServiceProvider.GetRequiredService<ITenantContext>().EnterSystemContext("integration test seeding");
            var db = scope.ServiceProvider.GetRequiredService<QaNxtDbContext>();
            var scan = new SecurityScan { OrganizationId = tenant.OrganizationId, ProjectId = project.Id, ApplicationId = application!.Id, Reference = "SEC-T1", Status = "completed", StartedAt = DateTimeOffset.UtcNow.AddMinutes(-5), CompletedAt = DateTimeOffset.UtcNow };
            db.Add(scan);
            SecurityFinding Finding(string category, SecurityFindingStatus status) => new()
            {
                OrganizationId = tenant.OrganizationId, ProjectId = project.Id, ApplicationId = application.Id, SecurityScanId = scan.Id,
                Fingerprint = Guid.NewGuid().ToString("N"), Reference = "F", Title = category, Category = category, TestId = "t", Status = status
            };
            db.AddRange(Finding("NoAccountLockout", SecurityFindingStatus.Confirmed), Finding("SqlInjection", SecurityFindingStatus.FalsePositive));
            var suite = new TestSuite { OrganizationId = tenant.OrganizationId, ProjectId = project.Id, Name = "Seeded" };
            db.Add(suite);
            TestCase Test(string name) => new() { OrganizationId = tenant.OrganizationId, ProjectId = project.Id, TestSuiteId = suite.Id, Name = name, Reference = $"TC-{Guid.NewGuid():N}"[..10] };
            var consent = Test("Consent box is not pre-ticked");
            var tracking = Test("No trackers before consent");
            db.AddRange(consent, tracking);
            db.Add(new TestStep { OrganizationId = tenant.OrganizationId, TestCaseId = consent.Id, Order = 1, Action = BrowserActionType.AssertNoPreTickedConsent, Description = "check" });
            db.Add(new TestStep { OrganizationId = tenant.OrganizationId, TestCaseId = tracking.Id, Order = 1, Action = BrowserActionType.AssertNoTrackingWithoutConsent, Description = "check" });
            var run = new TestRun { OrganizationId = tenant.OrganizationId, ProjectId = project.Id, Name = "r", Status = ExecutionStatus.Failed, CompletedAt = DateTimeOffset.UtcNow };
            var earlier = new TestRun { OrganizationId = tenant.OrganizationId, ProjectId = project.Id, Name = "r0", Status = ExecutionStatus.Failed, CompletedAt = DateTimeOffset.UtcNow.AddDays(-1) };
            db.AddRange(run, earlier);
            // The tracking test failed yesterday and passes now: its latest result decides.
            db.Add(new TestExecution { OrganizationId = tenant.OrganizationId, TestRunId = earlier.Id, TestCaseId = tracking.Id, Status = ExecutionStatus.Failed, CompletedAt = earlier.CompletedAt });
            db.Add(new TestExecution { OrganizationId = tenant.OrganizationId, TestRunId = run.Id, TestCaseId = tracking.Id, Status = ExecutionStatus.Passed, CompletedAt = run.CompletedAt });
            db.Add(new TestExecution { OrganizationId = tenant.OrganizationId, TestRunId = run.Id, TestCaseId = consent.Id, Status = ExecutionStatus.Failed, CompletedAt = run.CompletedAt });
            await db.SaveChangesAsync();
        }

        var report = JsonDocument.Parse(await tenant.Client.GetStringAsync($"/api/v1/projects/{project.Id}/compliance")).RootElement;
        report.GetProperty("selected").EnumerateArray().Select(s => s.GetString()).Should().Equal(["gdpr", "pci-dss"], "stored in catalogue order, whatever order they were asked in");
        var pci = Clauses(report, "pci-dss");
        pci["Req. 8.3.4"].GetProperty("status").GetString().Should().Be("failing");
        pci["Req. 8.3.4"].GetProperty("evidence").EnumerateArray().Single().GetString().Should().Be("1 open NoAccountLockout finding(s)");
        pci["Req. 6.2.4"].GetProperty("status").GetString().Should().Be("no-finding", "the SQL injection finding was judged a false positive");
        pci["Req. 10"].GetProperty("status").GetString().Should().Be("person-check");
        var gdpr = Clauses(report, "gdpr");
        gdpr["Art. 7"].GetProperty("status").GetString().Should().Be("failing", "the consent test failed");
        gdpr["Art. 6(1)(a), ePrivacy Art. 5(3)"].GetProperty("status").GetString().Should().Be("passing", "the tracking test's latest run passed");
        gdpr["Art. 17"].GetProperty("status").GetString().Should().Be("not-tested");
        gdpr["Art. 32"].GetProperty("status").GetString().Should().Be("failing", "an open lockout finding breaks security of processing");
        report.GetProperty("summary").GetString().Should().EndWith("not a legal certification.");
        report.GetProperty("packs").EnumerateArray().Single(p => p.GetProperty("id").GetString() == "pci-dss").GetProperty("version").GetString().Should().Be("PCI DSS v4.0.1 (June 2024)");
    }
}
