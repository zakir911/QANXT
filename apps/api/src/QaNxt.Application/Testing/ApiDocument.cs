using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using YamlDotNet.Core;
using YamlDotNet.RepresentationModel;

namespace QaNxt.Application.Testing;

/// <summary>One operation an API document declares.</summary>
/// <param name="Path">The path template, with the document's base path applied, e.g. <c>/api/v1/orders/{id}</c>.</param>
/// <param name="SamplePath">The path with every parameter filled from the document's own examples, or null when one has none.</param>
/// <param name="MissingExample">The parameter that has no example, when <paramref name="SamplePath"/> is null.</param>
/// <param name="ExpectedStatus">The lowest success status the document declares, or null when it declares none.</param>
/// <param name="ResponseIsJson">The document says the success response is JSON, with or without an example.</param>
/// <param name="Writes">Whether the operation changes data, when the method does not say: every GraphQL and
/// SOAP call is a POST. Null means the method decides.</param>
/// <param name="RequestContentType">The request body's type, when it is not JSON.</param>
/// <param name="Headers">Headers the operation needs, such as SOAPAction.</param>
/// <param name="RequiredJsonPaths">JSON paths a successful answer must carry, beyond any example.</param>
/// <param name="ResponseMustContain">Text a successful answer must contain, for a response that is not JSON.</param>
public sealed record ApiDocumentOperation(
    string Method, string Path, string? Name, string? SamplePath, string? MissingExample,
    int? ExpectedStatus, string? RequestExampleJson, string? ResponseExampleJson, bool RequiresAuthentication,
    bool ResponseIsJson = false, bool? Writes = null, string? RequestContentType = null,
    IReadOnlyDictionary<string, string>? Headers = null, IReadOnlyList<string>? RequiredJsonPaths = null,
    string? ResponseMustContain = null, IReadOnlyList<SchemaFieldRule>? ResponseRules = null,
    IReadOnlyList<RequestViolation>? Violations = null);

public sealed record ApiDocumentModel(string Format, string? Title, IReadOnlyList<ApiDocumentOperation> Operations, IReadOnlyList<string> Notes);

/// <summary>
/// Reads an OpenAPI 3 (JSON or YAML), Swagger 2 or Postman v2 collection, a GraphQL schema (SDL or
/// introspection result) or a WSDL 1.1 service description into the operations it declares (API-001).
/// </summary>
/// <remarks>
/// <para>
/// Only what the document states is used. A path parameter is filled from the document's
/// own example, default or enumeration. One with none leaves the operation without a sample
/// address and says which parameter was missing, because an invented identifier tests nothing but
/// a 404. A response example becomes the shape a test checks. The expected status is the lowest
/// success code the document lists.
/// </para>
/// <para>
/// References are followed within the document (<c>#/components/...</c>, <c>#/definitions/...</c>)
/// to a depth of eight, which stops a recursive schema. A reference to another file is not
/// followed and is noted.
/// </para>
/// </remarks>
public static partial class ApiDocument
{
    private static readonly string[] Methods = { "get", "put", "post", "delete", "patch", "head", "options" };

    public static ApiDocumentModel Parse(string text)
    {
        if (string.IsNullOrWhiteSpace(text)) throw new FormatException("The document is empty.");
        if (text.TrimStart().StartsWith('<')) return Wsdl(text);
        if (LooksLikeGraphqlSchema(text)) return GraphqlSchema(text);
        var root = ToNode(text) as JsonObject ?? throw new FormatException("The document is not an object at its top level.");
        if (root["openapi"] is not null) return OpenApi(root, swagger: false);
        if ((root["data"]?["__schema"] ?? root["__schema"]) is JsonObject introspected) return GraphqlIntrospection(introspected, text);
        if (root["swagger"] is not null) return OpenApi(root, swagger: true);
        if (root["info"]?["schema"]?.GetValue<string>() is { } schema && schema.Contains("getpostman.com", StringComparison.OrdinalIgnoreCase)
            || root["item"] is JsonArray)
            return Postman(root);
        throw new FormatException("The document is not OpenAPI 3, Swagger 2, a Postman v2 collection, a GraphQL schema or a WSDL: it has no \"openapi\", \"swagger\", Postman \"info.schema\" or \"__schema\" field.");
    }

