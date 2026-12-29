using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace QaNxt.Application.Forms;

/// <summary>Produces values for a field from what the field declares about itself.
///
/// A valid value has to satisfy every declared constraint at once — a username with a
/// minimum length, a maximum length and a pattern — or the "valid submission" a whole family
/// of tests is built on is not valid, and every one of them fails for the wrong reason. So
/// values are generated against the constraints and then checked against them, and when no
/// value can be shown to satisfy them the answer is "cannot", with the reason, rather than a
/// guess.</summary>
public static class ValueSynthesizer
{
    public sealed record Synthesis(string? Value, string? Reason)
    {
        public bool Ok => Value is not null;
        public static Synthesis Of(string value) => new(value, null);
        public static Synthesis Cannot(string reason) => new(null, reason);
    }

    private static readonly CultureInfo Invariant = CultureInfo.InvariantCulture;

    public static bool IsTextLike(FormFieldModel field) => field.ControlType is
        "text" or "search" or "textarea" or "email" or "url" or "tel" or "password" or "richtext"
        or "cardNumber" or "numericText" or "decimal" or "otp" or "autocomplete";

    public static bool IsFreeText(FormFieldModel field) => field.ControlType is
        "text" or "search" or "textarea" or "richtext" or "autocomplete";

    public static bool IsNumeric(FormFieldModel field) => field.ControlType is "number" or "range";

    public static bool IsDateLike(FormFieldModel field) => field.ControlType is "date" or "month" or "time" or "datetime" or "week";

    /// <summary>A value the field should accept. <paramref name="variant"/> asks for a
    /// different valid value where one exists, for the equivalence tests.</summary>
    public static Synthesis Valid(FormFieldModel field, int variant = 0)
    {
        if (IsNumeric(field)) return ValidNumber(field, variant);
        switch (field.ControlType)
        {
            // A choice is answered with one of its own options. These fell through to the text
            // default, so a journey's earlier step holding a dropdown was "filled" with "QA NXT
            // test", the browser refused the empty required choice, and every test of every page
            // after it stopped there — on a twelve-step loan application, steps seven to twelve.
            case "select":
            case "multiselect":
            case "radio":
            {
                var options = field.Options.Where(o => !o.Disabled && o.Value.Length > 0).ToList();
                if (options.Count == 0) return Synthesis.Cannot("It has no option with a value to choose.");
                return Synthesis.Of(options[Math.Min(variant, options.Count - 1)].Value);
            }
            case "checkbox":
            case "switch":
                return Synthesis.Of("on");
            case "date": return ValidDate(field, variant);
            case "month": return ValidMonth(field, variant);
            case "week": return Synthesis.Of(variant == 0 ? "2026-W20" : "2026-W30");
            case "time": return Synthesis.Of(variant == 0 ? "09:30" : "14:15");
            case "datetime": return Synthesis.Of(variant == 0 ? "2026-06-15T09:30" : "2026-07-01T14:15");
            case "color": return Synthesis.Of(variant == 0 ? "#3366cc" : "#22aa55");
        }

        if (TextDateFormat(field) is { } dateFormat)
        {
            // A date typed as text, in the order the screen states. "QA NXT test" in a field
            // that says DD/MM/YYYY makes every test that needs the form accepted fail for the
            // test's own reason.
            var birth = DomainKnowledge.Words(field) is var w && (w.Contains("birth") || w.Contains("dob"));
            var date = (birth ? new DateOnly(1990, 6, 15) : new DateOnly(2026, 6, 15)).AddDays(variant);
            var text = date.ToString(dateFormat, Invariant);
            if (field.Constraint("pattern") is not { } p || MatchesPattern(p, text)) return Synthesis.Of(text);
        }

        var preferred = field.ControlType switch
        {
            "email" => variant == 0 ? "qa.nxt@example.test" : "second.user@example.test",
            "url" => variant == 0 ? "https://example.test/qa" : "http://example.test/other",
            "tel" => variant == 0 ? "+442079460000" : "02079460001",
            "password" => variant == 0 ? "QaNxt-Passw0rd!" : "Second-Passw0rd#",
            "cardNumber" => "4111111111111111",
            "otp" => "123456",
            "numericText" => variant == 0 ? "1234" : "5678",
            "decimal" => variant == 0 ? "12.50" : "7.25",
            "textarea" => variant == 0 ? "QA NXT test notes" : "Another note from QA NXT",
            _ => variant == 0 ? "QA NXT test" : "Second value"
        };
        return FitText(field, preferred, variant);
    }

