using QaNxt.Application.Applications;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Discovery;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Testing;
using Microsoft.EntityFrameworkCore;

namespace QaNxt.Application.Security;

public interface ISecuritySurfaceService
{
    Task<Result<SecurityAttackSurface>> ForApplicationAsync(
        Guid applicationId, CancellationToken ct = default);
}

/// <summary>Reads the knowledge graph and hands it to the attack surface derivation.
///
/// Everything interesting is in <see cref="SecurityAttackSurfaceBuilder"/>, which is pure and
/// unit tested. This is the part that talks to the database, and it is deliberately thin so
/// the rules stay arguable in a test rather than inferred from a query.</summary>
public sealed class SecuritySurfaceService : ISecuritySurfaceService
{
    private readonly IQaNxtDbContext _db;
    public SecuritySurfaceService(IQaNxtDbContext db) => _db = db;

    public async Task<Result<SecurityAttackSurface>> ForApplicationAsync(
        Guid applicationId, CancellationToken ct = default)
    {
        var application = await _db.Applications.AsNoTracking()
            .FirstOrDefaultAsync(a => a.Id == applicationId, ct);
        if (application is null)
            return Result<SecurityAttackSurface>.Failure(Error.NotFound("The application"));

        var pages = await _db.ApplicationPages.AsNoTracking().Active()
            .Where(p => p.ApplicationId == applicationId)
            .Select(p => new
            {
                p.Id, p.Route, p.NormalizedUrl, p.Kind, p.RequiresAuthentication, p.LastSeenAt, p.Url,
                p.ControlsOfferedByAccountJson, p.ReachedAsAccount
            })
            .ToListAsync(ct);

        // What each screen offered which account, by normalized address.
        //
        // Read here rather than in the builder, which is pure; this is a stored reading. Only
        // screens two or more accounts were asked about are kept: an account absent from the
        // object was not asked, which is different from being shown nothing, and one reading
        // cannot support a comparison at all.
        var controlsOffered = pages
            .Where(page => page.ControlsOfferedByAccountJson is { Length: > 0 })
            .Select(page => (page.NormalizedUrl, Offered: ReadControlsOffered(page.ControlsOfferedByAccountJson!)))
            .Where(entry => entry.Offered is { Count: > 1 })
            .ToDictionary(entry => entry.NormalizedUrl, entry => entry.Offered!, StringComparer.OrdinalIgnoreCase);

        var pageIds = pages.Select(p => p.Id).ToList();
        var elements = await _db.ApplicationElements.AsNoTracking()
            .Where(e => pageIds.Contains(e.ApplicationPageId))
            .Select(e => new { e.ApplicationPageId, e.Kind, e.Name, e.Type, e.Label })
            .ToListAsync(ct);

        var elementsByPage = elements
            .GroupBy(e => e.ApplicationPageId)
            .ToDictionary(
                group => group.Key,
                group => (IReadOnlyList<SecurityAttackSurfaceBuilder.ElementInput>)group
                    .Select(e => new SecurityAttackSurfaceBuilder.ElementInput(e.Kind, e.Name, e.Type, e.Label))
                    .ToList());

        // Read as rows first and mapped afterwards, because what the application's interface
        // says about a write is a comparison between two stored readings and a query cannot
        // make it. The shape of the projection is otherwise unchanged.
        var endpointRows = await _db.ApiEndpoints.AsNoTracking()
            .Where(e => e.ApplicationId == applicationId)
            .Select(e => new
            {
                e.Id, e.Method, e.UrlTemplate, e.SampleUrl, e.RequiresAuthentication,
                e.RequestContentType, e.RequestSampleJson, e.LastSeenAt,
                WitnessUrl = e.TriggeredByPageId == null
                    ? null
                    : _db.ApplicationPages.Where(p => p.Id == e.TriggeredByPageId)
                        .Select(p => p.Url).FirstOrDefault(),
                e.TriggeredByControlName,
                e.TriggeredByControlPage
            })
            .ToListAsync(ct);

        var endpoints = endpointRows
            .Select(e => new SecurityAttackSurfaceBuilder.EndpointInput(
                e.Id, e.Method, e.UrlTemplate, e.SampleUrl, e.RequiresAuthentication,
                e.RequestContentType, e.RequestSampleJson, e.LastSeenAt,
                e.WitnessUrl,
                // An observed endpoint has no declared token field: nothing was read from a
                // form here, so the anti-forgery check sends the token in a header only and
                // says so when the endpoint refuses.
                null,
                // Nor a declared file field. Whether an observed call takes a file is read from
                // the content type it was observed with, which the branch above already does;
                // this signal exists for forms, whose content type is narrowed on purpose.
                false,
                DeclaredRestriction(e.TriggeredByControlName, e.TriggeredByControlPage, controlsOffered)))
            .ToList();

        // Forms, for the endpoints they declare they write to. Discovery never submits one, so
        // without this an API's writes are never on the surface and every write check is
        // skipped for the endpoints that actually write.
        var forms = await _db.ApplicationForms.AsNoTracking()
            .Where(f => f.ApplicationId == applicationId && f.IsPresent)
            .Select(f => new SecurityAttackSurfaceBuilder.FormInput(
                f.Id, f.Route, f.Action, f.Method, f.PageUrl, f.HasCsrfToken,
                f.Page!.RequiresAuthentication, f.LastSeenAt, f.ModelJson))
            .ToListAsync(ct);

        // The links discovery would not follow, recorded by the ingest as gaps because their
        // own words say they change something. The gap is where this used to stop: the
        // address never reached the surface, so nothing probed it even where destructive
        // testing was authorized, and a GET that changes state went untested on every
        // application that has one. The path is stored; the base URL makes it an address
        // again.
        var stateChangeGaps = await _db.CoverageGaps.AsNoTracking()
            .Where(g => g.ApplicationId == applicationId
                     && g.Source == CoverageGapSources.Discovery
                     && g.Missing.StartsWith(StateChangeGapPrefix))
            .Select(g => new { g.Missing, g.UpdatedAt, g.CreatedAt })
            .ToListAsync(ct);

        var stateChangingLinks = stateChangeGaps
            .Select(g => g.Missing[StateChangeGapPrefix.Length..].Trim())
            .Where(path => !string.IsNullOrWhiteSpace(path))
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .Select(path => Uri.TryCreate(application.BaseUrl, UriKind.Absolute, out var baseUri)
                            && Uri.TryCreate(baseUri, path, out var absolute)
                ? new SecurityAttackSurfaceBuilder.StateChangingLinkInput(
                    absolute.ToString(), application.UpdatedAt ?? application.CreatedAt)
                : null)
            .Where(link => link is not null)
            .Select(link => link!)
            .ToList();

        var pageInputs = pages.Select(p => new SecurityAttackSurfaceBuilder.PageInput(
            p.Id, p.Route, p.NormalizedUrl, p.Kind, p.RequiresAuthentication, p.LastSeenAt,
            elementsByPage.TryGetValue(p.Id, out var found)
                ? found
                : Array.Empty<SecurityAttackSurfaceBuilder.ElementInput>(),
            p.Url, p.ReachedAsAccount)).ToList();

        // Where the application signs in, from its own configuration: the login URL, or the
        // token endpoint a JSON sign-in declares in its login flow. A crawl cannot find this
        // — the authenticator uses it before the crawl starts, so it is never an observed
        // request, and a JSON sign-in has no login page to classify either.
        var signIn = SignInFrom(application);

        return Result<SecurityAttackSurface>.Success(
            SecurityAttackSurfaceBuilder.Build(applicationId, pageInputs, endpoints, forms, signIn,
                stateChangingLinks, DeclaredApis(application),
                (application.ObservedSocketPaths ?? string.Empty)
                    .Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries),
                DeclaredApprovals(application)));
    }

    /// <summary>
    /// The sign-in address the owner configured, preferring the token endpoint where the
    /// application signs in with one.
    ///
    /// The login flow's tokenEndpoint comes first because for a token sign-in the login URL
    /// may be a page a person visits while the endpoint is what receives the credentials, and
    /// the endpoint is the one worth testing. Relative values are resolved against the base
    /// URL; anything that is not an address is left out rather than guessed at.
    /// </summary>
    /// <summary>The prefix the discovery ingest writes these gaps under. Shared rather than
    /// repeated, because two spellings of it would make this silently find nothing.</summary>
    internal const string StateChangeGapPrefix = "whether this link changes state: ";

    /// <summary>The API addresses the owner wrote in the knowledge box, made absolute on the
    /// application's own host. Treated as needing a session, because an API nobody links to is
    /// almost always one a signed-in client calls; the missing-authorization check still asks
    /// it without one, which is how a public one would show.</summary>
    public static IReadOnlyList<SecurityAttackSurfaceBuilder.EndpointInput> DeclaredApis(Domain.Applications.Application application)
    {
        if (!Uri.TryCreate(application.BaseUrl, UriKind.Absolute, out var baseUri)) return Array.Empty<SecurityAttackSurfaceBuilder.EndpointInput>();
        var host = baseUri.GetLeftPart(UriPartial.Authority);
        return Forms.TestingProfile.FromJson(application.TestingConfigJson).Known().Apis
            .Select(api =>
            {
                var url = host + api.Path;
                return new SecurityAttackSurfaceBuilder.EndpointInput(
                    StableId($"declared-api {api.Method} {url}"), api.Method, url, url,
                    RequiresAuthentication: true,
                    // The body the owner wrote is what the write checks send around each probe.
                    RequestContentType: api.BodyJson is null ? null : "application/json", RequestSampleJson: api.BodyJson,
                    LastSeenAt: application.UpdatedAt ?? application.CreatedAt);
            })
            .ToList();
    }

    /// <summary>The approval steps the owner wrote in the knowledge box, made absolute on the
    /// application's own host.</summary>
    public static IReadOnlyList<SecurityAttackSurfaceBuilder.DeclaredApprovalInput> DeclaredApprovals(Domain.Applications.Application application)
    {
        if (!Uri.TryCreate(application.BaseUrl, UriKind.Absolute, out var baseUri)) return Array.Empty<SecurityAttackSurfaceBuilder.DeclaredApprovalInput>();
        var host = baseUri.GetLeftPart(UriPartial.Authority);
        return Forms.TestingProfile.FromJson(application.TestingConfigJson).Known().Approvals
            .Select(a => new SecurityAttackSurfaceBuilder.DeclaredApprovalInput(
                StableId($"declared-approval {host}{a.ApprovePath} {host}{a.RaisePath}"), host + a.ApprovePath, host + a.RaisePath, a.RaiseBodyJson))
            .ToList();
    }

    private static Guid StableId(string text)
        => new(System.Security.Cryptography.MD5.HashData(System.Text.Encoding.UTF8.GetBytes(text)));

    private static SecurityAttackSurfaceBuilder.SignInInput? SignInFrom(Domain.Applications.Application application)
    {
        var declared = DeclaredSignIn(application);
        return declared is null
            ? null
            : new SecurityAttackSurfaceBuilder.SignInInput(
                declared.Endpoint, application.UpdatedAt ?? application.CreatedAt);
    }

    /// <summary>What the owner said about this application's sign-in, resolved to an address
    /// and the names of the two fields that carry the credentials.
    ///
    /// Shared with the scan launcher, which passes it to the worker. The authentication
    /// checks have to be able to make a failed sign-in happen, and against a JSON API there
    /// is no form to submit: the engine's fallback was a guessed <c>POST /api/session</c>
    /// with a guessed body, so on an API whose sign-in is anywhere else every attempt was a
    /// 404 and the lockout check could only report that it had concluded nothing. The
    /// application has declared all of this since token sign-in was added; it was never
    /// handed to the scan.
    ///
    /// Field names are left null when unset rather than defaulted here, so the one place
    /// that knows the usual spellings stays the one place that tries them.</summary>
    public static DeclaredSignInDetails? DeclaredSignIn(
        Domain.Applications.Application application,
        IEnumerable<ObservedRequest>? observed = null)
    {
        // A form login's address is the page the form is on, and posting the credentials there
        // is right for an application that renders its sign-in on the server: the page posts to
        // itself, or the engine finds the form on it first. A client-rendered application has no
        // form in that page at all. Its code sends the credentials as a request, and posting to
        // the page reached the shell, which answers everything 200: six identical answers read
        // as six failed sign-ins never throttled, and none of the default passwords working
        // (defect 236). Discovery watched the application sign in, so the request its own code
        // made is the better declaration, where one was seen. A token endpoint the owner named
        // still wins: that is a statement, and this is an observation.
        if (LoginFlowHints.Read(application.LoginFlowJson, "tokenEndpoint") is null
            && application.AuthStrategy != AuthenticationStrategy.TokenLogin
            && ObservedSignIn(observed) is { } seen)
        {
            return seen;
        }

        var declared = LoginFlowHints.Read(application.LoginFlowJson, "tokenEndpoint")
                       ?? application.LoginUrl;
        if (string.IsNullOrWhiteSpace(declared)) return null;

        if (!Uri.TryCreate(declared, UriKind.Absolute, out var absolute))
        {
            if (!Uri.TryCreate(application.BaseUrl, UriKind.Absolute, out var baseUri)) return null;
            if (!Uri.TryCreate(baseUri, declared, out absolute)) return null;
        }

        if (absolute.Scheme != Uri.UriSchemeHttp && absolute.Scheme != Uri.UriSchemeHttps) return null;

        // A token sign-in takes JSON; a form login is form-encoded. Where the owner declared
        // a token endpoint, that is what they declared it for.
        var isToken = LoginFlowHints.Read(application.LoginFlowJson, "tokenEndpoint") is not null
                      || application.AuthStrategy == AuthenticationStrategy.TokenLogin;

        return new DeclaredSignInDetails(
            absolute.ToString(),
            "POST",
            isToken ? "json" : "form",
            LoginFlowHints.Read(application.LoginFlowJson, "usernameField"),
            LoginFlowHints.Read(application.LoginFlowJson, "passwordField"));
    }

    private static readonly string[] PasswordKeys = { "password", "passwd", "pass", "pwd", "secret" };
    private static readonly string[] UsernameKeys = { "username", "user", "email", "login", "identifier", "userid", "user_name", "name" };

    /// <summary>The sign-in request discovery saw the application make: a JSON POST whose body
    /// carried a password-named field beside an identity-named one. The field names are read
    /// from the body that was sent, which is what the application's code calls them. Null when
    /// there is none, or more than one address fits, because choosing between two would be a
    /// guess presented as an observation.</summary>
    public static DeclaredSignInDetails? ObservedSignIn(IEnumerable<ObservedRequest>? observed)
    {
        if (observed is null) return null;
        var fits = new List<DeclaredSignInDetails>();
        foreach (var request in observed)
        {
            if (!string.Equals(request.Method, "POST", StringComparison.OrdinalIgnoreCase)) continue;
            if (request.ContentType is null || !request.ContentType.Contains("json", StringComparison.OrdinalIgnoreCase)) continue;
            if (string.IsNullOrWhiteSpace(request.SampleJson)) continue;
            if (!Uri.TryCreate(request.Url, UriKind.Absolute, out var url)
                || (url.Scheme != Uri.UriSchemeHttp && url.Scheme != Uri.UriSchemeHttps)) continue;

            List<string> keys;
            try
            {
                using var document = System.Text.Json.JsonDocument.Parse(request.SampleJson);
                if (document.RootElement.ValueKind != System.Text.Json.JsonValueKind.Object) continue;
                keys = document.RootElement.EnumerateObject().Select(p => p.Name).ToList();
            }
            catch (System.Text.Json.JsonException)
            {
                continue;
            }

            var password = keys.FirstOrDefault(k => PasswordKeys.Contains(k, StringComparer.OrdinalIgnoreCase));
            var username = keys.FirstOrDefault(k => UsernameKeys.Contains(k, StringComparer.OrdinalIgnoreCase));
            if (password is null || username is null) continue;

            // A change-password or registration request carries the same two fields and more.
            // A sign-in carries the two, and perhaps a "remember me"; anything wider is not
            // read as one.
            if (keys.Count > 3) continue;
            if (fits.Any(f => string.Equals(f.Endpoint, url.ToString(), StringComparison.OrdinalIgnoreCase))) continue;
            fits.Add(new DeclaredSignInDetails(url.ToString(), "POST", "json", username, password));
        }
        return fits.Count == 1 ? fits[0] : null;
    }

    /// <summary>
    /// What the application's interface says about the write a control calls, or null.
    ///
    /// Joins the two halves: an endpoint knows which control's press revealed it, and a page
    /// knows which accounts were shown that control. Returns evidence only when the two
    /// readings actually disagree — shown to at least one account and withheld from at least
    /// one other. Everything else is null, and null means "nothing was read", never "not
    /// restricted": the checks fall back to the weaker evidence they had and say so.
    /// </summary>
    private static SecurityAttackSurfaceBuilder.RestrictedControlEvidence? DeclaredRestriction(
        string? controlName,
        string? screenUrl,
        IReadOnlyDictionary<string, Dictionary<string, List<string>>> controlsOffered)
    {
        if (string.IsNullOrWhiteSpace(controlName) || string.IsNullOrWhiteSpace(screenUrl)) return null;
        if (!controlsOffered.TryGetValue(screenUrl, out var byAccount)) return null;

        var (shown, withheld) = WhoWasOffered(byAccount, controlName);
        if (shown.Count == 0 || withheld.Count == 0) return null;

        return new SecurityAttackSurfaceBuilder.RestrictedControlEvidence(
            controlName, screenUrl, shown, withheld);
    }

    /// <summary>
    /// The stored per-account control reading for one page, or null when it cannot be read.
    ///
    /// A malformed value is treated as absent rather than thrown on. This is evidence a crawl
    /// wrote, and a privilege check that cannot read it should fall back to the weaker reasoning
    /// it had before rather than fail the whole attack surface.
    /// </summary>
    private static Dictionary<string, List<string>>? ReadControlsOffered(string json)
    {
        try
        {
            return System.Text.Json.JsonSerializer.Deserialize<Dictionary<string, List<string>>>(json);
        }
        catch (System.Text.Json.JsonException)
        {
            return null;
        }
    }

    /// <summary>
    /// Who was shown a named control on one screen, and who was not.
    ///
    /// Both lists have to be non-empty before the comparison says anything about permission: a
    /// control everybody is shown is not restricted, and one nobody is shown was simply not
    /// found on that screen by any account — a statement about the reading, not about rights.
    /// </summary>
    private static (List<string> Shown, List<string> Withheld) WhoWasOffered(
        Dictionary<string, List<string>> byAccount, string controlName)
    {
        var shown = new List<string>();
        var withheld = new List<string>();
        foreach (var pair in byAccount)
        {
            if (pair.Value.Contains(controlName, StringComparer.Ordinal)) shown.Add(pair.Key);
            else withheld.Add(pair.Key);
        }
        return (shown, withheld);
    }

}

/// <summary>A sign-in the owner declared: the address, how the credentials are carried, and
/// the field names when they were given.</summary>
/// <summary>A request discovery saw the application's own code make, as far as choosing a
/// sign-in needs it.</summary>
public sealed record ObservedRequest(string Method, string Url, string? ContentType, string? SampleJson);

public sealed record DeclaredSignInDetails(
    string Endpoint, string Method, string ContentType, string? UsernameField, string? PasswordField);
