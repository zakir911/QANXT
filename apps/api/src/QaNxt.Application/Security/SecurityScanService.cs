using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Security;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using QaNxt.Application.Text;

namespace QaNxt.Application.Security;

// ---------------------------------------------------------------------------
// Requests and responses
// ---------------------------------------------------------------------------

public sealed record AuthorizeSecurityScopeRequest(
    bool Enabled,
    string AuthorizationNote,
    string AllowedDomains,
    string? AllowedApiDomains,
    string? AllowedPaths,
    string? BlockedPaths,
    Guid? EnvironmentId,
    int MaxRequestsPerSecond,
    int MaxConcurrentRequests,
    int MaxScanDurationMinutes,
    bool AllowActiveTesting,
    bool AllowDestructiveTesting,
    bool AllowProduction);

public sealed record SecurityScopeSummary(
    Guid Id, Guid ApplicationId, bool Enabled, string? AuthorizationNote,
    Guid? AuthorizedByUserId, DateTimeOffset? AuthorizedAt,
    string AllowedDomains, string AllowedApiDomains, string AllowedPaths, string BlockedPaths,
    Guid? EnvironmentId, int MaxRequestsPerSecond, int MaxConcurrentRequests,
    int MaxScanDurationMinutes, bool AllowActiveTesting, bool AllowDestructiveTesting,
    bool AllowProduction);

/// <summary>One finding as the engine reports it.</summary>
public sealed record RecordFindingRequest(
    string Category,
    string Title,
    string TestId,
    string? Endpoint,
    string? HttpMethod,
    string? Parameter,
    string? ObservedAsRole,
    SecuritySeverity Severity,
    SecurityConfidence Confidence,
    string? SeverityFactorsJson,
    string? Cwe,
    string? CweConfidence,
    string? OwaspApiCategory,
    string? OwaspWebCategory,
    string? OwaspEdition,
    string Description,
    string Impact,
    string Remediation,
    string ReproductionSteps,
    string? EvidencePath,
    /// <summary>How many request/response exchanges back this finding. Zero is refused.</summary>
    int ExchangeCount);

public sealed record RecordBlockedRequest(
    string Url, string HttpMethod, SecurityRisk Risk, SecurityDenialReason Reason,
    string Explanation, string? TestId);

public sealed record RecordSecurityScanRequest(
    Guid ApplicationId,
    Guid ProjectId,
    Guid? EnvironmentId,
    SecurityProfile Profile,
    int RequestsIssued,
    int TestsExecuted,
    int TestsSkipped,
    int DurationMs,
    IReadOnlyList<RecordFindingRequest> Findings,
    IReadOnlyList<RecordBlockedRequest>? BlockedRequests,
    /// <summary>The checks the scan was configured to run, and the ones that produced a
    /// verdict. The gate reads both, and a scan that reports neither cannot pass.</summary>
    IReadOnlyList<string>? ChecksConfigured,
    IReadOnlyList<string>? ChecksExecuted,
    IReadOnlyList<string>? UntestedAreas);

public sealed record SecurityFindingSummary(
    Guid Id, string Reference, string Fingerprint, string Category, string Title,
    SecuritySeverity Severity, SecurityConfidence Confidence, SecurityFindingStatus Status,
    string? Cwe, string? OwaspWebCategory, string? OwaspApiCategory,
    string? Endpoint, string? Parameter, string? ObservedAsRole,
    DateTimeOffset FirstSeenAt, DateTimeOffset LastSeenAt,
    DateTimeOffset? ResolvedAt, DateTimeOffset? RegressedAt,
    string? DispositionNote, Guid? DispositionByUserId,
    bool IsNew, bool IsRegression, string? EvidencePath,
    // What a reader needs to act on a finding without opening the bug report: what was seen,
    // why it matters, how to see it again and how to fix it. All four were stored on every
    // finding and none was returned, so the Security page could show a title and an address
    // and nothing that explained either.
    string? HttpMethod = null, string? TestId = null,
    string? Description = null, string? Impact = null,
    string? Remediation = null, string? ReproductionSteps = null,
    /// <summary>The one-line reason for the severity, from the factors that produced it.</summary>
    string? SeverityExplanation = null)
{
    // The plain words lead on every surface that shows a finding; the engine's exact title,
    // description and remediation stay beside them. Computed rather than stored so a wording
    // fix reaches every finding already recorded.
    private PlainFinding? Plain => SecurityPlainLanguage.For(Category);

    /// <summary>The area of security testing this falls under, shown as its tag.</summary>
    public Testing.TestingType TestingType => Testing.TestingTypes.ForSecurityFinding(Category);

    /// <summary>What is wrong in everyday words; the engine's title when the category has none.</summary>
    public string PlainTitle => Plain?.Name ?? Title;

    /// <summary>What someone could do with it, for a reader who is not a security specialist.</summary>
    public string? PlainExplanation => Plain?.Meaning ?? Impact;

    /// <summary>What to change, one action per step.</summary>
    public IReadOnlyList<string> FixSteps => Plain?.FixSteps
        ?? (string.IsNullOrWhiteSpace(Remediation) ? Array.Empty<string>() : new[] { Remediation! });
}

public sealed record SecurityScanSummary(
    Guid Id, string Reference, Guid ApplicationId, Guid ProjectId, Guid? EnvironmentId,
    SecurityProfile Profile, string Status, string? AuthorizationNote,
    int RequestsIssued, int RequestsBlocked, int TestsExecuted, int TestsSkipped,
    DateTimeOffset StartedAt, DateTimeOffset? CompletedAt, int DurationMs,
    IReadOnlyList<SecurityFindingSummary> Findings,
    SecurityGateResult Gate,
    /// <summary>Why this scan has no result, when it has none. Null on a scan that reported.</summary>
    string? ErrorMessage = null,
    /// <summary>What the scan could not test, and why — one line per check and target.
    ///
    /// This is the half of a scan that says what it does not know, and it was recorded in
    /// the scope snapshot and never returned. A reader of a scan that reported fourteen
    /// findings had no way to learn that twenty-three checks reported inconclusive for
    /// want of an identity, which is the difference between "this application is clean"
    /// and "most of this application was never examined".</summary>
    IReadOnlyList<string>? UntestedAreas = null,
    /// <summary>Which checks ran, by id.</summary>
    IReadOnlyList<string>? ChecksExecuted = null,
    /// <summary>Which checks the profile and scope selected, by id.</summary>
    IReadOnlyList<string>? ChecksConfigured = null,
    /// <summary>Why the scope refused requests, in words, with what to change; null when it
    /// refused none.</summary>
    string? RefusalExplanation = null);

