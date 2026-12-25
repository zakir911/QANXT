using QaNxt.Domain.Enums;

namespace QaNxt.Application.Testing;

/// <summary>One test as upkeep sees it: its steps reduced to what they do, and its run history.</summary>
public sealed record UpkeepCase(
    Guid Id, string Reference, string Name, DateTimeOffset CreatedAt, bool Enabled,
    IReadOnlyList<UpkeepStep> Steps, int Runs, int Passes, DateTimeOffset? LastRunAt);

public sealed record UpkeepStep(BrowserActionType Action, string? Target, string? Value, string? Url, int Assertions);

/// <summary>A test listed for a person to review, and why. Nothing here is ever deleted or
/// disabled: whether a test is outdated is a decision about intent.</summary>
public sealed record UpkeepItem(Guid TestCaseId, string Reference, string Name, string Reason, string Detail, Guid? DuplicateOf);

/// <summary>REG-011: tests worth a person's review — never run, passing without asserting
/// anything, or doing exactly what another test does.</summary>
public static class TestUpkeep
{
    /// <summary>How long a test may exist without running before it is listed: newer tests have
    /// simply not been scheduled yet.</summary>
    public static readonly TimeSpan NeverRunAfter = TimeSpan.FromDays(14);

    /// <summary>Actions that reach a verdict about the application by themselves. Every other
    /// action only drives the page, so a test made only of those passes whatever the page shows.</summary>
    public static bool Asserts(UpkeepStep step)
        => step.Assertions > 0 || step.Action.ToString().StartsWith("Assert", StringComparison.Ordinal)
           // An API call carries its expected answer in the request; the two Check actions judge the page.
           || step.Action is BrowserActionType.ApiRequest or BrowserActionType.CheckAccessibility or BrowserActionType.CheckVisual;

    public static IReadOnlyList<UpkeepItem> Review(IEnumerable<UpkeepCase> cases, DateTimeOffset now)
    {
        var all = cases.ToList();
        var items = new List<UpkeepItem>();
        foreach (var c in all.Where(c => c.Enabled && c.Runs == 0 && now - c.CreatedAt >= NeverRunAfter).OrderBy(c => c.Reference))
            items.Add(new(c.Id, c.Reference, c.Name, "never-run",
                $"Enabled for {(int)(now - c.CreatedAt).TotalDays} days and never run.", null));
        foreach (var c in all.Where(c => c.Steps.Count > 0 && !c.Steps.Any(Asserts)).OrderBy(c => c.Reference))
            items.Add(new(c.Id, c.Reference, c.Name, "asserts-nothing",
                c.Runs > 0 && c.Passes == c.Runs
                    ? $"Passed all {c.Runs} runs, but none of its {c.Steps.Count} steps checks anything, so it would pass whatever the application showed."
                    : $"None of its {c.Steps.Count} steps checks anything, so a pass would say nothing about the application.", null));
        foreach (var group in all.Where(c => c.Steps.Count > 0).GroupBy(Signature).Where(g => g.Count() > 1))
        {
            var ordered = group.OrderBy(c => c.CreatedAt).ThenBy(c => c.Reference, StringComparer.Ordinal).ToList();
            var original = ordered[0];
            foreach (var copy in ordered.Skip(1))
                items.Add(new(copy.Id, copy.Reference, copy.Name, "duplicate",
                    $"Its {copy.Steps.Count} steps are the same, in the same order with the same targets and values, as {original.Reference} ({original.Name}), which is older.", original.Id));
        }
        return items;
    }

    /// <summary>What a test does, independent of its name and description: two tests with the
    /// same signature drive and check the same things.</summary>
    public static string Signature(UpkeepCase c)
        => string.Join("\u001e", c.Steps.Select(s => $"{s.Action}\u001f{Norm(s.Target)}\u001f{Norm(s.Value)}\u001f{Norm(s.Url)}\u001f{s.Assertions}"));

    private static string Norm(string? value) => (value ?? string.Empty).Trim();
}
