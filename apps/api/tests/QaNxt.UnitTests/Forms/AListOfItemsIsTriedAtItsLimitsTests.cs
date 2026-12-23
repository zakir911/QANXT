using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>
/// NEG-023: a form with its own "Add item" control gets one test that presses it to the form's
/// limit and asks the server about none, the most allowed and one more. A button that submits,
/// adds to a basket, or is not drawn inside a form element is not taken for one.
/// </summary>
public class AListOfItemsIsTriedAtItsLimitsTests
{
    [Theory]
    [InlineData("Add item")]
    [InlineData("+ Add line")]
    [InlineData("Add another passenger")]
    [InlineData("+")]
    [InlineData("add a row")]
    public void An_add_item_control_gets_the_limits_test(string label)
    {
        var test = Design(Button(label)).Tests.Should().ContainSingle(t => t.Technique == "repeatable-group-limits").Subject;
        test.Category.Should().Be(TestCategory.Boundary);
        var step = test.Steps.Last();
        step.Action.Should().Be(BrowserActionType.AssertRepeatableGroup);
        step.Value.Should().Contain("\"add\"").And.Contain(label.Replace("+", "\\u002B"));
        test.Steps.Should().Contain(s => s.Action == BrowserActionType.Fill, "the rest of the form is filled validly first");
    }

    [Theory]
    [InlineData("Add to cart", "button")]
    [InlineData("Add to basket", "button")]
    [InlineData("Address lookup", "button")]
    [InlineData("Add item", "submit")]
    [InlineData("Show more", "button")]
    public void A_control_that_is_not_an_add_item_control_gets_nothing(string label, string type)
        => Design(Button(label, type)).Tests.Should().NotContain(t => t.Technique == "repeatable-group-limits");

    [Fact]
    public void A_form_not_drawn_as_a_form_element_says_why_it_was_not_asked()
    {
        var design = Design(Button("Add item"), hasFormElement: false);
        design.Tests.Should().NotContain(t => t.Technique == "repeatable-group-limits");
        design.Gaps.Should().Contain(g => g.Reason.Contains("not drawn as a form element") && g.Reason.Contains("Add item"));
    }

    private static FormButtonModel Button(string label, string type = "button") => new()
    {
        Label = label, Type = type, Role = type == "submit" ? "submit" : "other", Visible = true,
        Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "button", Name = label }
    };

    private static FormDesign Design(FormButtonModel extra, bool hasFormElement = true)
    {
        var form = new DiscoveredFormModel
        {
            Key = "f", Name = "Order", Action = "/orders", Method = "post", HasFormElement = hasFormElement, HasCsrfToken = false,
            NoValidate = false, Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Css, Value = "form" },
            Fields = new()
            {
                new FormFieldModel { Key = "desc", Name = "items[0][desc]", Label = "Description", ControlType = "text", HasAssociatedLabel = true,
                    Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Label, Value = "Description" } }
            },
            Buttons = new()
            {
                extra,
                new FormButtonModel { Label = "Place order", Type = "submit", Role = "submit", Visible = true,
                    Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "button", Name = "Place order" } }
            }
        };
        return FormTestDesigner.Design(new FormDesignContext(Guid.NewGuid(), form, "https://app.test/orders/new", "/orders/new", "Order", false,
            Array.Empty<CorrelatedEndpoint>(), new TestingProfile()));
    }
}
