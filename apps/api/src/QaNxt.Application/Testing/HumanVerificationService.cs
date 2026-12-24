using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Security;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Testing;

namespace QaNxt.Application.Testing;

public sealed record HumanTaskView(
    Guid Id, Guid ProjectId, Guid? ApplicationId, Guid? FormId, string? FormName, Guid? TestCaseId, string Title, string Category,
    string Reason, string Steps, string ExpectedResult, HumanTaskStatus Status, string? Comments,
    IReadOnlyList<HumanTaskEvidence> Evidence, string Origin, Guid? CompletedByUserId, DateTimeOffset? CompletedAt, DateTimeOffset CreatedAt);

public sealed record HumanTaskEvidence(string StorageKey, string Name, string ContentType, long SizeBytes, DateTimeOffset UploadedAt);

public sealed record CreateHumanTaskRequest(Guid ProjectId, Guid? ApplicationId, string Title, TestCategory Category,
    string Reason, string Steps, string ExpectedResult, Guid? TestCaseId);

/// <summary>TSC-052: a person saying the tool's reason for a gap is wrong, and why.</summary>
public sealed record DisputeGapRequest(string Reason);

public sealed record RecordHumanVerdictRequest(HumanTaskStatus Status, string? Comments);

/// <summary>UAT-011: a person's release decision for one build. <paramref name="TestRunId"/> is
/// the run it rests on; when omitted, the project's latest finished run for that build, or failing
/// that its latest finished run.</summary>
public sealed record ReleaseSignOffRequest(Guid ProjectId, string Build, bool Approved, string? Comments, Guid? TestRunId = null);

public sealed record ReleaseSignOffView(Guid Id, Guid ProjectId, string Build, string Decision, string? Comments,
    Guid SignedByUserId, string SignedBy, DateTimeOffset SignedAt, Guid? TestRunId, string RunSummary);

public interface IHumanVerificationService
{
    Task<IReadOnlyList<HumanTaskView>> ListAsync(Guid projectId, Guid? applicationId, HumanTaskStatus? status, CancellationToken ct = default);
    Task<Result<HumanTaskView>> GetAsync(Guid id, CancellationToken ct = default);
    Task<Result<HumanTaskView>> CreateAsync(CreateHumanTaskRequest request, CancellationToken ct = default);
    Task<Result<HumanTaskView>> RecordVerdictAsync(Guid id, RecordHumanVerdictRequest request, CancellationToken ct = default);
    Task<Result<HumanTaskView>> AttachEvidenceAsync(Guid id, string fileName, string contentType, Stream content, CancellationToken ct = default);
    Task<Result<HumanTaskView>> DisputeGapAsync(Guid gapId, DisputeGapRequest request, CancellationToken ct = default);
    Task<Result<ReleaseSignOffView>> SignOffReleaseAsync(ReleaseSignOffRequest request, CancellationToken ct = default);
    Task<IReadOnlyList<ReleaseSignOffView>> ListSignOffsAsync(Guid projectId, CancellationToken ct = default);
}

/// <summary>The checks only a person can make, done and recorded like any other result.
///
/// A task carries why a machine could not decide it, what to do and what should happen. Its
/// verdict is a person's, recorded with who gave it and when, with evidence they attach. A
/// verdict is never changed by regeneration or by anything else the platform does.</summary>
public sealed class HumanVerificationService : IHumanVerificationService
{
    private static readonly string[] AllowedEvidence = { "image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", "text/plain", "video/webm", "video/mp4" };
    private const long MaxEvidenceBytes = 25 * 1024 * 1024;

    private readonly IQaNxtDbContext _db;
    private readonly ICurrentUser _currentUser;
    private readonly IClock _clock;
    private readonly IAuditLogger _audit;
    private readonly IArtifactStore _store;

    public HumanVerificationService(IQaNxtDbContext db, ICurrentUser currentUser, IClock clock, IAuditLogger audit, IArtifactStore store)
    {
        _db = db;
        _currentUser = currentUser;
        _clock = clock;
        _audit = audit;
        _store = store;
    }

