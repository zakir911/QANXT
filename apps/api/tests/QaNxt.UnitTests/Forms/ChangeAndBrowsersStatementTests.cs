using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>SAN-002: `change "CR-42" ...` states what a change request expects.
/// CBR-005: `browsers /screen tolerance Npx [reference b]` states the layout difference allowed between browsers.</summary>
public class ChangeAndBrowsersStatementTests
{
    private static readonly IReadOnlySet<string> Accounts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static OwnerExpectations.Design Plan(string text)
        => OwnerExpectations.Plan(OwnerExpectations.Parse(text), "http://shop.test/", true, Accounts, "c.okafor");
    private static JsonElement Value(DesignedTest t) => JsonDocument.Parse(t.Steps.Single().Value!).RootElement;

    private const string Change = "change \"CR-42\" /quote with \"Amount\" = \"120\", \"Term\" = \"12\" press \"Get quote\" shows \"Monthly £10.00\", \"Total £120.00\" on /quotes";

    [Fact]
    public void A_change_carries_its_data_its_control_its_expectations_and_its_tag()
    {
        var test = Plan(Change).Tests.Single();
        test.Technique.Should().Be("owner-change");
        test.Priority.Should().Be(TestPriority.Critical);
        test.Tags.Should().Contain("change:CR-42").And.NotContain("cleans-up");
        var v = Value(test);
        v.GetProperty("ref").GetString().Should().Be("CR-42");
        v.GetProperty("screen").GetString().Should().Be("http://shop.test/quote");
        v.GetProperty("with").EnumerateArray().Select(w => $"{w.GetProperty("field").GetString()}={w.GetProperty("value").GetString()}").Should().Equal("Amount=120", "Term=12");
        v.GetProperty("press").GetString().Should().Be("Get quote");
        v.GetProperty("shows").EnumerateArray().Select(s => s.GetString()).Should().Equal("Monthly £10.00", "Total £120.00");
        v.GetProperty("on").GetString().Should().Be("http://shop.test/quotes");
        var bare = Value(Plan("change \"CR-7\" /x press \"Go\" shows \"Done\"").Tests.Single());
        bare.GetProperty("with").GetArrayLength().Should().Be(0);
        bare.TryGetProperty("on", out _).Should().BeFalse();
    }

    [Fact]
    public void A_layout_statement_carries_its_screen_tolerance_and_reference()
    {
        var v = Value(Plan("browsers /orders tolerance 8px").Tests.Single(t => t.Technique == "cross-browser-layout"));
        v.GetProperty("screen").GetString().Should().Be("http://shop.test/orders");
        v.GetProperty("tolerance").GetInt32().Should().Be(8);
        v.GetProperty("reference").GetString().Should().Be("chromium");
        Value(Plan("browsers /orders tolerance 4 px reference Firefox").Tests.Single()).GetProperty("reference").GetString().Should().Be("firefox");
    }

    [Fact]
    public void Without_lines_both_need_review_and_with_them_neither_does()
    {
        var none = Plan("search /s \"a\" finds \"b\"").Gaps.Select(g => g.Missing).ToList();
        none.Should().Contain(new[] { "the expected behaviour of a new or changed feature", "the layout differences allowed between browsers" });
        var both = Plan(Change + "\nbrowsers /orders tolerance 8px").Gaps.Select(g => g.Missing).ToList();
        both.Should().NotContain("the expected behaviour of a new or changed feature").And.NotContain("the layout differences allowed between browsers");
    }

    [Theory]
    [InlineData("change \"CR-1\" /x with Amount = 1 press \"Go\" shows \"Done\"", "Write the valid data as with")]
    [InlineData("change \"CR-1\" /x press \"Go\" shows Done", "Write what the change must show in quotes")]
    [InlineData("change \"CR-1\" /x press \"Go\" shows \"Done\" on quotes", "Name the screen the change shows on")]
    [InlineData("change \"CR-1\" /x press \"Go\" shows \"A\"\nchange \"cr-1\" /y press \"Go\" shows \"B\"", "cr-1 is already stated")]
    [InlineData("browsers /x tolerance 500px", "A tolerance above 200px")]
    [InlineData("browsers /x tolerance 5px reference edge", "The reference browser is one of")]
    [InlineData("browsers /x", "Write it as: browsers")]
    [InlineData("change CR-1 /x press \"Go\" shows \"A\"", "Write it as: change")]
    public void A_line_that_cannot_be_tested_is_a_problem(string text, string why)
        => OwnerExpectations.Parse(text).Problems.Should().ContainSingle(p => p.Reason.StartsWith(why));

    [Fact]
    public void Screens_named_by_their_shape_are_gaps()
    {
        Plan("change \"CR-1\" /quotes/{id} press \"Go\" shows \"A\"").Gaps.Should().ContainSingle(g => g.Missing == "what CR-1 expects on /quotes/{id}");
        Plan("change \"CR-1\" /q press \"Go\" shows \"A\" on /quotes/{id}").Tests.Should().BeEmpty();
        Plan("browsers /orders/{id} tolerance 8px").Gaps.Should().ContainSingle(g => g.Missing == "the layout of /orders/{id} across browsers");
    }
}
