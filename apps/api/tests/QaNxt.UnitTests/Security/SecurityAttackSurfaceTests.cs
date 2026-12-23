using QaNxt.Application.Security;
using QaNxt.Domain.Enums;
using FluentAssertions;
using Xunit;

namespace QaNxt.UnitTests.Security;

using PageInput = SecurityAttackSurfaceBuilder.PageInput;
using ElementInput = SecurityAttackSurfaceBuilder.ElementInput;
using EndpointInput = SecurityAttackSurfaceBuilder.EndpointInput;
using FormInput = SecurityAttackSurfaceBuilder.FormInput;
using StateChangingLinkInput = SecurityAttackSurfaceBuilder.StateChangingLinkInput;

/// <summary>The rules that decide where a security check gets pointed.
///
/// These are worth pinning because the failure is quiet in both directions: a rule that fires
/// too narrowly leaves a real surface untested and nothing says so, and one that fires on
/// everything produces a surface nobody reads.</summary>
public class SecurityAttackSurfaceTests
{
    private static readonly DateTimeOffset Seen = new(2026, 9, 24, 0, 0, 0, TimeSpan.Zero);

    private static PageInput Page(
        string route = "/dashboard", PageKind kind = PageKind.Dashboard,
        bool authenticated = true, params ElementInput[] elements)
        => new(Guid.NewGuid(), route, $"https://app.test{route}", kind, authenticated, Seen, elements,
               $"https://app.test{route}");

    private static PageInput ParameterisedPage(string route, string url)
        => new(Guid.NewGuid(), route, url.Replace("=1", "={v}"), PageKind.Detail, true, Seen,
               Array.Empty<ElementInput>(), url);

    /// <summary>
    /// A link discovery would not follow is still a thing to test.
    ///
    /// Discovery finds a link whose own words say it approves, deletes or cancels something,
    /// refuses to follow it — mapping an application must not alter it — and records a gap
    /// saying so. The gap was where it stopped: the address never reached the surface, so
    /// nothing probed it even where the owner had authorized destructive testing.
    ///
    /// Measured across this project's own labs, that one omission accounts for five planted
    /// defects on three applications: a claim a viewer may settle, a rejected declaration
    /// anyone may release, an evidence upload, a cancel hidden from a receptionist and
    /// permitted by the endpoint, and a permit approval that is a GET any role may issue.
    /// </summary>
    [Fact]
    public void A_link_whose_words_say_it_changes_something_is_on_the_surface()
    {
        var surface = Build(
            pages: new[] { Page("/list") },
            stateChangingLinks: new[]
            {
                new StateChangingLinkInput("https://app.test/approve.asp?id=1", Seen)
            });

        var item = surface.Items.Should()
            .ContainSingle(i => i.Identifier.Contains("/approve.asp")).Subject;
        item.HttpMethod.Should().Be("GET");
        item.ChangesState.Should().BeTrue();
        // The wording moved when the rule that recognises these addresses moved into the
        // endpoint builder, which is also what stopped the reason being stated twice. What
        // matters is that the item says why it is being probed, in terms a reader can
        // disagree with.
        item.Why.Should().Contain("changes something");
        item.Why.Should().Contain("which a GET should not");
    }

    /// <summary>
    /// What it is pointed at, and what it is deliberately not pointed at.
    ///
    /// The authorization checks an authenticated endpoint already implies are the point of
    /// putting it on the surface: who may issue this. `api.unsafe-method` reads as the right
    /// one and is not — it creates an object and then tries to DELETE it, so pointing it at
    /// an approve link would probe something else and report confidently about it.
    ///
    /// What this item actually needs is a check that issues the link and establishes by
    /// observation that state changed. That is `request.safe-verb-state-change`, and it now
    /// exists: it reads a witness page twice before touching anything, issues the link only
    /// if those two reads agree, and reports a finding only if the page differs afterwards.
    /// This asserted its absence while it was unbuilt; it asserts its presence now.
    /// </summary>
    [Fact]
    public void It_is_pointed_at_the_authorization_checks_and_not_at_a_delete_probe()
    {
        var surface = Build(
            pages: new[] { Page("/list") },
            stateChangingLinks: new[]
            {
                new StateChangingLinkInput("https://app.test/approve.asp?id=1", Seen)
            });

        var item = surface.Items.Single(i => i.Identifier.Contains("/approve.asp"));

        item.RelevantChecks.Should().Contain(SecurityChecks.VerticalEscalation);
        item.RelevantChecks.Should().Contain(SecurityChecks.StateChangeBySafeVerb);
        // Still not this one. It creates an object and then tries to DELETE it, so pointing
        // it at an approve link would probe something else and report confidently about it.
        item.RelevantChecks.Should().NotContain(SecurityChecks.UnsafeMethod);
    }

    [Fact]
    public void A_link_already_covered_by_an_observed_endpoint_is_not_added_twice()
    {
        // An endpoint seen in flight carries a method, a sample payload and a content type,
        // which is strictly more to work with than a URL read off an anchor.
        var surface = Build(
            pages: new[] { Page("/list") },
            endpoints: new[]
            {
                new EndpointInput(Guid.NewGuid(), "GET", "https://app.test/approve.asp",
                    "https://app.test/approve.asp?id=1", true, null, null, Seen)
            },
            stateChangingLinks: new[]
            {
                new StateChangingLinkInput("https://app.test/approve.asp?id=1", Seen)
            });

        surface.Items.Count(i => i.Identifier.Contains("/approve.asp")).Should().Be(1);
    }

    [Fact]
    public void A_link_that_is_not_an_address_is_left_out_rather_than_guessed_at()
    {
        var surface = Build(
            pages: new[] { Page("/list") },
            stateChangingLinks: new[]
            {
                new StateChangingLinkInput("javascript:cancel()", Seen),
                new StateChangingLinkInput("", Seen),
                new StateChangingLinkInput("mailto:ops@app.test", Seen)
            });

        surface.Items.Should().OnlyContain(i => i.Identifier.Contains("/list"));
    }

    /// <summary>
    /// A page reached by a query parameter is only served at the address that carries it. The
    /// route alone asked for a URL the application does not serve: on a permit register
    /// `/view.asp` answers "no such permit", so the header checks measured that 404 and the
    /// personal-data check read a page holding nothing.
    /// </summary>
    [Fact]
    public void A_page_reached_by_a_query_parameter_is_targeted_at_an_address_that_serves_it()
    {
        var surface = Build(pages: new[] {
            ParameterisedPage("/view.asp", "https://app.test/view.asp?id=1") });

        surface.Items.Should().ContainSingle().Which.Identifier
            .Should().Be("https://app.test/view.asp?id=1");
    }

    [Fact]
    public void An_ordinary_page_is_still_named_by_its_route()
    {
        Build(pages: new[] { Page("/dashboard") }).Items.Should().ContainSingle()
            .Which.Identifier.Should().Be("/dashboard");
    }

    [Fact]
    public void A_parameterised_page_whose_address_was_not_recorded_falls_back_to_its_route()
    {
        var page = new PageInput(Guid.NewGuid(), "/view.asp", "https://app.test/view.asp?id={v}",
            PageKind.Detail, true, Seen, Array.Empty<ElementInput>(), null);

        Build(pages: new[] { page }).Items.Should().ContainSingle()
            .Which.Identifier.Should().Be("/view.asp");
    }

    // -----------------------------------------------------------------------
    // A safe verb that changes state
    // -----------------------------------------------------------------------

