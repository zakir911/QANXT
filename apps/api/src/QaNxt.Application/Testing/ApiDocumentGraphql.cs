using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace QaNxt.Application.Testing;

/// <summary>
/// A GraphQL schema read into documented operations: one per root field, each a POST of a query to
/// the GraphQL endpoint.
/// </summary>
/// <remarks>
/// <para>
/// A schema names no address, so the endpoint is <c>/graphql</c> unless the document says otherwise
/// in a first-line comment, <c># endpoint: /api/graphql</c>, and the notes say which was used.
/// </para>
/// <para>
/// A field with an argument it requires and gives no default for is not sent, for the same reason a
/// REST path with no example is not: an invented value tests nothing but an error. Queries are
/// reads. Mutations change data and are skipped unless writes are allowed, and then only those that
/// require no argument. The query selects the field's scalar fields, or <c>__typename</c> when it
/// has none, so the answer is always a valid request against the schema as written. A successful
/// answer carries no <c>errors</c> list, and a field the schema declares non-null must be present.
/// </para>
/// </remarks>
public static partial class ApiDocument
{
    private sealed record GqlArg(string Name, bool Required);
    private sealed record GqlField(string Name, IReadOnlyList<GqlArg> Args, string TypeName, bool NonNull);
    private sealed record GqlType(string Kind, IReadOnlyList<GqlField> Fields);

    private const int MaxSelected = 8;
    private static readonly HashSet<string> BuiltInScalars = new(StringComparer.Ordinal) { "String", "Int", "Float", "Boolean", "ID" };

    private static bool LooksLikeGraphqlSchema(string text)
        => Regex.IsMatch(text, @"(^|\n)\s*(extend\s+)?type\s+\w+[^\n{]*\{|(^|\n)\s*schema\s*\{")
           && !text.TrimStart().StartsWith('{');

    private static string GraphqlEndpoint(string text, List<string> notes)
    {
        var declared = Regex.Match(text, @"^\s*#\s*endpoint\s*:\s*(/\S*)", RegexOptions.Multiline | RegexOptions.IgnoreCase);
        if (declared.Success) return declared.Groups[1].Value;
        notes.Add("The schema names no address, so its operations are sent to /graphql. To use another, put \"# endpoint: /your/path\" on the schema's first line.");
        return "/graphql";
    }

    private static ApiDocumentModel GraphqlSchema(string text)
    {
        var notes = new List<string>();
        var endpoint = GraphqlEndpoint(text, notes);
        // Descriptions and comments carry braces and colons of their own.
        var body = Regex.Replace(text, "\"\"\"[\\s\\S]*?\"\"\"", " ");
        // A string default ("GBP") stays a value, so an argument that has one is not read as required.
        body = Regex.Replace(body, "\"(?:[^\"\\\\\\n]|\\\\.)*\"", "\"\"");
        body = Regex.Replace(body, @"#[^\n]*", " ");
        body = Regex.Replace(body, @"@\w+(\([^)]*\))?", " ");

        var types = new Dictionary<string, GqlType>(StringComparer.Ordinal);
        foreach (Match m in Regex.Matches(body, @"\b(extend\s+)?(type|interface|input)\s+(\w+)[^{]*\{([^}]*)\}"))
        {
            var fields = new List<GqlField>();
            foreach (Match f in Regex.Matches(m.Groups[4].Value, @"(\w+)\s*(\(([^)]*)\))?\s*:\s*([\[\]\w!\s]+?)(?=\s+\w+\s*[(:]|\s*$)"))
            {
                var args = new List<GqlArg>();
                if (f.Groups[3].Success)
                    foreach (Match a in Regex.Matches(f.Groups[3].Value, @"(\w+)\s*:\s*([\[\]\w!]+)\s*(=\s*[^,\s)]+)?"))
                        args.Add(new(a.Groups[1].Value, a.Groups[2].Value.TrimEnd().EndsWith('!') && !a.Groups[3].Success));
                var type = f.Groups[4].Value.Trim();
                fields.Add(new(f.Groups[1].Value, args, Regex.Replace(type, @"[\[\]!\s]", ""), type.EndsWith('!')));
            }
            var name = m.Groups[3].Value;
            var kind = m.Groups[2].Value == "type" ? "OBJECT" : m.Groups[2].Value.ToUpperInvariant();
            types[name] = types.TryGetValue(name, out var existing) ? existing with { Fields = existing.Fields.Concat(fields).ToList() } : new(kind, fields);
        }
        foreach (Match m in Regex.Matches(body, @"\benum\s+(\w+)")) types.TryAdd(m.Groups[1].Value, new("ENUM", Array.Empty<GqlField>()));
        foreach (Match m in Regex.Matches(body, @"\bscalar\s+(\w+)")) types.TryAdd(m.Groups[1].Value, new("SCALAR", Array.Empty<GqlField>()));
        foreach (Match m in Regex.Matches(body, @"\bunion\s+(\w+)")) types.TryAdd(m.Groups[1].Value, new("UNION", Array.Empty<GqlField>()));

        var roots = Regex.Match(body, @"\bschema\s*\{([^}]*)\}");
        string Root(string op, string fallback) => roots.Success && Regex.Match(roots.Groups[1].Value, $@"\b{op}\s*:\s*(\w+)") is { Success: true } r ? r.Groups[1].Value : fallback;
        return GraphqlModel("GraphQL schema", endpoint, types, Root("query", "Query"), Root("mutation", "Mutation"), notes);
    }

