using QaNxt.Domain.Enums;
using QaNxt.Application.Text;

namespace QaNxt.Application.Diagnosis;

public sealed record ClassificationInput(
    ExecutionStatus Status,
    string ErrorMessage,
    bool HealingAttempted,
    int? HealingConfidence,
    int ConsoleErrorCount,
    int ServerErrorCount,
    int AuthErrorCount,
    int NetworkFailureCount,
    /// <summary>The action that failed, as the engine named it — "assertText", "click".
    /// Structured, because identifying an assertion by the prose of its error message
    /// drifts the moment the message is reworded, which is how assertion failures came to
    /// be classified as Unknown (BUG-0012).</summary>
    string? FailingAction = null,
    /// <summary>What the API was doing when this step failed. Absent for an execution
    /// recorded before the evidence carried the link between a request and the step that
    /// made it.</summary>
    ApiCorrelation? Api = null,
    /// <summary>The test disconnected the network itself, before the failing step, to ask how
    /// the application behaves offline. Every network failure after that is the test's doing,
    /// so none of it can explain the failure — and blaming "the test environment" for a test
    /// that cut its own connection on purpose was the verdict on a real finding.</summary>
    bool TestCutTheNetwork = false,
    /// <summary>The test ended its own session, before the failing step, to ask how the
    /// application behaves when a user is signed out under it. A 401 after that is what the
    /// test asked for, so it cannot explain the failure either.</summary>
    bool TestEndedTheSession = false,
    /// <summary>A step after the first navigation passed before the failing one, so the page
    /// had loaded and was usable. A request failing somewhere in the background — a live feed
    /// closed when the page was left — then does not explain one element not being found.</summary>
    bool EarlierStepsOnThePagePassed = false);

public sealed record DeterministicVerdict(
    FailureCategory Category,
    int Confidence,
    string Summary,
    string LikelyCause,
    string Evidence,
    string SuggestedAction,
    bool IsLikelyApplicationDefect,
    bool IsHealable);

