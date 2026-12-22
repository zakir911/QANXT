using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Projects;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>
/// A project names its business domain, and the form designer adds what a tester from that
/// business checks without being told: a negative payment, a date of birth next year, a parcel
/// that weighs nothing. Only what is true of practically every application in the business is
/// asked; each case below is paired with the field or domain where it must not be.
/// </summary>
public class TheProjectsDomainAddsWhatItsTestersCheckTests
{
    private static FormFieldModel Field(string key, string label, string type, Dictionary<string, string>? constraints = null, string? value = null) => new()
    {
        Key = key, Name = key, Label = label, ControlType = type, HasAssociatedLabel = true, DefaultValue = value,
        Constraints = constraints ?? new(),
        Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Label, Value = label }
    };

    private static FormDesign Design(string? domain, params FormFieldModel[] fields)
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
            Array.Empty<CorrelatedEndpoint>(), new TestingProfile(), Domain: domain));
    }

    private static List<DesignedTest> DomainTests(FormDesign design)
        => design.Tests.Where(t => t.Technique.StartsWith("domain-")).ToList();

    [Fact]
    public void A_bank_transfer_refuses_a_negative_and_a_zero_amount_and_its_IBAN_box_gets_an_IBAN()
    {
        var design = Design("banking", Field("transferAmount", "Transfer amount", "number"), Field("iban", "Payee IBAN", "text"),
            Field("adjustment", "Adjustment", "number"));

        var tests = DomainTests(design);
        tests.Select(t => (t.FieldKey, t.Technique)).Should().BeEquivalentTo(new[]
        {
            ("transferAmount", "domain-negative-amount"), ("transferAmount", "domain-zero-amount"),
            // The IBAN box is asked to refuse an IBAN with a wrong check digit, see
            // ANumberWithACheckDigitIsTypedWrongTests.
            ("iban", "domain-check-digit")
        });
        var negative = tests.Single(t => t.Technique == "domain-negative-amount");
        negative.Name.Should().Contain("refuses a negative amount in Transfer amount (Banking)");
        negative.Objective.Should().StartWith("In banking, an amount entered here is never negative");
        negative.Tags.Should().Contain("domain:banking");
        negative.Steps.Should().Contain(s => s.Action == BrowserActionType.Fill && s.Value == "-50");

        var happy = design.Tests.Single(t => t.Technique == "happy-path");
        happy.Steps.Single(s => s.Action == BrowserActionType.Fill && s.Target!.Value == "Payee IBAN").Value.Should().Be("GB82WEST12345698765432");
    }

    [Fact]
    public void Without_a_domain_or_with_Other_nothing_is_added_and_the_IBAN_box_is_filled_as_before()
    {
        foreach (var domain in new string?[] { null, BusinessDomains.Other })
        {
            var design = Design(domain, Field("transferAmount", "Transfer amount", "number"), Field("iban", "Payee IBAN", "text"));
            DomainTests(design).Should().BeEmpty();
            design.Tests.Single(t => t.Technique == "happy-path").Steps
                .Single(s => s.Action == BrowserActionType.Fill && s.Target!.Value == "Payee IBAN").Value.Should().NotBe("GB82WEST12345698765432");
        }
    }

    /// <summary>The demo bank's payment amount is a plain text box with nothing in it.</summary>
    [Fact]
    public void A_plain_text_box_named_as_an_amount_is_asked_too()
        => DomainTests(Design("banking", Field("amount", "Amount (£)", "text"))).Select(t => t.Technique)
            .Should().Equal("domain-negative-amount");

    [Fact]
    public void An_amount_that_declares_its_minimum_is_left_to_the_boundary_tests()
        => DomainTests(Design("banking", Field("amount", "Amount", "number", new() { ["min"] = "0.01" }))).Should().BeEmpty();

    [Fact]
    public void A_price_in_a_shop_refuses_a_negative_value_but_is_not_a_payment_so_zero_is_not_asked()
        => DomainTests(Design("ecommerce", Field("price", "Price", "number"))).Select(t => t.Technique)
            .Should().Equal("domain-negative-amount");

    [Fact]
    public void A_clinic_refuses_a_date_of_birth_in_the_future_and_a_carrier_does_not_ask()
    {
        var clinic = DomainTests(Design("healthcare", Field("dob", "Date of birth", "date"), Field("age", "Age", "number")));
        clinic.Select(t => t.Technique).Should().BeEquivalentTo(new[] { "domain-future-birth", "domain-negative-age", "domain-impossible-age" });
        var birth = clinic.Single(t => t.Technique == "domain-future-birth");
        DateOnly.Parse(birth.Steps.Single(s => s.Action == BrowserActionType.Fill && s.Target!.Value == "Date of birth").Value!)
            .Should().BeAfter(DateOnly.FromDateTime(DateTime.UtcNow));

        DomainTests(Design("logistics", Field("dob", "Date of birth", "date"))).Should().BeEmpty();
        DomainTests(Design("healthcare", Field("dob", "Date of birth", "date", new() { ["max"] = "2026-12-22" }))).Should().BeEmpty();
    }

    [Fact]
    public void A_shipment_refuses_a_negative_or_zero_weight_and_a_negative_quantity()
    {
        var tests = DomainTests(Design("logistics", Field("weightKg", "Weight (kg)", "number"), Field("qty", "Quantity", "number"),
            Field("weightChange", "Weight change", "number")));
        tests.Select(t => (t.FieldKey, t.Technique)).Should().BeEquivalentTo(new[]
        {
            ("weightKg", "domain-negative-measure"), ("weightKg", "domain-zero-measure"), ("qty", "domain-negative-quantity")
        });
    }

    [Fact]
    public void A_threshold_is_only_called_a_percentage_when_it_already_holds_one()
    {
        DomainTests(Design("identity", Field("liveness", "Liveliness threshold", "number", value: "85"))).Select(t => t.Technique)
            .Should().Equal("domain-over-percent");
        DomainTests(Design("identity", Field("liveness", "Liveliness threshold", "number", value: "0.85"))).Should().BeEmpty();
        DomainTests(Design("identity", Field("liveness", "Liveliness threshold", "range", new() { ["min"] = "50", ["max"] = "100" }, "85"))).Should().BeEmpty();
    }
}
