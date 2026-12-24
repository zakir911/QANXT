using System.Text.RegularExpressions;

namespace QaNxt.Application.Forms;

/// <summary>A criterion the reader could not turn into a check, with the reason in words.</summary>
public sealed record UncheckableCriterion(string Scenario, string Step, string Reason);

/// <summary>UAT-001, UAT-002: acceptance criteria written as Given/When/Then, read into the
/// business-rule language rather than a second one, so each scenario becomes a rule with the same
/// three outcomes, run by the same worker code.
///
/// <code>
/// Scenario: Credit notes over the invoice are refused
///   Given I am on /invoices/credit
///   When I enter amount as 5000
///   And I enter invoice as INV-1
///   Then it is refused
/// </code>
/// becomes <c>rule CREDIT_NOTES_OVER_THE_INVOICE_ARE_REFUSED</c> with <c>on</c>, <c>submit</c>
/// and <c>expect</c> lines. A Scenario Outline's Examples table makes one rule per row.
///
/// What it will not do is guess. A step it cannot read becomes a comment and is listed with the
/// reason, and a scenario whose outcome is not something it can check stays a rule with no
/// expectation, which the rules summary already counts as incomplete. "Then the page looks
/// right" is a criterion a person has to judge or rewrite, and saying so is the point (UAT-002).
/// </summary>
public static class AcceptanceCriteria
{
    private static readonly Regex ScenarioStart = new(@"^\s*Scenario(?:\s+Outline|\s+Template)?\s*:\s*(.+)$", RegexOptions.IgnoreCase);
    private static readonly Regex Step = new(@"^\s*(Given|When|Then|And|But|\*)\s+(.+)$", RegexOptions.IgnoreCase);
    private static readonly Regex Examples = new(@"^\s*(Examples|Scenarios)\s*:", RegexOptions.IgnoreCase);
    private static readonly Regex FeatureOrBackground = new(@"^\s*(Feature|Background|Rule|Ability|Business Need)\s*:", RegexOptions.IgnoreCase);
    private static readonly Regex TableRow = new(@"^\s*\|(.*)\|\s*$");

    public static (string Text, IReadOnlyList<UncheckableCriterion> Uncheckable) Expand(string text)
    {
        if (string.IsNullOrWhiteSpace(text) || !text.Replace("\r\n", "\n").Split('\n').Any(l => ScenarioStart.IsMatch(l)))
            return (text, Array.Empty<UncheckableCriterion>());

        var output = new List<string>();
        var uncheckable = new List<UncheckableCriterion>();
        string? name = null;
        var steps = new List<(string Keyword, string Text)>();
        string[]? header = null;
        var rows = new List<string[]>();
        var inExamples = false;

        void Flush()
        {
            if (name is null) return;
            var id = Regex.Replace(name.ToUpperInvariant(), "[^A-Z0-9]+", "_").Trim('_');
            if (id.Length == 0) id = "SCENARIO";
            if (header is null || rows.Count == 0)
                Emit(id, name, steps, uncheckable, output);
            else
                for (var r = 0; r < rows.Count; r++)
                {
                    var row = rows[r];
                    if (row.Length != header.Length)
                    {
                        uncheckable.Add(new(name, string.Join(" | ", row), $"the Examples row has {row.Length} cells and the header {header.Length}"));
                        continue;
                    }
                    string Fill(string s) => header.Select((h, i) => (h, i)).Aggregate(s, (acc, c) => acc.Replace($"<{c.h}>", row[c.i]));
                    Emit($"{id}_EXAMPLE_{r + 1}", $"{name} ({string.Join(", ", header.Zip(row, (h, v) => $"{h} {v}"))})",
                        steps.Select(st => (st.Keyword, Fill(st.Text))).ToList(), uncheckable, output);
                }
            name = null; steps = new(); header = null; rows = new(); inExamples = false;
        }

        foreach (var raw in text.Replace("\r\n", "\n").Split('\n'))
        {
            if (ScenarioStart.Match(raw) is { Success: true } start) { Flush(); name = start.Groups[1].Value.Trim(); continue; }
            if (FeatureOrBackground.IsMatch(raw)) { Flush(); output.Add("# " + raw.Trim()); continue; }
            if (name is null) { output.Add(raw); continue; }
            if (raw.Trim().Length == 0 || raw.TrimStart().StartsWith('#')) continue;
            if (Examples.IsMatch(raw)) { inExamples = true; continue; }
            if (inExamples && TableRow.Match(raw) is { Success: true } cells)
            {
                var values = cells.Groups[1].Value.Split('|').Select(c => c.Trim()).ToArray();
                if (header is null) header = values; else rows.Add(values);
                continue;
            }
            if (Step.Match(raw) is { Success: true } step)
            {
                var keyword = step.Groups[1].Value.ToLowerInvariant();
                if (keyword is "and" or "but" or "*") keyword = steps.Count > 0 ? steps[^1].Keyword : "given";
                steps.Add((keyword, step.Groups[2].Value.Trim()));
                continue;
            }
            // A line inside a scenario that is neither a step nor a table belongs to nobody, and
            // the rule reader would report it as a line of no known shape.
            uncheckable.Add(new(name, raw.Trim(), "it is not a Given, When, Then, And or But step"));
        }
        Flush();
        return (string.Join("\n", output), uncheckable);
    }