/// <summary>Classifies a failure from its evidence, without a model.
///
/// This runs on every failure and is the platform's first answer. Its confidence is what
/// decides whether a model is consulted at all: when the evidence is unambiguous — a 500
/// response, a connection refused, a locator that matched nothing — the rules are more
/// reliable than a model would be, and cost nothing.
///
/// The ordering of the rules is the design: strongest evidence first, so the most defensible
/// verdict wins rather than the first one that happens to match.</summary>
public static class DeterministicFailureClassifier
{
    public static DeterministicVerdict Classify(ClassificationInput input)
    {
        var message = input.ErrorMessage ?? string.Empty;
        var lowered = message.ToLowerInvariant();

        if (input.Status == ExecutionStatus.Blocked)
        {
            return new DeterministicVerdict(
                FailureCategory.EnvironmentDefect, 85,
                "The test could not start because its preconditions were not met.",
                "Sign-in or another precondition failed, so no step ran. This says nothing about the application's correctness.",
                message,
                "Check the application's credentials, its login configuration and that the environment is reachable.",
                IsLikelyApplicationDefect: false, IsHealable: false);
        }

        // A locator that matched several elements found the page rendered and the element
        // there more than once. Nothing the application or the network did can make that the
        // application's fault, so it is decided first: ranked below the API rules it was filed
        // as "the API answered correctly and the page showed something else" at 80% — an
        // application defect — while the same message on 87 other tests of the same form was a
        // test defect. One cause, two verdicts, and the wrong one in the bug list.
        if (IsAmbiguousLocator(lowered))
        {
            return new DeterministicVerdict(
                FailureCategory.TestDefect, 90,
                "The test could not tell which element it meant.",
                "The test's locator matches more than one element on this page, so it refused to guess. "
                + "This is a fault in the test, not in the application.",
                message,
                "Regenerate the tests after discovering the application again, or give the field a test id or a label.",
                IsLikelyApplicationDefect: false, IsHealable: false);
        }

        // The control would not keep the value the test set, so nothing was sent: a server error
        // or a script error elsewhere in the execution cannot be why this step failed. Decided
        // before the API rules for the same reason as an ambiguous locator.
        if (lowered.Contains("the control will not hold"))
        {
            return new DeterministicVerdict(
                FailureCategory.TestDefect, 90,
                "The test tried to enter a value the control cannot hold.",
                "The control limits what can be entered (a slider snaps to its range, a date box drops what is not a date), so the value never reached the form. This says nothing about the application.",
                message,
                "Design the tests again: a value the screen cannot take is not tried through the screen. If the server must refuse it when sent directly, add it as a business rule.",
                IsLikelyApplicationDefect: false, IsHealable: false);
        }
        // The test took the network down itself and then asked whether the application said so.
        // An assertion failing here is the application saying nothing — the finding the test
        // exists for — not the environment being unavailable.
        if (input.TestCutTheNetwork && IsAssertionFailure(input.FailingAction, lowered))
        {
            return new DeterministicVerdict(
                FailureCategory.ApplicationDefect, 75,
                "The application did not tell the user the network was down.",
                "The test disconnected the network on purpose and then submitted. The application gave no "
                + "visible sign that the submission failed, so a user would believe it went through.",
                message,
                "Show an error when a request cannot reach the server, and keep what the user typed.",
                IsLikelyApplicationDefect: true, IsHealable: false);
        }

        // The same, for a session the test ended itself: the 401 is the question, and an
        // assertion failing after it is the application's answer to it.
        if (input.TestEndedTheSession && IsAssertionFailure(input.FailingAction, lowered))
        {
            return new DeterministicVerdict(
                FailureCategory.ApplicationDefect, 75,
                "The application did not cope with the user's session ending.",
                "The test ended the session on purpose and carried on, as a user whose sign-in "
                + "expired would. The refusal that followed was expected; what the application did "
                + "with it was not.",
                message,
                "When a request is refused because the session ended, send the user to sign in "
                + "again rather than failing on the response.",
                IsLikelyApplicationDefect: true, IsHealable: false);
        }

        // ---- What the API was doing when this step failed ------------------
        //
        // These run before the counts below because they are the stronger statement. "The
        // application returned server errors somewhere during these twenty steps" and "the
        // step that failed asked for /api/accounts and was answered 500" are different
        // findings, and only the second tells someone where to look. The join that makes
        // this possible was a column nothing wrote until BUG-0020.

        var api = input.Api ?? ApiCorrelation.None;

        if (api.FailedDuringFailingStep.FirstOrDefault(c => c.IsServerError) is { } serverError)
        {
            return new DeterministicVerdict(
                FailureCategory.ApplicationDefect, 95,
                $"The step failed because the API call it made returned {serverError.StatusCode}.",
                $"{serverError.Describe()} — the fault is in the application or a service it "
                + "depends on, not in the test.",
                $"The failing step made {Say.Count(api.DuringFailingStep.Count, "API call")}; "
                + $"{Cite(api.FailedDuringFailingStep)}. Engine message: {message}",
                "Take this request to the team that owns the endpoint. Re-running will not help "
                + "until the service is fixed.",
                IsLikelyApplicationDefect: true, IsHealable: false);
        }

        if (!input.TestCutTheNetwork
            && api.FailedDuringFailingStep.FirstOrDefault(c => c.IsTransportFailure) is { } transportFailure)
        {
            return new DeterministicVerdict(
                FailureCategory.NetworkIssue, 90,
                "The step failed because the API call it made never completed.",
                $"{transportFailure.Describe()} — the request did not reach the service, or the "
                + "service did not answer.",
                $"{Cite(api.FailedDuringFailingStep)}. Engine message: {message}",
                "Confirm the service is running and reachable from the worker, then re-run.",
                IsLikelyApplicationDefect: false, IsHealable: false);
        }

        // Gated exactly as the whole-execution rule below is. A single-page application asks
        // "is anyone signed in?" as it loads and is answered 401 when nobody is; on a step
        // whose locator matched nothing, that 401 is the sign-in page working rather than a
        // symptom (BUG-0015). The call is still named in the locator verdict further down.
        if (!IsLocatorMiss(lowered)
            && api.FailedDuringFailingStep.FirstOrDefault(c => c.IsAuthError) is { } authFailure)
        {
            return new DeterministicVerdict(
                FailureCategory.AuthenticationIssue, 90,
                $"The step failed because the API call it made was refused with {authFailure.StatusCode}.",
                $"{authFailure.Describe()} — the session was not accepted, or the account lacks "
                + "a permission this endpoint requires.",
                $"{Cite(api.FailedDuringFailingStep)}. Engine message: {message}",
                "Check the test account's permissions and this environment's session lifetime.",
                IsLikelyApplicationDefect: false, IsHealable: false);
        }

        if (!IsLocatorMiss(lowered)
            && api.FailedDuringFailingStep.FirstOrDefault(c => c.IsClientError) is { } clientError)
        {
            return new DeterministicVerdict(
                FailureCategory.ApplicationDefect, 85,
                $"The step failed because the API call it made was rejected with {clientError.StatusCode}.",
                $"{clientError.Describe()} — either the request the application sent was wrong, "
                + "or the data the test used is not acceptable to this endpoint.",
                $"{Cite(api.FailedDuringFailingStep)}. Engine message: {message}",
                "Read the request in the network evidence. A 4xx here is usually the application "
                + "sending something the service will not accept.",
                IsLikelyApplicationDefect: true, IsHealable: false);
        }

        // The same findings, one step earlier. A click starts a fetch and moves on; the
        // assertion that follows is what notices the page is empty. The causal link is
        // inferred rather than direct, so the confidence is a little lower and the wording
        // says which step made the call.
        //
        // Every one of them says "the page had nothing to render", and that claim is
        // contradicted by a failing step which *measured the rendered page*. On the demo bank,
        // "the page can be scrolled sideways by 313px in a 390px-wide window; the element
        // reaching furthest is nav.nav" was classified ApplicationDefect at confidence 70
        // thirty-four times and **AuthenticationIssue at confidence 85 four times** — the same
        // sentence, and the wrong verdict was the more confident one. Those four executions
        // happened to have a preceding step whose API call answered 401.
        //
        // A page that can be scrolled sideways by 313 pixels, with a named element reaching
        // furthest, has rendered. So has one with an accessibility violation count, a colour
        // contrast ratio or a measured load time. Those four assertions are the closed set that
        // can only produce a verdict by measuring the page, and for them the preceding call is
        // a fact about the application rather than an explanation of the failure.
        //
        // An AuthenticationIssue also carries IsLikelyApplicationDefect: false, so this did not
        // merely mislabel a defect — it filed a real layout fault as something that is not the
        // application's problem.
        var measuredTheRenderedPage = MeasuresTheRenderedPage(input.FailingAction);

        if (!measuredTheRenderedPage
            && api.FailedDuringPrecedingStep.FirstOrDefault(c => c.IsServerError) is { } precedingServerError)
        {
            return new DeterministicVerdict(
                FailureCategory.ApplicationDefect, 90,
                $"The step before this one made an API call that returned {precedingServerError.StatusCode}.",
                $"{precedingServerError.Describe()} — the page had nothing to render, so the step "
                + "that followed found nothing. The fault is in the application or a service it "
                + "depends on, not in the test.",
                $"{Cite(api.FailedDuringPrecedingStep)}, made by step "
                + $"{api.FailingActionOrder - 1}. Engine message: {message}",
                "Take this request to the team that owns the endpoint. The failing assertion is "
                + "the symptom; this call is the cause.",
                IsLikelyApplicationDefect: true, IsHealable: false);
        }

        if (!measuredTheRenderedPage
            && api.FailedDuringPrecedingStep.FirstOrDefault(c => c.IsTransportFailure) is { } precedingTransport)
        {
            return new DeterministicVerdict(
                FailureCategory.NetworkIssue, 85,
                "The step before this one made an API call that never completed.",
                $"{precedingTransport.Describe()} — the request did not reach the service, so the "
                + "page had nothing to render.",
                $"{Cite(api.FailedDuringPrecedingStep)}, made by step "
                + $"{api.FailingActionOrder - 1}. Engine message: {message}",
                "Confirm the service is running and reachable from the worker, then re-run.",
                IsLikelyApplicationDefect: false, IsHealable: false);
        }

        if (!IsLocatorMiss(lowered) && !measuredTheRenderedPage
            && api.FailedDuringPrecedingStep.FirstOrDefault(c => c.IsAuthError) is { } precedingAuth)
        {
            return new DeterministicVerdict(
                FailureCategory.AuthenticationIssue, 85,
                $"The step before this one made an API call that was refused with {precedingAuth.StatusCode}.",
                $"{precedingAuth.Describe()} — the session was not accepted, so the page had "
                + "nothing to render.",
                $"{Cite(api.FailedDuringPrecedingStep)}, made by step "
                + $"{api.FailingActionOrder - 1}. Engine message: {message}",
                "Check the test account's permissions and this environment's session lifetime.",
                IsLikelyApplicationDefect: false, IsHealable: false);
        }

        if (!IsLocatorMiss(lowered) && !measuredTheRenderedPage
            && api.FailedDuringPrecedingStep.FirstOrDefault(c => c.IsClientError) is { } precedingClient)
        {
            return new DeterministicVerdict(
                FailureCategory.ApplicationDefect, 80,
                $"The step before this one made an API call that was rejected with {precedingClient.StatusCode}.",
                $"{precedingClient.Describe()} — either the request the application sent was wrong, "
                + "or the data the test used is not acceptable to this endpoint.",
                $"{Cite(api.FailedDuringPrecedingStep)}, made by step "
                + $"{api.FailingActionOrder - 1}. Engine message: {message}",
                "Read the request in the network evidence before looking at the failing step.",
                IsLikelyApplicationDefect: true, IsHealable: false);
        }

        // The interesting negative. The data arrived correctly and the page still showed
        // something else, which points at the front end rather than the service — and
        // saves whoever reads this from starting with the API.
        //
        // Not when the step found nothing to read. "No element matched" says the element is not
        // there, which is the locator rule's question, not "the page showed something else".
        // IdentitySense's missing "Live Monitor" heading was a locator change on the test that
        // opened the page and an application defect on the test that clicked to it, only
        // because the clicks had made API calls that succeeded: one failure, two verdicts.
        if (api.EveryCallAroundTheFailingStepSucceeded && IsAssertionFailure(input.FailingAction, lowered)
            && !IsLocatorMiss(lowered))
        {
            var behind = api.CallsBehindTheNegative;
            var whose = api.DuringFailingStep.Count > 0 ? "the failing step" : "the step before it";
            return new DeterministicVerdict(
                FailureCategory.ApplicationDefect, 80,
                "The API answered correctly and the page showed something else.",
                $"Every API call {whose} made succeeded ({Cite(behind)}), "
                + "so the data was right and what was rendered from it was not. The defect is in "
                + "the front end rather than the service.",
                $"{Say.Count(behind.Count, "API call")} during {whose}, all successful. "
                + $"Engine message: {message}",
                "Compare the response body in the network evidence with what the failure "
                + "screenshot shows. Start with the rendering, not the endpoint.",
                IsLikelyApplicationDefect: true, IsHealable: false);
        }

        if (input.ServerErrorCount > 0)
        {
            return new DeterministicVerdict(
                FailureCategory.ApplicationDefect, 90,
                "The application returned server errors during this execution.",
                $"{Say.Count(input.ServerErrorCount, "request")} failed with a 5xx status. The fault is in the application or a service it depends on. "
                + "These were not made by the step that failed, so they are a cause rather than the immediate one.",
                $"{Say.Count(input.ServerErrorCount, "server error response")} recorded in the network evidence"
                + (api.FailedElsewhere.Count > 0 ? $": {Cite(api.FailedElsewhere)}." : "."),
                "Take the network evidence to the application team. Re-running will not help until the service is fixed.",
                IsLikelyApplicationDefect: true, IsHealable: false);
        }

        // The recorded network evidence decides this, not the wording of the step's error.
        // A page that catches a dropped request and renders "failed" produces an assertion
        // message with nothing network-ish in it, while the network log holds the actual
        // cause — and the platform was reporting an application defect for a connection
        // that never completed (BUG-0012).
        // Not when the failing step measured the page (an accessibility violation or an
        // overflow is in what rendered, whatever a background request did), not when the test
        // cut the network itself, and not for a missing element on a page earlier steps had
        // already used. Each of those was reported as "the application could not be reached"
        // on a run against an application that had been reached and was being read.
        if (input.NetworkFailureCount > 0
            && !measuredTheRenderedPage
            && !input.TestCutTheNetwork
            && !(IsLocatorMiss(lowered) && input.EarlierStepsOnThePagePassed))
        {
            return new DeterministicVerdict(
                FailureCategory.NetworkIssue, 85,
                "The application could not be reached.",
                "A network-level failure stopped the browser from loading the application.",
                $"{Say.Count(input.NetworkFailureCount, "request")} failed at the network layer. Engine message: {message}",
                "Confirm the environment is running and reachable from the worker, then re-run.",
                IsLikelyApplicationDefect: false, IsHealable: false);
        }

        // Not when the engine has already said the step's locator matched nothing. A
        // single-page application asks "is anyone signed in?" as it loads and is answered
        // 401 when nobody is; that answer is the sign-in page working, not a symptom. Left
        // ungated, this rule blamed the session for every failure on a signed-out page,
        // including a button that had simply been removed (BUG-0015).
        //
        // And not when the failing step measured the rendered page, which is the same fault
        // one step further out. This rule needs only *a* 401 somewhere in the execution, and on
        // an application that polls its session that is every execution — so 313 pixels of
        // sideways overflow, with the overflowing element named, was reported as "the session
        // was not authorised" and marked not-the-application's-problem. The same sentence was
        // correctly an ApplicationDefect in the thirty-four executions that happened to record
        // no 401.
        if (input.AuthErrorCount > 0 && !IsLocatorMiss(lowered) && !measuredTheRenderedPage)
        {
            return new DeterministicVerdict(
                FailureCategory.AuthenticationIssue, 85,
                "The session was not authorised.",
                "The application rejected requests as unauthenticated or forbidden — the session expired, or the account lacks a required permission.",
                $"{Say.Count(input.AuthErrorCount, "request")} returned 401 or 403.",
                "Check the test account's permissions and this environment's session lifetime.",
                IsLikelyApplicationDefect: false, IsHealable: false);
        }

        if (input.HealingAttempted && input.HealingConfidence is > 0)
        {
            var confidence = input.HealingConfidence.Value;
            return new DeterministicVerdict(
                FailureCategory.LocatorChange, Math.Min(90, confidence + 5),
                "The element this step targets has changed.",
                $"The stored locator no longer matches, but a closely resembling element was found ({confidence}% similarity). The markup changed, not the behaviour.",
                $"A healing candidate scored {confidence}% against the element's recorded signals.",
                confidence >= 85
                    ? "Review and approve the healing proposal to update the locator."
                    : "Review the healing proposal carefully — at this confidence it is a suggestion, not a certainty.",
                IsLikelyApplicationDefect: false, IsHealable: true);
        }

        // The worker refuses to invent a selection. An option the test was built from and the
        // live page no longer offers is a test whose data has gone stale, not an application
        // that has broken — in a system where tests create and consume records, the set of
        // invoices in a dropdown is different by the time the suite reaches it. Measured: 26
        // failures on one freight run, all of them on selects of invoices and stock items
        // that other tests had moved on.
        //
        // Not an application defect on this evidence, and said with the reason so a real
        // case — a select that genuinely lost its options — is still readable in the report.
        if (lowered.Contains("that option is not offered"))
        {
            return new DeterministicVerdict(
                FailureCategory.DataIssue, 80,
                "The option this test selects is no longer offered.",
                "The test was built from the options the page had when it was mapped, and the page now offers a "
                + "different set. Records the application lists in a dropdown change as records are created and "
                + "used, including by other tests in the same run.",
                message,
                "Generate again to pick up the current options, or give the field a fixed test-data value that the "
                + "environment always has. If the options really have gone, report that by hand.",
                IsLikelyApplicationDefect: false, IsHealable: false);
        }

        if (IsLocatorMiss(lowered))
        {
            // Any 401s are still put in front of the reader. A session that really did
            // expire produces this same symptom — the page becomes the sign-in page and
            // the element vanishes — and they deserve both facts rather than one of them
            // chosen for them.
            var refusedDuringThisStep = api.FailedDuringFailingStep.Where(c => c.IsAuthError).ToList();
            var authNote = input.AuthErrorCount > 0
                ? $" {Say.Count(input.AuthErrorCount, "request")} also returned 401 or 403, which is ordinary on a signed-out page but would also follow a session that expired mid-test."
                  + (refusedDuringThisStep.Count > 0
                      ? $" The failing step itself made {Cite(refusedDuringThisStep)}."
                      : string.Empty)
                : string.Empty;

            return new DeterministicVerdict(
                FailureCategory.LocatorChange, 65,
                "The step could not find the element it needed.",
                "The element is not on the page. Either the UI changed, or an earlier step left the application somewhere unexpected.",
                $"{message}{authNote}",
                "Compare the failure screenshot with the expected page before changing the locator.",
                IsLikelyApplicationDefect: false, IsHealable: true);
        }

        // The worker says why an action on an element timed out. A control nobody can see, or
        // one something else covers, is a test that cannot reach the form — not a slow page,
        // and not, on that evidence alone, the application's fault.
        if (lowered.Contains("on the page but hidden, so nobody can use it"))
        {
            return new DeterministicVerdict(
                FailureCategory.TestDefect, 80,
                "The test tried to use a control nobody can see.",
                "The control exists but is hidden — usually inside a dialog or a collapsed section the test did not open first.",
                message,
                "Open what reveals the control before using it (discovery records an opener when it finds one), or record a journey that does.",
                IsLikelyApplicationDefect: false, IsHealable: false);
        }
        if (lowered.Contains("covers it, so a click cannot reach it"))
        {
            return new DeterministicVerdict(
                FailureCategory.TestDefect, 70,
                "Another element covers the control.",
                "Something on top of the control — often a cookie banner, a chat widget or an overlay — takes the click.",
                message,
                "Dismiss the covering element first. If it covers the control for real users too, report that as a defect by hand.",
                IsLikelyApplicationDefect: false, IsHealable: false);
        }

        if (input.ConsoleErrorCount > 0 && (lowered.Contains("timeout") || lowered.Contains("timed out")))
        {
            return new DeterministicVerdict(
                FailureCategory.ApplicationDefect, 70,
                "The page did not finish rendering, and JavaScript errors were logged.",
                "The step timed out on a page that logged uncaught JavaScript errors — the front end probably failed to render.",
                $"{Say.Count(input.ConsoleErrorCount, "console error")} recorded. Engine message: {message}",
                "Investigate the JavaScript errors; they are the more likely cause than the timeout itself.",
                IsLikelyApplicationDefect: true, IsHealable: false);
        }

        if (lowered.Contains("timeout") || lowered.Contains("timed out"))
        {
            return new DeterministicVerdict(
                FailureCategory.TimingIssue, 60,
                "The step timed out.",
                "The page did not reach the expected state in time. Usually a slow environment or a missing wait rather than a defect.",
                message,
                "Re-run to check reproducibility. If it recurs, wait for the state the step depends on rather than raising the timeout.",
                IsLikelyApplicationDefect: false, IsHealable: false);
        }

        if (IsAssertionFailure(input.FailingAction, lowered))
        {
            return new DeterministicVerdict(
                FailureCategory.ApplicationDefect, 70,
                "An assertion did not hold.",
                "The application produced a different value from the one the test expects — either its behaviour changed, or the expectation is stale.",
                message,
                "Compare expected and actual in the failure message. If the new value is correct, update the expectation deliberately.",
                IsLikelyApplicationDefect: true, IsHealable: false);
        }

        if (input.ConsoleErrorCount > 0)
        {
            return new DeterministicVerdict(
                FailureCategory.ApplicationDefect, 60,
                "The step failed on a page logging JavaScript errors.",
                "Uncaught JavaScript errors were recorded during this execution and are a plausible cause.",
                $"{Say.Count(input.ConsoleErrorCount, "console error")} recorded.",
                "Investigate the JavaScript errors first.",
                IsLikelyApplicationDefect: true, IsHealable: false);
        }

        // Deliberately low confidence: this is where a model earns its cost.
        return new DeterministicVerdict(
            FailureCategory.Unknown, 25,
            "The execution failed.",
            "The available evidence does not identify a cause.",
            string.IsNullOrWhiteSpace(message) ? "No error message was recorded." : message,
            "Review the failure screenshot, DOM snapshot and trace for this execution.",
            IsLikelyApplicationDefect: false, IsHealable: false);
    }

