using QaNxt.Application.Diagnosis;
using QaNxt.Domain.Enums;
using QaNxt.Application.Testing;
using FluentAssertions;

namespace QaNxt.UnitTests.Diagnosis;

/// <summary>The rules that decide what a failure is called, and in what order they win.
///
/// This classifier is the first thing a person reads about a failed run, and twice now it
/// has been wrong in a way that sent a reader to the wrong place — once by matching on
/// message prose the engine had stopped producing (BUG-0012), once by treating a signed-out
/// page's own 401 as evidence about a missing button (BUG-0015). Both were found by driving
/// the whole product; neither would have survived these tests.</summary>
public class DeterministicFailureClassifierTests
{
    private static ClassificationInput Input(
        string message,
        string? failingAction = null,
        int serverErrors = 0,
        int authErrors = 0,
        int networkFailures = 0,
        int consoleErrors = 0,
        bool healingAttempted = false,
        int? healingConfidence = null,
        ExecutionStatus status = ExecutionStatus.Failed)
        => new(status, message, healingAttempted, healingConfidence,
            consoleErrors, serverErrors, authErrors, networkFailures, failingAction);

    /// <summary>
    /// A dropdown option the test was built from and the page no longer offers.
    ///
    /// Measured: 26 failures on one freight run, every one of them on a select of invoices or
    /// stock items that other tests in the same run had created or consumed. Each was filed
    /// against the application, because nothing classified the symptom and an unclassified
    /// failure is treated as the application's fault.
    /// </summary>
    [Fact]
    public void An_option_the_page_no_longer_offers_is_the_tests_data_not_the_application()
    {
        var verdict = DeterministicFailureClassifier.Classify(Input(
            "Cannot select \"inv-0004\": that option is not offered. The select has 25 option(s): "
            + "\"inv-0011\" (INV-2026-5003 — £4,581.08), \"inv-0012\" (INV-2026-5004 — £912.30)",
            failingAction: "select"));

        verdict.Category.Should().Be(FailureCategory.DataIssue);
        verdict.IsLikelyApplicationDefect.Should().BeFalse();
        verdict.IsHealable.Should().BeFalse("a different option is a different test, not a healed locator");
        verdict.SuggestedAction.Should().Contain("Generate again");
        verdict.Evidence.Should().Contain("not offered",
            "the options the page does offer are the evidence, and they are kept verbatim");
    }

    [Fact]
    public void A_missing_element_is_a_locator_change_even_when_the_signed_out_page_answered_401()
    {
        // The bank asks "is anyone signed in?" as it loads and is answered 401 when nobody
        // is. That is the sign-in page working, not a symptom of anything.
        var verdict = DeterministicFailureClassifier.Classify(Input(
            "testId=\"login-submit\" could not be used: No element matched testId=\"login-submit\".",
            failingAction: "click", authErrors: 2));

        verdict.Category.Should().Be(FailureCategory.LocatorChange);
        verdict.SuggestedAction.Should().NotContain("permissions");
    }

    [Fact]
    public void The_401_responses_are_still_shown_to_the_reader_as_context()
    {
        // A session that really did expire produces the same symptom — the page becomes the
        // sign-in page and the element vanishes. Suppressing the evidence would trade one
        // wrong answer for another.
        var verdict = DeterministicFailureClassifier.Classify(Input(
            "No element matched testId=\"download-statement\".", failingAction: "click", authErrors: 3));

        verdict.Evidence.Should().Contain("3 requests also returned 401 or 403");
    }

    [Fact]
    public void An_assertion_that_failed_while_the_application_returned_401_is_still_an_authentication_issue()
    {
        // Nothing here says the element was missing, so the auth evidence is the best on offer.
        var verdict = DeterministicFailureClassifier.Classify(Input(
            "Expected the element to contain \"OK 42\" but it read \"failed\".",
            failingAction: "assertText", authErrors: 1));

        verdict.Category.Should().Be(FailureCategory.AuthenticationIssue);
    }

