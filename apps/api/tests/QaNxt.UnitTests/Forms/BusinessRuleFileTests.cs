using FluentAssertions;
using QaNxt.Application.Forms;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>Reading a business rules file far enough to know which screen each rule is about.
///
/// This reader deliberately does not understand a rule. It splits the file into blocks and
/// reads the `rule`, `on` and `means` lines; the expression is carried through as text and
/// parsed in the worker, where the evaluator lives. Two implementations of one expression
/// grammar would drift, and a rule that means one thing to the designer and another to the
/// runner is the worst defect this product could ship — a wrong answer with arithmetic
/// attached.
///
/// So what is tested here is the splitting and the screen matching, and nothing about
/// arithmetic.</summary>
public class BusinessRuleFileTests
{
    private const string File = """
        # Meridian Freight business rules

        rule SURCHARGE_ON_NET
          on      /billing/invoices/new
          means   The fuel surcharge applies to the net amount, not the gross.
          expect  fuelSurcharge == netAmount * 0.085
          within  0.01

        rule CREDIT_NOTE_CAP
          on: /billing/credit-notes/{id}
          means: A credit note can never exceed the invoice it credits.
          expect: creditAmount <= invoiceTotal
        """;

    [Fact]
    public void Both_rules_are_read_with_their_screen_and_their_owners_words()
    {
        var blocks = BusinessRuleFile.Blocks(File);

        blocks.Select(b => b.Id).Should().Equal("SURCHARGE_ON_NET", "CREDIT_NOTE_CAP");
        blocks[0].Screen.Should().Be("/billing/invoices/new");
        blocks[0].Means.Should().Be("The fuel surcharge applies to the net amount, not the gross.");
    }

    [Fact]
    public void The_whole_block_travels_to_the_worker_unchanged_including_its_tolerance()
    {
        // The worker is what parses it, so everything it needs has to be in the text.
        var text = BusinessRuleFile.Blocks(File)[0].Text;

        text.Should().Contain("rule SURCHARGE_ON_NET");
        text.Should().Contain("expect  fuelSurcharge == netAmount * 0.085");
        text.Should().Contain("within  0.01");
    }

    [Fact]
    public void A_decision_table_becomes_one_submission_rule_per_row()
    {
        // NEG-036.
        const string table = """
            table SHIPPING_LIMITS
              on       /checkout
              means    Parcels over 20 kg go only to the UK.
              columns  country | weight
              row      UK | 25  => accepted
              row      FR | 25  => refused
              row      FR | 5   => allowed
            rule AFTER
              on      /basket
              expect  total == lines
            """;
        var blocks = BusinessRuleFile.Blocks(table);
        blocks.Select(b => b.Id).Should().Equal("SHIPPING_LIMITS_ROW_1", "SHIPPING_LIMITS_ROW_2", "SHIPPING_LIMITS_ROW_3", "AFTER");
        blocks.Take(3).Should().OnlyContain(b => b.Kind == BusinessRuleKind.Submission && b.Screen == "/checkout");
        blocks[1].Text.Should().Contain("submit  country = FR, weight = 25").And.Contain("expect  refused");
        blocks[1].Means.Should().Be("Parcels over 20 kg go only to the UK. Row 2 of the SHIPPING_LIMITS table: country = FR, weight = 25.");
        blocks[3].Text.Should().NotContain("row").And.Contain("expect  total == lines");
        BusinessRuleFile.Summarise(table).Should().Be((4, 0));
    }

    [Fact]
    public void A_decision_table_row_that_cannot_be_read_is_counted_incomplete_not_guessed()
    {
        const string table = """
            table T
              on       /checkout
              columns  country | weight
              row      UK | 25 | extra  => accepted
              row      FR | 25  => maybe
              row      DE, 1 | 2 => refused
              row      ES | 3  => refused
            """;
        BusinessRuleFile.Blocks(table).Select(b => b.Id).Should().Equal("T_ROW_4");
        BusinessRuleFile.Summarise(table).Should().Be((1, 3));
    }

    [Fact]
    public void A_from_line_travels_to_the_worker_with_its_rule()
    {
        // FUN-076: a figure read off another screen. Dropped here, the worker would report the
        // rule's name as missing from the screen rather than comparing the widget with its list.
        var block = BusinessRuleFile.Blocks("""
            rule OPEN_ORDERS_WIDGET
              on      /dashboard
              from    listed = count of orders on /orders?status=Open
              expect  openOrders == listed
            """).Single();
        block.Text.Should().Contain("from    listed = count of orders on /orders?status=Open");
    }

