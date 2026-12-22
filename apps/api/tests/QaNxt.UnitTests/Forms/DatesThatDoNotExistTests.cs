using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>
/// NEG-015 and NEG-017. A browser's date control will not hold 31 April; a text box will, so
/// only the application stands between a person and a day that does not exist. And 03/04 is a
/// different day in each order, so the order is asked with a day above 12, which can be read
/// one way only. Nothing here guesses the order: a field that does not state it gets a gap.
/// </summary>
public class DatesThatDoNotExistTests
{
    [Theory]
    [InlineData("DD/MM/YYYY", "dd/MM/yyyy")]
    [InlineData("mm/dd/yyyy", "MM/dd/yyyy")]
    [InlineData("YYYY-MM-DD", "yyyy-MM-dd")]
    [InlineData("dd.mm.yyyy", "dd.MM.yyyy")]
    public void The_order_is_read_from_what_the_screen_states(string placeholder, string format)
        => ValueSynthesizer.TextDateFormat(Field("d", "Start date", "text") with { Placeholder = placeholder }).Should().Be(format);

    [Fact]
    public void The_order_is_also_read_from_the_label_and_never_guessed()
    {
        ValueSynthesizer.TextDateFormat(Field("d", "Date of birth (DD/MM/YYYY)", "text")).Should().Be("dd/MM/yyyy");
        ValueSynthesizer.TextDateFormat(Field("d", "Start date", "text")).Should().BeNull();
        ValueSynthesizer.TextDateFormat(Field("d", "Start date", "text") with { Placeholder = "DD/DD/YYYY" }).Should().BeNull("a repeated part is not an order");
        ValueSynthesizer.TextDateFormat(Field("d", "Odd/mm/yyyy", "text")).Should().BeNull("dd inside a word is not a day");
        ValueSynthesizer.TextDateFormat(Field("d", "Date", "date") with { Placeholder = "DD/MM/YYYY" }).Should().BeNull("a date control is filled as yyyy-MM-dd by the browser");
    }

    [Fact]
    public void A_valid_value_is_a_date_in_the_stated_order()
    {
        ValueSynthesizer.Valid(Field("d", "Start date", "text") with { Placeholder = "DD/MM/YYYY" }).Value.Should().Be("15/06/2026");
        ValueSynthesizer.Valid(Field("d", "Date of birth", "text") with { Placeholder = "MM/DD/YYYY" }).Value.Should().Be("06/15/1990");
    }

    [Fact]
    public void Days_that_do_not_exist_are_refused_and_the_leap_day_accepted()
    {
        var design = Design(Field("start", "Start date", "text") with { Placeholder = "DD/MM/YYYY" });
        Typed(design, "impossible-date-feb29").Should().Be("29/02/2027");
        Typed(design, "impossible-date-apr31").Should().Be("31/04/2027");
        Typed(design, "leap-day").Should().Be("29/02/2028");
        Last(design, "impossible-date-feb29").Should().Be(BrowserActionType.AssertFormRejected);
        Last(design, "impossible-date-apr31").Should().Be(BrowserActionType.AssertFormRejected);
        Last(design, "leap-day").Should().Be(BrowserActionType.AssertFormAccepted);
    }

    [Fact]
    public void The_order_is_asked_with_a_day_that_cannot_be_a_month_written_both_ways()
    {
        var design = Design(Field("start", "Start date", "text") with { Placeholder = "DD/MM/YYYY" });
        Typed(design, "day-month-order").Should().Be("13/04/2028");
        Last(design, "day-month-order").Should().Be(BrowserActionType.AssertFormAccepted);
        Typed(design, "day-month-order-swapped").Should().Be("04/13/2028");
        Last(design, "day-month-order-swapped").Should().Be(BrowserActionType.AssertFormRejected);

        var us = Design(Field("start", "Start date", "text") with { Placeholder = "MM/DD/YYYY" });
        Typed(us, "day-month-order").Should().Be("04/13/2028");
        Typed(us, "day-month-order-swapped").Should().Be("13/04/2028");
    }