    /// <summary>Fits a preferred text value to the field's length limits and pattern.</summary>
    private static Synthesis FitText(FormFieldModel field, string preferred, int variant)
    {
        var (min, max) = LengthLimits(field);
        var pattern = field.Constraint("pattern");

        var candidates = new List<string> { preferred };
        if (pattern is not null)
        {
            var generated = PatternGenerator.Generate(pattern, min, max, variant);
            if (generated is not null) candidates.Insert(0, generated);
        }

        foreach (var candidate in candidates)
        {
            var fitted = Pad(candidate, min, max);
            if (fitted is not null && Satisfies(field, fitted)) return Synthesis.Of(fitted);
        }

        return pattern is not null
            ? Synthesis.Cannot($"No value could be produced that matches its pattern \"{pattern}\" within its length limits.")
            : Synthesis.Cannot("Its length limits leave no room for a value.");
    }

    private static string? Pad(string value, int? min, int? max)
    {
        var result = value;
        if (max is not null && result.Length > max) result = result[..max.Value];
        if (min is not null && result.Length < min)
        {
            var fill = result.Length > 0 ? result[^1] : 'a';
            result = result + new string(char.IsLetterOrDigit(fill) ? fill : 'a', min.Value - result.Length);
        }
        return result.Length == 0 ? null : result;
    }

    /// <summary>A value of exactly <paramref name="length"/> characters that still satisfies
    /// the field's pattern, for length boundaries. Null when no such value exists.</summary>
    public static string? OfLength(FormFieldModel field, int length)
    {
        if (length <= 0) return null;
        var pattern = field.Constraint("pattern");
        if (pattern is not null)
        {
            var generated = PatternGenerator.Generate(pattern, length, length, 0);
            if (generated is not null && generated.Length == length && MatchesPattern(pattern, generated)) return generated;
        }
        // A password of one repeated letter fails most strength rules, so an exactly-minimum
        // value refused for having no digit would read as the length not being honoured. Mixed
        // case, a digit and a symbol first, then letters to the length.
        if (field.ControlType == "password" && pattern is null)
            return ("Qa9!" + new string('x', Math.Max(0, length - 4)))[..length];
        foreach (var fill in new[] { 'a', 'A', '0', 'x' })
        {
            var candidate = field.ControlType == "email"
                ? EmailOfLength(length)
                : new string(fill, length);
            if (candidate is null) return null;
            if (pattern is null || MatchesPattern(pattern, candidate))
            {
                if (field.ControlType != "email" || candidate.Length == length) return candidate;
            }
        }
        return null;
    }

    private static string? EmailOfLength(int length)
    {
        const string domain = "@example.test";
        return length <= domain.Length + 1 ? null : new string('a', length - domain.Length) + domain;
    }

    public static (int? Min, int? Max) LengthLimits(FormFieldModel field)
    {
        int? Parse(string name) => int.TryParse(field.Constraint(name), NumberStyles.Integer, Invariant, out var v) && v >= 0 ? v : null;
        return (Parse("minlength") ?? StatedMinimumLength(field), Parse("maxlength"));
    }

    /// <summary>
    /// A minimum length the screen states in words, beside or inside the field: "at least 8
    /// characters", "minimum 12 characters", "8 or more characters". Read only from the field's
    /// own hint, placeholder and label, never from text elsewhere on the form, which could be
    /// about another field. Null when the field states none.
    /// </summary>
    /// <remarks>
    /// A password minimum is usually stated and not declared: registration and change-password
    /// forms say "at least 8 characters" and leave the check to the server, so a minimum read
    /// only from <c>minlength</c> left the one boundary a security tester always tries untried
    /// (SEC-022). A stated minimum is a claim the page makes, so a value one below it is expected
    /// to be refused by the server as well as the page.
    /// </remarks>
    public static int? StatedMinimumLength(FormFieldModel field)
    {
        foreach (var text in new[] { field.DescribedByText, field.Placeholder, field.Label })
        {
            if (string.IsNullOrWhiteSpace(text)) continue;
            var m = StatedMinimum.Match(text);
            if (m.Success && int.TryParse(m.Groups["n"].Success ? m.Groups["n"].Value : m.Groups["m"].Value, NumberStyles.Integer, Invariant, out var n) && n > 0)
                return n;
        }
        return null;
    }

