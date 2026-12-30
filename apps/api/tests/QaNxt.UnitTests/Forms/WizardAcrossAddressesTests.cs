using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>
/// A wizard whose steps are separate addresses, driven rather than named.
///
/// Two shapes of wizard exist and the engine handled one. A wizard held in a single form
/// with its fields in groups is driven by pressing Next inside that form. The other shape —
/// the one banks build payment flows out of — is one page per step, each with its own form,
/// Back as a link, and the part-finished state on the server. Every page of it is reachable
/// only by completing the page before it, and nothing joined those pages: each step's suite
/// opened that step's address directly and tested whatever the application renders for
/// somebody who arrived with no state.
///
/// On the banking lab that was seventeen of thirty-four planted defects behind one
/// three-step transfer wizard, twenty-seven tests written against its first step, and
/// nothing at all driven through it.
///
/// The join is an observation: the crawl fills a step's form, presses its submit and records
/// the address it arrived at. What the chain will not join it refuses by name, because a
/// prologue built from a misread graph fills the wrong screen and then reports a defect with
/// evidence attached, which is worse than no test at all.
/// </summary>
public class WizardAcrossAddressesTests
{
    private static LocatorDescriptor TestId(string id)
        => new() { Strategy = LocatorStrategy.TestId, Value = id };

    private static FormFieldModel Field(string name, string type, bool required)
        => new()
        {
            Key = name, Name = name, Label = name, ControlType = type, Required = required,
            Visible = true, Locator = TestId(name),
            Options = type == "select"
                ? new() { new FormOptionModel { Value = $"{name}-1", Label = $"{name} one" } }
                : new()
        };

    private static DiscoveredFormModel Step(string name, string? ledTo, params FormFieldModel[] fields)
        => new()
        {
            Name = name, Method = "get", Action = "/payments/transfer", HasFormElement = true,
            Locator = TestId($"{name}-form"), Fields = fields.ToList(), SubmittingLedTo = ledTo,
            Buttons = new() { new FormButtonModel { Label = "Continue", Type = "submit", Role = "submit", Locator = TestId($"{name}-next") } }
        };

    /// <summary>A step that says it is one, by the hidden field the banking lab's own first
    /// step uses. The graph-shape tests below use abstract addresses, and an address that
    /// says nothing about a step is deliberately not chained — so a fixture meant to be a
    /// flow has to declare itself one, exactly as a real wizard does.</summary>
    private static DiscoveredFormModel Flow(string name, string? ledTo, params FormFieldModel[] fields)
        => Step(name, ledTo, fields) with { HiddenFieldNames = new() { "step" } };

    private static readonly Guid One = Guid.Parse("11111111-1111-1111-1111-111111111111");
    private static readonly Guid Two = Guid.Parse("22222222-2222-2222-2222-222222222222");
    private static readonly Guid Three = Guid.Parse("33333333-3333-3333-3333-333333333333");

    /// <summary>The banking lab's transfer wizard, as discovery records it.</summary>
    private static List<WizardStep> TransferWizard() => new()
    {
        new(One, "http://bank/payments/transfer", "Who are you paying?",
            Step("payee", "http://bank/payments/transfer?step=2", Field("payeeId", "select", true))),
        new(Two, "http://bank/payments/transfer?step=2", "How much?",
            Step("amount", "http://bank/payments/transfer?step=3", Field("amount", "text", true))),
        new(Three, "http://bank/payments/transfer?step=3", "Check and confirm",
            Step("confirm", null))
    };

    [Fact]
    public void The_steps_leading_to_the_last_page_are_joined_in_order()
    {
        var chains = WizardChain.Build(TransferWizard());

        chains.StepsLeadingTo[Three].Select(step => step.FormId).Should().Equal(One, Two);
        chains.StepsLeadingTo[Two].Select(step => step.FormId).Should().Equal(One);
        chains.StepsLeadingTo.Should().NotContainKey(One, "nothing leads to the first step");
    }

    /// <summary>
    /// Defect 270. Filling step one lands on ?step=2&amp;payeeId=pay-1, because the choice
    /// travels in the address, and the step is stored at ?step=2. Looked up exactly, nothing
    /// matched, the chain began at step two, and every test past it skipped choosing a payee.
    /// </summary>
    [Fact]
    public void A_landing_that_carries_the_answer_in_its_address_reaches_the_stored_step()
    {
        var wizard = TransferWizard();
        wizard[0] = wizard[0] with { Form = wizard[0].Form with { SubmittingLedTo = "http://bank/payments/transfer?step=2&payeeId=pay-1" } };
        wizard[1] = wizard[1] with { Form = wizard[1].Form with { SubmittingLedTo = "http://bank/payments/transfer?step=3&amount=1&reference=" } };

        var chains = WizardChain.Build(wizard);

        chains.StepsLeadingTo[Three].Select(step => step.FormId).Should().Equal(One, Two);
    }

    [Fact]
    public void A_stored_page_is_the_landing_only_when_it_names_the_same_step()
    {
        // Paired: the same path, but step 3 is not step 2, a page naming no step is not a step,
        // and a landing that names no step is looked up exactly.
        var stored = new[] { "http://bank/payments/transfer?step=3", "http://bank/payments/transfer", "http://bank/payments/transfer?step=2" };

        WizardChain.StoredAddressOf("http://bank/payments/transfer?payeeId=pay-1&step=2", stored)
            .Should().Be("http://bank/payments/transfer?step=2");
        WizardChain.StoredAddressOf("http://bank/payments/transfer?payeeId=pay-1&step=4", stored)
            .Should().Be("http://bank/payments/transfer?payeeId=pay-1&step=4");
        WizardChain.StoredAddressOf("http://bank/payments/transfer?payeeId=pay-1&step=2", new[] { "http://bank/payments/transfer?payeeId=pay-1" })
            .Should().Be("http://bank/payments/transfer?payeeId=pay-1&step=2", "a page that names no step is not the step");
        WizardChain.StoredAddressOf("http://bank/payments/transfer?payeeId=pay-1&step=2", new[] { "http://bank/payments/transfer?mode=quick&step=2" })
            .Should().Be("http://bank/payments/transfer?payeeId=pay-1&step=2", "a page asking for something the landing did not is another page");
        WizardChain.StoredAddressOf("http://bank/transactions?q=x", new[] { "http://bank/transactions" })
            .Should().Be("http://bank/transactions?q=x");
        WizardChain.StoredAddressOf("http://bank/payments/transfer?payeeId=pay-1&step=2",
                new[] { "http://bank/payments/transfer?step=2", "http://bank/payments/transfer?payeeId=pay-1&step=2" })
            .Should().Be("http://bank/payments/transfer?payeeId=pay-1&step=2", "an exact match always wins");
    }

