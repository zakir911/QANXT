using System.Text.Json;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Security;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using QaNxt.Application.Text;

namespace QaNxt.Application.Security;

public sealed record StartSecurityScanRequest(
    Guid ApplicationId,
    SecurityProfile Profile = SecurityProfile.Standard,
    /// <summary>Narrow the run to these checks. Empty runs everything the surface implies;
    /// whatever is passed, the full implied set still travels as the configured set so the
    /// gate reads coverage honestly.</summary>
    IReadOnlyList<string>? ChecksToRun = null,
    /// <summary>Synthetic identities the scan may sign in as. Never real accounts.</summary>
    IReadOnlyList<SecurityScanIdentity>? Identities = null,
    /// <summary>Set when a schedule asked for this rather than a person.</summary>
    SecurityScanTrigger? Trigger = null,
    /// <summary>Which build this scan covers, when the caller knows. Recorded on the scan so
    /// a release assessment can match it directly instead of guessing from timestamps.</summary>
    string? ApplicationBuildRef = null);

/// <summary>
/// A schedule that started a scan: who set it up, and which schedule it was.
/// </summary>
/// <remarks>
/// Attribution, not authority. The permissions consulted are still the caller's, and a
/// scheduled run has none — so destructive testing and production scanning refuse themselves
/// by the same check that refuses them to any person who does not hold them. What this carries
/// is the answer to "who is accountable for this having run", which a scan with no user
/// otherwise loses entirely.
/// </remarks>
public sealed record SecurityScanTrigger(
    Guid ScheduleId, string ScheduleName, Guid? ConfiguredByUserId);

/// <param name="TotpSecret">The base32 seed of the test account's authenticator, when the owner
/// gives it, so the second-factor check can generate a current code and ask whether a used or an
/// expired one is refused. A secret like the password: carried to the worker, never reported.</param>
/// <param name="Tenant">The organisation the account belongs to, in a multi-tenant application.
/// The object-level checks then take their stranger from another tenant, and never from the
/// owner's own, where sharing a record may be right.</param>
public sealed record SecurityScanIdentity(
    string Label, string Username, string Password, string? Role = null, string? ResourceId = null,
    string? TotpSecret = null, string? Tenant = null);

public sealed record StartedSecurityScan(
    Guid SecurityScanId, string Reference, string Queue, string JobId,
    int Targets, int ChecksToRun, int ChecksConfigured, string Summary);

public interface ISecurityScanLauncher
{
    Task<Result<StartedSecurityScan>> StartAsync(
        StartSecurityScanRequest request, CancellationToken ct = default);
}