    [Fact]
    public void A_birth_date_is_asked_about_past_years()
    {
        var design = Design(Field("dob", "Date of birth", "text") with { Placeholder = "DD/MM/YYYY" });
        Typed(design, "leap-day").Should().Be("29/02/2000");
        Typed(design, "impossible-date-feb29").Should().Be("29/02/2001");
    }

    [Fact]
    public void A_date_typed_as_text_gets_no_length_boundaries()
    {
        var design = Design(Field("start", "Start date", "text") with { Placeholder = "DD/MM/YYYY", Constraints = new() { ["maxlength"] = "10" } });
        design.Tests.Should().NotContain(t => t.Technique.StartsWith("maxlength"), "ten letters are not a date of ten characters");
    }

    [Fact]
    public void A_text_date_whose_order_is_not_stated_is_a_named_gap_with_no_date_tests()
    {
        var design = Design(Field("start", "Start date", "text"));
        design.Gaps.Should().Contain(g => g.FieldKey == "start" && g.Missing == "impossible and misreadable dates");
        design.Tests.Should().NotContain(t => t.Technique.StartsWith("impossible-date") || t.Technique.StartsWith("day-month-order") || t.Technique == "leap-day");
        Design(Field("name", "Name", "text")).Gaps.Should().NotContain(g => g.Missing == "impossible and misreadable dates");
    }

    [Fact]
    public void A_date_control_is_asked_whether_the_leap_day_inside_its_range_is_accepted()
    {
        Typed(Design(Field("d", "Start", "date")), "leap-day").Should().Be("2028-02-29");
        Typed(Design(Field("d", "Start", "date") with { Constraints = new() { ["min"] = "2025-03-01", ["max"] = "2031-12-31" } }), "leap-day").Should().Be("2028-02-29");
        Design(Field("d", "Start", "date") with { Constraints = new() { ["min"] = "2025-03-01", ["max"] = "2027-12-31" } })
            .Tests.Should().NotContain(t => t.Technique == "leap-day", "no 29 February falls in that range");
        Design(Field("d", "Start", "date") with { Constraints = new() { ["min"] = "2028-03-01", ["max"] = "2031-12-31" } })
            .Tests.Should().NotContain(t => t.Technique == "leap-day", "2028 is a leap year, but its 29 February is before the earliest allowed day");
        Design(Field("d", "Start", "month")).Tests.Should().NotContain(t => t.Technique == "leap-day");
    }

    private static string Typed(FormDesign design, string technique)
        => design.Tests.Single(t => t.Technique == technique).Steps.Last(s => s.Action == BrowserActionType.Fill).Value!;

    private static BrowserActionType Last(FormDesign design, string technique)
        => design.Tests.Single(t => t.Technique == technique).Steps.First(s => s.Action is BrowserActionType.AssertFormAccepted or BrowserActionType.AssertFormRejected).Action;

    private static FormFieldModel Field(string key, string label, string type) => new()
    {
        Key = key, Name = key, Label = label, ControlType = type, HasAssociatedLabel = true, Constraints = new(),
        Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Label, Value = label }
    };

    private static FormDesign Design(params FormFieldModel[] fields)
    {
        var form = new DiscoveredFormModel
        {
            Key = "f", Name = "Form", Action = "/submit", Method = "post", HasFormElement = true, HasCsrfToken = false,
            NoValidate = false, Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Css, Value = "form" },
            Fields = fields.ToList(),
            Buttons = new() { new FormButtonModel { Label = "Submit", Type = "submit", Role = "submit", Visible = true,
                Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "button", Name = "Submit" } } }
        };
        return FormTestDesigner.Design(new FormDesignContext(Guid.NewGuid(), form, "https://app.test/f", "/f", "Form", false,
            Array.Empty<CorrelatedEndpoint>(), new TestingProfile()));
    }
}