    /// <summary>Whether the minimum length used for this field is one the screen states rather than declares.</summary>
    public static bool MinimumIsStated(FormFieldModel field)
        => field.Constraint("minlength") is null && StatedMinimumLength(field) is not null;

    private static readonly System.Text.RegularExpressions.Regex StatedMinimum = new(
        @"\b(?:at\s+least|minimum(?:\s+of)?|min\.?|no\s+fewer\s+than)\s+(?<n>\d{1,3})\s*(?:characters?|chars?|letters?)\b"
        + @"|\b(?<m>\d{1,3})\s*(?:or\s+more|\+)\s*(?:characters?|chars?|letters?)\b",
        System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.CultureInvariant);

    /// <summary>Whether a value meets everything the field declares that a value can meet.</summary>
    public static bool Satisfies(FormFieldModel field, string value)
    {
        var (min, max) = LengthLimits(field);
        if (min is not null && value.Length < min) return false;
        if (max is not null && value.Length > max) return false;
        var pattern = field.Constraint("pattern");
        if (pattern is not null && !MatchesPattern(pattern, value)) return false;
        if (field.ControlType == "email" && !Regex.IsMatch(value, @"^[^@\s]+@[^@\s]+\.[^@\s]+$")) return false;
        return true;
    }

    /// <summary>An HTML pattern matches the whole value, so it is anchored here. A pattern
    /// .NET cannot parse is reported as not matching, which makes generation say "cannot"
    /// rather than produce a value nobody checked.</summary>
    public static bool MatchesPattern(string pattern, string value)
    {
        try { return Regex.IsMatch(value, $"^(?:{pattern})$", RegexOptions.None, TimeSpan.FromMilliseconds(200)); }
        catch (ArgumentException) { return false; }
        catch (RegexMatchTimeoutException) { return false; }
    }

    /// <summary>Values that break the field's pattern, each with what it checks.</summary>
    public static IEnumerable<(string Value, string What)> PatternViolations(FormFieldModel field)
    {
        var pattern = field.Constraint("pattern");
        if (pattern is null) yield break;
        var valid = Valid(field);
        if (!valid.Ok) yield break;
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var (min, max) = LengthLimits(field);

        foreach (var bad in new[] { '!', 'Z', 'a', '0', ' ', 'é', '_' })
        {
            var candidate = bad + valid.Value![1..];
            if (candidate.Trim().Length == 0 || MatchesPattern(pattern, candidate) || !seen.Add(candidate)) continue;
            if (min is not null && candidate.Length < min || max is not null && candidate.Length > max) continue;
            yield return (candidate, $"a character its pattern does not allow (\"{bad}\")");
            break;
        }

        // Too short or too long for the pattern itself, where its quantifiers say so and the
        // declared length limits would not already refuse it.
        var shorter = valid.Value![..^1];
        if (shorter.Length > 0 && !MatchesPattern(pattern, shorter) && (min is null || shorter.Length >= min) && seen.Add(shorter))
            yield return (shorter, "one character fewer than its pattern requires");
        var longer = valid.Value + valid.Value[^1];
        if (!MatchesPattern(pattern, longer) && (max is null || longer.Length <= max) && seen.Add(longer))
            yield return (longer, "one character more than its pattern allows");
    }

    // ---- Numbers ---------------------------------------------------------------

    public sealed record NumericLimits(decimal? Min, decimal? Max, decimal? Step, int Decimals)
    {
        /// <summary>The smallest difference that matters for this field: its step, else 1.</summary>
        public decimal Delta => Step is > 0 ? Step.Value : 1m;
        public string Format(decimal value) => value.ToString(Decimals > 0 ? "0." + new string('0', Decimals) : "0", Invariant);

        /// <summary>Whether a value lands on the step grid that starts at the minimum.</summary>
        public bool OnStep(decimal value)
        {
            if (Step is not > 0) return true;
            var basis = Min ?? 0m;
            var steps = (value - basis) / Step.Value;
            return steps == decimal.Truncate(steps);
        }
    }

    public static NumericLimits NumericLimitsOf(FormFieldModel field)
    {
        decimal? Parse(string name) => decimal.TryParse(field.Constraint(name), NumberStyles.Float, Invariant, out var v) ? v : null;
        var stepText = field.Constraint("step");
        var step = stepText is null or "any" ? (decimal?)null : Parse("step");
        var decimals = new[] { stepText, field.Constraint("min"), field.Constraint("max") }
            .Where(t => t is not null && t != "any" && t.Contains('.'))
            .Select(t => t!.Length - t.IndexOf('.') - 1)
            .DefaultIfEmpty(0).Max();
        return new NumericLimits(Parse("min"), Parse("max"), step, decimals);
    }

