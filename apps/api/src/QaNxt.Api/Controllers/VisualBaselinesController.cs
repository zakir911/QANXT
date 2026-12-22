using Microsoft.AspNetCore.Mvc;
using QaNxt.Api.Authorization;
using QaNxt.Application.Security;
using QaNxt.Application.Visual;

namespace QaNxt.Api.Controllers;

/// <summary>Reviewing and approving the appearance visual checks are held to.</summary>
[RequirePermission(Permissions.TestRead)]
public sealed class VisualBaselinesController : ApiControllerBase
{
    private readonly IVisualBaselineService _baselines;
    public VisualBaselinesController(IVisualBaselineService baselines) => _baselines = baselines;

    /// <summary>A project's baselines, the ones nobody has approved first.</summary>
    [HttpGet]
    public async Task<IActionResult> List([FromQuery] Guid projectId, [FromQuery] bool? approved, CancellationToken ct)
        => Ok(await _baselines.ListAsync(projectId, approved, ct));

    /// <summary>The baseline's image, so the person approving it sees what they are agreeing to.</summary>
    [HttpGet("{id:guid}/image")]
    public async Task<IActionResult> Image(Guid id, CancellationToken ct)
        => FromResult(await _baselines.ImageAsync(id, ct), stream => File(stream, "image/png"));

    /// <summary>Accepts the baseline as the appearance later runs are compared with.</summary>
    [HttpPost("{id:guid}/approve")]
    [RequirePermission(Permissions.TestWrite)]
    public async Task<IActionResult> Approve(Guid id, CancellationToken ct)
        => FromResult(await _baselines.ApproveAsync(id, ct));
}
