using System.Text.Json;
using System.Text.RegularExpressions;

namespace QaNxt.Application.Testing;

/// <summary>
/// The control plane's copy of the worker's <c>errorMarkerIn</c>: does a JSON body report a
/// failure at its top level? Used to decide whether a generated test may assert that a
/// successful response carries no error, which it may only where the sample discovery saw
/// was clean. An endpoint whose ordinary answer already carries <c>"error": "…"</c> would
/// otherwise fail on its first run for doing what it always did.
/// </summary>
public static class ResponseErrorMarker
{
    /// <summary>True when the body is a JSON object that reports no failure.</summary>
    public static bool IsCleanObject(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return false;
        try
        {
            using var document = JsonDocument.Parse(json);
            return document.RootElement.ValueKind == JsonValueKind.Object && Describe(document.RootElement) is null;
        }
        catch (JsonException) { return false; }
    }

    public static string? Describe(JsonElement body)
    {
        if (body.ValueKind != JsonValueKind.Object) return null;
        if (body.TryGetProperty("errors", out var errors) && errors.ValueKind == JsonValueKind.Array && errors.GetArrayLength() > 0)
            return "an \"errors\" list";
        if (body.TryGetProperty("success", out var success) && success.ValueKind == JsonValueKind.False) return "\"success\": false";
        if (body.TryGetProperty("ok", out var ok) && ok.ValueKind == JsonValueKind.False) return "\"ok\": false";
        if (body.TryGetProperty("status", out var status) && status.ValueKind == JsonValueKind.String
            && Regex.IsMatch(status.GetString()!, "^(?:error|fail|failed|failure)$", RegexOptions.IgnoreCase))
            return $"\"status\": \"{status.GetString()}\"";
        if (body.TryGetProperty("error", out var error)
            && ((error.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(error.GetString())) || error.ValueKind == JsonValueKind.Object))
            return "an \"error\"";
        return null;
    }
}