    [Fact]
    public void A_colon_after_the_key_is_optional_because_people_write_both_ways()
    {
        BusinessRuleFile.Blocks(File)[1].Screen.Should().Be("/billing/credit-notes/{id}");
    }

    [Fact]
    public void Comments_and_blank_lines_are_not_part_of_a_rule()
    {
        BusinessRuleFile.Blocks("# just a comment\n\n   \n").Should().BeEmpty();
        BusinessRuleFile.Blocks("rule X\n on /a   # the new invoice screen\n expect a == b")[0]
            .Screen.Should().Be("/a");
    }

    [Fact]
    public void A_block_naming_no_screen_is_not_designed_into_a_test()
    {
        // The worker reports what is wrong with a rule, because it is the half that parses.
        // Here the block is simply not turned into a test, so nothing runs against no screen.
        BusinessRuleFile.Blocks("rule X\n expect a == b").Should().BeEmpty();
    }

    [Fact]
    public void A_block_stating_no_expectation_is_not_designed_into_a_test()
    {
        BusinessRuleFile.Blocks("rule X\n on /a\n means something true").Should().BeEmpty();
    }

    [Fact]
    public void Two_rules_of_one_name_yield_one_block_so_neither_silently_replaces_the_other()
    {
        // Both would generate the same key, and the second would overwrite the first.
        var blocks = BusinessRuleFile.Blocks("rule X\n on /a\n expect a == b\nrule X\n on /c\n expect c == d");

        blocks.Should().HaveCount(1);
        blocks[0].Screen.Should().Be("/a");
    }

    [Fact]
    public void Empty_and_null_input_are_not_errors()
    {
        BusinessRuleFile.Blocks(null).Should().BeEmpty();
        BusinessRuleFile.Blocks("").Should().BeEmpty();
        BusinessRuleFile.Blocks("   ").Should().BeEmpty();
    }

    [Fact]
    public void Windows_line_endings_are_read_the_same_as_unix_ones()
    {
        BusinessRuleFile.Blocks("rule X\r\n on /a\r\n expect a == b\r\n").Should().HaveCount(1);
    }

    [Fact]
    public void A_line_before_any_rule_is_ignored_rather_than_attached_to_one()
    {
        var blocks = BusinessRuleFile.Blocks("on /somewhere\nrule X\n on /a\n expect a == b");

        blocks.Should().HaveCount(1);
        blocks[0].Screen.Should().Be("/a");
    }

    [Fact]
    public void The_summary_counts_the_usable_rules_and_the_blocks_that_are_not()
    {
        // A rules file whose every block is incomplete is the one state where this capability
        // silently does nothing, so the counts are part of the application's configuration.
        BusinessRuleFile.Summarise(File).Should().Be((2, 0));
        BusinessRuleFile.Summarise("rule GOOD\n on /a\n expect a == b\nrule BAD\n on /c")
            .Should().Be((1, 1));
        BusinessRuleFile.Summarise(null).Should().Be((0, 0));
    }

    // ---- which screen a rule is about -------------------------------------------------

    [Fact]
    public void An_exact_address_matches_and_an_unrelated_one_does_not()
    {
        var blocks = BusinessRuleFile.Blocks(File);

        BusinessRuleFile.For(blocks, "/billing/invoices/new").Select(b => b.Id)
            .Should().Equal("SURCHARGE_ON_NET");
        BusinessRuleFile.For(blocks, "/fleet/drivers").Should().BeEmpty();
    }

    [Fact]
    public void A_trailing_slash_a_query_and_a_different_case_still_match()
    {
        var blocks = BusinessRuleFile.Blocks(File);

        BusinessRuleFile.For(blocks, "/Billing/Invoices/New/").Should().HaveCount(1);
        BusinessRuleFile.For(blocks, "/billing/invoices/new?from=list").Should().HaveCount(1);
        BusinessRuleFile.For(blocks, "http://localhost:4400/billing/invoices/new").Should().HaveCount(1);
    }

    [Fact]
    public void A_template_matches_the_address_a_run_actually_visits()
    {
        BusinessRuleFile.For(BusinessRuleFile.Blocks(File), "/billing/credit-notes/cn-0004")
            .Select(b => b.Id).Should().Equal("CREDIT_NOTE_CAP");
    }

    [Fact]
    public void A_colon_parameter_template_works_too()
    {
        var blocks = BusinessRuleFile.Blocks("rule R\n on /orders/:orderId/lines\n expect a == b");

        BusinessRuleFile.For(blocks, "/orders/ord-99/lines").Should().HaveCount(1);
    }

