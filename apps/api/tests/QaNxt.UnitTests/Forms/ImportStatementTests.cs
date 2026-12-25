using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>FUN-068 / INT-020: `import` names an import screen, its file field and columns, and
/// where imported rows show; late files always need review because no line states a schedule.</summary>
public class ImportStatementTests
{
    private static readonly IReadOnlySet<string> Accounts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static OwnerExpectations.Design Plan(string text)
        => OwnerExpectations.Plan(OwnerExpectations.Parse(text), "http://shop.test/", true, Accounts, "c.okafor");

    private const string Line = "import /customers/import \"Customer file\" press \"Import\" columns \"Name\", \"Email\", \"Amount\" shows on /customers bad \"email\" = \"nobody\"";

    [Fact]
    public void The_test_carries_the_screen_the_columns_and_the_bad_value()
    {
        var test = Plan(Line).Tests.Single();
        test.Technique.Should().Be("owner-import");
        test.Tags.Should().Contain("destructive");
        var v = JsonDocument.Parse(test.Steps.Single(s => s.Action == BrowserActionType.AssertImportHandlesFiles).Value!).RootElement;
        v.GetProperty("screen").GetString().Should().Be("http://shop.test/customers/import");
        v.GetProperty("field").GetString().Should().Be("Customer file");
        v.GetProperty("press").GetString().Should().Be("Import");
        v.GetProperty("shows").GetString().Should().Be("http://shop.test/customers");
        v.GetProperty("columns").EnumerateArray().Select(c => c.GetString()).Should().Equal("Name", "Email", "Amount");
        v.GetProperty("bad").GetProperty("column").GetString().Should().Be("Email", "the column is named as the line's columns spell it");
        v.GetProperty("bad").GetProperty("value").GetString().Should().Be("nobody");
        var plain = JsonDocument.Parse(Plan("import /i \"F\" press \"Go\" columns \"A\" shows on /a").Tests.Single().Steps.Single().Value!).RootElement;
        (plain.TryGetProperty("bad", out var bad) ? bad.ValueKind : JsonValueKind.Null).Should().Be(JsonValueKind.Null);
    }

    [Fact]
    public void Late_files_always_need_review_and_no_import_line_needs_review()
    {
        Plan(Line).Gaps.Should().ContainSingle(g => g.Missing == "a file that arrives after its cut-off" && g.Status == CoverageGapStatus.HumanRequired && g.Reason.StartsWith("Needs review"));
        Plan(Line).Gaps.Should().NotContain(g => g.Missing.StartsWith("importing files"));
        var none = Plan("search /x \"a\" finds \"b\"").Gaps;
        none.Should().ContainSingle(g => g.Missing == "importing files: valid, with bad rows, duplicate, empty, malformed and late" && g.Reason.StartsWith("Needs review"));
        none.Should().NotContain(g => g.Missing == "a file that arrives after its cut-off");
    }

    [Theory]
    [InlineData("import /i \"F\" press \"Go\" columns A, B shows on /a", "Write the import's columns in quotes")]
    [InlineData("import /i \"F\" press \"Go\" columns \"A\" shows on customers", "Name the screen where imported records show")]
    [InlineData("import /i \"F\" press \"Go\" columns \"A\" shows on /a bad \"B\" = \"x\"", "The bad value is for \"B\"")]
    [InlineData("import /i \"F\" columns \"A\" shows on /a", "Write it as: import")]
    public void A_line_that_cannot_be_tested_is_a_problem(string line, string why)
        => OwnerExpectations.Parse(line).Problems.Should().ContainSingle(p => p.Reason.StartsWith(why));

    [Fact]
    public void A_screen_named_by_its_shape_is_a_gap()
        => Plan("import /i/{id} \"F\" press \"Go\" columns \"A\" shows on /a").Gaps.Should().ContainSingle(g => g.Missing == "the import on /i/{id}" && g.Reason.Contains("{placeholder}"));
}
