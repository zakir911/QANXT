using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>
/// SMK-007, SMK-011, SMK-013, SAN-009 and FUN-060: what an owner states about landing pages, access,
/// a known search and the critical flow becomes one test per line, run as the account named, and
/// what is not stated is said to need review.
/// </summary>
public class OwnerExpectationsTests
{
    private static readonly IReadOnlySet<string> Accounts = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "teller duarte", "supervisor vance" };

    private const string File = """
        rule SURCHARGE_ON_NET
          on      /billing/invoices/{id}
          expect  fuelSurcharge == invoiceNet * 0.115
        landing  primary            /accounts
        landing  supervisor vance   /admin        # the supervisor's home
        access   teller duarte      /admin        refused
        access   supervisor vance   /admin        allowed
        access   teller duarte      /admin "Freeze account" withheld
        access   supervisor vance   /admin "Freeze account" offered
        search   /transactions "Tesco" finds "TESCO STORES"
        critical "Pay a payee"
        """;

    private static OwnerExpectations.Design Plan(string text, bool hasSignIn = true)
        => OwnerExpectations.Plan(OwnerExpectations.Parse(text), "http://bank.test/", hasSignIn, Accounts, "c.okafor");

    private static JsonElement Value(DesignedTest test, BrowserActionType action)
        => JsonDocument.Parse(test.Steps.Single(s => s.Action == action).Value!).RootElement;

    private const string Workflow = """
        rule A_RULE
          on      /payments
          means   A rule before the workflow.
        workflow FROZEN_ACCOUNT
          as      supervisor vance
          record  /accounts/acc-1001
          status  Status
          move    open -> frozen  on /admin  submit accountId = acc-1001  press Freeze
          move    frozen -> open  on /admin  submit accountId = acc-1001  press Freeze
          refuse  frozen  on /payments/transfer?step=3  submit payeeId = pay-1, amount = 1.00
          expect  total == 1
        """;

    [Fact]
    public void A_search_line_marked_exact_asks_for_the_term_only_as_typed()
    {
        // FUN-039: without "exact" the worker also tries the term in another case and in part.
        Value(Plan("search /transactions \"Tesco\" finds \"TESCO STORES\" exact").Tests.Single(), BrowserActionType.AssertSearchFinds)
            .GetProperty("exact").GetBoolean().Should().BeTrue();
        Value(Plan("search /transactions \"Tesco\" finds \"TESCO STORES\"").Tests.Single(), BrowserActionType.AssertSearchFinds)
            .TryGetProperty("exact", out _).Should().BeFalse();
    }

    [Fact]
    public void A_workflow_block_becomes_one_test_run_as_its_account_carrying_the_whole_block()
    {
        // FUN-073/074/075.
        var test = Plan(Workflow).Tests.Single(t => t.Technique == "owner-workflow");
        test.RunAsAccount.Should().Be("supervisor vance");
        test.Category.Should().Be(TestCategory.Workflow);
        test.Steps[0].Url.Should().Be("http://bank.test/accounts/acc-1001");
        var text = test.Steps.Single(s => s.Action == BrowserActionType.AssertWorkflow).Value!;
        text.Should().StartWith("workflow FROZEN_ACCOUNT");
        text.Should().Contain("refuse  frozen  on /payments/transfer?step=3  submit payeeId = pay-1, amount = 1.00");
        // The block ends at the first line that is not one of its keys.
        text.Should().NotContain("expect");
        // And a later rule's own `means` is that rule's, not another line of the workflow.
        Plan(Workflow + "rule NEXT\n  on /x\n  means said later\n").Tests.Single(t => t.Technique == "owner-workflow")
            .Steps.Single(s => s.Action == BrowserActionType.AssertWorkflow).Value.Should().NotContain("said later");
        Plan(Workflow).Gaps.Should().NotContain(g => g.Missing.StartsWith("the states a record moves through"));
        // Without an `as` line it runs as the primary account.
        Plan(Workflow.Replace("  as      supervisor vance\n", "")).Tests.Single(t => t.Technique == "owner-workflow").RunAsAccount.Should().BeNull();
    }

    [Fact]
    public void A_workflow_that_cannot_run_is_a_gap_saying_why_and_none_stated_needs_review()
    {
        Plan(Workflow.Replace("supervisor vance", "auditor nobody")).Gaps.Should().Contain(g => g.Reason.Contains("auditor nobody"));
        Plan(Workflow.Replace("/accounts/acc-1001", "/accounts/{id}")).Gaps.Should().Contain(g => g.Reason.Contains("names no record to open"));
        Plan(Workflow.Replace("  status  Status\n", "")).Gaps.Should().Contain(g => g.Reason.Contains("what the record screen calls its state"));
        Plan(Workflow.Replace("  record  /accounts/acc-1001\n", "")).Gaps.Should().Contain(g => g.Reason.Contains("names no record"));
        var noMoves = string.Join("\n", Workflow.Split('\n').Where(l => !l.TrimStart().StartsWith("move")));
        Plan(noMoves).Gaps.Should().Contain(g => g.Reason.Contains("states no move"));
        foreach (var broken in new[] { Workflow.Replace("supervisor vance", "auditor nobody"), noMoves })
            Plan(broken).Tests.Should().NotContain(t => t.Technique == "owner-workflow");
        Plan(File).Gaps.Should().Contain(g => g.Missing.StartsWith("the states a record moves through") && g.Reason.StartsWith("Needs review"));
    }

    [Fact]
    public void A_workflow_after_a_rule_is_not_read_into_the_rule()
    {
        // Without the stop, the indented move lines would continue the rule's `means`.
        BusinessRuleFile.Blocks(Workflow + "\n").Should().BeEmpty("the rule before the workflow has no expectation of its own");
        var rule = BusinessRuleFile.Blocks(Workflow.Replace("  means   A rule before the workflow.", "  means   A rule.\n  expect  a == 1")).Single();
        rule.Means.Should().Be("A rule.");
        rule.Text.Should().NotContain("move");
    }

    [Fact]
    public void Every_line_becomes_one_test_run_as_the_account_it_names()
    {
        var design = Plan(File);
        design.Tests.Select(t => t.Key).Should().BeEquivalentTo(
            "owner:landing:primary", "owner:landing:supervisor-vance",
            "owner:access:teller-duarte:/admin::refused", "owner:access:supervisor-vance:/admin::allowed",
            "owner:access:teller-duarte:/admin:freeze-account:withheld", "owner:access:supervisor-vance:/admin:freeze-account:offered",
            "owner:search:/transactions:tesco");
        design.Tests.Single(t => t.Key == "owner:landing:primary").RunAsAccount.Should().BeNull("primary is the account a run signs in as anyway");
        design.Tests.Single(t => t.Key.EndsWith("::refused")).RunAsAccount.Should().Be("teller duarte");
        design.CriticalTests.Should().Equal("Pay a payee");
        design.Gaps.Where(g => g.Reason.StartsWith("Needs review")).Select(g => g.Missing).Should().BeEquivalentTo(
            new[] { "the page each account lands on after signing in", "the same record saved from two tabs",
                    "the states a record moves through, and the moves allowed between them", "deleting a record others depend on", "the screens that depend on a record, after it changes", "the emails and notifications actions send", "where a created record must appear: lists, search, reports and other modules", "records made on an earlier build, after an upgrade", "importing files: valid, with bad rows, duplicate, empty, malformed and late", "what a journey does to figures on other screens", "what a submission refused part-way leaves behind", "report date filters at a period's boundary and across time zones", "report totals recalculated from the raw records", "the whole life of a record: create, change, use, close, archive", "a library of defects found before, by kind of field", "personal data in server logs", "requests to correct personal data", "requests to erase personal data", "the expected behaviour of a new or changed feature", "the layout differences allowed between browsers",
                    "access to /admin for primary", "access to \"Freeze account\" on /admin for primary",
                    "the alternative and failure paths of the critical flow \"Pay a payee\"" },
            "the teller's landing, the two-tab policy and a workflow (FUN-073) are not stated, and nor is whether the primary "
            + "account may open /admin or use its \"Freeze account\": the file states both for the teller and the supervisor only "
            + "(API-015 names an undecided cell of the matrix rather than leaving it blank)");
        design.Gaps.Single(g => g.Missing == "the page each account lands on after signing in").Reason.Should().Contain("no landing page is stated for teller duarte,");
    }

    [Fact]
    public void A_landing_test_reads_where_sign_in_left_the_page_without_opening_anything()
    {
        var landing = Plan(File).Tests.Single(t => t.Key == "owner:landing:supervisor-vance");
        landing.Steps.Should().ContainSingle().Which.Action.Should().Be(BrowserActionType.AssertAccess);
        Value(landing, BrowserActionType.AssertAccess).GetProperty("expect").GetString().Should().Be("lands");
        Value(landing, BrowserActionType.AssertAccess).GetProperty("path").GetString().Should().Be("/admin");
    }

    [Fact]
    public void An_access_test_opens_the_screen_then_reads_the_access_with_the_control_named()
    {
        var withheld = Plan(File).Tests.Single(t => t.Key.EndsWith(":withheld"));
        withheld.Steps[0].Action.Should().Be(BrowserActionType.Navigate);
        withheld.Steps[0].Url.Should().Be("http://bank.test/admin");
        var value = Value(withheld, BrowserActionType.AssertAccess);
        value.GetProperty("expect").GetString().Should().Be("withheld");
        value.GetProperty("control").GetString().Should().Be("Freeze account");
        withheld.Priority.Should().Be(TestPriority.Critical);
        withheld.Tags.Should().Contain("role-matrix");
    }

    [Fact]
    public void A_refusal_no_other_account_is_allowed_is_not_designed_and_says_why()
    {
        var design = Plan("access teller duarte /admin refused\naccess teller duarte /admin allowed");
        design.Tests.Should().ContainSingle(t => t.Key.EndsWith("::allowed"), "the same account allowed is not a pair");
        design.Gaps.Should().Contain(g => g.Reason.Contains("is not paired") && g.Action.Contains("allowed"));

        Plan("access teller duarte /admin \"Freeze account\" withheld").Tests.Should().BeEmpty();
    }

    [Fact]
    public void An_unknown_account_a_placeholder_address_and_an_unreadable_line_are_each_named()
    {
        var design = Plan("""
            landing auditor sima /audit
            access supervisor vance /accounts/{id} allowed
            access teller duarte /admin offered
            search /transactions Tesco finds TESCO
            """);
        design.Tests.Should().BeEmpty();
        design.Gaps.Should().Contain(g => g.Reason.Contains("\"auditor sima\", which is not configured") && g.Reason.Contains("supervisor vance"));
        design.Gaps.Should().Contain(g => g.Reason.Contains("{placeholder}"));
        design.Gaps.Should().Contain(g => g.Missing.StartsWith("line 3") && g.Reason.Contains("about a control"));
        design.Gaps.Should().Contain(g => g.Missing.StartsWith("line 4") && g.Reason.Contains("search /path \"term\" finds"));
    }

    [Fact]
    public void Nothing_stated_needs_review_for_each_kind_and_names_the_accounts_without_a_landing()
    {
        var gaps = Plan(string.Empty).Gaps;
        gaps.Where(g => g.Reason.StartsWith("Needs review")).Select(g => g.Missing).Should().BeEquivalentTo(
            "the page each account lands on after signing in", "which account may open which screen, and use which control",
            "a search on known data", "the single most important business flow", "the same record saved from two tabs",
            "the states a record moves through, and the moves allowed between them", "deleting a record others depend on",
            "the screens that depend on a record, after it changes", "the emails and notifications actions send", "where a created record must appear: lists, search, reports and other modules", "records made on an earlier build, after an upgrade", "importing files: valid, with bad rows, duplicate, empty, malformed and late", "what a journey does to figures on other screens", "what a submission refused part-way leaves behind", "report date filters at a period's boundary and across time zones", "report totals recalculated from the raw records", "the whole life of a record: create, change, use, close, archive", "a library of defects found before, by kind of field", "personal data in server logs", "requests to correct personal data", "requests to erase personal data", "the expected behaviour of a new or changed feature", "the layout differences allowed between browsers");
        gaps.Single(g => g.Missing.StartsWith("the page each account")).Reason.Should().Contain("primary, supervisor vance, teller duarte");

        Plan("landing c.okafor /accounts").Gaps.Single(g => g.Missing.StartsWith("the page each account")).Reason
            .Should().NotContain("primary", "the primary's username stands for primary");
    }

    [Fact]
    public void A_two_tab_policy_becomes_a_test_that_opens_the_screen_and_saves_twice()
    {
        var test = Plan("concurrent /customers/c-1/edit \"Name\" refused").Tests.Single();
        test.Key.Should().Be("owner:concurrent:/customers/c-1/edit:name");
        test.Category.Should().Be(TestCategory.DataIntegrity);
        test.Tags.Should().Contain("writes", "it saves the record twice");
        test.Steps[0].Url.Should().Be("http://bank.test/customers/c-1/edit");
        var value = Value(test, BrowserActionType.AssertConcurrentEdit);
        value.GetProperty("field").GetString().Should().Be("Name");
        value.GetProperty("expect").GetString().Should().Be("refused");
        Value(Plan("concurrent /customers/c-1/edit \"Name\" last-wins").Tests.Single(), BrowserActionType.AssertConcurrentEdit)
            .GetProperty("expect").GetString().Should().Be("last-wins");
        Plan("concurrent /customers/c-1/edit \"Name\" refused").Gaps.Should().NotContain(g => g.Missing == "the same record saved from two tabs");
    }

    [Fact]
    public void A_swipe_and_a_pinch_become_gesture_tests_with_what_should_follow()
    {
        var design = Plan("swipe left on /gallery \"Photo 1\" shows \"Photo 2\"\npinch in on /map \"Map\"");
        var swipe = Value(design.Tests.Single(t => t.Technique == "owner-gesture" && t.Key.Contains("swipe")), BrowserActionType.AssertGesture);
        swipe.GetProperty("gesture").GetString().Should().Be("swipe");
        swipe.GetProperty("direction").GetString().Should().Be("left");
        swipe.GetProperty("target").GetString().Should().Be("Photo 1");
        swipe.GetProperty("shows").GetString().Should().Be("Photo 2");
        var pinch = design.Tests.Single(t => t.Key.Contains("pinch"));
        Value(pinch, BrowserActionType.AssertGesture).GetProperty("direction").GetString().Should().Be("in");
        Value(pinch, BrowserActionType.AssertGesture).TryGetProperty("shows", out _).Should().BeFalse();
        pinch.Expected.Should().Contain("\"Map\" shrinks");
    }

    [Fact]
    public void A_misspelt_two_tab_or_gesture_line_is_named_with_the_shape_to_write()
    {
        var gaps = Plan("concurrent /customers/c-1/edit Name refused\nswipe left /gallery \"Photo 1\"\npinch sideways on /map \"Map\"").Gaps;
        gaps.Should().Contain(g => g.Missing.StartsWith("line 1") && g.Reason.Contains("refused (or last-wins)"));
        gaps.Should().Contain(g => g.Missing.StartsWith("line 2") && g.Reason.Contains("shows \"what should come into view\""));
        gaps.Should().Contain(g => g.Missing.StartsWith("line 3") && g.Reason.Contains("pinch out|in"));
    }

    [Fact]
    public void Without_a_sign_in_a_landing_cannot_be_asked_and_is_not_asked_for()
    {
        var design = Plan("landing primary /home", hasSignIn: false);
        design.Tests.Should().BeEmpty();
        design.Gaps.Should().Contain(g => g.Reason.Contains("no sign-in configured"));
        design.Gaps.Should().NotContain(g => g.Missing.StartsWith("the page each account"));
    }

    [Fact]
    public void The_rules_in_the_same_file_are_untouched_by_the_statements()
    {
        var rules = BusinessRuleFile.Blocks(File);
        rules.Should().ContainSingle().Which.Text.Should().NotContain("landing").And.NotContain("access");
    }

    [Fact]
    public void Session_limits_are_read_in_seconds_and_a_malformed_one_is_a_problem_with_the_shape()
    {
        var s = OwnerExpectations.Parse("session idle 15m\nsession absolute 8h\nsession idle 0m\nsession forever");
        s.IdleSeconds.Should().Be(900);
        s.AbsoluteSeconds.Should().Be(28800);
        s.Problems.Select(p => p.Line).Should().Equal(3, 4);
        s.Problems.Should().OnlyContain(p => p.Reason.Contains("session idle 15m"));
        // They are read by the security scan, not designed into functional tests.
        s.Any.Should().BeFalse();
        OwnerExpectations.Parse("session idle 45s").IdleSeconds.Should().Be(45);
        OwnerExpectations.Parse(null).IdleSeconds.Should().BeNull();
    }

    [Fact]
    public void A_socket_rule_needs_a_path_a_json_object_and_a_role()
    {
        var s = OwnerExpectations.Parse(
            "socket /live/t-1 sends {\"type\":\"approve\",\"shift\":\"s-1\"} only admin\n"
            + "socket /live/t-1 sends {not json} only admin\n"
            + "socket /live/t-1 sends {\"type\":\"approve\"}");
        s.SocketRules.Should().ContainSingle().Which.Should().Be(
            new OwnerExpectations.SocketRule("/live/t-1", "{\"type\":\"approve\",\"shift\":\"s-1\"}", "admin", 1));
        s.Problems.Select(p => p.Line).Should().Equal(2, 3);
        s.Problems.Should().OnlyContain(p => p.Reason.Contains("only <role>"));
        s.Any.Should().BeFalse("they are read by the security scan, not designed into functional tests");
    }
}
