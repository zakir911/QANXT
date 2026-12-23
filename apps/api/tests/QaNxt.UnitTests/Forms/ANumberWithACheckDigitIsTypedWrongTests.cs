using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>
/// An IBAN, a card number, a container number, an air waybill and a barcode each end in a check
/// digit so one mistyped digit is caught where it is typed. The designer types the number with
/// one digit wrong and expects it refused. The validators are tested first against published
/// numbers, because a sample that is itself invalid would make a correct application look broken.
/// </summary>
public class ANumberWithACheckDigitIsTypedWrongTests
{
    [Theory]
    [InlineData("GB82WEST12345698765432", true)]   // the IBAN registry's UK example
    [InlineData("DE89370400440532013000", true)]   // the registry's German example
    [InlineData("GB82 WEST 1234 5698 7654 32", true)]
    [InlineData("GB83WEST12345698765432", false)]
    [InlineData("GB82WEST12345698765433", false)]
    [InlineData("1282WEST12345698765432", false)]
    public void IBAN(string value, bool valid) => CheckDigits.IsValidIban(value).Should().Be(valid);

    [Theory]
    [InlineData("4111111111111111", true)]          // the test Visa every gateway documents
    [InlineData("5555 5555 5555 4444", true)]
    [InlineData("378282246310005", true)]
    [InlineData("4111111111111112", false)]
    [InlineData("4111", false)]
    public void Luhn(string value, bool valid) => CheckDigits.IsValidLuhn(value).Should().Be(valid);

    [Theory]
    [InlineData("CSQU3054383", true)]               // the ISO 6346 standard's own example
    [InlineData("MSKU9070323", true)]
    [InlineData("CSQU3054384", false)]
    [InlineData("CSQ3054383", false)]
    public void Container(string value, bool valid) => CheckDigits.IsValidContainerNumber(value).Should().Be(valid);

    [Theory]
    [InlineData("176-12345675", true)]
    [InlineData("02012345675", true)]
    [InlineData("176-12345676", false)]
    public void AirWaybill(string value, bool valid) => CheckDigits.IsValidAirWaybill(value).Should().Be(valid);

    [Theory]
    [InlineData("4006381333931", true)]             // GS1's EAN-13 example
    [InlineData("036000291452", true)]              // a UPC-A
    [InlineData("96385074", true)]                  // an EAN-8
    [InlineData("4006381333932", false)]
    [InlineData("400638133393", false)]
    public void Gtin(string value, bool valid) => CheckDigits.IsValidGtin(value).Should().Be(valid);

    [Theory]
    [InlineData("GB123456782", true)]               // 112 + 82 = 194 = 2 × 97
    [InlineData("123 4567 82", true)]
    [InlineData("GB 999 9999 73", true)]            // 9 × 35 = 315, + 73 = 388 = 4 × 97
    [InlineData("GB123456727", true)]               // the newer series: 112 + 27 + 55 = 194 = 2 × 97
    [InlineData("GB123456783", false)]
    [InlineData("GB12345678", false)]
    public void UK_VAT(string value, bool valid) => CheckDigits.IsValidGbVat(value).Should().Be(valid);

    [Fact]
    public void Every_scheme_an_owner_can_name_has_a_valid_sample_and_a_mistyped_twin()
    {
        // NEG-021: the same proof as the recognised schemes, for every name a `format for` line accepts.
        foreach (var (name, scheme) in DomainKnowledge.SchemesByName)
        {
            Func<string, bool> valid = scheme.Name switch
            {
                "IBAN" => CheckDigits.IsValidIban, "Luhn" => CheckDigits.IsValidLuhn, "ISO 6346" => CheckDigits.IsValidContainerNumber,
                "AWB mod 7" => CheckDigits.IsValidAirWaybill, "GS1" => CheckDigits.IsValidGtin, "UK VAT" => CheckDigits.IsValidGbVat, _ => _ => false
            };
            valid(scheme.Valid).Should().BeTrue($"{name}: {scheme.Valid} must be valid");
            valid(scheme.Mistyped).Should().BeFalse($"{name}: {scheme.Mistyped} must not be");
            scheme.Mistyped.Zip(scheme.Valid).Count(p => p.First != p.Second).Should().Be(1);
        }
    }

    [Fact]
    public void A_format_the_owner_states_is_asked_in_any_domain_whatever_the_field_is_called()
    {
        var design = DesignKnowing(null, "format for Supplier tax reference: gb-vat", Field("taxRef", "Supplier tax reference"));
        var refusal = design.Tests.Single(t => t.Technique == "stated-check-digit");
        refusal.Steps.Should().Contain(s => s.Action == BrowserActionType.Fill && s.Value == "GB123456783");
        refusal.Objective.Should().Contain("The owner stated").And.Contain("UK VAT number");
        design.Tests.Single(t => t.Technique == "happy-path").Steps.Single(s => s.Action == BrowserActionType.Fill).Value.Should().Be("GB123456782");
    }

    [Fact]
    public void A_stated_format_on_a_recognised_field_is_asked_once()
    {
        var design = DesignKnowing("banking", "format for IBAN: iban", Field("iban", "IBAN"));
        design.Tests.Count(t => t.Technique is "stated-check-digit" or "domain-check-digit").Should().Be(1);
        design.Tests.Should().Contain(t => t.Technique == "stated-check-digit");
    }

