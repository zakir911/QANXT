using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>E2E-009: `effect ... changes "X" on /s by n` checks a journey's result on another screen.
/// E2E-008 / DAT-009: `effect ... refused leaves "X" on /s unchanged` forces a failure part-way.</summary>
public class EffectStatementTests
{
    private static readonly IReadOnlySet<string> Accounts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static OwnerExpectations.Design Plan(string text)
        => OwnerExpectations.Plan(OwnerExpectations.Parse(text), "http://bank.test/", true, Accounts, "c.okafor");

    private const string By = "effect /payments/new \"Reference\" with \"Amount\" = \"10\" press \"Pay\" changes \"Balance\" on /accounts/acc-1 by -10.50";
    private const string Refused = "effect /payments/new \"Reference\" with \"Payee\" = \"nobody\" press \"Pay\" refused leaves \"Balance\" on /accounts/acc-1 unchanged and nothing on /transactions, /payments";

    [Fact]
    public void A_change_carries_the_submission_the_figure_and_the_amount()
    {
        var test = Plan(By).Tests.Single();
        test.Technique.Should().Be("owner-effect");
        var v = JsonDocument.Parse(test.Steps.Single(s => s.Action == BrowserActionType.AssertJourneyEffect).Value!).RootElement;
        v.GetProperty("create").GetString().Should().Be("http://bank.test/payments/new");
        v.GetProperty("figure").GetString().Should().Be("Balance");
        v.GetProperty("on").GetString().Should().Be("http://bank.test/accounts/acc-1");
        v.GetProperty("by").GetDecimal().Should().Be(-10.50m);
        v.GetProperty("refused").GetBoolean().Should().BeFalse();
    }

    [Fact]
    public void A_refusal_carries_every_screen_that_must_show_nothing()
    {
        var test = Plan(Refused).Tests.Single();
        test.Technique.Should().Be("owner-rollback");
        var v = JsonDocument.Parse(test.Steps.Single().Value!).RootElement;
        v.GetProperty("refused").GetBoolean().Should().BeTrue();
        v.GetProperty("with").EnumerateArray().Single().GetProperty("value").GetString().Should().Be("nobody");
        v.GetProperty("nothingOn").EnumerateArray().Select(x => x.GetString()).Should().Equal("http://bank.test/transactions", "http://bank.test/payments");
        (v.TryGetProperty("by", out var by) ? by.ValueKind : JsonValueKind.Null).Should().Be(JsonValueKind.Null);
    }

    [Fact]
    public void Each_kind_not_stated_needs_review()
    {
        const string effect = "what a journey does to figures on other screens", rollback = "what a submission refused part-way leaves behind";
        var none = Plan("search /x \"a\" finds \"b\"").Gaps.Select(g => g.Missing).ToList();
        none.Should().Contain(effect).And.Contain(rollback);
        Plan(By).Gaps.Select(g => g.Missing).Should().NotContain(effect).And.Contain(rollback);
        Plan(Refused).Gaps.Select(g => g.Missing).Should().Contain(effect).And.NotContain(rollback);
    }

    [Theory]
    [InlineData("effect /p Reference press \"Pay\" changes \"Balance\" on /a by -10", "Write the submission")]
    [InlineData("effect /p \"Reference\" press \"Pay\" changes \"Balance\" on accounts by -10", "Name each screen")]
    [InlineData("effect /p \"Reference\" press \"Pay\" refused leaves \"Balance\" on /a unchanged and nothing on transactions", "Name each screen")]
    [InlineData("effect /p \"Reference\" press \"Pay\" changes \"Balance\" on /a by ten", "Write the change as a number")]
    [InlineData("effect /p \"Reference\" press \"Pay\" moves the balance", "Write it as: effect")]
    public void A_line_that_cannot_be_tested_is_a_problem(string line, string why)
        => OwnerExpectations.Parse(line).Problems.Should().ContainSingle(p => p.Reason.StartsWith(why));

    [Fact]
    public void A_screen_named_by_its_shape_is_a_gap()
    {
        Plan("effect /p \"R\" press \"Pay\" changes \"Balance\" on /accounts/{id} by -1").Gaps.Should().ContainSingle(g => g.Missing.StartsWith("a submission on /p changing Balance") && g.Reason.Contains("{placeholder}"));
        var design = Plan("effect /p \"R\" press \"Pay\" refused leaves \"Balance\" on /a unchanged and nothing on /transactions/{id}");
        design.Tests.Should().BeEmpty();
        design.Gaps.Should().ContainSingle(g => g.Missing.StartsWith("a refused submission on /p") && g.Reason.Contains("{placeholder}"));
    }
}