    // ---- OpenAPI 3 and Swagger 2 ---------------------------------------------------------

    private static ApiDocumentModel OpenApi(JsonObject root, bool swagger)
    {
        var notes = new List<string>();
        var basePath = swagger ? (Str(root["basePath"]) ?? "") : ServerPath(root, notes);
        var rootSecured = root["security"] is JsonArray rs && rs.Count > 0 && !rs.All(r => r is JsonObject o && o.Count == 0);
        var operations = new List<ApiDocumentOperation>();
        if (root["paths"] is not JsonObject paths) return new(swagger ? "Swagger 2" : "OpenAPI 3", Str(root["info"]?["title"]), operations, new[] { "The document declares no paths." });

        foreach (var (path, item) in paths)
        {
            if (Resolve(root, item, notes) is not JsonObject pathItem) continue;
            var shared = pathItem["parameters"] as JsonArray;
            foreach (var method in Methods)
            {
                if (pathItem[method] is not JsonObject op) continue;
                var parameters = (shared ?? new JsonArray()).Concat(op["parameters"] as JsonArray ?? new JsonArray())
                    .Select(p => Resolve(root, p, notes) as JsonObject).Where(p => p is not null).Cast<JsonObject>()
                    .GroupBy(p => $"{Str(p["in"])}:{Str(p["name"])}").Select(g => g.Last()).ToList();

                var full = Join(basePath, path);
                var (sample, missing) = FillPath(full, name =>
                {
                    var p = parameters.FirstOrDefault(x => Str(x["in"]) == "path" && Str(x["name"]) == name);
                    return p is null ? null : ExampleOf(root, p, notes);
                });
                var query = parameters.Where(p => Str(p["in"]) == "query" && p["required"]?.GetValue<bool>() == true).ToList();
                foreach (var q in query)
                {
                    if (sample is null) break;
                    var value = ExampleOf(root, q, notes);
                    if (value is null) { missing = $"the required query parameter \"{Str(q["name"])}\""; sample = null; break; }
                    sample += (sample.Contains('?') ? "&" : "?") + Uri.EscapeDataString(Str(q["name"])!) + "=" + Uri.EscapeDataString(value);
                }

                string? requestExample = null;
                JsonNode? bodySchema = null;
                if (swagger)
                {
                    var body = parameters.FirstOrDefault(p => Str(p["in"]) == "body");
                    if (body?["schema"] is { } schema) { bodySchema = schema; requestExample = SchemaExample(root, schema, notes, 0)?.ToJsonString(); }
                }
                else if (Resolve(root, op["requestBody"], notes) is JsonObject requestBody)
                {
                    requestExample = ContentExample(root, requestBody["content"] as JsonObject, notes)?.ToJsonString();
                    bodySchema = JsonMedia(requestBody["content"] as JsonObject)?["schema"];
                }

                var (status, responseExample, responseIsJson) = SuccessResponse(root, op["responses"] as JsonObject, swagger,
                    (op["produces"] ?? root["produces"]) as JsonArray, notes);
                var secured = op["security"] is JsonArray s ? s.Count > 0 && !s.All(r => r is JsonObject o && o.Count == 0) : rootSecured;
                var responseRules = ResponseRules(root, SuccessSchema(root, op["responses"] as JsonObject, swagger, notes), notes);
                var queryRules = parameters.Where(p => Str(p["in"]) == "query");
                var violations = Violations(root, bodySchema, requestExample, queryRules, sample, notes);
                operations.Add(new ApiDocumentOperation(method.ToUpperInvariant(), full, Str(op["summary"]) ?? Str(op["operationId"]),
                    sample, sample is null ? missing : null, status, requestExample, responseExample?.ToJsonString(), secured, responseIsJson,
                    ResponseRules: responseRules.Count == 0 ? null : responseRules, Violations: violations.Count == 0 ? null : violations));
            }
        }
        return new(swagger ? "Swagger 2" : "OpenAPI 3", Str(root["info"]?["title"]), operations, notes.Distinct().ToList());
    }