    private static readonly Regex OnScreen = new(@"^(?:I\s+am|I'm|the\s+user\s+is|a\s+user\s+is|user\s+is|we\s+are)\s+on\s+(?:the\s+)?(?:page\s+|screen\s+)?(/\S*)$", RegexOptions.IgnoreCase);
    private static readonly Regex Condition = new(@"^(?:the\s+)?(.+?)\s+(?:shows|is)\s+(not\s+)?""?([^""]+?)""?$", RegexOptions.IgnoreCase);
    private static readonly Regex Enter = new(@"^I\s+(?:enter|type|fill\s+in|set|choose|select)\s+(?:the\s+)?""?(.+?)""?\s+(?:as|with|to|=)\s+""?(.*?)""?$", RegexOptions.IgnoreCase);
    private static readonly Regex SubmitPairs = new(@"^I\s+submit\s+(?:with\s+)?(.+=.+)$", RegexOptions.IgnoreCase);
    private static readonly Regex SubmitOnly = new(@"^I\s+(?:submit|press\s+submit|send|save)(?:\s+the\s+form)?$", RegexOptions.IgnoreCase);
    private static readonly Regex Verdict = new(@"^(?:it|the\s+submission|the\s+form|the\s+request|that)\s+(?:is|should\s+be|must\s+be|will\s+be)\s+(refused|rejected|accepted|allowed)$", RegexOptions.IgnoreCase);
    private static readonly Regex Unchanged = new(@"^(?:the\s+)?(.+?)\s+(?:is|stays|remains|should\s+stay|should\s+remain)\s+unchanged\s+on\s+(/\S*)$", RegexOptions.IgnoreCase);

    private static void Emit(string id, string name, IReadOnlyList<(string Keyword, string Text)> steps,
        List<UncheckableCriterion> uncheckable, List<string> output)
    {
        var lines = new List<string> { $"rule {id}", $"  means   {name}" };
        var submit = new List<string>();
        var hasThen = false;
        var checkable = false;
        foreach (var (keyword, text) in steps)
        {
            string? Line()
            {
                switch (keyword)
                {
                    case "given":
                        if (OnScreen.Match(text) is { Success: true } on) return $"  on      {on.Groups[1].Value}";
                        if (Condition.Match(text) is { Success: true } c) return $"  when    {c.Groups[1].Value} is {(c.Groups[2].Success ? "not " : "")}{c.Groups[3].Value}";
                        return null;
                    case "when":
                        if (OnScreen.Match(text) is { Success: true } on2) return $"  on      {on2.Groups[1].Value}";
                        if (Enter.Match(text) is { Success: true } e && !e.Groups[2].Value.Contains(',')) { submit.Add($"{e.Groups[1].Value} = {e.Groups[2].Value}"); return ""; }
                        if (SubmitPairs.Match(text) is { Success: true } p) { submit.Add(p.Groups[1].Value.Trim()); return ""; }
                        if (SubmitOnly.IsMatch(text)) return "";
                        return null;
                    default:
                        hasThen = true;
                        if (Verdict.Match(text) is { Success: true } v) { checkable = true; return $"  expect  {v.Groups[1].Value.ToLowerInvariant()}"; }
                        if (Unchanged.Match(text) is { Success: true } u) { checkable = true; return $"  unchanged {u.Groups[1].Value} on {u.Groups[2].Value}"; }
                        var expression = Regex.Replace(text, @"\s+(?:should\s+)?(?:equals?|is\s+equal\s+to|is|be)\s+(?=[-\w(])", " == ", RegexOptions.IgnoreCase);
                        expression = Regex.Replace(expression, @"\s*==\s*(?:at\s+most|no\s+more\s+than)\s+", " <= ", RegexOptions.IgnoreCase);
                        expression = Regex.Replace(expression, @"\s*==\s*(?:at\s+least|no\s+less\s+than)\s+", " >= ", RegexOptions.IgnoreCase);
                        expression = Regex.Replace(expression, @"^the\s+", "", RegexOptions.IgnoreCase);
                        // An owner writes "total = net + vat"; the rule language compares with ==.
                        expression = Regex.Replace(expression, @"(?<![=!<>])=(?!=)", " == ");
                        expression = Regex.Replace(expression, @"\s+", " ");
                        if (Regex.IsMatch(expression, @"^[\w\s().+\-*/%,]+(==|!=|<=|>=|<|>)[\w\s().+\-*/%,]+$"))
                        { checkable = true; return $"  expect  {expression.Trim()}"; }
                        return null;
                }
            }
            var line = Line();
            if (line is null)
            {
                uncheckable.Add(new(name, $"{char.ToUpperInvariant(keyword[0])}{keyword[1..]} {text}", keyword switch
                {
                    "given" => "a Given reads 'I am on /address' or '<what the screen shows> is <text>'",
                    "when" => "a When reads 'I enter <field> as <value>', 'I submit <field> = <value>' or 'I submit'",
                    _ => "a Then reads 'it is refused', 'it is accepted', '<figure> is unchanged on /address' or a comparison of figures such as 'total = net + vat'"
                }));
                lines.Add($"  # not checkable: {text}");
            }
            else if (line.Length > 0) lines.Add(line);
        }
        if (submit.Count > 0) lines.Insert(2, $"  submit  {string.Join(", ", submit)}");
        if (!hasThen) uncheckable.Add(new(name, "(none)", "the scenario has no Then step, so it states no outcome to check"));
        else if (!checkable) uncheckable.Add(new(name, "(all Then steps)", "none of its outcomes is something the tool can check, so it is kept as an incomplete rule for a person to rewrite or judge"));
        output.AddRange(lines);
    }
}