    [Fact]
    public void A_server_error_outranks_a_missing_element()
    {
        // A 5xx is a real fault rather than routine traffic: the element is probably absent
        // *because* the page failed to render.
        var verdict = DeterministicFailureClassifier.Classify(Input(
            "No element matched testId=\"outcome\".", failingAction: "click", serverErrors: 1, authErrors: 1));

        verdict.Category.Should().Be(FailureCategory.ApplicationDefect);
        verdict.IsLikelyApplicationDefect.Should().BeTrue();
    }

    [Fact]
    public void A_network_level_failure_is_reported_from_the_network_evidence_not_the_message()
    {
        // The page caught the dropped request and rendered "failed", so the step's message
        // says nothing network-ish at all (BUG-0012).
        var verdict = DeterministicFailureClassifier.Classify(Input(
            "Expected the element to contain \"OK 42\" but it read \"failed\".",
            failingAction: "assertText", networkFailures: 2));

        verdict.Category.Should().Be(FailureCategory.NetworkIssue);
    }

    [Fact]
    public void An_assertion_failure_is_recognised_by_its_action_rather_than_its_wording()
    {
        var verdict = DeterministicFailureClassifier.Classify(Input(
            "Something the engine has never said before.", failingAction: "assertText"));

        verdict.Category.Should().NotBe(FailureCategory.Unknown);
    }

    [Fact]
    public void An_ambiguous_locator_is_a_test_defect_rather_than_a_change_in_the_application()
    {
        var verdict = DeterministicFailureClassifier.Classify(Input(
            "testId=\"row-action\" matched 4 elements.", failingAction: "click"));

        verdict.Category.Should().Be(FailureCategory.TestDefect);
        verdict.IsHealable.Should().BeFalse();
    }

    [Fact]
    public void A_run_that_never_started_is_an_environment_problem_and_implies_nothing_about_the_application()
    {
        var verdict = DeterministicFailureClassifier.Classify(Input(
            "Sign-in failed.", status: ExecutionStatus.Blocked, authErrors: 1));

        verdict.Category.Should().Be(FailureCategory.EnvironmentDefect);
        verdict.IsLikelyApplicationDefect.Should().BeFalse();
    }

    // ---- The IdentitySense run: verdicts a team was shown and could not trust ----------

    private const string Ambiguous = "css=div > div:nth-of-type(1) > input could not be used: css=div > div:nth-of-type(1) > input matched 2 elements. Narrow the locator, or set \"nth\" to choose one deliberately.";

    private static ApiCorrelation EveryCallSucceeded()
        => ApiCorrelation.Build(new ExecutionCompletionPayload
        {
            NetworkEvents = new() { new NetworkEventPayload { Method = "GET", Url = "http://app/api/settings", StatusCode = 200, ActionOrder = 2 } }
        }, 2);

    [Fact]
    public void A_locator_matching_two_elements_is_the_test_even_when_every_api_call_succeeded()
    {
        // Filed as an 80% application defect — "the API answered correctly and the page showed
        // something else" — while the same message on 87 other tests was a test defect.
        var verdict = DeterministicFailureClassifier.Classify(Input(Ambiguous, failingAction: "assertVisible") with { Api = EveryCallSucceeded() });

        verdict.Category.Should().Be(FailureCategory.TestDefect);
        verdict.IsLikelyApplicationDefect.Should().BeFalse();
    }

    [Fact]
    public void A_missing_element_gets_one_verdict_whether_or_not_the_steps_before_it_called_an_api()
    {
        // TC-0181 opened the monitor page and TC-0182 clicked to it; both failed on the same
        // missing heading. The first was "the page changed", the second an 80% application defect
        // filed as a Major bug, because only the clicks had made API calls, all successful.
        const string missing = "role=heading name=\"Live MonitorLive\" could not be used: No element matched role=heading name=\"Live MonitorLive\" (or 2 declared fallbacks).";
        var opened = DeterministicFailureClassifier.Classify(Input(missing, failingAction: "assertVisible"));
        var clicked = DeterministicFailureClassifier.Classify(Input(missing, failingAction: "assertVisible") with { Api = EveryCallSucceeded() });

        clicked.Category.Should().Be(opened.Category);
        clicked.Category.Should().Be(FailureCategory.LocatorChange);
        clicked.IsLikelyApplicationDefect.Should().BeFalse();
    }