    private static string ServerPath(JsonObject root, List<string> notes)
    {
        if (root["servers"] is not JsonArray { Count: > 0 } servers || servers[0] is not JsonObject server) return "";
        var url = Str(server["url"]) ?? "";
        if (server["variables"] is JsonObject variables)
            foreach (var (name, v) in variables) url = url.Replace("{" + name + "}", Str(v?["default"]) ?? "");
        if (servers.Count > 1) notes.Add($"The document lists {servers.Count} servers; the first, {url}, gives the base path.");
        if (Uri.TryCreate(url, UriKind.Absolute, out var absolute)) return absolute.AbsolutePath.TrimEnd('/');
        return url.TrimEnd('/');
    }

    private static (int? Status, JsonNode? Example, bool IsJson) SuccessResponse(JsonObject root, JsonObject? responses, bool swagger, JsonArray? produces, List<string> notes)
    {
        if (responses is null) return (null, null, false);
        var success = responses.Select(r => (Code: int.TryParse(r.Key, out var c) ? c : (r.Key.Equals("2XX", StringComparison.OrdinalIgnoreCase) ? 200 : 0), r.Value))
            .Where(r => r.Code is >= 200 and < 300).OrderBy(r => r.Code).FirstOrDefault();
        if (success.Code == 0) return (null, null, false);
        if (Resolve(root, success.Value, notes) is not JsonObject response) return (success.Code, null, false);
        if (swagger)
        {
            var producesJson = produces is null || produces.Any(p => Str(p)?.Contains("json", StringComparison.OrdinalIgnoreCase) == true);
            var json = response["schema"] is not null && producesJson;
            if (response["examples"] is JsonObject examples && examples.FirstOrDefault(e => e.Key.Contains("json", StringComparison.OrdinalIgnoreCase)).Value is { } ex)
                return (success.Code, ex.DeepClone(), true);
            return (success.Code, response["schema"] is { } schema ? SchemaExample(root, schema, notes, 0) : null, json);
        }
        var content = response["content"] as JsonObject;
        var isJson = content?.Any(c => c.Key.Contains("json", StringComparison.OrdinalIgnoreCase)) == true;
        return (success.Code, ContentExample(root, content, notes), isJson);
    }

    private static JsonObject? JsonMedia(JsonObject? content)
        => content?.FirstOrDefault(c => c.Key.Contains("json", StringComparison.OrdinalIgnoreCase)).Value as JsonObject;

    /// <summary>The schema of the lowest success response, where the document gives one.</summary>
    private static JsonNode? SuccessSchema(JsonObject root, JsonObject? responses, bool swagger, List<string> notes)
    {
        if (responses is null) return null;
        var success = responses.Select(r => (Code: int.TryParse(r.Key, out var c) ? c : (r.Key.Equals("2XX", StringComparison.OrdinalIgnoreCase) ? 200 : 0), r.Value))
            .Where(r => r.Code is >= 200 and < 300).OrderBy(r => r.Code).FirstOrDefault();
        if (success.Code == 0 || Resolve(root, success.Value, notes) is not JsonObject response) return null;
        return swagger ? response["schema"] : JsonMedia(response["content"] as JsonObject)?["schema"];
    }

