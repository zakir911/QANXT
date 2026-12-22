using System.Globalization;
using System.IO.Compression;
using System.Security;
using System.Text;

namespace QaNxt.Application.Reporting;

/// <summary>One worksheet: a header row and the rows under it.</summary>
public sealed record XlsxSheet(string Name, IReadOnlyList<string> Header, IReadOnlyList<IReadOnlyList<object?>> Rows);

/// <summary>A file the API hands back as a download.</summary>
public sealed record ExportedFile(byte[] Content, string ContentType, string FileName);

/// <summary>
/// Writes an Excel workbook (Office Open XML) with no dependency: a zip of a few XML parts.
/// </summary>
/// <remarks>
/// Each sheet has a bold, frozen header row with a filter on it. Numbers are written as numbers
/// so they sum and sort; everything else is an inline string. An inline string is never a
/// formula, so a finding title such as <c>=HYPERLINK(...)</c> from the application under test is
/// shown as text and never evaluated, which a CSV opened in Excel cannot promise. Characters XML
/// cannot carry are dropped, and a cell is cut to Excel's 32,767-character limit with the cut
/// stated in the cell.
/// </remarks>
public static class XlsxWriter
{
    public const string ContentType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    private const int CellLimit = 32_767;

    public static byte[] Write(IReadOnlyList<XlsxSheet> sheets)
    {
        if (sheets.Count == 0) throw new ArgumentException("A workbook needs at least one sheet.", nameof(sheets));
        var names = UniqueNames(sheets.Select(s => s.Name));
        using var buffer = new MemoryStream();
        using (var zip = new ZipArchive(buffer, ZipArchiveMode.Create, leaveOpen: true))
        {
            Part(zip, "[Content_Types].xml",
                "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
                + "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">"
                + "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>"
                + "<Default Extension=\"xml\" ContentType=\"application/xml\"/>"
                + "<Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/>"
                + "<Override PartName=\"/xl/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml\"/>"
                + string.Concat(Enumerable.Range(1, sheets.Count).Select(i =>
                    $"<Override PartName=\"/xl/worksheets/sheet{i}.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>"))
                + "</Types>");
            Part(zip, "_rels/.rels",
                "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
                + "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">"
                + "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/>"
                + "</Relationships>");
            Part(zip, "xl/workbook.xml",
                "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
                + "<workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><sheets>"
                + string.Concat(names.Select((n, i) => $"<sheet name=\"{Escape(n)}\" sheetId=\"{i + 1}\" r:id=\"rId{i + 1}\"/>"))
                + "</sheets></workbook>");
            Part(zip, "xl/_rels/workbook.xml.rels",
                "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
                + "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">"
                + string.Concat(Enumerable.Range(1, sheets.Count).Select(i =>
                    $"<Relationship Id=\"rId{i}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet{i}.xml\"/>"))
                + $"<Relationship Id=\"rId{sheets.Count + 1}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>"
                + "</Relationships>");
            Part(zip, "xl/styles.xml",
                "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
                + "<styleSheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">"
                + "<fonts count=\"2\"><font><sz val=\"11\"/><name val=\"Calibri\"/></font><font><b/><sz val=\"11\"/><name val=\"Calibri\"/></font></fonts>"
                + "<fills count=\"2\"><fill><patternFill patternType=\"none\"/></fill><fill><patternFill patternType=\"gray125\"/></fill></fills>"
                + "<borders count=\"1\"><border><left/><right/><top/><bottom/><diagonal/></border></borders>"
                + "<cellStyleXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\"/></cellStyleXfs>"
                + "<cellXfs count=\"2\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\"/>"
                + "<xf numFmtId=\"0\" fontId=\"1\" fillId=\"0\" borderId=\"0\" xfId=\"0\" applyFont=\"1\"/></cellXfs>"
                + "<cellStyles count=\"1\"><cellStyle name=\"Normal\" xfId=\"0\" builtinId=\"0\"/></cellStyles>"
                + "</styleSheet>");
            for (var i = 0; i < sheets.Count; i++) Part(zip, $"xl/worksheets/sheet{i + 1}.xml", Sheet(sheets[i]));
        }
        return buffer.ToArray();
    }