public sealed record SecurityScanReportFile(byte[] Content, string ContentType, string FileName);

public sealed record TriageFindingRequest(
    SecurityFindingStatus Status, string? Justification);

public interface ISecurityScanService
{
    Task<Result<SecurityScopeSummary>> GetScopeAsync(Guid applicationId, CancellationToken ct = default);
    Task<Result<SecurityScopeSummary>> AuthorizeScopeAsync(
        Guid applicationId, AuthorizeSecurityScopeRequest request, CancellationToken ct = default);

    Task<Result<SecurityScanSummary>> RecordScanAsync(
        RecordSecurityScanRequest request, CancellationToken ct = default);

    /// <summary>Fills in a scan QA NXT itself queued, using the report the worker sends back.</summary>
    /// <remarks>
    /// Separate from <see cref="RecordScanAsync"/> because the row already exists: it was written
    /// when somebody with the permission asked for the scan, against the scope authorized at that
    /// moment. The worker reports what happened; it does not get to say what was authorized, or
    /// which application it was pointed at.
    /// </remarks>
    Task<Result<SecurityScanSummary>> CompleteScanAsync(
        Guid scanId, RecordSecurityScanRequest request, CancellationToken ct = default);

    Task<IReadOnlyList<SecurityScanSummary>> ListScansAsync(
        Guid? applicationId, int take, CancellationToken ct = default);
    Task<Result<SecurityScanSummary>> GetScanAsync(Guid id, CancellationToken ct = default);

    /// <summary>One scan as a self-contained HTML report a developer can read top to bottom.</summary>
    Task<Result<SecurityScanReportFile>> GetScanReportAsync(Guid id, CancellationToken ct = default);

    /// <summary>The scan's findings as an Excel workbook.</summary>
    Task<Result<SecurityScanReportFile>> GetScanWorkbookAsync(Guid id, CancellationToken ct = default);

    /// <summary>The scan as SARIF 2.1.0, for code-scanning tools and pipelines.</summary>
    Task<Result<SecurityScanReportFile>> GetScanSarifAsync(Guid id, CancellationToken ct = default);

    Task<IReadOnlyList<SecurityFindingSummary>> ListFindingsAsync(
        Guid? applicationId, SecurityFindingStatus? status, CancellationToken ct = default);

    Task<Result<SecurityFindingSummary>> TriageAsync(
        Guid findingId, TriageFindingRequest request, CancellationToken ct = default);
}

/// <summary>
/// Recording what a security scan did, and what it found.
/// </summary>
/// <remarks>
/// <para>
/// The engine that issues the requests lives outside this service — it runs in the worker or
/// in a golden suite, under the scope guard. What happens here is everything that has to
/// survive the scan: the scope somebody authorized, the findings, the requests the scope
/// refused, and the decisions people made afterwards.
/// </para>
/// <para>
/// Three rules shape the whole file, and each one is a refusal:
/// </para>
/// <list type="bullet">
/// <item>A finding arriving with no exchanges behind it is rejected, not stored. The brief
/// forbids calling a vulnerability confirmed without reproducible evidence, and a store that
/// accepted evidence-free findings would make that unenforceable everywhere downstream.</item>
/// <item>A scan cannot be recorded against an application with no enabled scope. Not
/// "warned about" — refused, with the reason. If the scan somehow ran, that is a defect
/// worth surfacing rather than a record worth keeping.</item>
/// <item>Nothing here marks a finding resolved because it was absent. A finding the scan did
/// not report is left alone unless the check that found it demonstrably ran, and even then it
/// becomes a candidate for a person rather than a resolution.</item>
/// </list>
/// </remarks>
public sealed class SecurityScanService : ISecurityScanService
{
    private readonly IQaNxtDbContext _db;
    private readonly ICurrentUser _user;
    private readonly IAuditLogger _audit;
    private readonly Notifications.INotificationService _notifications;
    private readonly ILogger<SecurityScanService> _logger;

    public SecurityScanService(
        IQaNxtDbContext db, ICurrentUser user, IAuditLogger audit,
        Notifications.INotificationService notifications, ILogger<SecurityScanService> logger)
    {
        _db = db;
        _user = user;
        _audit = audit;
        _notifications = notifications;
        _logger = logger;
    }

    // -----------------------------------------------------------------------
    // Scope
    // -----------------------------------------------------------------------

    public async Task<Result<SecurityScopeSummary>> GetScopeAsync(Guid applicationId, CancellationToken ct = default)
    {
        var scope = await _db.SecurityScopes.FirstOrDefaultAsync(s => s.ApplicationId == applicationId, ct);
        return scope is null
            // Deliberately a 404 rather than an empty permissive scope. "There is no scope"
            // and "there is a scope that allows nothing" are different facts, and a caller
            // that receives a default-shaped object tends to treat it as configuration to
            // tweak rather than as an authorization nobody has given.
            ? Result<SecurityScopeSummary>.Failure(Error.NotFound("A security scope for this application"))
            : Result<SecurityScopeSummary>.Success(ToSummary(scope));
    }