    private static JsonNode? ContentExample(JsonObject root, JsonObject? content, List<string> notes)
    {
        if (content is null) return null;
        var media = content.FirstOrDefault(c => c.Key.Contains("json", StringComparison.OrdinalIgnoreCase)).Value as JsonObject;
        if (media is null) return null;
        if (media["example"] is { } example) return example.DeepClone();
        if (media["examples"] is JsonObject examples && examples.Select(e => Resolve(root, e.Value, notes)).FirstOrDefault() is JsonObject first && first["value"] is { } value)
            return value.DeepClone();
        return media["schema"] is { } schema ? SchemaExample(root, schema, notes, 0) : null;
    }

    /// <summary>An example built only from what the schema states: its example, default or first
    /// enumerated value, and for an object, those of its properties. A schema stating none gives null.</summary>
    private static JsonNode? SchemaExample(JsonObject root, JsonNode schemaNode, List<string> notes, int depth)
    {
        if (depth > 8 || Resolve(root, schemaNode, notes) is not JsonObject schema) return null;
        if (schema["example"] is { } example) return example.DeepClone();
        if (schema["default"] is { } fallback) return fallback.DeepClone();
        if (schema["enum"] is JsonArray { Count: > 0 } values) return values[0]?.DeepClone();
        if (schema["allOf"] is JsonArray all)
        {
            var merged = new JsonObject();
            foreach (var part in all)
                if (SchemaExample(root, part!, notes, depth + 1) is JsonObject o)
                    foreach (var (k, v) in o) merged[k] = v?.DeepClone();
            return merged.Count == 0 ? null : merged;
        }
        if (schema["properties"] is JsonObject properties)
        {
            var result = new JsonObject();
            foreach (var (name, property) in properties)
                if (property is not null && SchemaExample(root, property, notes, depth + 1) is { } value) result[name] = value;
            return result.Count == 0 ? null : result;
        }
        if (Str(schema["type"]) == "array" && schema["items"] is { } items && SchemaExample(root, items, notes, depth + 1) is { } item)
            return new JsonArray(item);
        return null;
    }

    private static string? ExampleOf(JsonObject root, JsonObject parameter, List<string> notes)
    {
        JsonNode? value = parameter["example"] ?? parameter["x-example"] ?? parameter["default"];
        if (value is null && parameter["examples"] is JsonObject examples && examples.Select(e => Resolve(root, e.Value, notes)).FirstOrDefault() is JsonObject first)
            value = first["value"];
        if (value is null && parameter["enum"] is JsonArray { Count: > 0 } e1) value = e1[0];
        if (value is null && parameter["schema"] is { } schema) value = SchemaExample(root, schema, notes, 0);
        return value switch
        {
            null => null,
            JsonValue v when v.TryGetValue<string>(out var s) => s,
            JsonValue v => v.ToJsonString(),
            _ => null
        };
    }

    private static JsonNode? Resolve(JsonObject root, JsonNode? node, List<string> notes, int depth = 0)
    {
        if (node is not JsonObject o || Str(o["$ref"]) is not { } reference) return node;
        if (depth > 8) return null;
        if (!reference.StartsWith("#/", StringComparison.Ordinal)) { notes.Add($"A reference to another file ({reference}) was not followed."); return null; }
        JsonNode? target = root;
        foreach (var part in reference[2..].Split('/'))
            target = target?[part.Replace("~1", "/").Replace("~0", "~")];
        return Resolve(root, target, notes, depth + 1);
    }

    // ---- Postman v2 ----------------------------------------------------------------------

