using QaNxt.Application.Reporting;

namespace QaNxt.Application.Security;

/// <summary>
/// A scan as two sheets: what the scan did, and every finding with what was seen, why it matters,
/// how to fix it and how to see it again. Every finding is listed, set-aside ones included, with
/// its status, so filtering on status gives the open list; the order is by severity.
/// </summary>
public static class SecurityScanWorkbook
{
    public static readonly string[] FindingColumns =
    {
        "Reference", "What it is", "Severity", "Confidence", "Status", "Method", "Address", "Parameter", "Seen as",
        "CWE", "OWASP", "What was seen", "Why it matters", "How to fix it", "How to see it again", "Check", "First seen", "Note"
    };

    public static IReadOnlyList<XlsxSheet> Sheets(SecurityScanSummary scan, string? applicationName, string? applicationUrl)
    {
        var findings = scan.Findings.OrderByDescending(f => f.Severity).ThenBy(f => f.Reference, StringComparer.Ordinal)
            .Select(f => (IReadOnlyList<object?>)new object?[]
            {
                f.Reference, f.PlainTitle, f.Severity.ToString(), f.Confidence.ToString(), f.Status.ToString(), f.HttpMethod, f.Endpoint,
                f.Parameter, f.ObservedAsRole, f.Cwe, string.Join(" ", new[] { f.OwaspWebCategory, f.OwaspApiCategory }.Where(x => !string.IsNullOrWhiteSpace(x))),
                f.Description, f.PlainExplanation, f.Remediation, f.ReproductionSteps, f.TestId ?? f.Category, f.FirstSeenAt, f.DispositionNote
            }).ToList();
        var summary = new List<IReadOnlyList<object?>>
        {
            new object?[] { "Application", applicationName },
            new object?[] { "Address", applicationUrl },
            new object?[] { "Scan", scan.Reference },
            new object?[] { "Status", scan.Status },
            new object?[] { "Started", scan.StartedAt },
            new object?[] { "Completed", scan.CompletedAt },
            new object?[] { "Checks run", scan.TestsExecuted },
            new object?[] { "Checks skipped", scan.TestsSkipped },
            new object?[] { "Requests refused by the scope", scan.RequestsBlocked },
            new object?[] { "Gate", scan.Gate.Outcome.ToString() },
            new object?[] { "Findings", scan.Findings.Count }
        };
        return new[]
        {
            new XlsxSheet("Scan", new[] { "Field", "Value" }, summary),
            new XlsxSheet("Findings", FindingColumns, findings)
        };
    }
}
