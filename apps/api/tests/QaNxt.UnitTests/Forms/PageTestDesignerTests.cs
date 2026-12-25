using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>Page-level tests: every discovered page gets tests, whether or not it has a
/// form, and each one asserts only what discovery saw.</summary>
public class PageTestDesignerTests
{
    private static DesignElement Element(string name, ElementKind kind, bool visible = true)
        => new(Guid.NewGuid(), kind, name, visible, new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = kind == ElementKind.Heading ? "heading" : "link", Name = name });

    /// <summary>A text field as discovery records it: what a person reads beside it, and the
    /// name the form submits it under. The two are different things and usually differ.</summary>
    private static DesignElement Field(string label, string? submittedAs)
        => new(Guid.NewGuid(), ElementKind.TextInput, label, true,
            new LocatorDescriptor { Strategy = LocatorStrategy.Label, Value = label }, submittedAs);

    private static DesignPage Page(string route, string title, params DesignElement[] elements)
        => new(Guid.NewGuid(), $"https://bank.test{route}", route, title, PageKind.Unknown, true, 200, elements);

    /// <summary>A page whose address carries a query already, which `Page` cannot express
    /// because its element list is a params array and must come last.</summary>
    private static DesignPage PageAt(string url, string route, string title, params DesignElement[] elements)
        => new(Guid.NewGuid(), url, route, title, PageKind.Unknown, true, 200, elements);

    private static readonly IReadOnlySet<string> NoSignInNames = new HashSet<string>();

    private static PageDesign Design(DesignPage page, IReadOnlyList<NavigationHop>? path = null, TestingProfile? profile = null, bool signIn = true,
        string? businessRules = null)
        => PageTestDesigner.Design(new PageDesignContext(page, path ?? Array.Empty<NavigationHop>(), signIn, NoSignInNames,
            profile ?? new TestingProfile(), BusinessRuleFile.Blocks(businessRules)));

    /// <summary>A page discovery reached only as another account.</summary>
    private static DesignPage PageReachedAs(string account, string route, string title, params DesignElement[] elements)
        => new(Guid.NewGuid(), $"https://bank.test{route}", route, title, PageKind.Unknown, true, 200, elements, account);

    [Fact]
    public void A_screen_only_another_account_reached_is_a_named_gap_and_not_a_suite()
    {
        // Discovery maps the application as more than one account, and execution signs in as
        // the one identity configured for it. A suite designed from an administrator's screen
        // therefore runs as whoever that is and reports every control on it missing: on the
        // demo bank, 71 of one run's failures read "No element matched testId=adjust-account"
        // against nine screens reached only as a teller or a supervisor.
        //
        // They were classified as test problems rather than filed against the application, so
        // nothing false was reported — and the screens still counted as covered while 71 lines
        // of the report said nothing about the application.
        var page = PageReachedAs("supervisor vance", "/admin", "Administration",
            Element("Adjust balance", ElementKind.Button), Element("Freeze account", ElementKind.Button));

        var design = Design(page);

        design.Tests.Should().BeEmpty("a suite designed from controls the execution identity is refused can only fail");
        var gap = design.Gaps.Should().ContainSingle().Subject;
        gap.Missing.Should().Be("/admin: page-level tests");
        gap.Reason.Should().Contain("supervisor vance");
        gap.Action.Should().Contain("supervisor vance");
        // NotCovered rather than Unsupported: these checks do apply to this screen, and a
        // different execution identity would answer them. The document branch above is the
        // Unsupported case, where the checks have nothing to ask about at all.
        gap.Status.Should().Be(CoverageGapStatus.NotCovered);
    }

    /// <summary>Once the account that reached it is configured, the same screen gets its suite,
    /// and every test in it signs in as that account.</summary>
    [Fact]
    public void A_screen_only_another_configured_account_reached_is_tested_as_that_account()
    {
        var page = PageReachedAs("supervisor vance", "/admin", "Administration",
            Element("Adjust balance", ElementKind.Button), Element("Freeze account", ElementKind.Button));

        var design = PageTestDesigner.Design(new PageDesignContext(page, Array.Empty<NavigationHop>(), true, NoSignInNames,
            new TestingProfile(), RunAsReachedAccount: true));

        design.Tests.Should().NotBeEmpty();
        design.Tests.Should().OnlyContain(t => t.RunAsAccount == "supervisor vance");
        design.Gaps.Should().NotContain(g => g.Missing == "/admin: page-level tests");
    }

    [Fact]
    public void A_screen_the_primary_crawl_reached_runs_as_the_primary_account_whatever_is_configured()
    {
        var page = new DesignPage(Guid.NewGuid(), "https://bank.test/accounts", "/accounts", "Accounts",
            PageKind.Unknown, true, 200, new[] { Element("My accounts", ElementKind.Heading) }, null);
        PageTestDesigner.Design(new PageDesignContext(page, Array.Empty<NavigationHop>(), true, NoSignInNames,
                new TestingProfile(), RunAsReachedAccount: true))
            .Tests.Should().NotBeEmpty().And.OnlyContain(t => t.RunAsAccount == null);
    }

    [Fact]
    public void A_screen_the_primary_crawl_reached_is_designed_exactly_as_before()
    {
        // The paired acceptance case, and the one that matters: every screen on an application
        // with one account configured carries no account against it, and a branch that read an
        // empty string as an account would silently empty every suite the product makes.
        foreach (var reached in new string?[] { null, "" })
        {
            var page = new DesignPage(Guid.NewGuid(), "https://bank.test/accounts", "/accounts", "Accounts",
                PageKind.Unknown, true, 200, new[] { Element("My accounts", ElementKind.Heading) }, reached);

            var design = Design(page);

            design.Tests.Should().NotBeEmpty($"reachedAs={reached ?? "null"} means the primary crawl reached it");
            design.Gaps.Should().NotContain(g => g.Missing == "/accounts: page-level tests");
        }
    }

    [Fact]
    public void A_page_with_no_form_still_gets_tests_that_open_it_and_check_its_content()
    {
        var page = Page("/Retail/accounts", "Accounts", Element("My accounts", ElementKind.Heading));
        var smoke = Design(page).Tests.Single(t => t.Technique == "page-opens");

        smoke.Steps.Select(s => s.Action).Should().ContainInOrder(
            BrowserActionType.Navigate, BrowserActionType.AssertNoServerError, BrowserActionType.AssertUrl, BrowserActionType.AssertVisible);
        smoke.Steps.Single(s => s.Action == BrowserActionType.AssertUrl).Expected.Should().Be("/Retail/accounts");
        smoke.Steps.Single(s => s.Action == BrowserActionType.AssertVisible).Target!.Name.Should().Be("My accounts");
    }

    [Fact]
    public void Text_that_reads_like_data_or_a_greeting_is_never_asserted()
    {
        var page = Page("/home", "Home", Element("Welcome back, Zakir", ElementKind.Heading),
            Element("Balance 12,400.00", ElementKind.Heading), Element("Recent transactions", ElementKind.Heading));
        var names = Design(page).Tests.Single(t => t.Technique == "page-opens").Steps
            .Where(s => s.Action == BrowserActionType.AssertVisible).Select(s => s.Target!.Name);
        names.Should().Equal("Recent transactions");
    }

    [Fact]
    public void A_page_reached_by_clicking_gets_an_end_to_end_test_that_clicks_the_same_way()
    {
        var dashboard = Page("/dashboard", "Dashboard", Element("Payments", ElementKind.Link));
        var payments = Page("/payments", "Payments", Element("Beneficiaries", ElementKind.Link), Element("Make a payment", ElementKind.Heading));
        var beneficiaries = Page("/payments/beneficiaries", "Beneficiaries", Element("Saved beneficiaries", ElementKind.Heading));
        var path = new[]
        {
            new NavigationHop(dashboard, dashboard.Elements[0], payments),
            new NavigationHop(payments, payments.Elements[0], beneficiaries)
        };

        var e2e = Design(beneficiaries, path).Tests.Single(t => t.Category == TestCategory.Workflow);
        e2e.Steps.Select(s => (s.Action, s.Url ?? s.Target?.Name ?? s.Expected)).Should().Equal(
            (BrowserActionType.Navigate, "https://bank.test/dashboard"),
            (BrowserActionType.Click, "Payments"),
            (BrowserActionType.Click, "Beneficiaries"),
            (BrowserActionType.AssertUrl, "/payments/beneficiaries"),
            (BrowserActionType.AssertVisible, "Saved beneficiaries"));
    }

    [Fact]
    public void Alternatives_structure_and_focus_order_are_each_asked_where_there_is_something_to_ask_of()
    {
        var text = Design(Page("/about", "About", Element("About us", ElementKind.Heading), Element("Founded in 1990", ElementKind.Text))).Tests;
        text.Single(t => t.Technique == "structure-coded").Steps.Last().Action.Should().Be(BrowserActionType.AssertStructureCoded);
        text.Should().NotContain(t => t.Technique == "meaningful-alternatives");
        text.Should().NotContain(t => t.Technique == "focus-order");

        var logo = Design(Page("/about", "About", Element("Company logo", ElementKind.Image))).Tests;
        logo.Single(t => t.Technique == "meaningful-alternatives").Steps.Last().Action.Should().Be(BrowserActionType.AssertMeaningfulAlternatives);
        logo.Should().NotContain(t => t.Technique == "focus-order");

        Design(Page("/payees", "Payees", Element("Add", ElementKind.Button), Element("Help", ElementKind.Link))).Tests
            .Single(t => t.Technique == "focus-order").Steps.Last().Action.Should().Be(BrowserActionType.AssertFocusOrderFollowsLayout);
    }

    [Fact]
    public void A_page_with_something_to_press_has_its_own_widgets_operated_and_a_page_of_text_does_not()
    {
        Design(Page("/settings", "Settings", Element("Email alerts", ElementKind.Button))).Tests
            .Single(t => t.Technique == "custom-controls").Steps.Last().Action.Should().Be(BrowserActionType.AssertCustomControlsOperable);
        Design(Page("/settings", "Settings", Element("Summary", ElementKind.Tab))).Tests.Should().Contain(t => t.Technique == "custom-controls");
        var switchOnly = Element("Dark mode", ElementKind.Unknown) with { Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "switch", Name = "Dark mode" } };
        Design(Page("/settings", "Settings", switchOnly)).Tests.Should().Contain(t => t.Technique == "custom-controls");
        Design(Page("/about", "About", Element("About us", ElementKind.Heading), Element("Help", ElementKind.Link))).Tests
            .Should().NotContain(t => t.Technique == "custom-controls");
    }

    [Fact]
    public void A_page_with_a_dialog_or_a_button_that_opens_one_is_asked_where_focus_goes()
    {
        Design(Page("/payees", "Payees", Element("Details", ElementKind.Button))).Tests
            .Single(t => t.Technique == "dialog-focus").Steps.Last().Action.Should().Be(BrowserActionType.AssertDialogFocus);
        Design(Page("/payees", "Payees", Element("Add payee", ElementKind.Dialog))).Tests.Should().Contain(t => t.Technique == "dialog-focus");
        Design(Page("/payees", "Payees", Element("Pay now", ElementKind.Button))).Tests.Should().NotContain(t => t.Technique == "dialog-focus");
    }

    [Fact]
    public void A_page_with_a_control_is_walked_for_visible_focus_and_one_without_is_not()
    {
        Design(Page("/statements", "Statements", Element("Download", ElementKind.Button))).Tests
            .Single(t => t.Technique == "focus-visible").Steps.Last().Action.Should().Be(BrowserActionType.AssertFocusVisible);
        Design(Page("/about", "About", Element("About us", ElementKind.Heading), Element("Founded in 1990", ElementKind.Text))).Tests
            .Should().NotContain(t => t.Technique == "focus-visible");
        // A trap needs somewhere to escape to: one control alone cannot hold focus away from anything.
        Design(Page("/statements", "Statements", Element("Download", ElementKind.Button))).Tests.Should().NotContain(t => t.Technique == "no-keyboard-trap");
        Design(Page("/statements", "Statements", Element("Download", ElementKind.Button), Element("Help", ElementKind.Link))).Tests
            .Single(t => t.Technique == "no-keyboard-trap").Steps.Last().Action.Should().Be(BrowserActionType.AssertNoKeyboardTrap);
    }

    [Fact]
    public void A_page_with_a_field_is_asked_whether_its_edges_can_be_seen_and_one_without_is_not()
    {
        Design(Page("/payees/new", "New payee", Element("Payee name", ElementKind.TextInput))).Tests
            .Single(t => t.Technique == "field-boundaries").Steps.Last().Action.Should().Be(BrowserActionType.AssertControlBoundaries);
        Design(Page("/payees", "Payees", Element("Country", ElementKind.Select))).Tests.Should().Contain(t => t.Technique == "field-boundaries");
        Design(Page("/statements", "Statements", Element("Download", ElementKind.Button), Element("Statements", ElementKind.Heading))).Tests
            .Should().NotContain(t => t.Technique == "field-boundaries");
    }

    [Fact]
    public void Every_page_is_asked_to_keep_its_content_with_text_at_200_percent()
    {
        var test = Design(Page("/statements", "Statements", Element("Statements", ElementKind.Heading)))
            .Tests.Should().ContainSingle(t => t.Technique == "text-200").Subject;
        test.Category.Should().Be(TestCategory.Responsive);
        test.Steps.Select(s => s.Action).Should().Equal(BrowserActionType.Navigate, BrowserActionType.AssertTextResizes);
    }

    [Fact]
    public void A_journey_checks_the_parameters_it_carries_arrive_and_leaves_out_a_record_s_reference()
    {
        // SAN-006: "Open orders" on the dashboard leads to /orders?status=open&sort=due; a link
        // that drops the filter lands on every order and the path alone would still pass.
        var dashboard = Page("/dashboard", "Dashboard", Element("Open orders", ElementKind.Link));
        var orders = PageAt("https://bank.test/orders?status=open&sort=due&after=ord-4471&ref=ord%2D4472&page=&q=a%20b", "/orders", "Orders",
            Element("Orders", ElementKind.Heading));
        var e2e = Design(orders, new[] { new NavigationHop(dashboard, dashboard.Elements[0], orders) })
            .Tests.Single(t => t.Technique == "navigation");

        e2e.Steps.Where(s => s.Action == BrowserActionType.AssertUrl).Select(s => s.Expected)
            .Should().Equal("/orders", "status=open", "sort=due", "q=a%20b");
        e2e.Steps.Should().Contain(s => s.Description == "Confirm the address still carries status=open");
    }

    [Fact]
    public void Opening_a_page_by_its_address_adds_no_parameter_checks()
        => Design(PageAt("https://bank.test/orders?status=open", "/orders", "Orders", Element("Orders", ElementKind.Heading)))
            .Tests.SelectMany(t => t.Steps).Should().NotContain(s => s.Description.Contains("still carries"));

    [Fact]
    public void A_journey_that_ends_on_one_record_is_held_to_the_screen_and_not_to_that_record()
    {
        // IdentitySense: "View" on the first row of a live list of recent verifications. The test
        // demanded /verifications/554376799327, a newer record arrived above it, the journey
        // opened that one, and the application was reported wrong for showing it.
        var home = Page("/IDSenseAdmin/", "Dashboard", Element("View", ElementKind.Button));
        var record = Page("/IDSenseAdmin/verifications/554376799327", "Verification",
            Element("Verification details", ElementKind.Heading));
        var e2e = Design(record, new[] { new NavigationHop(home, home.Elements[0], record) })
            .Tests.Single(t => t.Technique == "navigation");

        var address = e2e.Steps.Single(s => s.Action == BrowserActionType.AssertUrl);
        address.Expected.Should().Be("/IDSenseAdmin/verifications/{id}");
        address.Description.Should().Be("Confirm the address is /IDSenseAdmin/verifications/{id}");
        e2e.Steps.Should().Contain(s => s.Action == BrowserActionType.AssertVisible && s.Target!.Name == "Verification details",
            "what every record's screen shows is still checked");
        e2e.Expected.Should().Contain("/IDSenseAdmin/verifications/{id}");
    }

    [Fact]
    public void Opening_the_record_by_its_address_still_checks_that_record()
    {
        // The paired case: a test that opens the address itself asked for that record, and the
        // shape would let a redirect to a different one pass.
        var record = Page("/IDSenseAdmin/verifications/554376799327", "Verification",
            Element("Verification details", ElementKind.Heading));
        Design(record).Tests.Single(t => t.Technique == "page-opens").Steps
            .Single(s => s.Action == BrowserActionType.AssertUrl).Expected
            .Should().Be("/IDSenseAdmin/verifications/554376799327");
    }

    [Theory]
    [InlineData("/verifications/554376799327", "/verifications/{id}")]
    [InlineData("/orders/INV-1042/edit", "/orders/{id}/edit")]
    [InlineData("/a/3f2504e0-4f89-11d3-9a0c-0305e82c3301", "/a/{id}")]
    [InlineData("/payments/step/2", null)]
    [InlineData("/api/v1/accounts", null)]
    [InlineData("/reports/2", null)]
    public void A_segment_names_a_record_only_when_it_looks_like_one(string path, string? shape)
        => PageTestDesigner.RecordShape(path).Should().Be(shape);

    [Fact]
    public void A_page_reached_only_by_its_address_says_so_as_a_gap_instead_of_inventing_a_path()
    {
        var design = Design(Page("/reports", "Reports", Element("Reports", ElementKind.Heading)));
        design.Tests.Should().NotContain(t => t.Category == TestCategory.Workflow);
        design.Gaps.Should().ContainSingle(g => g.Category == TestCategory.Workflow);
    }

    [Theory]
    [InlineData("/Retail/contact-us", "Contact us")]
    [InlineData("/locate-us", "Locate us")]
    [InlineData("/privacy", "Privacy & cookies policy")]
    public void A_page_anyone_may_see_gets_no_signed_out_check(string route, string title)
    {
        Design(Page(route, title, Element("Our branches", ElementKind.Heading))).Tests
            .Should().NotContain(t => t.Technique == "access-control");
    }

    [Fact]
    public void A_signed_in_page_is_checked_hidden_from_a_signed_out_visitor()
    {
        var test = Design(Page("/accounts", "Accounts", Element("My accounts", ElementKind.Heading))).Tests.Single(t => t.Technique == "access-control");
        test.Category.Should().Be(TestCategory.Security);
        test.Steps.Select(s => s.Action).Should().Equal(BrowserActionType.Navigate, BrowserActionType.ClearCookies,
            BrowserActionType.Navigate, BrowserActionType.AssertHidden);
    }

    [Fact]
    public void An_application_with_no_sign_in_gets_no_signed_out_check()
        => Design(Page("/accounts", "Accounts", Element("My accounts", ElementKind.Heading)), signIn: false).Tests
            .Should().NotContain(t => t.Technique == "access-control");

    [Fact]
    public void The_testing_types_chosen_decide_which_page_tests_are_made()
    {
        var quick = Design(Page("/accounts", "Accounts", Element("My accounts", ElementKind.Heading)),
            profile: new TestingProfile { Mode = TestingMode.Custom, Categories = new() { TestCategory.Smoke } });
        quick.Tests.Select(t => t.Category).Distinct().Should().Equal(TestCategory.Smoke);

        var full = Design(Page("/accounts", "Accounts", Element("My accounts", ElementKind.Heading)));
        full.Tests.Select(t => t.Category).Should().Contain(new[]
            { TestCategory.Smoke, TestCategory.Security, TestCategory.Accessibility, TestCategory.Performance, TestCategory.Responsive });
    }

    [Fact]
    public void The_same_page_always_gives_the_same_test_keys()
    {
        var page = Page("/accounts", "Accounts", Element("My accounts", ElementKind.Heading));
        Design(page).Tests.Select(t => t.Key).Should().Equal(Design(page).Tests.Select(t => t.Key));
        Design(page).Tests.Select(t => t.Key).Should().OnlyHaveUniqueItems().And.OnlyContain(k => k.StartsWith("page:"));
    }

    [Fact]
    public void A_page_that_prints_a_table_is_asked_whether_its_arithmetic_is_true()
    {
        // A table is a page making checkable claims about its own contents: this total is
        // the sum of those lines, this heading counts those rows. No knowledge of the
        // business is needed to ask, which is exactly why a generated suite can ask it.
        var page = Page("/billing/invoices", "Invoices",
            Element("Invoices", ElementKind.Heading), Element("Invoice lines", ElementKind.Table));

        var techniques = Design(page).Tests.Select(t => t.Technique).ToList();

        techniques.Should().Contain("totals-add-up");
        techniques.Should().Contain("count-matches");
        techniques.Should().Contain("percentage-lines");
        techniques.Should().Contain("columns-sort");
        techniques.Should().Contain("pager-moves");
        Design(page).Tests.Single(t => t.Technique == "columns-sort").Steps.Select(st => st.Action)
            .Should().Contain(BrowserActionType.AssertColumnsSort);
        Design(page).Tests.Single(t => t.Technique == "pager-moves").Steps.Select(st => st.Action)
            .Should().Contain(BrowserActionType.AssertPagerMoves);
        // NEG-024: the walk to the end of the list, beside the first-page comparison.
        Design(page).Tests.Single(t => t.Technique == "pager-reaches-end").Steps.Select(st => st.Action)
            .Should().Contain(BrowserActionType.AssertPagerReachesEnd);
    }

    [Fact]
    public void Every_page_is_asked_whether_it_prints_a_value_its_code_failed_to_produce()
    {
        // £NaN, "undefined", [object Object]: not a wrong figure but no figure, which no
        // field check and no stated rule reaches. Any page that renders text can print one,
        // so the question is asked of every page, as a data-integrity test.
        var test = Design(Page("/accounts/acc-1001", "Account", Element("Current account", ElementKind.Heading)))
            .Tests.Single(t => t.Technique == "no-broken-values");

        test.Category.Should().Be(TestCategory.DataIntegrity);
        test.Steps.Select(s => s.Action).Should().Equal(BrowserActionType.Navigate, BrowserActionType.AssertNoBrokenValues);
    }

    [Fact]
    public void Every_page_is_asked_whether_a_touch_screen_reaches_what_hovering_reveals_where_responsive_is_in_scope()
    {
        var page = Page("/home", "Home", Element("Home", ElementKind.Heading));
        var test = Design(page).Tests.Single(t => t.Technique == "hover-by-touch");
        test.Category.Should().Be(TestCategory.Responsive);
        test.Steps.Select(s => s.Action).Should().Equal(BrowserActionType.Navigate, BrowserActionType.AssertHoverContentReachableByTouch);
        Design(page, profile: new TestingProfile { Mode = TestingMode.Custom, Categories = new() { TestCategory.DataIntegrity } })
            .Tests.Should().NotContain(t => t.Technique == "hover-by-touch");
    }

    [Fact]
    public void Every_page_is_asked_whether_it_works_in_other_locales_where_compatibility_is_in_scope()
    {
        // LOC-009: judged against the same page in the default locale, so it can only fail by
        // finding something a locale added.
        var page = Page("/home", "Home", Element("Home", ElementKind.Heading));
        var test = Design(page).Tests.Single(t => t.Technique == "every-locale");
        test.Category.Should().Be(TestCategory.Compatibility);
        test.Steps.Select(s => s.Action).Should().Equal(BrowserActionType.Navigate, BrowserActionType.AssertWorksInEveryLocale);
        Design(page, profile: new TestingProfile { Mode = TestingMode.Custom, Categories = new() { TestCategory.DataIntegrity } })
            .Tests.Should().NotContain(t => t.Technique == "every-locale");
    }

    [Fact]
    public void Every_page_is_asked_whether_its_amounts_carry_their_currencys_decimals()
    {
        // JPY 1,200.00, KWD 12.50 (LOC-010). Judged only where the currency is named, so asked of
        // every page in the data-integrity category, and of none outside it.
        var page = Page("/statement", "Statement", Element("Statement", ElementKind.Heading));
        var test = Design(page).Tests.Single(t => t.Technique == "currency-minor-units");
        test.Category.Should().Be(TestCategory.DataIntegrity);
        test.Steps.Select(s => s.Action).Should().Equal(BrowserActionType.Navigate, BrowserActionType.AssertCurrencyMinorUnits);
        Design(page, profile: new TestingProfile { Mode = TestingMode.Custom, Categories = new() { TestCategory.Smoke } })
            .Tests.Should().NotContain(t => t.Technique == "currency-minor-units");
    }

    [Fact]
    public void Opening_a_page_asks_the_status_of_the_page_itself_and_a_second_test_asks_for_its_files()
    {
        // A page answering 404 with ordinary content passed "opens and shows its content", and
        // a page missing its script or stylesheet still opens. The first half belongs to
        // opening the page; the second is its own test, so a missing logo does not read as a
        // page that would not open.
        var tests = Design(Page("/orders", "Orders", Element("Orders", ElementKind.Heading))).Tests;

        var opens = tests.Single(t => t.Technique == "page-opens");
        opens.Steps.Should().Contain(s => s.Action == BrowserActionType.AssertResourcesLoad && s.Value == "{\"resources\":false}");

        var files = tests.Single(t => t.Technique == "resources-load");
        files.Category.Should().Be(TestCategory.Smoke);
        files.Steps.Select(s => s.Action).Should().Equal(BrowserActionType.Navigate, BrowserActionType.AssertResourcesLoad);
        files.Steps[1].Value.Should().Be("{\"document\":false}");
    }

    [Fact]
    public void A_page_with_a_control_drawn_as_disabled_is_asked_whether_it_stays_inert()
    {
        // FUN-010: only a form's disabled submit button was tried. A disabled menu item, tab or
        // row action is asked about where discovery saw one, and nowhere else.
        DesignElement Disabled(string name, ElementKind kind, bool visible = true) => Element(name, kind, visible) with { Enabled = false };
        var page = Page("/invoices", "Invoices", Element("Invoices", ElementKind.Heading), Disabled("Approve", ElementKind.Button));
        var test = Design(page).Tests.Single(t => t.Technique == "disabled-inert");
        test.Category.Should().Be(TestCategory.Functional);
        test.Steps.Select(s => s.Action).Should().Equal(BrowserActionType.Navigate, BrowserActionType.AssertDisabledControlsInert);

        foreach (var kind in new[] { ElementKind.Link, ElementKind.Tab, ElementKind.Menu })
            Design(Page("/i", "I", Disabled("X", kind))).Tests.Should().Contain(t => t.Technique == "disabled-inert", $"a disabled {kind} is a control");
        Design(Page("/i", "I", Element("Approve", ElementKind.Button))).Tests.Should().NotContain(t => t.Technique == "disabled-inert");
        Design(Page("/i", "I", Disabled("Approve", ElementKind.Button, visible: false))).Tests.Should().NotContain(t => t.Technique == "disabled-inert");
        Design(Page("/i", "I", Disabled("Name", ElementKind.TextInput))).Tests.Should().NotContain(t => t.Technique == "disabled-inert",
            "a disabled field is not a control that acts");
        Design(page, profile: new TestingProfile { Mode = TestingMode.Custom, Categories = new() { TestCategory.Smoke } })
            .Tests.Should().NotContain(t => t.Technique == "disabled-inert");
    }

    [Fact]
    public void A_page_that_shows_a_link_is_asked_whether_its_links_lead_somewhere()
    {
        // FUN-002: link status was recorded and never judged. Asked only where discovery saw a
        // visible link, and only in the smoke category.
        var withLink = Page("/orders", "Orders", Element("Orders", ElementKind.Heading), Element("Reports", ElementKind.Link));
        var test = Design(withLink).Tests.Single(t => t.Technique == "links-resolve");
        test.Category.Should().Be(TestCategory.Smoke);
        test.Steps.Select(s => s.Action).Should().Equal(BrowserActionType.Navigate, BrowserActionType.AssertResourcesLoad);
        test.Steps[1].Value.Should().Be("{\"document\":false,\"resources\":false,\"links\":true}");

        Design(Page("/orders", "Orders", Element("Orders", ElementKind.Heading))).Tests
            .Should().NotContain(t => t.Technique == "links-resolve");
        Design(Page("/orders", "Orders", Element("Orders", ElementKind.Heading), Element("Hidden", ElementKind.Link, visible: false))).Tests
            .Should().NotContain(t => t.Technique == "links-resolve");
        Design(withLink, profile: new TestingProfile { Mode = TestingMode.Custom, Categories = new() { TestCategory.Accessibility } })
            .Tests.Should().NotContain(t => t.Technique == "links-resolve");
    }

    [Fact]
    public void Every_page_is_asked_about_its_layout_its_loading_and_its_motion()
    {
        var techniques = Design(Page("/orders", "Orders", Element("Orders", ElementKind.Heading))).Tests
            .ToDictionary(t => t.Technique, t => t.Steps.Last().Action);

        techniques["layout-sound"].Should().Be(BrowserActionType.AssertLayoutSound);
        techniques["loading-ends"].Should().Be(BrowserActionType.AssertLoadingEnds);
        techniques["motion-can-stop"].Should().Be(BrowserActionType.AssertMotionCanStop);
    }

    [Fact]
    public void Keyboards_and_consent_are_asked_only_of_pages_that_have_the_fields_they_read()
    {
        // A page without fields or checkboxes would pass these for having nothing to look at.
        var bare = Design(Page("/about", "About", Element("About", ElementKind.Heading))).Tests.Select(t => t.Technique).ToList();
        bare.Should().NotContain("phone-keyboards");
        bare.Should().NotContain("no-pre-ticked-consent");

        var form = Design(Page("/signup", "Sign up", Element("Email", ElementKind.TextInput), Element("Send me offers", ElementKind.Checkbox)))
            .Tests.ToDictionary(t => t.Technique, t => t.Steps.Last().Action);
        form["phone-keyboards"].Should().Be(BrowserActionType.AssertInputKeyboards);
        form["no-pre-ticked-consent"].Should().Be(BrowserActionType.AssertNoPreTickedConsent);
    }

    [Fact]
    public void Tracking_before_consent_is_asked_of_the_entry_page_once_rather_than_of_every_page()
    {
        Design(Page("/", "Home", Element("Welcome", ElementKind.Heading))).Tests
            .Should().Contain(t => t.Technique == "no-tracking-without-consent");
        Design(Page("/orders", "Orders", Element("Orders", ElementKind.Heading))).Tests
            .Should().NotContain(t => t.Technique == "no-tracking-without-consent");
    }

    [Fact]
    public void Consent_choices_are_asked_of_the_entry_page_once_with_their_own_check()
    {
        var home = Design(Page("/", "Home", Element("Welcome", ElementKind.Heading))).Tests.Single(t => t.Technique == "consent-choices");
        home.Steps.Last().Action.Should().Be(BrowserActionType.AssertConsentHonoured);
        home.Category.Should().Be(TestCategory.Security);
        Design(Page("/orders", "Orders", Element("Orders", ElementKind.Heading))).Tests
            .Should().NotContain(t => t.Technique == "consent-choices");
    }

    [Fact]
    public void Refused_permissions_are_asked_of_the_entry_page_and_of_pages_with_a_control_that_asks_for_one()
    {
        Design(Page("/", "Home", Element("Welcome", ElementKind.Heading))).Tests
            .Single(t => t.Technique == "permissions-refused").Steps.Last().Action.Should().Be(BrowserActionType.AssertPermissionsHandled);
        Design(Page("/branches", "Branches", Element("Use my location", ElementKind.Button))).Tests
            .Should().Contain(t => t.Technique == "permissions-refused");
        Design(Page("/alerts", "Alerts", Element("Enable notifications", ElementKind.Link))).Tests
            .Should().Contain(t => t.Technique == "permissions-refused");
        Design(Page("/orders", "Orders", Element("Orders", ElementKind.Heading), Element("Location", ElementKind.Heading))).Tests
            .Should().NotContain(t => t.Technique == "permissions-refused", "a heading is not a control that asks for anything");
        Design(Page("/scan", "Scan", Element("Scan", ElementKind.Button, visible: false))).Tests
            .Should().NotContain(t => t.Technique == "permissions-refused", "a hidden control is not pressed");
    }

    [Fact]
    public void Pages_that_load_data_ask_how_their_data_failing_or_being_slow_is_shown()
    {
        Design(Page("/", "Home", Element("Home", ElementKind.Heading))).Tests
            .Single(t => t.Technique == "data-states").Steps.Last().Action.Should().Be(BrowserActionType.AssertDataStatesDesigned);
        foreach (var kind in new[] { PageKind.Dashboard, PageKind.List, PageKind.Report })
            Design(Page("/x", "X", Element("X", ElementKind.Heading)) with { Kind = kind }).Tests
                .Should().Contain(t => t.Technique == "data-states" && t.Category == TestCategory.ErrorHandling, $"a {kind} page loads data");
        Design(Page("/about", "About", Element("About", ElementKind.Heading))).Tests
            .Should().NotContain(t => t.Technique == "data-states");
    }

    [Fact]
    public void Pages_that_load_data_ask_for_their_layout_with_no_data_and_very_long_data()
    {
        Design(Page("/", "Home", Element("Home", ElementKind.Heading))).Tests
            .Single(t => t.Technique == "data-extremes").Steps.Last().Action.Should().Be(BrowserActionType.AssertLayoutWithDataExtremes);
        foreach (var kind in new[] { PageKind.Dashboard, PageKind.List, PageKind.Report })
            Design(Page("/x", "X", Element("X", ElementKind.Heading)) with { Kind = kind }).Tests
                .Should().Contain(t => t.Technique == "data-extremes" && t.Category == TestCategory.Visual, $"a {kind} page loads data");
        Design(Page("/about", "About", Element("About", ElementKind.Heading))).Tests
            .Should().NotContain(t => t.Technique == "data-extremes");
    }

    [Fact]
    public void A_slow_connection_is_asked_of_the_entry_page_and_of_pages_that_load_data()
    {
        Design(Page("/", "Home", Element("Welcome", ElementKind.Heading))).Tests
            .Single(t => t.Technique == "slow-3g").Steps.Last().Action.Should().Be(BrowserActionType.AssertUsableOnSlowNetwork);
        foreach (var kind in new[] { PageKind.Dashboard, PageKind.List, PageKind.Report })
            Design(Page("/x", "X", Element("X", ElementKind.Heading)) with { Kind = kind }).Tests
                .Should().Contain(t => t.Technique == "slow-3g", $"a {kind} page loads data");
        Design(Page("/settings", "Settings", Element("Settings", ElementKind.Heading)) with { Kind = PageKind.Settings }).Tests
            .Should().NotContain(t => t.Technique == "slow-3g");
    }

    [Fact]
    public void Every_page_is_compared_with_an_approved_picture_with_its_dynamic_areas_masked()
    {
        var plain = Design(Page("/about", "About us", Element("About us", ElementKind.Heading, visible: true)));
        var test = plain.Tests.Single(t => t.Technique == "page-baseline");
        test.Category.Should().Be(TestCategory.Visual);
        var step = test.Steps.Single(s => s.Action == BrowserActionType.CheckVisual);
        using var json = System.Text.Json.JsonDocument.Parse(step.Value!);
        json.RootElement.GetProperty("autoMask").GetBoolean().Should().BeTrue();
        var name = json.RootElement.GetProperty("name").GetString();
        name.Should().StartWith("page-about");

        var other = Design(Page("/about-us", "About us", Element("About us", ElementKind.Heading, visible: true)))
            .Tests.Single(t => t.Technique == "page-baseline").Steps.Single(s => s.Action == BrowserActionType.CheckVisual);
        using var otherJson = System.Text.Json.JsonDocument.Parse(other.Value!);
        otherJson.RootElement.GetProperty("name").GetString().Should().NotBe(name, "two pages never share a baseline");

        // Two long routes alike in their first 48 characters still get their own pictures.
        string NameOf(string route)
        {
            var step = Design(Page(route, "Report", Element("Report", ElementKind.Heading, visible: true)))
                .Tests.Single(t => t.Technique == "page-baseline").Steps.Single(s => s.Action == BrowserActionType.CheckVisual);
            using var doc = System.Text.Json.JsonDocument.Parse(step.Value!);
            return doc.RootElement.GetProperty("name").GetString()!;
        }
        const string stem = "/reports/regional/quarterly/consolidated/summary/by-branch/";
        NameOf(stem + "north").Should().NotBe(NameOf(stem + "south"));
    }

    [Fact]
    public void Menus_tabs_and_navigation_are_driven_open_and_closed_where_discovery_saw_them()
    {
        Design(Page("/", "Home", Element("Home", ElementKind.Heading))).Tests
            .Single(t => t.Technique == "disclosures").Steps.Last().Action.Should().Be(BrowserActionType.AssertDisclosuresWork);
        foreach (var kind in new[] { ElementKind.Menu, ElementKind.Tab, ElementKind.Navigation })
            Design(Page("/x", "X", Element("X", kind))).Tests.Should().Contain(t => t.Technique == "disclosures", $"a page with a {kind}");
        Design(Page("/x", "X", Element("X", ElementKind.Tab, visible: false))).Tests.Should().NotContain(t => t.Technique == "disclosures", "a hidden tab set is not driven");
        Design(Page("/x", "X", Element("X", ElementKind.Heading))).Tests.Should().NotContain(t => t.Technique == "disclosures");
    }

    [Fact]
    public void Longer_text_is_asked_of_every_page()
    {
        foreach (var route in new[] { "/", "/orders" })
            Design(Page(route, "X", Element("X", ElementKind.Heading))).Tests
                .Single(t => t.Technique == "text-40-percent-longer").Steps.Last().Action.Should().Be(BrowserActionType.AssertTextExpands);
    }

    [Fact]
    public void A_profile_without_data_integrity_does_not_ask_about_broken_values()
        => Design(Page("/accounts", "Accounts", Element("My accounts", ElementKind.Heading)),
                profile: new TestingProfile { Mode = TestingMode.Custom, Categories = new() { TestCategory.Smoke } })
            .Tests.Should().NotContain(t => t.Technique == "no-broken-values");

    [Fact]
    public void A_page_with_no_table_is_asked_nothing_about_arithmetic()
    {
        // These steps pass on a page with no table because there is nothing to check, and a
        // pass that means nothing is worse than an absent test: it reads as coverage. The
        // emission is gated on what discovery saw rather than on hope.
        var page = Page("/account/preferences", "Preferences",
            Element("Preferences", ElementKind.Heading), Element("Save", ElementKind.Button));

        var techniques = Design(page).Tests.Select(t => t.Technique).ToList();

        techniques.Should().NotContain("totals-add-up");
        techniques.Should().NotContain("count-matches");
        techniques.Should().NotContain("percentage-lines");
        techniques.Should().NotContain("columns-sort");
        techniques.Should().NotContain("pager-moves");
        techniques.Should().NotContain("pager-reaches-end");
    }

    [Fact]
    public void A_listing_with_a_search_field_is_also_counted_with_the_filter_matching_nothing()
    {
        // The count oracle's error message names the defect it exists for — counting before
        // filtering — and it was only ever pointed at the unfiltered page, where the heading
        // and the rows legitimately disagree because of pagination. The one arrangement in
        // which the defect shows was never visited.
        //
        // The fixture was Element("q", TextInput): a field whose accessible name is its name
        // attribute. Discovery never records that for a labelled field — freight's is
        // accessible name "Search", name q — so the test passed on a shape production does not
        // produce, while production probed ?Search=. Corrected to the recorded shape; the
        // assertion is unchanged.
        var page = Page("/shipments", "Shipments",
            Element("Shipments", ElementKind.Heading),
            Field("Search", "q"),
            Element("Shipments", ElementKind.Table));

        var design = Design(page);
        var filtered = design.Tests.Single(t => t.Technique == "count-matches-filtered");

        filtered.Steps.Should().Contain(step =>
            step.Action == BrowserActionType.Navigate
            && step.Url != null && step.Url.Contains("q=qanxt-no-such-value"));
        filtered.Steps.Should().Contain(step =>
            step.Action == BrowserActionType.AssertDisplayedCountMatches);
    }

    private static DesignElement Choice(string label, string? submittedAs, bool visible = true)
        => new(Guid.NewGuid(), ElementKind.Select, label, visible,
            new LocatorDescriptor { Strategy = LocatorStrategy.Label, Value = label }, submittedAs);

    [Fact]
    public void A_listing_that_offers_an_export_is_asked_whether_the_file_holds_its_rows()
    {
        // FUN-067: press the export control and compare the file with the table.
        var page = Page("/invoices", "Invoices", Element("Export CSV", ElementKind.Link), Element("Invoices", ElementKind.Table));
        var test = Design(page).Tests.Single(t => t.Technique == "export-matches-table");
        test.Steps.Single(s => s.Action == BrowserActionType.AssertExportMatchesTable).Value.Should().Be("{\"control\":\"Export CSV\"}");
        test.Category.Should().Be(TestCategory.DataIntegrity);

        Design(Page("/invoices", "Invoices", Element("Download statement", ElementKind.Button), Element("Invoices", ElementKind.Table)))
            .Tests.Should().Contain(t => t.Technique == "export-matches-table");
        // Without a table there is nothing to compare; a word inside another word is not an export.
        Design(Page("/invoices", "Invoices", Element("Export CSV", ElementKind.Link))).Tests.Should().NotContain(t => t.Technique == "export-matches-table");
        Design(Page("/invoices", "Invoices", Element("Downloaded files", ElementKind.Link), Element("Invoices", ElementKind.Table)))
            .Tests.Should().NotContain(t => t.Technique == "export-matches-table");
    }

    [Fact]
    public void A_listing_with_choice_filters_is_asked_whether_each_keeps_only_its_rows()
    {
        // FUN-042: each filter alone, then two together, every row read by the oracle.
        var page = Page("/orders", "Orders",
            Choice("Status", "status"), Choice("Region", "region"), Choice("Sort by", "sort"), Choice("Rows per page", "per_page"),
            Choice("Hidden", "archived", visible: false), Choice("Unnamed", null),
            Field("Search", "q"), Element("Orders", ElementKind.Table));

        var test = Design(page).Tests.Single(t => t.Technique == "filters-narrow");
        var ask = test.Steps.Single(s => s.Action == BrowserActionType.AssertFiltersNarrow);
        ask.Value.Should().Be("{\"filters\":[\"status\",\"region\"]}",
            "sorting and paging choose how the list is shown, a hidden or unnamed select cannot be chosen, and a text search is not asked this");
        test.Name.Should().Contain("status, region");
        test.Category.Should().Be(TestCategory.DataIntegrity);

        // No table, or no choice filter, is no test: there would be nothing to read.
        Design(Page("/orders", "Orders", Choice("Status", "status"))).Tests.Should().NotContain(t => t.Technique == "filters-narrow");
        Design(Page("/orders", "Orders", Choice("Sort by", "sort"), Element("Orders", ElementKind.Table))).Tests.Should().NotContain(t => t.Technique == "filters-narrow");
    }

    [Fact]
    public void The_filter_probe_sends_the_name_the_field_is_submitted_under_not_its_label()
    {
        // Freight's shape: labelled "Search", submitted as q. Probing ?Search= renders the page
        // unfiltered, and the count check then passes having established nothing.
        var page = Page("/shipments", "Shipments", Field("Search", "q"), Element("Shipments", ElementKind.Table));

        var url = Design(page).Tests.Single(t => t.Technique == "count-matches-filtered")
            .Steps.First(step => step.Action == BrowserActionType.Navigate).Url!;

        url.Should().Contain("q=qanxt-no-such-value").And.NotContain("Search=");
    }

    [Fact]
    public void A_search_field_whose_label_does_not_say_search_is_still_recognised_by_its_name()
    {
        // The demo bank's shape: "Search transactions" is a listing whose only text field is
        // labelled "Description contains" and submitted as q. It got the gap — "no text filter
        // on this listing" — on a page whose heading is the word Search.
        var page = Page("/transactions", "Search transactions",
            Field("Description contains", "q"), Element("Results", ElementKind.Table));

        var design = Design(page);

        design.Tests.Should().Contain(t => t.Technique == "count-matches-filtered");
        design.Gaps.Should().NotContain(gap => gap.Missing.Contains("the count under a filter"));
    }

    [Fact]
    public void A_field_whose_name_says_nothing_is_recognised_by_its_label_and_probed_by_its_name()
    {
        // Either name may say "this is a filter". A field labelled Search and submitted as
        // needle is a filter that only its label declares; the probe still has to send needle.
        // Without this case, a fix that read the name attribute alone would pass every other
        // test here — it did, under mutation.
        var page = Page("/shipments", "Shipments", Field("Search", "needle"), Element("Shipments", ElementKind.Table));

        var url = Design(page).Tests.Single(t => t.Technique == "count-matches-filtered")
            .Steps.First(step => step.Action == BrowserActionType.Navigate).Url!;

        url.Should().Contain("needle=qanxt-no-such-value");
    }

    [Fact]
    public void A_field_labelled_search_that_is_submitted_under_no_name_gets_the_gap_not_a_probe()
    {
        // The paired refusal. A field with no name attribute is not part of any query string a
        // form sends, so there is no parameter to set; inventing one from the label is the
        // defect this replaces.
        var page = Page("/shipments", "Shipments", Field("Search", null), Element("Shipments", ElementKind.Table));

        var design = Design(page);

        design.Tests.Should().NotContain(t => t.Technique == "count-matches-filtered");
        design.Gaps.Should().Contain(gap => gap.Missing.Contains("the count under a filter"));
    }

    [Theory]
    [InlineData(NoPathBecause.ReachedByAddress, "by its address", "How discovery explores")]
    [InlineData(NoPathBecause.ClickedFromSignIn, "by clicking from the sign-in page", "by hand")]
    [InlineData(NoPathBecause.ControlNotIdentified, "shares its name with another control", "distinct accessible name")]
    [InlineData(NoPathBecause.ReachedBySubmittingAForm, "submitting a form", "drive the flow")]
    public void A_page_with_no_click_path_says_why_it_has_none(NoPathBecause why, string reason, string action)
    {
        // The demo bank's password reset was reached by clicking "Forgotten your password?" on
        // the sign-in page, and its gap said it was reached "by its address … not by clicking".
        var page = Page("/password-reset", "Reset your password", Element("Reset your password", ElementKind.Heading));

        var gap = PageTestDesigner.Design(new PageDesignContext(page, Array.Empty<NavigationHop>(), true, NoSignInNames,
                new TestingProfile(), null, why))
            .Gaps.Single(g => g.Missing.EndsWith("navigation to the page"));

        gap.Reason.Should().Contain(reason);
        gap.Action.Should().Contain(action);
    }

    [Fact]
    public void A_heading_run_together_with_its_badge_is_not_used_as_a_landmark()
    {
        // IdentitySense's monitor page: "Live Monitor" with a "Live" badge inside the heading,
        // recorded as "Live MonitorLive" and then not found when the badge changed.
        var page = Page("/monitor", "Live monitor",
            Element("Live MonitorLive", ElementKind.Heading),
            Element("Recent Completions", ElementKind.Heading),
            Element("GitHub", ElementKind.Heading));

        var shown = Design(page).Tests.SelectMany(t => t.Steps)
            .Where(s => s.Action == BrowserActionType.AssertVisible).Select(s => s.Target?.Name).ToList();

        shown.Should().NotContain("Live MonitorLive");
        shown.Should().Contain("Recent Completions");
        shown.Should().Contain("GitHub", "a brand name written in two capitals is not a join");
    }

    [Fact]
    public void A_listing_with_no_filter_records_a_gap_rather_than_a_test_that_proves_nothing()
    {
        // A field that is not a filter produces a URL the application ignores, the page
        // renders unfiltered, and the check passes without having established anything.
        var page = Page("/fleet/vehicles", "Vehicles",
            Element("Vehicles", ElementKind.Heading),
            Element("Vehicles", ElementKind.Table));

        var design = Design(page);

        design.Tests.Should().NotContain(t => t.Technique == "count-matches-filtered");
        design.Gaps.Should().Contain(gap => gap.Missing.Contains("the count under a filter"));
    }

    [Fact]
    public void A_field_that_is_not_a_filter_does_not_produce_the_filtered_count_test()
    {
        var page = Page("/customers/new", "New customer",
            Element("Customers", ElementKind.Table),
            Field("Contact e-mail", "contactEmail"));

        Design(page).Tests.Should().NotContain(t => t.Technique == "count-matches-filtered");
    }

    [Fact]
    public void The_filter_probe_replaces_a_value_already_in_the_address()
    {
        // The page's discovered URL may already carry the parameter, and two copies of it
        // is a URL whose meaning depends on the server's parsing order.
        var page = PageAt("https://app.test/shipments?q=urgent&page=2", "/shipments", "Shipments",
            Field("Search", "q"),
            Element("Shipments", ElementKind.Table));

        var filtered = Design(page).Tests.Single(t => t.Technique == "count-matches-filtered");
        var url = filtered.Steps.First(step => step.Action == BrowserActionType.Navigate).Url!;

        url.Should().Contain("q=qanxt-no-such-value");
        url.Should().NotContain("q=urgent");
        url.Should().Contain("page=2");
    }

    [Fact]
    public void Each_arithmetic_test_opens_the_page_before_asking()
    {
        var page = Page("/billing/invoices", "Invoices", Element("Invoice lines", ElementKind.Table));
        var verbs = new[]
        {
            BrowserActionType.AssertTotalsAddUp,
            BrowserActionType.AssertDisplayedCountMatches,
            BrowserActionType.AssertPercentageLineConsistent
        };

        foreach (var verb in verbs)
        {
            var test = Design(page).Tests.Single(t => t.Steps.Any(s => s.Action == verb));
            test.Steps.Select(s => s.Action).Should().ContainInOrder(BrowserActionType.Navigate, verb);
            test.Category.Should().Be(TestCategory.DataIntegrity);
        }
    }

    [Fact]
    public void The_arithmetic_tests_follow_the_profile_like_every_other_category()
    {
        var page = Page("/billing/invoices", "Invoices", Element("Invoice lines", ElementKind.Table));
        var withoutDataIntegrity = new TestingProfile
        {
            Mode = TestingMode.Custom,
            Categories = new List<TestCategory> { TestCategory.Functional, TestCategory.Accessibility }
        };

        Design(page, profile: withoutDataIntegrity).Tests
            .Should().NotContain(t => t.Technique == "totals-add-up");
    }

    // ---- business rules the owner stated ----------------------------------------------

    private const string Rules = """
        rule SURCHARGE_ON_NET
          on      /billing/invoices/new
          means   The fuel surcharge applies to the net amount, not the gross.
          expect  fuelSurcharge == netAmount * 0.085
          within  0.01

        rule CREDIT_NOTE_CAP
          on      /billing/credit-notes/{id}
          means   A credit note can never exceed the invoice it credits.
          expect  creditAmount <= invoiceTotal
        """;

    [Fact]
    public void A_rule_the_owner_stated_about_this_screen_becomes_a_test_of_its_own()
    {
        var page = Page("/billing/invoices/new", "New invoice", Element("New invoice", ElementKind.Heading));

        var test = Design(page, businessRules: Rules).Tests
            .Single(t => t.Technique == "business-rule-SURCHARGE_ON_NET");

        test.Steps.Select(s => s.Action).Should().Equal(
            BrowserActionType.Navigate, BrowserActionType.AssertBusinessRule);
        // The owner's own sentence, because that is what a failure report has to say.
        test.Name.Should().Contain("obeys SURCHARGE_ON_NET");
        test.Steps.Last().Description.Should().Be("The fuel surcharge applies to the net amount, not the gross.");
    }

    [Fact]
    public void The_rule_travels_in_the_step_so_the_worker_can_parse_it()
    {
        // The expression grammar lives in one place, in the worker. The designer carries the
        // text and never interprets it: two implementations would drift, and a rule meaning one
        // thing to the designer and another to the runner is a wrong answer with arithmetic
        // attached.
        var page = Page("/billing/invoices/new", "New invoice", Element("New invoice", ElementKind.Heading));

        var value = Design(page, businessRules: Rules).Tests
            .Single(t => t.Technique == "business-rule-SURCHARGE_ON_NET")
            .Steps.Last().Value;

        value.Should().Contain("expect  fuelSurcharge == netAmount * 0.085");
        value.Should().Contain("within  0.01");
    }

    [Fact]
    public void A_rule_about_another_screen_produces_nothing_here()
    {
        var page = Page("/fleet/drivers", "Drivers", Element("Drivers", ElementKind.Heading));

        Design(page, businessRules: Rules).Tests
            .Should().NotContain(t => t.Technique!.StartsWith("business-rule-"));
    }

    [Fact]
    public void A_rule_written_for_a_route_template_reaches_the_instances_a_run_visits()
    {
        var page = Page("/billing/credit-notes/cn-0004", "Credit note", Element("Credit note", ElementKind.Heading));

        Design(page, businessRules: Rules).Tests
            .Should().Contain(t => t.Technique == "business-rule-CREDIT_NOTE_CAP");
    }

    [Fact]
    public void A_rule_is_designed_whatever_the_page_contains()
    {
        // Unlike the arithmetic oracles, which are only emitted where discovery saw a table, a
        // stated rule is emitted on the strength of the owner saying this screen is where it
        // applies. If its fields turn out not to be there, the step must report that — a rule
        // that quietly does not run is a rule somebody is relying on and nobody is checking.
        var bare = Page("/billing/invoices/new", "New invoice", Element("New invoice", ElementKind.Heading));

        Design(bare, businessRules: Rules).Tests
            .Should().Contain(t => t.Technique == "business-rule-SURCHARGE_ON_NET");
        Design(bare, businessRules: Rules).Tests
            .Should().NotContain(t => t.Technique == "totals-add-up");
    }

    [Fact]
    public void With_no_rules_file_nothing_changes_about_what_is_designed()
    {
        var page = Page("/billing/invoices/new", "New invoice", Element("New invoice", ElementKind.Heading));

        var without = Design(page).Tests.Select(t => t.Technique).ToList();
        var withEmpty = Design(page, businessRules: "").Tests.Select(t => t.Technique).ToList();

        withEmpty.Should().Equal(without);
        without.Should().NotContain(t => t!.StartsWith("business-rule-"));
    }

    /// <summary>A machine-readable response is not a screen.
    ///
    /// Discovery used to file a JSON document in the page list, which is where DISC-003's
    /// precision failure came from, and the designer then asked a screen's questions about
    /// it: does it show its landmarks, do its colours carry meaning alone, does it pass the
    /// accessibility rules, does it lay out at tablet width, did it paint inside the budget.
    /// A JSON body has no layout for any of that to be wrong about, so each answer was noise
    /// that read as coverage — worse than a gap, because a gap is visible in the report.
    ///
    /// The response is still tested: discovery records it on the API surface, where the
    /// contract checks and the security scan reach it.</summary>
    private static DesignPage Document(string route)
        => new(Guid.NewGuid(), $"https://bank.test{route}", route, string.Empty, PageKind.Document, true, 200,
            Array.Empty<DesignElement>());

    [Fact]
    public void A_machine_readable_response_gets_no_page_tests()
    {
        Design(Document("/api/accounts/acc-1001")).Tests.Should().BeEmpty();
    }

    [Fact]
    public void A_machine_readable_response_says_why_it_has_none_rather_than_passing_over_it()
    {
        var gaps = Design(Document("/api/accounts/acc-1001")).Gaps;

        gaps.Should().HaveCount(1);
        gaps[0].Missing.Should().Contain("/api/accounts/acc-1001");
        gaps[0].Reason.Should().Contain("machine-readable");
        // Unsupported, not NotCovered: the coverage report counts these apart, because
        // nothing here is a missing test — the checks do not apply.
        gaps[0].Status.Should().Be(CoverageGapStatus.Unsupported);
    }

    [Fact]
    public void A_screen_still_gets_the_page_level_checks_the_document_does_not()
    {
        // The other direction. Without this the change above could have emptied the designer
        // for every page and both tests above would still pass.
        var screen = Page("/accounts", "Accounts", Element("My accounts", ElementKind.Heading));
        var techniques = Design(screen).Tests.Select(t => t.Technique).ToList();

        techniques.Should().Contain("page-opens");
        techniques.Should().Contain("axe-page");
        techniques.Should().Contain("colour-only");
    }

    [Fact]
    public void The_document_kind_is_what_decides_it_not_the_address()
    {
        // A screen whose address happens to sit under /api is still a screen, and a document
        // at an ordinary-looking address is still a document. The crawler decides this from
        // the response's content type; the designer must not second-guess it from the path.
        var screenUnderApi = new DesignPage(Guid.NewGuid(), "https://bank.test/api/console", "/api/console",
            "API console", PageKind.Detail, true, 200, new[] { Element("API console", ElementKind.Heading) });

        Design(screenUnderApi).Tests.Should().NotBeEmpty();
        Design(Document("/reports/summary")).Tests.Should().BeEmpty();
    }

    [Fact]
    public void Core_web_vitals_and_an_outside_outage_are_asked_where_their_categories_are_in_scope()
    {
        var page = Page("/accounts", "Accounts", Element("Accounts", ElementKind.Heading));
        var all = Design(page).Tests.ToDictionary(t => t.Technique);
        all["web-vitals"].Steps.Select(s => s.Action).Should().Contain(BrowserActionType.AssertWebVitals);
        all["survives-third-party-failure"].Steps.Select(s => s.Action).Should().Contain(BrowserActionType.AssertSurvivesThirdPartyFailure);

        var smokeOnly = Design(page, profile: new TestingProfile { Mode = TestingMode.Custom, Categories = new() { TestCategory.Smoke } })
            .Tests.Select(t => t.Technique).ToList();
        smokeOnly.Should().NotContain("web-vitals").And.NotContain("survives-third-party-failure");
        all["every-width"].Steps.Select(s => s.Action).Should().Contain(BrowserActionType.AssertLayoutAcrossWidths);
        smokeOnly.Should().NotContain("every-width");
    }
}
