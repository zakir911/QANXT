using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;

namespace QaNxt.Application.Integrations;

/// <summary>What is sent to a tracker: the defect as a person reads it.</summary>
public sealed record TrackerIssue(
    string Title, string Description, string StepsToReproduce, string ExpectedBehaviour,
    string ActualBehaviour, DefectSeverity Severity, int Confidence, Guid DefectId);

public sealed record TrackerResult(bool Succeeded, string? Key, string? Url, string? Error, int? Status = null)
{
    public static TrackerResult Created(string key, string? url) => new(true, key, url, null);
    public static TrackerResult Failed(string error, int? status = null) => new(false, null, null, error, status);
}

/// <summary>One tracker a defect can be sent to.</summary>
public interface IIssueTracker
{
    IntegrationKind Kind { get; }
    Task<TrackerResult> CreateAsync(TrackerIssue issue, IReadOnlyDictionary<string, string> settings,
        IReadOnlyDictionary<string, string> credentials, CancellationToken ct = default);

    /// <summary>TSC-033: adds a comment to the issue already filed, so a defect seen again updates
    /// its issue instead of filing a second one.</summary>
    Task<TrackerResult> CommentAsync(string key, string text, IReadOnlyDictionary<string, string> settings,
        IReadOnlyDictionary<string, string> credentials, CancellationToken ct = default);
}

/// <summary>
/// The request bodies, kept apart from the HTTP so they can be tested as the contract they are.
/// </summary>
/// <remarks>
/// Jira is sent REST API v2, whose description is plain text in Jira's wiki markup; v3 wants a
/// document tree, and a wrong tree is refused with an error that names nothing useful. Azure DevOps
/// is sent a JSON Patch document, and a Bug's reproduction steps go in its own field as HTML, which
/// is where a person opening the work item looks. Other work item types have no such field, so the
/// same text goes in the description.
/// </remarks>
public static class IssueTrackerPayloads
{
    /// <summary>TSC-033: what an update says. The state, how often it has been seen and when, and the
    /// latest reopening line when the defect came back (REG-013), so the issue reads as one history.</summary>
    public static string UpdateNote(DefectStatus status, int occurrences, DateTimeOffset? lastSeen, string? description, DateTimeOffset now)
    {
        var seen = lastSeen is { } at ? $", last on {at.UtcDateTime.ToString("d MMM yyyy HH:mm", System.Globalization.CultureInfo.InvariantCulture)} UTC" : "";
        var reopened = (description ?? "").Split('\n').Select(l => l.Trim()).LastOrDefault(l => l.StartsWith("Reopened:", StringComparison.Ordinal));
        return $"QA NXT update, {now.UtcDateTime.ToString("d MMM yyyy", System.Globalization.CultureInfo.InvariantCulture)}: this defect is {status.ToString().ToLowerInvariant()}, "
            + $"seen {occurrences} time{(occurrences == 1 ? "" : "s")}{seen}." + (reopened is null ? "" : $" {reopened}");
    }

    public static string PlainText(TrackerIssue issue)
    {
        var text = new StringBuilder();
        if (!string.IsNullOrWhiteSpace(issue.Description)) text.AppendLine(issue.Description.Trim()).AppendLine();
        Section(text, "Steps to reproduce", issue.StepsToReproduce);
        Section(text, "Expected", issue.ExpectedBehaviour);
        Section(text, "Actual", issue.ActualBehaviour);
        text.Append($"Severity: {issue.Severity}. Confidence: {issue.Confidence}%. Found by QA NXT, defect {issue.DefectId}.");
        return text.ToString();

        static void Section(StringBuilder text, string heading, string body)
        {
            if (string.IsNullOrWhiteSpace(body)) return;
            text.AppendLine($"{heading}:").AppendLine(body.Trim()).AppendLine();
        }
    }

    public static object Jira(TrackerIssue issue, IReadOnlyDictionary<string, string> settings) => new
    {
        fields = new
        {
            project = new { key = settings["projectKey"] },
            summary = Summary(issue.Title, 255),
            description = PlainText(issue),
            issuetype = new { name = Value(settings, "issueType") ?? "Bug" },
            labels = new[] { "qanxt", $"qanxt-severity-{issue.Severity.ToString().ToLowerInvariant()}" }
        }
    };

