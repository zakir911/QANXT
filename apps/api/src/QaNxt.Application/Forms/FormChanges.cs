using System.Text.RegularExpressions;

namespace QaNxt.Application.Forms;

/// <summary>SAN-011: what changed in a form between two discoveries. These are the facts a person
/// confirms after a release that was meant to add a field or change a default: a field that
/// appeared or went, a default value or checked state that changed, a field that became required
/// or stopped being required.
///
/// Two kinds of default are left out, because they change on every load without anyone changing
/// the application: a hidden field's value (anti-forgery tokens, generated references) and a date
/// default that moved to another date (today's date).</summary>
public static partial class FormChanges
{
    public const string Origin = "form-change";

    public static IReadOnlyList<string> Between(DiscoveredFormModel previous, DiscoveredFormModel current)
    {
        var changes = new List<string>();
        var before = previous.Fields.GroupBy(f => f.Key, StringComparer.Ordinal).ToDictionary(g => g.Key, g => g.First(), StringComparer.Ordinal);
        var after = current.Fields.GroupBy(f => f.Key, StringComparer.Ordinal).ToDictionary(g => g.Key, g => g.First(), StringComparer.Ordinal);

        foreach (var field in current.Fields.Where(f => !before.ContainsKey(f.Key)).DistinctBy(f => f.Key))
        {
            var detail = new List<string>();
            if (!Hidden(field) && !string.IsNullOrEmpty(field.DefaultValue)) detail.Add($"default \"{field.DefaultValue}\"");
            if (field.Checked) detail.Add("checked by default");
            if (field.Required) detail.Add("required");
            changes.Add($"New field {Name(field)}{(detail.Count > 0 ? $" ({string.Join(", ", detail)})" : string.Empty)}.");
        }
        foreach (var field in previous.Fields.Where(f => !after.ContainsKey(f.Key)).DistinctBy(f => f.Key))
            changes.Add($"Field {Name(field)} is no longer on the form.");

        foreach (var (key, now) in after)
        {
            if (!before.TryGetValue(key, out var was)) continue;
            if (!Hidden(now) && !Hidden(was) && !string.Equals(was.DefaultValue ?? "", now.DefaultValue ?? "", StringComparison.Ordinal)
                && !(IsDate(was.DefaultValue) && IsDate(now.DefaultValue)))
                changes.Add($"Field {Name(now)}: default changed from {Show(was.DefaultValue)} to {Show(now.DefaultValue)}.");
            if (was.Checked != now.Checked)
                changes.Add($"Field {Name(now)} is {(now.Checked ? "now" : "no longer")} checked by default.");
            if (was.Required != now.Required)
                changes.Add($"Field {Name(now)} is {(now.Required ? "now" : "no longer")} required.");
        }
        return changes;
    }

    private static bool Hidden(FormFieldModel field)
        => string.Equals(field.HtmlType, "hidden", StringComparison.OrdinalIgnoreCase) || string.Equals(field.ControlType, "hidden", StringComparison.OrdinalIgnoreCase);

    private static bool IsDate(string? value) => value is not null && DateShape().IsMatch(value.Trim());

    private static string Name(FormFieldModel field)
        => (field.Label ?? field.AccessibleName) is { Length: > 0 } label ? $"\"{label.Trim()}\" ({field.Key})" : $"\"{field.Key}\"";

    private static string Show(string? value) => string.IsNullOrEmpty(value) ? "nothing" : $"\"{value}\"";

    [GeneratedRegex(@"^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?)?$|^\d{1,2}/\d{1,2}/\d{2,4}$")]
    private static partial Regex DateShape();
}