    private static ApiDocumentModel Postman(JsonObject root)
    {
        var notes = new List<string>();
        var variables = (root["variable"] as JsonArray ?? new JsonArray()).OfType<JsonObject>()
            .Where(v => Str(v["key"]) is not null).GroupBy(v => Str(v["key"])!).ToDictionary(g => g.Key, g => Str(g.Last()["value"]));
        var rootAuth = root["auth"] is JsonObject a && Str(a["type"]) is { } t && t != "noauth";
        var operations = new List<ApiDocumentOperation>();
        void Walk(JsonArray items, bool inheritedAuth)
        {
            foreach (var entry in items.OfType<JsonObject>())
            {
                var auth = entry["auth"] is JsonObject ea ? Str(ea["type"]) is { } et && et != "noauth" : inheritedAuth;
                if (entry["item"] is JsonArray children) { Walk(children, auth); continue; }
                if (entry["request"] is not JsonObject request) continue;
                if (request["auth"] is JsonObject ra) auth = Str(ra["type"]) is { } rt && rt != "noauth";
                var method = (Str(request["method"]) ?? "GET").ToUpperInvariant();
                var (template, sample, missing) = PostmanUrl(request["url"], variables);
                if (template is null) { notes.Add($"\"{Str(entry["name"])}\" has no address and was left out."); continue; }
                string? body = null;
                if (request["body"] is JsonObject b && Str(b["mode"]) == "raw" && Str(b["raw"]) is { } raw)
                {
                    try { body = JsonNode.Parse(Substitute(raw, variables))?.ToJsonString(); } catch (JsonException) { /* not JSON; not used */ }
                }
                string? response = null; int? status = null;
                if (entry["response"] is JsonArray responses && responses.OfType<JsonObject>().FirstOrDefault(r => r["code"]?.GetValue<int>() is >= 200 and < 300) is { } saved)
                {
                    status = saved["code"]!.GetValue<int>();
                    try { response = Str(saved["body"]) is { } rb ? JsonNode.Parse(rb)?.ToJsonString() : null; } catch (JsonException) { }
                }
                operations.Add(new ApiDocumentOperation(method, template, Str(entry["name"]), sample, sample is null ? missing : null, status, body, response, auth, response is not null));
            }
        }
        Walk(root["item"] as JsonArray ?? new JsonArray(), rootAuth);
        return new("Postman collection", Str(root["info"]?["name"]), operations, notes.Distinct().ToList());
    }

    private static (string? Template, string? Sample, string? Missing) PostmanUrl(JsonNode? url, Dictionary<string, string?> variables)
    {
        string[] segments; Dictionary<string, string?> pathVariables = new(); string? queryRaw = null;
        if (url is JsonObject o)
        {
            if (o["path"] is JsonArray path) segments = path.Select(p => p is JsonObject po ? Str(po["value"]) ?? "" : Str(p) ?? "").ToArray();
            else segments = RawPath(Str(o["raw"]) ?? "", out queryRaw);
            foreach (var v in (o["variable"] as JsonArray ?? new JsonArray()).OfType<JsonObject>())
                if (Str(v["key"]) is { } key) pathVariables[key] = Str(v["value"]);
            if (o["query"] is JsonArray q)
                queryRaw = string.Join("&", q.OfType<JsonObject>().Where(x => x["disabled"]?.GetValue<bool>() != true).Select(x => $"{Str(x["key"])}={Str(x["value"])}"));
        }
        else if (Str(url) is { } raw) segments = RawPath(raw, out queryRaw);
        else return (null, null, null);

        string? missing = null;
        var template = new List<string>(); var sample = new List<string>();
        foreach (var segment in segments.Where(s => s.Length > 0))
        {
            string? name = segment.StartsWith(':') ? segment[1..]
                : segment.StartsWith("{{", StringComparison.Ordinal) && segment.EndsWith("}}", StringComparison.Ordinal) ? segment[2..^2] : null;
            if (name is null) { template.Add(segment); sample.Add(Substitute(segment, variables)); continue; }
            template.Add("{" + name + "}");
            var value = pathVariables.GetValueOrDefault(name) ?? variables.GetValueOrDefault(name);
            if (string.IsNullOrEmpty(value)) missing ??= $"the path variable \"{name}\"";
            else sample.Add(Uri.EscapeDataString(value));
        }
        var templatePath = "/" + string.Join('/', template);
        if (missing is not null) return (templatePath, null, missing);
        var samplePath = "/" + string.Join('/', sample);
        if (!string.IsNullOrEmpty(queryRaw))
        {
            var query = Substitute(queryRaw, variables);
            if (query.Contains("{{", StringComparison.Ordinal)) return (templatePath, null, "a query variable with no value");
            samplePath += "?" + query;
        }
        return (templatePath, samplePath, null);
    }

