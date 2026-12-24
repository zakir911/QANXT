using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Applications;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;

namespace QaNxt.Application.Applications;

/// <summary>TSC-005: a person's correction to one discovered page. Every field is optional;
/// null leaves it as it is. An empty display name clears it. Removing needs a reason.</summary>
public sealed record CorrectPageRequest(string? DisplayName = null, bool? Removed = null, string? Reason = null);

public sealed record PageCorrection(Guid Id, string Route, string Title, string? DisplayName,
    DateTimeOffset? RemovedAt, string? RemovedReason);

public static class PageQueries
{
    /// <summary>Pages nobody took off the map: what tests, scans and coverage are planned from.</summary>
    public static IQueryable<ApplicationPage> Active(this IQueryable<ApplicationPage> pages)
        => pages.Where(p => p.RemovedAt == null);
}

public interface IPageCorrectionService
{
    Task<Result<PageCorrection>> CorrectAsync(Guid applicationId, Guid pageId, CorrectPageRequest request, CancellationToken ct = default);
}

public sealed class PageCorrectionService : IPageCorrectionService
{
    private readonly IQaNxtDbContext _db;
    private readonly IClock _clock;
    private readonly ICurrentUser _user;
    private readonly IAuditLogger _audit;

    public PageCorrectionService(IQaNxtDbContext db, IClock clock, ICurrentUser user, IAuditLogger audit)
    {
        _db = db; _clock = clock; _user = user; _audit = audit;
    }

    public async Task<Result<PageCorrection>> CorrectAsync(Guid applicationId, Guid pageId, CorrectPageRequest request, CancellationToken ct = default)
    {
        var page = await _db.ApplicationPages.FirstOrDefaultAsync(p => p.Id == pageId && p.ApplicationId == applicationId, ct);
        if (page is null) return Error.NotFound("The page");
        var application = await _db.Applications.FirstAsync(a => a.Id == applicationId, ct);

        var changes = new List<string>();
        if (request.DisplayName is not null)
        {
            var name = request.DisplayName.Trim();
            if (name.Length > 200) return Error.Validation("A page name can be at most 200 characters.");
            var next = name.Length == 0 ? null : name;
            if (next != page.DisplayName)
            {
                changes.Add(next is null ? $"name cleared (was \"{page.DisplayName}\")" : $"renamed to \"{next}\"");
                page.DisplayName = next;
            }
        }
        if (request.Removed is true && page.RemovedAt is null)
        {
            var reason = request.Reason?.Trim();
            if (string.IsNullOrEmpty(reason))
                return Error.Validation("Say why the page is being removed: it will get no tests and no security scan.");
            if (reason.Length > 500) return Error.Validation("A reason can be at most 500 characters.");
            page.RemovedAt = _clock.UtcNow;
            page.RemovedReason = reason;
            page.RemovedByUserId = _user.UserId;
            changes.Add($"removed from the map: {reason}");
        }
        else if (request.Removed is false && page.RemovedAt is not null)
        {
            page.RemovedAt = null;
            page.RemovedReason = null;
            page.RemovedByUserId = null;
            changes.Add("restored to the map");
        }

        if (changes.Count > 0)
        {
            await _db.SaveChangesAsync(ct);
            await _audit.LogAsync(AuditAction.ApplicationUpdated, nameof(ApplicationPage), page.Id,
                $"Page {page.Route} of '{application.Name}': {string.Join("; ", changes)}.",
                projectId: application.ProjectId, ct: ct);
        }
        return Result<PageCorrection>.Success(new PageCorrection(page.Id, page.Route, page.Title, page.DisplayName, page.RemovedAt, page.RemovedReason));
    }
}