    [Fact]
    public void A_template_does_not_match_across_a_slash()
    {
        BusinessRuleFile.For(BusinessRuleFile.Blocks(File), "/billing/credit-notes/cn-0004/lines")
            .Should().BeEmpty();
    }

    [Fact]
    public void A_template_stands_aside_where_another_rule_names_the_address_outright()
    {
        // /billing/invoices/{id} is about one invoice. /billing/invoices/new is the blank form,
        // and a rule about the one is not a rule about the other.
        var blocks = BusinessRuleFile.Blocks("""
            rule DETAIL
              on /billing/invoices/{id}
              expect total >= net
            rule BLANK
              on /billing/invoices/new
              expect total == 0
            """);

        BusinessRuleFile.For(blocks, "/billing/invoices/new").Select(b => b.Id).Should().Equal("BLANK");
        BusinessRuleFile.For(blocks, "/billing/invoices/inv-0004").Select(b => b.Id).Should().Equal("DETAIL");
    }

    [Fact]
    public void The_root_is_matched_rather_than_treated_as_empty()
    {
        var blocks = BusinessRuleFile.Blocks("rule H\n on /\n expect a == b");

        BusinessRuleFile.For(blocks, "http://localhost:4400/").Should().HaveCount(1);
    }

    // ---- which kind of rule a block is ----------------------------------------------

    [Fact]
    public void A_rule_comparing_figures_is_a_calculation_rule()
    {
        BusinessRuleFile.Blocks(File)[0].Kind.Should().Be(BusinessRuleKind.Calculation);
    }

    [Fact]
    public void A_rule_expecting_a_refusal_is_a_submission_rule()
    {
        var blocks = BusinessRuleFile.Blocks("""
            rule CREDIT_NOTE_CAP
              on      /billing/credit-notes/new
              means   A credit note can never be raised for more than the invoice it credits.
              submit  amount = 50000
              expect  refused
            """);

        blocks.Should().HaveCount(1);
        blocks[0].Kind.Should().Be(BusinessRuleKind.Submission);
        // The submit line travels to the worker like everything else; it is not parsed here.
        blocks[0].Text.Should().Contain("submit  amount = 50000");
    }

    [Fact]
    public void Copies_sent_together_are_a_submission_rule_and_their_line_travels_to_the_worker()
    {
        var blocks = BusinessRuleFile.Blocks("""
            rule PAYMENTS_AT_ONCE
              on       /payments/transfer
              submit   amount = 1000
              together 4
              expect   accepted at most 2
            """);

        blocks.Should().HaveCount(1);
        blocks[0].Kind.Should().Be(BusinessRuleKind.Submission);
        blocks[0].Text.Should().Contain("together 4");
    }

    [Fact]
    public void Every_spelling_of_the_two_verdicts_is_recognised()
    {
        foreach (var word in new[] { "refused", "rejected", "accepted", "allowed" })
        {
            BusinessRuleFile.Blocks($"rule R\n on /a\n submit x = 1\n expect {word}")[0]
                .Kind.Should().Be(BusinessRuleKind.Submission, $"'{word}' names a verdict");
        }
    }

    [Fact]
    public void A_when_line_does_not_stop_a_block_being_read()
    {
        // `when` and `submit` were not in the key list when they were added to the language, so
        // every rule carrying one lost those lines from the text sent to the worker — which
        // would have been parsed there as a rule with no precondition and nothing to submit.
        var blocks = BusinessRuleFile.Blocks("""
            rule DUTY
              on     /customs/declarations/{id}
              when   Incoterm includes freight is Yes
              expect valueForDuty == goodsValue + freightCost
            """);

        blocks.Should().HaveCount(1);
        blocks[0].Text.Should().Contain("when   Incoterm includes freight is Yes");
    }

    [Fact]
    public void An_unchanged_line_travels_to_the_worker_with_the_rest_of_the_block()
    {
        // The same loss as `when` and `submit` had: a key this reader does not know is dropped
        // from the text, and the worker would then check the refusal and never the account.
        var blocks = BusinessRuleFile.Blocks("""
            rule A_REFUSED_PAYMENT_MOVES_NO_MONEY
              on        /payments/transfer
              submit    payeeId = pay-999, amount = 10.00
              expect    refused
              unchanged clearedbalance on /accounts/acc-1001
            """);

        blocks.Should().HaveCount(1);
        blocks[0].Kind.Should().Be(BusinessRuleKind.Submission);
        blocks[0].Text.Should().Contain("unchanged clearedbalance on /accounts/acc-1001");
    }

