using FluentAssertions;
using QaNxt.Application.Forms;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>UAT-005: each business domain has policies every application in it has; one no stated rule
/// mentions is a rule nobody checks.</summary>
public class DomainPolicyChecklistTests
{
    private static IEnumerable<string> Topics(string? domain, string? rules) => DomainKnowledge.UnstatedPolicies(domain, rules).Select(t => t.Topic);

    [Fact]
    public void A_bank_with_no_rules_is_asked_for_every_policy_a_bank_has()
        => Topics("banking", null).Should().BeEquivalentTo("transaction limits", "approvals: who must approve what", "fees and charges",
            "rates: interest, tax or exchange", "rounding of money", "refunds and cancellations", "eligibility: age, residency or status", "retention and deletion of personal data");

    [Fact]
    public void A_policy_a_rule_mentions_is_not_asked_again_and_words_match_at_their_start()
    {
        var left = Topics("banking", "The FEE is 1% of the amount.\nA payment needs approval above 10,000.\nInterest accrues daily.").ToList();
        left.Should().NotContain("fees and charges").And.NotContain("approvals: who must approve what").And.NotContain("rates: interest, tax or exchange");
        left.Should().Contain("rounding of money");
        Topics("banking", "coffee is free").Should().Contain("fees and charges", "a word inside another word is not a mention");
    }

    [Fact]
    public void Each_domain_gets_its_own_policies_and_an_unknown_one_gets_none()
    {
        Topics("logistics", null).Should().BeEquivalentTo("stock and availability", "cut-off times and deadlines");
        Topics("healthcare", null).Should().BeEquivalentTo("eligibility: age, residency or status", "retention and deletion of personal data");
        Topics("other", null).Should().BeEmpty();
        Topics(null, null).Should().BeEmpty();
        Topics("no-such-domain", null).Should().BeEmpty();
    }
}
