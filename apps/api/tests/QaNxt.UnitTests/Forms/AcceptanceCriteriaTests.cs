using FluentAssertions;
using QaNxt.Application.Forms;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>UAT-001, UAT-002: Given/When/Then read into the rule language, and what cannot be
/// read is listed rather than guessed at.</summary>
public class AcceptanceCriteriaTests
{
    private const string Refusal = """
        Feature: Credit notes
          Scenario: Credit over the invoice is refused
            Given I am on /invoices/credit
            When I enter amount as 5000
            And I enter "invoice" as "INV-1"
            And I submit
            Then it is refused
        """;

    [Fact]
    public void A_refusal_scenario_becomes_a_submission_rule_with_its_screen_values_and_verdict()
    {
        var (text, vague) = AcceptanceCriteria.Expand(Refusal);
        vague.Should().BeEmpty();
        text.Split('\n').Select(l => l.Trim()).Where(l => l.Length > 0).Should().Equal(
            "# Feature: Credit notes",
            "rule CREDIT_OVER_THE_INVOICE_IS_REFUSED",
            "means   Credit over the invoice is refused",
            "submit  amount = 5000, invoice = INV-1",
            "on      /invoices/credit",
            "expect  refused");
        var block = BusinessRuleFile.Blocks(Refusal).Should().ContainSingle().Subject;
        block.Kind.Should().Be(BusinessRuleKind.Submission);
        block.Screen.Should().Be("/invoices/credit");
        BusinessRuleFile.Summarise(Refusal).Should().Be((1, 0));
    }

    [Theory]
    [InlineData("Then total = net + vat", "expect  total == net + vat")]
    [InlineData("Then the total equals net + vat", "expect  total == net + vat")]
    [InlineData("Then the total should be net + vat", "expect  total == net + vat")]
    [InlineData("Then discount is at most 0.2 * subtotal", "expect  discount <= 0.2 * subtotal")]
    [InlineData("Then balance is at least 0", "expect  balance >= 0")]
    [InlineData("Then total >= net", "expect  total >= net")]
    [InlineData("Then the balance stays unchanged on /accounts/1", "unchanged balance on /accounts/1")]
    [InlineData("Then the submission is accepted", "expect  accepted")]
    public void Each_outcome_shape_is_read_into_its_rule_line(string then, string expected)
    {
        var (text, vague) = AcceptanceCriteria.Expand($"Scenario: S\n  Given I am on /a\n  {then}");
        vague.Should().BeEmpty();
        text.Split('\n').Select(l => l.Trim()).Should().Contain(expected);
    }

    [Fact]
    public void A_given_about_what_the_screen_shows_becomes_a_when_line()
    {
        var (text, _) = AcceptanceCriteria.Expand("Scenario: S\n  Given I am on /a\n  And the status is not Draft\n  Then total = net");
        text.Split('\n').Select(l => l.Trim()).Should().Contain("when    status is not Draft");
    }

    [Fact]
    public void An_outline_makes_one_rule_per_example_row_with_the_values_put_in()
    {
        const string outline = """
            Scenario Outline: Weight limits
              Given I am on /checkout
              When I submit country = <country>, weight = <weight>
              Then it is <outcome>
              Examples:
                | country | weight | outcome  |
                | UK      | 25     | accepted |
                | FR      | 25     | refused  |
                | FR      | 5      |
            """;
        var (text, vague) = AcceptanceCriteria.Expand(outline);
        var blocks = BusinessRuleFile.Blocks(outline);
        blocks.Select(b => b.Id).Should().Equal("WEIGHT_LIMITS_EXAMPLE_1", "WEIGHT_LIMITS_EXAMPLE_2");
        blocks[1].Text.Should().Contain("submit  country = FR, weight = 25").And.Contain("expect  refused");
        blocks[1].Means.Should().Be("Weight limits (country FR, weight 25, outcome refused)");
        vague.Should().ContainSingle(v => v.Reason.Contains("3 cells") == false && v.Reason.Contains("2 cells"), "a short row is named, not guessed at");
        text.Should().NotContain("<country>");
    }

    [Fact]
    public void Steps_it_cannot_read_are_listed_with_a_reason_and_left_as_comments()
    {
        const string vagueText = """
            Scenario: Looks right
              Given I am logged in as an admin
              When I open the dashboard
              Then the page looks right
            Scenario: No outcome
              Given I am on /a
            """;
        var (text, vague) = AcceptanceCriteria.Expand(vagueText);
        vague.Select(v => (v.Scenario, v.Step)).Should().BeEquivalentTo(new[]
        {
            ("Looks right", "Given I am logged in as an admin"),
            ("Looks right", "When I open the dashboard"),
            ("Looks right", "Then the page looks right"),
            ("Looks right", "(all Then steps)"),
            ("No outcome", "(none)")
        });
        vague.Single(v => v.Step == "Then the page looks right").Reason.Should().Contain("a comparison of figures");
        text.Should().Contain("# not checkable: the page looks right");
        BusinessRuleFile.Summarise(vagueText).Should().Be((0, 2), "both scenarios are rules with no expectation, which the summary counts as incomplete");
    }

    [Fact]
    public void A_file_with_no_scenario_is_left_exactly_as_it_was()
    {
        const string rules = "rule A\r\n  on /a\r\n  expect total == net\r\n# Then this is a comment";
        AcceptanceCriteria.Expand(rules).Text.Should().Be(rules, "an owner's file is not rewritten, line endings included, when it holds no scenario");
    }

    [Fact]
    public void A_chained_comparison_is_not_read_as_one_rule()
    {
        AcceptanceCriteria.Expand("Scenario: S\n  Given I am on /a\n  Then 0 < rate < 10").Uncheckable
            .Should().Contain(v => v.Step == "Then 0 < rate < 10", "the rule language compares two sides, so this is for a person to split");
    }

    [Fact]
    public void Scenarios_and_written_rules_can_share_a_file()
    {
        var text = "rule WRITTEN\n  on /a\n  expect total == net\n\n" + Refusal;
        BusinessRuleFile.Blocks(text).Select(b => b.Id).Should().Equal("WRITTEN", "CREDIT_OVER_THE_INVOICE_IS_REFUSED");
    }
}