    [Fact]
    public void First_lines_travel_to_the_worker_in_order_with_the_rest_of_the_block()
    {
        // A daily limit is a rule about a sequence. Dropped here, the worker would send only the
        // last payment, which is inside every limit on its own, and the rule would fail for the
        // wrong reason on a correct application.
        var blocks = BusinessRuleFile.Blocks("""
            rule DAILY_LIMIT_IS_A_TOTAL
              on      /payments/transfer
              first   payeeId = pay-1, amount = 700.00, reference = Day 1
              first   payeeId = pay-1, amount = 700.00, reference = Day 2
              submit  payeeId = pay-1, amount = 700.00, reference = Day 3
              expect  refused
            """);

        blocks.Should().HaveCount(1);
        blocks[0].Kind.Should().Be(BusinessRuleKind.Submission);
        var text = blocks[0].Text;
        text.IndexOf("reference = Day 1", StringComparison.Ordinal).Should().BeGreaterThan(0);
        text.IndexOf("reference = Day 2", StringComparison.Ordinal).Should().BeGreaterThan(text.IndexOf("reference = Day 1", StringComparison.Ordinal));
        text.IndexOf("reference = Day 3", StringComparison.Ordinal).Should().BeGreaterThan(text.IndexOf("reference = Day 2", StringComparison.Ordinal));
    }

    [Fact]
    public void A_means_sentence_wrapped_onto_a_second_line_is_kept_whole()
    {
        var blocks = BusinessRuleFile.Blocks("""
            rule A_REFUSED_PAYMENT_MOVES_NO_MONEY
              on        /payments/transfer
              means     A refused payment leaves the account it
                        would have been paid from exactly as it was.
              submit    payeeId = pay-999, amount = 10.00
              expect    refused
            """);

        blocks.Should().HaveCount(1);
        blocks[0].Means.Should().Be(
            "A refused payment leaves the account it would have been paid from exactly as it was.");
        // Indented in the text, so the worker joins it to `means` rather than calling it a line
        // of no known shape.
        blocks[0].Text.Should().Contain("\n  would have been paid from exactly as it was.");
    }

    [Fact]
    public void An_unindented_stray_line_is_not_taken_as_part_of_means()
    {
        var blocks = BusinessRuleFile.Blocks("rule R\n on /a\n means One sentence.\nstray words\n expect a == b");
        blocks[0].Means.Should().Be("One sentence.");
        blocks[0].Text.Should().NotContain("stray words");
    }

    [Fact]
    public void A_table_rule_keeps_its_each_and_open_lines_and_stays_a_read()
    {
        // Dropped here, the worker would receive a rule naming next.ratePerKg with no table and
        // refuse it: the capability silently absent from every designed test.
        var blocks = BusinessRuleFile.Blocks(
            "rule BOUNDARY\n on /carriers/{id}/rates\n each row of rate-bands\n"
            + " open /carriers/{id}/quote?weight={row.To (kg)}\n expect ratePerKg == next.ratePerKg");

        blocks.Should().ContainSingle();
        blocks[0].Text.Should().Contain("each row of rate-bands");
        blocks[0].Text.Should().Contain("open /carriers/{id}/quote?weight={row.To (kg)}");
        blocks[0].Kind.Should().Be(BusinessRuleKind.Calculation);
        BusinessRuleFile.For(blocks, "/carriers/c-1/rates").Should().ContainSingle();
    }

    [Fact]
    public void A_try_line_travels_to_the_worker_with_its_rule()
    {
        // FUN-051. Dropped here, the rule would be checked only on the date the screen opened
        // with, and a month end that breaks the arithmetic would never be tried.
        var blocks = BusinessRuleFile.Blocks(
            "rule NEXT_PAYMENT\n on /loan\n expect nextpayment == addmonths(startdate, 1)\n try start = 2027-01-31, 2028-02-29");
        blocks.Should().ContainSingle();
        blocks[0].Text.Should().Contain("try start = 2027-01-31, 2028-02-29");
        blocks[0].Kind.Should().Be(BusinessRuleKind.Calculation);
    }

    [Fact]
    public void A_once_line_travels_to_the_worker_and_the_rule_stays_a_submission()
    {
        // INT-006. Dropped here, the worker would send one payment and never the retry.
        var blocks = BusinessRuleFile.Blocks(
            "rule RETRY\n on /pay\n submit amount = 25.00\n expect accepted\n once balance on /accounts/acc-1");
        blocks.Should().ContainSingle();
        blocks[0].Text.Should().Contain("once balance on /accounts/acc-1");
        blocks[0].Kind.Should().Be(BusinessRuleKind.Submission);
    }
}
