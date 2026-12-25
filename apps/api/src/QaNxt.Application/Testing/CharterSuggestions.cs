using QaNxt.Domain.Enums;

namespace QaNxt.Application.Testing;

/// <summary>One area of an application, as charter suggestion sees it: how well it is covered and
/// how much it has changed or misbehaved lately.</summary>
public sealed record CharterArea(
    string Name, string Route, DateTimeOffset FirstSeen, int ActiveTests, int OpenGaps,
    int FailingTests, int HealedTests);

/// <summary>A suggested charter, written in the exploratory-session checklist's own line format
/// ("area | risk | time limit") so it can be created as it stands, with the reasons it was chosen.</summary>
public sealed record CharterSuggestion(string Line, int Score, IReadOnlyList<string> Because);

/// <summary>EXP-007: where a person's exploring is worth most — areas the automated tests reach
/// least, and areas that changed or failed recently.</summary>
public static class CharterSuggestions
{
    public static readonly TimeSpan Recent = TimeSpan.FromDays(30);
    public const int MaxSuggestions = 10;

    public static IReadOnlyList<CharterSuggestion> Suggest(IEnumerable<CharterArea> areas, DateTimeOffset now)
    {
        var suggestions = new List<CharterSuggestion>();
        foreach (var a in areas)
        {
            var because = new List<string>(); var score = 0; var risks = new List<string>();
            if (a.ActiveTests == 0) { score += 3; because.Add("no automated test reaches it"); risks.Add("anything the automated tests would have caught"); }
            if (a.OpenGaps > 0) { score += 2 * a.OpenGaps; because.Add($"{a.OpenGaps} coverage gap{(a.OpenGaps == 1 ? "" : "s")} open"); risks.Add("the behaviour the open gaps name"); }
            if (now - a.FirstSeen < Recent) { score += 2; because.Add($"first seen {(int)(now - a.FirstSeen).TotalDays} days ago"); risks.Add("what is new and untried"); }
            if (a.FailingTests > 0) { score += 2 * a.FailingTests; because.Add($"{a.FailingTests} test{(a.FailingTests == 1 ? "" : "s")} failing on its last run"); risks.Add("problems near the failing tests"); }
            if (a.HealedTests > 0) { score += a.HealedTests; because.Add($"{a.HealedTests} test{(a.HealedTests == 1 ? " has" : "s have")} had a locator healed, so its screen moved"); risks.Add("what moved on the screen"); }
            if (score == 0) continue;
            var minutes = 30 + 15 * Math.Min(4, a.OpenGaps + a.FailingTests);
            var area = string.IsNullOrWhiteSpace(a.Name) ? a.Route : $"{a.Name} ({a.Route})";
            suggestions.Add(new($"{area.Replace("|", "/")} | {string.Join("; ", risks)} | {minutes}m", score, because));
        }
        return suggestions.OrderByDescending(s => s.Score).ThenBy(s => s.Line, StringComparer.Ordinal).Take(MaxSuggestions).ToList();
    }
}
