using FluentAssertions;
using QaNxt.Application.Applications;
using QaNxt.Application.Forms;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Testing;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>E2E-002: a workflow whose moves are made by different accounts.</summary>
public class WorkflowAcrossRolesTests
{
    private static readonly IReadOnlySet<string> Accounts = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "teller duarte", "supervisor vance" };

    private static OwnerExpectations.Design Plan(string text, bool hasSignIn = true, IReadOnlySet<string>? accounts = null)
        => OwnerExpectations.Plan(OwnerExpectations.Parse(text), "http://bank.test/", hasSignIn, accounts ?? Accounts, "c.okafor");

    private const string Crossing = """
        workflow PAYEE_APPROVAL
          record  /payees/p-9
          status  Status
          move    draft -> pending     by teller duarte     on /payees/p-9  submit action = submit
          move    pending -> approved  by supervisor vance  on /payees/p-9  submit action = approve
          move    approved -> draft    by primary           on /payees/p-9  submit action = reset
          refuse  pending              by teller duarte     on /payees/p-9  submit action = approve
        """;

    private static readonly ApplicationCredentials Credentials = new(
        "c.okafor", "customer-pass", "primary-token", null, null, null,
        new[]
        {
            new ApplicationIdentity("supervisor vance", "s.vance", "supervisor-pass", "supervisor"),
            new ApplicationIdentity("teller duarte", "t.duarte", "teller-pass", "teller"),
            new ApplicationIdentity("auditor", "a.sima", "", "auditor")
        });

    [Fact]
    public void The_accounts_a_workflow_moves_are_made_by_are_read_in_order_once_each()
    {
        OwnerExpectations.WorkflowActors(Crossing).Should().Equal("teller duarte", "supervisor vance", "primary");
        OwnerExpectations.ParseWorkflows(Crossing).Single().Actors.Should().Equal("teller duarte", "supervisor vance", "primary");
        // A 'by' in a means line, or anywhere but a move or refuse, is not an account.
        OwnerExpectations.WorkflowActors("workflow X\n  means approved by the board on /x\n  move a -> b on /x submit y = 1").Should().BeEmpty();
    }

    [Fact]
    public void A_crossing_workflow_is_designed_as_one_test_and_an_unknown_mover_is_a_gap_naming_it()
    {
        var plan = Plan(Crossing);
        plan.Tests.Should().ContainSingle(t => t.Technique == "owner-workflow");
        plan.Gaps.Should().NotContain(g => g.Missing.StartsWith("a journey that crosses roles"));

        var unknown = Plan(Crossing.Replace("by supervisor vance", "by manager nobody"));
        unknown.Tests.Should().NotContain(t => t.Technique == "owner-workflow");
        unknown.Gaps.Should().Contain(g => g.Reason.Contains("\"manager nobody\"") && g.Reason.Contains("not configured"));

        var noForm = Plan(Crossing, hasSignIn: false);
        noForm.Tests.Should().NotContain(t => t.Technique == "owner-workflow");
        noForm.Gaps.Should().Contain(g => g.Reason.Contains("no sign-in form to sign in as them through"));
    }

    [Fact]
    public void Workflows_walked_as_one_account_need_review_for_a_journey_across_roles_but_only_where_there_are_roles()
    {
        var single = Crossing.Replace(" by teller duarte    ", "").Replace(" by supervisor vance ", "").Replace(" by primary          ", "").Replace(" by teller duarte", "");
        OwnerExpectations.WorkflowActors(single).Should().BeEmpty();
        Plan(single).Gaps.Should().Contain(g => g.Missing == "a journey that crosses roles (request, approve, fulfil)" && g.Reason.StartsWith("Needs review"));
        // One crossing workflow beside a single-account one is enough: a journey across roles is stated.
        Plan(single.Replace("PAYEE_APPROVAL", "PAYEE_SOLO").Replace("/payees/p-9", "/payees/p-8") + "\n" + Crossing).Gaps
            .Should().NotContain(g => g.Missing.StartsWith("a journey that crosses roles"));
        // One account configured: there is no other role to cross to, so nothing is asked.
        Plan(single, accounts: new HashSet<string>()).Gaps.Should().NotContain(g => g.Missing.StartsWith("a journey that crosses roles"));
        // No workflow at all is the other gap, not this one.
        Plan("search /x \"a\" finds \"b\"").Gaps.Should().NotContain(g => g.Missing.StartsWith("a journey that crosses roles"));
    }

    private static TestStep Step(BrowserActionType action, string? value) => new() { Action = action, Value = value, Description = "s" };

    [Fact]
    public void The_worker_is_sent_credentials_for_exactly_the_accounts_the_moves_name()
    {
        var steps = new[] { Step(BrowserActionType.Navigate, null), Step(BrowserActionType.AssertWorkflow, Crossing) };
        var (actors, problem) = TestRunService.ResolveActors(steps, Credentials);
        problem.Should().BeNull();
        actors.Select(a => (a.Account, a.Username, a.Password)).Should().Equal(
            ("teller duarte", "t.duarte", "teller-pass"), ("supervisor vance", "s.vance", "supervisor-pass"), ("primary", "c.okafor", "customer-pass"));

        // A step that is not a workflow sends nobody else's password, even when its text says 'by'.
        TestRunService.ResolveActors(new[] { Step(BrowserActionType.AssertText, "move a -> b by supervisor vance on /x submit y = 1") }, Credentials)
            .Actors.Should().BeEmpty();
    }

    [Fact]
    public void A_mover_no_longer_configured_or_without_a_password_is_a_stated_problem_not_someone_else()
    {
        var gone = TestRunService.ResolveActors(new[] { Step(BrowserActionType.AssertWorkflow, Crossing.Replace("teller duarte", "teller gone")) }, Credentials);
        gone.Actors.Should().BeEmpty();
        gone.Problem.Should().Contain("made by teller gone").And.Contain("no longer configured");
        TestRunService.ResolveActors(new[] { Step(BrowserActionType.AssertWorkflow, Crossing.Replace("teller duarte", "auditor")) }, Credentials)
            .Problem.Should().Contain("made by auditor");
        TestRunService.ResolveActors(new[] { Step(BrowserActionType.AssertWorkflow, Crossing) }, Credentials with { Password = null })
            .Problem.Should().Contain("made by primary");
    }
}