/// <summary>
/// Starting a security scan: the platform deciding, the worker doing.
/// </summary>
/// <remarks>
/// <para>
/// Everything that decides what is permitted happens here, before anything is queued. The
/// worker receives a scope it cannot widen, a target list it did not choose and a check list
/// the control plane selected — and the guard inside the engine refuses anything outside the
/// scope even so. A worker that looked up its own scope could be pointed at a different one by
/// whoever enqueued the job; a worker that receives one can only do what a person authorized.
/// </para>
/// <para>
/// The three refusals here are the same three the recording path makes, and deliberately so:
/// no enabled scope, no written authorization, production without the permission. Refusing at
/// both ends means a scan cannot be started around the check and cannot be recorded around it
/// either.
/// </para>
/// </remarks>
public sealed class SecurityScanLauncher : ISecurityScanLauncher
{
    /// <summary>How the scope snapshot is written.
    ///
    /// Camel case, like every other JSON this platform produces — the snapshot used to come out
    /// in two conventions at once, because the scope's own properties serialized as PascalCase
    /// while the fields added beside them were written camelCase by hand. Nothing read it yet,
    /// which is the only reason that was harmless.
    ///
    /// Deliberately **not** <c>JsonDefaults.Options</c>, which drops nulls. This is a record of
    /// what a scan was authorized to do, and "the scope named no environment" has to stay
    /// distinguishable from "this version did not record one". A null that disappears is a fact
    /// that disappears.
    ///
    /// Rows written before this keep their old casing, so anything that reads a snapshot has to
    /// match names without regard to case.</summary>
    private static readonly JsonSerializerOptions SnapshotFormat = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    };

    private readonly IQaNxtDbContext _db;
    private readonly ISecuritySurfaceService _surface;
    private readonly IJobQueue _queue;
    private readonly ITokenService _tokens;
    private readonly ICurrentUser _user;
    private readonly IAuditLogger _audit;
    private readonly IClock _clock;
    private readonly ILogger<SecurityScanLauncher> _logger;
    private readonly string _callbackBaseUrl;

    public SecurityScanLauncher(
        IQaNxtDbContext db, ISecuritySurfaceService surface, IJobQueue queue, ITokenService tokens,
        ICurrentUser user, IAuditLogger audit, IClock clock,
        ILogger<SecurityScanLauncher> logger, QaNxt.Application.Discovery.IPlatformUrls urls)
    {
        _db = db;
        _surface = surface;
        _queue = queue;
        _tokens = tokens;
        _user = user;
        _audit = audit;
        _clock = clock;
        _logger = logger;
        // The same URL discovery and execution are told: the one that works from where the
        // worker runs, not the one the API believes it is reachable at.
        _callbackBaseUrl = urls.ApiBaseUrl;
    }

    public async Task<Result<StartedSecurityScan>> StartAsync(
        StartSecurityScanRequest request, CancellationToken ct = default)
    {
        var application = await _db.Applications.AsNoTracking()
            .FirstOrDefaultAsync(a => a.Id == request.ApplicationId, ct);
        if (application is null)
            return Result<StartedSecurityScan>.Failure(Error.NotFound("The application"));

        var scope = await _db.SecurityScopes.AsNoTracking()
            .FirstOrDefaultAsync(s => s.ApplicationId == request.ApplicationId, ct);

        // What discovery watched the application's own code send, for choosing where a failed
        // sign-in is made. Only POSTs carrying a sample can be a sign-in.
        var observedRequests = await _db.ApiEndpoints.AsNoTracking()
            .Where(e => e.ApplicationId == request.ApplicationId && e.Method == "POST" && e.RequestSampleJson != null)
            .Select(e => new ObservedRequest(e.Method, e.UrlTemplate, e.RequestContentType, e.RequestSampleJson))
            .ToListAsync(ct);

        if (scope is null || !scope.Enabled || string.IsNullOrWhiteSpace(scope.AuthorizationNote))
        {
            return Result<StartedSecurityScan>.Failure(Error.SecurityPolicy(
                "This application has no enabled security scope carrying a written authorization, so "
                + "no scan can be started against it. Somebody with security:authorize has to say, in "
                + "writing, that it may be tested."));
        }

        // Destructive and production are each checked here as well as in the guard. The guard
        // refuses one request at a time; this refuses the scan, which is what somebody asked for.
        if (scope.AllowDestructiveTesting && !_user.HasPermission(Permissions.SecurityScanDestructive))
        {
            return Result<StartedSecurityScan>.Failure(Error.Forbidden(
                "This scope permits destructive testing and you do not hold security:scan:destructive. "
                + "Both are required, and neither grants the other."));
        }

        var environment = scope.EnvironmentId is { } environmentId
            ? await _db.Environments.AsNoTracking().FirstOrDefaultAsync(e => e.Id == environmentId, ct)
            : null;
        var isProduction = environment?.Kind == EnvironmentKind.Production;

        if (isProduction && !_user.HasPermission(Permissions.SecurityProduction))
        {
            return Result<StartedSecurityScan>.Failure(Error.Forbidden(
                "Scanning a production environment requires security:production, which is held at "
                + "organization level. Production security testing is off by default."));
        }

        // The surface decides where to point checks. A scan of an undiscovered application would
        // issue no requests and report as a scan, which is worse than refusing.
        var surface = await _surface.ForApplicationAsync(request.ApplicationId, ct);
        if (!surface.IsSuccess) return Result<StartedSecurityScan>.Failure(surface.Error!);

        var implied = surface.Value!.ChecksImplied;
        if (surface.Value.Items.Count == 0 || implied.Count == 0)
        {
            return Result<StartedSecurityScan>.Failure(Error.Validation(
                "Nothing has been discovered for this application, so there is nowhere to point a "
                + "security check. Run discovery first. A scan with no targets would issue no requests "
                + "and still be recorded as a scan, which reads as a clean result."));
        }

        var requested = request.ChecksToRun is { Count: > 0 }
            ? request.ChecksToRun.Where(c => implied.Contains(c)).ToList()
            : implied.ToList();

        if (requested.Count == 0)
        {
            return Result<StartedSecurityScan>.Failure(Error.Validation(
                "None of the checks requested is implied by what discovery found for this application, "
                + $"so the scan would run nothing. Implied here: {string.Join(", ", implied)}."));
        }

        var now = _clock.UtcNow;
        var scan = new SecurityScan
        {
            // Taken from the application rather than from ambient context, because there may be
            // no ambient context: a scan started by a schedule runs in a cross-tenant sweep, and
            // the context's tenant enforcement deliberately stands back there. Left to it, a
            // scheduled scan was written with an empty organization — belonging to nobody,
            // invisible to the tenant whose application it scanned, and visible to any query
            // that runs without a filter.
            OrganizationId = application.OrganizationId,
            ApplicationId = application.Id,
            ProjectId = application.ProjectId,
            EnvironmentId = scope.EnvironmentId,
            Reference = $"SCAN-{now:yyyyMMdd}-{Guid.NewGuid().ToString("N")[..6].ToUpperInvariant()}",
            Profile = request.Profile,
            Status = SecurityScanStatus.Queued,
            ApplicationBuildRef = string.IsNullOrWhiteSpace(request.ApplicationBuildRef)
                ? null : request.ApplicationBuildRef.Trim(),
            AuthorizationNote = scope.AuthorizationNote,
            // The snapshot is written now, from the scope as authorized now, so a gate evaluated
            // later reads what this scan was permitted rather than what the scope says then.
            ScopeSnapshotJson = JsonSerializer.Serialize(new
            {
                scope.AllowedDomains, scope.AllowedApiDomains, scope.AllowedPaths, scope.BlockedPaths,
                scope.EnvironmentId, scope.MaxRequestsPerSecond, scope.MaxConcurrentRequests,
                scope.MaxScanDurationMinutes, scope.AllowActiveTesting, scope.AllowDestructiveTesting,
                scope.AllowProduction, scope.AuthorizationNote, scope.AuthorizedByUserId, scope.AuthorizedAt,
                checksConfigured = implied,
                checksExecuted = Array.Empty<string>(),
                untestedAreas = surface.Value.Caveats
            }, SnapshotFormat),
            StartedAt = now,
            // The person who asked, or the person who set up the schedule that asked. Never
            // nobody, where there is somebody to name.
            CreatedByUserId = _user.UserId ?? request.Trigger?.ConfiguredByUserId
        };
        _db.SecurityScans.Add(scan);
        await _db.SaveChangesAsync(ct);

        var token = _tokens.IssueWorkerToken(
            application.OrganizationId, scan.Id, "security", TimeSpan.FromMinutes(
                Math.Max(scope.MaxScanDurationMinutes * 2, 30)));

        var job = new
        {
            jobId = scan.Id.ToString(),
            securityScanId = scan.Id.ToString(),
            organizationId = application.OrganizationId.ToString(),
            projectId = application.ProjectId.ToString(),
            applicationId = application.Id.ToString(),
            environmentId = scope.EnvironmentId?.ToString(),
            baseUrl = environment?.BaseUrl ?? application.BaseUrl,
            profile = request.Profile.ToString().ToLowerInvariant(),
            scope = new
            {
                enabled = scope.Enabled,
                authorizationNote = scope.AuthorizationNote,
                allowedDomains = Split(scope.AllowedDomains),
                allowedApiDomains = Split(scope.AllowedApiDomains),
                allowedPaths = Split(scope.AllowedPaths),
                blockedPaths = Split(scope.BlockedPaths),
                environmentId = scope.EnvironmentId?.ToString(),
                maxRequestsPerSecond = scope.MaxRequestsPerSecond,
                maxConcurrentRequests = scope.MaxConcurrentRequests,
                maxScanDurationMinutes = scope.MaxScanDurationMinutes,
                allowActiveTesting = scope.AllowActiveTesting,
                allowDestructiveTesting = scope.AllowDestructiveTesting,
                allowProduction = scope.AllowProduction
            },
            targets = surface.Value.Items.Select(item => new
            {
                kind = item.Kind == SecuritySurfaceKind.Page ? "page" : "endpoint",
                identifier = item.Identifier,
                httpMethod = item.HttpMethod,
                requiresAuthentication = item.RequiresAuthentication,
                // So the worker can floor the risk of every probe against it. A check that
                // declares its own request merely active is describing a read; against an
                // address the surface knows changes state, that declaration is wrong, and the
                // scope guard would wave it through on an authorisation nobody gave.
                changesState = item.ChangesState,
                parameters = item.Parameters,
                checks = item.RelevantChecks,
                // The page a check may read before and after acting, so it can observe a
                // change rather than infer one from the verb.
                witnessUrl = item.WitnessIdentifier,
                // The sockets discovery saw the browser open, on the item the application-wide
                // probes are attached to. Omitted where there are none.
                socketPaths = item.SocketPaths,
                // On a declared approval step: where the record it approves is raised.
                raisedThrough = item.RaisedThrough,
                // A page reached only as another account: which one, so a stored value can be
                // read back on it as the account that reviews it (SEC-003).
                reachedAs = item.ReachedAs,
                // And one address as discovery saw it, for a check that has to issue the
                // request rather than describe it. The identifier above has the query
                // stripped, which loses the record id on any application that puts it there.
                sampleUrl = item.SampleIdentifier,
                // What a check that must send this endpoint's request should send. The write
                // checks establish nothing against a request the endpoint refuses, and an
                // empty body is refused by every form endpoint that validates its fields.
                requestContentType = item.RequestContentType,
                requestSample = item.RequestSampleJson,
                requestTokenField = item.RequestTokenField,
                // What the application's own interface says about this write, where two
                // accounts were read on the screen whose control calls it. Omitted entirely
                // when nothing was read, so a check cannot mistake absence for "not
                // restricted" — it falls back to the weaker evidence and says which it used.
                declaredRestrictedControl = item.DeclaredRestrictedControl is null ? null : new
                {
                    controlName = item.DeclaredRestrictedControl.ControlName,
                    screenUrl = item.DeclaredRestrictedControl.ScreenUrl,
                    shownTo = item.DeclaredRestrictedControl.ShownTo,
                    withheldFrom = item.DeclaredRestrictedControl.WithheldFrom
                }
            }),
            checksToRun = requested,
            checksConfigured = implied,
            identities = (request.Identities ?? Array.Empty<SecurityScanIdentity>()).Select(i => new
            {
                label = i.Label, username = i.Username, password = i.Password,
                role = i.Role, resourceId = i.ResourceId, totpSecret = i.TotpSecret, tenant = i.Tenant
            }),
            // Where this application's sign-in is, so the authentication checks can make a
            // failed one happen instead of guessing an address and reporting that they
            // concluded nothing. Omitted when the owner declared nothing to pass on.
            signIn = SecuritySurfaceService.DeclaredSignIn(application, observedRequests) is { } declaredSignIn
                ? new
                {
                    endpoint = declaredSignIn.Endpoint,
                    method = declaredSignIn.Method,
                    contentType = declaredSignIn.ContentType,
                    usernameField = declaredSignIn.UsernameField,
                    passwordField = declaredSignIn.PasswordField
                }
                : null,
            // How long the owner says a session lasts, from the business rules. Without a stated
            // limit the session check says it was not asked rather than guessing a policy.
            sessionLimits = QaNxt.Application.Forms.OwnerExpectations.Parse(application.BusinessRules) is var stated
                && (stated.IdleSeconds is not null || stated.AbsoluteSeconds is not null)
                ? new { idleSeconds = stated.IdleSeconds, absoluteSeconds = stated.AbsoluteSeconds }
                : null,
            // The largest request body the owner says the application accepts (API-009); without
            // one the payload check asks only whether 12 MB is refused.
            requestLimitBytes = QaNxt.Application.Forms.OwnerExpectations.Parse(application.BusinessRules).RequestLimitBytes,
            // Socket messages the owner says only one role may send (SEC-066).
            socketRules = QaNxt.Application.Forms.OwnerExpectations.Parse(application.BusinessRules).SocketRules
                .Select(r => new { path = r.Path, message = r.Message, role = r.Role }).ToList(),
            callerMayRunDestructiveScans = _user.HasPermission(Permissions.SecurityScanDestructive),
            isProductionEnvironment = isProduction,
            productionTestingAuthorized = isProduction && _user.HasPermission(Permissions.SecurityProduction),
            // The environment's own answer, and only where the two above already say yes. Three
            // switches rather than two: a scan may sign in to production only where whoever owns
            // that deployment has said in writing that it may. It authorizes authentication and
            // nothing else — every other state change against production stays refused in the
            // guard, and a probe submitting a password the application did not declare is not
            // authentication and is never marked as one.
            productionSignInAuthorized = isProduction
                && _user.HasPermission(Permissions.SecurityProduction)
                && environment?.ProductionSignInAuthorized == true,
            callbackToken = token,
            callbackBaseUrl = _callbackBaseUrl,
            correlationId = _user.CorrelationId ?? scan.Id.ToString()
        };

        var jobId = await _queue.EnqueueAsync(QueueNames.Security, "security-scan", job, ct);

        await _audit.LogAsync(AuditAction.SecurityScanStarted, nameof(SecurityScan), scan.Id,
            $"Started security scan {scan.Reference} against application {application.Id}",
            new
            {
                scan.Reference, profile = request.Profile.ToString(),
                targets = surface.Value.Items.Count,
                checksToRun = requested.Count, checksConfigured = implied.Count,
                identities = request.Identities?.Count ?? 0,
                // Named so the trail answers "why did this run" for a scan nobody started by
                // hand, which is otherwise the one thing an unattended scan cannot say.
                startedBy = request.Trigger is null ? "a person" : "a schedule",
                scheduleId = request.Trigger?.ScheduleId,
                scheduleName = request.Trigger?.ScheduleName
            },
            // From the application, not from the caller: a scheduled scan has no signed-in user
            // for the logger to fall back to, and an unaudited security scan is the one kind
            // there must never be.
            organizationId: application.OrganizationId,
            projectId: application.ProjectId, ct: ct);

        _logger.LogInformation(
            "Queued security scan {Reference} with {Targets} target(s) and {Checks} check(s)",
            scan.Reference, surface.Value.Items.Count, requested.Count);

        var narrowed = requested.Count < implied.Count;
        return Result<StartedSecurityScan>.Success(new StartedSecurityScan(
            scan.Id, scan.Reference, QueueNames.Security, jobId,
            surface.Value.Items.Count, requested.Count, implied.Count,
            $"Queued {scan.Reference}: {requested.Count} of {Say.Count(implied.Count, "implied check")} across "
            + $"{Say.Count(surface.Value.Items.Count, "discovered target")}."
            + (narrowed
                ? " This is a narrowed run, so it will report as partial coverage and cannot pass the "
                  + "gate on that basis."
                : ScopeRefusals.BeforeLaunch(request.Profile, scope.AllowActiveTesting) is { } refusal
                    ? " " + refusal
                    : " Every check the discovered surface implies is running.")
            + $" {Say.Count(surface.Value.Caveats.Count, "caveat")} apply to that surface, the first being that it "
            + "describes what discovery walked rather than the application."));
    }

    private static string[] Split(string? value)
        => string.IsNullOrWhiteSpace(value)
            ? Array.Empty<string>()
            : value.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
}
