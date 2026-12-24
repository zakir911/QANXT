using System.Text.RegularExpressions;

namespace QaNxt.Application.Forms;

/// <summary>What a rule asks of the application.</summary>
public enum BusinessRuleKind
{
    /// <summary>A statement about the figures a screen shows. Checked by reading the screen,
    /// with nothing submitted and nothing changed.</summary>
    Calculation,

    /// <summary>A statement about what a submission must be refused. This one **sends a
    /// request**: the form disabling its own submit button is the thing being disbelieved, so
    /// the only way to know is to ask the endpoint directly. Where the application is wrong, the
    /// submission succeeds and the record is created — which is the defect, and is why the test
    /// belongs with the rest of the suite that submits forms rather than with the read-only
    /// checks.</summary>
    Submission
}

/// <summary>One rule as the application's owner wrote it.</summary>
/// <param name="Id">The name on the `rule` line.</param>
/// <param name="Screen">The address the rule is about, from the `on` line.</param>
/// <param name="Means">The owner's own words, for the test's description.</param>
/// <param name="Text">The whole block, passed to the worker unchanged.</param>
/// <param name="Kind">Whether the rule reads a screen or sends a submission.</param>
public sealed record BusinessRuleBlock(
    string Id, string Screen, string Means, string Text, BusinessRuleKind Kind);

/// <summary>Reads a business rules file far enough to know which screen each rule is about.
///
/// This deliberately stops short of understanding a rule. It splits the file into blocks and
/// reads the `rule`, `on` and `means` lines; the expression after `expect` is carried through
/// as text and parsed in the worker, where the evaluator lives. Two implementations of an
/// expression grammar would drift, and a rule that means one thing to the designer and another
/// to the runner is the worst kind of defect this product could ship: a wrong answer with
/// arithmetic attached.
///
/// A block that names no screen is skipped here rather than reported. The worker is the one
/// that parses, so it is the one that can say what is wrong with a rule and where; a second
/// opinion from a reader that does not understand expressions would only add noise.</summary>
public static class BusinessRuleFile
{
    private static readonly Regex RuleStart = new(@"^rule\s+(\S+)$", RegexOptions.IgnoreCase);
    private static readonly Regex Keyed = new(@"^(on|means|expect|within|when|submit|unchanged|first|together|each|open|from|try|once)\s*:?\s+(.+)$", RegexOptions.IgnoreCase);

    public static IReadOnlyList<BusinessRuleBlock> Blocks(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return Array.Empty<BusinessRuleBlock>();
        text = ExpandDecisionTables(AcceptanceCriteria.Expand(text).Text);

        var blocks = new List<BusinessRuleBlock>();
        string? id = null;
        var screen = string.Empty;
        var means = string.Empty;
        var hasExpectation = false;
        var kind = BusinessRuleKind.Calculation;
        var lines = new List<string>();
        var lastKey = string.Empty;

        void Finish()
        {
            if (id is null) return;
            if (screen.Length > 0 && hasExpectation)
                blocks.Add(new BusinessRuleBlock(id, screen, means, string.Join("\n", lines), kind));
            id = null;
            screen = string.Empty;
            means = string.Empty;
            hasExpectation = false;
            kind = BusinessRuleKind.Calculation;
            lines = new List<string>();
        }

        foreach (var raw in text.Replace("\r\n", "\n").Split('\n'))
        {
            var line = Regex.Replace(raw, "#.*$", string.Empty).Trim();
            if (line.Length == 0) continue;

            // A workflow block is the owner-expectations reader's; its indented lines must not be
            // read as the previous rule's (a `move` line would otherwise continue its `means`).
            if (Regex.IsMatch(line, @"^workflow\s+\S+$", RegexOptions.IgnoreCase)) { Finish(); lastKey = string.Empty; continue; }

            var start = RuleStart.Match(line);
            if (start.Success)
            {
                Finish();
                id = start.Groups[1].Value;
                lines.Add(line);
                lastKey = "rule";
                continue;
            }

            if (id is null) continue;

            var keyed = Keyed.Match(line);
            if (!keyed.Success)
            {
                // An owner's `means` sentence wrapped onto an indented second line. Dropped, the
                // worker quoted "leaves the account it" in a failure and stopped there. Kept in
                // the text, indented, so the worker joins it the same way.
                if (lastKey == "means" && raw.Length > 0 && char.IsWhiteSpace(raw[0]))
                {
                    means = $"{means} {line}".Trim();
                    lines.Add("  " + line);
                }
                continue;
            }
            lines.Add(line);

            var key = keyed.Groups[1].Value.ToLowerInvariant();
            lastKey = key;
            var value = keyed.Groups[2].Value.Trim();
            if (key == "on") screen = value;
            else if (key == "means") means = value;
            else if (key == "expect")
            {
                hasExpectation = true;
                // The one thing read out of an `expect` line here. Not the expression — that is
                // the worker's to parse — only whether this rule sends a request, because that
                // decides how the test is described and where it belongs in the suite.
                if (Regex.IsMatch(value, @"^(refused|rejected|accepted|allowed)$|^accepted\s+at\s+most\s+\d+$", RegexOptions.IgnoreCase))
                    kind = BusinessRuleKind.Submission;
            }
        }

        Finish();

        // Two rules of one name would produce two tests with the same generation key, and the
        // second would overwrite the first. The worker reports the clash; here the later one is
        // simply not designed, so neither silently replaces the other.
        var seen = new HashSet<string>(StringComparer.Ordinal);
        return blocks.Where(block => seen.Add(block.Id)).ToList();
    }

