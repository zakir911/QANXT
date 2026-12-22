using System.Text.Json;
using System.Text.Json.Nodes;
using QaNxt.Domain.Security;

namespace QaNxt.Application.Security;

/// <summary>
/// One scan as SARIF 2.1.0, the format code-scanning tools and CI pipelines read.
/// </summary>
/// <remarks>
/// <para>
/// One rule per check that reported, one result per finding. A finding someone set aside as a
/// false positive or accepted risk is kept, carrying a suppression with their note, so a tool
/// that honours suppressions shows the decision rather than re-raising it. A finding marked
/// resolved is left out: it is not something the application currently has.
/// </para>
/// <para>
/// The level follows the severity (Critical and High are <c>error</c>, Medium <c>warning</c>,
/// Low and Informational <c>note</c>), and <c>security-severity</c> carries a number in the
/// ranges GitHub uses so it sorts the same way. The location is the address the finding was
/// made against, relative to the application's base address; a web finding has no source line,
/// and none is invented. The run says how many checks ran and how many were skipped, so an
/// empty result list from a scan that ran three checks does not read as a clean application.
/// </para>
/// </remarks>
public static class SecurityScanSarif
{
    public const string ContentType = "application/sarif+json";

    public static string FileName(SecurityScanSummary scan) => $"qanxt-security-{scan.Reference}.sarif";

    public static string Json(SecurityScanSummary scan, string applicationName, string? applicationUrl)
    {
        var reported = scan.Findings.Where(f => f.Status != SecurityFindingStatus.Resolved).ToList();
        var ruleIds = reported.Select(RuleId).Distinct(StringComparer.Ordinal).OrderBy(r => r, StringComparer.Ordinal).ToList();

        var rules = new JsonArray();
        foreach (var id in ruleIds)
        {
            var first = reported.Where(f => RuleId(f) == id).OrderByDescending(f => f.Severity).First();
            var rule = new JsonObject
            {
                ["id"] = id,
                ["name"] = Pascal(first.Category),
                ["shortDescription"] = new JsonObject { ["text"] = first.Title },
                ["defaultConfiguration"] = new JsonObject { ["level"] = Level(first.Severity) },
                ["properties"] = new JsonObject { ["tags"] = Tags(first), ["security-severity"] = SeverityScore(first.Severity) }
            };
            if (!string.IsNullOrWhiteSpace(first.Remediation)) rule["help"] = new JsonObject { ["text"] = first.Remediation };
            if (CweNumber(first.Cwe) is { } cwe) rule["helpUri"] = $"https://cwe.mitre.org/data/definitions/{cwe}.html";
            rules.Add(rule);
        }

        var results = new JsonArray();
        foreach (var f in reported.OrderByDescending(f => f.Severity).ThenBy(f => f.Reference, StringComparer.Ordinal))
        {
            var message = string.IsNullOrWhiteSpace(f.Description) ? f.Title : $"{f.Title}. {f.Description}";
            var result = new JsonObject
            {
                ["ruleId"] = RuleId(f),
                ["ruleIndex"] = ruleIds.IndexOf(RuleId(f)),
                ["level"] = Level(f.Severity),
                ["message"] = new JsonObject { ["text"] = message },
                ["partialFingerprints"] = new JsonObject { ["qanxtFingerprint/v1"] = f.Fingerprint },
                ["properties"] = new JsonObject
                {
                    ["reference"] = f.Reference,
                    ["confidence"] = f.Confidence.ToString(),
                    ["status"] = f.Status.ToString(),
                    ["security-severity"] = SeverityScore(f.Severity),
                    ["firstSeen"] = f.FirstSeenAt.ToString("O")
                }
            };
            if (!string.IsNullOrWhiteSpace(f.Endpoint))
            {
                var (uri, baseId) = Location(f.Endpoint!, applicationUrl);
                var artifact = new JsonObject { ["uri"] = uri };
                if (baseId) artifact["uriBaseId"] = "APP";
                result["locations"] = new JsonArray(new JsonObject { ["physicalLocation"] = new JsonObject { ["artifactLocation"] = artifact } });
                result["webRequest"] = new JsonObject { ["method"] = f.HttpMethod ?? "GET", ["target"] = f.Endpoint };
            }
            if (!string.IsNullOrWhiteSpace(f.Parameter)) ((JsonObject)result["properties"]!)["parameter"] = f.Parameter;
            if (!string.IsNullOrWhiteSpace(f.ObservedAsRole)) ((JsonObject)result["properties"]!)["observedAs"] = f.ObservedAsRole;
            if (f.Status is SecurityFindingStatus.FalsePositive or SecurityFindingStatus.Accepted)
                result["suppressions"] = new JsonArray(new JsonObject
                {
                    ["kind"] = "external",
                    ["status"] = "accepted",
                    ["justification"] = $"{(f.Status == SecurityFindingStatus.FalsePositive ? "Marked a false positive" : "Risk accepted")}"
                        + (string.IsNullOrWhiteSpace(f.DispositionNote) ? "." : $": {f.DispositionNote}")
                });
            results.Add(result);
        }

        var invocation = new JsonObject
        {
            ["executionSuccessful"] = scan.Status == "completed",
            ["startTimeUtc"] = scan.StartedAt.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss.fffZ"),
            ["properties"] = new JsonObject
            {
                ["checksRun"] = scan.TestsExecuted,
                ["checksSkipped"] = scan.TestsSkipped,
                ["requestsIssued"] = scan.RequestsIssued,
                ["requestsRefusedByScope"] = scan.RequestsBlocked,
                ["gate"] = scan.Gate.Outcome.ToString()
            }
        };
        if (scan.CompletedAt is { } done) invocation["endTimeUtc"] = done.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss.fffZ");
        if (scan.ErrorMessage is { Length: > 0 } error)
            invocation["toolExecutionNotifications"] = new JsonArray(new JsonObject { ["level"] = "error", ["message"] = new JsonObject { ["text"] = error } });

        var run = new JsonObject
        {
            ["tool"] = new JsonObject { ["driver"] = new JsonObject { ["name"] = "QA NXT", ["semanticVersion"] = "1.0.0", ["rules"] = rules } },
            ["automationDetails"] = new JsonObject { ["id"] = $"qanxt/{applicationName}/{scan.Reference}" },
            ["invocations"] = new JsonArray(invocation),
            ["results"] = results,
            ["properties"] = new JsonObject { ["application"] = applicationName, ["scan"] = scan.Reference, ["profile"] = scan.Profile.ToString() }
        };
        if (BaseUri(applicationUrl) is { } root) run["originalUriBaseIds"] = new JsonObject { ["APP"] = new JsonObject { ["uri"] = root } };

        var document = new JsonObject
        {
            ["$schema"] = "https://json.schemastore.org/sarif-2.1.0.json",
            ["version"] = "2.1.0",
            ["runs"] = new JsonArray(run)
        };
        using var buffer = new MemoryStream();
        using (var writer = new Utf8JsonWriter(buffer, new JsonWriterOptions { Indented = true }))
            document.WriteTo(writer);
        return System.Text.Encoding.UTF8.GetString(buffer.ToArray());
    }

