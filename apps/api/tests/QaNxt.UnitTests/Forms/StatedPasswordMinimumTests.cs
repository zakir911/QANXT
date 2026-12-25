using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Application.Contracts;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>
/// SEC-022: a password minimum the screen states in words ("at least 8 characters") is tried one
/// below and exactly at, as a declared <c>minlength</c> always was; and the value tried goes into
/// the confirmation field too, so the only difference between the two submissions is the length.
/// </summary>
public class StatedPasswordMinimumTests
{
    private static LocatorDescriptor TestId(string id) => new() { Strategy = LocatorStrategy.TestId, Value = id };

    private static FormFieldModel Field(string name, string type, string? label = null, string? hint = null, string? placeholder = null,
        Dictionary<string, string>? constraints = null)
        => new() { Key = name, Name = name, Label = label ?? name, HasAssociatedLabel = true, ControlType = type, Required = true,
                   DescribedByText = hint, Placeholder = placeholder, Constraints = constraints ?? new(), Locator = TestId($"f-{name}") };

    private static DiscoveredFormModel SignUp(string? hint, Dictionary<string, string>? constraints = null) => new()
    {
        Key = "sign-up", Name = "Create an account", Action = "http://lab/sign-up", Method = "post", Locator = TestId("sign-up"),
        Fields = new()
        {
            Field("email", "email"),
            Field("password", "password", hint: hint, constraints: constraints),
            Field("password_confirmation", "password", label: "Confirm password")
        },
        Buttons = new() { new FormButtonModel { Label = "Create account", Type = "submit", Role = "submit", Locator = TestId("go") } }
    };

    private static FormDesign Design(DiscoveredFormModel form)
        => FormTestDesigner.Design(new FormDesignContext(Guid.Parse("22222222-2222-2222-2222-222222222222"), form,
            "http://lab/sign-up", "/sign-up", form.Name, false, Array.Empty<CorrelatedEndpoint>(), new TestingProfile()));

    [Theory]
    [InlineData("Use at least 8 characters, including a number", 8)]
    [InlineData("Minimum of 12 characters", 12)]
    [InlineData("10 or more characters", 10)]
    [InlineData("min. 6 chars", 6)]
    public void A_minimum_stated_beside_the_field_is_read(string hint, int expected)
        => ValueSynthesizer.StatedMinimumLength(Field("p", "password", hint: hint)).Should().Be(expected);

    [Theory]
    [InlineData("Choose a strong password")]
    [InlineData("At least one number")]
    [InlineData("8 digits")]
    [InlineData("at least 0 characters")]
    [InlineData(null)]
    public void Words_that_state_no_length_are_not_a_minimum(string? hint)
        => ValueSynthesizer.StatedMinimumLength(Field("p", "password", hint: hint)).Should().BeNull();

    [Fact]
    public void A_stated_minimum_is_tried_below_and_at_with_the_confirmation_matching_and_named_as_the_screens_claim()
    {
        var design = Design(SignUp("Use at least 8 characters"));
        var below = design.Tests.Single(t => t.FieldKey == "password" && t.Technique == "minlength-1");
        var at = design.Tests.Single(t => t.FieldKey == "password" && t.Technique == "minlength");

        below.Name.Should().Contain("7 characters (one below the minimum of 8 the screen states)");
        at.Name.Should().Contain("exactly 8 characters (the minimum the screen states)");
        string Typed(DesignedTest t, string field) => t.Steps.Single(s => s.Action == BrowserActionType.Fill && s.Target?.Value == $"f-{field}").Value!;
        Typed(below, "password").Should().HaveLength(7);
        Typed(at, "password").Should().Be("Qa9!xxxx");
        Typed(at, "password_confirmation").Should().Be(Typed(at, "password"));
        Typed(below, "password_confirmation").Should().Be(Typed(below, "password"));
        below.Steps.Last().Action.Should().Be(BrowserActionType.AssertServerEnforces);
        at.Steps.Last().Action.Should().Be(BrowserActionType.AssertFormAccepted);
    }

    [Fact]
    public void A_declared_minimum_is_not_called_stated_and_a_field_stating_nothing_gets_no_length_test()
    {
        Design(SignUp("Use at least 8 characters", new() { ["minlength"] = "10" })).Tests
            .Single(t => t.FieldKey == "password" && t.Technique == "minlength").Name.Should().Contain("exactly 10 characters (the minimum)");
        Design(SignUp(null)).Tests.Should().NotContain(t => t.FieldKey == "password" && t.Technique.StartsWith("minlength"));
    }
}