    private static ApiDocumentModel GraphqlIntrospection(JsonObject schema, string text)
    {
        var notes = new List<string>();
        var endpoint = GraphqlEndpoint(text, notes);
        static (string Name, bool NonNull) Unwrap(JsonNode? type)
        {
            var nonNull = Str(type?["kind"]) == "NON_NULL";
            for (var depth = 0; type is not null && depth < 8; depth++)
            {
                if (Str(type["name"]) is { } name) return (name, nonNull);
                type = type["ofType"];
            }
            return ("", nonNull);
        }
        var types = new Dictionary<string, GqlType>(StringComparer.Ordinal);
        foreach (var t in (schema["types"] as JsonArray ?? new JsonArray()).OfType<JsonObject>())
        {
            if (Str(t["name"]) is not { } name) continue;
            var fields = new List<GqlField>();
            foreach (var f in (t["fields"] as JsonArray ?? new JsonArray()).OfType<JsonObject>())
            {
                var args = (f["args"] as JsonArray ?? new JsonArray()).OfType<JsonObject>()
                    .Select(a => new GqlArg(Str(a["name"]) ?? "", Str(a["type"]?["kind"]) == "NON_NULL" && a["defaultValue"] is null)).ToList();
                var (typeName, nonNull) = Unwrap(f["type"]);
                fields.Add(new(Str(f["name"]) ?? "", args, typeName, nonNull));
            }
            types[name] = new(Str(t["kind"]) ?? "OBJECT", fields);
        }
        return GraphqlModel("GraphQL introspection", endpoint, types,
            Str(schema["queryType"]?["name"]) ?? "Query", Str(schema["mutationType"]?["name"]) ?? "Mutation", notes);
    }

    private static ApiDocumentModel GraphqlModel(string format, string endpoint, Dictionary<string, GqlType> types,
        string queryRoot, string mutationRoot, List<string> notes)
    {
        // A type the document does not define is not assumed to be a scalar: selecting it bare is
        // a query the server rejects, and that error would be reported against the application.
        bool IsLeaf(string typeName) => types.TryGetValue(typeName, out var t) ? t.Kind is "SCALAR" or "ENUM" : BuiltInScalars.Contains(typeName);
        string Selection(GqlField field)
        {
            if (IsLeaf(field.TypeName)) return string.Empty;
            if (!types.TryGetValue(field.TypeName, out var type)) return " { __typename }";
            if (type.Kind is "UNION" or "INTERFACE" && type.Fields.Count == 0) return " { __typename }";
            var leaves = type.Fields.Where(f => IsLeaf(f.TypeName) && !f.Args.Any(a => a.Required)).Take(MaxSelected).Select(f => f.Name).ToList();
            return leaves.Count == 0 ? " { __typename }" : $" {{ {string.Join(" ", leaves)} }}";
        }

        var operations = new List<ApiDocumentOperation>();
        foreach (var (root, writes) in new[] { (queryRoot, false), (mutationRoot, true) })
        {
            if (!types.TryGetValue(root, out var rootType)) continue;
            foreach (var field in rootType.Fields.Where(f => !f.Name.StartsWith("__", StringComparison.Ordinal)))
            {
                var required = field.Args.FirstOrDefault(a => a.Required);
                var keyword = writes ? "mutation" : "query";
                var query = $"{keyword} {{ {field.Name}{Selection(field)} }}";
                operations.Add(new ApiDocumentOperation(
                    "POST", endpoint, $"{keyword} {field.Name}",
                    required is null ? endpoint : null,
                    required is null ? null : $"the argument \"{required.Name}\" of {field.Name}",
                    200,
                    JsonSerializer.Serialize(new { query }),
                    "{\"data\":{}}",
                    RequiresAuthentication: false, ResponseIsJson: true, Writes: writes,
                    RequiredJsonPaths: field.NonNull ? new[] { $"data.{field.Name}" } : null));
            }
        }
        if (operations.Count == 0)
            notes.Add($"No root fields were found: the schema has no \"{queryRoot}\" or \"{mutationRoot}\" type.");
        return new ApiDocumentModel(format, null, operations, notes);
    }
}