    /// <summary>
    /// Defect 235. With state-changing clicks authorised the crawl pressed "Confirm payment", a
    /// POST, whose answer is rendered at /payments/transfer, and recorded it as leading to step
    /// one. That closed the flow into a cycle and cost every prologue in it — zero of 98 wizard
    /// tests carried one in that run. A POST's answer is not the page that address serves.
    /// </summary>
    [Fact]
    public void A_post_observed_leading_back_to_the_first_step_does_not_break_the_chain()
    {
        var wizard = TransferWizard();
        wizard[2] = wizard[2] with
        {
            Form = Step("confirm", "http://bank/payments/transfer") with { Method = "post" }
        };

        var chains = WizardChain.Build(wizard);

        chains.StepsLeadingTo[Three].Select(step => step.FormId).Should().Equal(One, Two);
        chains.StepsLeadingTo.Should().NotContainKey(One, "a POST's answer is not a way into the first step");
    }

    [Fact]
    public void A_get_observed_leading_back_to_the_first_step_is_still_a_cycle_and_refused()
    {
        // The paired case: the rule above is about the verb, not about forgiving cycles.
        var wizard = TransferWizard();
        wizard[2] = wizard[2] with { Form = Step("confirm", "http://bank/payments/transfer") };

        WizardChain.Build(wizard).StepsLeadingTo.Should().NotContainKey(Three);
    }

    [Fact]
    public void A_form_nothing_was_observed_leading_to_has_no_chain()
    {
        // The unchanged case, and the one that makes this safe to turn on: almost every form
        // in an application is this, and for it the prologue stays the single Open it was.
        var ordinary = new List<WizardStep>
        {
            new(One, "http://bank/payees/new", "Add a payee", Step("payee", null, Field("nickname", "text", true)))
        };

        WizardChain.Build(ordinary).StepsLeadingTo.Should().BeEmpty();
    }

    [Fact]
    public void A_form_that_leads_to_its_own_page_is_a_filter_and_not_a_step()
    {
        // A search box submits to the address it is on. Chaining it to itself would give
        // every listing in the application a prologue that fills its own filters first.
        var filter = new List<WizardStep>
        {
            new(One, "http://bank/transactions", "Filters",
                Step("filters", "http://bank/transactions", Field("q", "text", true)))
        };

        WizardChain.Build(filter).StepsLeadingTo.Should().BeEmpty();
    }

    [Fact]
    public void Two_forms_leading_to_one_page_leave_it_unchained_and_say_so()
    {
        // Which of them precedes the page is not established, and a prologue built from
        // whichever came first is a test that fills the wrong screen. The rule is the same
        // one the business-rule name join uses: ambiguity is reported, never resolved.
        var forks = new List<WizardStep>
        {
            new(One, "http://bank/a", "From A", Flow("a", "http://bank/confirm", Field("x", "text", true))),
            new(Two, "http://bank/b", "From B", Flow("b", "http://bank/confirm", Field("y", "text", true))),
            new(Three, "http://bank/confirm", "Confirm", Flow("confirm", null))
        };

        var chains = WizardChain.Build(forks);

        chains.StepsLeadingTo.Should().NotContainKey(Three);
        chains.Refusals.Should().Contain(refusal =>
            refusal.FormId == Three && refusal.Reason.Contains("2 different forms were observed leading to this page"));
    }

    [Fact]
    public void One_screen_served_at_two_addresses_is_not_a_fork()
    {
        // Found on the live banking run. It serves its first step at both
        // /payments/transfer and ?step=1, so two forms really were observed leading to step
        // two — and they are the same form, byte for byte, with the same key and the same
        // fields. The ambiguity worth refusing is two *different* screens leading here;
        // two addresses of one screen leave nothing in doubt.
        var first = Flow("payee", "http://bank/payments/transfer?step=2", Field("payeeId", "select", true));
        var sameScreen = new List<WizardStep>
        {
            new(One, "http://bank/payments/transfer", "Who are you paying?", first),
            new(Two, "http://bank/payments/transfer?step=1", "Who are you paying?", first),
            new(Three, "http://bank/payments/transfer?step=2", "How much?",
                Flow("amount", null, Field("amount", "text", true)))
        };

        var chains = WizardChain.Build(sameScreen);

        chains.StepsLeadingTo.Should().ContainKey(Three);
        chains.StepsLeadingTo[Three].Should().ContainSingle()
            .Which.FormId.Should().Be(One, "the canonical address is the shortest, so the prologue is the same every run");
        chains.Refusals.Should().NotContain(refusal => refusal.Reason.Contains("not established"));
    }

    [Fact]
    public void A_page_holding_two_forms_is_not_chained_to_either_of_them()
    {
        // A step page that also carries a search box gives no way to say which form the
        // next step belongs to.
        var ambiguous = new List<WizardStep>
        {
            new(One, "http://bank/step-1", "Step one", Flow("one", "http://bank/step-2", Field("x", "text", true))),
            new(Two, "http://bank/step-2", "Step two", Flow("two", null, Field("y", "text", true))),
            new(Three, "http://bank/step-2", "Search", Flow("search", null, Field("q", "text", false)))
        };

        WizardChain.Build(ambiguous).StepsLeadingTo.Should().BeEmpty();
    }

