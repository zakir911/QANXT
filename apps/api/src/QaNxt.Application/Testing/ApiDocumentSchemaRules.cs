using System.Globalization;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace QaNxt.Application.Testing;

/// <summary>What a schema says one field of a successful answer must be (API-003).</summary>
/// <param name="Path">The field's JSON path.</param>
/// <param name="Types">The JSON types it may have, with <c>null</c> where the schema allows it and
/// <c>absent</c> where it is not required. Empty when the schema states no type.</param>
/// <param name="Enum">The only text values it may hold, where it is a required string enumeration.</param>
public sealed record SchemaFieldRule(string Path, IReadOnlyList<string> Types, IReadOnlyList<string>? Enum)
{
    public bool RequiredNonNull => Types.Count > 0 ? !Types.Contains("absent") && !Types.Contains("null") : false;
}

/// <summary>A request carrying one value its schema forbids (API-006).</summary>
/// <param name="Field">The field or query parameter.</param>
/// <param name="Rule">What the schema says, in words: "one of open, closed", "at most 100".</param>
/// <param name="Value">The forbidden value sent, as text for the report.</param>
/// <param name="Body">The request body with that value in place, for a body field.</param>
/// <param name="SamplePath">The address with that value in place, for a query parameter.</param>
public sealed record RequestViolation(string Field, string Rule, string Value, string? Body, string? SamplePath);

public static partial class ApiDocument
{
    private const int MaxRules = 25;
    private const int MaxViolations = 8;
    private static readonly Regex PathName = new(@"^[A-Za-z_][A-Za-z0-9_-]*$", RegexOptions.Compiled);

    /// <summary>
    /// The field rules a response schema states: a type for each property it declares, read to
    /// three levels; whether the field may be null (<c>nullable</c>, <c>x-nullable</c>, or a 3.1
    /// type list with <c>null</c>); whether it may be absent (not in <c>required</c>, or under a
    /// parent that is not); and for a required string enumeration, its values. A field whose name
    /// the path grammar cannot address is left out rather than addressed wrongly.
    /// </summary>
    public static IReadOnlyList<SchemaFieldRule> ResponseRules(JsonObject root, JsonNode? schemaNode, List<string> notes)
    {
        var rules = new List<SchemaFieldRule>();
        if (Resolve(root, schemaNode, notes) is not JsonObject schema) return rules;
        var top = Merge(root, schema, notes);
        var topTypes = TypesOf(top);
        if (topTypes.Contains("array")) { rules.Add(new("$", new[] { "array" }, null)); return rules; }
        Walk(root, top, "", true, 0, rules, notes);
        return rules.Take(MaxRules).ToList();
    }

    private static void Walk(JsonObject root, JsonObject schema, string prefix, bool parentRequired, int depth, List<SchemaFieldRule> rules, List<string> notes)
    {
        if (depth > 2 || schema["properties"] is not JsonObject properties) return;
        var required = (schema["required"] as JsonArray)?.Select(r => Str(r)).Where(r => r is not null).ToHashSet() ?? new HashSet<string?>();
        foreach (var (name, propertyNode) in properties)
        {
            if (rules.Count >= MaxRules) return;
            if (!PathName.IsMatch(name) || Resolve(root, propertyNode, notes) is not JsonObject raw) continue;
            var property = Merge(root, raw, notes);
            var path = prefix.Length == 0 ? name : $"{prefix}.{name}";
            var types = TypesOf(property).Where(t => t != "null").ToList();
            var nullable = property["nullable"]?.GetValue<bool>() == true || property["x-nullable"]?.GetValue<bool>() == true
                || TypesOf(property).Contains("null");
            var isRequired = parentRequired && required.Contains(name);
            var allowed = new List<string>(types);
            if (types.Count > 0 && nullable) allowed.Add("null");
            if (types.Count > 0 && !isRequired) allowed.Add("absent");
            IReadOnlyList<string>? values = null;
            if (isRequired && !nullable && property["enum"] is JsonArray e && e.Count > 0 && e.All(v => Str(v) is not null))
                values = e.Select(v => Str(v)!).ToList();
            if (allowed.Count > 0 || values is not null) rules.Add(new(path, allowed, values));
            if (types.Contains("object")) Walk(root, property, path, isRequired && !nullable, depth + 1, rules, notes);
        }
    }

    /// <summary>A schema with its <c>allOf</c> parts folded in, so properties and required lists
    /// declared across parts are read together.</summary>
    private static JsonObject Merge(JsonObject root, JsonObject schema, List<string> notes)
    {
        if (schema["allOf"] is not JsonArray parts) return schema;
        var merged = (JsonObject)schema.DeepClone();
        merged.Remove("allOf");
        var properties = merged["properties"] as JsonObject ?? new JsonObject();
        var required = merged["required"] as JsonArray ?? new JsonArray();
        foreach (var part in parts)
        {
            if (Resolve(root, part, notes) is not JsonObject p) continue;
            var inner = Merge(root, p, notes);
            if (inner["properties"] is JsonObject ip) foreach (var (k, v) in ip) properties[k] = v?.DeepClone();
            if (inner["required"] is JsonArray ir) foreach (var r in ir) required.Add(r?.DeepClone());
            if (inner["type"] is { } t && merged["type"] is null) merged["type"] = t.DeepClone();
        }
        merged["properties"] = properties;
        merged["required"] = required;
        merged["type"] ??= "object";
        return merged;
    }

    private static IReadOnlyList<string> TypesOf(JsonObject schema)
    {
        if (schema["type"] is JsonArray list) return list.Select(t => Str(t)).Where(t => t is not null).Cast<string>().ToList();
        if (Str(schema["type"]) is { } single) return new[] { single };
        return schema["properties"] is JsonObject ? new[] { "object" } : Array.Empty<string>();
    }

