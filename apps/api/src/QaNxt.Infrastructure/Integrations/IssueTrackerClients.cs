using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using QaNxt.Application.Applications;
using QaNxt.Application.Contracts;
using QaNxt.Application.Integrations;
using QaNxt.Domain.Enums;

namespace QaNxt.Infrastructure.Integrations;

/// <summary>What the two trackers share: the target policy, a timeout, no redirects, and an error
/// a person can act on read out of whatever the tracker answered.</summary>
public abstract class IssueTrackerClient : IIssueTracker
{
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(20);
    private readonly IHttpClientFactory _clients;
    private readonly ITargetPolicy _targets;

    protected IssueTrackerClient(IHttpClientFactory clients, ITargetPolicy targets)
    {
        _clients = clients; _targets = targets;
    }

    public abstract IntegrationKind Kind { get; }
    public abstract Task<TrackerResult> CreateAsync(TrackerIssue issue, IReadOnlyDictionary<string, string> settings,
        IReadOnlyDictionary<string, string> credentials, CancellationToken ct = default);
    public abstract Task<TrackerResult> CommentAsync(string key, string text, IReadOnlyDictionary<string, string> settings,
        IReadOnlyDictionary<string, string> credentials, CancellationToken ct = default);

    protected async Task<(TrackerResult? Failure, JsonDocument? Body)> SendAsync(
        string url, string body, string contentType, AuthenticationHeaderValue auth, CancellationToken ct)
    {
        if (!_targets.IsAllowed(url, Array.Empty<string>(), out var reason))
            return (TrackerResult.Failed($"the tracker's address was refused: {reason}"), null);
        using var request = new HttpRequestMessage(HttpMethod.Post, url)
        {
            Content = new StringContent(body, Encoding.UTF8)
        };
        request.Content.Headers.ContentType = MediaTypeHeaderValue.Parse(contentType);
        request.Headers.Authorization = auth;
        request.Headers.Accept.ParseAdd("application/json");
        var client = _clients.CreateClient("notifications");
        client.Timeout = Timeout;
        try
        {
            using var response = await client.SendAsync(request, ct);
            var text = await response.Content.ReadAsStringAsync(ct);
            var status = (int)response.StatusCode;
            JsonDocument? json = null;
            try { json = text.Length > 0 ? JsonDocument.Parse(text) : null; } catch (JsonException) { }
            if (!response.IsSuccessStatusCode)
            {
                var said = json is null ? null : Message(json.RootElement);
                json?.Dispose();
                var hint = status is 401 or 403 ? " Check the credentials and that the account may create issues in that project." : "";
                return (TrackerResult.Failed($"it answered {status} {response.ReasonPhrase}{(said is null ? "" : $": {said.TrimEnd('.')}")}.{hint}", status), null);
            }
            if (json is null) return (TrackerResult.Failed($"it answered {status} with no JSON body", status), null);
            return (null, json);
        }
        catch (TaskCanceledException) when (!ct.IsCancellationRequested)
        {
            return (TrackerResult.Failed($"it did not answer within {Timeout.TotalSeconds:0}s"), null);
        }
        catch (HttpRequestException exception)
        {
            return (TrackerResult.Failed($"it could not be reached: {exception.Message}"), null);
        }
    }

    /// <summary>Jira's <c>errorMessages</c> and <c>errors</c>, or Azure DevOps' <c>message</c>.</summary>
    public static string? Message(JsonElement root)
    {
        if (root.ValueKind != JsonValueKind.Object) return null;
        var parts = new List<string>();
        if (root.TryGetProperty("errorMessages", out var list) && list.ValueKind == JsonValueKind.Array)
            parts.AddRange(list.EnumerateArray().Where(e => e.ValueKind == JsonValueKind.String).Select(e => e.GetString()!));
        if (root.TryGetProperty("errors", out var fields) && fields.ValueKind == JsonValueKind.Object)
            parts.AddRange(fields.EnumerateObject().Select(f => $"{f.Name}: {f.Value}"));
        if (root.TryGetProperty("message", out var message) && message.ValueKind == JsonValueKind.String)
            parts.Add(message.GetString()!);
        var joined = string.Join("; ", parts.Where(p => p.Length > 0));
        return joined.Length == 0 ? null : joined.Length > 400 ? joined[..400] : joined;
    }

