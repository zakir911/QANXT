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
/// api: GET /api/customers/{id}/payees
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

    /// <summary>
    /// API addresses the owner declares, which discovery cannot reach because no screen calls
    /// them. On the demo bank, `/api/customers/{id}/payees` serves any customer's saved payees to
    /// any signed-in caller, and nothing in the interface requests it: it was on no surface, so
    /// the object-level check that finds exactly that was never asked of it. A person who knows
    /// the API names it in a line.
    /// </summary>
    public IReadOnlyList<DeclaredApi> Apis { get; init; } = Array.Empty<DeclaredApi>();

    /// <summary>Approval steps the owner declared, each with the request that raises the record
    /// it approves: <c>approval: POST /api/refunds/{id}/approve after POST /api/refunds</c>. The
    /// maker-checker check needs both halves, and neither is something a crawl may press.</summary>
    public IReadOnlyList<DeclaredApproval> Approvals { get; init; } = Array.Empty<DeclaredApproval>();

    /// <summary>NEG-021: the check-digit scheme a field holds, by its label, as the owner states it:
    /// <c>format for VAT number: gb-vat</c>.</summary>
    public IReadOnlyDictionary<string, DomainKnowledge.CheckDigitScheme> Formats { get; init; } = new Dictionary<string, DomainKnowledge.CheckDigitScheme>();

    /// <summary>The scheme the owner stated for a field, looked up the way <see cref="ValueFor"/> is.</summary>
    public DomainKnowledge.CheckDigitScheme? FormatFor(FormFieldModel field)
    {
        foreach (var name in new[] { field.Label, field.AccessibleName, field.Placeholder, field.Name, field.ElementId, field.Key })
            if (!string.IsNullOrWhiteSpace(name) && Formats.TryGetValue(name.Trim().TrimEnd('*', ':').Trim(), out var scheme))
                return scheme;
        return null;
    }

    public bool IsEmpty => Formats.Count == 0 && SaveLabels.Count == 0 && SavedWhen.Count == 0 && Values.Count == 0 && NeverPress.Count == 0 && Approvals.Count == 0
        && Apis.Count == 0;

    public const string Template =
        "# What QA NXT should know about this application. One fact per line; lines starting with # are notes.\n"
        + "# The button that saves a form, when it is not obvious:\n"
        + "# save with: Save Changes\n"
        + "# Text the screen shows once a save has worked:\n"
        + "# saved when: Settings saved\n"
        + "# A valid value for a field, by its label as the screen shows it:\n"
        + "# value for Aadhaar number: 234123412346\n"
        + "# A number with a check digit, so a mistyped one is tried (card, iban, container, awb, gtin, gb-vat):\n"
        + "# format for VAT number: gb-vat\n"
        + "# A button that must never be pressed, for example one that sends real money or deletes data:\n"
        + "# never press: Delete account\n"
        + "# An API address no screen calls, so the security scan tests it too ({id} marks the record's reference):\n"
        + "# api: GET /api/customers/{id}/payees\n"
        + "# An approval step, and the request that raises what it approves (one account must not do both):\n"
        + "# approval: POST /api/refunds/{id}/approve after POST /api/refunds {\"amount\": \"10.00\"}\n";

    public static ApplicationKnowledge Parse(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return None;
        var save = new List<string>();
        var saved = new List<string>();
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var never = new List<string>();
        var apis = new List<DeclaredApi>();
        var approvals = new List<DeclaredApproval>();
        var problems = new List<string>();
        var formats = new Dictionary<string, DomainKnowledge.CheckDigitScheme>(StringComparer.OrdinalIgnoreCase);

        var number = 0;
        foreach (var raw in text.Split('\n'))
        {
            number++;
            var line = raw.Trim();
            if (line.Length == 0 || line.StartsWith('#')) continue;

            if (After(line, "save with:") is { } label) save.Add(label);
            else if (After(line, "saved when:") is { } signal) saved.Add(signal);
            else if (After(line, "never press:") is { } forbidden) never.Add(forbidden);
            else if (After(line, "api:") is { } declared)
            {
                if (DeclaredApi.ParseWithBody(declared) is { } api)
                {
                    if (!apis.Any(a => a.Method == api.Method && a.Path == api.Path)) apis.Add(api);
                }
                else problems.Add($"Line {number}: \"{line}\" needs a method and a path on this application, "
                    + "with at most one {placeholder} for a record's reference, as in \"api: GET /api/customers/{id}/payees\". "
                    + "A POST, PUT or PATCH may be followed by the JSON object a correct request sends.");
            }
            else if (After(line, "approval:") is { } approval)
            {
                if (DeclaredApproval.Parse(approval) is { } step) { if (!approvals.Contains(step)) approvals.Add(step); }
                else problems.Add($"Line {number}: \"{line}\" needs the approval request, the word after, and the request "
                    + "that raises the record, as in \"approval: POST /api/refunds/{id}/approve after POST /api/refunds\". "
                    + "The approval's path carries {id} where the record's reference goes.");
            }
            else if (After(line, "format for ") is { } stated)
            {
                var colon = stated.LastIndexOf(':');
                var field = colon < 0 ? string.Empty : stated[..colon].Trim();
                var name = colon < 0 ? string.Empty : stated[(colon + 1)..].Trim();
                if (field.Length > 0 && DomainKnowledge.SchemesByName.TryGetValue(name, out var scheme)) formats[field] = scheme;
                else problems.Add($"Line {number}: \"{line}\" needs a field and one of the formats QA NXT can check: "
                    + $"{string.Join(", ", DomainKnowledge.SchemesByName.Keys.Order())}, as in \"format for VAT number: gb-vat\".");
            }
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
                + "Lines start with \"save with:\", \"saved when:\", \"value for <field>:\", \"format for <field>:\", \"never press:\", \"api:\" or \"approval:\".");
        }
        foreach (var empty in save.Concat(saved).Concat(never).Where(v => v.Length == 0).Take(1))
            problems.Add("A line names nothing after its colon.");

        return new ApplicationKnowledge(
            save.Where(v => v.Length > 0).ToList(), saved.Where(v => v.Length > 0).ToList(), values,
            never.Where(v => v.Length > 0).ToList(), problems) { Apis = apis, Approvals = approvals, Formats = formats };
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