    private static string[] RawPath(string raw, out string? query)
    {
        query = null;
        var q = raw.IndexOf('?');
        if (q >= 0) { query = raw[(q + 1)..]; raw = raw[..q]; }
        var scheme = raw.IndexOf("://", StringComparison.Ordinal);
        if (scheme >= 0) raw = raw[(scheme + 3)..];
        var parts = raw.Split('/');
        // The first part is the host, or a {{baseUrl}} variable standing for it.
        return parts.Skip(1).ToArray();
    }

    private static string Substitute(string text, Dictionary<string, string?> variables)
    {
        foreach (var (key, value) in variables) if (value is not null) text = text.Replace("{{" + key + "}}", value);
        return text;
    }

    // ---- shared ----------------------------------------------------------------------------

    private static (string? Sample, string? Missing) FillPath(string template, Func<string, string?> example)
    {
        var sample = template; string? missing = null;
        foreach (System.Text.RegularExpressions.Match m in System.Text.RegularExpressions.Regex.Matches(template, @"\{([^}/]+)\}"))
        {
            var value = example(m.Groups[1].Value);
            if (string.IsNullOrEmpty(value)) { missing ??= $"the path parameter \"{m.Groups[1].Value}\""; continue; }
            sample = sample.Replace(m.Value, Uri.EscapeDataString(value));
        }
        return missing is null ? (sample, null) : (null, missing);
    }

    private static string Join(string basePath, string path)
        => "/" + (basePath.Trim('/') + "/" + path.TrimStart('/')).Trim('/');

    private static string? Str(JsonNode? node) => node is JsonValue v && v.TryGetValue<string>(out var s) ? s : null;

    private static JsonNode? ToNode(string text)
    {
        var trimmed = text.TrimStart();
        if (trimmed.StartsWith('{') || trimmed.StartsWith('['))
        {
            try { return JsonNode.Parse(text); }
            catch (JsonException e) { throw new FormatException($"The document looks like JSON but does not parse: {e.Message}"); }
        }
        try
        {
            var yaml = new YamlStream();
            yaml.Load(new StringReader(text));
            return yaml.Documents.Count == 0 ? null : FromYaml(yaml.Documents[0].RootNode);
        }
        catch (YamlException e) { throw new FormatException($"The document does not parse as JSON or YAML: {e.Message}"); }
    }

    private static JsonNode? FromYaml(YamlNode node) => node switch
    {
        YamlMappingNode map => new JsonObject(map.Children.Select(c => KeyValuePair.Create(((YamlScalarNode)c.Key).Value ?? "", FromYaml(c.Value)))),
        YamlSequenceNode seq => new JsonArray(seq.Children.Select(FromYaml).ToArray()),
        YamlScalarNode scalar => Scalar(scalar),
        _ => null
    };

    private static JsonNode? Scalar(YamlScalarNode scalar)
    {
        var value = scalar.Value ?? "";
        if (scalar.Style != ScalarStyle.Plain) return JsonValue.Create(value);
        if (value is "" or "~" or "null" or "Null" or "NULL") return null;
        if (value is "true" or "True" or "TRUE") return JsonValue.Create(true);
        if (value is "false" or "False" or "FALSE") return JsonValue.Create(false);
        if (long.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var l)) return JsonValue.Create(l);
        if (double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out var d) && value.Any(char.IsDigit)) return JsonValue.Create(d);
        return JsonValue.Create(value);
    }
}