    [Fact]
    public void A_loop_is_refused_rather_than_driven()
    {
        var loop = new List<WizardStep>
        {
            new(One, "http://bank/a", "A", Flow("a", "http://bank/b", Field("x", "text", true))),
            new(Two, "http://bank/b", "B", Flow("b", "http://bank/a", Field("y", "text", true)))
        };

        var chains = WizardChain.Build(loop);

        chains.StepsLeadingTo.Should().BeEmpty();
        chains.Refusals.Should().Contain(refusal => refusal.Reason.Contains("loop"));
    }

    [Fact]
    public void A_chain_longer_than_the_bound_is_refused_and_named()
    {
        // A flow this long has more likely been misread than built. Driving nine screens
        // before a test begins is slow and brittle, and the refusal says which page it was.
        var many = new List<WizardStep>();
        var ids = new List<Guid>();
        for (var i = 0; i <= WizardChain.MaxSteps + 1; i++)
        {
            var id = Guid.Parse($"{i:00000000}-0000-0000-0000-000000000000");
            ids.Add(id);
            var next = i == WizardChain.MaxSteps + 1 ? null : $"http://bank/step-{i + 1}";
            many.Add(new WizardStep(id, $"http://bank/step-{i}", $"Step {i}",
                Flow($"s{i}", next, Field($"f{i}", "text", true))));
        }

        var chains = WizardChain.Build(many);

        var deepest = ids[ids.Count - 1];
        chains.StepsLeadingTo.Should().NotContainKey(deepest);
        chains.Refusals.Should().Contain(refusal =>
            refusal.FormId == deepest && refusal.Reason.Contains($"more than {WizardChain.MaxSteps} steps"));
    }

    [Fact]
    public void A_step_with_nothing_to_press_is_refused_rather_than_half_driven()
    {
        var noButton = Flow("one", "http://bank/step-2", Field("x", "text", true)) with { Buttons = new() };
        var steps = new List<WizardStep>
        {
            new(One, "http://bank/step-1", "Step one", noButton),
            new(Two, "http://bank/step-2", "Step two", Flow("two", null, Field("y", "text", true)))
        };

        var chains = WizardChain.Build(steps);

        chains.StepsLeadingTo.Should().BeEmpty();
        chains.Refusals.Should().Contain(refusal => refusal.Reason.Contains("no control to press"));
    }

    [Fact]
    public void Two_steps_of_one_route_are_two_pages_and_not_one()
    {
        // The whole join rests on this. The route shape collapses ?step=1, ?step=2 and
        // ?step=3 into one string — right for a shape, and it would make every step of
        // every wizard look like the same page, which is the mistake that once hid every
        // record of a route but the first.
        WizardChain.VisitKey("http://bank/payments/transfer?step=2")
            .Should().NotBe(WizardChain.VisitKey("http://bank/payments/transfer?step=3"));

        WizardChain.VisitKey("http://bank/t?b=2&a=1")
            .Should().Be(WizardChain.VisitKey("http://bank/t?a=1&b=2"), "parameter order is incidental");

        WizardChain.VisitKey("http://BANK/t/")
            .Should().Be(WizardChain.VisitKey("http://bank/t"), "so is host case and a trailing slash");
    }

    // ---- Long journeys --------------------------------------------------------------------
    //
    // A twelve-step loan application at ?step=N and a twelve-page onboarding that saves each
    // page and redirects to the next. Before this, the chain refused anything past six steps,
    // and a POST was never a step at all, so the onboarding had no chain and every test of its
    // later pages opened an address that redirects to the first page.

    private static Guid Id(int i) => Guid.Parse($"{i:00000000}-0000-0000-0000-0000000000aa");

    private static List<WizardStep> LoanJourney(int steps)
        => Enumerable.Range(1, steps).Select(i => new WizardStep(Id(i), $"http://lend/loan?step={i}", $"Step {i}",
            Flow($"loan{i}", i == steps ? null : $"http://lend/loan?step={i + 1}", Field($"f{i}", "text", true)))).ToList();

    private static readonly string[] Pages =
        { "business", "contact", "address", "ownership", "trading", "turnover", "banking", "premises", "references", "insurance", "consents", "review" };

    private static List<WizardStep> Onboarding(Func<int, DiscoveredFormModel, DiscoveredFormModel>? alter = null)
        => Pages.Select((slug, i) =>
        {
            var form = Step(slug, i == Pages.Length - 1 ? null : $"http://lend/onboard/{Pages[i + 1]}", Field($"f{i}", "text", true)) with
            {
                Method = "post",
                Action = $"/onboard/{slug}",
                SubmittingLedToBy = i == Pages.Length - 1 ? null : "post-redirect",
                StepIndicatorText = $"Page {i + 1} of {Pages.Length}"
            };
            return new WizardStep(Id(100 + i), $"http://lend/onboard/{slug}", slug, alter is null ? form : alter(i, form));
        }).ToList();

    [Fact]
    public void A_twelve_step_journey_is_joined_from_its_first_step_to_its_last()
    {
        var chains = WizardChain.Build(LoanJourney(12));

        chains.StepsLeadingTo[Id(12)].Select(step => step.FormId).Should().Equal(Enumerable.Range(1, 11).Select(Id),
            "step twelve is reached by completing steps one to eleven, in order");
        for (var i = 2; i <= 12; i++)
            chains.StepsLeadingTo[Id(i)].Should().HaveCount(i - 1, $"step {i} has {i - 1} steps before it");
        chains.Refusals.Should().BeEmpty();
    }

