using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using QaNxt.Application.Contracts;
using QaNxt.Domain.Applications;
using QaNxt.Domain.Enums;

namespace QaNxt.Application.Testing;

/// <summary>
/// API-018: what a list endpoint promises when it takes paging, sorting and filtering
/// parameters, asked only of the parameters discovery saw it being called with.
///
/// - Pages: page 1 and page 2 at a size of two hold at most two items each and do not start
///   with the same item. An overlap is the commonest paging defect (an offset off by one, a
///   page counted from zero on one side and one on the other).
/// - Out of range: a page size far beyond any sensible maximum, a size of zero, a negative size
///   and a page that is not a number are each answered cleanly, never with a server error.
/// - Sort: the field it was seen sorted by, both ways, each read back in that order.
/// - Filter: a parameter named after a field of the items, with the value it was seen with,
///   returns only items carrying that value.
///
/// Nothing is guessed: a parameter discovery did not see is not tried, and a sort whose
/// direction cannot be told from what was seen is named as such rather than assumed.
/// </summary>
public static class ApiListChecks
{
    public sealed record Check(string Name, string Objective, IReadOnlyList<ApiTestStepRequest> Steps);

    private static readonly string[] PageNames = { "page", "pagenumber", "page_number", "pageindex", "p" };
    private static readonly string[] SizeNames = { "limit", "per_page", "perpage", "pagesize", "page_size", "size", "count", "take", "max" };
    private static readonly string[] OffsetNames = { "offset", "skip", "start", "from" };
    private static readonly string[] SortNames = { "sort", "sortby", "sort_by", "orderby", "order_by", "ordering", "sortfield" };
    private static readonly string[] DirectionNames = { "order", "dir", "direction", "sortorder", "sort_order", "sortdir", "sort_dir" };
    private static readonly string[] ArrayNames = { "items", "data", "results", "records", "content", "rows", "entries", "list" };