    /// <summary>A GET whose address says it does something gets the check that can establish
    /// whether it does. The name only selects what to probe; the check's own finding comes
    /// from reading a witness page before and after.</summary>
    [Theory]
    [InlineData("/approve.asp")]
    [InlineData("/revoke.asp")]
    [InlineData("/shipments/{id}/cancel")]
    [InlineData("/orders/{id}/refund")]
    [InlineData("/users/{id}/deactivate")]
    [InlineData("/cancel-order")]
    [InlineData("/admin/purge")]
    // Discovery stores absolute addresses, which is the form this actually sees.
    [InlineData("http://127.0.0.1:4700/approve.asp")]
    [InlineData("http://127.0.0.1:4700/revoke.asp")]
    [InlineData("https://app.test/shipments/shp-0008/cancel")]
    public void A_get_whose_address_says_it_acts_is_probed_for_changing_state(string template)
    {
        Build(endpoints: new[] { Endpoint("GET", template) })
            .Items.Should().ContainSingle()
            .Which.RelevantChecks.Should().Contain(SecurityChecks.StateChangeBySafeVerb);
    }

    /// <summary>Recognising the address by its name has to reach the same conclusions as
    /// having it reported as a state-changing link, because both say the same thing about it.
    ///
    /// Two things were withdrawn on the reported-link path and not on this one: the repeated
    /// rate-limit probe, which against an approve link is fifteen real approvals, and the flag
    /// the worker reads to floor the risk of every probe against the address. Derived from the
    /// verb alone that flag is false here — it is a GET — which is the wrong answer for an
    /// address whose own words say otherwise.</summary>
    [Theory]
    [InlineData("/approve.asp")]
    [InlineData("/shipments/{id}/cancel")]
    [InlineData("http://127.0.0.1:4700/revoke.asp?id=3")]
    public void Recognising_the_address_by_name_reaches_the_same_conclusions(string template)
    {
        var item = Build(endpoints: new[] { Endpoint("GET", template) })
            .Items.Should().ContainSingle().Subject;

        item.RelevantChecks.Should().Contain(SecurityChecks.StateChangeBySafeVerb);
        item.RelevantChecks.Should().NotContain(SecurityChecks.RateLimit,
            "fifteen requests against an approve link is fifteen approvals");
        item.ChangesState.Should().BeTrue(
            "the worker floors the risk of every probe against the address from this flag");
    }

    /// <summary>Nouns name a list; verbs name an action. A surface that probed every address
    /// containing the letters of a verb would report on half the application.</summary>
    [Theory]
    [InlineData("/approvals")]          // lists them
    [InlineData("/api/senders")]        // "send" inside a longer word
    [InlineData("/cancellations")]
    [InlineData("/archived")]
    [InlineData("/completeness-report")]
    public void A_get_that_only_reads_is_not_probed_for_changing_state(string template)
    {
        Build(endpoints: new[] { Endpoint("GET", template) })
            .Items.Should().ContainSingle()
            .Which.RelevantChecks.Should().NotContain(SecurityChecks.StateChangeBySafeVerb);
    }

    /// <summary>A POST that cancels something is not this finding. The whole claim is that a
    /// verb the specification calls safe is doing the work, and a POST is not one.</summary>
    [Fact]
    public void An_unsafe_verb_that_changes_state_is_not_this_finding()
    {
        Build(endpoints: new[] { Endpoint("POST", "/shipments/{id}/cancel") })
            .Items.Should().ContainSingle()
            .Which.RelevantChecks.Should().NotContain(SecurityChecks.StateChangeBySafeVerb);
    }

    /// <summary>The query is not consulted. Otherwise a caller who put `?action=delete` on a
    /// read endpoint would decide what the scan probes.</summary>
    [Fact]
    public void A_verb_in_the_query_does_not_select_an_endpoint_for_probing()
    {
        Build(endpoints: new[] { Endpoint("GET", "/report?action=approve") })
            .Items.Should().ContainSingle()
            .Which.RelevantChecks.Should().NotContain(SecurityChecks.StateChangeBySafeVerb);
    }

    /// <summary>The page the address was seen on travels with the item, because the check
    /// cannot observe a change without something to read.</summary>
    [Fact]
    public void The_page_an_endpoint_was_seen_from_travels_with_it()
    {
        var endpoint = Endpoint("GET", "/approve.asp") with { WitnessUrl = "https://app.test/view.asp?id=5" };

        Build(endpoints: new[] { endpoint })
            .Items.Should().ContainSingle()
            .Which.WitnessIdentifier.Should().Be("https://app.test/view.asp?id=5");
    }

    /// <summary>The identifier is a template; issuing a request needs the address discovery
    /// actually saw.
    ///
    /// Measured, not assumed: permits-legacy identifies a permit in the query string, the
    /// template drops it, and the probe reached /approve.asp with no id. The application
    /// answered 404, the witness page did not move, and the check correctly reported that it
    /// had seen no state change — of an address that was never the one under test. The same
    /// stripping had `api.rate-limit` sending its fifteen requests at a missing page.</summary>
    [Fact]
    public void An_address_discovery_saw_travels_with_the_item()
    {
        var endpoint = Endpoint("GET", "/approve.asp", sampleUrl: "https://app.test/approve.asp?id=1");

        var item = Build(endpoints: new[] { endpoint }).Items.Should().ContainSingle().Subject;
        item.Identifier.Should().Be("/approve.asp", "the template is what groups and dedupes");
        item.SampleIdentifier.Should().Be("https://app.test/approve.asp?id=1",
            "and the sample is what a probe can actually issue");
    }

    /// <summary>A state-changing link discovery reported is marked on the item already there,
    /// not added beside it.
    ///
    /// Discovery records these addresses as endpoints whether or not the crawl followed them,
    /// so by the time the links are applied the address is normally already an
    /// ordinary-looking GET. Skipping it left the one fact the surface was missing attached
    /// to nothing — the same mistake as keying the surface off the crawl's refusal, which
    /// made the measurement read the same with state-changing interaction on and off.</summary>
    [Fact]
    public void A_link_already_on_the_surface_is_marked_rather_than_duplicated()
    {
        var surface = Build(
            endpoints: new[] { Endpoint("GET", "https://app.test/approve.asp") },
            stateChangingLinks: new[] { new StateChangingLinkInput("https://app.test/approve.asp", Seen) });

        var item = surface.Items.Should().ContainSingle(
            i => i.Identifier.Contains("approve.asp")).Subject;
        item.ChangesState.Should().BeTrue();
        item.RelevantChecks.Should().Contain(SecurityChecks.StateChangeBySafeVerb);
        item.Why.Should().Contain("changes something");
    }

    /// <summary>The repeated probe is withdrawn from an address that changes state.
    ///
    /// `api.rate-limit` sends fifteen requests to establish that no threshold exists below
    /// that number. Against a read that is a fair probe. Against an approve link it is fifteen
    /// real approvals, and the product will not perform an action fifteen times to find out
    /// whether it is throttled.
    ///
    /// This was live and harmless only by accident: the check was being pointed at the address
    /// with its query stripped, so it sent fifteen requests to a page that does not exist and
    /// reported "never rate limited" about it. Giving every check the working address is what
    /// would have turned a meaningless finding into a destructive one.</summary>
    [Fact]
    public void A_repeated_probe_is_not_pointed_at_an_address_that_changes_state()
    {
        var surface = Build(
            endpoints: new[] { Endpoint("GET", "https://app.test/approve.asp?id=1") },
            stateChangingLinks: new[] { new StateChangingLinkInput("https://app.test/approve.asp", Seen) });

        var item = surface.Items.Single(i => i.Identifier.Contains("approve.asp"));
        item.ChangesState.Should().BeTrue();
        item.RelevantChecks.Should().NotContain(SecurityChecks.RateLimit);
        item.RelevantChecks.Should().Contain(SecurityChecks.StateChangeBySafeVerb,
            "the check that acts once, and only after establishing a witness, still applies");
    }