    [Fact]
    public void A_journey_exactly_as_long_as_the_bound_is_still_driven()
    {
        // The boundary the refusal test above does not pin: MaxSteps steps before the last page.
        var chains = WizardChain.Build(LoanJourney(WizardChain.MaxSteps + 1));

        chains.StepsLeadingTo[Id(WizardChain.MaxSteps + 1)].Should().HaveCount(WizardChain.MaxSteps);
        chains.Refusals.Should().BeEmpty();
    }

    [Fact]
    public void A_save_and_continue_journey_of_named_pages_is_joined_in_order()
    {
        var chains = WizardChain.Build(Onboarding());

        chains.StepsLeadingTo[Id(111)].Select(step => step.FormId).Should().Equal(Enumerable.Range(100, 11).Select(Id),
            "the review page is reached by saving the eleven pages before it");
        chains.Refusals.Should().BeEmpty();
    }

    [Fact]
    public void A_post_answered_in_place_is_not_a_step_even_on_a_page_that_says_it_is_one()
    {
        // The paired half of the case above, and defect 235's rule kept: a POST whose answer is
        // rendered where it posted is not the page that address serves. Only a redirect the
        // crawl watched happen joins two pages.
        var chains = WizardChain.Build(Onboarding((_, form) => form with { SubmittingLedToBy = null }));

        chains.StepsLeadingTo.Should().BeEmpty();
    }

    [Fact]
    public void A_post_that_redirects_without_declaring_a_step_is_not_a_flow()
    {
        // A "create" form posts and redirects to the record it made. That is a transition the
        // crawl watched, and not a wizard: without the application calling it a step, nothing
        // is joined.
        var chains = WizardChain.Build(Onboarding((_, form) => form with { StepIndicatorText = null }));

        chains.StepsLeadingTo.Should().BeEmpty();
    }

    [Fact]
    public void Page_n_of_m_is_a_step_only_after_a_redirect_and_step_n_of_m_either_way()
    {
        // Under a listing "Page 2 of 5" is pagination, and a listing's search is a GET.
        WizardChain.IndicatorDeclaresAStep("Page 3 of 12", WizardChain.StepEvidence.PostRedirect).Should().BeTrue();
        WizardChain.IndicatorDeclaresAStep("Page 3 of 12", WizardChain.StepEvidence.Get).Should().BeFalse();
        WizardChain.IndicatorDeclaresAStep("Step 3 of 12", WizardChain.StepEvidence.Get).Should().BeTrue();
        WizardChain.IndicatorDeclaresAStep("Stage 2/4", WizardChain.StepEvidence.Get).Should().BeTrue();
        WizardChain.IndicatorDeclaresAStep("Step 13 of 12", WizardChain.StepEvidence.PostRedirect).Should().BeFalse(
            "a step past the end is not a reading of progress");
        WizardChain.IndicatorDeclaresAStep("12 steps to better sleep", WizardChain.StepEvidence.PostRedirect).Should().BeFalse();
        WizardChain.IndicatorDeclaresAStep(null, WizardChain.StepEvidence.PostRedirect).Should().BeFalse();
    }

    [Fact]
    public void Every_test_of_a_journeys_last_page_completes_all_eleven_pages_before_it()
    {
        var journey = Onboarding();
        var chains = WizardChain.Build(journey);
        var review = journey[^1].Form with { Fields = new() { Field("declaration", "checkbox", true) } };

        var design = FormTestDesigner.Design(new FormDesignContext(journey[^1].FormId, review,
            journey[^1].PageUrl, "/onboard/review", review.Name, false,
            Array.Empty<CorrelatedEndpoint>(), new TestingProfile(), null, chains.StepsLeadingTo[journey[^1].FormId]));

        design.Tests.Should().NotBeEmpty();
        foreach (var test in design.Tests)
        {
            test.Steps.First(step => step.Action == BrowserActionType.Navigate).Url
                .Should().Be("http://lend/onboard/business", $"{test.Key} starts at the first page");
            var presses = test.Steps.TakeWhile(step => step.Action != BrowserActionType.AssertPreconditionMet)
                .Count(step => step.Action == BrowserActionType.Click && step.Description.StartsWith("Press \"Continue\""));
            presses.Should().Be(11, $"{test.Key} completes every page before the one under test, none skipped");
        }
    }

    [Fact]
    public void A_review_page_with_no_form_is_reached_through_every_page_before_it()
    {
        // The end of a journey is often a page with no form: a review with only a submit, or a
        // "received" screen. Nothing is chained from it, but its own tests have to arrive.
        var journey = Onboarding().Take(Pages.Length - 1).ToList();

        var chains = WizardChain.Build(journey);

        var toReview = chains.StepsLeadingToPage![WizardChain.VisitKey("http://lend/onboard/review")];
        toReview.Select(step => step.FormId).Should().Equal(Enumerable.Range(100, 11).Select(Id));
        chains.StepsLeadingToPage[WizardChain.VisitKey("http://lend/onboard/consents")]
            .Should().HaveCount(10, "a page with a chained form takes that form's chain");
        chains.StepsLeadingToPage.Should().NotContainKey(WizardChain.VisitKey("http://lend/onboard/business"),
            "the first page is opened by its address");
    }

    [Fact]
    public void A_formless_page_a_create_form_redirects_to_is_not_a_journey_page()
    {
        var create = Step("note", "http://lend/notes/7") with { Method = "post", SubmittingLedToBy = "post-redirect" };
        var chains = WizardChain.Build(new List<WizardStep> { new(Id(1), "http://lend/notes/new", "New note", create) });

        chains.StepsLeadingToPage.Should().BeEmpty("nothing calls that transition a step");
    }

