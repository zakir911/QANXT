using Microsoft.AspNetCore.Mvc;
using QaNxt.Api.Authorization;
using QaNxt.Application.Compliance;
using QaNxt.Application.Security;

namespace QaNxt.Api.Controllers;

/// <summary>CMP-015: choose the compliance rules that apply, and read each clause against what was tested.</summary>
[Route("api/v1/compliance")]
[RequirePermission(Permissions.ProjectRead)]
public sealed class ComplianceController : ApiControllerBase
{
    private readonly IComplianceService _compliance;
    public ComplianceController(IComplianceService compliance) => _compliance = compliance;

    /// <summary>Every rule pack, with its edition and clauses.</summary>
    [HttpGet("packs")]
    public IActionResult Packs() => Ok(_compliance.Catalogue());

    /// <summary>Choose the packs that apply to a project. An empty list chooses none.</summary>
    [HttpPut("~/api/v1/projects/{projectId:guid}/compliance")]
    [RequirePermission(Permissions.ProjectWrite)]
    public async Task<IActionResult> Select(Guid projectId, [FromBody] SelectPacksRequest request, CancellationToken ct)
        => FromResult(await _compliance.SelectAsync(projectId, request, ct));

    /// <summary>Each chosen pack's clauses, judged against the project's findings and browser checks.</summary>
    [HttpGet("~/api/v1/projects/{projectId:guid}/compliance")]
    public async Task<IActionResult> Report(Guid projectId, CancellationToken ct)
        => FromResult(await _compliance.ReportAsync(projectId, ct));
}
