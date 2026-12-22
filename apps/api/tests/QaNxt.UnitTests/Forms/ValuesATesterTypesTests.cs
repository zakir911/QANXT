using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>
/// Values a tester types by hand that the designer did not: numbers as people and other
/// programs write them, the 32- and 64-bit edges, right-to-left and combining text, HTML
/// entities, plus-tagged and subdomain email addresses, and javascript: and data: web
/// addresses. Each test asks only what can be decided without the owner: numbers and text
/// handled cleanly, deliverable addresses accepted, script-running addresses refused.
/// </summary>
public class ValuesATesterTypesTests
{
    [Fact]
    public void A_number_box_gets_exponent_zeros_and_overflow_values_but_not_letters_it_cannot_hold()
    {
        var values = Values(Design(Field("qty", "Quantity", "number")), "number:");

        values.Should().ContainKeys("number:exponent", "number:leading-zeros", "number:negative-zero", "number:int32-overflow", "number:int64-overflow");
        values["number:int32-overflow"].Should().Be("2147483648");
        values["number:int64-overflow"].Should().Be("9223372036854775808");
        values.Should().NotContainKeys("number:letters", "number:thousands-separator", "number:comma-decimal", "number:plus-sign");
    }

    [Fact]
    public void A_text_box_that_holds_an_amount_also_gets_letters_and_both_separators()
    {
        var values = Values(Design(Field("amount", "Amount", "decimal")), "number:");
        values["number:thousands-separator"].Should().Be("1,000");
        values["number:comma-decimal"].Should().Be("1.000,50");
        values["number:plus-sign"].Should().Be("+5");
        values.Should().ContainKey("number:letters");
    }

    [Fact]
    public void Number_values_are_asked_only_to_be_handled_cleanly()
    {
        var test = Design(Field("amount", "Amount", "decimal")).Tests.Single(t => t.Technique == "number:thousands-separator");
        test.Steps.Last().Action.Should().Be(BrowserActionType.AssertNoServerError, "whether 1,000 is a thousand is the application's decision");
    }

    [Fact]
    public void Free_text_gets_right_to_left_combining_and_entity_text()
    {
        var techniques = Design(Field("name", "Name", "text")).Tests.Select(t => t.Technique).ToList();
        techniques.Should().Contain(new[] { "right-to-left", "combining", "html-entities" });
    }

    [Fact]
    public void An_email_field_must_accept_a_plus_tag_and_a_subdomain()
    {
        var design = Design(Field("email", "Email", "email"));
        var plus = design.Tests.Single(t => t.Technique == "email:plus-address");
        plus.Steps.Should().Contain(s => s.Action == BrowserActionType.Fill && s.Value == "qa.nxt+orders@example.test");
        plus.Steps.Last().Action.Should().Be(BrowserActionType.AssertFormAccepted);
        design.Tests.Should().Contain(t => t.Technique == "email:subdomain");
    }

    [Fact]
    public void A_web_address_field_must_refuse_javascript_and_data_addresses()
    {
        var design = Design(Field("website", "Website", "url"));
        foreach (var technique in new[] { "url:javascript-scheme", "url:data-scheme" })
            design.Tests.Single(t => t.Technique == technique).Steps.Last().Action.Should().Be(BrowserActionType.AssertFormRejected);
    }

    [Fact]
    public void None_of_these_go_to_fields_of_other_kinds()
    {
        var techniques = Design(Field("name", "Name", "text")).Tests.Select(t => t.Technique).ToList();
        techniques.Should().NotContain(t => t.StartsWith("number:") || t.StartsWith("email:") || t.StartsWith("url:"));
    }

    private static Dictionary<string, string> Values(FormDesign design, string prefix) => design.Tests
        .Where(t => t.Technique.StartsWith(prefix))
        .ToDictionary(t => t.Technique, t => t.Steps.Last(s => s.Action == BrowserActionType.Fill).Value!);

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
