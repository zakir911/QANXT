using FluentAssertions;
using QaNxt.Application.Forms;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>
/// A field with nothing to be called by is still named for a person, never "field-0".
///
/// IdentitySense's settings screen had unlabelled inputs with no name, id or test id, and the
/// display name fell back to the key discovery invents for them, so ninety test names read
/// "Settings: handles emoji in field-0". The key stays what it was, because tests are matched to
/// their earlier versions by it; only the name a person reads changes.
/// </summary>
public class AnUnnamedFieldIsNamedForAPersonTests
{
    [Fact]
    public void An_invented_key_is_never_the_name()
    {
        var field = new FormFieldModel { Key = "field-0", ControlType = "number" };

        field.DisplayName.Should().Be("unlabelled number field (control 1)");
        field.Identity.Should().Be("field-0", "the identity keys coverage and must not move");
    }

    [Theory]
    [InlineData("range", "unlabelled slider (control 3)")]
    [InlineData("text", "unlabelled text field (control 3)")]
    [InlineData("select", "unlabelled drop-down (control 3)")]
    public void The_kind_of_control_is_said(string controlType, string expected)
        => new FormFieldModel { Key = "field-2", ControlType = controlType }.DisplayName.Should().Be(expected);

    [Fact]
    public void The_section_it_sits_in_is_said_when_there_is_one()
        => new FormFieldModel { Key = "field-4", ControlType = "range", GroupLabel = " Liveness " }
            .DisplayName.Should().Be("unlabelled slider in Liveness (control 5)");

    [Fact]
    public void A_blank_label_is_skipped_like_a_missing_one()
        => new FormFieldModel { Key = "field-0", Label = "  ", AccessibleName = "", Placeholder = "Threshold" }
            .DisplayName.Should().Be("Threshold");

    [Fact]
    public void A_real_name_still_wins_and_a_real_key_is_still_used()
    {
        // The paired cases: the fallback is only for the invented key.
        new FormFieldModel { Key = "field-0", Label = "Pass threshold" }.DisplayName.Should().Be("Pass threshold");
        new FormFieldModel { Key = "threshold" }.DisplayName.Should().Be("threshold");
    }
}
