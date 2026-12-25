using System.Text.Json.Serialization;
using QaNxt.Domain.Enums;

namespace QaNxt.Application.Diagnosis;

/// <summary>One severity rule: a failing test in this category and/or of this priority files a
/// defect of this severity. An empty category or priority matches any.</summary>
public sealed record SeverityRule(
    [property: JsonPropertyName("category")] string? Category,
    [property: JsonPropertyName("priority")] string? Priority,
    [property: JsonPropertyName("severity")] string Severity);

/// <summary>TSC-030: the rules that rate a defect's severity, visible and editable. The application's
/// own rules are tried first, top to bottom, then the built-in rules. The first rule that matches
/// decides. Two built-in adjustments stay outside the table, because they rate the failure rather
/// than the test: a server error is at least Major, and an accessibility finding takes the scanner's
/// own impact.</summary>
public static class SeverityRules
{
    public static readonly IReadOnlyList<SeverityRule> BuiltIn = new[]
    {
        new SeverityRule("security", null, "critical"),
        new SeverityRule(null, "critical", "critical"),
        new SeverityRule(null, "high", "major"),
        new SeverityRule(null, "medium", "major"),
        new SeverityRule(null, null, "minor"),
    };

    public static (DefectSeverity Severity, SeverityRule Rule, bool Custom) Rate(
        IReadOnlyList<SeverityRule> custom, TestCategory? category, TestPriority priority)
    {
        foreach (var rule in custom)
            if (Matches(rule, category, priority)) return (Parse(rule.Severity), rule, true);
        foreach (var rule in BuiltIn)
            if (Matches(rule, category, priority)) return (Parse(rule.Severity), rule, false);
        return (DefectSeverity.Minor, BuiltIn[^1], false);
    }

    private static bool Matches(SeverityRule rule, TestCategory? category, TestPriority priority)
        => (string.IsNullOrWhiteSpace(rule.Category)
                || (category is { } c && string.Equals(rule.Category.Trim(), c.ToString(), StringComparison.OrdinalIgnoreCase)))
           && (string.IsNullOrWhiteSpace(rule.Priority)
                || string.Equals(rule.Priority.Trim(), priority.ToString(), StringComparison.OrdinalIgnoreCase));

    private static DefectSeverity Parse(string severity)
        => Enum.TryParse<DefectSeverity>(severity.Trim(), ignoreCase: true, out var s) ? s : DefectSeverity.Minor;

    public static string Describe(SeverityRule rule)
    {
        var when = (rule.Category, rule.Priority) switch
        {
            (null or "", null or "") => "any failing test",
            (var c, null or "") => $"a failing {c} test",
            (null or "", var p) => $"a failing {p}-priority test",
            var (c, p) => $"a failing {p}-priority {c} test",
        };
        return $"{when} files a {rule.Severity.ToLowerInvariant()} defect";
    }

    public static IReadOnlyList<string> Validate(IReadOnlyList<SeverityRule> rules)
    {
        var problems = new List<string>();
        if (rules.Count > 50) problems.Add("At most 50 severity rules.");
        foreach (var rule in rules)
        {
            if (!string.IsNullOrWhiteSpace(rule.Category) && !Named<TestCategory>(rule.Category))
                problems.Add($"Severity rule category '{rule.Category}' is not a testing category.");
            if (!string.IsNullOrWhiteSpace(rule.Priority) && !Named<TestPriority>(rule.Priority))
                problems.Add($"Severity rule priority '{rule.Priority}' is not one of critical, high, medium, low.");
            if (string.IsNullOrWhiteSpace(rule.Severity) || !Named<DefectSeverity>(rule.Severity))
                problems.Add($"Severity rule severity '{rule.Severity}' is not one of blocker, critical, major, minor, trivial.");
        }
        return problems;
    }

    /// <summary>A name, not a number: Enum.TryParse would take "7".</summary>
    private static bool Named<T>(string value) where T : struct, Enum
        => Enum.GetNames<T>().Any(n => string.Equals(n, value.Trim(), StringComparison.OrdinalIgnoreCase));
}