    public async Task<Result<SecurityScopeSummary>> AuthorizeScopeAsync(
        Guid applicationId, AuthorizeSecurityScopeRequest request, CancellationToken ct = default)
    {
        var application = await _db.Applications.FirstOrDefaultAsync(a => a.Id == applicationId, ct);
        if (application is null) return Result<SecurityScopeSummary>.Failure(Error.NotFound("The application"));

        // Enabling without a written authorization is the one thing this endpoint will not do.
        if (request.Enabled && string.IsNullOrWhiteSpace(request.AuthorizationNote))
        {
            return Result<SecurityScopeSummary>.Failure(Error.Validation(
                "A security scope cannot be enabled without a written authorization. State who authorized "
                + "security testing of this application, on whose behalf, and for what period.",
                new Dictionary<string, string[]>
                {
                    ["authorizationNote"] = new[] { "Required to enable a security scope." }
                }));
        }

        if (request.Enabled && string.IsNullOrWhiteSpace(request.AllowedDomains))
        {
            return Result<SecurityScopeSummary>.Failure(Error.Validation(
                "A security scope cannot be enabled with an empty domain allowlist. An empty allowlist "
                + "permits nothing, and saving one as though it were a working scope hides that.",
                new Dictionary<string, string[]>
                {
                    ["allowedDomains"] = new[] { "Name at least one host." }
                }));
        }

        // Production and destructive testing together is refused outright rather than left to
        // the guard. The guard would refuse each request, which is correct and far too late:
        // by then somebody believes they have configured something that works.
        if (request.AllowProduction && request.AllowDestructiveTesting)
        {
            return Result<SecurityScopeSummary>.Failure(Error.SecurityPolicy(
                "Destructive security testing cannot be authorized against a production environment. "
                + "These two permissions are never held together, whatever the pressure to."));
        }

        if (request.AllowProduction && !_user.HasPermission(Permissions.SecurityProduction))
        {
            return Result<SecurityScopeSummary>.Failure(Error.Forbidden(
                "Authorizing security testing against production requires the security:production "
                + "permission, which is held at organization level."));
        }

        if (request.AllowDestructiveTesting && !_user.HasPermission(Permissions.SecurityScanDestructive))
        {
            return Result<SecurityScopeSummary>.Failure(Error.Forbidden(
                "Authorizing destructive security testing requires the security:scan:destructive permission."));
        }

        var scope = await _db.SecurityScopes.FirstOrDefaultAsync(s => s.ApplicationId == applicationId, ct);
        var creating = scope is null;
        scope ??= new SecurityScope { ApplicationId = applicationId };

        scope.Enabled = request.Enabled;
        scope.AllowedDomains = request.AllowedDomains ?? string.Empty;
        scope.AllowedApiDomains = request.AllowedApiDomains ?? string.Empty;
        scope.AllowedPaths = request.AllowedPaths ?? string.Empty;
        scope.BlockedPaths = request.BlockedPaths ?? string.Empty;
        scope.EnvironmentId = request.EnvironmentId;
        scope.MaxRequestsPerSecond = request.MaxRequestsPerSecond;
        scope.MaxConcurrentRequests = request.MaxConcurrentRequests;
        scope.MaxScanDurationMinutes = request.MaxScanDurationMinutes;
        scope.AllowActiveTesting = request.AllowActiveTesting;
        scope.AllowDestructiveTesting = request.AllowDestructiveTesting;
        scope.AllowProduction = request.AllowProduction;
        scope.AuthorizationNote = request.AuthorizationNote;

        if (request.Enabled)
        {
            // Re-stamped on every enable. An authorization from eighteen months ago, carried
            // forward through six edits, is not the authorization anybody would defend.
            scope.AuthorizedByUserId = _user.UserId;
            scope.AuthorizedAt = DateTimeOffset.UtcNow;
        }

        if (creating) _db.SecurityScopes.Add(scope);
        await _db.SaveChangesAsync(ct);

        await _audit.LogAsync(
            request.Enabled ? AuditAction.SecurityScopeAuthorized : AuditAction.SecurityScopeDisabled,
            nameof(SecurityScope), scope.Id,
            request.Enabled
                ? $"Authorized security testing of application {applicationId}"
                : $"Disabled security testing of application {applicationId}",
            new
            {
                scope.Enabled, scope.AllowedDomains, scope.AllowActiveTesting,
                scope.AllowDestructiveTesting, scope.AllowProduction, scope.AuthorizationNote
            }, ct: ct);

        return Result<SecurityScopeSummary>.Success(ToSummary(scope));
    }

    // -----------------------------------------------------------------------
    // Recording a scan
    // -----------------------------------------------------------------------

    public Task<Result<SecurityScanSummary>> RecordScanAsync(
        RecordSecurityScanRequest request, CancellationToken ct = default)
        => IngestAsync(null, request, ct);

    /// <summary>
    /// Completes a scan QA NXT queued, from the worker's report.
    /// </summary>
    /// <remarks>
    /// <para>
    /// The identifiers are taken from the stored row, not from the body. A worker holds a token
    /// scoped to one scan; if it could name the application in its report, that token would also
    /// be a way to write findings against a different one.
    /// </para>
    /// <para>
    /// A report arriving for a scan that is already complete returns the scan as it stands rather
    /// than ingesting it twice. The worker retries a delivery whose response it never saw, and a
    /// retry that doubled the findings would make a scan look worse the flakier the network was.
    /// </para>
    /// </remarks>
    public async Task<Result<SecurityScanSummary>> CompleteScanAsync(
        Guid scanId, RecordSecurityScanRequest request, CancellationToken ct = default)
    {
        var scan = await _db.SecurityScans.FirstOrDefaultAsync(s => s.Id == scanId, ct);
        if (scan is null)
            return Result<SecurityScanSummary>.Failure(Error.NotFound("The security scan"));

        // Keyed on having reported, not on CompletedAt — the sweep that reclaims abandoned scans
        // stamps that too. A worker that was merely slow rather than dead must still be able to
        // deliver: real findings beat a presumption of death, and discarding them here would lose
        // the one thing the scan was for.
        if (scan.Status == SecurityScanStatus.Completed)
            return Result<SecurityScanSummary>.Success(await BuildScanSummaryAsync(scan, ct));

        return await IngestAsync(scan, request with
        {
            ApplicationId = scan.ApplicationId,
            ProjectId = scan.ProjectId,
            EnvironmentId = scan.EnvironmentId,
            Profile = scan.Profile
        }, ct);
    }