    /// <summary>A value a stated rule says the application accepts: <c>submit amount = -50</c>
    /// under <c>expect accepted</c>.</summary>
    public sealed record AcceptedValue(string RuleId, string Field, string Value);

    /// <summary>
    /// TSC-009: the values each `expect accepted` rule submits, read only as far as
    /// <c>name = value</c> pairs. The designer compares them with what the project's domain would
    /// refuse; the evaluation itself stays in the worker.
    /// </summary>
    public static IReadOnlyList<AcceptedValue> AcceptedValues(BusinessRuleBlock block)
    {
        var lines = block.Text.Split('\n').Select(l => l.Trim()).ToList();
        if (!lines.Any(l => Regex.IsMatch(l, @"^expect\s*:?\s+(accepted|allowed)$", RegexOptions.IgnoreCase))) return Array.Empty<AcceptedValue>();
        var found = new List<AcceptedValue>();
        foreach (var line in lines)
        {
            var submit = Regex.Match(line, @"^submit\s*:?\s+(.+)$", RegexOptions.IgnoreCase);
            if (!submit.Success) continue;
            foreach (var pair in submit.Groups[1].Value.Split(','))
            {
                var eq = pair.IndexOf('=');
                if (eq <= 0) continue;
                var field = pair[..eq].Trim();
                var value = pair[(eq + 1)..].Trim();
                if (field.Length > 0 && value.Length > 0) found.Add(new AcceptedValue(block.Id, field, value));
            }
        }
        return found;
    }

    private static readonly Regex TableStart = new(@"^table\s+(\S+)$", RegexOptions.IgnoreCase);
    private static readonly Regex TableKey = new(@"^(on|means|columns|row)\s+(.+)$", RegexOptions.IgnoreCase);

    /// <summary>NEG-036: a decision table, one submission rule per row.
    /// <code>
    /// table SHIPPING_LIMITS
    ///   on       /checkout
    ///   means    Parcels over 20 kg go only to the UK.
    ///   columns  country | weight
    ///   row      UK | 25  => accepted
    ///   row      FR | 25  => refused
    ///   row      FR | 5   => accepted
    /// </code>
    /// Each row becomes <c>rule SHIPPING_LIMITS_ROW_2</c> submitting <c>country = FR, weight = 25</c>
    /// and expecting it refused, so every combination is its own test with its own verdict. A row
    /// whose cells do not match the columns, or whose outcome is not accepted or refused, becomes a
    /// rule with no expectation: it is counted as incomplete rather than guessed at.</summary>
    public static string ExpandDecisionTables(string text)
    {
        var output = new List<string>();
        string? id = null; string screen = string.Empty, means = string.Empty;
        string[] columns = Array.Empty<string>();
        var rows = new List<string>();
        void Flush()
        {
            if (id is null) return;
            for (var i = 0; i < rows.Count; i++)
            {
                var m = Regex.Match(rows[i], @"^(.*?)\s*=>\s*(accepted|allowed|refused|rejected)$", RegexOptions.IgnoreCase);
                var cells = m.Success ? m.Groups[1].Value.Split('|').Select(c => c.Trim()).ToArray() : Array.Empty<string>();
                var ok = m.Success && columns.Length > 0 && cells.Length == columns.Length && cells.All(c => !c.Contains(','));
                var assignments = ok ? string.Join(", ", columns.Zip(cells, (c, v) => $"{c} = {v}")) : string.Empty;
                output.Add($"rule {id}_ROW_{i + 1}");
                if (screen.Length > 0) output.Add($"  on      {screen}");
                output.Add($"  means   {(means.Length > 0 ? means + " " : string.Empty)}Row {i + 1} of the {id} table: {(ok ? assignments : rows[i])}.");
                if (ok)
                {
                    output.Add($"  submit  {assignments}");
                    output.Add($"  expect  {m.Groups[2].Value.ToLowerInvariant()}");
                }
            }
            id = null; screen = means = string.Empty; columns = Array.Empty<string>(); rows = new List<string>();
        }
        foreach (var raw in text.Replace("\r\n", "\n").Split('\n'))
        {
            var line = Regex.Replace(raw, "#.*$", string.Empty).Trim();
            if (TableStart.Match(line) is { Success: true } start) { Flush(); id = start.Groups[1].Value; continue; }
            if (id is not null)
            {
                if (line.Length == 0) continue;
                if (TableKey.Match(line) is { Success: true } k)
                {
                    var value = k.Groups[2].Value.Trim();
                    switch (k.Groups[1].Value.ToLowerInvariant())
                    {
                        case "on": screen = value; break;
                        case "means": means = value; break;
                        case "columns": columns = value.Split('|').Select(c => c.Trim()).Where(c => c.Length > 0).ToArray(); break;
                        default: rows.Add(value); break;
                    }
                    continue;
                }
                Flush();
            }
            output.Add(raw);
        }
        Flush();
        return string.Join("\n", output);
    }