    public static (IReadOnlyList<Check> Checks, IReadOnlyList<string> Notes) Plan(ApiEndpoint endpoint, bool inheritsSession)
    {
        var checks = new List<Check>();
        var notes = new List<string>();
        if (!endpoint.Method.Equals("GET", StringComparison.OrdinalIgnoreCase)) return (checks, notes);
        if (!Uri.TryCreate(endpoint.SampleUrl, UriKind.Absolute, out var sample) || string.IsNullOrEmpty(sample.Query)) return (checks, notes);
        var query = ParseQuery(sample.Query);
        if (query.Count == 0) return (checks, notes);

        var (arrayPath, item) = ListIn(endpoint.ResponseSampleJson);
        var label = $"GET {sample.AbsolutePath}";
        if (arrayPath is null)
        {
            notes.Add($"{label}: takes {string.Join(", ", query.Keys)}, but its response holds no list of records, so paging, sorting and filtering were not asked.");
            return (checks, notes);
        }

        var mode = endpoint.RequiresAuthentication && inheritsSession ? ApiAuthMode.InheritSession : ApiAuthMode.None;
        ApiRequestDescriptor Get(Dictionary<string, string> q, bool failOnError = true, Dictionary<string, string>? capture = null) => new()
        {
            Method = "GET", Path = sample.AbsolutePath, Query = q, Auth = new ApiAuthDescriptor { Mode = mode },
            FailOnErrorStatus = failOnError ? null : false, Capture = capture
        };
        string? Key(string[] names) => query.Keys.FirstOrDefault(k => names.Contains(k.ToLowerInvariant()));
        Dictionary<string, string> With(params (string Key, string Value)[] overrides)
        {
            var q = new Dictionary<string, string>(query, StringComparer.Ordinal);
            foreach (var (k, v) in overrides) q[k] = v;
            return q;
        }

        var page = Key(PageNames); var size = Key(SizeNames); var offset = Key(OffsetNames);
        var idField = item?.ContainsKey("id") == true ? "id" : item?.FirstOrDefault(p => p.Value is JsonValue).Key;
        var cleanly = new ApiAssertionRequest(AssertionType.ResponseStatusIn, "200-499", Description: "Answered cleanly, refused or accepted, never a server error");

        if (size is not null && (page is not null || offset is not null) && idField is not null)
        {
            var first = page is not null ? With((size, "2"), (page, FirstPage(query[page]))) : With((size, "2"), (offset!, "0"));
            var second = page is not null ? With((size, "2"), (page, (int.Parse(FirstPage(query[page])) + 1).ToString())) : With((size, "2"), (offset!, "2"));
            var firstItem = $"{Prefix(arrayPath)}[0].{idField}";
            checks.Add(new Check($"{label}: the second page does not repeat the first",
                $"Two pages of two read in turn: each holds at most two items, and the second does not start with the first page's first item.",
                new[]
                {
                    new ApiTestStepRequest($"Read the first page of two", Get(first, capture: new() { ["firstOnPageOne"] = firstItem }),
                        new[] { new ApiAssertionRequest(AssertionType.HttpStatusEquals, "200"),
                            new ApiAssertionRequest(AssertionType.ResponseJsonArrayAtMost, "2", arrayPath, Description: "A page of two holds at most two items") }),
                    new ApiTestStepRequest($"Read the second page of two", Get(second),
                        new[] { new ApiAssertionRequest(AssertionType.HttpStatusEquals, "200"),
                            new ApiAssertionRequest(AssertionType.ResponseJsonArrayAtMost, "2", arrayPath, Description: "A page of two holds at most two items"),
                            new ApiAssertionRequest(AssertionType.ResponseJsonPathEquals, "${data:firstOnPageOne}", firstItem, Negate: true,
                                Description: "The second page does not start where the first did") })
                }));
        }
        if (size is not null)
        {
            var steps = new List<ApiTestStepRequest>
            {
                new($"Ask for {size}=100000", Get(With((size, "100000")), failOnError: false), new[] { cleanly }),
                new($"Ask for {size}=0", Get(With((size, "0")), failOnError: false), new[] { cleanly }),
                new($"Ask for {size}=-1", Get(With((size, "-1")), failOnError: false), new[] { cleanly })
            };
            if (page is not null) steps.Add(new($"Ask for {page}=abc", Get(With((page, "abc")), failOnError: false), new[] { cleanly }));
            checks.Add(new Check($"{label}: page sizes and pages out of range are answered cleanly",
                "A size far beyond any maximum, a size of zero, a negative size and a page that is not a number are each refused or "
                + "accepted cleanly. Which is the application's decision; a server error is not.", steps));
        }
        else if (page is not null) notes.Add($"{label}: takes {page} but no page size was seen, so whether pages overlap was not asked.");

        var sort = Key(SortNames);
        if (sort is not null)
        {
            var seen = query[sort];
            var field = seen.TrimStart('-', '+');
            var direction = Key(DirectionNames);
            var extra = size is not null ? new[] { (size, "20") } : Array.Empty<(string, string)>();
            if (item is null || readable(item, field) is false)
                notes.Add($"{label}: sorted by \"{field}\", which the items discovery saw do not carry, so the order could not be read back.");
            else if (direction is not null || seen.StartsWith('-'))
            {
                Dictionary<string, string> Sorted(bool asc) => direction is not null
                    ? With(extra.Append((sort, field)).Append((direction, asc ? "asc" : "desc")).ToArray())
                    : With(extra.Append((sort, asc ? field : "-" + field)).ToArray());
                checks.Add(new Check($"{label}: sorting by {field} orders the items both ways",
                    $"Sorted by {field} ascending, then descending, and each read back in that order.",
                    new[]
                    {
                        new ApiTestStepRequest($"Sort by {field} ascending", Get(Sorted(true)),
                            new[] { new ApiAssertionRequest(AssertionType.ResponseJsonArrayOrdered, $"{field} asc", arrayPath) }),
                        new ApiTestStepRequest($"Sort by {field} descending", Get(Sorted(false)),
                            new[] { new ApiAssertionRequest(AssertionType.ResponseJsonArrayOrdered, $"{field} desc", arrayPath) })
                    }));
            }
            else notes.Add($"{label}: sorted by \"{seen}\" with no direction parameter and no '-' prefix seen, so which way it sorts could not be told.");
        }

        if (item is not null)
        {
            foreach (var (key, value) in query)
            {
                var lower = key.ToLowerInvariant();
                if (PageNames.Concat(SizeNames).Concat(OffsetNames).Concat(SortNames).Concat(DirectionNames).Contains(lower)) continue;
                if (string.IsNullOrWhiteSpace(value) || !item.ContainsKey(key) || item[key] is not JsonValue) continue;
                var filtered = new Dictionary<string, string> { [key] = value };
                if (size is not null) filtered[size] = "20";
                checks.Add(new Check($"{label}: filtering by {key} returns only matching items",
                    $"Filtered by {key}={value}, every item returned carries {key}={value}.",
                    new[] { new ApiTestStepRequest($"Filter by {key}={value}", Get(filtered),
                        new[] { new ApiAssertionRequest(AssertionType.HttpStatusEquals, "200"),
                            new ApiAssertionRequest(AssertionType.ResponseJsonArrayAllEqual, $"{key}={value}", arrayPath) }) }));
            }
        }
        return (checks, notes);

        static bool readable(JsonObject o, string field) => o.ContainsKey(field);
    }

    /// <summary>The page a list starts at, as the application counts: an observed 0 means pages count from zero.</summary>
    private static string FirstPage(string observed) => observed == "0" ? "0" : "1";

    private static string Prefix(string arrayPath) => arrayPath == "$" ? "$" : arrayPath;

    public static (string? Path, JsonObject? Item) ListIn(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return (null, null);
        JsonNode? node;
        try { node = JsonNode.Parse(json); } catch (System.Text.Json.JsonException) { return (null, null); }
        if (node is JsonArray root) return root.Count > 0 && root[0] is JsonObject r ? ("$", r) : root.Count == 0 ? ("$", null) : (null, null);
        if (node is not JsonObject obj) return (null, null);
        foreach (var name in ArrayNames.Concat(obj.Select(p => p.Key)))
        {
            var key = obj.Select(p => p.Key).FirstOrDefault(k => k.Equals(name, StringComparison.OrdinalIgnoreCase));
            if (key is not null && obj[key] is JsonArray array && (array.Count == 0 || array[0] is JsonObject))
                return (key, array.Count > 0 ? (JsonObject)array[0]! : null);
        }
        return (null, null);
    }

    private static Dictionary<string, string> ParseQuery(string query)
    {
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var pair in query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var eq = pair.IndexOf('=');
            var key = Uri.UnescapeDataString(eq < 0 ? pair : pair[..eq]);
            if (key.Length == 0 || result.ContainsKey(key)) continue;
            result[key] = eq < 0 ? string.Empty : Uri.UnescapeDataString(pair[(eq + 1)..].Replace('+', ' '));
        }
        return result;
    }
}