    private async Task<Result<SecurityScanSummary>> IngestAsync(
        SecurityScan? queued, RecordSecurityScanRequest request, CancellationToken ct = default)
    {
        var scope = await _db.SecurityScopes
            .FirstOrDefaultAsync(s => s.ApplicationId == request.ApplicationId, ct);

        if (scope is null || !scope.Enabled || string.IsNullOrWhiteSpace(scope.AuthorizationNote))
        {
            return Result<SecurityScanSummary>.Failure(Error.SecurityPolicy(
                "This application has no enabled security scope carrying a written authorization, so a "
                + "security scan against it cannot be recorded. If a scan ran anyway, that is a defect: "
                + "nothing should have been able to issue those requests."));
        }

        // A finding with nothing behind it is refused at the door rather than stored and
        // filtered later. Once it is in the table, every list, count and report has to
        // remember to exclude it, and one of them will not.
        var evidenceless = request.Findings.Where(f => f.ExchangeCount <= 0).ToList();
        if (evidenceless.Count > 0)
        {
            return Result<SecurityScanSummary>.Failure(Error.Validation(
                $"{Say.Count(evidenceless.Count, "finding")} arrived with no request/response exchange behind them: "
                + string.Join(", ", evidenceless.Select(f => f.Category).Distinct())
                + ". A finding with nothing to show is a claim, not a finding.",
                new Dictionary<string, string[]>
                {
                    ["findings"] = evidenceless.Select(f => $"{f.Category} ({f.TestId}) has no evidence.").ToArray()
                }));
        }

        var now = DateTimeOffset.UtcNow;
        var blocked = request.BlockedRequests ?? Array.Empty<RecordBlockedRequest>();

        var scan = queued ?? new SecurityScan
        {
            ApplicationId = request.ApplicationId,
            ProjectId = request.ProjectId,
            EnvironmentId = request.EnvironmentId,
            Reference = $"SCAN-{now:yyyyMMdd}-{RandomNumberGenerator.GetHexString(6).ToUpperInvariant()}",
            Profile = request.Profile,
            AuthorizationNote = scope.AuthorizationNote,
            StartedAt = now.AddMilliseconds(-request.DurationMs),
            CreatedByUserId = _user.UserId
        };

        scan.Status = SecurityScanStatus.Completed;
        // A late report supersedes the sweep's verdict, so the stale "nobody reported" note goes.
        scan.ErrorMessage = null;
        scan.RequestsIssued = request.RequestsIssued;
        scan.RequestsBlocked = blocked.Count;
        scan.TestsExecuted = request.TestsExecuted;
        scan.TestsSkipped = request.TestsSkipped;
        scan.CompletedAt = now;
        scan.DurationMs = request.DurationMs;
        // A queued scan already carries the scope as it was authorized when somebody asked for the
        // run. That snapshot is what governed the run, so only what the run did is written over it;
        // re-reading the scope here would let a change made mid-scan rewrite the record of what was
        // permitted.
        scan.ScopeSnapshotJson = queued is null
            ? JsonSerializer.Serialize(new
            {
                scope.AllowedDomains, scope.AllowedApiDomains, scope.AllowedPaths, scope.BlockedPaths,
                scope.EnvironmentId, scope.MaxRequestsPerSecond, scope.MaxConcurrentRequests,
                scope.MaxScanDurationMinutes, scope.AllowActiveTesting, scope.AllowDestructiveTesting,
                scope.AllowProduction, scope.AuthorizationNote, scope.AuthorizedByUserId, scope.AuthorizedAt,
                checksConfigured = request.ChecksConfigured ?? Array.Empty<string>(),
                checksExecuted = request.ChecksExecuted ?? Array.Empty<string>(),
                untestedAreas = request.UntestedAreas ?? Array.Empty<string>()
            })
            : WithOutcome(scan.ScopeSnapshotJson,
                request.ChecksExecuted ?? Array.Empty<string>(),
                request.UntestedAreas ?? Array.Empty<string>());

        if (queued is null) _db.SecurityScans.Add(scan);

        foreach (var refused in blocked)
        {
            _db.SecurityBlockedRequests.Add(new SecurityBlockedRequest
            {
                SecurityScanId = scan.Id,
                Url = refused.Url, HttpMethod = refused.HttpMethod,
                Risk = refused.Risk, Reason = refused.Reason,
                Explanation = refused.Explanation, TestId = refused.TestId,
                UserId = _user.UserId, OccurredAt = now
            });
        }

        // Existing findings for this application, so the same flaw found again updates its
        // row rather than arriving as a new one.
        var existing = await _db.SecurityFindings
            .Where(f => f.ApplicationId == request.ApplicationId)
            .ToDictionaryAsync(f => f.Fingerprint, ct);

        var summaries = new List<SecurityFindingSummary>();
        var seen = new HashSet<string>();

        // What this scan reported, recorded as its own fact. See SecurityScanFinding: the
        // finding rows are the present state of each flaw, so they cannot also be the record
        // of what any one scan saw.
        var reportedByThisScan = new List<SecurityScanFinding>();

        // One sighting per flaw per scan, keyed by fingerprint.
        //
        // A scan reporting the same flaw twice is ordinary: the same missing header on the
        // same endpoint is found by a passive check and an active one, and two findings share
        // a fingerprint whenever they share category, endpoint, parameter and observed role.
        //
        // Collapsing those into one finding row was fixed earlier on this branch. The fix was
        // incomplete: the finding row was reused, correctly, and then a second link row was
        // added pointing at it, which the unique index on (scan, finding) refuses —
        //
        //     duplicate key value violates unique constraint
        //     "ix_security_scan_findings_security_scan_id_security_finding_id"
        //
        // The completion callback answered 500, every finding in the scan was discarded, the
        // scan stayed queued, and the worker retried into the same failure until the stranded
        // sweep abandoned it an hour later. A scan that ran for 144 seconds and found things
        // reported nothing. Found by running a real scan, not by re-reading the earlier fix.
        //
        // The two reports are the same flaw, so they merge rather than collide: the severity
        // and confidence taken are the strongest reported, because a flaw one check calls
        // Medium and another calls Critical is Critical, and the flags are OR-ed, because a
        // sighting that was a regression under either check was a regression.
        var sightingsByFingerprint = new Dictionary<string, SecurityScanFinding>();

        void RecordSighting(string fingerprint, SecurityFinding finding,
                            RecordFindingRequest reported, bool wasNew, bool wasRegression)
        {
            if (sightingsByFingerprint.TryGetValue(fingerprint, out var already))
            {
                already.Severity = (SecuritySeverity)Math.Max((int)already.Severity, (int)reported.Severity);
                already.Confidence = (SecurityConfidence)Math.Max((int)already.Confidence, (int)reported.Confidence);
                already.WasNew |= wasNew;
                already.WasRegression |= wasRegression;
                return;
            }

            var sighting = new SecurityScanFinding
            {
                OrganizationId = scan.OrganizationId,
                SecurityScanId = scan.Id,
                SecurityFinding = finding,
                Severity = reported.Severity,
                Confidence = reported.Confidence,
                WasNew = wasNew,
                WasRegression = wasRegression,
                ReportedAt = now
            };
            sightingsByFingerprint[fingerprint] = sighting;
            reportedByThisScan.Add(sighting);
        }

        foreach (var reported in request.Findings)
        {
            var fingerprint = Fingerprint(
                request.ApplicationId, reported.Category, reported.Endpoint,
                reported.Parameter, reported.ObservedAsRole);
            seen.Add(fingerprint);

            if (existing.TryGetValue(fingerprint, out var finding))
            {
                var wasResolved = finding.Status == SecurityFindingStatus.Resolved;

                finding.SecurityScanId = scan.Id;
                finding.LastSeenAt = now;
                // The severity is taken from this scan, not carried forward. A flaw somebody
                // accepted at Medium that is now Critical must not inherit the old number
                // along with the decision.
                finding.Severity = reported.Severity;
                finding.Confidence = reported.Confidence;
                finding.SeverityFactorsJson = reported.SeverityFactorsJson;
                finding.Title = reported.Title;
                finding.Description = reported.Description;
                finding.Impact = reported.Impact;
                finding.Remediation = reported.Remediation;
                finding.ReproductionSteps = reported.ReproductionSteps;
                finding.EvidencePath = reported.EvidencePath;
                finding.TestId = reported.TestId;
                finding.UpdatedByUserId = _user.UserId;

                if (wasResolved)
                {
                    // Something that was fixed has come back. The disposition does not survive
                    // it: an acceptance of a flaw that was then repaired says nothing about
                    // the flaw reappearing.
                    finding.Status = SecurityFindingStatus.Regressed;
                    finding.RegressedAt = now;
                    finding.ResolvedAt = null;
                    finding.DispositionNote = null;
                    finding.DispositionByUserId = null;
                    finding.DispositionAt = null;
                }
                else if (finding.Status is SecurityFindingStatus.Potential)
                {
                    // Seen in two independent scans. That is reproduction, which is what the
                    // word Confirmed is reserved for.
                    finding.Status = SecurityFindingStatus.Confirmed;
                }
                else if (finding.Status is SecurityFindingStatus.NeedsReview
                         && finding.DispositionByUserId is null)
                {
                    // It was put in NeedsReview by an earlier scan that could not reproduce it,
                    // and this scan has reproduced it. The note saying a check ran and did not
                    // find it is now false, and leaving it there would tell whoever opens this
                    // finding the opposite of what happened.
                    //
                    // Guarded on DispositionByUserId being null so a person's own NeedsReview
                    // decision is never overwritten by a scan. Only the machine-written one is.
                    finding.Status = SecurityFindingStatus.Confirmed;
                    finding.DispositionNote = null;
                }

                RecordSighting(fingerprint, finding, reported, wasNew: false, wasRegression: wasResolved);
                summaries.Add(ToSummary(finding, isNew: false, isRegression: wasResolved));
                continue;
            }

            var created = new SecurityFinding
            {
                ProjectId = request.ProjectId,
                ApplicationId = request.ApplicationId,
                SecurityScanId = scan.Id,
                Fingerprint = fingerprint,
                Reference = $"SF-{now:yyyyMMdd}-{RandomNumberGenerator.GetHexString(6).ToUpperInvariant()}",
                Title = reported.Title,
                Category = reported.Category,
                TestId = reported.TestId,
                Endpoint = reported.Endpoint,
                HttpMethod = reported.HttpMethod,
                Parameter = reported.Parameter,
                ObservedAsRole = reported.ObservedAsRole,
                Severity = reported.Severity,
                Confidence = reported.Confidence,
                // Potential, not Confirmed. One scan is a detection; Confirmed is reserved for
                // something reproduced, which the next scan is what establishes.
                Status = SecurityFindingStatus.Potential,
                SeverityFactorsJson = reported.SeverityFactorsJson,
                Cwe = reported.Cwe,
                CweConfidence = reported.CweConfidence,
                OwaspApiCategory = reported.OwaspApiCategory,
                OwaspWebCategory = reported.OwaspWebCategory,
                OwaspEdition = reported.OwaspEdition,
                Description = reported.Description,
                Impact = reported.Impact,
                Remediation = reported.Remediation,
                ReproductionSteps = reported.ReproductionSteps,
                EvidencePath = reported.EvidencePath,
                FirstSeenAt = now,
                LastSeenAt = now,
                CreatedByUserId = _user.UserId
            };
            _db.SecurityFindings.Add(created);

            // Added to the lookup, not just to the context. `existing` was loaded from the
            // database once, before the loop, so without this a second finding in the SAME
            // scan carrying the same fingerprint missed the update branch, inserted a
            // second row, and violated the unique index on (application, fingerprint).
            //
            // That is not hypothetical. A scan of a thirteen-domain application reported
            // two findings for one category, endpoint, parameter and role; SaveChanges
            // threw, the worker's completion callback answered 500, every finding in the
            // scan was discarded, the scan stayed queued for ever, and the worker retried
            // into the same failure. A scan that found real flaws reported none of them.
            existing[fingerprint] = created;

            RecordSighting(fingerprint, created, reported, wasNew: true, wasRegression: false);
            summaries.Add(ToSummary(created, isNew: true, isRegression: false));
        }

        // Findings this scan did not report. Nothing here resolves one.
        //
        // The most this can say is that the check which found it ran again and did not
        // reproduce it — which is grounds for a person to close it, and is recorded as
        // NeedsReview rather than as Resolved. Where the check did not run, the finding is
        // left exactly as it was: its absence is not evidence of anything, and treating it
        // as a fix is how a security regression gets hidden.
        var executed = new HashSet<string>(request.ChecksExecuted ?? Array.Empty<string>(),
                                           StringComparer.OrdinalIgnoreCase);
        foreach (var (fingerprint, finding) in existing)
        {
            if (seen.Contains(fingerprint)) continue;
            if (finding.Status is SecurityFindingStatus.Resolved or SecurityFindingStatus.FalsePositive
                or SecurityFindingStatus.Accepted) continue;
            if (!executed.Contains(finding.TestId)) continue;

            finding.Status = SecurityFindingStatus.NeedsReview;
            finding.DispositionNote =
                $"The check that found this ({finding.TestId}) ran in scan {scan.Reference} and did not "
                + "reproduce it. That is grounds for a person to mark it resolved; it is not a resolution "
                + "on its own, and nothing automated may close it.";
            finding.UpdatedByUserId = _user.UserId;
        }

        _db.SecurityScanFindings.AddRange(reportedByThisScan);
        await _db.SaveChangesAsync(ct);

        await _audit.LogAsync(AuditAction.SecurityScanRecorded, nameof(SecurityScan), scan.Id,
            $"Recorded security scan {scan.Reference} against application {request.ApplicationId}",
            new
            {
                scan.Reference, scan.Profile, scan.RequestsIssued, scan.RequestsBlocked,
                findings = summaries.Count,
                newFindings = summaries.Count(s => s.IsNew),
                regressions = summaries.Count(s => s.IsRegression)
            }, ct: ct);

        await NotifyAsync(scan, summaries, ct);

        return Result<SecurityScanSummary>.Success(await BuildScanSummaryAsync(scan, ct));
    }