    /// <summary>
    /// One request per constraint the schema states on a body field or query parameter, each
    /// carrying a value that breaks it and nothing else: outside an enumeration, a step below the
    /// minimum or above the maximum (on the right side of an exclusive bound), one character past
    /// a length limit, text where a number or boolean belongs, and text that is not the declared
    /// date, date-time, email or UUID. The base is the operation's own example, so the one value
    /// changed is the only thing wrong with the request.
    /// </summary>
    public static IReadOnlyList<RequestViolation> Violations(JsonObject root, JsonNode? bodySchemaNode, string? bodyExample,
        IEnumerable<JsonObject> queryParameters, string? samplePath, List<string> notes)
    {
        var violations = new List<RequestViolation>();
        if (bodyExample is not null && JsonNode.Parse(bodyExample) is JsonObject example
            && Resolve(root, bodySchemaNode, notes) is JsonObject bodySchema
            && Merge(root, bodySchema, notes)["properties"] is JsonObject properties)
        {
            foreach (var (name, node) in properties)
            {
                if (Resolve(root, node, notes) is not JsonObject property) continue;
                foreach (var (rule, value) in Breaks(Merge(root, property, notes)))
                {
                    var body = (JsonObject)example.DeepClone();
                    body[name] = value;
                    violations.Add(new(name, rule, value?.ToJsonString() ?? "null", body.ToJsonString(), null));
                }
            }
        }
        if (samplePath is not null)
        {
            foreach (var parameter in queryParameters)
            {
                if (Str(parameter["name"]) is not { } name) continue;
                var schema = Resolve(root, parameter["schema"], notes) as JsonObject ?? parameter;
                foreach (var (rule, value) in Breaks(schema))
                {
                    var text = value is JsonValue v && v.TryGetValue<string>(out var s) ? s : value?.ToJsonString() ?? "";
                    violations.Add(new(name, rule, text, null, WithQuery(samplePath, name, text)));
                }
            }
        }
        return violations.Take(MaxViolations).ToList();
    }

    private static IEnumerable<(string Rule, JsonNode? Value)> Breaks(JsonObject schema)
    {
        var type = TypesOf(schema).FirstOrDefault(t => t != "null");
        if (schema["enum"] is JsonArray e && e.Count > 0 && e.All(v => Str(v) is not null))
        {
            yield return ($"one of {string.Join(", ", e.Select(v => Str(v)).Take(6))}", JsonValue.Create("qanxt-not-in-the-list"));
            yield break;
        }
        if (type is "integer" or "number")
        {
            var step = type == "integer" ? 1m : 0.01m;
            if (Bound(schema, "minimum", "exclusiveMinimum", out var min, out var exclusiveMin))
                yield return ($"{(exclusiveMin ? "more than" : "at least")} {min.ToString(CultureInfo.InvariantCulture)}", Number(exclusiveMin ? min : min - step));
            if (Bound(schema, "maximum", "exclusiveMaximum", out var max, out var exclusiveMax))
                yield return ($"{(exclusiveMax ? "less than" : "at most")} {max.ToString(CultureInfo.InvariantCulture)}", Number(exclusiveMax ? max : max + step));
            yield return ($"a {type}", JsonValue.Create("qanxt-not-a-number"));
        }
        else if (type == "boolean") yield return ("true or false", JsonValue.Create("qanxt-not-a-boolean"));
        else if (type == "string")
        {
            if (Int(schema["maxLength"]) is { } most and < 10_000) yield return ($"at most {most} characters", JsonValue.Create(new string('x', most + 1)));
            if (Int(schema["minLength"]) is { } least and > 0) yield return ($"at least {least} characters", JsonValue.Create(new string('x', least - 1)));
            var format = Str(schema["format"]);
            var wrong = format switch { "date" => "31/02/2026", "date-time" => "yesterday", "email" => "qanxt-not-an-email", "uuid" => "qanxt-not-a-uuid", _ => null };
            if (wrong is not null) yield return ($"a {format}", JsonValue.Create(wrong));
        }
    }

    private static bool Bound(JsonObject schema, string inclusive, string exclusive, out decimal value, out bool isExclusive)
    {
        isExclusive = false; value = 0;
        // OpenAPI 3.1 / JSON Schema: exclusiveMinimum is itself the bound.
        if (Dec(schema[exclusive]) is { } x) { value = x; isExclusive = true; return true; }
        if (Dec(schema[inclusive]) is not { } v) return false;
        value = v;
        isExclusive = schema[exclusive] is JsonValue b && b.TryGetValue<bool>(out var flag) && flag;
        return true;
    }

    private static JsonNode Number(decimal d) => d == decimal.Truncate(d) ? JsonValue.Create((long)d) : JsonValue.Create(d);
    private static decimal? Dec(JsonNode? n) => n is JsonValue v && v.TryGetValue<decimal>(out var d) ? d : n is JsonValue w && w.TryGetValue<double>(out var f) ? (decimal)f : null;
    private static int? Int(JsonNode? n) => n is JsonValue v && v.TryGetValue<int>(out var i) ? i : Dec(n) is { } d ? (int)d : null;

    private static string WithQuery(string samplePath, string name, string value)
    {
        var q = samplePath.IndexOf('?');
        var path = q < 0 ? samplePath : samplePath[..q];
        var pairs = (q < 0 ? "" : samplePath[(q + 1)..]).Split('&', StringSplitOptions.RemoveEmptyEntries)
            .Where(p => !Uri.UnescapeDataString(p.Split('=')[0]).Equals(name, StringComparison.Ordinal)).ToList();
        pairs.Add(Uri.EscapeDataString(name) + "=" + Uri.EscapeDataString(value));
        return path + "?" + string.Join('&', pairs);
    }
}