    [Fact]
    public void A_field_that_may_carry_a_check_digit_with_nothing_stated_needs_review_and_a_box_too_short_says_so()
    {
        DesignKnowing(null, null, Field("vatNo", "VAT number")).Gaps.Should().Contain(g => g.Reason.StartsWith("Needs review") && g.Action.Contains("format for VAT number"));
        DesignKnowing("banking", null, Field("iban", "IBAN")).Gaps.Should().NotContain(g => g.Reason.StartsWith("Needs review") && g.Reason.Contains("check digit"),
            "a field the domain already recognises is asked, not reviewed");
        DesignKnowing(null, "format for VAT number: gb-vat", Field("vatNo", "VAT number")).Gaps.Should().NotContain(g => g.Reason.StartsWith("Needs review"));
        DesignKnowing(null, null, Field("firstName", "First name")).Gaps.Should().NotContain(g => g.Reason.Contains("check digit"));
        var tooShort = DesignKnowing(null, "format for VAT number: gb-vat", Field("vatNo", "VAT number", new() { ["maxlength"] = "5" }));
        tooShort.Tests.Should().NotContain(t => t.Technique == "stated-check-digit");
        tooShort.Gaps.Should().Contain(g => g.Reason.Contains("its own limits refuse the sample"));
    }

    [Fact]
    public void A_format_line_naming_no_known_scheme_is_a_problem_listing_the_ones_there_are()
    {
        var known = ApplicationKnowledge.Parse("format for Postcode: uk-postcode");
        known.Formats.Should().BeEmpty();
        known.Problems.Should().ContainSingle(p => p.Contains("gb-vat") && p.Contains("iban"));
        ApplicationKnowledge.Parse("format for Card: luhn").Formats.Should().ContainKey("Card");
    }

    [Theory]
    [InlineData("banking", "iban", "Payee IBAN")]
    [InlineData("payments", "cardNumber", "Card number")]
    [InlineData("logistics", "containerNo", "Container number")]
    [InlineData("logistics", "awb", "AWB")]
    [InlineData("ecommerce", "gtin", "Barcode (EAN)")]
    public void Each_scheme_s_sample_is_valid_and_its_mistyped_twin_is_not(string domain, string key, string label)
    {
        var scheme = DomainKnowledge.CheckDigitSchemeFor(domain, DomainKnowledge.Words(Field(key, label)))!;
        scheme.Should().NotBeNull();
        Func<string, bool> valid = scheme.Name switch
        {
            "IBAN" => CheckDigits.IsValidIban, "Luhn" => CheckDigits.IsValidLuhn, "ISO 6346" => CheckDigits.IsValidContainerNumber,
            "AWB mod 7" => CheckDigits.IsValidAirWaybill, "GS1" => CheckDigits.IsValidGtin, _ => _ => false
        };
        valid(scheme.Valid).Should().BeTrue($"{scheme.Valid} is the sample a correct application must accept");
        valid(scheme.Mistyped).Should().BeFalse($"{scheme.Mistyped} is the typo it must refuse");
        scheme.Mistyped.Length.Should().Be(scheme.Valid.Length);
        scheme.Mistyped.Zip(scheme.Valid).Count(p => p.First != p.Second).Should().Be(1, "one digit typed wrong is the case the scheme exists for");
    }

    [Fact]
    public void A_container_number_box_gets_a_valid_number_on_the_happy_path_and_a_typo_it_must_refuse()
    {
        var design = Design("logistics", Field("containerNo", "Container number"));
        var refusal = design.Tests.Single(t => t.Technique == "domain-check-digit");
        refusal.Name.Should().Contain("refuses a container number with a wrong check digit in Container number");
        refusal.Steps.Should().Contain(s => s.Action == BrowserActionType.Fill && s.Value == "CSQU3054384");
        refusal.Objective.Should().Contain("ISO 6346");

        design.Tests.Single(t => t.Technique == "happy-path").Steps
            .Single(s => s.Action == BrowserActionType.Fill).Value.Should().Be("CSQU3054383");
    }

    [Theory]
    [InlineData("healthcare", "containerNo", "Container number")]   // a specimen container, not a shipping one
    [InlineData("logistics", "cardholder", "Card holder name")]
    [InlineData("banking", "cardNickname", "Card nickname")]
    [InlineData(null, "iban", "IBAN")]
    public void Nothing_is_added_where_the_field_or_the_business_does_not_hold_that_number(string? domain, string key, string label)
        => Design(domain, Field(key, label)).Tests.Should().NotContain(t => t.Technique == "domain-check-digit");

    [Fact]
    public void A_box_too_short_for_the_number_is_not_given_a_typo_it_could_not_hold()
        => Design("banking", Field("iban", "IBAN", new() { ["maxlength"] = "10" })).Tests
            .Should().NotContain(t => t.Technique == "domain-check-digit");

    private static FormFieldModel Field(string key, string label, Dictionary<string, string>? constraints = null) => new()
    {
        Key = key, Name = key, Label = label, ControlType = "text", HasAssociatedLabel = true,
        Constraints = constraints ?? new(),
        Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Label, Value = label }
    };

    private static FormDesign Design(string? domain, params FormFieldModel[] fields) => DesignKnowing(domain, null, fields);

    private static FormDesign DesignKnowing(string? domain, string? knowledge, params FormFieldModel[] fields)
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
            Array.Empty<CorrelatedEndpoint>(), new TestingProfile { Knowledge = knowledge }, Domain: domain));
    }
}