    /// <summary>
    /// Telling somebody, when there is something worth interrupting them for.
    /// </summary>
    /// <remarks>
    /// <para>
    /// Two events and no more. A new Critical, and a regression — something that was repaired
    /// coming undone. Everything else reaches people through the gate and the report, and a
    /// security channel that fires on every Medium is a channel people mute, which costs more
    /// than the messages are worth.
    /// </para>
    /// <para>
    /// The message carries the category, the endpoint and the counts. It never carries the
    /// evidence, the payload or any response value: a notification goes to a chat channel with
    /// a membership nobody audits, and "this endpoint leaks account data, here is the request"
    /// is not a thing to put there.
    /// </para>
    /// <para>
    /// Last in the method and after the save, so a channel being down cannot lose the scan.
    /// <c>NotifyAsync</c> does not throw.
    /// </para>
    /// </remarks>
    private async Task NotifyAsync(
        SecurityScan scan, IReadOnlyCollection<SecurityFindingSummary> findings, CancellationToken ct)
    {
        var project = await _db.Projects.AsNoTracking()
            .Where(p => p.Id == scan.ProjectId)
            .Select(p => new { p.Id, p.Name })
            .FirstOrDefaultAsync(ct);
        if (project is null) return;

        var regressions = findings.Where(f => f.IsRegression).ToList();
        if (regressions.Count > 0)
        {
            await _notifications.NotifyAsync(new Notifications.NotificationMessage(
                NotificationEventKind.SecurityRegression,
                $"{Say.Count(regressions.Count, "security finding")} that were fixed have come back in {project.Name}",
                $"Scan {scan.Reference} detected {Say.Count(regressions.Count, "finding")} previously recorded as "
                + $"resolved: {string.Join(", ", regressions.Select(f => $"{f.Category} at {f.Endpoint}"))}. "
                + "A regression fails the security gate at any severity. The evidence is in QA NXT; it is "
                + "deliberately not in this message.",
                project.Id, project.Name,
                Facts: new Dictionary<string, object?>
                {
                    ["scan"] = scan.Reference,
                    ["regressions"] = regressions.Count,
                    ["categories"] = string.Join(",", regressions.Select(f => f.Category).Distinct())
                }), ct);
        }

        // Confidence is consulted here, and deliberately is not for regressions above.
        //
        // The gate sends a new finding at Low confidence to review rather than failing the
        // build, on the grounds that a single unreproduced indicator is not enough to stop a
        // release. The same reasoning says it is not enough to interrupt somebody, and a
        // notification path that ignored what the gate weighed would be the two disagreeing
        // about the same finding.
        //
        // A regression is different: it was confirmed once already, and that earlier
        // confirmation is the corroboration this scan lacks. It notifies whatever this scan's
        // confidence was.
        var criticals = findings
            .Where(f => f.IsNew && !f.IsRegression
                     && f.Severity == SecuritySeverity.Critical
                     && f.Confidence != SecurityConfidence.Low)
            .ToList();
        if (criticals.Count > 0)
        {
            await _notifications.NotifyAsync(new Notifications.NotificationMessage(
                NotificationEventKind.SecurityCriticalFinding,
                $"{Say.Count(criticals.Count, "new Critical security finding")} in {project.Name}",
                $"Scan {scan.Reference} found {Say.Count(criticals.Count, "Critical finding")} not seen before: "
                + $"{string.Join(", ", criticals.Select(f => $"{f.Category} at {f.Endpoint}"))}. "
                + "The evidence is in QA NXT; it is deliberately not in this message.",
                project.Id, project.Name,
                Facts: new Dictionary<string, object?>
                {
                    ["scan"] = scan.Reference,
                    ["critical"] = criticals.Count,
                    ["categories"] = string.Join(",", criticals.Select(f => f.Category).Distinct())
                }), ct);
        }
    }