    protected static AuthenticationHeaderValue Basic(string user, string secret)
        => new("Basic", Convert.ToBase64String(Encoding.UTF8.GetBytes($"{user}:{secret}")));
}

/// <summary>Jira Cloud or Data Center, REST API v2. Settings: <c>baseUrl</c>, <c>projectKey</c>,
/// optional <c>issueType</c> (Bug). Credentials: <c>email</c> and <c>apiToken</c> (Cloud), or
/// <c>token</c> alone (a Data Center personal access token).</summary>
public sealed class JiraIssueTracker : IssueTrackerClient
{
    public JiraIssueTracker(IHttpClientFactory clients, ITargetPolicy targets) : base(clients, targets) { }
    public override IntegrationKind Kind => IntegrationKind.Jira;

    private static AuthenticationHeaderValue? JiraAuth(IReadOnlyDictionary<string, string> credentials)
    {
        if (IssueTrackerPayloads.Value(credentials, "email") is { } email && IssueTrackerPayloads.Value(credentials, "apiToken") is { } apiToken)
            return Basic(email, apiToken);
        return IssueTrackerPayloads.Value(credentials, "token") is { } token ? new AuthenticationHeaderValue("Bearer", token) : null;
    }

    public override async Task<TrackerResult> CommentAsync(string key, string text, IReadOnlyDictionary<string, string> settings,
        IReadOnlyDictionary<string, string> credentials, CancellationToken ct = default)
    {
        var baseUrl = IssueTrackerPayloads.Value(settings, "baseUrl")?.TrimEnd('/');
        if (baseUrl is null) return TrackerResult.Failed("the integration has no baseUrl");
        if (JiraAuth(credentials) is not { } auth) return TrackerResult.Failed("the integration has no credentials: email and apiToken, or token");
        var body = JsonSerializer.Serialize(new { body = text }, JsonDefaults.Options);
        var (failure, json) = await SendAsync($"{baseUrl}/rest/api/2/issue/{Uri.EscapeDataString(key)}/comment", body, "application/json", auth, ct);
        if (failure is not null) return failure;
        json!.Dispose();
        return TrackerResult.Created(key, $"{baseUrl}/browse/{Uri.EscapeDataString(key)}");
    }

    public override async Task<TrackerResult> CreateAsync(TrackerIssue issue, IReadOnlyDictionary<string, string> settings,
        IReadOnlyDictionary<string, string> credentials, CancellationToken ct = default)
    {
        var baseUrl = IssueTrackerPayloads.Value(settings, "baseUrl")?.TrimEnd('/');
        if (baseUrl is null || IssueTrackerPayloads.Value(settings, "projectKey") is null)
            return TrackerResult.Failed("the integration has no baseUrl or projectKey");
        if (JiraAuth(credentials) is not { } auth) return TrackerResult.Failed("the integration has no credentials: email and apiToken, or token");

        var body = JsonSerializer.Serialize(IssueTrackerPayloads.Jira(issue, settings), JsonDefaults.Options);
        var (failure, json) = await SendAsync($"{baseUrl}/rest/api/2/issue", body, "application/json", auth, ct);
        if (failure is not null) return failure;
        using (json)
        {
            return json!.RootElement.TryGetProperty("key", out var key) && key.ValueKind == JsonValueKind.String
                ? TrackerResult.Created(key.GetString()!, $"{baseUrl}/browse/{Uri.EscapeDataString(key.GetString()!)}")
                : TrackerResult.Failed("it answered without an issue key");
        }
    }
}

