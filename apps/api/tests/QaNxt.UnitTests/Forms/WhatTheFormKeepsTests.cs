using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>FUN-022, FUN-027, FUN-026, MOB-011, REC-009, LOC-002 on a form, and the P2/P3
/// control checks on a page: which forms and pages each is asked of, and what it is given.</summary>
public class WhatTheFormKeepsTests
{
    private static FormFieldModel Field(string name, string type, bool required) => new()
    {
        Key = name, Name = name, Label = name, ControlType = type, HtmlType = type, HasAssociatedLabel = true, Required = required,
        Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Label, Value = name }
    };

    private static FormButtonModel Button(string label, string role) => new()
    {
        Label = label, Type = role == "submit" ? "submit" : "button", Role = role, Visible = true,
        Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "button", Name = label }
    };

    private static FormDesign Design(IEnumerable<FormFieldModel> fields, bool cancel = false, TestingProfile? profile = null)
    {
        var buttons = new List<FormButtonModel> { Button("Save", "submit") };
        if (cancel) buttons.Add(Button("Cancel", "button"));
        var form = new DiscoveredFormModel
        {
            Key = "f", Name = "Contact", Action = "/contact", Method = "post", HasFormElement = true, HasCsrfToken = false, NoValidate = true,
            Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Css, Value = "form#contact" }, Fields = fields.ToList(), Buttons = buttons
        };
        return FormTestDesigner.Design(new FormDesignContext(Guid.NewGuid(), form, "https://app.test/contact", "/contact", "Contact", false,
            Array.Empty<CorrelatedEndpoint>(), profile ?? new TestingProfile()));
    }

    private static readonly FormFieldModel[] Full = { Field("name", "text", true), Field("email", "email", true) };

    [Fact]
    public void A_form_with_two_required_fields_an_email_and_a_cancel_gets_every_check_aimed_at_the_form()
    {
        var tests = Design(Full, cancel: true).Tests;
        var expected = new Dictionary<string, BrowserActionType>
        {
            ["required-together"] = BrowserActionType.AssertRequiredErrorsTogether,
            ["correction-keeps-values"] = BrowserActionType.AssertCorrectionKeepsValues,
            ["cancel-discards"] = BrowserActionType.AssertCancelDiscards,
            ["survives-being-hidden"] = BrowserActionType.AssertSurvivesBeingHidden,
            ["reopens-safely"] = BrowserActionType.AssertReopensSafely,
            ["language-switch-keeps-values"] = BrowserActionType.AssertLanguageSwitchKeepsValues
        };
        foreach (var (technique, action) in expected)
        {
            var last = tests.Single(t => t.Technique == technique).Steps.Last();
            last.Action.Should().Be(action, technique);
            last.Target!.Value.Should().Be("form#contact", technique);
        }
    }

    [Fact]
    public void The_correction_check_names_the_email_field_and_comes_after_a_valid_fill()
    {
        var test = Design(Full).Tests.Single(t => t.Technique == "correction-keeps-values");
        var spec = JsonDocument.Parse(test.Steps.Last().Value!).RootElement;
        spec.GetProperty("field").GetString().Should().Be("email");
        spec.GetProperty("invalid").GetString().Should().Be("not-an-email");
        test.Steps.Count(s => s.Action == BrowserActionType.Fill).Should().Be(2);
    }

    [Fact]
    public void The_hidden_page_check_runs_at_a_phone_size_set_first()
    {
        var steps = Design(Full).Tests.Single(t => t.Technique == "survives-being-hidden").Steps.ToList();
        steps[0].Action.Should().Be(BrowserActionType.SetViewport);
        var size = steps[0].Value!.Split('x').Select(int.Parse).ToArray();
        size[0].Should().BeLessThan(size[1]);
    }

    [Fact]
    public void Without_a_second_required_field_an_email_or_a_cancel_those_checks_are_not_asked()
    {
        var techniques = Design(new[] { Field("name", "text", true), Field("city", "text", false) }).Tests.Select(t => t.Technique).ToList();
        techniques.Should().NotContain(new[] { "required-together", "correction-keeps-values", "cancel-discards" });
        techniques.Should().Contain(new[] { "survives-being-hidden", "reopens-safely" });
    }

    [Fact]
    public void A_form_with_no_text_field_is_not_asked_to_keep_typing()
        => Design(new[] { Field("plan", "select", true), Field("terms", "checkbox", true) }).Tests.Select(t => t.Technique)
            .Should().NotContain(new[] { "survives-being-hidden", "reopens-safely", "language-switch-keeps-values", "cancel-discards" });

    [Fact]
    public void A_sign_in_form_is_not_asked_what_it_keeps()
    {
        // Typing into a sign-in form and reopening it, or refusing its email, tests nothing a
        // person keeps; the sign-in tests own that form.
        var techniques = Design(new[] { Field("email", "email", true), Field("password", "password", true) }, cancel: true).Tests.Select(t => t.Technique).ToList();
        techniques.Should().NotContain(new[] { "required-together", "correction-keeps-values", "cancel-discards", "survives-being-hidden", "reopens-safely", "language-switch-keeps-values" });
    }

    private static DesignElement El(ElementKind kind, string name = "x")
        => new(Guid.NewGuid(), kind, name, true, new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "x", Name = name });

    private static Dictionary<string, DesignedTest> Page(PageKind kind, string route, bool signIn, params DesignElement[] elements)
    {
        var page = new DesignPage(Guid.NewGuid(), $"https://app.test{route}", route, "T", kind, true, 200, elements);
        return PageTestDesigner.Design(new PageDesignContext(page, Array.Empty<NavigationHop>(), signIn, new HashSet<string>(), new TestingProfile()))
            .Tests.ToDictionary(t => t.Technique);
    }

    [Fact]
    public void Each_control_check_is_asked_where_the_control_is()
    {
        var list = Page(PageKind.List, "/orders", true, El(ElementKind.Radio), El(ElementKind.Checkbox), El(ElementKind.Table), El(ElementKind.Select), El(ElementKind.Button, "Pick a date"));
        list["radio-exclusive"].Steps.Last().Action.Should().Be(BrowserActionType.AssertRadioGroupsExclusive);
        list["select-all"].Steps.Last().Action.Should().Be(BrowserActionType.AssertSelectAllFollows);
        list["option-lists"].Steps.Last().Action.Should().Be(BrowserActionType.AssertOptionListsClean);
        list["multi-value"].Steps.Last().Action.Should().Be(BrowserActionType.AssertMultiValueControls);
        list["date-picker"].Steps.Last().Action.Should().Be(BrowserActionType.AssertDatePickerAgrees);
        list["reorder"].Steps.Last().Action.Should().Be(BrowserActionType.AssertReorderWorks);
        list["dialog-close"].Steps.Last().Action.Should().Be(BrowserActionType.AssertDialogsCloseAndBlock);
        list["resume-elsewhere"].Steps.Last().Action.Should().Be(BrowserActionType.AssertJourneyResumesElsewhere);
        list.Keys.Should().NotContain(new[] { "breadcrumbs", "main-action-visible" });

        // A list with no boxes to tick has no select-all, and without a session there is nothing to continue elsewhere.
        var bare = Page(PageKind.List, "/orders", false, El(ElementKind.Table));
        bare.Keys.Should().NotContain(new[] { "select-all", "resume-elsewhere" });
        bare.Keys.Should().Contain("reorder");

        var plain = Page(PageKind.Detail, "/orders/1", false, El(ElementKind.Heading));
        plain.Keys.Should().NotContain(new[] { "radio-exclusive", "select-all", "option-lists", "multi-value", "date-picker", "reorder", "dialog-close", "resume-elsewhere" });
        plain["breadcrumbs"].Steps.Last().Action.Should().Be(BrowserActionType.AssertBreadcrumbsLead);
    }

    [Fact]
    public void The_main_action_check_is_given_the_configured_screen_sizes()
    {
        var form = Page(PageKind.Form, "/contact", false, El(ElementKind.Form));
        var sizes = JsonDocument.Parse(form["main-action-visible"].Steps.Last().Value!).RootElement.GetProperty("viewports").EnumerateArray()
            .Select(v => (v.GetProperty("width").GetInt32(), v.GetProperty("height").GetInt32())).ToList();
        sizes.Should().Equal(new TestingProfile().Viewports.Select(v => (v.Width, v.Height)));
    }
}
