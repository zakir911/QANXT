using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Testing;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>EXP-011: `past-defect "kind" "value" because "..."` keeps a defect found before, and every
/// field of that kind, on every form, is asked to refuse the value that broke it.</summary>
public class PastDefectLibraryTests
{
    private static FormFieldModel Field(string key, string label, string type = "text") => new()
    {
        Key = key, Name = key, Label = label, ControlType = type, HasAssociatedLabel = true, Constraints = new(),
        Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Label, Value = label }
    };

    private static FormDesign Design(string rules, params FormFieldModel[] fields)
    {
        var form = new DiscoveredFormModel
        {
            Key = "f", Name = "Form", Action = "/submit", Method = "post", HasFormElement = true, HasCsrfToken = false,
            NoValidate = false, Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Css, Value = "form" },
            Fields = fields.ToList(),
            Buttons = new() { new FormButtonModel { Label = "Submit", Type = "submit", Role = "submit", Visible = true,
                Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "button", Name = "Submit" } } }
        };
        return FormTestDesigner.Design(new FormDesignContext(Guid.NewGuid(), form, "https://app.test/f", "/f", "Form", false,
            Array.Empty<CorrelatedEndpoint>(), new TestingProfile(), PastDefects: OwnerExpectations.Parse(rules).PastDefects));
    }

    private static List<DesignedTest> PastTests(FormDesign d) => d.Tests.Where(t => t.Technique == "past-defect").ToList();

    [Fact]
    public void Every_field_of_the_kind_is_asked_to_refuse_the_value_that_broke_it()
    {
        var design = Design("past-defect \"amount\" \"-0.01\" because \"a negative amount was accepted in release 3.2\"",
            Field("transferAmount", "Transfer amount"), Field("feeAmount", "Fee amount"), Field("reference", "Reference"));
        var tests = PastTests(design);
        tests.Select(t => t.FieldKey).Should().BeEquivalentTo("transferAmount", "feeAmount");
        var one = tests.Single(t => t.FieldKey == "transferAmount");
        one.Name.Should().Contain("refuses \"-0.01\" in Transfer amount (past defect, line 1)");
        one.Objective.Should().Contain("a negative amount was accepted in release 3.2");
        one.Priority.Should().Be(TestPriority.High);
        one.Tags.Should().Contain("past-defect");
        one.CoverageKeys.Should().Contain("past-defect:1");
        one.Steps.Should().Contain(s => s.Value == "-0.01");
    }

    [Fact]
    public void A_kind_of_several_words_needs_all_of_them_and_an_empty_value_is_named_as_such()
    {
        var design = Design("past-defect \"date of birth\" \"\" because \"an empty date of birth was saved\"",
            Field("dob", "Date of birth"), Field("startDate", "Start date"));
        var tests = PastTests(design);
        tests.Should().ContainSingle().Which.FieldKey.Should().Be("dob");
        tests[0].Name.Should().Contain("refuses an empty value in Date of birth");
    }

    [Fact]
    public void Without_a_library_no_test_is_designed_and_the_plan_says_it_needs_review()
    {
        PastTests(Design("", Field("transferAmount", "Transfer amount"))).Should().BeEmpty();
        var plan = OwnerExpectations.Plan(OwnerExpectations.Parse("search /x \"a\" finds \"b\""), "http://a.test/", false, new HashSet<string>(), null);
        plan.Gaps.Should().ContainSingle(g => g.Missing == "a library of defects found before, by kind of field" && g.Reason.StartsWith("Needs review"));
        var with = OwnerExpectations.Plan(OwnerExpectations.Parse("past-defect \"amount\" \"-1\" because \"x\""), "http://a.test/", false, new HashSet<string>(), null);
        with.Gaps.Should().NotContain(g => g.Missing.StartsWith("a library of defects"));
    }

    [Theory]
    [InlineData("past-defect \"--\" \"x\" because \"y\"", "Name the kind of field in words")]
    [InlineData("past-defect amount \"-1\" because \"y\"", "Write it as: past-defect")]
    [InlineData("past-defect \"amount\" \"-1\"", "Write it as: past-defect")]
    public void A_line_that_cannot_be_used_is_a_problem(string line, string why)
        => OwnerExpectations.Parse(line).Problems.Should().ContainSingle(p => p.Reason.StartsWith(why));
}
