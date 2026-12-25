using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>DAT-014: `dates` names a dated record and a report filtered by {from} and {to}.
/// DAT-013: `total` names a figure and the raw records it must add up to.</summary>
public class ReportStatementTests
{
    private static readonly IReadOnlySet<string> Accounts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static OwnerExpectations.Design Plan(string text)
        => OwnerExpectations.Plan(OwnerExpectations.Parse(text), "http://shop.test/", true, Accounts, "c.okafor");

    private const string Dates = "dates /orders/new \"Customer\" date \"Order date\" with \"Amount\" = \"5\" press \"Save\" report /reports/orders?from={from}&to={to}";
    private const string Total = "total \"Total\" on /reports/sales equals sum of \"orders[].amount\" in /api/orders";

    [Fact]
    public void Dates_carries_the_creation_the_date_field_and_the_report()
    {
        var test = Plan(Dates).Tests.Single();
        test.Technique.Should().Be("owner-dates");
        var v = JsonDocument.Parse(test.Steps.Single(s => s.Action == BrowserActionType.AssertDateBoundaryCounted).Value!).RootElement;
        v.GetProperty("create").GetString().Should().Be("http://shop.test/orders/new");
        v.GetProperty("field").GetString().Should().Be("Customer");
        v.GetProperty("date").GetString().Should().Be("Order date");
        v.GetProperty("with").EnumerateArray().Single().GetProperty("field").GetString().Should().Be("Amount");
        v.GetProperty("press").GetString().Should().Be("Save");
        v.GetProperty("report").GetString().Should().Be("http://shop.test/reports/orders?from={from}&to={to}");
    }

    [Fact]
    public void Total_carries_the_figure_the_screen_and_the_records()
    {
        var v = JsonDocument.Parse(Plan(Total).Tests.Single(t => t.Technique == "owner-total").Steps.Single(s => s.Action == BrowserActionType.AssertRawTotal).Value!).RootElement;
        v.GetProperty("screen").GetString().Should().Be("http://shop.test/reports/sales");
        v.GetProperty("figure").GetString().Should().Be("Total");
        v.GetProperty("source").GetString().Should().Be("http://shop.test/api/orders");
        v.GetProperty("field").GetString().Should().Be("orders[].amount");
        var other = JsonDocument.Parse(Plan("total \"Total\" on /r equals sum of \"[].a\" in https://ledger.test/api").Tests.Single().Steps.Single().Value!).RootElement;
        other.GetProperty("source").GetString().Should().Be("https://ledger.test/api", "another system's address is kept as written");
    }

    [Fact]
    public void Each_kind_not_stated_needs_review()
    {
        const string d = "report date filters at a period's boundary and across time zones", t = "report totals recalculated from the raw records";
        Plan("search /x \"a\" finds \"b\"").Gaps.Select(g => g.Missing).Should().Contain(d).And.Contain(t);
        Plan(Dates).Gaps.Select(g => g.Missing).Should().NotContain(d).And.Contain(t);
        Plan(Total).Gaps.Select(g => g.Missing).Should().Contain(d).And.NotContain(t);
    }

    [Theory]
    [InlineData("dates /o \"C\" date \"D\" press \"Save\" report /r?on={from}", "Write the report as an address with {from} and {to}")]
    [InlineData("dates /o \"C\" date \"D\" press \"Save\" report reports?from={from}&to={to}", "Write the report as an address with {from} and {to}")]
    [InlineData("dates /o \"C\" date \"D\" press Save report /r?from={from}&to={to}", "Write the record's creation")]
    [InlineData("total \"Total\" on sales equals sum of \"[].a\" in /api", "Name the screen showing the total")]
    [InlineData("total \"Total\" on /r equals sum of \"amount\" in /api", "Write the field to add up")]
    [InlineData("total \"Total\" on /r equals sum of \"[].a\" in ledger", "Name where the records are read from")]
    [InlineData("total \"Total\" on /r", "Write it as: total")]
    public void A_line_that_cannot_be_tested_is_a_problem(string line, string why)
        => OwnerExpectations.Parse(line).Problems.Should().ContainSingle(p => p.Reason.StartsWith(why));

    [Fact]
    public void A_screen_named_by_its_shape_is_a_gap_but_the_dates_are_not()
    {
        Plan("dates /orders/{id}/new \"C\" date \"D\" press \"Save\" report /r?from={from}&to={to}").Gaps.Should().ContainSingle(g => g.Missing.StartsWith("a record dated on a boundary") && g.Reason.Contains("{placeholder}"));
        Plan("total \"Total\" on /accounts/{id} equals sum of \"[].a\" in /api").Gaps.Should().ContainSingle(g => g.Missing.StartsWith("Total on /accounts/{id}") && g.Reason.Contains("{placeholder}"));
    }
}