    public async Task<IReadOnlyList<HumanTaskView>> ListAsync(Guid projectId, Guid? applicationId, HumanTaskStatus? status, CancellationToken ct = default)
    {
        // A release sign-off is listed with the sign-offs, not as a check waiting for a person.
        var query = _db.HumanVerificationTasks.Where(t => t.ProjectId == projectId && t.Origin != ReleaseSignOffOrigin);
        if (applicationId is not null) query = query.Where(t => t.ApplicationId == applicationId);
        if (status is not null) query = query.Where(t => t.Status == status);
        var tasks = await query.OrderBy(t => t.Status).ThenBy(t => t.Category).ThenBy(t => t.Title).ToListAsync(ct);
        var formIds = tasks.Where(t => t.ApplicationFormId != null).Select(t => t.ApplicationFormId!.Value).Distinct().ToList();
        var names = await _db.ApplicationForms.Where(f => formIds.Contains(f.Id)).ToDictionaryAsync(f => f.Id, f => f.Name, ct);
        return tasks.Select(t => View(t, t.ApplicationFormId is { } id && names.TryGetValue(id, out var n) ? n : null)).ToList();
    }

    public async Task<Result<HumanTaskView>> GetAsync(Guid id, CancellationToken ct = default)
    {
        var task = await _db.HumanVerificationTasks.FirstOrDefaultAsync(t => t.Id == id, ct);
        if (task is null) return Error.NotFound("The verification task");
        var name = task.ApplicationFormId is null ? null : await _db.ApplicationForms.Where(f => f.Id == task.ApplicationFormId).Select(f => f.Name).FirstOrDefaultAsync(ct);
        return Result<HumanTaskView>.Success(View(task, name));
    }

