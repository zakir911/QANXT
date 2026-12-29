using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using QaNxt.Application.Contracts;
using QaNxt.Domain.Enums;

namespace QaNxt.Application.Forms;

/// <summary>A discovered page, as the page designer needs it.</summary>
public sealed record DesignPage(
    Guid Id, string Url, string Route, string Title, PageKind Kind, bool RequiresAuthentication, int? HttpStatus,
    IReadOnlyList<DesignElement> Elements,
    /// <summary>The account this screen was reached as, where only one account reached it;
    /// null when the primary crawl reached it, which is every screen on an application with
    /// one account configured.</summary>
    string? ReachedAsAccount = null,
    /// <summary>The accounts discovery read this screen as in a browser, by their configured
    /// names (and the primary under its own label). Empty when only one account looked.</summary>
    IReadOnlyList<string>? ShownToAccounts = null);

/// <summary>A discovered element with the locator discovery recorded for it.</summary>
/// <param name="Name">What a person reads: the accessible name, else the text, else the label.</param>
/// <param name="FieldName">The control's own name attribute, which is what a form submits it
/// under and so the only thing a query parameter can be called. Null for a control that has
/// none, and for every element that is not a form control.</param>
/// <param name="Enabled">False for a control discovery saw disabled, natively or by
/// aria-disabled="true".</param>
public sealed record DesignElement(Guid Id, ElementKind Kind, string Name, bool Visible, LocatorDescriptor Locator,
    string? FieldName = null, bool Enabled = true);

/// <summary>One click on the way to a page: from which page, on which control.</summary>
public sealed record NavigationHop(DesignPage From, DesignElement Control, DesignPage To);

public sealed record PageDesignContext(
    DesignPage Page,
    /// <summary>The clicks from the first page after sign-in to this one, as discovery made
    /// them; empty when discovery reached the page only by its address.</summary>
    IReadOnlyList<NavigationHop> Path,
    bool HasSignIn,
    /// <summary>Names shown on the sign-in page, which therefore prove nothing about being signed in.</summary>
    IReadOnlySet<string> SignInPageNames,
    TestingProfile Profile,
    /// <summary>Business rules the application's owner stated, already read into blocks. Empty
    /// when no rules file is configured, which is the normal case: everything else the designer
    /// emits asks a question the application answers about itself.</summary>
    IReadOnlyList<BusinessRuleBlock>? BusinessRules = null,
    /// <summary>Why <see cref="Path"/> is empty, where something other than "discovery typed the
    /// address" is known. Without it the gap said every page with no path was reached by its
    /// address, which was false of a page clicked to from the sign-in page and of one whose
    /// control could not be told apart from another of the same name.</summary>
    NoPathBecause NoPath = NoPathBecause.ReachedByAddress,
    /// <summary>Whether the account that alone reached this page is configured, so its tests
    /// can sign in as it rather than becoming a gap.</summary>
    bool RunAsReachedAccount = false,
    /// <summary>UIV-017: the other screens' routes and titles, so a title shared with another
    /// screen can be named. Null when the caller has none, and the title is then only asked to exist.</summary>
    IReadOnlyList<(string Route, string Title)>? OtherPages = null,
    /// <summary>The journey steps to complete before arriving at this page, when it is reached
    /// only through one (<see cref="WizardChains.StepsLeadingToPage"/>). Null for almost every
    /// page, and then every test opens the page's address exactly as before.</summary>
    IReadOnlyList<WizardStep>? StepsToReachThisPage = null);

/// <summary>What discovery knows about how it reached a page it has no click path for.</summary>
public enum NoPathBecause
{
    /// <summary>A listed route, the sitemap or the start page: nothing was clicked.</summary>
    ReachedByAddress,
    /// <summary>Clicked to from the sign-in page, which a signed-in test does not start on.</summary>
    ClickedFromSignIn,
    /// <summary>Clicked to, but the control pressed could not be told apart from another.</summary>
    ControlNotIdentified,
    /// <summary>Reached by submitting a form, which a click path cannot fill.</summary>
    ReachedBySubmittingAForm
}

public sealed record PageDesign(IReadOnlyList<DesignedTest> Tests, IReadOnlyList<DesignedGap> Gaps);

/// <summary>Designs the page-level tests for one discovered page: that it opens and shows its
/// content, that a user reaches it through the application's own navigation, that a
/// signed-out visitor cannot see it, and the page-wide accessibility, load-time and
/// screen-size checks.
///
/// The form engine covers what a page's forms do; this covers every page, including the
/// many with no form at all, which used to get no test. Like the form engine it is
/// deterministic, invents no locator (every assertion targets an element discovery saw),
/// and asserts nothing whose text is likely to change between visits.</summary>
public static class PageTestDesigner
{
    /// <summary>The technique of a journey inferred from discovery's click path to a page (E2E-014).</summary>
    public const string InferredJourneyTechnique = "navigation";

    /// <summary>A control that, pressed, asks the browser for a permission (MOB-013). Kept in step with ASKING_CONTROL in the worker's permission oracle.</summary>
    private static readonly System.Text.RegularExpressions.Regex AsksForPermission = new(
        @"\b(?:use my location|my location|locate|near me|current location|location|camera|scan|take a photo|photo|notifications?|notify|enable alerts)\b",
        System.Text.RegularExpressions.RegexOptions.IgnoreCase);

    // Text with digits is usually data (a balance, a date, a count), and greetings carry the
    // user's name: neither identifies the page from one visit to the next.
    private static readonly Regex Volatile = new(@"\d|welcome|hello|hi,|good (morning|afternoon|evening)|loading|please wait", RegexOptions.IgnoreCase);
    // Pages a bank or shop shows to anyone; a signed-out visitor seeing them is not a defect.
    private static readonly Regex PublicPage = new(@"contact|locate|locator|branch|atm|about|privacy|cookie|terms|faq|help|support|register|sign ?up|forgot|reset|disclaimer|sitemap|career|news|press|legal|security tips|grievance",
        RegexOptions.IgnoreCase);

    /// <summary>
    /// A page reached only by completing a journey is opened by completing it.
    ///
    /// Every page test opened the page's own address. On a journey that keeps its progress on the
    /// server, a later page's address opened by a test that has completed nothing redirects to
    /// the first page — so on a twelve-page loan application the "opens", accessibility and
    /// layout tests of pages two to twelve each ran against page one and were reported as the
    /// later page. That is a pass that observed nothing, or a failure filed against the wrong
    /// screen, and either is worse than no test.
    ///
    /// So the first time a test opens this page's address, that one step becomes the journey:
    /// open page one, complete each page before this one, and confirm the browser arrived. A
    /// journey that cannot be driven leaves the tests out and says why, rather than letting them
    /// test the first page under this page's name. A later step that opens the address again —
    /// signed out, say — is left as it is, because the question there is what that address does.
    /// </summary>
    private static PageDesign ThroughTheJourney(PageDesignContext ctx, PageDesign design)
    {
        if (ctx.StepsToReachThisPage is not { Count: > 0 } before) return design;
        var name = PageName(ctx.Page);
        var prologue = FormTestDesigner.JourneyPrologue(before, ctx.Page.Url, name);
        if (prologue is null)
        {
            return new PageDesign(Array.Empty<DesignedTest>(), design.Gaps.Append(new DesignedGap(TestCategory.Functional, null,
                $"{ctx.Page.Route}: page-level tests",
                $"This page is reached only by completing {QaNxt.Application.Text.Say.Count(before.Count, "earlier page")}, and one of them could not be filled with values it accepts, "
                + "so a test could not arrive here. Opened directly, its address shows whatever the application shows someone who has not completed the journey.",
                "Check the earlier pages' required fields have a value the application accepts (a stated rule or a test data set), and generate again.",
                CoverageGapStatus.NotCovered)).ToList());
        }

        var tests = design.Tests.Select(test =>
        {
            var at = test.Steps.ToList().FindIndex(step => step.Action == BrowserActionType.Navigate && step.Url == ctx.Page.Url);
            if (at < 0) return test;
            var steps = test.Steps.Take(at).Concat(prologue).Concat(test.Steps.Skip(at + 1)).ToList();
            return test with { Steps = steps };
        }).ToList();
        return design with { Tests = tests };
    }

    public static PageDesign Design(PageDesignContext ctx)
    {
        var design = ThroughTheJourney(ctx, DesignAsAnyone(ctx));
        return ctx.Page.ReachedAsAccount is { Length: > 0 } account && ctx.RunAsReachedAccount
            ? design with { Tests = design.Tests.Select(t => t with { RunAsAccount = account }).ToList() }
            : design;
    }

    /// <summary>UIV-029: the page's UI checks that measure the whole screen as drawn, which
    /// say the same thing whichever account is looking and so can be asked as each one. A check
    /// built from the primary account's own controls (a content check, a focus order, a link
    /// list) is not copied: another account may rightly be shown different controls.</summary>
    public static readonly IReadOnlySet<string> WholeScreenChecks = new HashSet<string>(StringComparer.Ordinal)
    {
        "resources-load", "axe-page", "colour-only", "structure-coded", "every-width", "text-200"
    };