/// <summary>Azure DevOps Services or Server. Settings: <c>organizationUrl</c>
/// (https://dev.azure.com/org), <c>project</c>, optional <c>workItemType</c> (Bug) and
/// <c>areaPath</c>. Credentials: <c>pat</c>, a personal access token with Work Items write.</summary>
public sealed class AzureDevOpsIssueTracker : IssueTrackerClient
{
    public AzureDevOpsIssueTracker(IHttpClientFactory clients, ITargetPolicy targets) : base(clients, targets) { }
    public override IntegrationKind Kind => IntegrationKind.AzureDevOps;

    public override async Task<TrackerResult> CommentAsync(string key, string text, IReadOnlyDictionary<string, string> settings,
        IReadOnlyDictionary<string, string> credentials, CancellationToken ct = default)
    {
        var organization = IssueTrackerPayloads.Value(settings, "organizationUrl")?.TrimEnd('/');
        var project = IssueTrackerPayloads.Value(settings, "project");
        if (organization is null || project is null) return TrackerResult.Failed("the integration has no organizationUrl or project");
        if (IssueTrackerPayloads.Value(credentials, "pat") is not { } pat) return TrackerResult.Failed("the integration has no pat credential");
        // A work item comment is HTML: the note is escaped so a value it quotes cannot become markup.
        var body = JsonSerializer.Serialize(new { text = WebUtility.HtmlEncode(text) }, JsonDefaults.Options);
        var url = $"{organization}/{Uri.EscapeDataString(project)}/_apis/wit/workItems/{Uri.EscapeDataString(key)}/comments?api-version=7.0-preview.3";
        var (failure, json) = await SendAsync(url, body, "application/json", Basic(string.Empty, pat), ct);
        if (failure is not null) return failure;
        json!.Dispose();
        return TrackerResult.Created(key, $"{organization}/{Uri.EscapeDataString(project)}/_workitems/edit/{Uri.EscapeDataString(key)}");
    }

    public override async Task<TrackerResult> CreateAsync(TrackerIssue issue, IReadOnlyDictionary<string, string> settings,
        IReadOnlyDictionary<string, string> credentials, CancellationToken ct = default)
    {
        var organization = IssueTrackerPayloads.Value(settings, "organizationUrl")?.TrimEnd('/');
        var project = IssueTrackerPayloads.Value(settings, "project");
        if (organization is null || project is null) return TrackerResult.Failed("the integration has no organizationUrl or project");
        if (IssueTrackerPayloads.Value(credentials, "pat") is not { } pat) return TrackerResult.Failed("the integration has no pat credential");
        var type = IssueTrackerPayloads.Value(settings, "workItemType") ?? "Bug";

        var body = JsonSerializer.Serialize(IssueTrackerPayloads.AzureDevOps(issue, settings), JsonDefaults.Options);
        var url = $"{organization}/{Uri.EscapeDataString(project)}/_apis/wit/workitems/${Uri.EscapeDataString(type)}?api-version=7.0";
        var (failure, json) = await SendAsync(url, body, "application/json-patch+json", Basic(string.Empty, pat), ct);
        if (failure is not null) return failure;
        using (json)
        {
            var root = json!.RootElement;
            if (!root.TryGetProperty("id", out var id) || id.ValueKind != JsonValueKind.Number)
                return TrackerResult.Failed("it answered without a work item id");
            string? href = root.TryGetProperty("_links", out var links) && links.TryGetProperty("html", out var html)
                && html.TryGetProperty("href", out var h) && h.ValueKind == JsonValueKind.String ? h.GetString() : null;
            return TrackerResult.Created(id.GetInt64().ToString(System.Globalization.CultureInfo.InvariantCulture),
                href ?? $"{organization}/{Uri.EscapeDataString(project)}/_workitems/edit/{id.GetInt64()}");
        }
    }
}