    /// <summary>A read with query parameters keeps it, so the withdrawal above is about the
    /// address changing state and not about query parameters.</summary>
    [Fact]
    public void A_read_with_query_parameters_still_gets_the_repeated_probe()
    {
        Build(endpoints: new[] { Endpoint("GET", "https://app.test/search?term=x") })
            .Items.Should().ContainSingle()
            .Which.RelevantChecks.Should().Contain(SecurityChecks.RateLimit);
    }

    /// <summary>And the reason is said once, however many ways the address arrived.</summary>
    [Fact]
    public void The_reason_a_link_is_probed_is_not_repeated()
    {
        var surface = Build(
            endpoints: new[] { Endpoint("GET", "https://app.test/cancel") },
            stateChangingLinks: new[] { new StateChangingLinkInput("https://app.test/cancel", Seen) });

        var why = surface.Items.Single(i => i.Identifier.Contains("cancel")).Why;
        var occurrences = why.Split("changes something").Length - 1;
        occurrences.Should().Be(1, "the item is marked once, not once per source");
    }

    private static EndpointInput Endpoint(
        string method = "GET", string template = "/api/accounts",
        string? sampleUrl = null, bool authenticated = true,
        string? contentType = null, string? body = null)
        => new(Guid.NewGuid(), method, template, sampleUrl ?? $"https://app.test{template}",
               authenticated, contentType, body, Seen);

    private static FormInput Form(
        string method = "post", string? action = "/api/appointments",
        string route = "/schedule", string pageUrl = "https://app.test/schedule",
        bool csrf = false, bool authenticated = true, string? modelJson = null)
        => new(Guid.NewGuid(), route, action, method, pageUrl, csrf, authenticated, Seen, modelJson);

    /// <summary>A form model as discovery records one, so the declared endpoint can be given a
    /// body. The write checks establish nothing against a request the endpoint refuses.</summary>
    private static string FormModel(string tokenField = "_csrf")
        => """
           {
             "key": "f1", "name": "adjust", "method": "post",
             "action": "/warehouse/stock/s-1/adjust",
             "hiddenFieldNames": ["TOKEN"],
             "fields": [
               { "key": "delta", "name": "delta", "controlType": "number", "required": true },
               { "key": "reason", "name": "reason", "controlType": "select", "required": true,
                 "options": [ { "value": "", "label": "Choose" },
                              { "value": "Damage", "label": "Damage" } ] }
             ]
           }
           """.Replace("TOKEN", tokenField);

    /// <summary>
    /// A missing-authorization claim needs an address observed to need a session.
    ///
    /// `authz.missing` does not ask a question; it publishes "Protected data is served to an
    /// unauthenticated caller", a CWE-862 claim that the data is protected. It used to be
    /// assigned to every address observed answering *without* credentials, which is the
    /// evidence for the opposite conclusion.
    ///
    /// Measured on a university registry whose password-reset page is public by design: the
    /// page was reported as leaking protected data, twice — once as a page and once as the
    /// endpoint its own form declares. A tool that reports a public sign-up page as a
    /// critical is not used twice.
    ///
    /// Both halves are asserted, because removing the assignment without keeping the real
    /// one would turn a false positive into a miss. Before this pair, 84 tests passed with
    /// the assignment present and 84 passed with it deleted: the behaviour was held by
    /// nothing.
    /// </summary>
    [Fact]
    public void A_page_observed_without_a_session_is_not_asked_for_missing_authorization()
    {
        var surface = Build(pages: new[] { Page("/account/reset", PageKind.Form, authenticated: false) });

        surface.Items.Should().ContainSingle();
        surface.Items[0].RelevantChecks.Should().NotContain(SecurityChecks.MissingAuthorization,
            "the address was observed answering a caller with no credentials, so being public "
            + "is an observation rather than a finding");
    }

    [Fact]
    public void A_page_observed_to_need_a_session_is_still_asked_for_missing_authorization()
    {
        var surface = Build(pages: new[] { Page("/grades", PageKind.List, authenticated: true) });

        surface.Items.Should().ContainSingle();
        surface.Items[0].RelevantChecks.Should().Contain(SecurityChecks.MissingAuthorization,
            "an address that needs a session and answers an anonymous caller with data is "
            + "exactly what missing authorization is");
    }

    [Fact]
    public void An_endpoint_observed_without_credentials_is_not_asked_for_missing_authorization()
    {
        var surface = Build(endpoints: new[]
        {
            new EndpointInput(Guid.NewGuid(), "GET", "https://app.test/api/public/rates",
                "https://app.test/api/public/rates", false, null, null, Seen)
        });

        surface.Items.Should().ContainSingle();
        surface.Items[0].RelevantChecks.Should().NotContain(SecurityChecks.MissingAuthorization);
    }

    [Fact]
    public void An_endpoint_observed_to_need_a_session_is_still_asked_for_missing_authorization()
    {
        var surface = Build(endpoints: new[]
        {
            new EndpointInput(Guid.NewGuid(), "GET", "https://app.test/api/students",
                "https://app.test/api/students", true, null, null, Seen)
        });

        surface.Items.Should().ContainSingle();
        surface.Items[0].RelevantChecks.Should().Contain(SecurityChecks.MissingAuthorization);
    }

    /// <summary>
    /// And the reason is recorded, so a reader can see why the check was not offered.
    ///
    /// Silence about an omission is how the earlier version of this survived: the surface
    /// said nothing about why an address got the checks it got.
    /// </summary>
    [Fact]
    public void The_surface_says_why_a_public_address_is_not_asked()
    {
        var surface = Build(pages: new[] { Page("/account/reset", PageKind.Form, authenticated: false) });

        surface.Items[0].Why
            .Should().Contain("being public is an observation rather than a finding");
    }

    /// <summary>
    /// An authenticated page whose address names one record is the BOLA shape, in HTML.
    ///
    /// The endpoint branch says it in as many words — "an authenticated endpoint that takes an
    /// object id is the BOLA shape, and BOLA is the highest-priority capability in the brief" —
    /// and nothing in that sentence is about JSON. It was asked only of observed API calls, so
    /// an application serving its records as pages got no object-level authorization testing at
    /// all. The same one-function-away shape as the error-disclosure check beside it, which was
    /// fixed for this reason on a university registry.
    ///
    /// Measured on a retail banking target: five identities with declared resources, four
    /// authenticated account pages each carrying an account id, a planted defect serving any
    /// customer's account to any signed-in customer, and authz.bola not in the configured set.
    /// </summary>
    [Fact]
    public void An_authenticated_record_page_is_asked_the_object_level_authorization_question()
    {
        var surface = Build(pages: new[] { Page("/accounts/acc-1001", PageKind.Detail) });

        surface.Items.Should().ContainSingle(item => item.Identifier == "/accounts/acc-1001")
            .Which.RelevantChecks.Should().Contain(SecurityChecks.Bola);
    }

    [Fact]
    public void A_public_record_page_is_not_asked_it()
    {
        // BOLA compares what one signed-in identity may see against another. An address that
        // answers a caller with no session at all is a different question, and authz.missing
        // is the one that asks it.
        // The same address as the test above, public. The first version of this test used
        // /statements/stm-1001-11, which is not recognised as an identifier at all — three
        // letters, two separators — so the branch was never entered and the assertion passed
        // without exercising anything. Marking the page check unconditional left it green.
        var surface = Build(pages: new[]
        {
            Page("/accounts/acc-1001", PageKind.Detail, authenticated: false)
        });

        var item = surface.Items.Should()
            .ContainSingle(i => i.Identifier == "/accounts/acc-1001").Subject;

        // The branch really was entered, or this test is testing nothing.
        item.RelevantChecks.Should().Contain(SecurityChecks.ErrorDisclosure);
        item.RelevantChecks.Should().NotContain(SecurityChecks.Bola);
    }

