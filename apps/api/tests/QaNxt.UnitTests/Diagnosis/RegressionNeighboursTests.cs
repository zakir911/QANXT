using FluentAssertions;
using QaNxt.Application.Diagnosis;
using QaNxt.Application.Forms;
using Xunit;

namespace QaNxt.UnitTests.Diagnosis;

/// <summary>SAN-005: neighbouring values are offered only inside the failing value's class.</summary>
public class RegressionNeighboursTests
{
    private static FormFieldModel Field(params (string, string)[] constraints)
        => new() { Key = "f", ControlType = "text", Constraints = constraints.ToDictionary(c => c.Item1, c => c.Item2) };

    private static string[] Values(FormFieldModel? field, string failing) => RegressionNeighbours.For(field, failing).Values.Select(v => v.Value).ToArray();

    [Fact]
    public void Above_a_maximum_the_neighbours_stay_above_it()
    {
        Values(Field(("max", "100")), "150").Should().Equal("101", "151");
        Values(Field(("max", "100")), "100.50").Should().Equal("100.01", "100.51");
    }

    [Fact]
    public void The_failing_value_itself_is_never_offered_as_its_own_neighbour()
        => Values(Field(("max", "100")), "101").Should().Equal("102");

    [Fact]
    public void Below_a_minimum_the_neighbours_stay_below_it()
        => Values(Field(("min", "18")), "12").Should().Equal("17", "11");

    [Fact]
    public void A_negative_value_with_no_limit_has_negative_neighbours()
    {
        Values(null, "-5").Should().Equal("-1", "-6");
        Values(null, "-0.50").Should().Equal("-0.01", "-0.51");
    }

    [Fact]
    public void A_value_inside_its_limits_or_with_none_gets_no_neighbour_and_a_reason()
    {
        var (values, reason) = RegressionNeighbours.For(Field(("max", "100")), "50");
        values.Should().BeEmpty();
        reason.Should().Contain("states no limit it breaks");
        RegressionNeighbours.For(null, "abc").Reason.Should().Contain("it is not a number");
        Values(Field(("min", "18")), "30").Should().BeEmpty("30 is above the minimum, so 17 would be in another class");
        Values(null, "0").Should().BeEmpty("zero is not negative");
        Values(null, "1").Should().BeEmpty();
        Values(Field(("maxlength", "5")), "abc").Should().BeEmpty("three characters is inside the limit");
    }

    [Fact]
    public void Over_and_under_a_stated_length_the_neighbours_keep_the_same_side()
    {
        Values(Field(("maxlength", "5")), "abcdefgh").Select(v => v.Length).Should().Equal(6, 9);
        Values(Field(("minlength", "8")), "abcde").Select(v => v.Length).Should().Equal(7, 4);
        Values(Field(("minlength", "8")), "a").Select(v => v.Length).Should().Equal(7);
    }
}