    public static object[] AzureDevOps(TrackerIssue issue, IReadOnlyDictionary<string, string> settings)
    {
        var type = Value(settings, "workItemType") ?? "Bug";
        var html = string.Join("<br>", PlainText(issue).Split('\n').Select(line => WebUtility.HtmlEncode(line.TrimEnd('\r'))));
        var operations = new List<object>
        {
            Add("/fields/System.Title", Summary(issue.Title, 255)),
            Add(type.Equals("Bug", StringComparison.OrdinalIgnoreCase) ? "/fields/Microsoft.VSTS.TCM.ReproSteps" : "/fields/System.Description", html),
            Add("/fields/System.Tags", "QA NXT")
        };
        if (type.Equals("Bug", StringComparison.OrdinalIgnoreCase))
            operations.Add(Add("/fields/Microsoft.VSTS.Common.Severity", AzureSeverity(issue.Severity)));
        if (Value(settings, "areaPath") is { } area) operations.Add(Add("/fields/System.AreaPath", area));
        return operations.ToArray();

        static object Add(string path, string value) => new { op = "add", path, value };
    }

    /// <summary>The four values a Bug's Severity field accepts in the stock process templates.</summary>
    public static string AzureSeverity(DefectSeverity severity) => severity switch
    {
        DefectSeverity.Blocker or DefectSeverity.Critical => "1 - Critical",
        DefectSeverity.Major => "2 - High",
        DefectSeverity.Minor => "3 - Medium",
        _ => "4 - Low"
    };

    public static string? Value(IReadOnlyDictionary<string, string> bag, string key)
        => bag.TryGetValue(key, out var value) && !string.IsNullOrWhiteSpace(value) ? value.Trim() : null;

    private static string Summary(string title, int max)
    {
        var single = string.Join(' ', (title ?? string.Empty).Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
        return single.Length <= max ? single : single[..(max - 1)] + "…";
    }
}

/// <param name="Update">When the defect is already in the tracker: add a comment with its current state
/// to that issue (TSC-033). Without it, sending again only returns the issue already filed.</param>
public sealed record ExportDefectRequest(Guid IntegrationId, bool Update = false);
public sealed record DefectExportResult(Guid DefectId, string Key, string? Url, bool AlreadyExported, bool Updated = false);

public interface IDefectExportService
{
    Task<Result<DefectExportResult>> ExportAsync(Guid defectId, ExportDefectRequest request, CancellationToken ct = default);
}

/// <summary>
/// Sends one defect to the team's tracker, when a person asks.
/// </summary>
/// <remarks>
/// Never automatic: the tool is a check before an application goes to a client, and a defect in
/// the client's tracker that nobody looked at is the false bug this product is built to avoid. So a
/// proposed defect is refused until a person has confirmed it, and a rejected or duplicate one is
/// refused outright. A defect that has already been sent answers with the key it was given rather
/// than making a second issue.
/// </remarks>
public sealed class DefectExportService : IDefectExportService
{
    private readonly IQaNxtDbContext _db;
    private readonly ISecretProtector _protector;
    private readonly IEnumerable<IIssueTracker> _trackers;
    private readonly IAuditLogger _audit;
    private readonly IClock _clock;

    public DefectExportService(IQaNxtDbContext db, ISecretProtector protector, IEnumerable<IIssueTracker> trackers,
        IAuditLogger audit, IClock clock)
    {
        _db = db; _protector = protector; _trackers = trackers; _audit = audit; _clock = clock;
    }