    [Fact]
    public void A_dropdown_on_an_earlier_page_is_answered_with_one_of_its_options()
    {
        // The prologue "chose" the text default, "QA NXT test", in a dropdown that has no such
        // option. The browser refused the empty required choice and every page after it was
        // unreachable: on the loan lab, steps seven to twelve, in every test.
        var choice = new FormFieldModel
        {
            Key = "purpose", Name = "purpose", Label = "Purpose", ControlType = "select", Required = true, Visible = true,
            Locator = TestId("purpose"),
            Options = new() { new FormOptionModel { Value = "", Label = "Choose…" }, new FormOptionModel { Value = "Equipment", Label = "Equipment" } }
        };
        var journey = LoanJourney(3);
        journey[0] = journey[0] with { Form = journey[0].Form with { Fields = new() { choice } } };
        var chains = WizardChain.Build(journey);

        var design = FormTestDesigner.Design(new FormDesignContext(Id(3), journey[2].Form, journey[2].PageUrl, "/loan", "Step 3",
            false, Array.Empty<CorrelatedEndpoint>(), new TestingProfile(), null, chains.StepsLeadingTo[Id(3)]));

        foreach (var test in design.Tests)
        {
            var chosen = test.Steps.First(step => step.Action == BrowserActionType.Select);
            chosen.Value.Should().Be("Equipment", $"{test.Key} chooses a real option, not a typed word");
        }
        ValueSynthesizer.Valid(new FormFieldModel { ControlType = "checkbox", Required = true }).Value.Should().Be("on");
    }

    [Fact]
    public void Arrival_at_a_later_step_is_confirmed_by_its_address_and_not_only_by_a_form()
    {
        // A form with no id is located by position, and every page of a journey has one: the
        // check passed on whichever page the browser was left on.
        var journey = LoanJourney(4);
        var chains = WizardChain.Build(journey);
        var design = FormTestDesigner.Design(new FormDesignContext(Id(4), journey[3].Form, journey[3].PageUrl, "/loan", "Step 4",
            false, Array.Empty<CorrelatedEndpoint>(), new TestingProfile(), null, chains.StepsLeadingTo[Id(4)]));

        foreach (var test in design.Tests)
            test.Steps.Where(step => step.Action == BrowserActionType.AssertPreconditionMet)
                .Should().OnlyContain(step => step.Url == "http://lend/loan?step=4", test.Key);
    }

