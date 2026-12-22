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
}