    private static string Sheet(XlsxSheet sheet)
    {
        var columns = Math.Max(1, Math.Max(sheet.Header.Count, sheet.Rows.Count == 0 ? 0 : sheet.Rows.Max(r => r.Count)));
        var xml = new StringBuilder("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
            + "<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">"
            + "<sheetViews><sheetView workbookViewId=\"0\"><pane ySplit=\"1\" topLeftCell=\"A2\" activePane=\"bottomLeft\" state=\"frozen\"/></sheetView></sheetViews>"
            + "<cols>");
        for (var c = 0; c < columns; c++)
        {
            var widest = new[] { c < sheet.Header.Count ? sheet.Header[c] : "" }
                .Concat(sheet.Rows.Take(200).Select(r => c < r.Count ? Text(r[c]) : "")).Max(t => t.Length);
            xml.Append($"<col min=\"{c + 1}\" max=\"{c + 1}\" width=\"{Math.Clamp(widest + 2, 8, 80)}\" customWidth=\"1\"/>");
        }
        xml.Append("</cols><sheetData>");
        xml.Append(Row(1, sheet.Header.Cast<object?>().ToList(), bold: true));
        for (var r = 0; r < sheet.Rows.Count; r++) xml.Append(Row(r + 2, sheet.Rows[r], bold: false));
        xml.Append("</sheetData>");
        xml.Append($"<autoFilter ref=\"A1:{Column(columns - 1)}{sheet.Rows.Count + 1}\"/>");
        xml.Append("</worksheet>");
        return xml.ToString();
    }

    private static string Row(int number, IReadOnlyList<object?> cells, bool bold)
    {
        var xml = new StringBuilder($"<row r=\"{number}\">");
        for (var c = 0; c < cells.Count; c++)
        {
            var reference = $"{Column(c)}{number}";
            var style = bold ? " s=\"1\"" : "";
            switch (cells[c])
            {
                case null: break;
                case int or long or short or byte or double or float or decimal when !bold:
                    var number_ = Convert.ToDouble(cells[c], CultureInfo.InvariantCulture);
                    if (double.IsFinite(number_)) { xml.Append($"<c r=\"{reference}\"{style}><v>{number_.ToString("R", CultureInfo.InvariantCulture)}</v></c>"); break; }
                    goto default;
                default:
                    var text = Text(cells[c]);
                    if (text.Length == 0) break;
                    xml.Append($"<c r=\"{reference}\" t=\"inlineStr\"{style}><is><t xml:space=\"preserve\">{Escape(text)}</t></is></c>");
                    break;
            }
        }
        return xml.Append("</row>").ToString();
    }

    public static string Text(object? value)
    {
        var text = value switch
        {
            null => "",
            DateTimeOffset at => at.UtcDateTime.ToString("yyyy-MM-dd HH:mm:ss 'UTC'", CultureInfo.InvariantCulture),
            DateTime at => at.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture),
            bool b => b ? "Yes" : "No",
            IFormattable f => f.ToString(null, CultureInfo.InvariantCulture),
            _ => value.ToString() ?? ""
        };
        var clean = new StringBuilder(text.Length);
        foreach (var ch in text)
            if (ch is '\t' or '\n' or '\r' || (ch >= 0x20 && ch != 0xFFFE && ch != 0xFFFF)) clean.Append(ch);
        if (clean.Length > CellLimit)
        {
            const string cut = " … [cut to Excel's cell limit]";
            clean.Length = CellLimit - cut.Length;
            if (char.IsHighSurrogate(clean[^1])) clean.Length--;
            clean.Append(cut);
        }
        return clean.ToString();
    }

    public static string Column(int index)
    {
        var name = "";
        for (index++; index > 0; index = (index - 1) / 26) name = (char)('A' + (index - 1) % 26) + name;
        return name;
    }

    public static IReadOnlyList<string> UniqueNames(IEnumerable<string> names)
    {
        var used = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var result = new List<string>();
        foreach (var raw in names)
        {
            var name = new string((raw ?? "").Where(ch => ch is not ('[' or ']' or ':' or '*' or '?' or '/' or '\\')).ToArray()).Trim().Trim('\'');
            if (name.Length == 0) name = "Sheet";
            if (name.Length > 31) name = name[..31];
            var candidate = name;
            for (var n = 2; !used.Add(candidate); n++) candidate = $"{(name.Length > 27 ? name[..27] : name)} ({n})";
            result.Add(candidate);
        }
        return result;
    }

    private static string Escape(string text) => SecurityElement.Escape(text) ?? "";

    private static void Part(ZipArchive zip, string path, string content)
    {
        using var stream = zip.CreateEntry(path, CompressionLevel.Optimal).Open();
        var bytes = new UTF8Encoding(false).GetBytes(content);
        stream.Write(bytes, 0, bytes.Length);
    }
}
