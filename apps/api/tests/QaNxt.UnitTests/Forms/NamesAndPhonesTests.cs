using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>NEG-006 and NEG-020: a name field is tried with the names people have, and a phone
/// field with no stated pattern with the numbers people write. Each must be handled cleanly.</summary>
public class NamesAndPhonesTests
{
    private static FormFieldModel Field(string name, string label, string type, Dictionary<string, string>? constraints = null) => new()
    {
        Key = name, Name = name, Label = label, ControlType = type, HtmlType = type, HasAssociatedLabel = true, Required = true,
        Constraints = constraints ?? new(), Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Label, Value = label }
    };

    private static IReadOnlyList<DesignedTest> Design(params FormFieldModel[] fields)
    {
        var form = new DiscoveredFormModel
        {
            Key = "f", Name = "Contact", Action = "/contact", Method = "post", HasFormElement = true, HasCsrfToken = false,
            Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Css, Value = "form" }, Fields = fields.ToList(),
            Buttons = new() { new FormButtonModel { Label = "Save", Type = "submit", Role = "submit", Visible = true,
                Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "button", Name = "Save" } } }
        };
        return FormTestDesigner.Design(new FormDesignContext(Guid.NewGuid(), form, "https://app.test/contact", "/contact", "Contact", false,
            Array.Empty<CorrelatedEndpoint>(), new TestingProfile())).Tests;
    }

    private static string? Typed(DesignedTest test, string label)
        => test.Steps.LastOrDefault(s => s.Action == BrowserActionType.Fill && s.Target?.Value == label)?.Value;

    [Fact]
    public void A_name_field_is_tried_with_an_apostrophe_one_letter_a_hyphen_and_a_particle_and_must_not_error()
    {
        var tests = Design(Field("surname", "Surname", "text"));
        var expected = new Dictionary<string, string> { ["apostrophe-name"] = "O'Brien", ["single-letter-name"] = "Q", ["hyphenated-name"] = "Smith-Jones", ["particle-name"] = "van der Berg" };
        foreach (var (technique, value) in expected)
        {
            var test = tests.Single(t => t.Technique == technique);
            Typed(test, "Surname").Should().Be(value);
            test.Steps.Last().Action.Should().Be(BrowserActionType.AssertNoServerError);
        }
    }

    [Fact]
    public void A_user_name_or_company_name_is_not_a_person_s_name()
        => Design(Field("username", "User name", "text"), Field("company", "Company name", "text")).Should().NotContain(t => t.Technique == "apostrophe-name");

    [Fact]
    public void A_phone_field_with_no_pattern_is_tried_five_ways_and_one_with_a_pattern_is_not()
    {
        var tests = Design(Field("phone", "Phone", "tel"));
        tests.Where(t => t.Technique.StartsWith("phone-")).Select(t => Typed(t, "Phone"))
            .Should().BeEquivalentTo(new[] { "+44 20 7946 0000", "020 7946 0000", "(020) 7946-0000", "12", "+44207946000012345678" });
        Design(Field("phone", "Phone", "tel", new() { ["pattern"] = "[0-9]{11}" })).Should().NotContain(t => t.Technique.StartsWith("phone-"));
    }

    [Fact]
    public void A_value_longer_than_the_field_allows_is_not_typed()
        => Design(Field("phone", "Phone", "tel", new() { ["maxlength"] = "16" })).Select(t => t.Technique)
            .Should().Contain("phone-country-code").And.NotContain("phone-too-long");
}