    // -----------------------------------------------------------------------
    // Reading
    // -----------------------------------------------------------------------

    public async Task<IReadOnlyList<SecurityScanSummary>> ListScansAsync(
        Guid? applicationId, int take, CancellationToken ct = default)
    {
        var query = _db.SecurityScans.AsNoTracking().AsQueryable();
        if (applicationId is { } id) query = query.Where(s => s.ApplicationId == id);

        var scans = await query.OrderByDescending(s => s.StartedAt)
            .Take(Math.Clamp(take, 1, 200)).ToListAsync(ct);

        var summaries = new List<SecurityScanSummary>(scans.Count);
        foreach (var scan in scans) summaries.Add(await BuildScanSummaryAsync(scan, ct));
        return summaries;
    }

    public async Task<Result<SecurityScanSummary>> GetScanAsync(Guid id, CancellationToken ct = default)
    {
        var scan = await _db.SecurityScans.AsNoTracking().FirstOrDefaultAsync(s => s.Id == id, ct);
        return scan is null
            ? Result<SecurityScanSummary>.Failure(Error.NotFound("The security scan"))
            : Result<SecurityScanSummary>.Success(await BuildScanSummaryAsync(scan, ct));
    }

    public async Task<Result<SecurityScanReportFile>> GetScanReportAsync(Guid id, CancellationToken ct = default)
    {
        var found = await GetScanAsync(id, ct);
        if (!found.IsSuccess) return Result<SecurityScanReportFile>.Failure(found.Error!);
        var scan = found.Value!;
        var application = await _db.Applications.AsNoTracking().FirstOrDefaultAsync(a => a.Id == scan.ApplicationId, ct);
        var html = SecurityScanReport.Html(scan, application?.Name ?? "Unnamed application", application?.BaseUrl, DateTimeOffset.UtcNow);
        return Result<SecurityScanReportFile>.Success(new SecurityScanReportFile(
            System.Text.Encoding.UTF8.GetBytes(html), "text/html; charset=utf-8", SecurityScanReport.FileName(scan)));
    }

    public async Task<Result<SecurityScanReportFile>> GetScanWorkbookAsync(Guid id, CancellationToken ct = default)
    {
        var found = await GetScanAsync(id, ct);
        if (!found.IsSuccess) return Result<SecurityScanReportFile>.Failure(found.Error!);
        var scan = found.Value!;
        var application = await _db.Applications.AsNoTracking().FirstOrDefaultAsync(a => a.Id == scan.ApplicationId, ct);
        var content = Reporting.XlsxWriter.Write(SecurityScanWorkbook.Sheets(scan, application?.Name, application?.BaseUrl));
        return Result<SecurityScanReportFile>.Success(new SecurityScanReportFile(content, Reporting.XlsxWriter.ContentType, $"qanxt-security-{scan.Reference}.xlsx"));
    }

    public async Task<Result<SecurityScanReportFile>> GetScanSarifAsync(Guid id, CancellationToken ct = default)
    {
        var found = await GetScanAsync(id, ct);
        if (!found.IsSuccess) return Result<SecurityScanReportFile>.Failure(found.Error!);
        var scan = found.Value!;
        var application = await _db.Applications.AsNoTracking().FirstOrDefaultAsync(a => a.Id == scan.ApplicationId, ct);
        var json = SecurityScanSarif.Json(scan, application?.Name ?? "Unnamed application", application?.BaseUrl);
        return Result<SecurityScanReportFile>.Success(new SecurityScanReportFile(
            System.Text.Encoding.UTF8.GetBytes(json), SecurityScanSarif.ContentType, SecurityScanSarif.FileName(scan)));
    }