    private static Synthesis ValidNumber(FormFieldModel field, int variant)
    {
        var limits = NumericLimitsOf(field);
        var delta = limits.Delta;
        decimal value;
        if (limits.Min is not null && limits.Max is not null)
        {
            var span = (limits.Max.Value - limits.Min.Value) / delta;
            var steps = decimal.Floor(span / (variant == 0 ? 2 : 3));
            value = limits.Min.Value + steps * delta;
        }
        else if (limits.Min is not null) value = limits.Min.Value + delta * (variant + 1);
        else if (limits.Max is not null) value = limits.Max.Value - delta * (variant + 1);
        else value = variant == 0 ? 5 : 7;

        if (!limits.OnStep(value)) return Synthesis.Cannot("No value inside its range lands on its step.");
        if (limits.Min is not null && value < limits.Min || limits.Max is not null && value > limits.Max)
            return Synthesis.Cannot("Its range is empty.");
        return Synthesis.Of(limits.Format(value));
    }

    // ---- Dates -----------------------------------------------------------------

    private static Synthesis ValidDate(FormFieldModel field, int variant)
    {
        var min = ParseDate(field.Constraint("min"));
        var max = ParseDate(field.Constraint("max"));
        var value = (min, max) switch
        {
            ({ } a, { } b) => a.AddDays((b.DayNumber - a.DayNumber) / (variant == 0 ? 2 : 3)),
            ({ } a, null) => a.AddDays(30 + variant),
            (null, { } b) => b.AddDays(-30 - variant),
            _ => new DateOnly(2026, 6, 15).AddDays(variant)
        };
        return Synthesis.Of(value.ToString("yyyy-MM-dd", Invariant));
    }

    private static Synthesis ValidMonth(FormFieldModel field, int variant)
    {
        var min = ParseMonth(field.Constraint("min"));
        var max = ParseMonth(field.Constraint("max"));
        var value = (min, max) switch
        {
            ({ } a, { } b) => a.AddMonths(MonthsBetween(a, b) / (variant == 0 ? 2 : 3)),
            ({ } a, null) => a.AddMonths(6 + variant),
            (null, { } b) => b.AddMonths(-6 - variant),
            _ => new DateOnly(2027, 6, 1).AddMonths(variant)
        };
        return Synthesis.Of(value.ToString("yyyy-MM", Invariant));
    }

    private static readonly System.Text.RegularExpressions.Regex DateOrder = new(
        @"(?<![A-Za-z])(dd|mm|yyyy)([/.\-])(dd|mm|yyyy)\2(dd|mm|yyyy)(?![A-Za-z])",
        System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.CultureInvariant);

    /// <summary>
    /// The order a text field says its date is written in (<c>dd/MM/yyyy</c>, <c>MM/dd/yyyy</c>,
    /// <c>yyyy-MM-dd</c>...), read from what the screen tells a person: the placeholder, the label,
    /// the hint. Null when it says nothing, because 03/04 means a different day in each order
    /// and guessing would decide the verdict.
    /// </summary>
    public static string? TextDateFormat(FormFieldModel field)
    {
        if (field.ControlType != "text") return null;
        foreach (var text in new[] { field.Placeholder, field.Label, field.DescribedByText, field.AccessibleName })
        {
            if (string.IsNullOrEmpty(text)) continue;
            var m = DateOrder.Match(text);
            if (!m.Success) continue;
            var parts = new[] { m.Groups[1].Value, m.Groups[3].Value, m.Groups[4].Value }.Select(x => x.ToLowerInvariant()).ToArray();
            if (parts.Distinct().Count() != 3) continue;
            var sep = m.Groups[2].Value;
            return string.Join(sep, parts.Select(x => x switch { "dd" => "dd", "mm" => "MM", _ => "yyyy" }));
        }
        return null;
    }

    public static DateOnly? ParseDate(string? text)
        => DateOnly.TryParseExact(text, "yyyy-MM-dd", Invariant, DateTimeStyles.None, out var d) ? d : null;

