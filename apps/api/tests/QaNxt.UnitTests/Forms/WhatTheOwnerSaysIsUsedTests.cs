using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>
/// What the application's owner says before a run, and that each fact changes the tests.
///
/// Every fact here answers a false bug measured on a customer's application: a switch pressed
/// as if it were Save, free text typed into an id-number box, acceptance guessed on a screen
/// that saves in place. Each test asserts the design with the fact and, where the fact could
/// be over-applied, without it.
/// </summary>
public class WhatTheOwnerSaysIsUsedTests
{
    private const string Knowledge = """
        # Settings screen
        save with: Store settings
        saved when: Settings saved
        value for Aadhaar number: 234123412346
        never press: Delete account
        """;

    private static FormButtonModel Button(string label, string role = "other", bool disabled = false) => new()
    {
        Label = label, Type = "button", Role = role, Visible = true, Disabled = disabled,
        Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "button", Name = label }
    };

    private static FormFieldModel Text(string label) => new()
    {
        Key = label.ToLowerInvariant().Replace(' ', '-'), Name = label.Replace(" ", ""), Label = label,
        ControlType = "text", HasAssociatedLabel = true,
        Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Label, Value = label }
    };

    private static FormDesign Design(string? knowledge, params FormButtonModel[] buttons)
    {
        var form = new DiscoveredFormModel
        {
            Key = "settings", Name = "Settings", Action = null, Method = "get", HasFormElement = false, HasCsrfToken = false,
            NoValidate = false, Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Css, Value = "main" },
            Fields = new() { Text("Aadhaar number"), Text("Organisation") },
            Buttons = buttons.ToList()
        };
        return FormTestDesigner.Design(new FormDesignContext(Guid.NewGuid(), form, "https://app.test/settings", "/settings",
            form.Name, false, Array.Empty<CorrelatedEndpoint>(), new TestingProfile { Knowledge = knowledge }));
    }

    private static DesignedTest HappyPath(FormDesign design)
        => design.Tests.Should().ContainSingle(t => t.Technique == "happy-path").Subject;

    // ---- reading it --------------------------------------------------------------------

    [Fact]
    public void Each_kind_of_fact_is_read_and_notes_are_skipped()
    {
        var known = ApplicationKnowledge.Parse(Knowledge);

        known.SaveLabels.Should().Equal("Store settings");
        known.SavedWhen.Should().Equal("Settings saved");
        known.Values.Should().ContainKey("aadhaar number").WhoseValue.Should().Be("234123412346");
        known.NeverPress.Should().Equal("Delete account");
        known.Problems.Should().BeEmpty();
    }

    /// <summary>A fact the owner believes they gave and the engine dropped is worse than one
    /// never given, so a line that is not understood is said back, with its number.</summary>
    [Fact]
    public void A_line_that_is_not_understood_is_reported_rather_than_dropped()
    {
        var known = ApplicationKnowledge.Parse("save with: Save\nclick save twice\nvalue for PAN:");

        known.Problems.Should().HaveCount(2);
        known.Problems[0].Should().Contain("Line 2").And.Contain("click save twice");
        known.Problems[1].Should().Contain("Line 3");
        new TestingProfile { Knowledge = "click save twice" }.Validate().Should().ContainSingle(p => p.Contains("Line 1"));
    }

    [Fact]
    public void The_template_offered_to_an_owner_reads_as_nothing_until_they_write_something()
    {
        var known = ApplicationKnowledge.Parse(ApplicationKnowledge.Template);
        known.IsEmpty.Should().BeTrue();
        known.Problems.Should().BeEmpty();
    }

    [Fact]
    public void Never_press_forbids_the_whole_label_and_not_every_label_containing_it()
    {
        var known = ApplicationKnowledge.Parse("never press: Delete");
        known.Forbids(" delete ").Should().BeTrue();
        known.Forbids("Delete filter").Should().BeFalse();
    }

    // ---- using it ----------------------------------------------------------------------

    [Fact]
    public void The_button_the_owner_names_is_the_one_pressed_to_save()
    {
        var happy = HappyPath(Design(Knowledge, Button("Apply", "submit"), Button("Store settings")));
        happy.Steps.Should().Contain(s => s.Action == BrowserActionType.Click && s.Description.Contains("Store settings"));
        happy.Steps.Should().NotContain(s => s.Action == BrowserActionType.Click && s.Description.Contains("\"Apply\""));
    }

    [Fact]
    public void Without_the_owners_word_the_engine_keeps_its_own_choice()
    {
        var happy = HappyPath(Design(null, Button("Apply", "submit"), Button("Store settings")));
        happy.Steps.Should().Contain(s => s.Action == BrowserActionType.Click && s.Description.Contains("Apply"));
    }

    [Fact]
    public void A_button_the_owner_forbids_is_pressed_by_no_test()
    {
        // Only the rule, with no "save with" beside it: the owner naming the save button would
        // keep Delete unpressed on its own, and the first version of this test passed with the
        // rule deleted for exactly that reason.
        var design = Design("never press: Delete account", Button("Delete account", "submit"), Button("Store settings"));
        design.Tests.SelectMany(t => t.Steps)
            .Should().NotContain(s => s.Description.Contains("Delete account"));

        // The paired case: the same form without the rule does press it, so the absence above
        // is the rule's doing and not the fixture's.
        Design(null, Button("Delete account", "submit"), Button("Store settings")).Tests.SelectMany(t => t.Steps)
            .Should().Contain(s => s.Action == BrowserActionType.Click && s.Description.Contains("Delete account"));
    }

    [Fact]
    public void The_owners_value_is_typed_into_its_field_and_only_that_field()
    {
        var happy = HappyPath(Design(Knowledge, Button("Store settings")));
        happy.Steps.Single(s => s.Action == BrowserActionType.Fill && s.Target?.Value == "Aadhaar number")
            .Value.Should().Be("234123412346");
        happy.Steps.Single(s => s.Action == BrowserActionType.Fill && s.Target?.Value == "Organisation")
            .Value.Should().NotBe("234123412346");
    }

    [Fact]
    public void The_happy_path_checks_the_text_the_owner_said_a_save_shows()
    {
        var happy = HappyPath(Design(Knowledge, Button("Store settings")));
        happy.Steps.Should().Contain(s => s.Action == BrowserActionType.AssertText && s.Expected == "Settings saved");

        HappyPath(Design(null, Button("Store settings"))).Steps
            .Should().NotContain(s => s.Action == BrowserActionType.AssertText && s.Expected == "Settings saved");
    }

    /// <summary>A save button disabled until something changes is chosen on purpose, and the
    /// smoke test asserting it enabled on arrival reported that design as a bug.</summary>
    [Fact]
    public void A_save_button_disabled_until_a_change_is_not_asserted_enabled_on_arrival()
    {
        var smoke = Design(null, Button("Save Changes", disabled: true)).Tests
            .Should().ContainSingle(t => t.Technique == "renders").Subject;
        smoke.Steps.Should().NotContain(s => s.Action == BrowserActionType.AssertEnabled);

        Design(null, Button("Save Changes")).Tests.Single(t => t.Technique == "renders").Steps
            .Should().Contain(s => s.Action == BrowserActionType.AssertEnabled);
    }
}