    [Fact]
    public void A_page_whose_address_names_no_record_is_not_asked_it()
    {
        var surface = Build(pages: new[] { Page("/payees", PageKind.List) });

        surface.Items.Should().ContainSingle(item => item.Identifier == "/payees")
            .Which.RelevantChecks.Should().NotContain(SecurityChecks.Bola);
    }

    // -----------------------------------------------------------------------
    // A literal reference on an endpoint
    // -----------------------------------------------------------------------

    /// <summary>
    /// The bank's statement download is recorded literally, <c>/api/statements/stm-2001-11/download</c>,
    /// because the application linked to it and there was only ever one. The page branch learned
    /// that a literal reference is a reference (defect 124); the endpoint branch had not, so a
    /// download any customer could fetch by reference was offered the vertical question only.
    /// </summary>
    [Theory]
    [InlineData("https://bank.test/api/statements/stm-2001-11/download")]
    [InlineData("https://bank.test/api/accounts/acc-1001")]
    [InlineData("https://bank.test/api/invoices/4821/pdf")]
    public void An_authenticated_read_carrying_a_literal_reference_is_asked_the_object_question(string address)
    {
        var item = Build(endpoints: new[] { Endpoint(template: address) }).Items.Single();

        item.RelevantChecks.Should().Contain(SecurityChecks.Bola);
        item.RelevantChecks.Should().Contain(SecurityChecks.ErrorDisclosure);
        // And it keeps the question it had, so nothing that found a privileged route this way
        // stops finding it.
        item.RelevantChecks.Should().Contain(SecurityChecks.VerticalEscalation);
    }

    [Theory]
    [InlineData("https://bank.test/api/statements/latest")]
    [InlineData("https://bank.test/api/v1/settings")]
    public void An_authenticated_read_without_a_reference_is_not_asked_the_object_question(string address)
    {
        var item = Build(endpoints: new[] { Endpoint(template: address) }).Items.Single();

        item.RelevantChecks.Should().NotContain(SecurityChecks.Bola);
        item.RelevantChecks.Should().Contain(SecurityChecks.VerticalEscalation);
    }

    [Fact]
    public void A_literal_address_that_changes_something_is_not_requested_twice_to_compare()
    {
        // The comparison requests the address as two identities. A GET whose own words say it
        // cancels something is a cancellation sent twice.
        var item = Build(endpoints: new[] { Endpoint(template: "https://app.test/shipments/shp-0008/cancel") })
            .Items.Single();

        item.RelevantChecks.Should().NotContain(SecurityChecks.Bola);
    }

    [Fact]
    public void A_literal_reference_answered_without_a_session_is_not_asked_the_object_question()
    {
        var item = Build(endpoints: new[]
        {
            Endpoint(template: "https://bank.test/api/rates/rt-2026-11", authenticated: false)
        }).Items.Single();

        item.RelevantChecks.Should().NotContain(SecurityChecks.Bola);
    }

    private static SecurityAttackSurface Build(
        IEnumerable<PageInput>? pages = null, IEnumerable<EndpointInput>? endpoints = null,
        IEnumerable<FormInput>? forms = null, SecurityAttackSurfaceBuilder.SignInInput? signIn = null,
        IEnumerable<StateChangingLinkInput>? stateChangingLinks = null)
        => SecurityAttackSurfaceBuilder.Build(
            Guid.NewGuid(),
            (pages ?? Array.Empty<PageInput>()).ToList(),
            (endpoints ?? Array.Empty<EndpointInput>()).ToList(),
            (forms ?? Array.Empty<FormInput>()).ToList(),
            signIn,
            (stateChangingLinks ?? Array.Empty<StateChangingLinkInput>()).ToList());

    // -----------------------------------------------------------------------
    // Which addresses are authentication
    // -----------------------------------------------------------------------

    /// <summary>
    /// Measured on a customer's identity application: an admin endpoint serving session
    /// images, `/getsessionimages/{guid}`, was given the lockout, enumeration and reset
    /// checks because "session" appears inside a word in its path, and so was every address
    /// carrying `?include_session_id=`. The scan then reported nineteen checks it could not
    /// run against endpoints that have nothing to do with signing in. The rule now reads
    /// whole path words, never the query.
    /// </summary>
    [Theory]
    [InlineData("/api/v1/admin/getsessionimages/{guid}")]
    [InlineData("/api/v1/admin/getuserreports?include_session_id=true")]
    [InlineData("/api/reports/authors")]
    [InlineData("/api/auth/logout")]
    [InlineData("/account/sign-out")]
    public void An_address_that_only_mentions_signing_in_gets_no_authentication_checks(string template)
    {
        Build(endpoints: new[] { Endpoint("GET", template) })
            .Items.Should().ContainSingle()
            .Which.RelevantChecks.Should().NotContain(SecurityChecks.AccountLockout)
            .And.NotContain(SecurityChecks.UserEnumeration);
    }

    [Theory]
    [InlineData("/login")]
    [InlineData("/api/auth/login")]
    [InlineData("/api/session")]
    [InlineData("/forgotPassword")]
    [InlineData("/password-reset.aspx")]
    [InlineData("/oauth/token")]
    public void An_address_that_is_authentication_still_gets_the_checks(string template)
    {
        Build(endpoints: new[] { Endpoint("POST", template) })
            .Items.Should().ContainSingle()
            .Which.RelevantChecks.Should().Contain(SecurityChecks.AccountLockout)
            .And.Contain(SecurityChecks.UserEnumeration);
    }

    /// <summary>A sign-in configured as the address of a page discovery already mapped is
    /// that page. Adding it again listed every authentication check twice in the report.</summary>
    [Fact]
    public void A_sign_in_that_is_a_mapped_page_is_not_added_a_second_time()
    {
        var surface = Build(
            pages: new[] { Page("/login", PageKind.Login, authenticated: false) },
            signIn: SignIn("https://app.test/login"));

        surface.Items.Should().ContainSingle()
            .Which.RelevantChecks.Should().Contain(SecurityChecks.AccountLockout);
    }

    /// <summary>The paired case: a sign-in no page carries is still added, which is what
    /// the configured sign-in exists for.</summary>
    [Fact]
    public void A_sign_in_at_an_address_no_page_has_is_still_added()
    {
        var surface = Build(
            pages: new[] { Page("/login", PageKind.Login, authenticated: false) },
            signIn: SignIn("https://app.test/api/auth/token"));

        surface.Items.Should().HaveCount(2);
    }

    private static SecurityAttackSurfaceBuilder.SignInInput SignIn(string endpoint)
        => new(endpoint, Seen);

    /// <summary>
    /// The one endpoint a crawl structurally cannot find.
    ///
    /// The authenticator signs in before the crawl starts, so the sign-in is never an
    /// observed request; and an application whose sign-in is a JSON endpoint rather than a
    /// page has no login page to classify either. Measured on an order API: the endpoint
    /// issuing its tokens was on no surface, so user enumeration, lockout and session
    /// lifetime were all unimplied — against the most attacked address in any application.
    /// </summary>
    [Fact]
    public void The_configured_sign_in_is_on_the_surface_even_though_no_crawl_sees_it()
    {
        var surface = Build(
            pages: new[] { Page("/", PageKind.Detail) },
            signIn: SignIn("http://api.test/api/auth/token"));

        surface.Items.Should().Contain(item => item.Identifier.Contains("/api/auth/token"));
        surface.ChecksImplied.Should().Contain(SecurityChecks.AccountLockout)
            .And.Contain(SecurityChecks.UserEnumeration);
    }

    /// <summary>A sign-in is a write, so the checks about writes apply to it too.</summary>
    [Fact]
    public void The_sign_in_is_treated_as_a_write()
    {
        var surface = Build(signIn: SignIn("http://api.test/api/auth/token"));

        surface.ChecksImplied.Should().Contain(SecurityChecks.CsrfToken)
            .And.Contain(SecurityChecks.OriginValidation);
    }