    public static DateOnly? ParseMonth(string? text)
        => DateOnly.TryParseExact(text + "-01", "yyyy-MM-dd", Invariant, DateTimeStyles.None, out var d) ? d : null;

    public static int MonthsBetween(DateOnly a, DateOnly b) => (b.Year - a.Year) * 12 + b.Month - a.Month;

    // ---- Uploads ---------------------------------------------------------------

    /// <summary>A small file of a type the field accepts, or the reason there is none.</summary>
    public static Synthesis ValidUpload(FormFieldModel field)
    {
        var extension = AcceptedExtensions(field).FirstOrDefault() ?? "txt";
        return Synthesis.Of(Contracts.UploadFixture.For(extension, 2048));
    }

    private static readonly System.Text.RegularExpressions.Regex SizeLimit = new(
        @"(?:up\s+to|max(?:imum)?(?:\s+(?:file\s+)?size)?(?:\s+(?:is|of))?|no\s+(?:larger|bigger|more)\s+than|not\s+(?:larger|bigger|more)\s+than|limit(?:ed)?\s+to|≤)\s*:?\s*(\d+(?:\.\d+)?)\s*(KB|MB|GB|K|M)\b",
        System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.CultureInvariant);

    /// <summary>A file size limit an upload states to a person, with the two byte counts a
    /// test can rely on whichever way the application counts: <paramref name="Under"/> is
    /// below the limit read in thousands, and <paramref name="Over"/> is above it read in 1024s.</summary>
    public sealed record UploadLimit(string Stated, long Under, long Over);

    /// <summary>
    /// The largest file an upload says it takes ("up to 1 MB", "maximum size 5MB", "no larger
    /// than 500 KB"), read from its label, hint and placeholder. Null when it states none,
    /// because a limit nobody declared cannot be tested without inventing one.
    /// "1 MB" means 1,000,000 bytes to some servers and 1,048,576 to others, so a file meant to
    /// be accepted stays under the smaller reading, and one meant to be refused goes over the
    /// larger with room to spare.
    /// </summary>
    public static UploadLimit? DeclaredUploadLimit(FormFieldModel field)
    {
        if (field.ControlType != "file") return null;
        foreach (var text in new[] { field.DescribedByText, field.Label, field.Placeholder, field.AccessibleName })
        {
            if (string.IsNullOrEmpty(text)) continue;
            var m = SizeLimit.Match(text);
            if (!m.Success) continue;
            var amount = decimal.Parse(m.Groups[1].Value, System.Globalization.CultureInfo.InvariantCulture);
            var power = char.ToUpperInvariant(m.Groups[2].Value[0]) switch { 'K' => 1, 'M' => 2, _ => 3 };
            var under = (long)(amount * (decimal)Math.Pow(1000, power)) - 1024;
            var over = (long)Math.Ceiling(amount * (decimal)Math.Pow(1024, power) * 1.05m);
            if (under <= 0) continue;
            return new UploadLimit(m.Value.Trim(), under, over);
        }
        return null;
    }

    public static IReadOnlyList<string> AcceptedExtensions(FormFieldModel field)
    {
        var accept = field.Constraint("accept");
        if (string.IsNullOrWhiteSpace(accept)) return Array.Empty<string>();
        var result = new List<string>();
        foreach (var part in accept.Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries))
        {
            if (part.StartsWith('.')) result.Add(part[1..].ToLowerInvariant());
            else if (part.StartsWith("image/")) result.Add(part == "image/*" ? "png" : part[6..].Replace("jpeg", "jpg"));
            else if (part == "application/pdf") result.Add("pdf");
            else if (part is "text/plain" or "text/*") result.Add("txt");
            else if (part == "text/csv") result.Add("csv");
        }
        return result.Where(e => Regex.IsMatch(e, "^[a-z0-9]{1,8}$")).Distinct().ToList();
    }
}

/// <summary>Generates a string from the simple regular expressions HTML patterns are
/// usually written in: character classes, escapes, literals and quantifiers. Alternation,
/// groups and look-arounds are refused rather than half-supported, and every result is
/// checked against the real pattern before it is used.</summary>
public static class PatternGenerator
{
    private sealed record Atom(char[] Choices, int MinCount, int MaxCount);