/// <summary>An API address the owner declared: a method and a path on the application's own
/// host. A placeholder, whatever it is called, is written as {id}, which is what the security
/// engine substitutes a declared reference into.</summary>
public sealed record DeclaredApi(string Method, string Path, string? BodyJson = null)
{
    /// <summary>NEG-033: an API line may carry the JSON body a correct request sends, after its
    /// path: <c>api: POST /api/transfers {"amount": "10.00", "payeeId": "pay-1"}</c>. Without one
    /// the checks that send a wrong type or an extra field have no field to send it in, and a
    /// declared write could only be asked who may call it.</summary>
    public static DeclaredApi? ParseWithBody(string text)
    {
        var trimmed = text.Trim();
        var brace = trimmed.IndexOf('{');
        // A body starts at a brace after a space; a brace inside the path is a placeholder.
        while (brace > 0 && !char.IsWhiteSpace(trimmed[brace - 1])) brace = trimmed.IndexOf('{', brace + 1);
        if (brace <= 0) return Parse(trimmed);
        var body = trimmed[brace..].Trim();
        try
        {
            using var parsed = System.Text.Json.JsonDocument.Parse(body);
            if (parsed.RootElement.ValueKind != System.Text.Json.JsonValueKind.Object || !parsed.RootElement.EnumerateObject().Any()) return null;
        }
        catch (System.Text.Json.JsonException) { return null; }
        var api = Parse(trimmed[..brace]);
        // A GET or DELETE carries no body a server reads.
        return api is null || api.Method is "GET" or "DELETE" ? null : api with { BodyJson = body };
    }

    private static readonly HashSet<string> Methods = new(StringComparer.OrdinalIgnoreCase)
        { "GET", "POST", "PUT", "PATCH", "DELETE" };

    public static DeclaredApi? Parse(string text)
    {
        var parts = text.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length != 2 || !Methods.Contains(parts[0])) return null;
        var path = parts[1];
        // A path on this application, never another host: the scan's scope is the application.
        if (!path.StartsWith('/') || path.StartsWith("//")) return null;
        var placeholders = System.Text.RegularExpressions.Regex.Matches(path, @"\{[^{}/]*\}").Count;
        if (placeholders > 1 || path.Count(c => c == '{') != placeholders) return null;
        return new DeclaredApi(parts[0].ToUpperInvariant(),
            System.Text.RegularExpressions.Regex.Replace(path, @"\{[^{}/]*\}", "{id}"));
    }
}

/// <summary>An approval step the owner declared: the request that approves a record, whose path
/// carries {id}, and the request that raises one. Both are POSTs on the application's own host,
/// because both change state and a GET that did would be its own defect.</summary>
public sealed record DeclaredApproval(string ApprovePath, string RaisePath, string? RaiseBodyJson = null)
{
    public static DeclaredApproval? Parse(string text)
    {
        var halves = System.Text.RegularExpressions.Regex.Split(text, @"\s+after\s+",
            System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        if (halves.Length != 2) return null;
        var approve = DeclaredApi.Parse(halves[0]);
        // The raise may carry the JSON body to send, after its path: a create endpoint refuses an
        // empty body, and a refusal for that reason says nothing about who may approve.
        var raiseText = halves[1].Trim();
        string? bodyJson = null;
        var brace = raiseText.IndexOf('{');
        if (brace > 0 && char.IsWhiteSpace(raiseText[brace - 1]))
        {
            bodyJson = raiseText[brace..].Trim();
            try
            {
                using var parsed = System.Text.Json.JsonDocument.Parse(bodyJson);
                if (parsed.RootElement.ValueKind != System.Text.Json.JsonValueKind.Object) return null;
            }
            catch (System.Text.Json.JsonException) { return null; }
            raiseText = raiseText[..brace].Trim();
        }
        var raise = DeclaredApi.Parse(raiseText);
        if (approve is null || raise is null || approve.Method != "POST" || raise.Method != "POST") return null;
        if (!approve.Path.Contains("{id}") || raise.Path.Contains('{')) return null;
        return new DeclaredApproval(approve.Path, raise.Path, bodyJson);
    }
}
