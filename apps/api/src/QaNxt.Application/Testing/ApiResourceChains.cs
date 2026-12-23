using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using QaNxt.Application.Contracts;
using QaNxt.Domain.Applications;
using QaNxt.Domain.Enums;

namespace QaNxt.Application.Testing;

/// <summary>
/// API-021: a resource taken through its life in one test. Create it, read it back, change it,
/// read the change back, delete it, and ask for it again.
///
/// Each call on its own answering 2xx says little: a create that answers 201 and stores
/// nothing, an update that answers 200 and changes nothing, and a delete that answers 204 and
/// leaves the record readable all pass every single-call test. Only the chain asks whether the
/// answers were true. The record is marked with a value made for the run
/// (<c>${unique:chain}</c>), so what is read back is known to be this test's record and nobody
/// else's.
///
/// Joined only where discovery saw the pieces: a POST to a collection (<c>/api/payees</c>), a
/// GET on one of its items (<c>/api/payees/{id}</c>), an identifier in the create response to
/// carry from one to the other, and a free-text field in the body to mark. Anything missing is
/// said, not guessed: the chain is not written, and the note says which piece was not seen.
/// Generated only when the caller allowed changes, because it writes.
/// </summary>
public static class ApiResourceChains
{
    public sealed record Chain(string Name, string Objective, IReadOnlyList<ApiTestStepRequest> Steps);