    /// <summary>How many rules the file holds, and how many `rule` blocks the reader could not
    /// complete because they name no screen or state no expectation.
    ///
    /// A rules file whose every block is incomplete is the one state in which this capability
    /// silently does nothing, so the counts travel with the application's configuration rather
    /// than only appearing in a run report somebody may not read. The worker says what is wrong
    /// with a rule; this only says how many are not usable.</summary>
    public static (int Rules, int Incomplete) Summarise(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return (0, 0);
        text = ExpandDecisionTables(AcceptanceCriteria.Expand(text).Text);
        var declared = text.Replace("\r\n", "\n").Split('\n')
            .Count(line => RuleStart.IsMatch(Regex.Replace(line, "#.*$", string.Empty).Trim()));
        var usable = Blocks(text).Count;
        return (usable, Math.Max(0, declared - usable));
    }

    /// <summary>Whether a rule written for <paramref name="screen"/> is about <paramref name="route"/>.
    ///
    /// Matches an exact address, or a route template the owner wrote with {id} or :id against the
    /// instances a run actually visits. A template stands aside where some rule names the address
    /// outright: /billing/invoices/{id} is about one invoice, and /billing/invoices/new is the
    /// blank form.</summary>
    public static IReadOnlyList<BusinessRuleBlock> For(IReadOnlyList<BusinessRuleBlock> blocks, string route)
    {
        var wanted = Normalise(route);
        var claimedByName = blocks.Any(block => Normalise(block.Screen) == wanted);

        return blocks.Where(block =>
        {
            var screen = Normalise(block.Screen);
            if (screen == wanted) return true;
            if (claimedByName) return false;
            if (!Regex.IsMatch(screen, @"\{[^}]+\}|/:[a-z0-9_]+", RegexOptions.IgnoreCase)) return false;
            var pattern = Regex.Replace(screen, @"\{[^}]+\}|:[a-z0-9_]+", "[^/]+", RegexOptions.IgnoreCase);
            return Regex.IsMatch(wanted, $"^{pattern}$");
        }).ToList();
    }

    private static string Normalise(string? value)
    {
        var path = (value ?? string.Empty).Trim();

        // Only unwrap a real web address. On Unix, Uri.TryCreate accepts a bare path as an
        // absolute `file:` URI and hands back a percent-encoded AbsolutePath, which turned
        // `/billing/credit-notes/{id}` into `/billing/credit-notes/%7Bid%7D` and stopped every
        // route template matching anything. The tests caught it; nothing else would have.
        if (Uri.TryCreate(path, UriKind.Absolute, out var absolute)
            && (absolute.Scheme == Uri.UriSchemeHttp || absolute.Scheme == Uri.UriSchemeHttps))
        {
            path = Uri.UnescapeDataString(absolute.AbsolutePath);
        }

        path = path.Split('?')[0].Split('#')[0].TrimEnd('/').ToLowerInvariant();
        return path.Length == 0 ? "/" : path;
    }
}
