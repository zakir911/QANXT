using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Applications;
using QaNxt.Application.Forms;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Testing;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>FUN-059: `close-account` designs a test that closes a configured account and tries to
/// sign in as it; the data-handling half is always left for a person.</summary>
public class CloseAccountStatementTests
{
    private static readonly IReadOnlySet<string> Accounts = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "tester two" };
    private static OwnerExpectations.Design Plan(string text, bool hasSignIn = true)
        => OwnerExpectations.Plan(OwnerExpectations.Parse(text), "http://shop.test/", hasSignIn, Accounts, "c.okafor");
    private static readonly ApplicationCredentials Credentials = new(
        "c.okafor", "primary-pass", null, null, null, null,
        new[] { new ApplicationIdentity("tester two", "t.two", "two-pass", "customer") });

    private const string Line = "close-account tester two on /settings/close press \"Close my account\"";

    [Fact]
    public void The_test_carries_the_account_the_screen_and_the_control_and_sends_the_account_to_the_worker()
    {
        var test = Plan(Line).Tests.Single();
        test.Technique.Should().Be("owner-close-account");
        test.Tags.Should().Contain("destructive");
        test.RunAsAccount.Should().BeNull("the test signs in as the primary account and acts as tester two through a page of their own");
        test.Steps.Select(s => s.Action).Should().Equal(BrowserActionType.Navigate, BrowserActionType.AssertAccountCloses);
        var value = JsonDocument.Parse(test.Steps[1].Value!).RootElement;
        value.GetProperty("account").GetString().Should().Be("tester two");
        value.GetProperty("screen").GetString().Should().Be("http://shop.test/settings/close");
        value.GetProperty("press").GetString().Should().Be("Close my account");

        var steps = test.Steps.Select(s => new TestStep { Action = s.Action, Value = s.Value, Description = s.Description });
        var (actors, problem) = TestRunService.ResolveActors(steps, Credentials);
        problem.Should().BeNull();
        actors.Should().ContainSingle(a => a.Account == "tester two" && a.Username == "t.two");
    }

    [Fact]
    public void The_data_handling_half_is_always_marked_for_review()
        => Plan(Line).Gaps.Should().ContainSingle(g => g.Missing == "what happens to tester two's data once the account is closed" && g.Reason.StartsWith("Needs review"));

    [Fact]
    public void The_primary_account_an_unknown_account_or_no_sign_in_form_is_not_a_test()
    {
        OwnerExpectations.Parse("close-account primary on /settings/close press \"Close\"").Problems.Should().ContainSingle(p => p.Reason.StartsWith("The primary account is the one"));
        Plan("close-account c.okafor on /settings/close press \"Close\"").Tests.Should().BeEmpty("the primary's username stands for primary");
        var unknown = Plan("close-account someone else on /settings/close press \"Close\"");
        unknown.Tests.Should().BeEmpty();
        unknown.Gaps.Should().ContainSingle(g => g.Missing == "closing the account someone else" && g.Reason.Contains("which is not configured on this application"));
        Plan("close-account c.okafor on /settings/close press \"Close\"").Gaps.Should().ContainSingle(g => g.Missing == "closing the account c.okafor" && g.Reason.Contains("is the primary account"));
        Plan(Line, hasSignIn: false).Gaps.Should().ContainSingle(g => g.Reason.Contains("no sign-in form"));
        Plan(Line, hasSignIn: false).Tests.Should().BeEmpty();
    }

    [Fact]
    public void A_line_written_wrongly_says_how_to_write_it()
    {
        OwnerExpectations.Parse("close-account tester two /settings/close").Problems.Should().ContainSingle(p => p.Reason.StartsWith("Write it as: close-account"));
        OwnerExpectations.Parse(Line).Any.Should().BeTrue();
    }
}