    private static readonly Regex Secret = new(@"pass(word)?|secret|token|pin$|cvv|cvc|otp", RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static readonly Regex FreeText = new(@"^(name|title|description|note|notes|label|comment|comments|reference|nickname|summary|subject|memo|remarks?|display_?name|full_?name)$",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    public static (IReadOnlyList<Chain> Chains, IReadOnlyList<string> Notes) Plan(IReadOnlyList<ApiEndpoint> endpoints, bool inheritsSession)
    {
        var chains = new List<Chain>();
        var notes = new List<string>();
        foreach (var create in endpoints.Where(e => e.Method.Equals("POST", StringComparison.OrdinalIgnoreCase)))
        {
            if (ApiTestService.HasPathPlaceholder(create.UrlTemplate))
            {
                // A collection under a parent (/api/accounts/{id}/payees) needs the parent's
                // identifier first, which is a longer chain than one resource's life.
                if (endpoints.Any(e => e.Method.Equals("GET", StringComparison.OrdinalIgnoreCase)
                        && Regex.IsMatch(PathOnly(e.UrlTemplate), "^" + Regex.Escape(PathOnly(create.UrlTemplate).TrimEnd('/')) + @"/\{[^/}]+\}$", RegexOptions.IgnoreCase)))
                    notes.Add($"POST {PathOnly(create.UrlTemplate)}: no chain, because it creates under a parent record whose identifier the chain would have to find first.");
                continue;
            }
            var collection = PathOnly(create.UrlTemplate).TrimEnd('/');
            var itemPattern = new Regex("^" + Regex.Escape(collection) + @"/\{[^/}]+\}$", RegexOptions.IgnoreCase);
            var items = endpoints.Where(e => itemPattern.IsMatch(PathOnly(e.UrlTemplate))).ToList();
            var read = items.FirstOrDefault(e => e.Method.Equals("GET", StringComparison.OrdinalIgnoreCase));
            var label = $"POST {collection}";
            if (read is null) { notes.Add($"{label}: no chain, because no GET {collection}/{{id}} was seen to read the record back."); continue; }

            var body = ParseObject(create.RequestSampleJson);
            if (body is null) { notes.Add($"{label}: no chain, because discovery saw no JSON body for the create."); continue; }
            var marker = body.Where(p => FreeText.IsMatch(p.Key) && p.Value is JsonValue v && v.TryGetValue<string>(out _)).Select(p => p.Key).FirstOrDefault();
            if (marker is null) { notes.Add($"{label}: no chain, because the body has no free-text field (name, title, description, note and the like) to mark the record with."); continue; }

            var idPath = IdPath(ParseObject(create.ResponseSampleJson));
            if (idPath is null) { notes.Add($"{label}: no chain, because the create response discovery saw carries no identifier to read the record back by."); continue; }

            var readPath = FieldPath(ParseObject(read.ResponseSampleJson), marker);
            var mode = (create.RequiresAuthentication || read.RequiresAuthentication) && inheritsSession ? ApiAuthMode.InheritSession : ApiAuthMode.None;
            var itemPath = collection + "/${data:chainId}";
            ApiRequestDescriptor Request(string method, string path, string? json, bool failOnError = true) => new()
            {
                Method = method, Path = path, Body = json, ContentType = json is null ? null : "application/json",
                Auth = new ApiAuthDescriptor { Mode = mode }, FailOnErrorStatus = failOnError ? null : false,
                Capture = method == "POST" ? new Dictionary<string, string> { ["chainId"] = idPath } : null
            };
            ApiAssertionRequest Holds(string value, string what) => readPath is not null
                ? new(AssertionType.ResponseJsonPathEquals, value, readPath, Description: $"\"{readPath}\" reads back as {what}")
                : new(AssertionType.ResponseBodyContains, value, Description: $"The record read back carries {what}");

            var created = (JsonObject)body.DeepClone();
            created[marker] = "${unique:chain}";
            // API-004: every other plain field the record was created with is read back as sent,
            // where the read shows that field at all. A secret is never expected back.
            var readSample = ParseObject(read.ResponseSampleJson);
            var readBack = body.Where(p => p.Key != marker && p.Value is JsonValue && !Secret.IsMatch(p.Key))
                .Select(p => (Path: FieldPath(readSample, p.Key), Value: p.Value is JsonValue v && v.TryGetValue<string>(out var s) ? s : p.Value!.ToJsonString()))
                .Where(x => x.Path is not null).Take(10)
                .Select(x => new ApiAssertionRequest(AssertionType.ResponseJsonPathEquals, x.Value, x.Path, Description: $"\"{x.Path}\" reads back as it was sent"))
                .ToList();
            var steps = new List<ApiTestStepRequest>
            {
                new($"Create a record at {collection} marked with a value made for this run",
                    Request("POST", PathOnly(create.UrlTemplate), created.ToJsonString()),
                    new[] { new ApiAssertionRequest(AssertionType.ResponseStatusIn, "200-299", Description: "The create succeeds") }),
                new($"Read it back at {collection}/{{id}}", Request("GET", itemPath, null),
                    new[] { new ApiAssertionRequest(AssertionType.HttpStatusEquals, "200", Description: "The record just created can be read"),
                        Holds("${unique:chain}", $"the {marker} it was created with") }.Concat(readBack).ToList())
            };

            var update = items.FirstOrDefault(e => e.Method.Equals("PATCH", StringComparison.OrdinalIgnoreCase))
                ?? items.FirstOrDefault(e => e.Method.Equals("PUT", StringComparison.OrdinalIgnoreCase));
            if (update is not null)
            {
                var method = update.Method.ToUpperInvariant();
                JsonObject change;
                if (method == "PATCH") change = new JsonObject { [marker] = "${unique:chainEdit}" };
                else { change = (JsonObject)(ParseObject(update.RequestSampleJson) ?? body).DeepClone(); change[marker] = "${unique:chainEdit}"; }
                steps.Add(new($"Change its {marker} with {method}", Request(method, itemPath, change.ToJsonString()),
                    new[] { new ApiAssertionRequest(AssertionType.ResponseStatusIn, "200-299", Description: "The change succeeds") }));
                steps.Add(new("Read the change back", Request("GET", itemPath, null),
                    new[] { Holds("${unique:chainEdit}", $"the changed {marker}") }));
            }
            else notes.Add($"{label}: the chain does not change the record, because no PUT or PATCH {collection}/{{id}} was seen.");

            var delete = items.FirstOrDefault(e => e.Method.Equals("DELETE", StringComparison.OrdinalIgnoreCase));
            if (delete is not null)
            {
                steps.Add(new("Delete it", Request("DELETE", itemPath, null),
                    new[] { new ApiAssertionRequest(AssertionType.ResponseStatusIn, "200-299", Description: "The delete succeeds") }));
                steps.Add(new("Ask for it again", Request("GET", itemPath, null, failOnError: false),
                    new[] { new ApiAssertionRequest(AssertionType.ResponseStatusIn, "404,410", Description: "A deleted record is gone, not still readable") }));
            }
            else notes.Add($"{label}: the chain leaves its record behind, marked \"qanxt-…\" in {marker}, because no DELETE {collection}/{{id}} was seen.");

            chains.Add(new Chain($"{collection}: create, read{(update is null ? "" : ", update, read")}{(delete is null ? "" : ", delete, read")}",
                "A record taken through its life in one test, each answer checked against the next: what was created can be read, "
                + "what was changed reads back changed, and what was deleted is gone.", steps));
        }
        return (chains, notes);
    }

    /// <summary>Where the create response carries the new record's identifier.</summary>
    public static string? IdPath(JsonObject? response)
    {
        if (response is null) return null;
        foreach (var key in new[] { "id", "_id", "uuid" })
            if (response[key] is JsonValue) return key;
        foreach (var wrapper in new[] { "data", "item", "result", "record" })
            if (response[wrapper] is JsonObject inner)
                foreach (var key in new[] { "id", "_id", "uuid" })
                    if (inner[key] is JsonValue) return $"{wrapper}.{key}";
        return null;
    }

    private static string? FieldPath(JsonObject? response, string field)
    {
        if (response is null) return null;
        if (response.ContainsKey(field)) return field;
        foreach (var wrapper in new[] { "data", "item", "result", "record" })
            if (response[wrapper] is JsonObject inner && inner.ContainsKey(field)) return $"{wrapper}.{field}";
        return null;
    }

    private static JsonObject? ParseObject(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return null;
        try { return JsonNode.Parse(json) as JsonObject; } catch (System.Text.Json.JsonException) { return null; }
    }

    private static string PathOnly(string template)
    {
        var path = template;
        var scheme = path.IndexOf("://", StringComparison.Ordinal);
        if (scheme >= 0) { var slash = path.IndexOf('/', scheme + 3); path = slash < 0 ? "/" : path[slash..]; }
        var q = path.IndexOf('?');
        if (q >= 0) path = path[..q];
        return path.StartsWith('/') ? path : "/" + path;
    }
}
