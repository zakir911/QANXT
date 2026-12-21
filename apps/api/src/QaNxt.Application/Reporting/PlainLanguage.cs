using System.Text.RegularExpressions;
using QaNxt.Domain.Enums;

namespace QaNxt.Application.Reporting;

/// <summary>One accessibility rule a page broke, as the scanner reported it.</summary>
public sealed record AccessibilityFinding(string Rule, string Impact, int Elements, string Plain, string Fix);

/// <summary>
/// What a failure means, said the way a developer or a tester would say it.
///
/// The engine's own messages are exact and written for the engine: "1 violation(s) against
/// wcag2a, wcag2aa, wcag21aa: 1 serious. color-contrast (serious) Elements must meet minimum
/// color contrast ratio thresholds at .hover\:text-foreground.py-1\.5[role="tab"]:nth-child(1)
/// and 19 other elements". A team reading a bug report needs "Text on 20 elements is too faint
/// to read against its background". The exact message is kept — it goes under technical detail
/// — and this is what leads.
/// </summary>
public static class PlainLanguage
{
    private static readonly Regex AxeRule = new(
        @"(?<rule>[a-z][a-z0-9]*(?:-[a-z0-9]+)*) \((?<impact>critical|serious|moderate|minor)\)[^;]*?(?: and (?<others>\d+) other elements?)?(?= — |;|$)",
        RegexOptions.Compiled);

    /// <summary>The rules broken, read out of the scanner's message, one entry per rule.</summary>
    public static IReadOnlyList<AccessibilityFinding> AccessibilityFindings(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return Array.Empty<AccessibilityFinding>();
        return AxeRule.Matches(raw)
            .Select(m => (Rule: m.Groups["rule"].Value, Impact: m.Groups["impact"].Value,
                Elements: m.Groups["others"].Success ? int.Parse(m.Groups["others"].Value) + 1 : 1))
            .GroupBy(f => f.Rule)
            .Select(g => g.First())
            .Select(f => new AccessibilityFinding(f.Rule, f.Impact, f.Elements, Describe(f.Rule), FixFor(f.Rule)))
            .ToList();
    }

    /// <summary>What breaking a rule means for a person using the page.</summary>
    public static string Describe(string rule) => rule switch
    {
        "color-contrast" or "color-contrast-enhanced" => "text is too faint to read against its background",
        "button-name" => "buttons or switches have no name a screen reader can announce",
        "label" or "label-title-only" => "form fields have no label, so a screen reader cannot say what to enter",
        "select-name" => "drop-down lists have no label",
        "input-button-name" => "input buttons have no name a screen reader can announce",
        "image-alt" or "input-image-alt" or "role-img-alt" => "images have no text alternative",
        "link-name" => "links have no text a screen reader can announce",
        "document-title" => "the page has no title",
        "html-has-lang" or "html-lang-valid" => "the page does not declare its language",
        "duplicate-id" or "duplicate-id-active" or "duplicate-id-aria" => "several elements share one id, which confuses assistive technology",
        "aria-required-attr" or "aria-valid-attr" or "aria-valid-attr-value" or "aria-allowed-attr" or "aria-roles"
            => "ARIA attributes are missing or used incorrectly",
        "aria-hidden-focus" => "hidden elements can still receive keyboard focus",
        "nested-interactive" => "controls are placed inside other controls, so they cannot be reached reliably",
        "list" or "listitem" => "lists are not marked up as lists",
        "heading-order" => "headings skip levels",
        "frame-title" => "embedded frames have no title",
        "meta-viewport" => "the page stops people zooming in",
        "region" or "landmark-one-main" => "content is outside the page's landmarks",
        "scrollable-region-focusable" => "scrollable areas cannot be reached with the keyboard",
        "qanxt-modal-not-announced" => "a pop-up dialog is not announced to screen readers as a dialog",
        "qanxt-modal-focus-escapes" => "keyboard focus can leave an open pop-up dialog and land on the page behind it",
        _ => $"the accessibility rule \"{rule}\" is broken"
    };

    /// <summary>The usual fix, in one sentence.</summary>
    public static string FixFor(string rule) => rule switch
    {
        "color-contrast" or "color-contrast-enhanced" => "Darken the text or lighten its background until the contrast ratio is at least 4.5:1 (3:1 for large text).",
        "button-name" or "input-button-name" => "Give each control visible text or an aria-label, e.g. aria-label=\"Enable notifications\" on a switch.",
        "label" or "label-title-only" or "select-name" => "Associate a <label for=\"…\"> with each field, or give it an aria-label.",
        "image-alt" or "input-image-alt" or "role-img-alt" => "Add alt text that says what the image shows, or alt=\"\" if it is decorative.",
        "link-name" => "Give each link text, or an aria-label for an icon-only link.",
        "document-title" => "Add a <title> that names the page.",
        "html-has-lang" or "html-lang-valid" => "Add lang=\"en\" (or the page's language) to the <html> element.",
        "duplicate-id" or "duplicate-id-active" or "duplicate-id-aria" => "Make every id on the page unique.",
        "nested-interactive" => "Move the inner control out of the outer one.",
        "heading-order" => "Use heading levels in order (h1, then h2, then h3).",
        "qanxt-modal-not-announced" => "Give the dialog role=\"dialog\" (or use a <dialog> element), aria-modal=\"true\" and an aria-labelledby pointing at its heading.",
        "qanxt-modal-focus-escapes" => "Move focus into the dialog when it opens, keep Tab and Shift+Tab inside it while it is open, and return focus to the button that opened it when it closes.",
        _ => "Follow the rule's guidance linked in the technical detail."
    };