    public async Task<Result<HumanTaskView>> CreateAsync(CreateHumanTaskRequest request, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(request.Title)) return Error.Validation("A task needs a title.");
        if (!await _db.Projects.AnyAsync(p => p.Id == request.ProjectId, ct)) return Error.NotFound("The project");
        var task = new HumanVerificationTask
        {
            ProjectId = request.ProjectId, ApplicationId = request.ApplicationId, TestCaseId = request.TestCaseId,
            Title = Truncate(request.Title.Trim(), 300), Category = request.Category, Reason = Truncate(request.Reason ?? string.Empty, 2000),
            Steps = Truncate(request.Steps ?? string.Empty, 4000), ExpectedResult = Truncate(request.ExpectedResult ?? string.Empty, 2000),
            Origin = "manual", CreatedAt = _clock.UtcNow
        };
        _db.HumanVerificationTasks.Add(task);
        await _db.SaveChangesAsync(ct);
        return Result<HumanTaskView>.Success(View(task, null));
    }

    public async Task<Result<HumanTaskView>> RecordVerdictAsync(Guid id, RecordHumanVerdictRequest request, CancellationToken ct = default)
    {
        var task = await _db.HumanVerificationTasks.FirstOrDefaultAsync(t => t.Id == id, ct);
        if (task is null) return Error.NotFound("The verification task");
        if (request.Status is HumanTaskStatus.Failed && string.IsNullOrWhiteSpace(request.Comments))
            return Error.Validation("Say what was wrong. A failed verification without a comment cannot be acted on.");

        task.Status = request.Status;
        task.Comments = request.Comments is null ? task.Comments : Truncate(request.Comments.Trim(), 4000);
        task.CompletedByUserId = request.Status == HumanTaskStatus.Pending ? null : _currentUser.UserId;
        task.CompletedAt = request.Status == HumanTaskStatus.Pending ? null : _clock.UtcNow;
        await _db.SaveChangesAsync(ct);
        await _audit.LogAsync(AuditAction.TestCaseUpdated, nameof(HumanVerificationTask), task.Id,
            $"Human verification \"{task.Title}\" recorded as {request.Status}.", projectId: task.ProjectId, ct: ct);
        return await GetAsync(id, ct);
    }

    /// <summary>TSC-052: a person disputes the reason the tool gave for a gap, and the gap
    /// becomes a review task carrying both reasons.
    ///
    /// The dispute does not change the gap or the coverage figure: whether the tool was wrong
    /// is what the review decides, and a figure that moved on an objection alone would let
    /// anyone talk a gap away. It is filed against the gap's identity rather than its row, so
    /// regeneration neither loses it nor files it twice, and a second dispute of a gap still
    /// under review adds to that review instead of opening another.</summary>
    public async Task<Result<HumanTaskView>> DisputeGapAsync(Guid gapId, DisputeGapRequest request, CancellationToken ct = default)
    {
        if (_currentUser.UserId is not { } userId)
            return Error.Forbidden("A gap is disputed by a signed-in person, so the review knows whom to ask.");
        var why = (request.Reason ?? string.Empty).Trim();
        if (why.Length == 0) return Error.Validation("Say why the reason is wrong, so the review has something to check.");
        var gap = await _db.CoverageGaps.FirstOrDefaultAsync(g => g.Id == gapId, ct);
        if (gap is null) return Error.NotFound("The gap");

        var who = await _db.Users.Where(u => u.Id == userId).Select(u => u.DisplayName).FirstOrDefaultAsync(ct) ?? _currentUser.Email ?? "A person";
        var key = CoverageGapIdentity.Key(gap);
        var open = await _db.HumanVerificationTasks.FirstOrDefaultAsync(t => t.ApplicationId == gap.ApplicationId
            && t.Origin == CoverageGapIdentity.DisputeOrigin && t.GenerationKey == key && t.Status == HumanTaskStatus.Pending, ct);
        var objection = $"{who}: \"{Truncate(why, 1500)}\"";
        if (open is not null)
        {
            open.Comments = Truncate(string.IsNullOrEmpty(open.Comments) ? objection : $"{open.Comments}\n{objection}", 4000);
            await _db.SaveChangesAsync(ct);
            return await GetAsync(open.Id, ct);
        }

        var projectId = await _db.Applications.Where(a => a.Id == gap.ApplicationId).Select(a => a.ProjectId).FirstOrDefaultAsync(ct);
        var where = gap.ApplicationFormId is { } formId
            ? $"the form {await _db.ApplicationForms.Where(f => f.Id == formId).Select(f => f.Name).FirstOrDefaultAsync(ct) ?? "it is on"}{(gap.FieldKey is null ? string.Empty : $", field {gap.FieldKey}")}"
            : "the application";
        var task = new HumanVerificationTask
        {
            ProjectId = projectId, ApplicationId = gap.ApplicationId, ApplicationFormId = gap.ApplicationFormId,
            Title = Truncate($"Review a disputed gap: {gap.Missing}", 300), Category = gap.Category,
            Reason = Truncate($"The tool recorded \"{gap.Missing}\" as {gap.Status} because: {gap.Reason} {who} disputes that reason: \"{why}\"", 2000),
            Steps = Truncate($"1. Open {where}.\n2. Try to test \"{gap.Missing}\" as the dispute says it can be.\n"
                + "3. Record Passed if the tool's reason stands, or Failed if it is wrong, saying what you found.", 4000),
            ExpectedResult = "The tool's reason is confirmed or shown to be wrong, with what was found.",
            Comments = objection, Origin = CoverageGapIdentity.DisputeOrigin, GenerationKey = key, CreatedAt = _clock.UtcNow
        };
        _db.HumanVerificationTasks.Add(task);
        await _db.SaveChangesAsync(ct);
        await _audit.LogAsync(AuditAction.TestCaseUpdated, nameof(HumanVerificationTask), task.Id,
            $"{who} disputed the reason for the gap \"{gap.Missing}\" on {where}; it is now a review task.", projectId: projectId, ct: ct);
        return await GetAsync(task.Id, ct);
    }

    /// <summary>The origin only <see cref="SignOffReleaseAsync"/> writes, and only for a person.</summary>
    public const string ReleaseSignOffOrigin = "release-signoff";

    private sealed record SignOffFacts(string Build, Guid? TestRunId, string RunSummary);

    /// <summary>UAT-011, UAT-013: a release sign-off with a name, a date, a build and a decision.
    ///
    /// The tool's verdicts are evidence for this decision, never the decision: a call without a
    /// person behind it is refused, so no run, schedule or pipeline step can sign off. Approving a
    /// build whose run failed, did not finish or does not exist is allowed only with the person's
    /// reason written down, because that is a judgement the run cannot make, and a rejection
    /// always says why.</summary>
    public async Task<Result<ReleaseSignOffView>> SignOffReleaseAsync(ReleaseSignOffRequest request, CancellationToken ct = default)
    {
        if (_currentUser.UserId is not { } userId)
            return Error.Forbidden("A release is signed off by a signed-in person. The tool's results are evidence for that decision, not the decision.");
        var build = (request.Build ?? string.Empty).Trim();
        if (build.Length == 0) return Error.Validation("Name the build being signed off, so the decision cannot be read as covering another one.");
        if (!await _db.Projects.AnyAsync(p => p.Id == request.ProjectId, ct)) return Error.NotFound("The project");
        var comments = string.IsNullOrWhiteSpace(request.Comments) ? null : Truncate(request.Comments.Trim(), 4000);

        var runs = _db.TestRuns.Where(r => r.ProjectId == request.ProjectId);
        TestRun? run;
        if (request.TestRunId is { } runId)
        {
            run = await runs.FirstOrDefaultAsync(r => r.Id == runId, ct);
            if (run is null) return Error.NotFound("The run");
        }
        else
        {
            var finished = runs.Where(r => r.CompletedAt != null).OrderByDescending(r => r.CompletedAt);
            run = await finished.FirstOrDefaultAsync(r => r.ApplicationBuildRef == build, ct) ?? await finished.FirstOrDefaultAsync(ct);
        }

        string summary;
        bool clean;
        if (run is null) { summary = "No run of this project has finished."; clean = false; }
        else
        {
            clean = run.CompletedAt is not null && run.Status == ExecutionStatus.Passed && run.FailedCount == 0 && run.BlockedCount == 0;
            summary = $"Run \"{run.Name}\" {(run.CompletedAt is null ? "has not finished" : $"finished {run.Status}")}: "
                + $"{run.PassedCount} passed, {run.FailedCount} failed, {run.BlockedCount} blocked, {run.SkippedCount} skipped of {run.TotalCount}"
                + (run.ApplicationBuildRef is { Length: > 0 } b && b != build ? $", on build {b} rather than {build}" : string.Empty) + ".";
            if (run.ApplicationBuildRef is { Length: > 0 } other && other != build) clean = false;
        }
        if (request.Approved && !clean && comments is null)
            return Error.Validation($"{summary} Approving the release anyway is a decision only you can make, so write down why.");
        if (!request.Approved && comments is null)
            return Error.Validation("Say why the release is rejected, so the decision can be acted on.");

        var name = await _db.Users.Where(u => u.Id == userId).Select(u => u.DisplayName).FirstOrDefaultAsync(ct);
        var task = new HumanVerificationTask
        {
            ProjectId = request.ProjectId, Title = Truncate($"Release sign-off: {build}", 300), Category = TestCategory.Regression,
            Reason = JsonSerializer.Serialize(new SignOffFacts(build, run?.Id, summary)),
            Steps = summary, ExpectedResult = "A named person approves or rejects this build for release.",
            Status = request.Approved ? HumanTaskStatus.Passed : HumanTaskStatus.Failed, Comments = comments,
            CompletedByUserId = userId, AssignedToUserId = userId, CompletedAt = _clock.UtcNow,
            Origin = ReleaseSignOffOrigin, CreatedAt = _clock.UtcNow
        };
        _db.HumanVerificationTasks.Add(task);
        await _db.SaveChangesAsync(ct);
        await _audit.LogAsync(AuditAction.ReleaseSignedOff, nameof(HumanVerificationTask), task.Id,
            $"{name ?? _currentUser.Email ?? "A person"} {(request.Approved ? "approved" : "rejected")} build {build} for release. {summary}",
            projectId: task.ProjectId, ct: ct);
        return Result<ReleaseSignOffView>.Success(SignOffView(task, name));
    }

    public async Task<IReadOnlyList<ReleaseSignOffView>> ListSignOffsAsync(Guid projectId, CancellationToken ct = default)
    {
        var tasks = await _db.HumanVerificationTasks
            .Where(t => t.ProjectId == projectId && t.Origin == ReleaseSignOffOrigin && t.CompletedByUserId != null)
            .OrderByDescending(t => t.CompletedAt).ToListAsync(ct);
        var ids = tasks.Select(t => t.CompletedByUserId!.Value).Distinct().ToList();
        var names = await _db.Users.Where(u => ids.Contains(u.Id)).ToDictionaryAsync(u => u.Id, u => u.DisplayName, ct);
        return tasks.Select(t => SignOffView(t, names.GetValueOrDefault(t.CompletedByUserId!.Value))).ToList();
    }

    private static ReleaseSignOffView SignOffView(HumanVerificationTask task, string? name)
    {
        var facts = JsonSerializer.Deserialize<SignOffFacts>(task.Reason) ?? new SignOffFacts(task.Title, null, task.Steps);
        return new(task.Id, task.ProjectId, facts.Build, task.Status == HumanTaskStatus.Passed ? "Approved" : "Rejected", task.Comments,
            task.CompletedByUserId!.Value, name ?? "unknown person", task.CompletedAt!.Value, facts.TestRunId, facts.RunSummary);
    }

    public async Task<Result<HumanTaskView>> AttachEvidenceAsync(Guid id, string fileName, string contentType, Stream content, CancellationToken ct = default)
    {
        var task = await _db.HumanVerificationTasks.FirstOrDefaultAsync(t => t.Id == id, ct);
        if (task is null) return Error.NotFound("The verification task");
        if (!AllowedEvidence.Contains(contentType)) return Error.Validation($"Evidence must be an image, PDF, plain text or video; {contentType} is not accepted.");

        using var buffer = new MemoryStream();
        await content.CopyToAsync(buffer, ct);
        if (buffer.Length == 0) return Error.Validation("The file is empty.");
        if (buffer.Length > MaxEvidenceBytes) return Error.Validation("Evidence files are limited to 25 MB.");
        buffer.Position = 0;

        var stored = await _store.PutAsync(task.OrganizationId, Path.GetFileName(fileName), contentType, buffer, ct);
        var evidence = Evidence(task).ToList();
        evidence.Add(new HumanTaskEvidence(stored.StorageKey, Path.GetFileName(fileName), contentType, buffer.Length, _clock.UtcNow));
        task.EvidenceJson = JsonSerializer.Serialize(evidence);
        await _db.SaveChangesAsync(ct);
        return await GetAsync(id, ct);
    }

    private static IReadOnlyList<HumanTaskEvidence> Evidence(HumanVerificationTask task)
    {
        if (string.IsNullOrWhiteSpace(task.EvidenceJson)) return Array.Empty<HumanTaskEvidence>();
        try { return JsonSerializer.Deserialize<List<HumanTaskEvidence>>(task.EvidenceJson) ?? new List<HumanTaskEvidence>(); }
        catch (JsonException) { return Array.Empty<HumanTaskEvidence>(); }
    }

    private static HumanTaskView View(HumanVerificationTask t, string? formName) => new(
        t.Id, t.ProjectId, t.ApplicationId, t.ApplicationFormId, formName, t.TestCaseId, t.Title, Forms.TestingProfile.CategoryKey(t.Category),
        t.Reason, t.Steps, t.ExpectedResult, t.Status, t.Comments, Evidence(t), t.Origin, t.CompletedByUserId, t.CompletedAt, t.CreatedAt);

    private static string Truncate(string value, int max) => value.Length <= max ? value : value[..max];
}