    private static DesignPage JourneyPage(string url, string route)
        => new(Guid.NewGuid(), url, route, "Review", PageKind.Unknown, true, 200,
            new[] { new DesignElement(Guid.NewGuid(), ElementKind.Heading, "Onboarding: Review", true,
                new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "heading", Name = "Onboarding: Review" }) });

    [Fact]
    public void A_page_test_of_a_journey_page_completes_the_journey_before_its_check()
    {
        // Page tests opened the page's own address. On a journey that keeps its progress on the
        // server that address redirects to the first page, and every "opens", accessibility and
        // layout test of pages two to twelve ran against page one under the later page's name.
        var journey = Onboarding().Take(Pages.Length - 1).ToList();
        var chains = WizardChain.Build(journey);
        var review = JourneyPage("http://lend/onboard/review", "/onboard/review");

        var design = PageTestDesigner.Design(new PageDesignContext(review, Array.Empty<NavigationHop>(), true, new HashSet<string>(),
            new TestingProfile(), StepsToReachThisPage: chains.StepsLeadingToPage![WizardChain.VisitKey(review.Url)]));

        design.Tests.Should().NotBeEmpty();
        foreach (var test in design.Tests)
        {
            var steps = test.Steps.ToList();
            var arrival = steps.FindIndex(step => step.Action == BrowserActionType.AssertPreconditionMet && step.Url == review.Url);
            arrival.Should().BeGreaterThan(0, $"{test.Key} confirms it arrived");
            steps.First(step => step.Action == BrowserActionType.Navigate).Url.Should().Be("http://lend/onboard/business", test.Key);
            steps.Take(arrival).Count(step => step.Action == BrowserActionType.Click).Should().Be(11, $"{test.Key} completes all eleven pages");
            steps.Take(arrival).Should().NotContain(step => step.Action == BrowserActionType.Navigate && step.Url == review.Url,
                $"{test.Key} never opens the review's own address before it has arrived there");
        }
    }

    [Fact]
    public void A_journey_page_whose_earlier_page_cannot_be_completed_gets_a_gap_and_no_tests()
    {
        var journey = Onboarding().Take(Pages.Length - 1).ToList();
        journey[3] = journey[3] with { Form = journey[3].Form with { Fields = new() { Field("secret", "password", true) } } };
        var chains = WizardChain.Build(journey);
        var review = JourneyPage("http://lend/onboard/review", "/onboard/review");

        var design = PageTestDesigner.Design(new PageDesignContext(review, Array.Empty<NavigationHop>(), true, new HashSet<string>(),
            new TestingProfile(), StepsToReachThisPage: chains.StepsLeadingToPage![WizardChain.VisitKey(review.Url)]));

        design.Tests.Should().BeEmpty("a test that cannot arrive would test the first page under this page's name");
        design.Gaps.Should().Contain(gap => gap.Missing == "/onboard/review: page-level tests" && gap.Reason.Contains("11 earlier pages"));
    }

    [Fact]
    public void A_journey_step_sent_by_GET_asks_the_server_as_well_as_the_browser()
    {
        // The loan lab's step eight refuses a term of 361 months in the browser and accepts it
        // on the server. The server half was asked only of POST forms, because a GET filter box
        // enforces nothing, so the defect went unreported while "refuses 361" passed.
        var term = Field("term", "number", true) with { Constraints = new() { ["min"] = "12", ["max"] = "360" } };
        var journey = LoanJourney(3);
        journey[1] = journey[1] with { Form = journey[1].Form with { Fields = new() { term } } };
        var chains = WizardChain.Build(journey);

        var asStep = FormTestDesigner.Design(new FormDesignContext(Id(2), journey[1].Form, journey[1].PageUrl, "/loan", "Step 2",
            false, Array.Empty<CorrelatedEndpoint>(), new TestingProfile(), null, chains.StepsLeadingTo[Id(2)]));
        var alone = FormTestDesigner.Design(new FormDesignContext(Id(2), journey[1].Form with { SubmittingLedTo = null }, "http://lend/search", "/search", "Search",
            false, Array.Empty<CorrelatedEndpoint>(), new TestingProfile(), null, null));

        static bool AsksServer(FormDesign d, string key) => d.Tests.Where(t => t.Name.Contains(key))
            .Any(t => t.Steps.Any(s => s.Action == BrowserActionType.AssertServerEnforces));
        AsksServer(asStep, "361").Should().BeTrue("a journey step is decided by the server");
        AsksServer(alone, "361").Should().BeFalse("a GET form that is not a step is a filter, and enforces nothing");
    }

    // ---- What the designer does with a chain -------------------------------------------

    private static FormDesign DesignWithChain(DiscoveredFormModel form, IReadOnlyList<WizardStep>? chain)
        => FormTestDesigner.Design(new FormDesignContext(Three, form,
            "http://bank/payments/transfer?step=3", "/payments/transfer", form.Name, false,
            Array.Empty<CorrelatedEndpoint>(), new TestingProfile(), null, chain));

    [Fact]
    public void Every_test_of_a_later_step_drives_the_wizard_to_it()
    {
        var wizard = TransferWizard();
        var confirm = Step("confirm", null, Field("note", "text", true));

        var design = DesignWithChain(confirm, new[] { wizard[0], wizard[1] });

        design.Tests.Should().NotBeEmpty();
        foreach (var test in design.Tests)
        {
            // The first address any test of step three opens is step one's. A viewport or an
            // offline switch may legitimately come before it — those have to be in force
            // while the whole flow is driven — so this asks about the first navigation
            // rather than the first step.
            var opened = test.Steps.First(step => step.Action == BrowserActionType.Navigate);
            opened.Url.Should().Be("http://bank/payments/transfer",
                $"a test of step three starts at step one, not at step three's own address ({test.Key})");

            test.Steps.Should().Contain(step =>
                step.Action == BrowserActionType.AssertPreconditionMet,
                "a prologue that did not arrive must block the test rather than let its oracle "
                + "judge the application from whatever screen the browser landed on");
        }
    }

    [Fact]
    public void A_viewport_is_set_before_the_wizard_is_driven_and_not_after()
    {
        // The flow has to be driven at the size being tested: a wizard walked at desktop
        // width and then shrunk for the assertion is not what a phone user does, and a step
        // that lays out differently narrow would be missed.
        var wizard = TransferWizard();
        var confirm = Step("confirm", null, Field("note", "text", true));

        var design = DesignWithChain(confirm, new[] { wizard[0], wizard[1] });

        var responsive = design.Tests.Where(test => test.Category == TestCategory.Responsive).ToList();
        responsive.Should().NotBeEmpty();
        foreach (var test in responsive)
        {
            var viewport = test.Steps.ToList().FindIndex(step => step.Action == BrowserActionType.SetViewport);
            var navigate = test.Steps.ToList().FindIndex(step => step.Action == BrowserActionType.Navigate);
            viewport.Should().BeGreaterThanOrEqualTo(0);
            viewport.Should().BeLessThan(navigate, $"({test.Key})");
        }
    }

    [Fact]
    public void A_form_with_no_chain_opens_its_own_address_exactly_as_before()
    {
        var confirm = Step("confirm", null, Field("note", "text", true));

        var design = DesignWithChain(confirm, null);

        design.Tests.Should().NotBeEmpty();
        design.Tests.SelectMany(test => test.Steps)
            .Should().NotContain(step => step.Action == BrowserActionType.AssertPreconditionMet,
                "nothing was observed leading here, so there is no wizard to drive and nothing to precondition");
        design.Tests.First().Steps.First().Url.Should().Be("http://bank/payments/transfer?step=3");
    }

    [Fact]
    public void A_later_step_is_opened_directly_and_must_not_lead_on_as_if_the_earlier_steps_were_done()
    {
        // SEC-016: skipping steps. No prologue, a valid submission, and the one outcome that is
        // a defect: arriving where the in-order flow arrives. Compared on the path and the step,
        // never the values typed.
        var wizard = TransferWizard();
        var step3 = Step("confirm", "http://bank/payments/transfer?ref=QX1&step=4", Field("note", "text", true));

        var skip = DesignWithChain(step3, new[] { wizard[0], wizard[1] }).Tests
            .Should().ContainSingle(t => t.Key.Contains("out-of-order")).Subject;

        skip.Steps.First().Action.Should().Be(BrowserActionType.Navigate);
        skip.Steps.First().Url.Should().Be("http://bank/payments/transfer?step=3", "opened directly, with no steps before it");
        skip.Steps.Should().NotContain(s => s.Description.Contains("Who are you paying") || s.Description.Contains("How much"));
        skip.Steps.Last().Action.Should().Be(BrowserActionType.AssertUrlNotReached);
        skip.Steps.Last().Expected.Should().Be("/payments/transfer?step=4");
        skip.Steps[^2].Action.Should().Be(BrowserActionType.Click, "the step is submitted before the address is judged");
        skip.Steps[^2].Description.Should().Contain("Continue");
        skip.Priority.Should().Be(TestPriority.High);
    }

    [Fact]
    public void A_step_whose_arrival_names_no_step_gets_a_gap_and_no_skip_test()
    {
        var wizard = TransferWizard();
        foreach (var ledTo in new string?[] { null, "http://bank/payments/done", "http://bank/payments/transfer?step=3" })
        {
            var design = DesignWithChain(Step("confirm", ledTo, Field("note", "text", true)), new[] { wizard[0], wizard[1] });
            design.Tests.Should().NotContain(t => t.Key.Contains("out-of-order"), ledTo ?? "nothing observed");
            design.Gaps.Should().Contain(g => g.Missing == "completing this step without the steps before it");
        }
        FormTestDesigner.NextStepAddress("http://bank/pay?Stage=2&x=1", "http://bank/pay?stage=1").Should().Be("/pay?Stage=2");
        FormTestDesigner.NextStepAddress("http://bank/pay/b?step=2", "http://bank/pay/a?step=2").Should().Be("/pay/b?step=2");
    }

    [Fact]
    public void The_step_is_asked_whether_it_still_holds_what_the_earlier_steps_were_told()
    {
        // NB_D31 and FP_D15. The amount captured in step two is dropped, the step renders,
        // the form is valid, the submit works, and the customer confirms a payment carrying
        // a figure they never typed. No test of one screen can ask this.
        var wizard = TransferWizard();
        var confirm = Step("confirm", null, Field("note", "text", true));

        var design = DesignWithChain(confirm, new[] { wizard[0], wizard[1] });

        var carries = design.Tests.Should().ContainSingle(test => test.Key.Contains("carries-answers")).Subject;
        carries.Category.Should().Be(TestCategory.MultiStep);
        carries.Steps.Last().Action.Should().Be(BrowserActionType.AssertStepCarriesAnswers);
        carries.Steps.Last().Value.Should().Contain("QANXT-",
            "a value found on the step has to be one this test put there, not one the "
            + "application could already be showing");
    }

    [Fact]
    public void An_amount_typed_as_a_decimal_is_carried_and_asked_for()
    {
        // The live bank's shape, which this file's own fixture had drifted from: the amount is
        // inferred as a decimal, not text. Once it was, the wizard had nothing left to mark and
        // NB_D31's question stopped being designed, with every test here still green.
        var wizard = TransferWizard();
        var amountStep = wizard[1] with
        {
            Form = Step("amount", "http://bank/payments/transfer?step=3", Field("amount", "decimal", true))
        };
        var confirm = Step("confirm", null, Field("note", "text", true));

        var design = DesignWithChain(confirm, new[] { wizard[0], amountStep });

        var carries = design.Tests.Should().ContainSingle(test => test.Key.Contains("carries-answers")).Subject;
        var payload = carries.Steps.Last().Value!;
        var amount = System.Text.RegularExpressions.Regex.Match(payload, @"\b(\d{2})\.(\d{2})\b");
        amount.Success.Should().BeTrue("the amount is carried as a figure: {0}", payload);
        int.Parse(amount.Groups[1].Value).Should().BeInRange(11, 89);
        int.Parse(amount.Groups[2].Value).Should().BeInRange(11, 99);
        (int.Parse(amount.Groups[2].Value) % 10).Should().NotBe(0, "a round number of pence reads as a default");
        // The prologue types that same figure, so what is asserted is what was entered.
        carries.Steps.Should().Contain(step => step.Action == BrowserActionType.Fill && step.Value == amount.Value);
    }

    [Fact]
    public void An_amount_outside_the_fields_own_bounds_is_not_used_as_a_marker()
    {
        var wizard = TransferWizard();
        var small = Field("amount", "decimal", true);
        small.Constraints["max"] = "5";
        var amountStep = wizard[1] with
        {
            Form = Step("amount", "http://bank/payments/transfer?step=3", small)
        };
        var confirm = Step("confirm", null, Field("note", "text", true));

        var design = DesignWithChain(confirm, new[] { wizard[0], amountStep });

        design.Tests.Should().NotContain(test => test.Key.Contains("carries-answers"));
        design.Gaps.Should().Contain(gap => gap.Missing.Contains("what this wizard keeps between its steps"));
    }

    [Fact]
    public void A_step_whose_earlier_steps_cannot_be_filled_says_so_instead_of_testing_the_wrong_screen()
    {
        // A password on an earlier step is deliberately not synthesised, so the flow cannot
        // be driven. Falling back to opening this address would look like a test of this
        // screen while testing a screen nobody reaches.
        var wizard = TransferWizard();
        var locked = wizard[0] with
        {
            Form = Step("locked", "http://bank/payments/transfer?step=2", Field("pin", "password", true))
        };
        var confirm = Step("confirm", null, Field("note", "text", true));

        var design = DesignWithChain(confirm, new[] { locked });

        design.Gaps.Should().Contain(gap =>
            gap.Category == TestCategory.MultiStep
            && gap.Missing.Contains("what this wizard keeps between its steps")
            && gap.Status == CoverageGapStatus.NotCovered);
        design.Tests.Should().NotContain(test => test.Key.Contains("carries-answers"));
    }

    [Fact]
    public void A_search_box_that_submits_to_its_own_query_is_not_a_flow()
    {
        // Found on the live banking run rather than in review, which is why it is here.
        // A search box on /transactions submits to /transactions?q=... — a different
        // address, a page discovery maps separately, and a transition it really did observe.
        // Chaining them would give every listing in the application a prologue that fills
        // its own filters first, and would call a filter a flow in the report.
        var listing = new List<WizardStep>
        {
            new(One, "http://bank/transactions", "Search transactions",
                Step("filters", "http://bank/transactions?q=", Field("q", "text", true))),
            new(Two, "http://bank/transactions?q=", "Search transactions",
                Step("filters", null, Field("q", "text", true)))
        };

        WizardChain.Build(listing).StepsLeadingTo.Should().BeEmpty(
            "neither the form nor either address says anything about a step");
    }

    [Fact]
    public void A_step_declared_only_in_a_hidden_field_is_still_a_flow()
    {
        // The banking lab's own shape: step one is served at /payments/transfer with no
        // query at all, and the step it heads for is a hidden field inside the form.
        var declared = Step("payee", "http://bank/payments/transfer?step=2", Field("payeeId", "select", true))
            with { HiddenFieldNames = new() { "step" } };
        var flow = new List<WizardStep>
        {
            new(One, "http://bank/payments/transfer", "Who are you paying?", declared),
            new(Two, "http://bank/payments/transfer?step=2", "How much?",
                Step("amount", null, Field("amount", "text", true)))
        };

        WizardChain.Build(flow).StepsLeadingTo.Should().ContainKey(Two);
    }

    [Fact]
    public void Pagination_is_not_a_flow_however_it_is_reached()
    {
        // page=2 is a listing showing its second page. The exclusion lives in one place now,
        // so the chain and the designer cannot disagree about it.
        WizardChain.NamesAStepInItsQuery("http://bank/transactions?page=2").Should().BeFalse();
        WizardChain.NamesAStepInItsQuery("http://bank/payments/transfer?step=2").Should().BeTrue();
        WizardChain.NamesAStepInItsQuery("http://bank/payments/transfer?step=later").Should().BeFalse(
            "a step is a number; a word there is a route name");
    }

    [Fact]
    public void Going_back_to_an_earlier_step_and_coming_forward_is_a_test_of_its_own()
    {
        // The question both labs actually plant, and the forward walk cannot ask it. The
        // banking wizard's handler is `if (step === 1) state.amount = null;` — the amount
        // goes the moment the customer returns to step one, the payee survives, and they
        // reach the confirmation screen with an empty field and no warning. Verified by hand
        // against the live lab: driving forwards, step two revisited shows value="250.00";
        // after going back to step one it shows value="". So driving forwards alone passes
        // and says nothing, which is exactly what the first build of this did.
        var wizard = TransferWizard();
        var confirm = Step("confirm", null, Field("note", "text", true));

        var design = DesignWithChain(confirm, new[] { wizard[0], wizard[1] });

        var back = design.Tests.Should().ContainSingle(test => test.Key.Contains("back-to-step:1")).Subject;
        back.Category.Should().Be(TestCategory.MultiStep);

        // It reaches the end of the flow first, then goes back to step one's own address.
        var navigations = back.Steps.Where(step => step.Action == BrowserActionType.Navigate).ToList();
        navigations.Should().HaveCountGreaterThanOrEqualTo(2);
        navigations.Last().Url.Should().Be("http://bank/payments/transfer",
            "going back means opening the earlier step's own address, which is what its Back link does");

        // And then asks about the step *after* the one it went back to, so a value lost
        // between them is what shows up.
        back.Steps.Last().Action.Should().Be(BrowserActionType.AssertStepCarriesAnswers);
        back.Steps.Last().Value.Should().Contain("QANXT-",
            "step two's amount is the value the banking wizard drops, and it is asked about "
            + "by a marker so that finding it proves this test put it there");
    }

    [Fact]
    public void A_two_step_flow_has_nothing_to_go_back_to_and_says_nothing_about_it()
    {
        // The test needs an earlier step that has a step after it, so that the assertion is
        // about a later screen rather than the one just re-filled. A chain of one offers no
        // such pair, and inventing a question there would be a test of nothing.
        // The earlier step needs a free-text field of its own, or there is no marker to ask
        // about and the forward question is correctly skipped too — which is a different
        // rule, asserted on its own below.
        var first = new WizardStep(One, "http://bank/payments/transfer", "Who are you paying?",
            Flow("payee", "http://bank/payments/transfer?step=2",
                Field("payeeId", "select", true), Field("yourReference", "text", true)));
        var amount = Step("amount", null, Field("amount", "text", true));

        var design = DesignWithChain(amount, new[] { first });

        design.Tests.Should().NotContain(test => test.Key.Contains("back-to-step"));
        design.Tests.Should().Contain(test => test.Key.Contains("carries-answers"),
            "the forward question still applies");
    }

    [Fact]
    public void The_values_asked_about_are_markers_the_application_cannot_already_be_showing()
    {
        // The false pass this exists to stop, found in run 21 rather than in review. The
        // ordinary synthesiser's value for a plain text field is "QA NXT test", and every
        // page of the banking lab carries a footer reading "Synthetic application. Part of
        // the QA NXT test lab." So the value the oracle looked for was a substring of
        // boilerplate on every screen, and both wizard tests passed unconditionally.
        //
        // The saved-record read-back had already solved this, one file away, and its comment
        // says why: a marker of QANXT- and eight hex characters of the form and field, so a
        // value found on the page was put there by this test and not already showing.
        var wizard = TransferWizard();
        var confirm = Step("confirm", null, Field("note", "text", true));

        var design = DesignWithChain(confirm, new[] { wizard[0], wizard[1] });

        foreach (var test in design.Tests.Where(t => t.Key.Contains("carries-answers") || t.Key.Contains("back-to-step")))
        {
            var asked = test.Steps.Last().Value ?? string.Empty;
            asked.Should().Contain("QANXT-", $"({test.Key})");
            asked.Should().NotContain("QA NXT test",
                $"the synthesiser's generic text value is a substring of this lab's own footer ({test.Key})");
        }
    }

    [Fact]
    public void A_flow_of_choices_alone_is_asked_nothing_and_says_so()
    {
        // A select holds one of its real options, a number comes back rounded, a date
        // reformatted. None of them is a value that can be matched as it went in, so a flow
        // built only of those carries nothing to recognise and no question is asked about
        // it. Asserting on a generic value instead is exactly how run 21 passed falsely.
        var chooseOnly = new WizardStep(One, "http://bank/pick?step=1", "Pick one",
            Flow("pick", "http://bank/pick?step=2", Field("choice", "select", true)));
        var second = Step("second", null, Field("another", "select", true));

        var design = DesignWithChain(second, new[] { chooseOnly });

        design.Tests.Should().NotContain(test => test.Key.Contains("carries-answers"));
        design.Gaps.Should().Contain(gap =>
            gap.Category == TestCategory.MultiStep
            && gap.Missing.Contains("what this wizard keeps between its steps")
            && gap.Reason.Contains("distinctive enough"));
    }
}