    /// <summary>"Text on 20 elements is too faint to read…; 5 elements: buttons…" — the whole
    /// finding in a sentence.</summary>
    public static string AccessibilitySummary(IReadOnlyList<AccessibilityFinding> findings)
        => string.Join("; ", findings.Select(f => $"{Count(f.Elements, "element")}: {f.Plain}"));

    /// <summary>A short title for an accessibility bug: the worst problems first.</summary>
    public static string AccessibilityTitle(IReadOnlyList<AccessibilityFinding> findings)
    {
        if (findings.Count == 0) return "has accessibility problems";
        var ordered = findings.OrderBy(f => Rank(f.Impact)).ThenByDescending(f => f.Elements).ToList();
        var lead = ordered.Take(2).Select(f => $"{f.Plain} ({Count(f.Elements, "element")})");
        var title = string.Join(", and ", lead);
        return ordered.Count > 2 ? $"{title}, and {ordered.Count - 2} more accessibility problem{(ordered.Count - 2 == 1 ? "" : "s")}" : title;
    }

    /// <summary>
    /// How serious an accessibility finding is, from the scanner's own impact.
    ///
    /// Every one of them used to be "Major", because severity came from the test's priority.
    /// A control a screen reader cannot name is a blocker for that user; text slightly below the
    /// contrast ratio is a real defect that blocks nobody.
    /// </summary>
    public static DefectSeverity AccessibilitySeverity(IReadOnlyList<AccessibilityFinding> findings)
        => findings.Any(f => f.Impact == "critical") ? DefectSeverity.Major
            : findings.Any(f => f.Impact == "serious") ? DefectSeverity.Minor
            : DefectSeverity.Trivial;

    /// <summary>What happened, in a sentence a person can act on. The engine's message where it
    /// is already that; a translation where it is written for the engine.</summary>
    public static string Actual(BrowserActionType? action, string? raw)
    {
        var message = (raw ?? string.Empty).Trim();
        if (message.Length == 0) return "The test failed without saying why.";

        var findings = action == BrowserActionType.CheckAccessibility || message.Contains("violation(s) against", StringComparison.Ordinal)
            ? AccessibilityFindings(message) : Array.Empty<AccessibilityFinding>();
        if (findings.Count > 0)
            return $"The page has {Count(findings.Count, "accessibility problem")}: {AccessibilitySummary(findings)}.";

        var ambiguous = Regex.Match(message, @"matched (\d+) elements");
        if (ambiguous.Success)
            return $"The test could not tell which of {ambiguous.Groups[1].Value} matching elements it meant, so it stopped. "
                + "This is a problem with the test, not the application.";

        var missing = Regex.Match(message, @"No element matched (?:role=\w+ name=""(?<name>[^""]+)""|label=""(?<name>[^""]+)""|text=""(?<name>[^""]+)""|testId=""(?<name>[^""]+)"")");
        if (missing.Success)
            return $"\"{missing.Groups["name"].Value}\" was not on the page when the test looked for it.";

        if (action == BrowserActionType.AssertBusinessRule) return BusinessRule(message);

        return message;
    }

    private static readonly Regex Calculation = new(
        @"does not hold: (?<formula>.+?) → (?<left>-?[\d.,]+|\S+) (?<op>==|!=|<=|>=|<|>) (?<right>-?[\d.,]+|\S+?), which is out by (?<by>\S+?) and the rule allows (?<tol>\S+?)\.?$",
        RegexOptions.Compiled);

    /// <summary>
    /// A broken business rule without the rule repeated. The worker opens every message with the
    /// rule's own sentence so the message stands alone, but the report already gives the rule as
    /// the title and under Expected; read a third time it buries what actually happened.
    /// </summary>
    /// <summary>The rule's own sentence, as the owner wrote it, from the front of the worker's message.</summary>
    public static string RuleStatement(string message)
    {
        var end = new[] { message.IndexOf(" does not hold", StringComparison.Ordinal), message.IndexOf(" — ", StringComparison.Ordinal) }
            .Where(i => i > 0).DefaultIfEmpty(-1).Min();
        var head = (end > 0 ? message[..end] : message).Trim();
        var stop = head.IndexOf(". ", StringComparison.Ordinal);
        return (stop > 0 ? head[..stop] : head).TrimEnd('.');
    }

    internal static string BusinessRule(string message)
    {
        var calculation = Calculation.Match(message);
        if (calculation.Success)
        {
            var g = calculation.Groups;
            var relation = g["op"].Value switch
            {
                "==" => "should equal", "!=" => "should differ from", "<=" => "should be at most",
                ">=" => "should be at least", "<" => "should be less than", _ => "should be more than"
            };
            return $"The figures on the screen do not satisfy the rule: {g["left"].Value} {relation} {g["right"].Value}, "
                + $"a difference of {g["by"].Value} where {g["tol"].Value} is allowed. The calculation checked was {g["formula"].Value.Trim()}.";
        }
        var dash = message.IndexOf(" — ", StringComparison.Ordinal);
        if (dash > 0 && dash + 3 < message.Length)
        {
            var rest = message[(dash + 3)..].Trim();
            return char.ToUpperInvariant(rest[0]) + rest[1..];
        }
        return message;
    }

    private static int Rank(string impact) => impact switch { "critical" => 0, "serious" => 1, "moderate" => 2, _ => 3 };

    private static string Count(int n, string noun) => $"{n} {noun}{(n == 1 ? string.Empty : "s")}";
}
