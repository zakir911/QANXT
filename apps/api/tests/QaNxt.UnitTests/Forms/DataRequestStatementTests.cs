using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>CMP-005: `correct` and `erase` say where a request to correct or erase data must take effect.</summary>
public class DataRequestStatementTests
{
    private static readonly IReadOnlySet<string> Accounts = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "c.okafor" };
    private static OwnerExpectations.Design Plan(string text)
        => OwnerExpectations.Plan(OwnerExpectations.Parse(text), "http://shop.test/", true, Accounts, "c.okafor");

    private const string Correct = "correct /customers/new \"Name\" with \"Town\" = \"Leeds\" press \"Save\" edit \"Edit\" save \"Update\" shows on /customers, /search?q={value}";
    private const string Erase = "erase /customers/new \"Name\" press \"Save\" then \"Remove\" gone from /customers, /report";

    private static JsonElement Value(OwnerExpectations.Design d, string technique)
        => JsonDocument.Parse(d.Tests.Single(t => t.Technique == technique).Steps.Single(s => s.Action == BrowserActionType.AssertDataRequestHonoured).Value!).RootElement;

    [Fact]
    public void A_correction_carries_its_creation_its_edit_its_save_and_its_screens()
    {
        var v = Value(Plan(Correct), "owner-correct");
        v.GetProperty("kind").GetString().Should().Be("correct");
        v.GetProperty("create").GetString().Should().Be("http://shop.test/customers/new");
        v.GetProperty("field").GetString().Should().Be("Name");
        v.GetProperty("with")[0].GetProperty("value").GetString().Should().Be("Leeds");
        v.GetProperty("press").GetString().Should().Be("Save");
        v.GetProperty("edit").GetString().Should().Be("Edit");
        v.GetProperty("save").GetString().Should().Be("Update");
        v.TryGetProperty("erase", out _).Should().BeFalse();
        v.GetProperty("screens").EnumerateArray().Select(s => s.GetString()).Should().Equal("http://shop.test/customers", "http://shop.test/search?q={value}");
        var plain = Value(Plan("correct /c \"Name\" press \"Save\" save \"Save\" shows on /c"), "owner-correct");
        plain.TryGetProperty("edit", out _).Should().BeFalse();
    }

    [Fact]
    public void An_erasure_carries_its_control_and_its_screens()
    {
        var v = Value(Plan(Erase), "owner-erase");
        v.GetProperty("kind").GetString().Should().Be("erase");
        v.GetProperty("erase").GetString().Should().Be("Remove");
        v.TryGetProperty("save", out _).Should().BeFalse();
        v.GetProperty("screens").EnumerateArray().Select(s => s.GetString()).Should().Equal("http://shop.test/customers", "http://shop.test/report");
    }

    [Fact]
    public void A_missing_kind_needs_review_and_close_account_covers_erasure()
    {
        var none = Plan("search /s \"a\" finds \"b\"").Gaps.Select(g => g.Missing).ToList();
        none.Should().Contain(new[] { "requests to correct personal data", "requests to erase personal data" });
        var both = Plan(Correct + "\n" + Erase).Gaps.Select(g => g.Missing).ToList();
        both.Should().NotContain("requests to correct personal data").And.NotContain("requests to erase personal data");
        var closing = Plan("close-account c.okafor on /account press \"Close my account\"").Gaps.Select(g => g.Missing).ToList();
        closing.Should().Contain("requests to correct personal data").And.NotContain("requests to erase personal data");
    }

    [Fact]
    public void Data_requests_are_cleaned_up_like_any_creating_test()
        => Plan(Correct + "\ncleanup /customers?q={value} press \"Delete\"").Tests.Single(t => t.Technique == "owner-correct").Tags.Should().Contain("cleans-up");

    [Theory]
    [InlineData("correct /c Name press \"Save\" save \"Save\" shows on /c", "Write the record's creation")]
    [InlineData("erase /c \"Name\" press \"Save\" then \"Delete\" gone from customers", "List the screens as addresses")]
    [InlineData("erase /c \"Name\" press \"Save\"", "Write it as: erase")]
    [InlineData("correct /c \"Name\" press \"Save\" shows on /c", "Write it as: correct")]
    public void A_line_that_cannot_be_tested_is_a_problem(string line, string why)
        => OwnerExpectations.Parse(line).Problems.Should().ContainSingle(p => p.Reason.StartsWith(why));

    [Fact]
    public void A_screen_named_by_its_shape_is_a_gap()
        => Plan("erase /c \"Name\" press \"Save\" then \"Delete\" gone from /c/{id}").Gaps.Should().ContainSingle(g => g.Missing.StartsWith("an erasure of a record made on /c") && g.Reason.Contains("{placeholder}"));
}
