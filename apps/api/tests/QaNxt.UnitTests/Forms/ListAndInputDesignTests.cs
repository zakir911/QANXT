using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>Which pages get the list-state checks (FUN-043, LOC-013, FUN-046, FUN-047, UIV-022),
/// which forms get the input checks (LOC-005, NEG-007, NEG-008, FUN-028), and that the two-tab
/// wizard check (NEG-028) is asked once per wizard, of its first step.</summary>
public class ListAndInputDesignTests
{
    private static DesignElement El(ElementKind kind, string name = "x")
        => new(Guid.NewGuid(), kind, name, true, new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "x", Name = name });

    private static Dictionary<string, DesignedTest> Page(PageKind kind, params DesignElement[] elements)
    {
        var page = new DesignPage(Guid.NewGuid(), "https://app.test/orders", "/orders", "Orders", kind, true, 200, elements);
        return PageTestDesigner.Design(new PageDesignContext(page, Array.Empty<NavigationHop>(), true, new HashSet<string>(), new TestingProfile()))
            .Tests.ToDictionary(t => t.Technique);
    }

    [Fact]
    public void A_list_with_a_table_search_select_and_links_gets_every_list_check()
    {
        var tests = Page(PageKind.List, El(ElementKind.Table), El(ElementKind.TextInput), El(ElementKind.Select), El(ElementKind.Link));
        tests["filter-clears"].Steps.Last().Action.Should().Be(BrowserActionType.AssertFilterClears);
        tests["search-accents"].Steps.Last().Action.Should().Be(BrowserActionType.AssertSearchIgnoresAccents);
        tests["page-size"].Steps.Last().Action.Should().Be(BrowserActionType.AssertPageSizeHolds);
        tests["list-state-kept"].Steps.Last().Action.Should().Be(BrowserActionType.AssertListStateKept);
        tests["cells-hold-text"].Steps.Last().Action.Should().Be(BrowserActionType.AssertCellsHoldText);
        tests["cells-hold-text"].Category.Should().Be(TestCategory.Visual);
    }

    [Fact]
    public void Each_list_check_needs_its_control_and_none_is_asked_without_a_table_or_of_another_kind_of_page()
    {
        var bare = Page(PageKind.Report, El(ElementKind.Table));
        bare.Keys.Should().Contain("cells-hold-text").And.NotContain(new[] { "filter-clears", "search-accents", "page-size", "list-state-kept" });
        Page(PageKind.List, El(ElementKind.TextInput), El(ElementKind.Select), El(ElementKind.Link)).Keys
            .Should().NotContain(new[] { "filter-clears", "page-size", "list-state-kept", "cells-hold-text" });
        Page(PageKind.Detail, El(ElementKind.Table), El(ElementKind.TextInput), El(ElementKind.Select), El(ElementKind.Link)).Keys
            .Should().NotContain(new[] { "filter-clears", "page-size", "list-state-kept", "cells-hold-text" });
    }

    private static FormFieldModel Field(string name, string type) => new()
    {
        Key = name, Name = name, Label = name, ControlType = type, HtmlType = type, HasAssociatedLabel = true, Required = true,
        Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Label, Value = name }
    };

    private static DiscoveredFormModel Form(string key, string css, string button, params FormFieldModel[] fields) => new()
    {
        Key = key, Name = key, Action = "/" + key, Method = "post", HasFormElement = true, HasCsrfToken = false,
        Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Css, Value = css }, Fields = fields.ToList(),
        Buttons = new() { new FormButtonModel { Label = button, Type = "submit", Role = "submit", Visible = true,
            Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "button", Name = button } } }
    };

    private static IReadOnlyList<DesignedTest> DesignForm(DiscoveredFormModel form, IReadOnlyList<WizardStep>? chain = null)
        => FormTestDesigner.Design(new FormDesignContext(Guid.NewGuid(), form, "https://app.test/pay?step=2", "/pay", "Pay", false,
            Array.Empty<CorrelatedEndpoint>(), new TestingProfile(), StepsToReachThisForm: chain)).Tests;

    [Fact]
    public void A_form_with_free_text_gets_the_four_input_checks_aimed_at_it()
    {
        var tests = DesignForm(Form("contact", "form#contact", "Send", Field("message", "textarea")));
        var expected = new Dictionary<string, (BrowserActionType Action, TestCategory Category)>
        {
            ["other-scripts-kept"] = (BrowserActionType.AssertOtherScriptsKept, TestCategory.Compatibility),
            ["huge-paste"] = (BrowserActionType.AssertHugePasteResponsive, TestCategory.Performance),
            ["pasted-markup"] = (BrowserActionType.AssertPastedMarkupClean, TestCategory.Security),
            ["draft-restored"] = (BrowserActionType.AssertDraftRestored, TestCategory.Recovery)
        };
        foreach (var (technique, (action, category)) in expected)
        {
            var test = tests.Single(t => t.Technique == technique);
            test.Category.Should().Be(category, technique);
            test.Steps.Last().Action.Should().Be(action, technique);
            test.Steps.Last().Target!.Value.Should().Be("form#contact", technique);
        }
        DesignForm(Form("pick", "form#pick", "Send", Field("plan", "select"))).Should().NotContain(t => t.Technique == "huge-paste");
    }

    [Fact]
    public void The_two_tab_check_is_asked_of_a_wizard_s_second_step_and_drives_its_first()
    {
        var first = Form("details", "form#details", "Continue", Field("payee", "text"));
        var step = new WizardStep(Guid.NewGuid(), "https://app.test/pay?step=1", "Payment details", first);
        var test = DesignForm(Form("confirm", "form#confirm", "Confirm", Field("note", "text")), new[] { step }).Single(t => t.Technique == "wizard-two-tabs");
        test.Category.Should().Be(TestCategory.MultiStep);
        test.Steps[0].Action.Should().Be(BrowserActionType.Navigate);
        test.Steps[0].Value.Should().Be("https://app.test/pay?step=1");
        test.Steps[1].Target!.Value.Should().Be("form#details");
        JsonDocument.Parse(test.Steps[1].Value!).RootElement.GetProperty("next").GetString().Should().Be("Continue");

        // Not from a form with no chain, and not again from the third step.
        DesignForm(Form("confirm", "form#confirm", "Confirm", Field("note", "text"))).Should().NotContain(t => t.Technique == "wizard-two-tabs");
        DesignForm(Form("done", "form#done", "Finish", Field("note", "text")), new[] { step, step }).Should().NotContain(t => t.Technique == "wizard-two-tabs");
    }
}
