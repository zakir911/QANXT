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

    [Fact]
    public void A_phone_is_turned_half_way_through_and_each_typed_value_is_read_at_both_orientations()
    {
        var test = Design(Field("first", "First name", "text"), Field("last", "Last name", "text"), Field("city", "City", "text"))
            .Tests.Single(t => t.Technique == "rotate-mid-form");
        var sizes = test.Steps.Where(s => s.Action == BrowserActionType.SetViewport).Select(s => s.Value).ToList();
        sizes.Should().Equal("390x844", "844x390", "390x844");
        test.Steps.Count(s => s.Action == BrowserActionType.Fill).Should().Be(2, "half the fields, rounded up");
        var turned = test.Steps.ToList().FindIndex(s => s.Value == "844x390");
        test.Steps.Skip(turned + 1).TakeWhile(s => s.Action == BrowserActionType.AssertValue).Should().HaveCount(2);
        test.Steps.Last().Action.Should().Be(BrowserActionType.AssertValue);
    }

    [Fact]
    public void A_form_with_nothing_to_type_is_not_turned()
        => Design(Field("agree", "Agree", "checkbox")).Tests.Should().NotContain(t => t.Technique == "rotate-mid-form");

    private static Dictionary<string, string> Values(FormDesign design, string prefix) => design.Tests
        .Where(t => t.Technique.StartsWith(prefix))
        .ToDictionary(t => t.Technique, t => t.Steps.Last(s => s.Action == BrowserActionType.Fill).Value!);

    [Fact]
    public void An_edit_form_is_asked_whether_saving_one_field_leaves_the_others_alone()
    {
        // FUN-031: the fields arrive filled with the record, so it edits one and reads them all.
        var test = Design(Field("phone", "Phone", "tel") with { DefaultValue = "0207 946 0000" },
                Field("name", "Name", "text") with { DefaultValue = "Ada Okafor" },
                Field("city", "City", "text") with { DefaultValue = "Leeds" })
            .Tests.Single(t => t.Technique == "edit-touches-only-its-field");
        test.Category.Should().Be(TestCategory.DataIntegrity);
        test.Steps.Last().Action.Should().Be(BrowserActionType.AssertEditTouchesOnlyItsField);
        test.Steps.Last().Target!.Value.Should().Be("Name", "the first plain text field is edited, not the phone number");
        test.Steps.Should().NotContain(s => s.Action == BrowserActionType.Fill, "the worker types the marked value and puts the old one back itself");
    }

    [Fact]
    public void A_blank_form_and_a_form_with_one_filled_field_are_not_edit_forms()
    {
        Design(Field("name", "Name", "text"), Field("city", "City", "text"))
            .Tests.Should().NotContain(t => t.Technique == "edit-touches-only-its-field");
        Design(Field("name", "Name", "text") with { DefaultValue = "Ada" }, Field("city", "City", "text"))
            .Tests.Should().NotContain(t => t.Technique == "edit-touches-only-its-field", "there is nothing else filled for an edit to disturb");
    }

    [Fact]
    public void A_field_with_a_pattern_or_no_room_for_the_marked_value_is_not_the_one_edited()
    {
        var patterned = Field("code", "Code", "text") with { DefaultValue = "AB12", Constraints = new() { ["pattern"] = "[A-Z]{2}[0-9]{2}" } };
        var short_ = Field("initials", "Initials", "text") with { DefaultValue = "AO", Constraints = new() { ["maxlength"] = "4" } };
        var city = Field("city", "City", "text") with { DefaultValue = "Leeds" };
        Design(patterned, short_, city).Tests.Single(t => t.Technique == "edit-touches-only-its-field")
            .Steps.Last().Target!.Value.Should().Be("City");
        Design(patterned, short_).Tests.Should().NotContain(t => t.Technique == "edit-touches-only-its-field");
    }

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