    /// <summary>Names the calls a verdict is talking about, so a reader can find them.
    /// At most three: a verdict that lists twenty requests is not a verdict.</summary>
    private static string Cite(IReadOnlyList<CorrelatedApiCall> calls)
    {
        if (calls.Count == 0) return "no API calls";
        var named = string.Join("; ", calls.Take(3).Select(c => c.Describe()));
        return calls.Count > 3 ? $"{named}; and {calls.Count - 3} more" : named;
    }

    /// <summary>True when the step that failed was an assertion.
    ///
    /// The action name is the reliable signal; the message patterns are a fallback for
    /// executions recorded before the engine reported one, and for assertions evaluated
    /// outside a step.</summary>
    /// <summary>
    /// True when the failing step could only reach a verdict by measuring the page in front of
    /// it: how far it scrolls sideways, how many accessibility rules it breaks, how long it
    /// took to paint, how far its colours differ from the baseline.
    /// </summary>
    /// <remarks>
    /// Structured on the action the engine named, not on the prose of the message, for the
    /// reason BUG-0012 already established: identifying an assertion by its wording drifts the
    /// moment the wording changes.
    ///
    /// A closed set, deliberately. `assertText` failing with "expected the text X but found
    /// nothing" genuinely can be a blank page caused by a refused call one step earlier, and
    /// the rules above are right about it. The line is between an assertion that failed
    /// because it **found** something and one that failed because it found **nothing**: only
    /// the first is proof the page was there.
    ///
    /// The set began as the four measurements and was widened by the run that measured them.
    /// A `clinic-spa` run classified three failures of `assertHidden` — *"The element was
    /// expected to be hidden but was visible"* — and two of `assertNoServerError` — *"uncaught
    /// script error"* — as `AuthenticationIssue` at confidence 85, which also marks them
    /// not-the-application's-problem. A refused call cannot make an element appear, and it
    /// cannot make a page throw: both of those failures are the application doing something.
    /// </remarks>
    private static bool MeasuresTheRenderedPage(string? failingAction)
        => failingAction is not null
            && (failingAction.Equals("assertNoHorizontalScroll", StringComparison.OrdinalIgnoreCase)
                || failingAction.Equals("assertLoadTimeUnder", StringComparison.OrdinalIgnoreCase)
                || failingAction.Equals("checkAccessibility", StringComparison.OrdinalIgnoreCase)
                || failingAction.Equals("checkVisual", StringComparison.OrdinalIgnoreCase)
                // Can only fail by finding a visible element. Nothing a refused call does makes
                // an element appear; if anything it leaves less on the page, not more.
                || failingAction.Equals("assertHidden", StringComparison.OrdinalIgnoreCase)
                // Can only fail on something the application produced: a 5xx of its own, an
                // uncaught script error, or internal detail printed into the page. The
                // server-error rules above are ordered first and are the right home for the
                // first of those.
                || failingAction.Equals("assertNoServerError", StringComparison.OrdinalIgnoreCase));