    public static string? Generate(string pattern, int? minLength, int? maxLength, int variant)
    {
        var atoms = Parse(pattern);
        if (atoms is null || atoms.Count == 0) return null;

        var counts = atoms.Select(a => a.MinCount).ToArray();
        var length = counts.Sum();
        var target = Math.Max(length, minLength ?? 0);
        if (variant > 0 && maxLength is null) target = Math.Max(target, length + 3);

        // Grow the atoms that may grow, first to last, until the target length is reached.
        for (var i = 0; i < atoms.Count && length < target; i++)
        {
            var room = Math.Min(atoms[i].MaxCount, 64) - counts[i];
            var add = Math.Min(room, target - length);
            if (add <= 0) continue;
            counts[i] += add;
            length += add;
        }
        if (maxLength is not null && length > maxLength) return null;
        if (length == 0) return null;

        var builder = new StringBuilder();
        for (var i = 0; i < atoms.Count; i++)
        {
            var choices = atoms[i].Choices;
            for (var n = 0; n < counts[i]; n++)
            {
                builder.Append(choices[(variant + n) % Math.Min(choices.Length, 3)]);
            }
        }
        var result = builder.ToString();
        return ValueSynthesizer.MatchesPattern(pattern, result) ? result : null;
    }

    private static List<Atom>? Parse(string pattern)
    {
        var atoms = new List<Atom>();
        var i = 0;
        if (pattern.StartsWith('^')) i++;
        while (i < pattern.Length)
        {
            var c = pattern[i];
            if (c is '(' or ')' or '|') return null;
            if (c == '$' && i == pattern.Length - 1) break;

            char[]? choices;
            if (c == '[')
            {
                var end = pattern.IndexOf(']', i + 2);
                if (end < 0) return null;
                choices = ParseClass(pattern[(i + 1)..end]);
                i = end + 1;
            }
            else if (c == '\\' && i + 1 < pattern.Length)
            {
                choices = Escape(pattern[i + 1]);
                i += 2;
            }
            else if (c == '.')
            {
                choices = "abc".ToCharArray();
                i++;
            }
            else if (c is '*' or '+' or '?' or '{')
            {
                return null;
            }
            else
            {
                choices = new[] { c };
                i++;
            }
            if (choices is null || choices.Length == 0) return null;

            var (min, max, consumed) = Quantifier(pattern, i);
            if (consumed < 0) return null;
            i += consumed;
            atoms.Add(new Atom(choices, min, max));
        }
        return atoms;
    }

    private static (int Min, int Max, int Consumed) Quantifier(string pattern, int i)
    {
        if (i >= pattern.Length) return (1, 1, 0);
        switch (pattern[i])
        {
            case '*': return (0, 64, 1);
            case '+': return (1, 64, 1);
            case '?': return (0, 1, 1);
            case '{':
                var end = pattern.IndexOf('}', i);
                if (end < 0) return (0, 0, -1);
                var body = pattern[(i + 1)..end].Split(',');
                if (!int.TryParse(body[0], out var min)) return (0, 0, -1);
                var max = body.Length == 1 ? min : string.IsNullOrEmpty(body[1]) ? 64 : int.TryParse(body[1], out var m) ? m : -1;
                if (max < min) return (0, 0, -1);
                return (min, max, end - i + 1);
            default: return (1, 1, 0);
        }
    }

    private static char[]? Escape(char c) => c switch
    {
        'd' => "0123456789".ToCharArray(),
        'w' => "abcXYZ019_".ToCharArray(),
        's' => new[] { ' ' },
        'D' or 'W' or 'S' or 'b' or 'B' => null,
        _ => new[] { c }
    };

    private static char[]? ParseClass(string body)
    {
        var negate = body.StartsWith('^');
        if (negate) body = body[1..];
        var set = new List<char>();
        for (var i = 0; i < body.Length; i++)
        {
            var c = body[i];
            if (c == '\\' && i + 1 < body.Length)
            {
                var escaped = Escape(body[i + 1]);
                if (escaped is null) return null;
                set.AddRange(escaped);
                i++;
                continue;
            }
            if (i + 2 < body.Length && body[i + 1] == '-')
            {
                var to = body[i + 2];
                if (to < c) return null;
                // Prefer letters and digits from the start of the range: they are what a
                // human would type, and they are not special anywhere downstream.
                for (var ch = c; ch <= to && set.Count < 200; ch++) set.Add(ch);
                i += 2;
                continue;
            }
            set.Add(c);
        }
        if (!negate) return set.Distinct().ToArray();
        var allowed = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".Where(ch => !set.Contains(ch)).ToArray();
        return allowed.Length == 0 ? null : allowed;
    }
}