    public async Task<IReadOnlyList<SecurityFindingSummary>> ListFindingsAsync(
        Guid? applicationId, SecurityFindingStatus? status, CancellationToken ct = default)
    {
        var query = _db.SecurityFindings.AsNoTracking().AsQueryable();
        if (applicationId is { } id) query = query.Where(f => f.ApplicationId == id);
        if (status is { } s) query = query.Where(f => f.Status == s);

        var findings = await query
            .OrderByDescending(f => f.Severity).ThenByDescending(f => f.LastSeenAt)
            .Take(500).ToListAsync(ct);

        return findings.Select(f => ToSummary(f, isNew: false, isRegression: f.RegressedAt != null)).ToList();
    }

    // -----------------------------------------------------------------------
    // Triage
    // -----------------------------------------------------------------------

    public async Task<Result<SecurityFindingSummary>> TriageAsync(
        Guid findingId, TriageFindingRequest request, CancellationToken ct = default)
    {
        var finding = await _db.SecurityFindings.FirstOrDefaultAsync(f => f.Id == findingId, ct);
        if (finding is null) return Result<SecurityFindingSummary>.Failure(Error.NotFound("The security finding"));

        // The statuses that stop a finding counting against a gate. Each needs a reason and a
        // person, and the refusal is the feature: a suppression with nothing behind it is
        // somebody switching the check off, and a workflow that accepts it quietly is how a
        // security gate becomes decoration.
        var needsAPerson = request.Status is SecurityFindingStatus.FalsePositive
            or SecurityFindingStatus.Accepted or SecurityFindingStatus.Resolved;

        if (needsAPerson)
        {
            if (_user.UserId is null)
            {
                return Result<SecurityFindingSummary>.Failure(Error.Forbidden(
                    $"Marking a finding {request.Status} requires a named person. Nothing automated may "
                    + "set a security finding aside, including QA NXT's own self-healing."));
            }
            if (string.IsNullOrWhiteSpace(request.Justification) || request.Justification.Trim().Length < 20)
            {
                return Result<SecurityFindingSummary>.Failure(Error.Validation(
                    $"Marking a finding {request.Status} requires a written justification saying what was "
                    + "checked and what it showed. A suppression with no stated reason is indistinguishable "
                    + "from turning the check off.",
                    new Dictionary<string, string[]>
                    {
                        ["justification"] = new[] { "At least 20 characters describing what was verified." }
                    }));
            }
        }

        var from = finding.Status;
        finding.Status = request.Status;
        finding.DispositionNote = request.Justification;
        finding.DispositionByUserId = needsAPerson ? _user.UserId : null;
        finding.DispositionAt = needsAPerson ? DateTimeOffset.UtcNow : null;
        finding.ResolvedAt = request.Status == SecurityFindingStatus.Resolved
            ? DateTimeOffset.UtcNow : finding.ResolvedAt;
        finding.UpdatedByUserId = _user.UserId;

        await _db.SaveChangesAsync(ct);

        // The audit record is the history. The entity holds the latest answer, and a field
        // holding only the latest answer is not an audit trail.
        await _audit.LogAsync(AuditAction.SecurityFindingTriaged, nameof(SecurityFinding), finding.Id,
            $"{finding.Reference} ({finding.Category}) moved from {from} to {request.Status}",
            new { from, to = request.Status, justification = request.Justification }, ct: ct);

        return Result<SecurityFindingSummary>.Success(
            ToSummary(finding, isNew: false, isRegression: finding.RegressedAt != null));
    }

    // -----------------------------------------------------------------------
    // Helpers
    // -----------------------------------------------------------------------