    [Fact]
    public void An_assertion_that_read_a_wrong_value_with_every_call_succeeding_is_still_the_front_end()
    {
        // The paired case: the rule the ambiguity check now outranks is right for a real assertion.
        var verdict = DeterministicFailureClassifier.Classify(
            Input("Expected the text to be \"£12.00\" but it read \"£0.00\".", failingAction: "assertText") with { Api = EveryCallSucceeded() });

        verdict.Category.Should().Be(FailureCategory.ApplicationDefect);
    }

    [Fact]
    public void An_accessibility_violation_is_not_a_network_problem_because_a_background_request_failed()
    {
        var verdict = DeterministicFailureClassifier.Classify(Input(
            "2 violation(s) against wcag2a: 2 critical. button-name (critical) Buttons must have discernible text",
            failingAction: "checkAccessibility", networkFailures: 3));

        verdict.Category.Should().Be(FailureCategory.ApplicationDefect);
    }

    [Fact]
    public void A_missing_element_on_a_page_already_used_is_not_a_network_problem()
    {
        // "Live Monitor": two headings on the page were found, the third was not, and a live
        // feed's request had been cut — reported as "the application could not be reached".
        var verdict = DeterministicFailureClassifier.Classify(Input(
            "role=heading name=\"Live MonitorLive\" could not be used: No element matched role=heading name=\"Live MonitorLive\" (or 2 declared fallbacks).",
            failingAction: "assertVisible", networkFailures: 2) with { EarlierStepsOnThePagePassed = true });

        verdict.Category.Should().NotBe(FailureCategory.NetworkIssue);
    }

    [Fact]
    public void A_missing_element_on_a_page_that_never_got_going_can_still_be_the_network()
    {
        // The paired case: nothing on the page had worked yet, so a failed request may well be why.
        var verdict = DeterministicFailureClassifier.Classify(Input(
            "No element matched role=heading name=\"Dashboard\".", failingAction: "assertVisible", networkFailures: 2));

        verdict.Category.Should().Be(FailureCategory.NetworkIssue);
    }

    [Fact]
    public void A_test_that_cut_its_own_network_reports_the_application_saying_nothing()
    {
        var verdict = DeterministicFailureClassifier.Classify(Input(
            "Expected the submission to be refused with a reason, but nothing told the user what was wrong: the form is still shown; no error message is shown.",
            failingAction: "assertRejected", networkFailures: 1) with { TestCutTheNetwork = true });

        verdict.Category.Should().Be(FailureCategory.ApplicationDefect);
        verdict.Summary.Should().Contain("network was down");
    }

    [Fact]
    public void The_same_failure_without_the_test_cutting_the_network_is_still_the_environment()
    {
        var verdict = DeterministicFailureClassifier.Classify(Input(
            "Expected the submission to be refused with a reason, but nothing told the user what was wrong.",
            failingAction: "assertRejected", networkFailures: 1));

        verdict.Category.Should().Be(FailureCategory.NetworkIssue);
    }
    /// <summary>An IdentitySense report: a slider refusing zero was filed as Unknown at 30%.
    /// The worker now says the control would not hold the value, and that is the test's input,
    /// not the application, even when the page logged a script error or the call came back 500.</summary>
    [Theory]
    [InlineData(0, 0)]
    [InlineData(2, 0)]
    [InlineData(0, 1)]
    public void A_control_that_will_not_hold_the_value_is_the_tests_input_not_the_application(int consoleErrors, int serverErrors)
    {
        var verdict = DeterministicFailureClassifier.Classify(Input(
            "The control will not hold \"0\": it is a slider, and the browser kept \"50\" instead. It allows 50 to 100 in steps of 5. "
            + "A person cannot enter this value on the screen, so the test cannot try it here.",
            failingAction: "fill", consoleErrors: consoleErrors, serverErrors: serverErrors));

        verdict.Category.Should().Be(FailureCategory.TestDefect);
        verdict.IsLikelyApplicationDefect.Should().BeFalse();
    }
}
