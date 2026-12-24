using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Applications;
using QaNxt.Application.Forms;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Testing;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>FUN-061: `role-change` designs a test in which the primary account takes a right away
/// from another account and that account's open session must lose it.</summary>
public class RoleChangeStatementTests
{
    private static readonly IReadOnlySet<string> Accounts = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "tester two" };
    private static OwnerExpectations.Design Plan(string text, bool hasSignIn = true)
        => OwnerExpectations.Plan(OwnerExpectations.Parse(text), "http://shop.test/", hasSignIn, Accounts, "admin.a");
    private static readonly ApplicationCredentials Credentials = new(
        "admin.a", "primary-pass", null, null, null, null,
        new[] { new ApplicationIdentity("tester two", "t.two", "two-pass", "clerk") });

    private const string Line = "role-change tester two on /admin/users/u-2 press \"Remove ordering\" then /orders/new refused";

    [Fact]
    public void The_test_carries_both_screens_and_sends_the_changed_account_to_the_worker()
    {
        var test = Plan(Line).Tests.Single();
        test.Technique.Should().Be("owner-role-change");
        test.Tags.Should().Contain("destructive");
        test.RunAsAccount.Should().BeNull("the administrator is the primary account");
        test.Steps.Select(s => s.Action).Should().Equal(BrowserActionType.Navigate, BrowserActionType.AssertRoleChangeApplies);
        var value = JsonDocument.Parse(test.Steps[1].Value!).RootElement;
        value.GetProperty("account").GetString().Should().Be("tester two");
        value.GetProperty("admin").GetString().Should().Be("http://shop.test/admin/users/u-2");
        value.GetProperty("press").GetString().Should().Be("Remove ordering");
        value.GetProperty("refused").GetString().Should().Be("http://shop.test/orders/new");

        var steps = test.Steps.Select(s => new TestStep { Action = s.Action, Value = s.Value, Description = s.Description });
        var (actors, problem) = TestRunService.ResolveActors(steps, Credentials);
        problem.Should().BeNull();
        actors.Should().ContainSingle(a => a.Account == "tester two" && a.Username == "t.two");
    }

    [Fact]
    public void The_primary_account_an_unknown_account_a_shape_or_no_sign_in_form_is_a_gap_and_says_which()
    {
        Plan("role-change admin.a on /admin/users/u-2 press \"X\" then /orders/new refused").Gaps.Should().ContainSingle(g => g.Reason.Contains("is the primary account, which makes the change"));
        Plan("role-change nobody on /admin/users/u-2 press \"X\" then /orders/new refused").Gaps.Should().ContainSingle(g => g.Reason.Contains("which is not configured on this application"));
        Plan("role-change tester two on /admin/users/{id} press \"X\" then /orders/new refused").Gaps.Should().ContainSingle(g => g.Reason.Contains("{placeholder}"));
        Plan("role-change tester two on /admin/users/u-2 press \"X\" then /orders/{id} refused").Gaps.Should().ContainSingle(g => g.Reason.Contains("{placeholder}"));
        Plan(Line, hasSignIn: false).Gaps.Should().ContainSingle(g => g.Reason.Contains("no sign-in form"));
        foreach (var text in new[] { "role-change admin.a on /a press \"X\" then /b refused", Line })
            Plan(text, hasSignIn: text != Line).Tests.Should().BeEmpty();
    }

    [Theory]
    [InlineData("role-change tester two on /admin/users/u-2 press \"X\" then /admin/users/u-2 refused", "The screen the role is changed on is the administrator's")]
    [InlineData("role-change tester two on /admin/users/u-2 press \"X\"", "Write it as: role-change")]
    public void A_line_that_cannot_be_tested_is_a_problem(string line, string why)
        => OwnerExpectations.Parse(line).Problems.Should().ContainSingle(p => p.Reason.StartsWith(why));
}