    /// <summary>Signing in is what a caller does before they have a session, so it must not
    /// read as an authenticated endpoint — which would imply the object-authorization shape
    /// on an endpoint that owns no objects.</summary>
    [Fact]
    public void The_sign_in_is_not_treated_as_an_authenticated_endpoint()
    {
        var surface = Build(signIn: SignIn("http://api.test/api/auth/token"));

        surface.ChecksImplied.Should().NotContain(SecurityChecks.Bola);
    }

    [Fact]
    public void A_sign_in_discovery_already_found_is_not_added_twice()
    {
        var surface = Build(
            endpoints: new[] { Endpoint("POST", "http://api.test/api/auth/token") },
            signIn: SignIn("http://api.test/api/auth/token"));

        surface.Items.Count(item => item.Identifier.Contains("/api/auth/token")).Should().Be(1);
        surface.EndpointsInGraph.Should().Be(1);
    }

    [Fact]
    public void A_sign_in_that_is_not_an_address_is_left_out_rather_than_guessed_at()
    {
        Build(signIn: SignIn("/api/auth/token")).Items.Should().BeEmpty(
            "the service resolves a relative value against the base URL before this; anything "
            + "still not absolute here is not an address");
        Build(signIn: SignIn("javascript:void(0)")).Items.Should().BeEmpty();
    }

    /// <summary>
    /// Discovery never submits a form, so the only requests it observes against an API are
    /// the reads. Every endpoint was therefore a GET, every GET is non-mutating, and every
    /// check needing a write endpoint was skipped for the endpoints that write: CSRF, origin
    /// validation, read-only enforcement, mass assignment, stored XSS. A scan of a clinical
    /// scheduler ran read-only enforcement against its sign-in endpoint and nothing else.
    /// </summary>
    [Fact]
    public void A_form_that_declares_a_post_puts_its_endpoint_on_the_surface()
    {
        var surface = Build(forms: new[] { Form(method: "post", action: "/api/appointments") });

        var item = surface.Items.Should().ContainSingle().Subject;
        item.Identifier.Should().Contain("/api/appointments");
        item.RelevantChecks.Should().Contain(new[]
        {
            SecurityChecks.CsrfToken, SecurityChecks.OriginValidation,
            SecurityChecks.ReadOnlyWrite, SecurityChecks.MassAssignment
        });
    }

    [Fact]
    public void A_get_form_declares_no_write_and_adds_nothing()
    {
        // Its page is already surface, and a GET form reads.
        Build(forms: new[] { Form(method: "get", action: "/search") }).Items.Should().BeEmpty();
    }

    [Fact]
    public void A_form_with_no_action_submits_to_its_own_page()
    {
        var surface = Build(forms: new[] {
            Form(method: "post", action: null, pageUrl: "https://app.test/new.asp") });

        surface.Items.Should().ContainSingle().Which.Identifier.Should().Contain("/new.asp");
    }

    /// <summary>
    /// An endpoint seen in flight carries a sample payload and a content type, which is
    /// strictly more to work with than a declaration, so the declaration does not displace
    /// it or sit beside it as a duplicate.
    /// </summary>
    [Fact]
    public void A_declared_endpoint_an_observed_one_already_covers_is_not_added_twice()
    {
        var surface = Build(
            endpoints: new[] { Endpoint("POST", "https://app.test/api/appointments") },
            forms: new[] { Form(method: "post", action: "https://app.test/api/appointments") });

        surface.Items.Should().ContainSingle();
        surface.EndpointsInGraph.Should().Be(1);
    }

    [Fact]
    public void Two_forms_posting_to_the_same_endpoint_are_one_item()
    {
        var surface = Build(forms: new[]
        {
            Form(method: "post", action: "/api/appointments", route: "/schedule"),
            Form(method: "post", action: "/api/appointments", route: "/schedule/new")
        });

        surface.Items.Should().ContainSingle();
    }

    [Fact]
    public void An_authenticated_endpoint_taking_an_object_identifier_implies_BOLA()
    {
        // The highest-priority capability in the brief, and the shape it actually has.
        var surface = Build(endpoints: new[] { Endpoint(template: "/api/accounts/{id}") });

        surface.Items.Single().RelevantChecks.Should().Contain(SecurityChecks.Bola);
        surface.Items.Single().CarriesObjectIdentifier.Should().BeTrue();
    }

    [Fact]
    public void An_authenticated_collection_implies_vertical_escalation_rather_than_BOLA()
    {
        // A collection has no identifier to swap, so BOLA does not apply to it. Reporting it
        // would be the false positive the lab's safe endpoints exist to catch.
        var checks = Build(endpoints: new[] { Endpoint(template: "/api/accounts") })
            .Items.Single().RelevantChecks;

        checks.Should().Contain(SecurityChecks.VerticalEscalation);
        checks.Should().NotContain(SecurityChecks.Bola);
    }

    [Fact]
    public void A_state_changing_endpoint_implies_CSRF_and_origin_validation()
    {
        var checks = Build(endpoints: new[] { Endpoint("POST", "/api/transfers") })
            .Items.Single().RelevantChecks;

        checks.Should().Contain(new[]
        {
            SecurityChecks.CsrfToken, SecurityChecks.OriginValidation, SecurityChecks.ReadOnlyWrite
        });
    }

    [Fact]
    public void A_GET_does_not_imply_CSRF()
    {
        Build(endpoints: new[] { Endpoint() }).Items.Single()
            .RelevantChecks.Should().NotContain(SecurityChecks.CsrfToken);
    }

    [Fact]
    public void A_DELETE_implies_the_unsafe_method_check()
        => Build(endpoints: new[] { Endpoint("DELETE", "/api/notes/{id}") })
            .Items.Single().RelevantChecks.Should().Contain(SecurityChecks.UnsafeMethod);

    [Fact]
    public void Query_parameters_imply_the_injection_family()
    {
        var checks = Build(endpoints: new[]
        {
            Endpoint(template: "/api/products", sampleUrl: "https://app.test/api/products?name=widget")
        }).Items.Single().RelevantChecks;

        checks.Should().Contain(new[]
        {
            SecurityChecks.ReflectedXss, SecurityChecks.SqlInjection,
            SecurityChecks.CommandInjection, SecurityChecks.TemplateInjection,
            SecurityChecks.LdapXpathInjection
        });
    }

    [Theory]
    [InlineData("file")]
    [InlineData("Template")]
    [InlineData("download")]
    public void A_parameter_naming_a_file_implies_path_traversal(string name)
        => Build(endpoints: new[]
        {
            Endpoint(template: "/api/documents", sampleUrl: $"https://app.test/api/documents?{name}=terms.pdf")
        }).Items.Single().RelevantChecks.Should().Contain(SecurityChecks.PathTraversal);

    [Fact]
    public void A_page_whose_query_names_a_file_is_offered_path_traversal()
    {
        var page = new PageInput(Guid.NewGuid(), "/docs/view", "https://app.test/docs/view?file={v}",
            PageKind.Detail, true, Seen, Array.Empty<ElementInput>(), "https://app.test/docs/view?file=terms.txt");
        Build(pages: new[] { page }).Items.Single().RelevantChecks
            .Should().Contain(SecurityChecks.PathTraversal);
    }

    [Fact]
    public void A_page_whose_query_is_an_identifier_is_not_offered_path_traversal()
        => Build(pages: new[] { ParameterisedPage("/view.asp", "https://app.test/view.asp?id=1") })
            .Items.Single().RelevantChecks.Should().NotContain(SecurityChecks.PathTraversal);

    [Theory]
    [InlineData("PATCH")]
    [InlineData("PUT")]
    public void A_literal_address_that_edits_its_record_is_asked_the_object_level_question(string method)
        => Build(endpoints: new[]
        {
            Endpoint(method, "/api/students/stu-1001", sampleUrl: "https://app.test/api/students/stu-1001")
        }).Items.Single().RelevantChecks.Should().Contain(SecurityChecks.Bola);

