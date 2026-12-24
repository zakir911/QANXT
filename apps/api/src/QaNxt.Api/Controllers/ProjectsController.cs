using QaNxt.Api.Authorization;
using QaNxt.Application.Projects;
using QaNxt.Application.Security;
using QaNxt.Application.Testing;
using Microsoft.AspNetCore.Mvc;

namespace QaNxt.Api.Controllers;

[RequirePermission(Permissions.ProjectRead)]
public sealed class ProjectsController : ApiControllerBase
{
    private readonly IProjectService _projects;
    public ProjectsController(IProjectService projects) => _projects = projects;

    /// <summary>Projects in the caller's organization, with rollup counts.</summary>
    [HttpGet]
    public async Task<IActionResult> List(CancellationToken ct) => Ok(await _projects.ListAsync(ct));

    /// <summary>The business domains a project can belong to, for the dropdown on the create form.</summary>
    [HttpGet("domains")]
    public IActionResult Domains() => Ok(QaNxt.Domain.Projects.BusinessDomains.All);

    [HttpGet("{id:guid}")]
    public async Task<IActionResult> Get(Guid id, CancellationToken ct) => FromResult(await _projects.GetAsync(id, ct));

    [HttpPost]
    [RequirePermission(Permissions.ProjectWrite)]
    public async Task<IActionResult> Create([FromBody] CreateProjectRequest request, CancellationToken ct)
    {
        var result = await _projects.CreateAsync(request, ct);
        return FromResult(result, detail => CreatedAtAction(nameof(Get), new { id = detail.Id }, detail));
    }

    [HttpPatch("{id:guid}")]
    [RequirePermission(Permissions.ProjectWrite)]
    public async Task<IActionResult> Update(Guid id, [FromBody] UpdateProjectRequest request, CancellationToken ct)
        => FromResult(await _projects.UpdateAsync(id, request, ct));

    /// <summary>Soft-deletes a project; historical runs and evidence are retained.</summary>
    [HttpDelete("{id:guid}")]
    [RequirePermission(Permissions.ProjectDelete)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct) => FromResult(await _projects.DeleteAsync(id, ct));

    /// <summary>UAT-003: the requirements the business stated for this project, with owners.</summary>
    [HttpGet("{id:guid}/requirements")]
    [RequirePermission(Permissions.TestRead)]
    public async Task<IActionResult> Requirements(Guid id, [FromServices] IRequirementsService requirements, CancellationToken ct)
        => FromResult(await requirements.ListAsync(id, ct));

    /// <summary>UAT-003: adds or updates requirements from CSV text with key, title and owner columns.</summary>
    [HttpPost("{id:guid}/requirements/import")]
    [RequirePermission(Permissions.TestWrite)]
    public async Task<IActionResult> ImportRequirements(Guid id, [FromBody] ImportRequirementsRequest request,
        [FromServices] IRequirementsService requirements, CancellationToken ct)
        => FromResult(await requirements.ImportAsync(id, request.Csv, ct));

    /// <summary>UAT-003: each requirement with the tests that name it, and the tests naming one nobody stated.</summary>
    [HttpGet("{id:guid}/requirements/traceability")]
    [RequirePermission(Permissions.TestRead)]
    public async Task<IActionResult> RequirementTraceability(Guid id, [FromServices] IRequirementsService requirements, CancellationToken ct)
        => FromResult(await requirements.TraceabilityAsync(id, ct));
}

public sealed record ImportRequirementsRequest(string Csv);