    /// <summary>
    /// A stable identity for a finding across scans.
    /// </summary>
    /// <remarks>
    /// Application, category, endpoint, parameter and the role it was observed as. Not the
    /// severity (the model can revise it), the title (it can be reworded) or any response
    /// value. A fingerprint including those would report a new finding every time anything
    /// was rephrased, and a team that sees a wall of new findings every run stops reading.
    /// </remarks>
    public static string Fingerprint(
        Guid applicationId, string category, string? endpoint, string? parameter, string? observedAsRole)
    {
        var parts = string.Join('\u0000', applicationId, category, endpoint ?? "", parameter ?? "",
                                observedAsRole ?? "");
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(parts)))[..32].ToLowerInvariant();
    }

    /// <summary>
    /// Writes what a scan actually did onto the snapshot of what it was authorized to do.
    /// </summary>
    /// <remarks>
    /// Only two keys move: the checks that produced a verdict, and the areas nothing covered.
    /// <c>checksConfigured</c> is left exactly as the launcher wrote it, because coverage is
    /// executed over configured — a worker that could also rewrite the denominator could report
    /// full coverage from a run that executed one check.
    /// </remarks>
    private static string WithOutcome(
        string? snapshotJson, IReadOnlyList<string> checksExecuted, IReadOnlyList<string> untestedAreas)
    {
        try
        {
            var node = JsonNode.Parse(string.IsNullOrWhiteSpace(snapshotJson) ? "{}" : snapshotJson!)
                       as JsonObject ?? new JsonObject();
            node["checksExecuted"] = new JsonArray(checksExecuted.Select(c => (JsonNode)JsonValue.Create(c)!).ToArray());
            node["untestedAreas"] = new JsonArray(untestedAreas.Select(a => (JsonNode)JsonValue.Create(a)!).ToArray());
            return node.ToJsonString();
        }
        catch (JsonException)
        {
            // An unreadable snapshot is not repaired by inventing one. What the run did is kept,
            // and the absent scope keys make the scan read as unknown rather than as permitted.
            return JsonSerializer.Serialize(new { checksExecuted, untestedAreas });
        }
    }

    private async Task<SecurityScanSummary> BuildScanSummaryAsync(SecurityScan scan, CancellationToken ct)
    {
        // Read through the sightings, not through the findings' own scan id. That id says which
        // scan saw a flaw last, so reading a scan by it empties out every scan but the newest —
        // and an emptied scan does not read as "look elsewhere", it reads as a clean run.
        var sightings = await _db.SecurityScanFindings.AsNoTracking()
            .Where(link => link.SecurityScanId == scan.Id)
            .Join(_db.SecurityFindings.AsNoTracking(), link => link.SecurityFindingId, f => f.Id,
                  (link, f) => new { Link = link, Finding = f })
            .ToListAsync(ct);

        var summaries = sightings
            .OrderByDescending(row => row.Link.Severity)
            .Select(row => ToSummary(row.Finding, row.Link) with
            {
                // As this scan reported them. The finding row holds the latest assessment,
                // which is the right answer to a different question.
                Severity = row.Link.Severity,
                Confidence = row.Link.Confidence
            })
            .ToList();

        // Checks configured and executed come from the snapshot taken when the scan was
        // recorded, so a gate evaluated later reads the same numbers the scan reported rather
        // than whatever the scope says today.
        var snapshot = ReadSnapshot(scan.ScopeSnapshotJson);

        var gate = SecurityGateEvaluator.Evaluate(
            new SecurityScanCoverage(
                // A scan has run when a worker reported it, and at no other time. Queued means
                // nothing has happened yet; abandoned means nothing ever will. Both of those are
                // "not tested", and reading either as "tested, nothing found" is the one mistake
                // the gate exists to stop. Not keyed on CompletedAt: the sweep stamps that too.
                ScanRan: scan.Status == SecurityScanStatus.Completed,
                Profile: scan.Profile,
                RequestsIssued: scan.RequestsIssued,
                RequestsBlocked: scan.RequestsBlocked,
                ChecksConfigured: snapshot.Configured,
                ChecksExecuted: snapshot.Executed,
                UntestedAreas: snapshot.Untested),
            summaries.Select(f => new SecurityGateFinding(
                f.Id.ToString(), f.Category, f.Severity, f.Confidence, f.Status,
                f.IsNew, f.IsRegression, f.DispositionNote, f.DispositionByUserId?.ToString(),
                HasEvidence: true)).ToList());

        return new SecurityScanSummary(
            scan.Id, scan.Reference, scan.ApplicationId, scan.ProjectId, scan.EnvironmentId,
            scan.Profile, scan.Status, scan.AuthorizationNote,
            scan.RequestsIssued, scan.RequestsBlocked, scan.TestsExecuted, scan.TestsSkipped,
            scan.StartedAt, scan.CompletedAt, scan.DurationMs, summaries, gate, scan.ErrorMessage,
            snapshot.Untested, snapshot.Executed, snapshot.Configured,
            await RefusalExplanationAsync(_db, scan, ct));
    }

    /// <summary>The scope's refusals for one scan, explained. Shared with the run report.</summary>
    internal static async Task<string?> RefusalExplanationAsync(IQaNxtDbContext db, SecurityScan scan, CancellationToken ct)
    {
        if (scan.RequestsBlocked == 0) return null;
        var byReason = await db.SecurityBlockedRequests.Where(b => b.SecurityScanId == scan.Id)
            .GroupBy(b => b.Reason).Select(g => new { g.Key, Count = g.Count() }).ToListAsync(ct);
        var counts = byReason.ToDictionary(r => r.Key, r => r.Count);
        if (counts.Values.Sum() == 0)
            return $"{scan.RequestsBlocked} requests were refused by this application's security scope; the reasons were not recorded.";
        return ScopeRefusals.Explain(counts, scan.TestsSkipped);
    }

    private (string[] Configured, string[] Executed, string[] Untested) ReadSnapshot(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return (Array.Empty<string>(), Array.Empty<string>(), Array.Empty<string>());
        try
        {
            using var document = JsonDocument.Parse(json);
            string[] Read(string name) =>
                document.RootElement.TryGetProperty(name, out var element) && element.ValueKind == JsonValueKind.Array
                    ? element.EnumerateArray().Select(e => e.GetString() ?? string.Empty).ToArray()
                    : Array.Empty<string>();
            return (Read("checksConfigured"), Read("checksExecuted"), Read("untestedAreas"));
        }
        catch (JsonException error)
        {
            // A snapshot we cannot read means the gate sees no checks, which makes it REVIEW
            // rather than PASS. That is the right direction to fail in.
            _logger.LogWarning(error, "A security scan's scope snapshot could not be parsed.");
            return (Array.Empty<string>(), Array.Empty<string>(), Array.Empty<string>());
        }
    }

    private static SecurityScopeSummary ToSummary(SecurityScope s) => new(
        s.Id, s.ApplicationId, s.Enabled, s.AuthorizationNote, s.AuthorizedByUserId, s.AuthorizedAt,
        s.AllowedDomains, s.AllowedApiDomains, s.AllowedPaths, s.BlockedPaths, s.EnvironmentId,
        s.MaxRequestsPerSecond, s.MaxConcurrentRequests, s.MaxScanDurationMinutes,
        s.AllowActiveTesting, s.AllowDestructiveTesting, s.AllowProduction);

    /// <summary>One finding as a particular scan reported it.</summary>
    private static SecurityFindingSummary ToSummary(SecurityFinding f, SecurityScanFinding link)
        => ToSummary(f, isNew: link.WasNew, isRegression: link.WasRegression);

    private static SecurityFindingSummary ToSummary(SecurityFinding f, bool isNew, bool isRegression) => new(
        f.Id, f.Reference, f.Fingerprint, f.Category, f.Title, f.Severity, f.Confidence, f.Status,
        f.Cwe, f.OwaspWebCategory, f.OwaspApiCategory, f.Endpoint, f.Parameter, f.ObservedAsRole,
        f.FirstSeenAt, f.LastSeenAt, f.ResolvedAt, f.RegressedAt,
        f.DispositionNote, f.DispositionByUserId, isNew, isRegression, f.EvidencePath,
        f.HttpMethod, f.TestId, f.Description, f.Impact, f.Remediation, f.ReproductionSteps,
        SeverityExplanationOf(f.SeverityFactorsJson));

    /// <summary>
    /// The factors' own sentence ("High (14/19): straightforward to exploit, ..."), or null when
    /// none was recorded or it will not parse. A finding never fails to list because of it.
    /// </summary>
    public static string? SeverityExplanationOf(string? factorsJson)
    {
        if (string.IsNullOrWhiteSpace(factorsJson)) return null;
        try
        {
            using var document = System.Text.Json.JsonDocument.Parse(factorsJson);
            var root = document.RootElement;
            if (root.ValueKind != System.Text.Json.JsonValueKind.Object
                || !root.TryGetProperty("explanation", out var value)
                || value.ValueKind != System.Text.Json.JsonValueKind.String) return null;
            // The CVSS 3.1 vector derived from the same factors, when the engine recorded one (SEC-103).
            var cvss = root.TryGetProperty("cvssVector", out var vector) && vector.ValueKind == System.Text.Json.JsonValueKind.String
                && root.TryGetProperty("cvssScore", out var score) && score.ValueKind == System.Text.Json.JsonValueKind.Number
                ? $" CVSS 3.1 base {score.GetDouble().ToString("0.0", System.Globalization.CultureInfo.InvariantCulture)} ({vector.GetString()}), derived from these factors."
                : string.Empty;
            return value.GetString() + cvss;
        }
        catch (System.Text.Json.JsonException)
        {
            return null;
        }
    }
}
