using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Testing;

namespace QaNxt.Application.Visual;

public sealed record VisualBaselineSummary(
    Guid Id, Guid ProjectId, Guid TestCaseId, string TestCaseName, string Name, BrowserType Browser,
    int ViewportWidth, int ViewportHeight, int Width, int Height, bool Approved,
    Guid? ApprovedByUserId, DateTimeOffset? ApprovedAt, Guid? SourceTestRunId, DateTimeOffset? UpdatedAt);

public interface IVisualBaselineService
{
    Task<IReadOnlyList<VisualBaselineSummary>> ListAsync(Guid projectId, bool? approved, CancellationToken ct = default);
    Task<Result<VisualBaselineSummary>> ApproveAsync(Guid id, CancellationToken ct = default);
    Task<Result<Stream>> ImageAsync(Guid id, CancellationToken ct = default);
}

/// <summary>
/// Accepting a visual baseline: the step that turns "what the page first happened to look like"
/// into "what somebody decided it should look like".
///
/// A run never does this. The first capture becomes a baseline because there was nothing to
/// compare with, and a match against it says only that the page has not changed since. A person
/// approving it is what lets a match mean the page looks as agreed. Approval is attributable and
/// recorded in the trail, and it lasts until a new image replaces the baseline, at which point it
/// is cleared: an approval covers the picture its approver saw.
/// </summary>
public sealed class VisualBaselineService : IVisualBaselineService
{
    private readonly IQaNxtDbContext _db;
    private readonly ICurrentUser _currentUser;
    private readonly IClock _clock;
    private readonly IAuditLogger _audit;
    private readonly IArtifactStore _artifacts;

    public VisualBaselineService(IQaNxtDbContext db, ICurrentUser currentUser, IClock clock,
        IAuditLogger audit, IArtifactStore artifacts)
    {
        _db = db; _currentUser = currentUser; _clock = clock; _audit = audit; _artifacts = artifacts;
    }

    public async Task<IReadOnlyList<VisualBaselineSummary>> ListAsync(Guid projectId, bool? approved, CancellationToken ct = default)
    {
        var query = _db.VisualBaselines.Where(v => v.ProjectId == projectId);
        if (approved is true) query = query.Where(v => v.ApprovedByUserId != null);
        if (approved is false) query = query.Where(v => v.ApprovedByUserId == null);
        var rows = await query
            .Select(v => new { v, TestCaseName = v.TestCase != null ? v.TestCase.Name : string.Empty })
            .ToListAsync(ct);
        // Unapproved first: they are the ones waiting on somebody.
        return rows
            .OrderBy(r => r.v.ApprovedByUserId != null)
            .ThenBy(r => r.TestCaseName, StringComparer.OrdinalIgnoreCase)
            .ThenBy(r => r.v.Name, StringComparer.OrdinalIgnoreCase)
            .Select(r => Map(r.v, r.TestCaseName))
            .ToList();
    }

    public async Task<Result<VisualBaselineSummary>> ApproveAsync(Guid id, CancellationToken ct = default)
    {
        var baseline = await _db.VisualBaselines.Include(v => v.TestCase).FirstOrDefaultAsync(v => v.Id == id, ct);
        if (baseline is null) return Error.NotFound("The visual baseline");
        if (_currentUser.UserId is null) return Error.Unauthorized("Approving a baseline needs a signed-in person.");
        if (baseline.ApprovedByUserId is not null)
            return Error.Conflict("already_approved", "This baseline has already been approved.");

        baseline.ApprovedByUserId = _currentUser.UserId;
        baseline.ApprovedAt = _clock.UtcNow;
        await _db.SaveChangesAsync(ct);

        await _audit.LogAsync(AuditAction.VisualBaselineApproved, nameof(VisualBaseline), baseline.Id,
            $"Visual baseline '{baseline.Name}' of '{baseline.TestCase?.Name}' approved at "
            + $"{baseline.ViewportWidth}x{baseline.ViewportHeight} in {baseline.Browser}.",
            projectId: baseline.ProjectId, ct: ct);

        return Result<VisualBaselineSummary>.Success(Map(baseline, baseline.TestCase?.Name ?? string.Empty));
    }

    public async Task<Result<Stream>> ImageAsync(Guid id, CancellationToken ct = default)
    {
        var key = await _db.VisualBaselines.Where(v => v.Id == id).Select(v => v.StorageKey).FirstOrDefaultAsync(ct);
        if (key is null) return Error.NotFound("The visual baseline");
        var content = await _artifacts.GetAsync(key, ct);
        return content is null
            ? Error.NotFound("The baseline's image")
            : Result<Stream>.Success(content);
    }

    private static VisualBaselineSummary Map(VisualBaseline v, string testCaseName) => new(
        v.Id, v.ProjectId, v.TestCaseId, testCaseName, v.Name, v.Browser, v.ViewportWidth, v.ViewportHeight,
        v.Width, v.Height, v.ApprovedByUserId is not null, v.ApprovedByUserId, v.ApprovedAt,
        v.SourceTestRunId, v.UpdatedAt);
}