    private static string RuleId(SecurityFindingSummary f) => string.IsNullOrWhiteSpace(f.TestId) ? f.Category : f.TestId!;

    internal static string Level(SecuritySeverity severity) => severity switch
    {
        SecuritySeverity.Critical or SecuritySeverity.High => "error",
        SecuritySeverity.Medium => "warning",
        _ => "note"
    };

    // GitHub's bands: critical > 9.0, high 7.0–8.9, medium 4.0–6.9, low 0.1–3.9.
    internal static string SeverityScore(SecuritySeverity severity) => severity switch
    {
        SecuritySeverity.Critical => "9.5",
        SecuritySeverity.High => "8.0",
        SecuritySeverity.Medium => "5.5",
        SecuritySeverity.Low => "2.0",
        _ => "0.0"
    };

    private static JsonArray Tags(SecurityFindingSummary f)
    {
        var tags = new JsonArray("security");
        if (!string.IsNullOrWhiteSpace(f.Cwe)) tags.Add(f.Cwe!.StartsWith("CWE-", StringComparison.OrdinalIgnoreCase) ? f.Cwe : $"CWE-{f.Cwe}");
        if (!string.IsNullOrWhiteSpace(f.OwaspWebCategory)) tags.Add($"OWASP {f.OwaspWebCategory}");
        if (!string.IsNullOrWhiteSpace(f.OwaspApiCategory)) tags.Add($"OWASP API {f.OwaspApiCategory}");
        return tags;
    }

    private static string? CweNumber(string? cwe)
    {
        if (string.IsNullOrWhiteSpace(cwe)) return null;
        var digits = new string(cwe.SkipWhile(c => !char.IsDigit(c)).TakeWhile(char.IsDigit).ToArray());
        return digits.Length == 0 ? null : digits;
    }

    private static string? BaseUri(string? applicationUrl)
    {
        if (!Uri.TryCreate(applicationUrl, UriKind.Absolute, out var u)) return null;
        return $"{u.Scheme}://{u.Authority}/";
    }

    private static (string Uri, bool Relative) Location(string endpoint, string? applicationUrl)
    {
        if (Uri.TryCreate(endpoint, UriKind.Absolute, out var absolute) && absolute.Scheme is "http" or "https")
        {
            if (BaseUri(applicationUrl) is { } root && endpoint.StartsWith(root, StringComparison.OrdinalIgnoreCase))
                return (endpoint[root.Length..], true);
            return (endpoint, false);
        }
        var path = endpoint.TrimStart('/');
        return BaseUri(applicationUrl) is null ? (endpoint, false) : (path, true);
    }

    private static string Pascal(string category)
        => string.Concat(category.Split(new[] { '.', '-', '_', ' ' }, StringSplitOptions.RemoveEmptyEntries)
            .Select(p => char.ToUpperInvariant(p[0]) + p[1..]));
}
