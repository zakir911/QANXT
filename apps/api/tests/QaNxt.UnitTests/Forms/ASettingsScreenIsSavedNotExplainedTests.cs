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
    private static FormButtonModel Button(string label, string role = "other", bool visible = true, bool disabled = false) => new()
    {
        Label = label, Type = "button", Role = role, Visible = visible, Disabled = disabled,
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
    public void A_hidden_save_button_is_not_pressed()
        => FormTestDesigner.SaveControl(new[] { Button("Save", visible: false), Button("Continue later") })!
            .Label.Should().Be("Continue later");

    /// <summary>The third IdentitySense report: "Save Changes" is disabled until a field changes,
    /// was passed over, and the last button left was a switch named "on".</summary>
    [Fact]
    public void A_save_button_disabled_until_something_changes_is_still_the_save_button()
        => FormTestDesigner.SaveControl(new[] { Button("More info"), Button("on"), Button("Save Changes", disabled: true) })!
            .Label.Should().Be("Save Changes");

    [Theory]
    [InlineData("on")]
    [InlineData("off")]
    [InlineData("Yes")]
    public void A_switch_named_by_its_state_is_never_taken_for_the_save_button(string label)
        => FormTestDesigner.SaveControl(new[] { Button("More info"), Button(label) }).Should().BeNull();

    [Fact]
    public void A_disabled_button_that_does_not_say_it_saves_is_still_passed_over()
        => FormTestDesigner.SaveControl(new[] { Button("Proceed", disabled: true), Button("Preview") })!.Label.Should().Be("Preview");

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

    /// <summary>The third IdentitySense report: a threshold drawn as a slider with a plain text
    /// box beside it got "QA NXT test" typed into the box, so the valid submission was not
    /// valid. The box now gets a number the slider itself accepts.</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void A_text_box_beside_a_slider_is_given_a_number_the_slider_accepts(bool sliderFirst)
    {
        var slider = new FormFieldModel { Key = "threshold-range", Name = "thresholdRange", Label = "Face match threshold",
            ControlType = "range", Constraints = new() { ["min"] = "50", ["max"] = "100", ["step"] = "1" },
            Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Css, Value = "#threshold-range" } };
        var box = new FormFieldModel { Key = "threshold", Name = "threshold", Label = "Face match threshold value",
            ControlType = "text", HasAssociatedLabel = true,
            Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Label, Value = "Face match threshold value" } };
        var other = new FormFieldModel { Key = "org", Name = "organisation", Label = "Organisation", ControlType = "text",
            HasAssociatedLabel = true, Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Label, Value = "Organisation" } };
        var form = new DiscoveredFormModel
        {
            Key = "settings", Name = "Settings", Action = null, Method = "get", HasFormElement = false, HasCsrfToken = false,
            NoValidate = false, Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Css, Value = "main" },
            Fields = sliderFirst ? new() { other, slider, box } : new() { box, slider, other },
            Buttons = new() { Button("Save Changes") }
        };
        var design = FormTestDesigner.Design(new FormDesignContext(Guid.NewGuid(), form, "https://app.test/settings", "/settings",
            form.Name, false, Array.Empty<CorrelatedEndpoint>(), new TestingProfile()));

        var happy = design.Tests.Should().ContainSingle(t => t.Technique == "happy-path").Subject;
        var typed = happy.Steps.Single(s => s.Action == BrowserActionType.Fill && s.Target?.Value == "Face match threshold value");
        decimal.Parse(typed.Value!, System.Globalization.CultureInfo.InvariantCulture).Should().BeInRange(50, 100);
        // The paired case: a text box with no slider beside it is still filled as text.
        happy.Steps.Single(s => s.Action == BrowserActionType.Fill && s.Target?.Value == "Organisation")
            .Value.Should().NotMatchRegex(@"^\d+$");
    }
    /// <summary>The fourth IdentitySense report: "refuses zero in Liveliness Threshold" failed as
    /// Unknown with "locator.fill: Error: Malformed value". The field is a slider. A slider cannot
    /// be moved outside its range, the browser snaps the value back, and the fill fails for a
    /// reason that is not the application's. Out-of-range values on a slider become a named gap.</summary>
    [Fact]
    public void A_slider_is_never_asked_to_hold_a_value_outside_its_range_and_says_why()
    {
        static DiscoveredFormModel FormWith(string controlType) => new()
        {
            Key = "settings", Name = "Settings", Action = null, Method = "get", HasFormElement = false, HasCsrfToken = false,
            NoValidate = false, Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Css, Value = "main" },
            Fields = new()
            {
                new FormFieldModel { Key = "liveness", Name = "liveness", Label = "Liveliness Threshold", ControlType = controlType,
                    HasAssociatedLabel = true, Constraints = new() { ["min"] = "50", ["max"] = "100", ["step"] = "5" },
                    Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Label, Value = "Liveliness Threshold" } }
            },
            Buttons = new() { Button("Save Changes") }
        };
        static FormDesign DesignOf(DiscoveredFormModel form) => FormTestDesigner.Design(new FormDesignContext(Guid.NewGuid(), form,
            "https://app.test/settings", "/settings", form.Name, false, Array.Empty<CorrelatedEndpoint>(), new TestingProfile()));

        var slider = DesignOf(FormWith("range"));
        var typedIntoSlider = slider.Tests.SelectMany(t => t.Steps)
            .Where(s => s.Action == BrowserActionType.Fill && s.Target?.Value == "Liveliness Threshold")
            .Select(s => decimal.Parse(s.Value!, System.Globalization.CultureInfo.InvariantCulture)).ToList();
        typedIntoSlider.Should().OnlyContain(v => v >= 50 && v <= 100 && v % 5 == 0);
        slider.Tests.Should().NotContain(t => t.Name.Contains("refuses zero"));
        slider.Gaps.Should().Contain(g => g.FieldKey == "liveness" && g.Missing == "values outside the slider's range");

        // The paired case: the same limits on a number box, which a person can type anything into,
        // still get every out-of-range and off-step test.
        var box = DesignOf(FormWith("number"));
        box.Tests.Should().Contain(t => t.Name.Contains("refuses zero"));
        box.Tests.Should().Contain(t => t.Technique == "min-1");
        box.Tests.Should().Contain(t => t.Technique.StartsWith("format-"));
    }
}
