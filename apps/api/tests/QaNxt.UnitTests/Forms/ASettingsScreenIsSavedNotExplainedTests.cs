using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>
/// IdentitySense's settings screen is fields with a "More info" icon beside each and "Save
/// Changes" at the bottom, drawn without a form element, so no button says it submits. The
/// designer took the first visible button, pressed "More info", nothing was sent, and 25 tests
/// reported the application as refusing a valid submission.
/// </summary>
public class ASettingsScreenIsSavedNotExplainedTests
{
    private static FormButtonModel Button(string label, string role = "other", bool visible = true) => new()
    {
        Label = label, Type = "button", Role = role, Visible = visible,
        Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "button", Name = label }
    };

    [Fact]
    public void The_button_that_saves_is_chosen_over_the_info_buttons_before_it()
        => FormTestDesigner.SaveControl(new[] { Button("More info"), Button("More info"), Button("Reset To Default", "reset"), Button("Save Changes") })!
            .Label.Should().Be("Save Changes");

    [Theory]
    [InlineData("Update profile")]
    [InlineData("Apply")]
    [InlineData("Sign in")]
    [InlineData("Submit")]
    public void A_button_saying_it_saves_is_taken_wherever_it_is(string label)
        => FormTestDesigner.SaveControl(new[] { Button(label), Button("Preview") })!.Label.Should().Be(label);

    [Fact]
    public void Failing_any_saving_word_the_last_button_is_taken_never_one_that_only_explains()
        => FormTestDesigner.SaveControl(new[] { Button("Preview"), Button("Proceed"), Button("ⓘ"), Button("Show more") })!
            .Label.Should().Be("Proceed");

    [Fact]
    public void A_screen_whose_only_buttons_explain_or_toggle_has_no_save_control()
        => FormTestDesigner.SaveControl(new[] { Button("More info"), Button("Help"), Button(""), Button("Toggle") }).Should().BeNull();

    [Fact]
    public void A_hidden_or_disabled_save_button_is_not_pressed()
        => FormTestDesigner.SaveControl(new[] { Button("Save", visible: false), Button("Continue later") })!
            .Label.Should().Be("Continue later");

    [Fact]
    public void The_designed_happy_path_presses_save_changes()
    {
        var form = new DiscoveredFormModel
        {
            Key = "settings", Name = "Settings", Action = null, Method = "get", HasFormElement = false, HasCsrfToken = false,
            NoValidate = false, Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Css, Value = "main" },
            Fields = new()
            {
                new FormFieldModel { Key = "max-retries", Name = "maxRetries", Label = "Max Retries", ControlType = "number", HasAssociatedLabel = true,
                    Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Label, Value = "Max Retries" } }
            },
            Buttons = new() { Button("More info"), Button("More info"), Button("Reset To Default", "reset"), Button("Save Changes") }
        };
        var design = FormTestDesigner.Design(new FormDesignContext(Guid.NewGuid(), form, "https://app.test/settings", "/settings",
            form.Name, false, Array.Empty<CorrelatedEndpoint>(), new TestingProfile()));

        var happy = design.Tests.Should().ContainSingle(t => t.Technique == "happy-path").Subject;
        happy.Steps.Should().Contain(s => s.Action == BrowserActionType.Click && s.Description.Contains("Save Changes"));
        design.Tests.SelectMany(t => t.Steps).Should().NotContain(s => s.Action == BrowserActionType.Click && s.Description.Contains("More info"));
    }

    [Fact]
    public void The_tab_order_check_lets_buttons_sit_between_fields()
    {
        // The same screen: a switch and a "More info" button between Pass and Fail Threshold.
        FormFieldModel Text(string label) => new()
        {
            Key = label, Name = label, Label = label, ControlType = "text", HasAssociatedLabel = true,
            Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Label, Value = label }
        };
        var form = new DiscoveredFormModel
        {
            Key = "settings", Name = "Settings", Method = "get", HasFormElement = false,
            Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Css, Value = "main" },
            Fields = new() { Text("Pass Threshold"), Text("Fail Threshold") },
            Buttons = new() { Button("More info"), Button("Save Changes") }
        };
        var design = FormTestDesigner.Design(new FormDesignContext(Guid.NewGuid(), form, "https://app.test/settings", "/settings",
            form.Name, false, Array.Empty<CorrelatedEndpoint>(), new TestingProfile()));

        var order = design.Tests.Should().ContainSingle(t => t.Technique == "tab-order").Subject;
        order.Steps.Where(s => s.Action == BrowserActionType.AssertFocused).Should().OnlyContain(s => s.Value == "tab-until");
    }
}
