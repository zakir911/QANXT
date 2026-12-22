using System.IO.Compression;
using System.Xml.Linq;
using FluentAssertions;
using QaNxt.Application.Reporting;
using Xunit;

namespace QaNxt.UnitTests.Reporting;

/// <summary>
/// The workbook writer has no dependency, so what Excel needs is asserted from the parts: the
/// package parts exist, numbers are numbers, text is inline text and never a formula, the header
/// is bold, frozen and filtered, and characters XML cannot carry are gone.
/// </summary>
public class XlsxWriterTests
{
    private static readonly XNamespace M = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

    private static (ZipArchive Zip, XDocument Sheet) Open(byte[] bytes, int sheet = 1)
    {
        var zip = new ZipArchive(new MemoryStream(bytes));
        using var stream = zip.GetEntry($"xl/worksheets/sheet{sheet}.xml")!.Open();
        return (zip, XDocument.Load(stream));
    }

    private static XElement Cell(XDocument sheet, string reference) => sheet.Descendants(M + "c").Single(c => (string?)c.Attribute("r") == reference);

    [Fact]
    public void The_package_carries_every_part_excel_needs()
    {
        var (zip, _) = Open(XlsxWriter.Write(new[] { new XlsxSheet("A", new[] { "x" }, Array.Empty<IReadOnlyList<object?>>()), new XlsxSheet("B", new[] { "y" }, Array.Empty<IReadOnlyList<object?>>()) }));
        zip.Entries.Select(e => e.FullName).Should().BeEquivalentTo(
            "[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml",
            "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml");
    }

    [Fact]
    public void Numbers_are_numbers_text_is_inline_text_and_a_formula_from_the_application_stays_text()
    {
        var rows = new List<IReadOnlyList<object?>> { new object?[] { 42, 3.5m, "=HYPERLINK(\"http://evil.test\",\"x\")", null, true } };
        var (_, sheet) = Open(XlsxWriter.Write(new[] { new XlsxSheet("S", new[] { "n", "d", "t", "e", "b" }, rows) }));
        Cell(sheet, "A2").Element(M + "v")!.Value.Should().Be("42");
        Cell(sheet, "A2").Attribute("t").Should().BeNull("a number is written as a number so it sums");
        Cell(sheet, "B2").Element(M + "v")!.Value.Should().Be("3.5");
        var text = Cell(sheet, "C2");
        text.Attribute("t")!.Value.Should().Be("inlineStr");
        text.Descendants(M + "f").Should().BeEmpty("nothing the application wrote is ever a formula");
        text.Value.Should().Be("=HYPERLINK(\"http://evil.test\",\"x\")");
        sheet.Descendants(M + "c").Should().NotContain(c => (string?)c.Attribute("r") == "D2", "an empty value is an empty cell");
        Cell(sheet, "E2").Value.Should().Be("Yes");
    }

    [Fact]
    public void The_header_is_bold_frozen_and_filtered_over_every_row()
    {
        var rows = Enumerable.Range(0, 3).Select(i => (IReadOnlyList<object?>)new object?[] { i, "x" }).ToList();
        var (_, sheet) = Open(XlsxWriter.Write(new[] { new XlsxSheet("S", new[] { "one", "two" }, rows) }));
        Cell(sheet, "A1").Attribute("s")!.Value.Should().Be("1");
        Cell(sheet, "A2").Attribute("s").Should().BeNull();
        sheet.Descendants(M + "pane").Single().Attribute("state")!.Value.Should().Be("frozen");
        sheet.Descendants(M + "autoFilter").Single().Attribute("ref")!.Value.Should().Be("A1:B4");
    }

    [Fact]
    public void Characters_xml_cannot_carry_are_dropped_and_markup_is_escaped()
    {
        var rows = new List<IReadOnlyList<object?>> { new object?[] { "a\u0001b\u0008c <tag> & \"q\"\nline" } };
        var (_, sheet) = Open(XlsxWriter.Write(new[] { new XlsxSheet("S", new[] { "t" }, rows) }));
        Cell(sheet, "A2").Value.Should().Be("abc <tag> & \"q\"\nline");
    }

    [Fact]
    public void A_cell_longer_than_excel_holds_is_cut_and_says_so()
    {
        var text = XlsxWriter.Text(new string('x', 40_000));
        text.Length.Should().BeLessOrEqualTo(32_767);
        text.Should().EndWith("[cut to Excel's cell limit]");
        XlsxWriter.Text("short").Should().Be("short");
    }

    [Theory]
    [InlineData(0, "A")]
    [InlineData(25, "Z")]
    [InlineData(26, "AA")]
    [InlineData(701, "ZZ")]
    [InlineData(702, "AAA")]
    public void Columns_are_lettered_as_excel_letters_them(int index, string letters) => XlsxWriter.Column(index).Should().Be(letters);

    [Fact]
    public void Sheet_names_lose_characters_excel_refuses_are_cut_to_31_and_never_repeat()
    {
        XlsxWriter.UniqueNames(new[] { "Q1/Q2 [draft]", "Tests", "tests", "", new string('n', 40) })
            .Should().Equal("Q1Q2 draft", "Tests", "tests (2)", "Sheet", new string('n', 31));
    }
}