    /// <summary>UIV-029: copies of a screen's whole-screen UI checks, run as every other account
    /// discovery saw the screen as and a test can sign in as. A test that already carries an
    /// account, which is every test of a screen only another account reached, is not copied: it is
    /// tested as that account already. Each copy has its own key, so its result and history are
    /// its own.</summary>
    public static IReadOnlyList<DesignedTest> AsEachAccount(PageDesign design, DesignPage page, Func<string, bool> canRunAs)
    {
        if (page.ShownToAccounts is not { Count: > 0 } shown) return Array.Empty<DesignedTest>();
        var accounts = shown.Select(a => a.Trim()).Where(a => a.Length > 0 && canRunAs(a)).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        return design.Tests
            .Where(t => t.RunAsAccount is null && (WholeScreenChecks.Contains(t.Technique) || t.Technique.StartsWith("viewport:", StringComparison.Ordinal)))
            .SelectMany(t => accounts.Select(account => t with
            {
                Key = "page:" + Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes($"{t.Key}|as|{account.ToLowerInvariant()}")))[..32].ToLowerInvariant(),
                Name = Truncate($"{t.Name} (as {account})", 300),
                RunAsAccount = account,
                Tags = t.Tags.Append("as-each-account").ToList()
            }))
            .ToList();
    }

    private static PageDesign DesignAsAnyone(PageDesignContext ctx)
    {
        var tests = new List<DesignedTest>();
        var gaps = new List<DesignedGap>();
        var page = ctx.Page;
        var profile = ctx.Profile;

        // A machine-readable response is not a screen, and every test below asks a question
        // about a screen: does it show its landmarks, do the colours carry meaning on their
        // own, does it pass the accessibility rules, does it lay out at tablet width, did it
        // paint inside the budget. None of that is answerable about a JSON body, so the
        // answers were noise — and noise that reads as coverage, which is worse than a gap,
        // because a gap is at least visible in the report.
        //
        // This is a backstop, not the main defence, and it would be dishonest to present it
        // as one: the crawler now keeps a document out of the page list entirely, so no
        // current worker sends one here. It is kept because `kind` is part of the ingest wire
        // contract rather than an internal detail — the control plane is not version-locked to
        // the worker, and a response the crawler does not yet recognise as a document (XML,
        // CSV) could still arrive as a page. The cost of being wrong once was a full page
        // suite against every JSON body an application serves.
        if (page.Kind == PageKind.Document)
        {
            // Recorded rather than passed over in silence: a reader comparing the page list
            // against the test list is owed the reason a page has no page tests. The status is
            // Unsupported, which the coverage report counts apart from NotCovered, because
            // nothing here is a missing test — the checks do not apply.
            gaps.Add(new DesignedGap(TestCategory.Smoke, null, $"{page.Route}: page-level checks",
                "This address answers with a machine-readable body rather than a screen, so the "
                + "page checks — accessibility, colour, screen sizes, load budget, navigation — have "
                + "no layout to ask about. It is covered as an API endpoint, where the contract "
                + "checks and the security scan reach it.",
                "Nothing to do: if this address is meant to render a screen, the application is "
                + "answering with the wrong content type.", CoverageGapStatus.Unsupported));
            return new PageDesign(tests, gaps);
        }

        // A screen only another account reached is a gap, not a suite.
        //
        // Discovery maps the application as more than one account, and a screen one role is
        // shown and another is refused is the point of doing so. Execution signs in as the one
        // identity configured for it, so a suite designed from an administrator's screen runs
        // as whoever that is and reports every control on it missing.
        //
        // Measured on the demo bank: nine screens were reached only as `teller duarte` or
        // `supervisor vance`, and 71 of that run's failures read "No element matched
        // testId=adjust-account". They are classified as test problems rather than filed
        // against the application, so nothing false was reported — but the screens counted as
        // covered and 71 lines of a report said nothing about the application at all. A named
        // gap is worth more than a suite that can only fail.
        //
        // Not Unsupported, like the document above, but NotCovered: these checks do apply to
        // this screen and a different execution identity would answer them. The security scan
        // already reaches it as each account, which is where the bank's two planted
        // administrative defects are found.
        if (page.ReachedAsAccount is { Length: > 0 } account && !ctx.RunAsReachedAccount)
        {
            gaps.Add(new DesignedGap(TestCategory.Functional, null, $"{page.Route}: page-level tests",
                $"Discovery reached this screen only as {account}, and no other account was shown "
                + "it. Tests run as the identity configured for execution, which is refused this "
                + "screen, so a suite designed from its controls could only report them missing.",
                $"Add {account} as one of the application's sign-in accounts and generate again to test this screen as them, or confirm "
                + "the restriction is intended — the security scan already compares what each "
                + "account is shown.", CoverageGapStatus.NotCovered));
            return new PageDesign(tests, gaps);
        }

        var name = PageName(page);
        var landmarks = Landmarks(page, ctx.SignInPageNames);
        var open = new DesignedStep(BrowserActionType.Navigate, $"Open {name}", Url: page.Url);
        var atRoute = new DesignedStep(BrowserActionType.AssertUrl, $"Confirm the address is {page.Route}", Expected: UrlFragment(page));

        DesignedTest Test(TestCategory category, string technique, string title, string objective, string expected,
            IReadOnlyList<DesignedStep> steps, TestPriority priority, string preconditions, string? evidence = null) => new()
        {
            Key = Key(page.Id, category, technique),
            Name = Truncate($"{name}: {title}", 300),
            Category = category,
            Technique = technique,
            Priority = priority,
            Risk = priority switch
            {
                TestPriority.Critical => RiskLevel.Critical, TestPriority.High => RiskLevel.High,
                TestPriority.Low => RiskLevel.Low, _ => RiskLevel.Medium
            },
            Objective = objective,
            Preconditions = preconditions,
            Expected = expected,
            Steps = steps,
            CoverageKeys = new[] { $"page:{page.Id:N}", $"category:{TestingProfile.CategoryKey(category)}" },
            EvidenceRequirements = evidence ?? "Screenshot on failure, network log, console log.",
            Tags = new[] { "page", $"page-kind:{page.Kind.ToString().ToLowerInvariant()}" }
        };

        var signedIn = ctx.HasSignIn && page.RequiresAuthentication ? "The test account is signed in. " : string.Empty;

        // ---- Opens and shows its content --------------------------------------------------
        if (profile.Includes(TestCategory.Smoke))
        {
            var steps = new List<DesignedStep>
            {
                open, new(BrowserActionType.AssertNoServerError, "Confirm the page answered without a server error"),
                // A page can answer 404 with an ordinary-looking body and pass everything that
                // reads only what is drawn, so the status of the page itself is asked here.
                new(BrowserActionType.AssertResourcesLoad, "Confirm the page itself answered successfully", Value: "{\"resources\":false}"),
                atRoute
            };
            steps.AddRange(landmarks.Select(l => new DesignedStep(BrowserActionType.AssertVisible, $"Confirm \"{l.Name}\" is shown", l.Locator)));
            tests.Add(Test(TestCategory.Smoke, "page-opens", "opens and shows its content",
                $"{name} loads at {page.Route} and shows what discovery saw on it.",
                landmarks.Count > 0
                    ? $"The page opens without a server error and shows {string.Join(", ", landmarks.Select(l => $"\"{l.Name}\""))}."
                    : "The page opens without a server error at its address.",
                steps, page.Kind == PageKind.Dashboard ? TestPriority.Critical : TestPriority.High, $"{signedIn}{name} exists at {page.Route}."));
            if (landmarks.Count == 0)
                gaps.Add(new DesignedGap(TestCategory.Smoke, null, $"{name}: content check",
                    "Discovery saw no stable heading or control on this page to look for, so the test checks only that it opens.",
                    "Add a test id or a heading to the page, or add an assertion to the test by hand.", CoverageGapStatus.PartiallyCovered));
        }

        // ---- Loads its own files -----------------------------------------------------------
        // A page whose script, stylesheet or logo is missing still opens: the missing script is
        // a button that does nothing, the missing stylesheet a page drawn as plain text, and the
        // server reports nothing wrong. Its own origin only; a third-party file failing is as
        // often the test machine's network, and the check says so by not asking.
        if (profile.Includes(TestCategory.Smoke))
        {
            tests.Add(Test(TestCategory.Smoke, "resources-load", "loads every script, stylesheet and image of its own",
                $"Every script, stylesheet, font and image {name} asks for from its own site loads.",
                "No file the page asks for from its own site answers an error or fails to arrive, and no image is drawn broken.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertResourcesLoad, "Confirm every file of the page's own loaded", Value: "{\"document\":false}") },
                TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}.",
                "Each file that did not load, with its address and what it answered."));
        }

        // ---- Every link it shows leads somewhere -------------------------------------------
        // A link to an address that no longer exists opens nothing a person can use, and the
        // page showing it raises no error. Asked only where discovery saw a link on the page.
        // The worker requests each link to the page's own site once, follows redirects, and
        // calls one broken only on 404, 410 or a server error: a refusal can be correct for
        // this account. Links that sign out or delete are never requested.
        if (profile.Includes(TestCategory.Smoke) && page.Elements.Any(e => e.Kind == ElementKind.Link && e.Visible))
        {
            tests.Add(Test(TestCategory.Smoke, "links-resolve", "has no link to an address that does not exist",
                $"Every link {name} shows to its own site leads to a page that exists.",
                "No link on the page to its own site answers 404, 410 or a server error.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertResourcesLoad, "Confirm every link the page shows to its own site leads somewhere",
                    Value: "{\"document\":false,\"resources\":false,\"links\":true}") },
                TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}.",
                "Each link that led nowhere, with its text, its address and what it answered."));
        }

        // ---- A control drawn as disabled does nothing ------------------------------------
        // FUN-010. Asked only where discovery saw a visible link, button, tab or menu disabled.
        // The worker tries only controls marked aria-disabled, because the browser keeps a
        // natively disabled one inert by itself, and intercepts every write while it does.
        if (profile.Includes(TestCategory.Functional)
            && page.Elements.Any(e => !e.Enabled && e.Visible && e.Kind is ElementKind.Link or ElementKind.Button or ElementKind.Tab or ElementKind.Menu))
        {
            tests.Add(Test(TestCategory.Functional, "disabled-inert", "does nothing when a control drawn as disabled is used",
                $"Every control {name} marks as disabled stays inert when clicked or pressed with Enter.",
                "No control marked aria-disabled navigates, sends a write, or opens a dialog or window when clicked or pressed.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertDisabledControlsInert, "Click and press each control marked as disabled, and confirm none acts") },
                TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}.",
                "Each control that acted, how it was used, and what it did; writes are stopped before they reach the server."));
        }

        // ---- Reached through the application's own navigation (end to end) ---------------
        if (profile.Includes(TestCategory.Workflow))
        {
            if (ctx.Path.Count > 0)
            {
                var start = ctx.Path[0].From;
                var steps = new List<DesignedStep> { new(BrowserActionType.Navigate, $"Open {PageName(start)}", Url: start.Url) };
                foreach (var hop in ctx.Path)
                    steps.Add(new(BrowserActionType.Click, $"Press \"{hop.Control.Name}\" on {PageName(hop.From)}", hop.Control.Locator));
                // A journey that ends on one record's screen opens whichever record its last
                // control leads to on the day, and on a live list that is not the one discovery
                // saw. IdentitySense's "View" on the first row of recent verifications led to a
                // newer record than the one recorded, and the test reported the application wrong.
                // So the journey is held to the screen's shape, not to one record.
                var shape = RecordShape(UrlFragment(page));
                steps.Add(shape is null ? atRoute
                    : new DesignedStep(BrowserActionType.AssertUrl, $"Confirm the address is {shape}", Expected: shape));
                // SAN-006: the parameters the journey carries to this screen arrive with it. A
                // record's reference among them is left out, for the same reason as above.
                steps.AddRange(CarriedParameters(page).Select(pair =>
                    new DesignedStep(BrowserActionType.AssertUrl, $"Confirm the address still carries {pair}", Expected: pair)));
                // And a landmark that names the record ("Verification 554376799327") belongs to
                // that record, not to the screen.
                var recordIds = UrlFragment(page).Split('/').Where(segment => RecordSegment.IsMatch(segment)).ToList();
                steps.AddRange(landmarks
                    .Where(l => !recordIds.Any(id => l.Name.Contains(id, StringComparison.OrdinalIgnoreCase)))
                    .Select(l => new DesignedStep(BrowserActionType.AssertVisible, $"Confirm \"{l.Name}\" is shown", l.Locator)));
                var route = string.Join(" → ", ctx.Path.Select(h => $"\"{h.Control.Name}\""));
                tests.Add(Test(TestCategory.Workflow, InferredJourneyTechnique, $"is reached from {PageName(start)} through {route}",
                    $"A user reaches {name} by clicking through the application, as discovery did, rather than by typing its address.",
                    shape is null ? $"Each control is there and leads on; {name} opens at {page.Route}."
                        : $"Each control is there and leads on to a record's screen at {shape}.",
                    steps, TestPriority.High, $"{signedIn}The journey starts on {PageName(start)}."));
            }
            else if (page.Kind != PageKind.Login)
            {
                var (reason, action) = ctx.NoPath switch
                {
                    NoPathBecause.ClickedFromSignIn => (
                        "Discovery reached this page by clicking from the sign-in page. Tests start signed in, so that path is not one they can take, and no path from inside the application was seen.",
                        "Test the link from the sign-in page by hand, or, if users also reach this page from inside the application, discover again with navigation controls clicked."),
                    NoPathBecause.ReachedBySubmittingAForm => (
                        "Discovery reached this page by filling in and submitting a form. A click path can press the button but cannot fill the form, so replaying it would test the screen before this one.",
                        "The form's own tests drive the flow to this page with its fields filled; test the navigation here by hand if it matters on its own."),
                    NoPathBecause.ControlNotIdentified => (
                        "Discovery reached this page by clicking, but the control it pressed shares its name with another control on the same page that leads somewhere else, so which one it was is not known.",
                        "Give the control a test id or a distinct accessible name, and discover again."),
                    _ => (
                        "Discovery reached this page by its address (a listed route, the sitemap or the start page), not by clicking, so no click path is known.",
                        "If users reach it through a menu, set \"How discovery explores\" to also click navigation controls and discover again.")
                };
                gaps.Add(new DesignedGap(TestCategory.Workflow, null, $"{name}: navigation to the page",
                    reason, action, CoverageGapStatus.PartiallyCovered));
            }
        }

        // ---- Not shown to a signed-out visitor --------------------------------------------
        var looksPublic = PublicPage.IsMatch(page.Route) || PublicPage.IsMatch(page.Title);
        if (profile.Includes(TestCategory.Security) && ctx.HasSignIn && page.RequiresAuthentication && !looksPublic && landmarks.Count > 0)
        {
            var steps = new List<DesignedStep>
            {
                open,
                new(BrowserActionType.ClearCookies, "Sign out by clearing the session (cookies and storage)"),
                new(BrowserActionType.Navigate, $"Open {name} again, signed out", Url: page.Url)
            };
            steps.AddRange(landmarks.Select(l => new DesignedStep(BrowserActionType.AssertHidden, $"Confirm \"{l.Name}\" is not shown", l.Locator)));
            tests.Add(Test(TestCategory.Security, "access-control", "is not shown to a signed-out visitor",
                $"{name} is behind the sign-in: a visitor without a session is sent away or refused, not shown the page.",
                "Without a session the page's content is not shown.", steps, TestPriority.High,
                $"{signedIn}The page is meant for signed-in users only."));
        }

        // ---- Back after signing out (SEC-062): the page must not come back from the browser's copy --
        if (profile.Includes(TestCategory.Security) && ctx.HasSignIn && page.RequiresAuthentication && !looksPublic
            && page.Elements.Any(e => e.Kind is ElementKind.Button or ElementKind.Link
                && System.Text.RegularExpressions.Regex.IsMatch(e.Name ?? "", @"^(sign|log)\s?-?\s?out\b|^(sign|log) me out\b",
                    System.Text.RegularExpressions.RegexOptions.IgnoreCase)))
            tests.Add(Drive(TestCategory.Security, "back-after-sign-out", "is not shown again by the Back button after signing out",
                $"After signing out from {name}, pressing the browser's Back button does not show {name} again: not from the server, and not from the browser's own copy.",
                "Back after signing out shows the sign-in or another public page, not the private content. A page with no sign-out control on it, or a sign-out that does not visibly happen, reaches no verdict.",
                BrowserActionType.AssertBackAfterSignOut, "Read the page, sign out, press Back, and reload", "The private lines still on screen after Back, and after a reload."));

        // ---- Page-wide checks ----------------------------------------------------------------
        if (profile.Includes(TestCategory.Accessibility))
        {
            var descriptor = JsonSerializer.Serialize(new { failOn = "serious" }, JsonDefaults.Options);
            tests.Add(Test(TestCategory.Accessibility, "axe-page", "has no serious automated accessibility violations",
                "The page passes the automated WCAG rules axe-core can check. Automated rules cover part of accessibility, not all of it.",
                "No serious or critical violation is reported for the page.",
                new List<DesignedStep> { open, new(BrowserActionType.CheckAccessibility, "Run the accessibility rules on the page", Value: descriptor) },
                TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}.", "axe-core results (violations, incomplete, passes), screenshot."));
        }

        // ---- Audit P2/P3 page checks ---------------------------------------------------------
        var hasControls = page.Elements.Any(e => e.Kind is ElementKind.Link or ElementKind.Button or ElementKind.TextInput or ElementKind.NumberInput
            or ElementKind.Select or ElementKind.Checkbox or ElementKind.Radio or ElementKind.Tab or ElementKind.Menu or ElementKind.PasswordInput);
        var hasFields = page.Elements.Any(e => e.Kind is ElementKind.TextInput or ElementKind.DateInput or ElementKind.Select or ElementKind.TextArea);
        if (profile.Includes(TestCategory.Accessibility))
        {
            if (hasFields)
                tests.Add(Test(TestCategory.Accessibility, "personal-autocomplete", "says what each field about the user holds (WCAG 1.3.5)",
                    $"Every field on {name} asking for the user's name, email, phone, address or date of birth carries the autocomplete purpose for it.",
                    "Each such field has a specific autocomplete value, not none, \"on\" or \"off\".",
                    new List<DesignedStep> { open, new(BrowserActionType.AssertPersonalAutocomplete, "Read each personal field's autocomplete purpose") },
                    TestPriority.Low, $"{signedIn}{name} exists at {page.Route} and has fields.", "Each personal field, its label and the purpose it lacks."));
            tests.Add(Test(TestCategory.Accessibility, "text-spacing", "keeps its text whole with wider text spacing (WCAG 1.4.12)",
                $"With the line, letter, word and paragraph spacing WCAG 1.4.12 lets a reader set, no text on {name} that was whole is cut off.",
                "No piece of text clipped by its box that was not clipped before.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertTextSpacingHolds, "Apply the WCAG 1.4.12 spacing and look for text cut off") },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "Each piece of text cut off."));
            if (hasControls)
            {
                tests.Add(Test(TestCategory.Accessibility, "skip-link", "has a skip link that moves focus past the navigation (WCAG 2.4.1)",
                    $"Where the first control on {name} is a skip link, it points at something on the page and pressing it moves the keyboard past the navigation.",
                    "The skip link's target exists, and the next Tab after pressing it lands inside the main content.",
                    new List<DesignedStep> { open, new(BrowserActionType.AssertSkipLinkWorks, "Press the skip link and Tab once") },
                    TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "The first control, its target, and where focus landed."));
                tests.Add(Test(TestCategory.Accessibility, "target-size", "has controls large enough to press (WCAG 2.5.8)",
                    $"Every control on {name} is at least 24 by 24 pixels, or far enough from the next one, apart from links inside a sentence.",
                    "No control smaller than 24 by 24 pixels within 12 pixels of another control.",
                    new List<DesignedStep> { open, new(BrowserActionType.AssertTargetSize, "Measure each control and its neighbours") },
                    TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "Each control too small, with its size."));
                tests.Add(Test(TestCategory.Usability, "specific-control-names", "names its links and buttons by what they do",
                    $"No link or button on {name} is named only \"Click here\", \"Read more\", \"Submit\" or \"OK\" with nothing that says more.",
                    "Every control's visible or accessible name says what it does or where it goes.",
                    new List<DesignedStep> { open, new(BrowserActionType.AssertSpecificControlNames, "Read each control's name") },
                    TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "Each vaguely named control and how often it appears."));
            }
        }
        if (profile.Includes(TestCategory.Visual))
        {
            tests.Add(Test(TestCategory.Visual, "dark-mode", "stays readable in dark mode",
                $"Where {name} offers a dark colour scheme, every text in it meets WCAG contrast.",
                "With the browser asking for dark mode, axe-core reports no colour-contrast violation.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertDarkModeReadable, "Reload in dark mode and check contrast") },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "The elements failing contrast in dark mode."));
            tests.Add(Test(TestCategory.Visual, "one-format-per-kind", "writes each kind of value one way",
                $"Dates on {name} share one format, and so do amounts of money.",
                "One date format and one money format on the page.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertOneFormatPerKind, "Read the dates and amounts and their formats") },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "An example of each format found."));
            if (page.Elements.Any(e => e.Kind == ElementKind.Image))
                tests.Add(Test(TestCategory.Visual, "images-sound", "shows every image whole and in proportion",
                    $"Every image on {name} loads and is drawn at its own shape, unless the page crops or fits it on purpose.",
                    "No image fails to load, and none is drawn more than 5% out of its own proportions.",
                    new List<DesignedStep> { open, new(BrowserActionType.AssertImagesSound, "Load each image and compare its drawn and natural shape") },
                    TestPriority.Low, $"{signedIn}{name} exists at {page.Route} and shows an image.", "Each image broken or stretched."));
            var others = (ctx.OtherPages ?? Array.Empty<(string Route, string Title)>())
                .Where(o => o.Route != page.Route && !string.IsNullOrWhiteSpace(o.Title))
                .Select(o => new { route = o.Route, title = o.Title }).ToList();
            tests.Add(Test(TestCategory.Visual, "own-title", "has a title of its own and a site icon",
                $"{name} has a title, not the same one as another screen, and the site's icon answers.",
                "A non-empty title no other screen uses, and an icon that is not missing or a web page.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertOwnTitle, "Read the title and request the site icon",
                    Value: JsonSerializer.Serialize(new { others }, JsonDefaults.Options)) },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "The title, the screens sharing it, and the icon's answer."));
        }
        if (profile.Includes(TestCategory.Usability))
            tests.Add(Test(TestCategory.Usability, "leads-somewhere", "gives the user a way onward",
                $"{name} has at least one link or control, so a person who arrives is not left with only the browser's Back button.",
                "At least one link to another address, or one enabled control.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertLeadsSomewhere, "Count the links and controls") },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "The links and controls found."));

        // ---- Controls on the page, driven as a person drives them (P2/P3) -----------------------
        bool Has(params ElementKind[] kinds) => page.Elements.Any(e => kinds.Contains(e.Kind));
        DesignedTest Drive(TestCategory category, string technique, string title, string objective, string expected, BrowserActionType action, string step, string evidence, string? value = null)
            => Test(category, technique, title, objective, expected, new List<DesignedStep> { open, new(action, step, Value: value) },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", evidence);
        if (profile.Includes(TestCategory.Functional))
        {
            if (Has(ElementKind.Radio))
                tests.Add(Drive(TestCategory.Functional, "radio-exclusive", "keeps one answer in each radio group",
                    $"Choosing one option and then another in each radio group on {name} leaves only the second chosen.",
                    "Exactly one option chosen in each group, the last one pressed.", BrowserActionType.AssertRadioGroupsExclusive,
                    "Choose two options in turn in each radio group", "Each group and how many options it left chosen."));
            if (Has(ElementKind.Checkbox) && (Has(ElementKind.Table) || page.Kind is PageKind.List))
                tests.Add(Drive(TestCategory.Functional, "select-all", "has a select-all box that follows its rows",
                    $"Ticking the select-all box on {name} ticks every row, unticking a row shows a partial selection, and unticking it clears them.",
                    "All rows follow the box both ways, and a partial selection is not shown as all.", BrowserActionType.AssertSelectAllFollows,
                    "Tick and untick the select-all box and one row", "The rows left out of step."));
            if (Has(ElementKind.Select))
                tests.Add(Drive(TestCategory.Functional, "option-lists", "offers each choice once in its drop-down lists",
                    $"No drop-down list on {name} offers the same choice twice or a choice with no text.",
                    "Every option label appears once, and only a leading placeholder is blank.", BrowserActionType.AssertOptionListsClean,
                    "Read each drop-down list's options", "Each repeated or empty choice."));
            if (Has(ElementKind.Select, ElementKind.TextInput))
                tests.Add(Drive(TestCategory.Functional, "multi-value", "adds and removes values, and says when a search matches nothing",
                    $"A multi-select on {name} keeps two values chosen and lets one be removed; a combobox shows no suggestions, and says so, for text that matches nothing.",
                    "Two values kept, one removed; no suggestion for \"zqxjv\" and a no-results message.", BrowserActionType.AssertMultiValueControls,
                    "Choose and remove values, and type text that matches nothing", "What each control kept or suggested."));
            if (Has(ElementKind.DateInput) || page.Elements.Any(e => e.Kind == ElementKind.Button && Regex.IsMatch(e.Name, "date|calendar", RegexOptions.IgnoreCase)))
                tests.Add(Drive(TestCategory.Functional, "date-picker", "fills the date picked in its calendar",
                    $"Picking a day in a calendar on {name} puts that day in its field, and a disabled day cannot be picked.",
                    "The field holds the 15th after the 15th is picked; pressing a disabled day changes nothing.", BrowserActionType.AssertDatePickerAgrees,
                    "Open the calendar, pick the 15th, then press a disabled day", "The field's value after each."));
            if (page.Kind is PageKind.List or PageKind.Dashboard)
                tests.Add(Drive(TestCategory.Functional, "reorder", "reorders its list by dragging and keeps the order",
                    $"Dragging an item on {name} moves it, and, where writes are allowed, the new order is kept after a reload.",
                    "The order changes after the drag; with writes allowed it is the same after a reload.", BrowserActionType.AssertReorderWorks,
                    "Drag the first item onto the third, then reload", "The order before, after and after the reload."));
            if (Has(ElementKind.Dialog, ElementKind.Button))
                tests.Add(Drive(TestCategory.Functional, "dialog-close", "closes its dialog every usual way and blocks the page behind",
                    $"The dialog {name} opens closes with Escape, its × and its Cancel, and the page behind it cannot be clicked while it is open.",
                    "Each way closes it; the control behind is covered while it is open.", BrowserActionType.AssertDialogsCloseAndBlock,
                    "Open the dialog, try the page behind, and close it each way", "Each way that failed."));
            if (page.Kind is PageKind.Detail or PageKind.Form or PageKind.Settings or PageKind.Report)
                tests.Add(Drive(TestCategory.Functional, "breadcrumbs", "has a breadcrumb that leads to each level above",
                    $"Each link in the breadcrumb on {name} opens.", "Every breadcrumb link answers below 400.", BrowserActionType.AssertBreadcrumbsLead,
                    "Request each breadcrumb link", "Each level and its answer."));
        }
        // ---- Actions on a record (FUN-037, FUN-035): they write, so the worker asks only when writes are allowed --
        if (page.Kind is PageKind.Detail && profile.Includes(TestCategory.Functional))
        {
            bool Offers(string pattern) => page.Elements.Any(e => e.Kind is ElementKind.Button or ElementKind.Link
                && System.Text.RegularExpressions.Regex.IsMatch(e.Name ?? "", pattern, System.Text.RegularExpressions.RegexOptions.IgnoreCase));
            if (Offers(@"^(duplicate|copy|clone|make a copy)\b"))
                tests.Add(Drive(TestCategory.Functional, "duplicate-record", "makes a full copy when the record is duplicated, leaving the original unchanged",
                    $"Duplicating the record on {name} makes a new record at a new address showing everything the original shows, and the original is unchanged.",
                    "The copy shows every line of the original (its id and times aside) and the original still shows all of them. Without writes allowed the test reaches no verdict.",
                    BrowserActionType.AssertDuplicateMakesCopy, "Duplicate the record, read the copy, and reopen the original", "Lines missing from the copy or changed on the original."));
            if (Offers(@"^(delete|remove|archive|move to (trash|bin))\b"))
                tests.Add(Drive(TestCategory.Functional, "delete-restore", "brings a deleted record back whole when it is restored",
                    $"The record on {name} is deleted, then restored by Undo, Restore or from the trash, and its address shows everything it showed before.",
                    "The address answers and shows every line it showed. A delete with nothing to restore it, or writes not allowed, reaches no verdict.",
                    BrowserActionType.AssertDeleteRestores, "Delete the record, restore it, and reopen it", "Lines lost, or the answer at its address."));
        }
        // ---- A list's state (P2/P3): filter, accents, page size, Back, cells ------------------
        if (page.Kind is PageKind.List or PageKind.Report && Has(ElementKind.Table))
        {
            if (profile.Includes(TestCategory.Functional) && Has(ElementKind.TextInput))
            {
                tests.Add(Drive(TestCategory.Functional, "filter-clears", "brings every row back when its filter is cleared",
                    $"Filtering {name} by a word some rows hold and then clearing the filter shows every row again.",
                    "The row count after clearing equals the count before filtering.", BrowserActionType.AssertFilterClears,
                    "Filter by a word from one row, then clear the filter", "The row counts before, filtered and cleared."));
                tests.Add(Drive(TestCategory.Functional, "search-accents", "finds a word typed without its accents",
                    $"A word with an accent that a row of {name} holds is also found when typed without the accent.",
                    "The search without accents finds the row.", BrowserActionType.AssertSearchIgnoresAccents,
                    "Search for an accented word as written, then without its accents", "The rows each search found."));
            }
            if (profile.Includes(TestCategory.Functional) && Has(ElementKind.Select))
                tests.Add(Drive(TestCategory.Functional, "page-size", "holds a larger page size through sorting",
                    $"Choosing more rows a page on {name} shows more rows, sorting keeps the size, and the list never names a page past its last.",
                    "More rows after the change, the same size after sorting, no page N of M with N past M.", BrowserActionType.AssertPageSizeHolds,
                    "Choose a larger page size, then sort by a column", "The rows shown at each stage."));
            if (profile.Includes(TestCategory.Functional) && Has(ElementKind.Link))
                tests.Add(Drive(TestCategory.Functional, "list-state-kept", "keeps its filter and sort after a record is opened",
                    $"After filtering and sorting {name}, opening a record and pressing Back returns to the same filtered, sorted list.",
                    "The filter, the sort and the rows are as they were.", BrowserActionType.AssertListStateKept,
                    "Filter and sort, open the first record, press Back", "The filter, sort and rows before and after."));
            if (profile.Includes(TestCategory.Visual))
                tests.Add(Drive(TestCategory.Visual, "cells-hold-text", "keeps each cell's text inside the cell",
                    $"No table cell on {name} draws its text over the next cell.", "Every cell's text fits, wraps, or is cut with an ellipsis.",
                    BrowserActionType.AssertCellsHoldText, "Measure each cell's text against the cell", "Each cell whose text spills."));
        }

        if (profile.Includes(TestCategory.Usability) && (Has(ElementKind.Form) || page.Kind is PageKind.Form))
            tests.Add(Drive(TestCategory.Usability, "main-action-visible", "shows its main action on the first screen at every size",
                $"At every configured screen size, the main action of {name} is inside the first screen.",
                "The first submit or primary button ends above the bottom of the window at each size.", BrowserActionType.AssertPrimaryActionVisible,
                "Read where the main action is at each screen size", "How far below the first screen it starts, at each size.",
                JsonSerializer.Serialize(new { viewports = profile.Viewports.Select(v => new { width = v.Width, height = v.Height, name = v.Name }) }, JsonDefaults.Options)));
        if (profile.Includes(TestCategory.Reliability) && ctx.HasSignIn && (page.Route is "/" or "" || page.Kind is PageKind.Dashboard or PageKind.List))
            tests.Add(Drive(TestCategory.Reliability, "resume-elsewhere", "can be continued on another device with the same session",
                $"Opened on a phone with the session of this browser, {name} opens signed in and shows the same headings.",
                "No error status, no sign-in asked for, and some heading in common.", BrowserActionType.AssertJourneyResumesElsewhere,
                "Open the same address in a phone-shaped browser with this session", "The headings on each."));

        // Asked of the entry page and the pages that load data, like the slow-network check: a
        // setting of the server or of the whole front end shows on those, and every page would
        // repeat one finding.
        var dataPage = page.Route is "/" or "" || page.Kind is PageKind.Dashboard or PageKind.List or PageKind.Report;
        if (profile.Includes(TestCategory.Compatibility))
        {
            tests.Add(Test(TestCategory.Compatibility, "without-script", "is not blank with JavaScript turned off",
                $"With JavaScript turned off, {name} shows its content or a message that JavaScript is needed.",
                "The page shows some text: its content rendered on the server, or a <noscript> message.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertWorksWithoutScript, "Open the page again with JavaScript turned off") },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "What the page showed without script."));
            tests.Add(Test(TestCategory.Compatibility, "unsupported-language", "falls back for a language it does not offer",
                $"Asked for a language the application does not offer, {name} opens in its default language.",
                "No error status, no script error, no translation keys shown, and at least half the text it shows normally.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertUnsupportedLanguageHandled, "Open the page again with Accept-Language: tlh") },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "The status, script errors and any raw keys shown."));
            if (dataPage)
            {
                tests.Add(Test(TestCategory.Compatibility, "pixel-ratios", "keeps its layout at other pixel ratios and at 125% zoom",
                    $"{name} cuts nothing off and does not scroll sideways at pixel ratios of 1.25, 1.5 and 2 and at 125% browser zoom, where it does not at 1.",
                    "No layout problem at another ratio or zoom that the page does not have at a ratio of 1.",
                    new List<DesignedStep> { open, new(BrowserActionType.AssertHoldsAtPixelRatios, "Open the page at three pixel ratios and at 125% zoom") },
                    TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "The problems at each ratio."));
                tests.Add(Test(TestCategory.Compatibility, "content-blocker", "keeps its content with a content blocker",
                    $"With advertising and analytics requests refused as a content blocker would, {name} raises no new script error and keeps its text and headings.",
                    "No new script error, at least half the text, and some heading still shown.",
                    new List<DesignedStep> { open, new(BrowserActionType.AssertWorksWithContentBlocker, "Open the page with advertising and analytics refused") },
                    TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "The requests refused, and the errors and text before and after."));
            }
        }
        if (profile.Includes(TestCategory.Responsive))
        {
            tests.Add(Test(TestCategory.Responsive, "breakpoints", "keeps its layout either side of each breakpoint",
                $"One pixel either side of every width {name}'s own stylesheets switch layout at, nothing is cut off, covered or scrolling sideways.",
                "No layout problem, read twice, at any of those widths.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertBreakpointsHold, "Read the stylesheets' breakpoints and the layout either side of each") },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "Each width and what broke there."));
            tests.Add(Test(TestCategory.Responsive, "safe-area", "keeps fixed bars out of a phone's notch and home bar",
                $"Where {name} asks to draw edge to edge (viewport-fit=cover), every bar fixed to the top or bottom of the screen uses the safe-area insets.",
                "Each fixed or sticky element at an edge takes env(safe-area-inset-*) into account.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertSafeAreaRespected, "Read the fixed elements at the screen's edges") },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "Each fixed element at an edge without the insets."));
        }
        if (profile.Includes(TestCategory.Performance))
        {
            if (dataPage)
            {
                tests.Add(Test(TestCategory.Performance, "static-cached", "lets the browser keep its static files",
                    $"Every script, stylesheet, image and font {name} loads from its own site can be kept by the browser or revalidated cheaply.",
                    "Each such file has a positive max-age, immutable, an Expires in the future, an ETag or a Last-Modified, and none is no-store.",
                    new List<DesignedStep> { open, new(BrowserActionType.AssertStaticFilesCached, "Reload the page and read each static file's caching headers") },
                    TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "Each file that must be downloaded in full every visit, with its headers."));
                tests.Add(Test(TestCategory.Performance, "text-compressed", "sends its text compressed",
                    $"Every HTML, script, stylesheet, JSON and SVG response of 1.5 KB or more {name} loads from its own site is compressed.",
                    "Each carries Content-Encoding gzip, br, zstd or deflate.",
                    new List<DesignedStep> { open, new(BrowserActionType.AssertTextCompressed, "Reload the page and read each text response's encoding") },
                    TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "Each uncompressed response and its size."));
            }
            if (page.Kind is PageKind.List or PageKind.Report or PageKind.Dashboard)
                tests.Add(Test(TestCategory.Performance, "scrolls-smoothly", "scrolls without stalling",
                    $"Scrolling through {name} does not block the main thread repeatedly.",
                    "Fewer than three tasks over 50 ms, or under 300 ms beyond 50 ms in all, on at least one of two passes.",
                    new List<DesignedStep> { open, new(BrowserActionType.AssertScrollsSmoothly, "Scroll through the page twice and record long tasks") },
                    TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "The long tasks on each pass."));
            if (page.Elements.Any(e => e.Kind is ElementKind.Dialog or ElementKind.Button))
                tests.Add(Test(TestCategory.Performance, "memory-stable", "releases memory when a dialog closes",
                    $"Opening and closing the dialog {name} declares 30 times leaves the heap, after garbage collection, where it was.",
                    "The heap grows by no more than 1 MB or 15% over 30 openings.",
                    new List<DesignedStep> { open, new(BrowserActionType.AssertNoMemoryGrowth, "Open and close the dialog 30 times and compare the heap") },
                    TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "The heap before and after."));
        }

        if (profile.Includes(TestCategory.Performance))
        {
            var budget = profile.PageLoadBudgetMs.ToString(System.Globalization.CultureInfo.InvariantCulture);
            tests.Add(Test(TestCategory.Performance, "page-load", $"loads within {profile.PageLoadBudgetMs} ms",
                "The page is ready within the configured budget.", $"The page loads in under {profile.PageLoadBudgetMs} ms.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertLoadTimeUnder, $"Confirm the page loaded within {profile.PageLoadBudgetMs} ms", Value: budget) },
                TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}.", "Navigation timing."));

            tests.Add(Test(TestCategory.Performance, "web-vitals", "is not poor on Core Web Vitals",
                $"{name} paints its largest element, holds still and answers input within Google's limits.",
                "LCP at most 4 s, CLS at most 0.25 and INP at most 500 ms, on the better of two loads.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertWebVitals, "Measure LCP, CLS and INP") },
                TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}.", "The three figures from each load."));

            // MOB-009: a slow mobile link. Each reading takes seconds, so it is asked of the entry
            // page and of pages that load data (dashboards, lists, reports), not of every page.
            if (page.Route is "/" or "" || page.Kind is PageKind.Dashboard or PageKind.List or PageKind.Report)
                tests.Add(Test(TestCategory.Performance, "slow-3g", "still works on a slow mobile connection",
                    $"{name} loads and shows its content on Slow 3G (2 s latency, 400 kbit/s), however long it takes.",
                    "On Slow 3G the page loads within 45 s, raises no script error the normal connection does not, and shows at least half the text it shows normally. Both load times are recorded.",
                    new List<DesignedStep> { open, new(BrowserActionType.AssertUsableOnSlowNetwork, "Open the page normally and over Slow 3G, and compare") },
                    TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "Load time on each connection, and each script error and text length."));

            // UIV-020: the same pages, with their own data requests failed and then slowed.
            if (page.Route is "/" or "" || page.Kind is PageKind.Dashboard or PageKind.List or PageKind.Report)
                tests.Add(Test(TestCategory.ErrorHandling, "data-states", "says so when its data fails or is still loading",
                    $"{name} tells the user when its own data requests fail, and does not claim there is nothing while they are slow.",
                    "With its data requests failing it shows an error, not an endless spinner, a broken value, an empty state or a blank area; with them held for 3 s it says nothing is there only once it knows, and shows the content when it arrives.",
                    new List<DesignedStep> { open, new(BrowserActionType.AssertDataStatesDesigned, "Fail, then slow, the page's own data requests and read what it shows") },
                    TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}.", "What the page showed in each state, and how many data requests it made."));
        }

        // UIV-030: the same pages' layout with their data emptied and made very long.
        if (profile.Includes(TestCategory.Visual) && (page.Route is "/" or "" || page.Kind is PageKind.Dashboard or PageKind.List or PageKind.Report))
            tests.Add(Test(TestCategory.Visual, "data-extremes", "keeps its layout with no data and with very long data",
                $"{name} cuts off no control or heading and does not scroll sideways when its own data is empty, or when every value is very long and every list five times longer.",
                "No control or heading cut off and no sideways scrolling that the page with its normal data did not have.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertLayoutWithDataExtremes, "Reload with the page's data emptied, then lengthened, and check the layout each time") },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "What was cut off or how far the page scrolled, in each state."));

        // DAT-006: the records the suite's own forms made, each listed once and still there.
        if (profile.Includes(TestCategory.DataIntegrity) && page.Kind is PageKind.List or PageKind.Report)
            tests.Add(Test(TestCategory.DataIntegrity, "test-records-once", "lists each record a test made once, and each still opens",
                $"{name} shows a record made by one submission on one row, and every listed record QA NXT made still has its page.",
                "No value made for a single execution on two rows; no listed test record whose own link answers 404 or 410.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertTestRecordsOnce, "Find the records QA NXT's tests made, check none is listed twice, and open each one's link") },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route}. Run after the form tests that submit records here.",
                "The rows carrying QA NXT's markers, and the answer each one's link gave."));

        // An outside provider's outage should not take the page's own content with it. Asked
        // where reliability is in scope; a page loading nothing from elsewhere says so.
        if (profile.Includes(TestCategory.Reliability))
        {
            tests.Add(Test(TestCategory.Reliability, "survives-third-party-failure", "keeps its own content when another site it uses is down",
                $"With every other site {name} loads from unreachable, its own text and headings still show and nothing is left loading.",
                "At least 30% of the text and some heading remain, and no loading indicator is left after five seconds.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertSurvivesThirdPartyFailure, "Block other sites, reload and confirm the page's own content shows") },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "The other sites blocked, and the text and headings before and after."));
        }

        if (profile.Includes(TestCategory.Accessibility))
        {
            // axe-core runs separately and does not ask this. It checks that colours
            // contrast well enough, which is a different question from whether a colour is
            // the only thing saying what a row is: a status column of green, amber and red
            // squares passes every contrast rule and says nothing without colour vision.
            tests.Add(Test(TestCategory.Accessibility, "colour-only", "does not say anything with colour alone",
                "Nothing on the page is distinguished only by colour.",
                "Every mark that distinguishes one row from another also carries text, a label or a title.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertNotColourOnly, "Confirm nothing is distinguished by colour alone") },
                TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}.",
                "DOM snapshot on failure, screenshot on failure."));

            // ACC-016: focus that can be seen, which axe-core cannot, because the style that hides it
            // applies only while a control is focused. Asked where discovery saw a control.
            if (page.Elements.Any(e => e.Kind is ElementKind.Link or ElementKind.Button or ElementKind.TextInput or ElementKind.PasswordInput
                    or ElementKind.NumberInput or ElementKind.DateInput or ElementKind.Select or ElementKind.TextArea or ElementKind.Checkbox
                    or ElementKind.Radio or ElementKind.Tab or ElementKind.Menu))
                tests.Add(Test(TestCategory.Accessibility, "focus-visible", "shows where the keyboard is on every control (WCAG 2.4.7, 2.4.11)",
                    "Walked with Tab, each control looks different focused than unfocused, and none is under something fixed to the screen.",
                    "Every control reached by Tab changes visibly when focused and is not covered.",
                    new List<DesignedStep> { open, new(BrowserActionType.AssertFocusVisible, "Walk the page with Tab and compare each control focused and unfocused") },
                    TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}.", "The controls whose focus cannot be seen or is covered."));
            // ACC-013: the same walk, asking whether it can always get away.
            if (page.Elements.Count(e => e.Kind is ElementKind.Link or ElementKind.Button or ElementKind.TextInput or ElementKind.Select
                    or ElementKind.TextArea or ElementKind.Checkbox or ElementKind.Radio or ElementKind.Tab or ElementKind.Menu) >= 2)
                tests.Add(Test(TestCategory.Accessibility, "no-keyboard-trap", "lets the keyboard reach every control and leave (WCAG 2.1.2)",
                    "Walked with Tab from the top, focus never goes round in a circle while controls on the page are left unreached.",
                    "Tab walks off the end of the page, or round every control, or holds focus only inside an open dialog.",
                    new List<DesignedStep> { open, new(BrowserActionType.AssertNoKeyboardTrap, "Walk the page with Tab and check focus is never held") },
                    TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}.", "The controls Tab goes round and those it cannot reach."));

            // ACC-017: where focus goes when a dialog opens and closes. Asked where discovery saw a
            // dialog, or a button whose words open something to look at.
            if (page.Elements.Any(e => e.Kind == ElementKind.Dialog)
                || page.Elements.Any(e => e.Kind == ElementKind.Button && DialogOpenerWords.IsMatch(e.Name ?? string.Empty)))
                tests.Add(Test(TestCategory.Accessibility, "dialog-focus", "moves focus into a dialog and back when it closes",
                    "A dialog opened from the keyboard takes focus inside it, closes with Escape or its own Close control, and returns focus to what opened it.",
                    "Focus is inside each dialog while it is open and back on its opener once it closes.",
                    new List<DesignedStep> { open, new(BrowserActionType.AssertDialogFocus, "Open each dialog from the keyboard, close it, and follow the focus") },
                    TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}.", "Where focus was when each dialog opened and closed."));

            // ACC-012 and ACC-027: the widgets a page draws for itself, operated from the keyboard and
            // with the mouse. Discovery files a role="switch" or a toggle button as a button, so any
            // page with something to press is asked; one that draws no widget of its own says so.
            if (page.Elements.Any(e => e.Kind is ElementKind.Button or ElementKind.Tab or ElementKind.Menu
                    || e.Locator.Strategy == LocatorStrategy.Role && WidgetRoles.Contains(e.Locator.Value ?? string.Empty)))
                tests.Add(Test(TestCategory.Accessibility, "custom-controls", "lets the keyboard operate its own widgets and says what state they are in (WCAG 2.1.1, 4.1.2)",
                    "Each switch, tab list, slider or toggle the page draws for itself changes from the keyboard, and the state it exposes follows what is drawn.",
                    "Every widget operable with the mouse is operable from the keyboard, and its aria state changes with it.",
                    new List<DesignedStep> { open, new(BrowserActionType.AssertCustomControlsOperable, "Operate each widget from the keyboard and with the mouse, and put it back") },
                    TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}.", "The widgets that the keyboard could not operate, or that changed without saying so."));

            // ACC-001: a text alternative that says nothing, which axe-core reads as present.
            if (page.Elements.Any(e => e.Kind is ElementKind.Image or ElementKind.Button or ElementKind.Link))
                tests.Add(Test(TestCategory.Accessibility, "meaningful-alternatives", "describes its images and icons in words (WCAG 1.1.1)",
                    "No image or icon-only control is described by a file name, a camera's file name or a placeholder word.",
                    "Every text alternative says what the image or control stands for.",
                    new List<DesignedStep> { open, new(BrowserActionType.AssertMeaningfulAlternatives, "Read every image's and icon-only control's text alternative") },
                    TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}.", "The alternatives that say nothing."));
            // ACC-003: structure that is drawn and not coded, asked of every page.
            tests.Add(Test(TestCategory.Accessibility, "structure-coded", "codes what looks like a heading or a list as one (WCAG 1.3.1)",
                "No text is drawn as a heading without being one, and no bulleted lines stand in for a list.",
                "Headings and lists a sighted reader sees are found by a screen reader moving by heading or list.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertStructureCoded, "Look for headings and lists drawn but not coded") },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "The text drawn as structure and not coded as it."));
            // ACC-015: the two parts of focus order that are not a judgement.
            if (page.Elements.Count(e => e.Kind is ElementKind.Link or ElementKind.Button or ElementKind.TextInput or ElementKind.Select
                    or ElementKind.TextArea or ElementKind.Checkbox or ElementKind.Radio or ElementKind.Tab) >= 2)
                tests.Add(Test(TestCategory.Accessibility, "focus-order", "moves focus in the order the page is drawn (WCAG 2.4.3)",
                    "No control has a positive tabindex, and Tab does not cross a line of controls from right to left.",
                    "Tab visits controls in the order a reader sees them.",
                    new List<DesignedStep> { open, new(BrowserActionType.AssertFocusOrderFollowsLayout, "Walk the page with Tab and compare the order with the layout") },
                    TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}.", "The controls that jump the order or are visited backwards."));

            // ACC-007: the edge of a field, which axe-core does not measure. Asked where discovery
            // saw something to type into or choose from.
            if (page.Elements.Any(e => e.Kind is ElementKind.TextInput or ElementKind.PasswordInput or ElementKind.NumberInput
                    or ElementKind.DateInput or ElementKind.Select or ElementKind.TextArea))
                tests.Add(Test(TestCategory.Accessibility, "field-boundaries", "draws every field so it can be told from the page (WCAG 1.4.11)",
                    "Each text box, list and text area has a border or fill reaching 3:1 against the background behind it.",
                    "No field's border or fill falls below 3:1.",
                    new List<DesignedStep> { open, new(BrowserActionType.AssertControlBoundaries, "Measure the contrast of each field's edge") },
                    TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}.", "The fields below 3:1, with their ratios."));
        }

        // Rules the owner stated about this screen. One test each, named after the rule and
        // described in the owner's own words, so a failure reads as "the fuel surcharge applies
        // to the net amount, not the gross" rather than as an arithmetic complaint.
        //
        // Unlike every other test here, these are not derived from the application: they are the
        // one input no amount of crawling produces. Emitted regardless of what the page contains,
        // because the owner said this screen is where the rule applies, and a rule whose fields
        // turn out not to be on the screen must report that rather than quietly not run.
        foreach (var rule in BusinessRuleFile.For(ctx.BusinessRules ?? Array.Empty<BusinessRuleBlock>(), page.Route))
        {
            var says = rule.Means.Length > 0 ? rule.Means : $"the rule {rule.Id} holds";
            var submits = rule.Kind == BusinessRuleKind.Submission;
            tests.Add(Test(
                // A submission rule disbelieves the form's own submit button and asks the
                // endpoint directly, which is the same question the form engine's server-side
                // checks ask, so it sits in the same category as those rather than with the
                // read-only arithmetic.
                submits ? TestCategory.Security : TestCategory.DataIntegrity,
                $"business-rule-{rule.Id}",
                $"obeys {rule.Id}", says,
                submits
                    ? "The endpoint refuses the submission the rule names, or the step reports what it did with it instead."
                    : "The figures the screen shows satisfy the rule, or the step reports which of its fields the screen does not show.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertBusinessRule, says, Value: rule.Text) },
                TestPriority.High, $"{signedIn}{name} exists at {page.Route}.",
                submits
                    ? "The submission as sent, the status and location the endpoint answered with, and what that reads as; DOM snapshot on failure."
                    : "The rule as written, the figures read off the screen and the arithmetic; DOM snapshot on failure."));
        }

        // Every page that renders anything can print a value its own code failed to produce:
        // £NaN after arithmetic on a missing figure, "undefined" for a field read under the
        // wrong name, [object Object] for a whole record dropped into a cell. No field check
        // and no stated rule catches it — the figure is not wrong, it is not a figure — and the
        // demo bank prints exactly this once its balance has been through an unvalidated write.
        // Asked of every page because it is cheap, and it can only fail by finding something.
        if (profile.Includes(TestCategory.DataIntegrity))
        {
            tests.Add(Test(TestCategory.DataIntegrity, "no-broken-values", "shows no value the program failed to produce",
                "Nothing on the page reads NaN, undefined, [object Object], Invalid Date or an unfilled placeholder.",
                "Every figure and label the page renders is a value, not the trace of a value that was missing.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertNoBrokenValues, "Confirm no figure or label is a broken value") },
                TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}.",
                "Each broken value with the element that shows it; DOM snapshot on failure."));

            // An amount in a named currency carries that currency's decimals: JPY 1,200.00 and
            // KWD 12.50 are both wrong (LOC-010). Asked of every page for the same reason: it
            // judges only amounts whose currency it can name, and can only fail by finding one.
            tests.Add(Test(TestCategory.DataIntegrity, "currency-minor-units", "shows each amount with its currency's decimals",
                "Every amount whose currency is named by its code or by a symbol that means one currency shows the decimals ISO 4217 gives that currency, or none.",
                "No yen or won amount carries decimals, no dinar amount carries fewer than three, and no two-decimal currency is shown with one.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertCurrencyMinorUnits, "Confirm each amount shows its currency's decimals") },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.",
                "Each amount, where it is shown, the decimals it has and the decimals its currency has."));
        }

        // A page that prints a table is making arithmetic claims about its own contents, and
        // those are checkable without knowing anything about the business. Emitted only
        // where discovery recorded a table: on a page with none, these steps would pass
        // because there was nothing to check, and a pass that means nothing is worse than
        // an absent test — it reads as coverage.
        if (profile.Includes(TestCategory.DataIntegrity)
            && page.Elements.Any(element => element.Kind == ElementKind.Table))
        {
            tests.Add(Test(TestCategory.DataIntegrity, "totals-add-up", "totals the lines it shows",
                "Every total the page prints equals the sum of the lines above it.",
                "No total differs from the sum of its lines by more than per-line rounding.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertTotalsAddUp, "Confirm each total equals the sum of its lines") },
                TestPriority.High, $"{signedIn}{name} exists at {page.Route} and shows a table.",
                "The stated total, the computed sum and the difference; DOM snapshot on failure."));

            // A listing's sortable headers and its pager are promises about order and coverage.
            // Each test reports inconclusive where the page offers neither, so it cannot pass
            // for having nothing to look at.
            tests.Add(Test(TestCategory.DataIntegrity, "columns-sort", "puts its rows in order when a column header is pressed",
                $"Every column {name} offers to sort comes out in order: numbers and dates by value, and no header that does nothing.",
                "Each number or date column is in order, either way round, after its header is pressed; a text header that changes nothing twice is a failure.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertColumnsSort, "Press each sortable header and confirm the column is in order") },
                TestPriority.Medium, $"{signedIn}{name} exists at {page.Route} and shows a table.",
                "The header pressed and the values in the order shown."));

            tests.Add(Test(TestCategory.DataIntegrity, "pager-moves", "moves through its list a page at a time",
                $"Next on {name} shows new rows, never the same page, an empty page or rows already shown, and Previous returns to the first page.",
                "The second page differs from the first, shares at most one row with it, is not empty, and Previous restores the first.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertPagerMoves, "Press Next and Previous and compare the rows") },
                TestPriority.Medium, $"{signedIn}{name} exists at {page.Route} and shows a table.",
                "The rows on each page and the control pressed."));

            tests.Add(Test(TestCategory.DataIntegrity, "pager-reaches-end", "reaches the end of its list without losing or repeating rows",
                $"Next is pressed on {name} until it stops (up to 25 pages). Every page before the last is full, the last holds the remainder and is not empty, no row is on two pages, and the rows add up to any total the list states.",
                "Next stops on a non-empty last page; earlier pages are full; no row repeats; the rows shown equal the stated total. The result says whether the list ends on a page boundary or one row past it.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertPagerReachesEnd, "Press Next to the end and count the rows") },
                TestPriority.Medium, $"{signedIn}{name} exists at {page.Route} and shows a table.",
                "The rows on each page, the stated total and the boundary the list ends at."));

            tests.Add(Test(TestCategory.DataIntegrity, "count-matches", "counts the rows it shows",
                "A count the page states matches the rows it renders.",
                "The stated count equals the number of rows shown, or the page says which range it is showing.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertDisplayedCountMatches, "Confirm the stated count matches the rows shown") },
                TestPriority.Medium, $"{signedIn}{name} exists at {page.Route} and shows a table.",
                "The claim as written, the rows counted; DOM snapshot on failure."));

            // FUN-042: each choice filter applied alone, then two together, and every row read.
            // Only selects submitted under a name: the oracle chooses each option the way a
            // person does and reads the options off the page itself.
            var choiceFilters = page.Elements
                .Where(element => element.Visible && element.Kind == ElementKind.Select && !string.IsNullOrWhiteSpace(element.FieldName)
                    && !NotAFilter.IsMatch(element.FieldName!))
                .Select(element => element.FieldName!.Trim()).Distinct(StringComparer.Ordinal).Take(4).ToList();
            if (choiceFilters.Count > 0)
            {
                var together = choiceFilters.Count >= 2 ? $", then {choiceFilters[0]} and {choiceFilters[1]} together" : "";
                tests.Add(Test(TestCategory.DataIntegrity, "filters-narrow",
                    $"keeps only the rows each filter names ({string.Join(", ", choiceFilters)})",
                    $"Each choice filter on {name} applied alone{together} keeps only rows that match it.",
                    "No row kept shows, in a cell of its own, another option of a filter that was applied and not the chosen one.",
                    new List<DesignedStep>
                    {
                        open,
                        new(BrowserActionType.AssertFiltersNarrow, "Apply each filter, and two together, and read every row",
                            Value: JsonSerializer.Serialize(new { filters = choiceFilters }, JsonDefaults.Options))
                    },
                    TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}, shows a table, and offers a choice filter.",
                    "The filter, the option chosen and each row that shows another option."));
            }

            // FUN-067: the export holds what the screen shows. Only where the page offers a
            // control whose words say export, download or CSV.
            if (page.Elements.FirstOrDefault(element => element.Visible && element.Kind is ElementKind.Link or ElementKind.Button
                    && ExportWords.IsMatch(element.Name)) is { } export)
            {
                tests.Add(Test(TestCategory.DataIntegrity, "export-matches-table", $"exports the rows it shows (\"{export.Name}\")",
                    $"Pressing \"{export.Name}\" on {name} downloads a file holding every row and column the table shows.",
                    "For a CSV, every row on screen is in the file, recognised by its first cell, and every column heading is one of the file's. Other formats are named and not read.",
                    new List<DesignedStep>
                    {
                        open,
                        new(BrowserActionType.AssertExportMatchesTable, $"Press \"{export.Name}\" and compare the file with the table",
                            Value: JsonSerializer.Serialize(new { control = export.Name }, JsonDefaults.Options))
                    },
                    TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}, shows a table, and offers an export.",
                    "The file's name, the rows and columns missing from it."));
            }

            // The same claim, with a filter applied.
            //
            // The count oracle's own error message names the defect it exists for — "the
            // usual cause is counting before filtering, which leaves the heading and the
            // pager advertising rows the filter has already removed" — and it was only ever
            // pointed at the unfiltered page, where the heading and the rows legitimately
            // disagree because of pagination. So the one arrangement in which the defect is
            // visible was never visited.
            //
            // A filter that matches nothing is the probe, because it needs no knowledge of
            // the data: whatever the collection holds, a search for this token returns none
            // of it, and the page must then say zero rather than go on advertising the
            // whole population.
            //
            // The parameter is the field's name attribute, never what a person reads beside it.
            // Reading the accessible name did both wrong things at once: a search box labelled
            // "Description contains" and submitted as q was not recognised, and one labelled
            // "Search" was, and was probed as ?Search=… — a parameter the application never
            // reads, so the page rendered unfiltered and the test passed having established
            // nothing. Either name may say "this is a filter"; only one can be sent.
            var filterField = page.Elements.FirstOrDefault(element =>
                element.Visible
                && element.Kind is ElementKind.TextInput
                && !string.IsNullOrWhiteSpace(element.FieldName)
                && (LooksLikeAFilter(element.FieldName!) || LooksLikeAFilter(element.Name)));

            if (filterField is not null)
            {
                var parameter = filterField.FieldName!.Trim();
                var probe = WithQuery(page.Url, parameter, NoSuchValue);
                tests.Add(Test(TestCategory.DataIntegrity, "count-matches-filtered",
                    $"counts the rows it shows when \"{parameter}\" matches nothing",
                    "A count the page states still matches the rows it renders once a filter has "
                    + "removed them all.",
                    "The page states no rows, or says so in words. It does not go on stating the "
                    + "unfiltered count.",
                    new List<DesignedStep>
                    {
                        new(BrowserActionType.Navigate, $"Open {name} filtered to nothing", Url: probe),
                        new(BrowserActionType.AssertDisplayedCountMatches,
                            "Confirm the stated count matches the rows shown")
                    },
                    TestPriority.Medium,
                    $"{signedIn}{name} exists at {page.Route}, shows a table, and filters from the "
                    + "query string.",
                    "The claim as written, the rows counted; DOM snapshot on failure."));
            }
            else
            {
                gaps.Add(new DesignedGap(TestCategory.DataIntegrity, null,
                    $"{name}: the count under a filter",
                    "Discovery recorded no text filter on this listing that is submitted under a name, so there is no way from here "
                    + "to put it in the one state where a count computed before filtering shows: the "
                    + "unfiltered page is allowed to state more rows than it renders, because that is "
                    + "what a pager is for.",
                    "Give the listing's search field the name it is submitted under, or add a test by hand that applies a "
                    + "filter the application supports and then checks the count.",
                    CoverageGapStatus.PartiallyCovered));
            }

            tests.Add(Test(TestCategory.DataIntegrity, "percentage-lines", "derives each percentage line from a figure above it",
                "A line labelled with a percentage is that percentage of a figure the page has already stated.",
                "Every percentage line matches its rate applied to a figure printed before it.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertPercentageLineConsistent, "Confirm each percentage line derives from a figure above it") },
                TestPriority.High, $"{signedIn}{name} exists at {page.Route} and shows a table.",
                "The line, its rate, the figure it does match and where that figure appears."));
        }

        if (profile.Includes(TestCategory.Responsive))
        {
            foreach (var viewport in profile.Viewports.Skip(1))
            {
                var steps = new List<DesignedStep>
                {
                    new(BrowserActionType.SetViewport, $"Use a {viewport.Name} screen ({viewport.Size})", Value: viewport.Size),
                    open, new(BrowserActionType.AssertNoHorizontalScroll, "Confirm nothing scrolls sideways")
                };
                tests.Add(Test(TestCategory.Responsive, $"viewport:{viewport.Name}", $"fits a {viewport.Name} screen ({viewport.Size})",
                    $"The page is usable at {viewport.Size} without sideways scrolling.", "Nothing on the page makes it scroll sideways.",
                    steps, TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}."));
            }
        }

        // ---- Asked of every page: what is drawn, whether loading ends, motion ------------
        // Each can only fail by finding something on the page, and each steps around the
        // common harmless shapes in the worker (an ellipsis, a parked skip link, a progress
        // bar that states its progress), so emitting them everywhere costs a pass, not a
        // false bug.
        if (profile.Includes(TestCategory.Visual))
        {
            tests.Add(Test(TestCategory.Visual, "layout-sound", "draws every control where it can be used and every text in full",
                $"No control on {name} overlaps another, sits under another element, or runs past the window edge, and no text is cut off.",
                "No overlapping, covered or cut-off control and no clipped text, read twice a moment apart.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertLayoutSound, "Confirm no control is overlapped, covered or cut off and no text is clipped") },
                TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}.",
                "Each element, what is wrong with it and what a click at its centre lands on."));
            // UIV-028: the comparison with an approved picture, on every page and not only on a
            // form. Dynamic areas (a clock, a date, a random id, a counter, an advert) are found
            // and painted over in the worker and named in the result (UIV-024).
            var pageKey = new string((page.Route + "-" + name).Where(c => char.IsLetterOrDigit(c) || c == '-').ToArray()).ToLowerInvariant();
            var visual = JsonSerializer.Serialize(new
            {
                name = $"page-{(pageKey.Length > 48 ? pageKey[..48] : pageKey)}-{Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(page.Route)))[..8].ToLowerInvariant()}",
                maxDifferencePercent = profile.VisualThresholdPercent, autoMask = true
            }, JsonDefaults.Options);
            tests.Add(Test(TestCategory.Visual, "page-baseline", "looks the same as its approved picture",
                $"{name} has not changed in appearance unexpectedly. The first run records the picture; clocks, dates, random ids and counters are masked and listed.",
                "No difference above the threshold outside the masked areas; a difference asks for review.",
                new List<DesignedStep> { open, new(BrowserActionType.CheckVisual, "Compare the page with its approved picture", Value: visual) },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "Baseline, actual and difference images, and each masked area."));
            tests.Add(Test(TestCategory.Visual, "loading-ends", "stops showing a loading indicator once loaded",
                $"Every spinner, skeleton and busy region on {name} goes away within ten seconds of the page loading.",
                "No loading indicator is still showing ten seconds after load.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertLoadingEnds, "Confirm every loading indicator goes away", Value: "10000") },
                TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}.",
                "Each indicator still showing when the time ran out."));
        }
        if (profile.Includes(TestCategory.Accessibility))
        {
            tests.Add(Test(TestCategory.Accessibility, "motion-can-stop", "lets moving content be paused (WCAG 2.2.2)",
                $"Anything on {name} that moves on its own for more than five seconds can be paused, stopped or hidden.",
                "No large animation, autoplaying video or self-advancing carousel runs without a pause, stop or hide control.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertMotionCanStop, "Confirm moving content can be paused") },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.",
                "Each moving element and how long it runs."));
        }
        // Only where discovery saw the fields these read, so a page without them gets no test
        // that could only pass for having nothing to look at.
        // The profile's own viewports are a few sizes; a layout breaks between them as often as
        // at them. One test steps through the common widths without multiplying the suite.
        if (profile.Includes(TestCategory.Responsive))
        {
            tests.Add(Test(TestCategory.Responsive, "every-width", "holds together at every common screen width",
                $"{name} has no overlapping, covered or cut-off control, clipped text or sideways scrolling at 320, 360, 390, 430, 768, 1024, 1366 or 1920px.",
                "No layout problem holds on a second read at any of the eight widths.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertLayoutAcrossWidths, "Step through eight common widths and check the layout at each") },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "Each width with the problems found there."));

            // ACC-009: text enlarged on its own, which the widths above cannot show.
            tests.Add(Test(TestCategory.Responsive, "text-200", "keeps its content and controls with text at 200%",
                $"{name} loses no text, overlaps no control and does not scroll sideways when its text alone is made twice as large (WCAG 1.4.4).",
                "No layout problem that was not there before holds on a second read with text at 200%.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertTextResizes, "Double the text size and check the layout") },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "The problems found with text at 200%."));

            // What a mouse reaches by hovering, a finger must reach by tapping (MOB-006). Asked of
            // every page: it judges only menus that hovering reveals, and passes a page with none.
            tests.Add(Test(TestCategory.Responsive, "hover-by-touch", "lets a touch screen reach what hovering reveals",
                $"Every menu on {name} that hovering opens also opens on a tap, or its trigger leads to a page offering the same links.",
                "A tap on each hover menu's trigger opens it, or follows a link to a page that lists the same links.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertHoverContentReachableByTouch, "Hover each menu and row, then tap it on a touch screen") },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "Each menu, what hovering showed and what a tap did."));

            // MOB-013: asked of the entry page and of any page with a control naming location,
            // a camera or notifications, which is where a page asks for a permission.
            if (page.Route is "/" or "" || page.Elements.Any(e => e.Visible && e.Kind is ElementKind.Button or ElementKind.Link && AsksForPermission.IsMatch(e.Name)))
                tests.Add(Test(TestCategory.Responsive, "permissions-refused", "works when location, camera or notifications are refused",
                    $"{name} works with location, camera, microphone and notifications granted, and still works when they are refused.",
                    "Refusing the permission adds no script error and does not leave the page nearly empty, compared with the same page granted it. A page that asks for none reaches no verdict.",
                    new List<DesignedStep> { open, new(BrowserActionType.AssertPermissionsHandled, "Open the page with the permissions granted, then refused, and compare") },
                    TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "What the page asked for, and each script error and text length with the permission granted and refused."));
        }
        // UIV-034: what reveals content is driven open, read and closed. Asked of the entry page
        // and of pages discovery saw a menu, tab set or navigation on.
        if (profile.Includes(TestCategory.Functional)
            && (page.Route is "/" or "" || page.Elements.Any(e => e.Visible && e.Kind is ElementKind.Menu or ElementKind.Tab or ElementKind.Navigation)))
            tests.Add(Test(TestCategory.Functional, "disclosures", "opens, shows and closes its menus, tabs, accordions and tooltips",
                $"Each menu, accordion, tab, details block, tooltip and carousel on {name} opens, shows its own content, says it is open, and closes again.",
                "Each control that reveals content changes its announced state with what is shown, reveals content with text, and closes (a menu with Escape, a tooltip with Escape); each tab shows only its own panel; Next moves a carousel. A page with none reaches no verdict.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertDisclosuresWork, "Open, read and close each menu, tab, accordion, tooltip and carousel") },
                TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}.", "Each control driven, and what it showed or failed to."));
        // LOC-009. How a date should look is the owner's call; a page that prints Invalid Date or
        // stops its script only when the browser is set to German or Hindi is nobody's. Judged
        // against the same page in the default locale, so a page broken for everyone is not
        // reported here.
        if (profile.Includes(TestCategory.Compatibility))
        {
            tests.Add(Test(TestCategory.Compatibility, "every-locale", "works in other languages and time zones",
                $"{name} shows no broken value and throws no script error in en-US, de-DE, ja-JP or hi-IN, with a time zone for each, that it does not show in the default locale.",
                "Each locale reads the page as cleanly as the default does; the dates each one shows are listed for review.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertWorksInEveryLocale, "Open the page in four locales and time zones and compare each with the default") },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "Each locale, what it added, and the dates it shows."));

            // LOC-003: longer languages, by pseudo-translation in the page, so it is asked whether
            // or not the application has a second language.
            tests.Add(Test(TestCategory.Compatibility, "text-40-percent-longer", "keeps its labels whole with text 40% longer",
                $"{name} cuts off no button, link, label, tab or heading and does not start scrolling sideways when its text is 40% longer, as German or Finnish would make it.",
                "With every text lengthened by 40% in place, no control or heading that was whole is cut off and the page does not scroll sideways.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertTextExpands, "Lengthen every text by 40% and check nothing is cut off") },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route}.", "Each control or heading cut off, by its original text, and any sideways scroll."));
        }
        if (profile.Includes(TestCategory.Responsive)
            && page.Elements.Any(e => e.Kind is ElementKind.TextInput or ElementKind.NumberInput))
        {
            tests.Add(Test(TestCategory.Responsive, "phone-keyboards", "brings up the right keyboard on a phone for each field",
                $"Every field on {name} that holds an email, phone number, code or amount tells a phone which keyboard to show.",
                "Each such field has a matching type, inputmode or autocomplete.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertInputKeyboards, "Confirm each field asks for the right keyboard") },
                TestPriority.Low, $"{signedIn}{name} exists at {page.Route} and has fields.",
                "Each field, its markup and the keyboard it should bring up."));
        }
        if (profile.Includes(TestCategory.Security) && page.Elements.Any(e => e.Kind == ElementKind.Checkbox))
        {
            tests.Add(Test(TestCategory.Security, "no-pre-ticked-consent", "leaves marketing consent for the user to give",
                $"No box on {name} asking for marketing consent is ticked before the user touches it.",
                "Every marketing-consent box is unticked when the page opens.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertNoPreTickedConsent, "Confirm no marketing-consent box is ticked on arrival") },
                TestPriority.Medium, $"{signedIn}{name} exists at {page.Route} and has a checkbox.",
                "Each ticked box and its label."));
        }
        // The entry page is where tracking starts; asking every page would repeat one finding.
        if (profile.Includes(TestCategory.Security) && page.Route is "/" or "")
        {
            tests.Add(Test(TestCategory.Security, "no-tracking-without-consent", "does not track or share personal data before consent",
                $"{name} loads no analytics or advertising tracker, sets no tracking cookie and sends no email address to another site before consent.",
                "No known tracker request or cookie, and no email address in a request to another site, from the page's own load.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertNoTrackingWithoutConsent, "Confirm nothing tracks before consent") },
                TestPriority.Medium, $"{signedIn}{name} exists at {page.Route}.",
                "Each tracker host and cookie name, and each other site an email address was sent to (the address itself is not recorded)."));
            tests.Add(Test(TestCategory.Security, "consent-choices", "honours a refusal and a withdrawal of consent",
                $"Rejecting cookies on {name} stops tracking, and withdrawing consent after accepting stops it on the next visit.",
                "After Reject and a reload, no tracker request or cookie. After Accept, then the page's own cookie settings and a refusal, no tracker request on the next visit. Each choice is made in a fresh window; tracker addresses are answered by a stub, never contacted.",
                new List<DesignedStep> { open, new(BrowserActionType.AssertConsentHonoured, "Reject, accept and withdraw consent, reading trackers after each") },
                TestPriority.Medium, $"{name} exists at {page.Route}.",
                "Each tracker host and cookie name seen after each choice, and the labels of the controls pressed."));
        }

        return new PageDesign(tests, gaps);
    }

    /// <summary>A value no application's data contains, for filtering a listing to nothing.
    ///
    /// Fixed rather than random, so a failure is reproducible by pasting the URL.</summary>
    private const string NoSuchValue = "qanxt-no-such-value-7f3a";

    /// <summary>Whether a field's name says it narrows a listing.
    ///
    /// Deliberately short. A field that is not a filter produces a URL the application
    /// ignores, the page renders unfiltered, and the check then passes without having
    /// established anything — a pass that means nothing, which reads as coverage.</summary>
    private static readonly System.Text.RegularExpressions.Regex ExportWords = new(@"\b(export|download|csv)\b",
        System.Text.RegularExpressions.RegexOptions.IgnoreCase);

    /// <summary>Selects on a listing that choose how it is shown rather than what it shows.</summary>
    private static readonly System.Text.RegularExpressions.Regex NotAFilter = new(
        @"^(sort|order|orderby|order_by|dir|direction|per|perpage|per_page|pagesize|page_size|limit|page|view|layout|lang|locale|currency)$",
        System.Text.RegularExpressions.RegexOptions.IgnoreCase);

    private static bool LooksLikeAFilter(string name)
    {
        var reduced = new string(name.Where(char.IsLetterOrDigit).ToArray()).ToLowerInvariant();
        return reduced is "q" or "query" or "search" or "searchterm" or "term" or "filter"
            or "keyword" or "keywords" or "find" or "text" or "name" or "reference" or "ref";
    }

    /// <summary>The page's address with one query parameter set, replacing any already there.</summary>
    private static string WithQuery(string url, string parameter, string value)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var parsed)) return url;

        var pairs = parsed.Query.TrimStart('?')
            .Split('&', StringSplitOptions.RemoveEmptyEntries)
            .Where(pair => !pair.StartsWith($"{Uri.EscapeDataString(parameter)}=", StringComparison.OrdinalIgnoreCase)
                        && !pair.StartsWith($"{parameter}=", StringComparison.OrdinalIgnoreCase))
            .Append($"{Uri.EscapeDataString(parameter)}={Uri.EscapeDataString(value)}");

        return new UriBuilder(parsed) { Query = string.Join('&', pairs) }.Uri.ToString();
    }

    /// <summary>Up to three things that identify the page: its headings first, then named
    /// navigation, tabs and buttons, leaving out anything that reads like data or a greeting
    /// and anything the sign-in page shows too.</summary>
    private static readonly Regex RunTogether = new(@"[a-z]{3}[A-Z][a-z]");

    private static IReadOnlyList<DesignElement> Landmarks(DesignPage page, IReadOnlySet<string> signInNames)
    {
        static int Rank(ElementKind kind) => kind switch
        {
            ElementKind.Heading => 0, ElementKind.Tab => 1, ElementKind.Navigation => 2, ElementKind.Table => 2,
            ElementKind.Button => 3, ElementKind.Link => 4, _ => 9
        };
        return page.Elements
            .Where(e => e.Visible && Rank(e.Kind) < 9)
            .Where(e => e.Name.Length is >= 3 and <= 60 && !Volatile.IsMatch(e.Name) && !signInNames.Contains(e.Name.Trim()))
            // "Live MonitorLive": a heading and the status badge inside it, their text run
            // together because nothing separates them. The badge changes with the page's
            // state, so the joined name stops matching and the test reports the page broken.
            // A lowercase run meeting a capital with no space between is that join.
            .Where(e => !RunTogether.IsMatch(e.Name))
            .GroupBy(e => e.Name.Trim(), StringComparer.OrdinalIgnoreCase)
            .Where(g => g.Count() == 1) // a name used twice on the page cannot be pointed at
            .Select(g => g.First())
            .OrderBy(e => Rank(e.Kind))
            .Take(3)
            .ToList();
    }

    public static string PageName(DesignPage page)
    {
        var title = page.Title.Trim();
        var route = string.IsNullOrWhiteSpace(page.Route) ? "/" : page.Route;
        return string.IsNullOrEmpty(title) ? route : $"{title} ({route})";
    }

    /// <summary>The part of the address the test checks: the path, which survives a query
    /// string or fragment the application adds.</summary>
    /// <summary>
    /// The address with each segment that names one record replaced by {id}, or null when no
    /// segment does. A segment names a record when it is a number of three or more digits, a
    /// GUID, a long hex string, or a short prefix joined to a number (INV-1042, acc_9001).
    /// Short numbers are left alone: "/step/2" and "/v1" are places, not records.
    /// </summary>
    public static string? RecordShape(string path)
    {
        var segments = path.Split('/');
        var changed = false;
        for (var i = 0; i < segments.Length; i++)
        {
            if (!RecordSegment.IsMatch(segments[i])) continue;
            segments[i] = "{id}";
            changed = true;
        }
        return changed ? string.Join('/', segments) : null;
    }

    private static readonly HashSet<string> WidgetRoles = new(StringComparer.OrdinalIgnoreCase)
        { "switch", "checkbox", "radio", "tab", "slider", "spinbutton", "menuitemcheckbox" };

    private static readonly Regex DialogOpenerWords = new(@"^\s*(open|view|show|details?|more|help|info(rmation)?|filters?|settings|options|preview|learn more)\b",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static readonly Regex RecordSegment = new(
        @"^(\d{3,}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[0-9a-fA-F]{16,}|[A-Za-z]{1,6}[-_]\d{2,})$",
        RegexOptions.Compiled);

    /// <summary>The query parameters a page's address carried when discovery reached it, as
    /// written there, leaving out empty ones and any whose value is one record's reference.</summary>
    internal static IReadOnlyList<string> CarriedParameters(DesignPage page)
        => !Uri.TryCreate(page.Url, UriKind.Absolute, out var uri) || uri.Query.Length < 2 ? Array.Empty<string>()
            : uri.Query[1..].Split('&', StringSplitOptions.RemoveEmptyEntries)
                .Select(pair => (pair, parts: pair.Split('=', 2)))
                .Where(p => p.parts.Length == 2 && p.parts[0].Length > 0 && p.parts[1].Length > 0
                            && !RecordSegment.IsMatch(p.parts[1]))
                .Select(p => p.pair).Distinct().Take(4).ToList();

    private static string UrlFragment(DesignPage page)
        => Uri.TryCreate(page.Url, UriKind.Absolute, out var uri) && uri.AbsolutePath.Length > 1 ? uri.AbsolutePath : page.Route;

    private static string Key(Guid pageId, TestCategory category, string technique)
    {
        var raw = $"page:{pageId:N}|{TestingProfile.CategoryKey(category)}|{technique}";
        return "page:" + Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(raw)))[..32].ToLowerInvariant();
    }

    private static string Truncate(string value, int max) => value.Length <= max ? value : value[..max];
}