    private static bool IsAssertionFailure(string? failingAction, string loweredMessage)
    {
        // A check that measured the rendered page and found a violation is an assertion that did
        // not hold, whatever its action is called; "checkAccessibility" does not start with
        // "assert", and without this an accessibility violation was classified Unknown.
        if (MeasuresTheRenderedPage(failingAction)) return true;

        if (!string.IsNullOrEmpty(failingAction)
            && failingAction.StartsWith("assert", StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        return loweredMessage.Contains("expected the text")
            || loweredMessage.Contains("expected the value")
            || loweredMessage.Contains("expected the element")
            || loweredMessage.Contains("expected the url")
            || loweredMessage.Contains("expected attribute")
            || loweredMessage.Contains("assertion")
            || loweredMessage.Contains("but it read")
            || loweredMessage.Contains("but found");
    }

    /// <summary>True when the engine reported that the step's locator matched no element.
    ///
    /// This is the most specific statement available about the step that actually failed,
    /// which is why it outranks counts of responses recorded anywhere in the execution.</summary>
    /// <summary>"matched 2 elements" — the engine's refusal to choose between several.</summary>
    private static bool IsAmbiguousLocator(string loweredMessage)
        => System.Text.RegularExpressions.Regex.IsMatch(loweredMessage, @"\bmatched \d+ elements\b");

    private static bool IsLocatorMiss(string loweredMessage)
        => loweredMessage.Contains("no element matched")
            || loweredMessage.Contains("waiting for locator")
            || loweredMessage.Contains("not found");
}