    [Fact]
    public void A_literal_address_posted_to_is_not_asked_the_object_level_question()
        => Build(endpoints: new[]
        {
            Endpoint("POST", "/api/students/stu-1001/notes", sampleUrl: "https://app.test/api/students/stu-1001/notes")
        }).Items.Single().RelevantChecks.Should().NotContain(SecurityChecks.Bola);

    [Fact]
    public void A_search_parameter_does_not_imply_path_traversal()
        => Build(endpoints: new[]
        {
            Endpoint(template: "/api/products", sampleUrl: "https://app.test/api/products?name=widget")
        }).Items.Single().RelevantChecks.Should().NotContain(SecurityChecks.PathTraversal);

    [Fact]
    public void An_endpoint_with_no_parameters_does_not_imply_injection()
        => Build(endpoints: new[] { Endpoint() }).Items.Single()
            .RelevantChecks.Should().NotContain(SecurityChecks.SqlInjection);

    [Theory]
    [InlineData("next")]
    [InlineData("returnUrl")]
    [InlineData("callback")]
    [InlineData("image")]
    public void A_parameter_naming_a_destination_implies_open_redirect_and_SSRF(string name)
    {
        var checks = Build(endpoints: new[]
        {
            Endpoint(template: "/redirect", sampleUrl: $"https://app.test/redirect?{name}=/home")
        }).Items.Single().RelevantChecks;

        checks.Should().Contain(new[] { SecurityChecks.OpenRedirect, SecurityChecks.HeaderInjection, SecurityChecks.Ssrf });
    }

    [Fact]
    public void An_ordinary_parameter_does_not_imply_SSRF()
        => Build(endpoints: new[]
            {
                Endpoint(template: "/api/search", sampleUrl: "https://app.test/api/search?q=hello")
            }).Items.Single().RelevantChecks.Should().NotContain(SecurityChecks.Ssrf);

    [Fact]
    public void A_multipart_endpoint_implies_the_upload_checks()
        => Build(endpoints: new[] { Endpoint("POST", "/api/upload", contentType: "multipart/form-data") })
            .Items.Single().RelevantChecks.Should().Contain(SecurityChecks.UploadRestrictions);

    [Fact]
    public void A_file_input_on_a_page_implies_the_upload_checks()
    {
        var page = Page("/profile", PageKind.Form, true,
            new ElementInput(ElementKind.FileInput, "avatar", "file", "Avatar"));

        Build(pages: new[] { page }).Items.Single()
            .RelevantChecks.Should().Contain(SecurityChecks.UploadRestrictions);
    }

    [Fact]
    public void A_body_binding_endpoint_implies_mass_assignment_and_input_validation()
    {
        var checks = Build(endpoints: new[]
        {
            Endpoint("PATCH", "/api/users/{id}", body: """{"displayName":"***"}""")
        }).Items.Single().RelevantChecks;

        checks.Should().Contain(new[] { SecurityChecks.MassAssignment, SecurityChecks.InputValidation });
    }

    [Fact]
    public void A_body_taking_endpoint_is_asked_whether_its_parser_expands_entities_and_a_read_is_not()
    {
        Build(endpoints: new[] { Endpoint("PATCH", "/api/users/{id}", body: """{"displayName":"***"}""") })
            .Items.Single().RelevantChecks.Should().Contain(SecurityChecks.XmlEntityExpansion);
        Build(endpoints: new[] { Endpoint("GET", "/api/users/{id}") })
            .Items.Single().RelevantChecks.Should().NotContain(SecurityChecks.XmlEntityExpansion);
    }

    [Fact]
    public void Body_field_names_are_read_and_values_are_not()
    {
        var item = Build(endpoints: new[]
        {
            Endpoint("POST", "/api/notes", body: """{"title":"a secret value","ownerId":"u-1"}""")
        }).Items.Single();

        item.Parameters.Should().Contain(new[] { "title", "ownerId" });
        // The captured sample is masked already; putting values in a second place would mean
        // masking correctly in two places, and one is enough.
        string.Join(' ', item.Parameters).Should().NotContain("a secret value");
    }

    [Fact]
    public void A_body_that_is_not_JSON_contributes_no_invented_parameters()
        => Build(endpoints: new[] { Endpoint("POST", "/api/notes", body: "not json at all") })
            .Items.Single().Parameters.Should().BeEmpty();

    [Theory]
    [InlineData("/api/session")]
    [InlineData("/login")]
    [InlineData("/api/password-reset")]
    public void An_authentication_surface_implies_the_authentication_family(string template)
    {
        var checks = Build(endpoints: new[] { Endpoint("POST", template, authenticated: false) })
            .Items.Single().RelevantChecks;

        checks.Should().Contain(new[]
        {
            SecurityChecks.UserEnumeration, SecurityChecks.AccountLockout,
            SecurityChecks.SessionInvalidation, SecurityChecks.SessionLifetime,
            SecurityChecks.SessionFixation, SecurityChecks.DefaultCredentials,
            SecurityChecks.ResetEnumeration, SecurityChecks.SessionPredictable
        });
    }

    [Fact]
    public void A_login_page_is_asked_whether_its_reset_form_says_an_account_exists()
        => Build(pages: new[] { Page("/entry", PageKind.Login, false) })
            .Items.Single().RelevantChecks.Should().Contain(SecurityChecks.ResetEnumeration);

    [Fact]
    public void A_login_page_implies_the_authentication_family_from_its_kind_alone()
        => Build(pages: new[] { Page("/entry", PageKind.Login, false) })
            .Items.Single().RelevantChecks.Should().Contain(SecurityChecks.UserEnumeration);

    [Fact]
    public void A_login_page_is_asked_whether_sign_in_renews_the_session()
        => Build(pages: new[] { Page("/entry", PageKind.Login, false) })
            .Items.Single().RelevantChecks.Should().Contain(SecurityChecks.SessionFixation);

    [Fact]
    public void An_ordinary_page_is_not_asked_about_sign_in()
        => Build(pages: new[] { Page() })
            .Items.Single().RelevantChecks.Should().NotContain(SecurityChecks.SessionFixation);

    [Fact]
    public void A_login_page_is_asked_what_sign_in_leaves_in_browser_storage_and_an_ordinary_page_is_not()
    {
        Build(pages: new[] { Page("/entry", PageKind.Login, false) })
            .Items.Single().RelevantChecks.Should().Contain(SecurityChecks.BrowserStorage);
        Build(pages: new[] { Page() })
            .Items.Single().RelevantChecks.Should().NotContain(SecurityChecks.BrowserStorage);
    }

    [Fact]
    public void A_login_page_is_asked_whether_its_session_identifiers_can_be_guessed_and_an_ordinary_page_is_not()
    {
        Build(pages: new[] { Page("/entry", PageKind.Login, false) })
            .Items.Single().RelevantChecks.Should().Contain(SecurityChecks.SessionPredictable);
        Build(pages: new[] { Page() })
            .Items.Single().RelevantChecks.Should().NotContain(SecurityChecks.SessionPredictable);
    }

    [Fact]
    public void Only_a_sign_in_surface_is_asked_whether_a_default_password_works()
    {
        Build(pages: new[] { Page("/entry", PageKind.Login, false) }).Items.Single()
            .RelevantChecks.Should().Contain(SecurityChecks.DefaultCredentials);
        Build(pages: new[] { Page() }).Items.Single()
            .RelevantChecks.Should().NotContain(SecurityChecks.DefaultCredentials);
    }

    [Fact]
    public void Every_page_implies_the_passive_checks()
    {
        var checks = Build(pages: new[] { Page() }).Items.Single().RelevantChecks;

        checks.Should().Contain(new[]
        {
            SecurityChecks.SecurityHeaders, SecurityChecks.Cookies, SecurityChecks.SensitiveData
        });
    }

