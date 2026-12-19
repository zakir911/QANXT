namespace QaNxt.Application.Forms;

/// <summary>
/// What the application's owner tells QA NXT before a run, in plain lines.
///
/// Discovery can see a form; it cannot know which of its buttons saves, what a valid national
/// id looks like in this market, what the screen says once a save worked, or which button
/// sends real money. Each of those cost a run of false bugs on a customer's application: a
/// switch pressed as if it were Save, "QA NXT test" typed into an id-number box, a valid
/// submission reported as refused because nothing recognisable appeared. A person who knows
/// the application answers all four in a minute, so the setup asks them.
///
/// The format is a line per fact, so it can be written in a text box and read in a review:
/// <code>
/// save with: Save Changes
/// saved when: Settings saved
/// value for Aadhaar number: 234123412346
/// never press: Delete account
/// </code>
/// Lines starting with # are notes. A line that is not one of these is reported back rather
/// than ignored, because a fact the owner believes they gave and the engine silently dropped
/// is worse than one they never gave.
/// </summary>
public sealed record ApplicationKnowledge(
    IReadOnlyList<string> SaveLabels,
    IReadOnlyList<string> SavedWhen,
    IReadOnlyDictionary<string, string> Values,
    IReadOnlyList<string> NeverPress,
    IReadOnlyList<string> Problems)
{
    public static readonly ApplicationKnowledge None = new(
        Array.Empty<string>(), Array.Empty<string>(),
        new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase), Array.Empty<string>(), Array.Empty<string>());

    public bool IsEmpty => SaveLabels.Count == 0 && SavedWhen.Count == 0 && Values.Count == 0 && NeverPress.Count == 0;

    public const string Template =
        "# What QA NXT should know about this application. One fact per line; lines starting with # are notes.\n"
        + "# The button that saves a form, when it is not obvious:\n"
        + "# save with: Save Changes\n"
        + "# Text the screen shows once a save has worked:\n"
        + "# saved when: Settings saved\n"
        + "# A valid value for a field, by its label as the screen shows it:\n"
        + "# value for Aadhaar number: 234123412346\n"
        + "# A button that must never be pressed, for example one that sends real money or deletes data:\n"
        + "# never press: Delete account\n";

    public static ApplicationKnowledge Parse(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return None;
        var save = new List<string>();
        var saved = new List<string>();
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var never = new List<string>();
        var problems = new List<string>();

        var number = 0;
        foreach (var raw in text.Split('\n'))
        {
            number++;
            var line = raw.Trim();
            if (line.Length == 0 || line.StartsWith('#')) continue;

            if (After(line, "save with:") is { } label) save.Add(label);
            else if (After(line, "saved when:") is { } signal) saved.Add(signal);
            else if (After(line, "never press:") is { } forbidden) never.Add(forbidden);
            else if (After(line, "value for ") is { } pair)
            {
                // The field's label can itself contain a colon only rarely; the value can (a
                // time, a URL), so the first colon separates them.
                var colon = pair.IndexOf(':');
                var field = colon < 0 ? string.Empty : pair[..colon].Trim();
                var value = colon < 0 ? string.Empty : pair[(colon + 1)..].Trim();
                if (field.Length == 0 || value.Length == 0)
                    problems.Add($"Line {number}: \"{line}\" needs a field and a value, as in \"value for Aadhaar number: 234123412346\".");
                else values[field] = value;
            }
            else problems.Add($"Line {number}: \"{line}\" is not something QA NXT understands. "
                + "Lines start with \"save with:\", \"saved when:\", \"value for <field>:\" or \"never press:\".");
        }
        foreach (var empty in save.Concat(saved).Concat(never).Where(v => v.Length == 0).Take(1))
            problems.Add("A line names nothing after its colon.");

        return new ApplicationKnowledge(
            save.Where(v => v.Length > 0).ToList(), saved.Where(v => v.Length > 0).ToList(), values,
            never.Where(v => v.Length > 0).ToList(), problems);
    }

    private static string? After(string line, string prefix)
        => line.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) ? line[prefix.Length..].Trim() : null;

    /// <summary>Whether a button is one the owner said must never be pressed. Compared by the
    /// whole label, ignoring case and surrounding space, so "Delete" does not forbid "Delete
    /// filter" by accident.</summary>
    public bool Forbids(string? label)
        => label is not null && NeverPress.Any(n => string.Equals(n.Trim(), label.Trim(), StringComparison.OrdinalIgnoreCase));

    /// <summary>The owner's value for a field, looked up by what a person reads beside it and
    /// by the names the form gives it.</summary>
    public string? ValueFor(FormFieldModel field)
    {
        foreach (var name in new[] { field.Label, field.AccessibleName, field.Placeholder, field.Name, field.ElementId, field.Key })
            if (!string.IsNullOrWhiteSpace(name) && Values.TryGetValue(name.Trim().TrimEnd('*', ':').Trim(), out var value))
                return value;
        return null;
    }
}
