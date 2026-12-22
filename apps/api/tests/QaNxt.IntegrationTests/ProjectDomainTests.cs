using System.Net;
using System.Net.Http.Json;
using FluentAssertions;

namespace QaNxt.IntegrationTests;

/// <summary>A project is asked which business domain its application belongs to (banking,
/// logistics, ...) when it is created, from a list the API serves so the form and the
/// validation cannot disagree.</summary>
[Collection(ApiCollection.Name)]
public class ProjectDomainTests(ApiFactory factory)
{
    private sealed record DomainResponse(string Key, string Label);
    private sealed record ProjectWithDomain(Guid Id, string Name, string? Domain);

    private static object Create(string? domain) => new
    {
        name = "Domain Site", key = $"D{Guid.NewGuid():N}"[..8].ToUpperInvariant(), description = string.Empty, domain
    };

    [Fact]
    public async Task The_list_of_domains_is_served_and_includes_banking_logistics_and_other()
    {
        var tenant = await factory.NewTenantAsync();
        var domains = await tenant.Client.GetFromJsonAsync<List<DomainResponse>>("/api/v1/projects/domains", ApiFactory.Json);
        domains!.Select(d => d.Key).Should().Contain(new[] { "banking", "logistics", "healthcare", "other" });
        domains.Select(d => d.Key).Should().OnlyHaveUniqueItems();
    }

    [Fact]
    public async Task A_project_keeps_the_domain_it_was_created_with_and_it_can_be_changed()
    {
        var tenant = await factory.NewTenantAsync();
        var created = await tenant.Client.PostAsJsonAsync("/api/v1/projects", Create("Banking"), ApiFactory.Json);
        created.StatusCode.Should().Be(HttpStatusCode.Created);
        var project = await created.Content.ReadFromJsonAsync<ProjectWithDomain>(ApiFactory.Json);
        project!.Domain.Should().Be("banking");

        var listed = await tenant.Client.GetFromJsonAsync<List<ProjectWithDomain>>("/api/v1/projects", ApiFactory.Json);
        listed!.Single(p => p.Id == project.Id).Domain.Should().Be("banking");

        var updated = await tenant.Client.PatchAsJsonAsync($"/api/v1/projects/{project.Id}", new { domain = "logistics" }, ApiFactory.Json);
        updated.StatusCode.Should().Be(HttpStatusCode.OK);
        (await updated.Content.ReadFromJsonAsync<ProjectWithDomain>(ApiFactory.Json))!.Domain.Should().Be("logistics");
    }

    [Fact]
    public async Task A_domain_not_on_the_list_is_refused_and_none_at_all_is_still_accepted()
    {
        var tenant = await factory.NewTenantAsync();
        var refused = await tenant.Client.PostAsJsonAsync("/api/v1/projects", Create("astrology"), ApiFactory.Json);
        refused.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await refused.Content.ReadAsStringAsync()).Should().Contain("astrology");

        // Older clients, the CLI and scripts create projects without a domain.
        var accepted = await tenant.Client.PostAsJsonAsync("/api/v1/projects", Create(null), ApiFactory.Json);
        accepted.StatusCode.Should().Be(HttpStatusCode.Created);
        (await accepted.Content.ReadFromJsonAsync<ProjectWithDomain>(ApiFactory.Json))!.Domain.Should().BeNull();
    }
}