    [Fact]
    public void Every_page_implies_the_personal_data_in_URL_check_even_with_no_query_parameter()
    {
        // The check reads the page's own markup for a form that will submit personal data by
        // GET, so it finds the form nobody has used yet. Implying it only where a query
        // parameter had already been discovered would wait for the leak before looking for it.
        var plain = Build(pages: new[] { Page("/customers", PageKind.List, false) })
            .Items.Single().RelevantChecks;

        plain.Should().Contain(SecurityChecks.PersonalDataInUrl);
    }

    [Fact]
    public void Every_page_implies_DOM_XSS_even_one_with_no_form_at_all()
    {
        // The source is location.hash, location.search, document.referrer or window.name —
        // none of which is a form input. Implying it only where a form was found missed the
        // pages this check exists for: the ones whose only input arrives through the URL.
        var withAForm = Page("/search", PageKind.Form, false,
            new ElementInput(ElementKind.TextInput, "q", "text", "Search"));
        var withoutOne = Page("/dom", PageKind.Unknown, false);

        foreach (var page in new[] { withAForm, withoutOne })
        {
            Build(pages: new[] { page }).Items.Single()
                .RelevantChecks.Should().Contain(SecurityChecks.DomXss);
        }
    }

    [Fact]
    public void Every_page_is_asked_whether_it_builds_addresses_from_a_forwarded_host()
    {
        foreach (var page in new[] { Page("/login", PageKind.Login, false), Page("/dashboard") })
        {
            Build(pages: new[] { page }).Items.Single()
                .RelevantChecks.Should().Contain(SecurityChecks.HostHeaderInjection);
        }
    }

    [Fact]
    public void Only_a_page_behind_a_sign_in_is_asked_whether_a_shared_cache_may_keep_it()
    {
        Build(pages: new[] { Page("/statement") }).Items.Single()
            .RelevantChecks.Should().Contain(SecurityChecks.CacheablePrivatePage);
        Build(pages: new[] { Page("/help", PageKind.Unknown, false) }).Items.Single()
            .RelevantChecks.Should().NotContain(SecurityChecks.CacheablePrivatePage);
    }

    [Fact]
    public void Only_a_signed_in_page_with_a_password_field_is_asked_whether_it_needs_the_old_one()
    {
        var password = new ElementInput(ElementKind.PasswordInput, "newPassword", "password", "New password");
        Build(pages: new[] { Page("/account/password", PageKind.Form, true, password) }).Items.Single()
            .RelevantChecks.Should().Contain(SecurityChecks.PasswordChangeWithoutCurrent);
        Build(pages: new[] { Page("/register", PageKind.Form, false, password) }).Items.Single()
            .RelevantChecks.Should().NotContain(SecurityChecks.PasswordChangeWithoutCurrent);
        Build(pages: new[] { Page("/statement") }).Items.Single()
            .RelevantChecks.Should().NotContain(SecurityChecks.PasswordChangeWithoutCurrent);
    }

    [Fact]
    public void Only_a_page_behind_a_sign_in_is_asked_whether_its_links_carry_the_session()
    {
        Build(pages: new[] { Page("/statement") }).Items.Single()
            .RelevantChecks.Should().Contain(SecurityChecks.SessionInUrl);
        Build(pages: new[] { Page("/help", PageKind.Unknown, false) }).Items.Single()
            .RelevantChecks.Should().NotContain(SecurityChecks.SessionInUrl);
    }

    [Fact]
    public void Every_page_is_asked_whether_its_headers_name_a_software_version()
    {
        foreach (var page in new[] { Page("/help", PageKind.Unknown, false), Page("/statement") })
        {
            Build(pages: new[] { page }).Items.Single()
                .RelevantChecks.Should().Contain(SecurityChecks.VersionDisclosure);
        }
    }

    [Fact]
    public void A_page_with_a_file_name_is_asked_for_a_backup_copy_and_a_route_is_not()
    {
        foreach (var route in new[] { "/login.php", "/Default.aspx", "/admin/report.jsp" })
        {
            Build(pages: new[] { Page(route) }).Items.Single()
                .RelevantChecks.Should().Contain(SecurityChecks.BackupFiles, route);
        }
        foreach (var route in new[] { "/login", "/accounts/{id}", "/", "/v1.2/orders", "/.well-known" })
        {
            Build(pages: new[] { Page(route) }).Items.Single()
                .RelevantChecks.Should().NotContain(SecurityChecks.BackupFiles, route);
        }
    }

    [Fact]
    public void Every_page_is_asked_whether_it_loads_another_sites_code_unpinned()
    {
        foreach (var page in new[] { Page("/help", PageKind.Unknown, false), Page("/statement") })
        {
            Build(pages: new[] { page }).Items.Single()
                .RelevantChecks.Should().Contain(SecurityChecks.SubresourceIntegrity);
        }
    }

    [Fact]
    public void Every_page_is_asked_whether_a_password_leaves_it_unencrypted()
    {
        foreach (var page in new[] { Page("/help", PageKind.Unknown, false), Page("/entry", PageKind.Login, false) })
        {
            Build(pages: new[] { page }).Items.Single()
                .RelevantChecks.Should().Contain(SecurityChecks.CleartextCredentials);
        }
    }

    [Fact]
    public void An_endpoint_is_not_asked_the_forwarded_host_question()
        => Build(endpoints: new[] { Endpoint() }).Items.Single()
            .RelevantChecks.Should().NotContain(SecurityChecks.HostHeaderInjection);

    [Fact]
    public void The_DOM_XSS_caveat_says_it_needs_a_browser_and_reads_untested_without_one()
    {
        var surface = Build(pages: new[] { Page("/dom", PageKind.Unknown, false) });

        // It is decidable now, in a browser. What the caveat has to carry is that a scan
        // without one reports the area untested rather than clean.
        surface.Caveats.Should().ContainMatch("*browser*");
        surface.Caveats.Should().ContainMatch("*untested rather than clean*");
    }

    [Fact]
    public void The_first_caveat_is_always_that_this_is_what_discovery_walked()
    {
        // Unconditional on purpose. A reader who takes the item list as complete will treat
        // everywhere else as safe, and nothing here has looked at anywhere else.
        foreach (var surface in new[]
                 {
                     Build(),
                     Build(pages: new[] { Page() }),
                     Build(endpoints: new[] { Endpoint() })
                 })
        {
            surface.Caveats.Should().NotBeEmpty();
            surface.Caveats[0].Should().Contain("not the application");
        }
    }

    [Fact]
    public void An_empty_graph_describes_discovery_rather_than_the_application()
    {
        var surface = Build();

        surface.Items.Should().BeEmpty();
        surface.Summary.Should().Contain("statement about discovery, not about the application");
        surface.Caveats.Should().ContainMatch("*Run discovery*");
    }

    [Fact]
    public void A_graph_with_no_authenticated_surface_says_so()
        => Build(pages: new[] { Page("/home", PageKind.Dashboard, false) })
            .Caveats.Should().ContainMatch("*discovery did not sign in*");

    [Fact]
    public void A_graph_with_no_observed_API_calls_says_so()
        => Build(pages: new[] { Page() })
            .Caveats.Should().ContainMatch("*No API calls were observed*");

