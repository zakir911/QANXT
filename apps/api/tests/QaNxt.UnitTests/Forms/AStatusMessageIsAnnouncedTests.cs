using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>
/// ACC-028: a form with a required field gets one test that submits it empty from the keyboard
/// and asks whether what the page says reaches a screen reader. A form with nothing required is
/// not asked, because submitting it empty could save a record.
/// </summary>
public class AStatusMessageIsAnnouncedTests
{
    [Fact]
    public void A_form_with_a_required_field_is_asked_after_its_submit_control_is_pressed()
    {
        var test = Design(required: true).Tests.Should().ContainSingle(t => t.Technique == "status-announced").Subject;
        test.Category.Should().Be(TestCategory.Accessibility);
        var step = test.Steps.Last();
        step.Action.Should().Be(BrowserActionType.AssertStatusAnnounced);
        step.Target!.Name.Should().Be("Save payee");
        // Nothing is typed first: the empty submission is what makes the page speak without saving.
        test.Steps.Should().NotContain(s => s.Action == BrowserActionType.Fill);
    }

    [Fact]
    public void A_form_with_nothing_required_is_not_submitted_empty()
        => Design(required: false).Tests.Should().NotContain(t => t.Technique == "status-announced");

    private static FormDesign Design(bool required)
    {
        var form = new DiscoveredFormModel
        {
            Key = "f", Name = "Add payee", Action = "/payees", Method = "post", HasFormElement = true, HasCsrfToken = false,
            NoValidate = false, Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Css, Value = "form" },
            Fields = new()
            {
                new FormFieldModel { Key = "sc", Name = "sortCode", Label = "Sort code", ControlType = "text", HasAssociatedLabel = true, Required = required,
                    Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Label, Value = "Sort code" } }
            },
            Buttons = new()
            {
                new FormButtonModel { Label = "Save payee", Type = "submit", Role = "submit", Visible = true,
                    Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "button", Name = "Save payee" } }
            }
        };
        return FormTestDesigner.Design(new FormDesignContext(Guid.NewGuid(), form, "https://app.test/payees", "/payees", "Payees", false,
            Array.Empty<CorrelatedEndpoint>(), new TestingProfile()));
    }
}