    public async Task<Result<DefectExportResult>> ExportAsync(Guid defectId, ExportDefectRequest request, CancellationToken ct = default)
    {
        var defect = await _db.Defects.FirstOrDefaultAsync(d => d.Id == defectId, ct);
        if (defect is null) return Result<DefectExportResult>.Failure(Error.NotFound("The defect"));
        var filed = !string.IsNullOrEmpty(defect.ExternalKey);
        if (filed && !request.Update)
            return Result<DefectExportResult>.Success(new(defect.Id, defect.ExternalKey!, defect.ExternalUrl, true));

        if (!filed && defect.Status == DefectStatus.Proposed)
            return Result<DefectExportResult>.Failure(Error.Validation(
                "This defect is still proposed. Confirm it first: nothing goes to the tracker that a person has not looked at."));
        if (!filed && defect.Status is DefectStatus.Rejected or DefectStatus.Duplicate)
            return Result<DefectExportResult>.Failure(Error.Validation(
                $"This defect was marked {defect.Status.ToString().ToLowerInvariant()}, so it is not sent to the tracker."));

        var integration = await _db.Integrations.FirstOrDefaultAsync(i => i.Id == request.IntegrationId, ct);
        if (integration is null || integration.ProjectId != defect.ProjectId)
            return Result<DefectExportResult>.Failure(Error.NotFound("That integration in this defect's project"));
        if (!integration.IsEnabled)
            return Result<DefectExportResult>.Failure(Error.Validation($"The integration '{integration.Name}' is turned off."));
        var tracker = _trackers.FirstOrDefault(t => t.Kind == integration.Kind);
        if (tracker is null)
            return Result<DefectExportResult>.Failure(Error.Validation(
                $"'{integration.Name}' is a {integration.Kind} integration, which receives notifications, not defects. Use a Jira or Azure DevOps integration."));

        var settings = ReadJson(integration.SettingsJson);
        Dictionary<string, string> credentials;
        if (string.IsNullOrEmpty(integration.EncryptedCredentials)) credentials = new(StringComparer.OrdinalIgnoreCase);
        else if (_protector.TryUnprotect(integration.EncryptedCredentials, out var json)) credentials = ReadJson(json);
        else return Result<DefectExportResult>.Failure(Error.Conflict("integration.credentials",
            $"The credentials of '{integration.Name}' cannot be decrypted with the current key. Enter them again."));

        if (filed)
        {
            var note = IssueTrackerPayloads.UpdateNote(defect.Status, defect.OccurrenceCount, defect.LastSeenAt, defect.Description, _clock.UtcNow);
            var updated = await tracker.CommentAsync(defect.ExternalKey!, note, settings, credentials, ct);
            if (!updated.Succeeded)
            {
                await _audit.LogAsync(AuditAction.DefectExported, "Defect", defect.Id,
                    $"Updating {defect.ExternalKey} in '{integration.Name}' failed: {updated.Error}", succeeded: false, projectId: defect.ProjectId, ct: ct);
                return Result<DefectExportResult>.Failure(Error.Conflict("integration.refused",
                    $"{integration.Kind} did not take the update to {defect.ExternalKey}: {updated.Error}"));
            }
            integration.LastUsedAt = _clock.UtcNow;
            await _db.SaveChangesAsync(ct);
            await _audit.LogAsync(AuditAction.DefectExported, "Defect", defect.Id,
                $"{defect.ExternalKey} in '{integration.Name}' updated with the defect's current state.", projectId: defect.ProjectId, ct: ct);
            return Result<DefectExportResult>.Success(new(defect.Id, defect.ExternalKey!, defect.ExternalUrl, true, Updated: true));
        }

        var issue = new TrackerIssue(defect.Title, defect.Description, defect.StepsToReproduce, defect.ExpectedBehaviour,
            defect.ActualBehaviour, defect.Severity, defect.Confidence, defect.Id);
        var result = await tracker.CreateAsync(issue, settings, credentials, ct);
        if (!result.Succeeded || string.IsNullOrEmpty(result.Key))
        {
            await _audit.LogAsync(AuditAction.DefectExported, "Defect", defect.Id,
                $"Sending defect to '{integration.Name}' failed: {result.Error}", succeeded: false, projectId: defect.ProjectId, ct: ct);
            return Result<DefectExportResult>.Failure(Error.Conflict("integration.refused",
                $"{integration.Kind} did not create the issue: {result.Error ?? "it answered without a key"}"));
        }

        defect.ExternalKey = result.Key.Length > 100 ? result.Key[..100] : result.Key;
        defect.ExternalUrl = result.Url;
        defect.UpdatedAt = _clock.UtcNow;
        integration.LastUsedAt = _clock.UtcNow;
        await _db.SaveChangesAsync(ct);
        await _audit.LogAsync(AuditAction.DefectExported, "Defect", defect.Id,
            $"Defect sent to '{integration.Name}' as {defect.ExternalKey}.", projectId: defect.ProjectId, ct: ct);
        return Result<DefectExportResult>.Success(new(defect.Id, defect.ExternalKey, defect.ExternalUrl, false));
    }

    private static Dictionary<string, string> ReadJson(string? json)
    {
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (string.IsNullOrWhiteSpace(json)) return values;
        try
        {
            using var document = JsonDocument.Parse(json);
            if (document.RootElement.ValueKind != JsonValueKind.Object) return values;
            foreach (var property in document.RootElement.EnumerateObject())
                if (property.Value.ValueKind == JsonValueKind.String) values[property.Name] = property.Value.GetString()!;
        }
        catch (JsonException) { }
        return values;
    }
}