    [Fact]
    public void Every_check_a_surface_implies_is_a_known_check()
    {
        // A surface implying a check nobody can run would select nothing and report full
        // coverage, which is the way a typo turns into a false green.
        var surface = Build(
            pages: new[]
            {
                Page("/login", PageKind.Login, false, new ElementInput(ElementKind.PasswordInput, "password", "password", "Password")),
                Page("/profile", PageKind.Form, true, new ElementInput(ElementKind.FileInput, "avatar", "file", "Avatar"))
            },
            endpoints: new[]
            {
                Endpoint("POST", "/api/session", authenticated: false, body: """{"username":"***"}"""),
                Endpoint(template: "/api/accounts/{id}"),
                Endpoint("DELETE", "/api/notes/{id}"),
                Endpoint(template: "/redirect", sampleUrl: "https://app.test/redirect?next=/home")
            });

        surface.ChecksImplied.Should().OnlyContain(check => SecurityChecks.All.Contains(check));
        surface.ChecksImplied.Should().NotBeEmpty();
    }

    [Fact]
    public void Every_item_says_why_it_is_in_the_surface()
    {
        var surface = Build(
            pages: new[] { Page() },
            endpoints: new[] { Endpoint("POST", "/api/transfers") });

        surface.Items.Should().OnlyContain(item => !string.IsNullOrWhiteSpace(item.Why));
    }

    [Fact]
    public void The_summary_never_implies_the_surface_is_complete()
    {
        var summary = Build(
            pages: new[] { Page() }, endpoints: new[] { Endpoint() }).Summary;

        summary.Should().Contain("what discovery walked rather than the application");
    }

    [Fact]
    public void A_pages_query_string_is_part_of_its_input_surface()
    {
        // This read only a page's form elements and declared CarriesUrlParameter false for
        // every page, so a search results page at /shipments?q=... was described as taking
        // no URL parameter. The reflected-XSS check was therefore only ever pointed at API
        // endpoints carrying a {v} placeholder, and a search term written into the results
        // unescaped — among the commonest vulnerabilities there is — could not be found at
        // all. FP_D28 sits on exactly that URL.
        var page = new PageInput(Guid.NewGuid(), "/shipments",
            "https://app.test/shipments?q=exception&status=open", PageKind.List, true, Seen,
            Array.Empty<ElementInput>());

        var item = Build(new[] { page })
            .Items.Single(i => i.Kind == SecuritySurfaceKind.Page);

        item.CarriesUrlParameter.Should().BeTrue();
        item.Parameters.Should().Contain(new[] { "q", "status" });
        item.RelevantChecks.Should().Contain(SecurityChecks.ReflectedXss,
            "a value arriving in the URL is reflected by whatever renders the page");
        item.Why.Should().Contain("query parameter");
    }

    [Fact]
    public void A_page_reached_only_as_another_account_carries_that_account()
    {
        // SEC-003: a value stored as one account is read back as the account that reviews it,
        // and the scan can only do that if the surface says who reached the screen.
        var admin = new PageInput(Guid.NewGuid(), "/admin/review", "https://app.test/admin/review",
            PageKind.List, true, Seen, Array.Empty<ElementInput>(), ReachedAs: "supervisor vance");
        var items = Build(new[] { admin, Page("/dashboard") }).Items.Where(i => i.Kind == SecuritySurfaceKind.Page).ToList();

        items.Single(i => i.Identifier.EndsWith("/admin/review")).ReachedAs.Should().Be("supervisor vance");
        items.Single(i => i.Identifier.EndsWith("/dashboard")).ReachedAs.Should().BeNull();
    }

    [Fact]
    public void A_page_with_no_query_string_still_carries_no_url_parameter()
    {
        var item = Build(new[] { Page("/dashboard") })
            .Items.Single(i => i.Kind == SecuritySurfaceKind.Page);

        item.CarriesUrlParameter.Should().BeFalse();
    }

    [Fact]
    public void A_query_string_and_a_form_both_contribute_parameters()
    {
        var page = new PageInput(Guid.NewGuid(), "/shipments",
            "https://app.test/shipments?q=exception", PageKind.List, true, Seen,
            new[] { new ElementInput(ElementKind.TextInput, "reference", "text", "Reference") });

        var item = Build(new[] { page })
            .Items.Single(i => i.Kind == SecuritySurfaceKind.Page);

        item.Parameters.Should().Contain("q");
        item.Parameters.Should().Contain("reference");
    }

    [Fact]
    public void A_malformed_query_string_does_not_produce_a_parameter()
    {
        // An empty name, or a trailing "?", is not something to send payloads at.
        foreach (var url in new[] { "https://app.test/x?", "https://app.test/x?=1", "https://app.test/x?&&" })
        {
            var page = new PageInput(Guid.NewGuid(), "/x", url, PageKind.List, true, Seen,
                Array.Empty<ElementInput>());

            Build(new[] { page })
                .Items.Single(i => i.Kind == SecuritySurfaceKind.Page)
                .CarriesUrlParameter.Should().BeFalse($"\"{url}\" names no parameter");
        }
    }

    [Fact]
    public void A_repeated_query_parameter_is_listed_once()
    {
        var page = new PageInput(Guid.NewGuid(), "/x", "https://app.test/x?tag=a&tag=b",
            PageKind.List, true, Seen, Array.Empty<ElementInput>());

        Build(new[] { page })
            .Items.Single(i => i.Kind == SecuritySurfaceKind.Page)
            .Parameters.Where(p => p == "tag").Should().HaveCount(1);
    }

    [Fact]
    public void A_declared_write_carries_a_body_the_application_would_accept()
    {
        // The whole reason this plumbing exists. The anti-forgery and origin checks send the
        // application's own state-changing request twice and vary one thing; that establishes
        // nothing if the request is refused, and an empty body is refused by every form
        // endpoint that validates its fields. Measured on a 137-screen server-rendered
        // application: 37 endpoints where both checks reached no verdict, one of them a
        // planted missing-token defect that the endpoint gives up the moment the request
        // carries the two fields its own form declares.
        var surface = Build(forms: new[] { Form(
            method: "post", action: "/warehouse/stock/s-1/adjust", modelJson: FormModel()) });

        var item = surface.Items.Single(i => i.Identifier.EndsWith("/adjust"));
        item.RequestSampleJson.Should().NotBeNull();
        item.RequestSampleJson.Should().Contain("delta").And.Contain("reason");
        item.RequestContentType.Should().Be("application/x-www-form-urlencoded");
    }

    [Fact]
    public void A_declared_write_says_where_its_anti_forgery_token_goes()
    {
        var surface = Build(forms: new[] { Form(
            method: "post", action: "/warehouse/stock/s-1/adjust",
            modelJson: FormModel(tokenField: "_csrf")) });

        var item = surface.Items.Single(i => i.Identifier.EndsWith("/adjust"));
        item.RequestTokenField.Should().Be("_csrf");
        // And never in the body: the probe must be able to send the same request with the
        // token removed, which it cannot if the sample carries one.
        item.RequestSampleJson.Should().NotContain("_csrf");
    }

    [Fact]
    public void The_fields_a_form_declares_become_parameters_to_probe()
    {
        // A side effect worth pinning: the input-validation and injection checks were
        // reporting "no parameter was discovered on this endpoint to probe" on every form
        // endpoint of a server-rendered application, because the only parameters they knew
        // about came from a query string or an observed request body.
        var surface = Build(forms: new[] { Form(
            method: "post", action: "/warehouse/stock/s-1/adjust", modelJson: FormModel()) });

        var item = surface.Items.Single(i => i.Identifier.EndsWith("/adjust"));
        item.Parameters.Should().Contain("delta").And.Contain("reason");
        item.AcceptsInput.Should().BeTrue();
    }

    [Fact]
    public void A_form_whose_model_was_never_recorded_still_reaches_the_surface()
    {
        // Without a model there is no body to send, and the check says so in its reason. The
        // address is still surface: losing it would be worse than probing it with nothing.
        var surface = Build(forms: new[] { Form(method: "post", action: "/api/appointments") });

        var item = surface.Items.Single(i => i.Identifier.EndsWith("/appointments"));
        item.RequestSampleJson.Should().BeNull();
        item.RequestTokenField.Should().BeNull();
    }
}
