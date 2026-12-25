using System.Text;
using System.Text.Json;
using QaNxt.Domain.Enums;

namespace QaNxt.Application.Testing;

/// <summary>TSC-024: a data set brought as a file. CSV or Excel with the columns key and value,
/// optionally kind and sensitive; or a JSON object of key to value. Every row is read before
/// anything is saved, and each problem names its row, so a file is accepted whole or not at all.
/// The fields then go through the same validation as a data set typed in, so a file cannot carry a
/// literal password that the form would have refused.</summary>
public static class TestDataFile
{
    public const int MaxBytes = 1024 * 1024;
    public const int MaxFields = 500;

    public static (List<TestDataFieldRequest> Fields, List<string> Problems) Parse(string fileName, byte[] content)
    {
        var problems = new List<string>();
        if (content.Length == 0) return (new(), new() { "The file is empty." });
        if (content.Length > MaxBytes) return (new(), new() { $"The file is {content.Length / 1024} KB; a data set file is limited to {MaxBytes / 1024} KB." });

        var extension = Path.GetExtension(fileName ?? string.Empty).ToLowerInvariant();
        List<string[]> rows;
        try
        {
            switch (extension)
            {
                case ".json": return FromJson(content);
                case ".xlsx": rows = XlsxReader.Read(content); break;
                case ".csv": rows = CsvReader.Read(Encoding.UTF8.GetString(content)); break;
                case ".tsv": rows = CsvReader.Read(Encoding.UTF8.GetString(content), '\t'); break;
                default: return (new(), new() { $"\"{fileName}\" is not a CSV, TSV, Excel (.xlsx) or JSON file." });
            }
        }
        catch (Exception e) when (e is InvalidDataException or JsonException or System.Xml.XmlException)
        {
            return (new(), new() { $"The file could not be read: {e.Message}" });
        }

        rows = rows.Where(r => r.Any(c => !string.IsNullOrWhiteSpace(c))).ToList();
        if (rows.Count == 0) return (new(), new() { "The file has no rows." });

        var header = rows[0].Select(c => c.Trim().ToLowerInvariant()).ToArray();
        var keyAt = Array.IndexOf(header, "key");
        var valueAt = Array.IndexOf(header, "value");
        if (keyAt < 0 || valueAt < 0)
            return (new(), new() { "The first row must name the columns, with at least \"key\" and \"value\" (and optionally \"kind\" and \"sensitive\")." });
        var kindAt = Array.IndexOf(header, "kind");
        var sensitiveAt = Array.IndexOf(header, "sensitive");

        var fields = new List<TestDataFieldRequest>();
        for (var i = 1; i < rows.Count; i++)
        {
            var row = rows[i];
            var line = i + 1;
            string Cell(int at) => at >= 0 && at < row.Length ? row[at].Trim() : string.Empty;
            var key = Cell(keyAt);
            if (key.Length == 0) { problems.Add($"Row {line}: the key is empty."); continue; }

            var kind = TestDataKind.Static;
            var kindText = Cell(kindAt);
            if (kindText.Length > 0 && !Enum.GetNames<TestDataKind>().Any(n => string.Equals(n, kindText, StringComparison.OrdinalIgnoreCase)))
            {
                problems.Add($"Row {line} (\"{key}\"): kind \"{kindText}\" is not one of {string.Join(", ", Enum.GetNames<TestDataKind>().Select(n => char.ToLowerInvariant(n[0]) + n[1..]))}.");
                continue;
            }
            if (kindText.Length > 0) kind = Enum.Parse<TestDataKind>(kindText, ignoreCase: true);

            var sensitiveText = Cell(sensitiveAt).ToLowerInvariant();
            bool sensitive;
            if (sensitiveText is "" or "false" or "no" or "0") sensitive = false;
            else if (sensitiveText is "true" or "yes" or "1") sensitive = true;
            else { problems.Add($"Row {line} (\"{key}\"): sensitive must be true or false, not \"{Cell(sensitiveAt)}\"."); continue; }

            var value = Cell(valueAt);
            fields.Add(kind is TestDataKind.Generated
                ? new TestDataFieldRequest(key, kind, null, value, null, sensitive)
                : new TestDataFieldRequest(key, kind, value, null, null, sensitive));
        }
        if (fields.Count + problems.Count > MaxFields) problems.Add($"The file has {fields.Count + problems.Count} fields; a data set holds at most {MaxFields}.");
        return (fields, problems);
    }

    private static (List<TestDataFieldRequest>, List<string>) FromJson(byte[] content)
    {
        using var document = JsonDocument.Parse(content);
        if (document.RootElement.ValueKind != JsonValueKind.Object)
            return (new(), new() { "A JSON data set is one object of key to value, such as {\"customer\": \"Ada\"}." });
        var fields = new List<TestDataFieldRequest>();
        var problems = new List<string>();
        foreach (var property in document.RootElement.EnumerateObject())
        {
            var value = property.Value.ValueKind switch
            {
                JsonValueKind.String => property.Value.GetString(),
                JsonValueKind.Number or JsonValueKind.True or JsonValueKind.False => property.Value.GetRawText(),
                _ => null,
            };
            if (value is null) { problems.Add($"\"{property.Name}\": the value must be text, a number or true/false."); continue; }
            fields.Add(new TestDataFieldRequest(property.Name, TestDataKind.Static, value, null, null));
        }
        if (fields.Count + problems.Count > MaxFields) problems.Add($"The file has {fields.Count + problems.Count} fields; a data set holds at most {MaxFields}.");
        return (fields, problems);
    }
}
