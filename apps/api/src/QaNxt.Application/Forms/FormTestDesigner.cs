using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using QaNxt.Application.Contracts;
using QaNxt.Domain.Enums;
using QaNxt.Application.Text;

namespace QaNxt.Application.Forms;

// ---- What the designer produces -------------------------------------------------------

public sealed record DesignedStep(
    BrowserActionType Action,
    string Description,
    LocatorDescriptor? Target = null,
    string? Value = null,
    string? Url = null,
    string? Expected = null,
    string? Attribute = null,
    int? Count = null,
    /// <summary>A planned assertion attached to the step, beyond the verb's own check.</summary>
    AssertionType? ExtraAssertion = null,
    string? ExtraExpected = null,
    bool ExtraNegate = false);

/// <summary>What an <see cref="BrowserActionType.AssertServerEnforces"/> step carries: the
/// form to serialise off the live page, and what the browser objected to.</summary>
public sealed record ServerEnforcementStep(
    [property: JsonPropertyName("form")] LocatorDescriptor Form,
    [property: JsonPropertyName("rule")] string? Rule);

/// <summary>One value a submission carried, with the field it came from so a failure can
/// name it.</summary>
public sealed record SavedValue(
    [property: JsonPropertyName("label")] string Label,
    [property: JsonPropertyName("value")] string Value,
    /// <summary>The control this value belongs in, where the screen being asked about has
    /// one. It is what separates a loss from an abstention: a page carrying a control for
    /// the field and showing it empty is showing the record with part of it gone, whereas a
    /// page with no such control may simply not summarise anything. Unset for the
    /// saved-record read-back, which asks about a page it has not modelled.</summary>
    [property: JsonPropertyName("control")] LocatorDescriptor? Control = null);

/// <summary>What an <see cref="BrowserActionType.AssertSavedValuesReadBack"/> step carries:
/// the values that should still be there when the record is opened again.</summary>
public sealed record SavedValuesStep(
    [property: JsonPropertyName("values")] IReadOnlyList<SavedValue> Values);

public sealed record DesignedTest
{
    public required string Key { get; init; }
    public required string Name { get; init; }
    public required TestCategory Category { get; init; }
    public required string Technique { get; init; }
    public TestPriority Priority { get; init; } = TestPriority.Medium;
    public RiskLevel Risk { get; init; } = RiskLevel.Medium;
    public string Objective { get; init; } = string.Empty;
    public string Preconditions { get; init; } = "None.";
    public string Expected { get; init; } = string.Empty;
    public string? FieldKey { get; init; }
    public required IReadOnlyList<DesignedStep> Steps { get; init; }
    public IReadOnlyList<string> CoverageKeys { get; init; } = Array.Empty<string>();
    public IReadOnlyDictionary<string, string> TestData { get; init; } = new Dictionary<string, string>();
    public string EvidenceRequirements { get; init; } = "Screenshot on failure, network log, console log.";
    public IReadOnlyList<string> Tags { get; init; } = Array.Empty<string>();
    /// <summary>The configured account the test signs in as; null for the primary one.</summary>
    public string? RunAsAccount { get; init; }
}

public sealed record DesignedGap(
    TestCategory Category, string? FieldKey, string Missing, string Reason, string Action, CoverageGapStatus Status);

public sealed record DesignedHumanTask(
    string Key, TestCategory Category, string Title, string Reason, string Steps, string Expected);

public sealed record DesignedFinding(
    FormFindingKind Kind, string Code, string? FieldKey, string Message, string Severity);

/// <summary>Everything one form's analysis produced, and which categories apply to it at all.
/// A category that does not apply (no wizard, no dependencies) is N/A and must not count
/// against the form's score; a category that applies and could not be tested is a gap.</summary>
public sealed record FormDesign(
    IReadOnlyList<DesignedTest> Tests,
    IReadOnlyList<DesignedGap> Gaps,
    IReadOnlyList<DesignedHumanTask> HumanTasks,
    IReadOnlyList<DesignedFinding> Findings,
    IReadOnlySet<TestCategory> Applicable);

/// <summary>An API call discovery saw this form's page make.</summary>
public sealed record CorrelatedEndpoint(string Method, string Path);

public sealed record FormDesignContext(
    Guid FormId,
    DiscoveredFormModel Form,
    string PageUrl,
    string Route,
    string FormName,
    bool HasCredentials,
    IReadOnlyList<CorrelatedEndpoint> Endpoints,
    TestingProfile Profile,
    /// <summary>Words discovery saw on this form's page that name a state a record should
    /// not be moved on from — cancelled, rejected, void. Empty on most pages, and the only
    /// thing that lets a state-transition test be designed at all: without it the designer
    /// would be emitting a question about a record whose state it does not know.</summary>
    IReadOnlyList<string>? PageStateWords = null,
    /// <summary>The steps that have to be completed, in order, before this form's page is
    /// reached — for a form that is a later step of a wizard spread across addresses, and
    /// null for every other form, which is almost all of them.
    ///
    /// Built by <see cref="WizardChain"/> from an observation: the crawl filled a step's
    /// form, pressed its submit, and recorded where it arrived. When it is set, every test
    /// of this form drives the wizard to it rather than opening its address directly, which
    /// on a server-held flow lands on whatever the application renders for someone who
    /// arrived with no state.</summary>
    IReadOnlyList<WizardStep>? StepsToReachThisForm = null,
    /// <summary>The names of the rules the owner stated, in the application's business rules
    /// file, about this form's screen. The page designer turns each into a test; this designer
    /// only needs to know they exist, so that it does not tell the owner to record rules they
    /// have already recorded.</summary>
    IReadOnlyList<string>? StatedRules = null,
    /// <summary>The account this form's screen was reached as, where only one account reached
    /// it; null for every other form. See <see cref="FormTestDesigner.Design"/>.</summary>
    string? ReachedAsAccount = null,
    /// <summary>Whether <see cref="ReachedAsAccount"/> is configured, so its tests can sign in as
    /// it. Then the form is designed normally and every test carries the account.</summary>
    bool RunAsReachedAccount = false,
    /// <summary>The project's business domain (a <see cref="QaNxt.Domain.Projects.BusinessDomains"/>
    /// key), which adds the refusals a tester from that business checks without being told. See
    /// <see cref="DomainKnowledge"/>.</summary>
    string? Domain = null,
    /// <summary>TSC-009: the values the owner's stated `expect accepted` rules for this screen submit.
    /// A domain refusal of the same value is not designed: the stated rule wins, and the conflict is
    /// recorded so someone confirms the rule is meant.</summary>
    IReadOnlyList<BusinessRuleFile.AcceptedValue>? StatedAcceptances = null,
    /// <summary>EXP-011: the defects the owner recorded by kind of field. Each field carrying every
    /// word of a component gets the value that broke it before, and must refuse it.</summary>
    IReadOnlyList<OwnerExpectations.PastDefect>? PastDefects = null);

/// <summary>What an <see cref="BrowserActionType.AssertHiddenMeansForbidden"/> step carries:
/// the control this identity is not given, and the form to read the submission off.</summary>
public sealed record HiddenControlStep(
    [property: JsonPropertyName("control")] LocatorDescriptor Control,
    [property: JsonPropertyName("form")] LocatorDescriptor Form,
    [property: JsonPropertyName("capability")] string? Capability);

/// <summary>What an <see cref="BrowserActionType.AssertStateForbidsAction"/> step carries:
/// the state the record must be in for the question to mean anything, and the form whose
/// submission should be refused while it is.</summary>
public sealed record StateForbidsStep(
    [property: JsonPropertyName("state")] string State,
    [property: JsonPropertyName("form")] LocatorDescriptor Form,
    [property: JsonPropertyName("action")] string? Action);

/// <summary>Designs a form's test suite from what discovery observed about it.
///
/// Deterministic: the same form and profile always produce the same tests, with the same
/// keys, in the same order. No model is involved and nothing is invented — every test
/// traces to a field, a declared constraint, an observed dependency or a property of the
/// form, and every coverage key a test carries names that thing.
///
/// What it cannot do it says: a field whose limits are not declared gets an "unknown
/// boundary" gap rather than an invented limit, a pattern it cannot satisfy is a gap, a
/// rule only a server knows is a gap, and a judgement only a person can make is a human
/// verification task. There is no cap on the number of tests; the form decides it.</summary>
public static class FormTestDesigner
{
    private static readonly System.Text.RegularExpressions.Regex SensitiveField = new(
        @"\b(price|amount|total|subtotal|cost|fee|charge|discount|coupon|promo|voucher|quantity|qty|rate|interest|credit|refund|limit|licen[cs]e|seats?)\b",
        System.Text.RegularExpressions.RegexOptions.IgnoreCase);

    /// <summary>The fields whose names say the server must decide or check their value.</summary>
    /// <summary>The path and the step parameter of where a step leads, or null when the
    /// address names no step or names the page the step is on.</summary>
    public static string? NextStepAddress(string? landed, string pageUrl)
    {
        if (string.IsNullOrWhiteSpace(landed) || !Uri.TryCreate(landed, UriKind.Absolute, out var to)) return null;
        var step = System.Web.HttpUtility.ParseQueryString(to.Query);
        var key = step.AllKeys.FirstOrDefault(k => k is not null && System.Text.RegularExpressions.Regex.IsMatch(k, "^(step|stage|phase)$", System.Text.RegularExpressions.RegexOptions.IgnoreCase));
        var address = key is null ? to.AbsolutePath : $"{to.AbsolutePath}?{key}={step[key]}";
        if (key is null) return null;
        if (Uri.TryCreate(pageUrl, UriKind.Absolute, out var here)
            && System.Web.HttpUtility.ParseQueryString(here.Query)[key] == step[key] && here.AbsolutePath == to.AbsolutePath) return null;
        return address;
    }

    public static IReadOnlyList<string> SensitiveFieldNames(IEnumerable<FormFieldModel> fields)
        => fields.Select(f => f.Name ?? f.Key)
            .Where(n => !string.IsNullOrWhiteSpace(n)
                && SensitiveField.IsMatch(System.Text.RegularExpressions.Regex.Replace(
                    System.Text.RegularExpressions.Regex.Replace(n, "([a-z])([A-Z])", "$1 $2"), "[_\\-.]", " ")))
            .Distinct(StringComparer.OrdinalIgnoreCase).ToList();

    private static readonly Regex SavesWords = new(
        @"^(save|submit|update|apply|send|create|add|confirm|sign ?in|log ?in|register|sign ?up|done|ok|finish|place|pay|book|request|search|go)\b",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex NeverSaves = new(
        @"^(more info|info|help|details|learn more|show|hide|toggle|expand|collapse|open|menu|edit|delete|remove|copy|close|cancel|reset|clear|back|previous|on|off|yes|no|ⓘ|\?|i)$|^(more|show|hide|view|toggle|learn)\b",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    /// <summary>
    /// The control that saves a form drawn without a form element, where no button says it
    /// submits. IdentitySense's settings screen is a set of fields with a "More info" icon
    /// beside each one and "Save Changes" at the bottom; taking the first visible button
    /// pressed "More info", nothing was sent, and 25 tests reported the application as
    /// refusing a valid submission. A button that says it saves is taken first; a button
    /// that only opens, explains or toggles something, or has no words at all, never is;
    /// failing both, the last remaining button, because a form's action follows its fields.
    /// </summary>
    public static FormButtonModel? SaveControl(IReadOnlyList<FormButtonModel> buttons)
    {
        // A save button that says so is taken even while disabled: "Save Changes" is commonly
        // disabled until a field changes, which is exactly what the test does before pressing it.
        var saying = buttons.FirstOrDefault(b => b.Role == "other" && b.Visible && SavesWords.IsMatch(b.Label.Trim()));
        if (saying is not null) return saying;
        var candidates = buttons.Where(b => b.Role == "other" && b.Visible && !b.Disabled).ToList();
        return candidates.LastOrDefault(b => b.Label.Trim().Length > 1 && !NeverSaves.IsMatch(b.Label.Trim()));
    }


    private const string Omit = "\u0000omit";

    /// <summary>
    /// The steps that arrive at a page reached only by completing a journey: open the journey's
    /// first page, complete each page before this one with values it should accept, and confirm
    /// the browser is at this page's address. For page-level tests — opens, accessibility,
    /// layout — whose own address, opened cold, redirects to the first page: run there, each of
    /// them tests the first page under the later page's name.
    ///
    /// Null when a step cannot be completed (a required password, a field nothing valid can be
    /// made for), which the caller reports instead of driving half a journey.
    /// </summary>
    public static IReadOnlyList<DesignedStep>? JourneyPrologue(IReadOnlyList<WizardStep> before, string pageUrl, string pageName)
    {
        if (before.Count == 0) return null;
        var steps = new List<DesignedStep> { new(BrowserActionType.Navigate, $"Open {JourneyStepName(before[0])}", Url: before[0].PageUrl) };
        foreach (var step in before)
        {
            var advance = step.Form.Buttons.FirstOrDefault(b => b.Role == "next")
                ?? step.Form.Buttons.FirstOrDefault(b => b.Role == "submit")
                ?? step.Form.Buttons.FirstOrDefault(b => b.Type == "submit");
            if (advance is null) return null;
            foreach (var field in step.Form.Fields)
            {
                if (field.ReadOnly || field.Disabled || !field.Visible || !field.Required) continue;
                if (field.ControlType == "password") return null;
                var value = ValueSynthesizer.Valid(field).Value;
                if (value is null) return null;
                steps.Add(field.ControlType switch
                {
                    "select" or "multiselect" => new(BrowserActionType.Select, $"Choose \"{value}\" in {field.DisplayName}", field.Locator, value),
                    "radio" => new(BrowserActionType.Check, $"Choose \"{value}\" in {field.DisplayName}",
                        new LocatorDescriptor { Strategy = LocatorStrategy.Css, Value = $"{field.Locator.Value}[value=\"{value.Replace("\"", "\\\"")}\"]" }),
                    "checkbox" or "switch" => new(BrowserActionType.Check, $"Tick {field.DisplayName}", field.Locator),
                    "file" => new(BrowserActionType.Upload, $"Attach a generated file to {field.DisplayName}", field.Locator, value),
                    _ => new(BrowserActionType.Fill, $"Enter a value {field.DisplayName} accepts", field.Locator, value)
                });
            }
            steps.Add(new DesignedStep(BrowserActionType.Click, $"Press \"{advance.Label}\" on {JourneyStepName(step)}", advance.Locator));
        }
        steps.Add(new DesignedStep(BrowserActionType.AssertPreconditionMet, $"Confirm the journey reached {pageName}",
            Url: pageUrl,
            Expected: $"{pageName} was not reached by completing {Say.Count(before.Count, "earlier page")}, so nothing this test checks was observed."));
        return steps;
    }

    private static string JourneyStepName(WizardStep step)
        => string.IsNullOrWhiteSpace(step.Form.StepIndicatorText)
            ? (string.IsNullOrWhiteSpace(step.FormName) ? "the earlier page" : step.FormName)
            : step.Form.StepIndicatorText!.Trim();

    public static FormDesign Design(FormDesignContext ctx)
    {
        var design = DesignAsAnyone(ctx);
        return ctx.ReachedAsAccount is { Length: > 0 } account && ctx.RunAsReachedAccount
            ? design with { Tests = design.Tests.Select(t => t with { RunAsAccount = account }).ToList() }
            : design;
    }

    private static FormDesign DesignAsAnyone(FormDesignContext ctx)
    {
        // A form on a screen only another account was shown cannot be tested as the identity
        // execution signs in as, which is refused that screen. The page designer learned this
        // in defect 156 and the form designer was never told: the demo bank's two supervisor
        // forms on /admin got 72 tests, every one of which failed on "No element matched
        // testId=adjust-account" — a suite that could only report its own controls missing,
        // counted as coverage. One named gap, carrying the account, says what is true.
        if (ctx.ReachedAsAccount is { Length: > 0 } account && !ctx.RunAsReachedAccount)
        {
            return new FormDesign(
                Array.Empty<DesignedTest>(),
                new[]
                {
                    new DesignedGap(TestCategory.Functional, null, $"{ctx.FormName}: form-level tests",
                        $"Discovery reached this form's screen ({ctx.Route}) only as {account}, and no other "
                        + "account was shown it. Tests run as the identity configured for execution, which is "
                        + "refused this screen, so a suite designed from this form's fields could only report "
                        + "them missing.",
                        $"Add {account} as one of the application's sign-in accounts and generate again to test this form as them, or confirm the "
                        + "restriction is intended — the security scan already sends this form's request as "
                        + "each account.", CoverageGapStatus.NotCovered)
                },
                Array.Empty<DesignedHumanTask>(),
                Array.Empty<DesignedFinding>(),
                // Applicable, not N/A: these checks do apply to this form, and another
                // execution identity would answer them.
                new HashSet<TestCategory> { TestCategory.Functional });
        }

        var design = new Builder(ctx);
        design.Run();
        return design.Result();
    }

    /// <summary>
    /// The rows of an all-pairs covering set: every value of every choice is used beside every
    /// value of every other choice at least once. Built greedily and deterministically: each
    /// row takes, choice by choice, the value that covers the most pairs not yet covered.
    /// </summary>
    public static List<int[]> PairwiseRows(IReadOnlyList<int> sizes, int maxRows = 64)
    {
        var uncovered = new HashSet<(int, int, int, int)>();
        for (var i = 0; i < sizes.Count; i++)
            for (var j = i + 1; j < sizes.Count; j++)
                for (var a = 0; a < sizes[i]; a++)
                    for (var b = 0; b < sizes[j]; b++) uncovered.Add((i, a, j, b));
        var rows = new List<int[]>();
        while (uncovered.Count > 0 && rows.Count < maxRows)
        {
            var row = new int[sizes.Count];
            for (var i = 0; i < sizes.Count; i++)
            {
                var best = 0; var bestScore = -1;
                for (var a = 0; a < sizes[i]; a++)
                {
                    // Pairs this value makes with the values already chosen, then with any value still to be chosen.
                    var score = 0;
                    for (var k = 0; k < i; k++) if (uncovered.Contains((k, row[k], i, a))) score += 1000;
                    for (var j = i + 1; j < sizes.Count; j++) for (var b = 0; b < sizes[j]; b++) if (uncovered.Contains((i, a, j, b))) score++;
                    if (score > bestScore) { best = a; bestScore = score; }
                }
                row[i] = best;
            }
            // The first value chosen is the one meeting the most pairs still open, so every row meets at least one.
            for (var i = 0; i < sizes.Count; i++)
                for (var j = i + 1; j < sizes.Count; j++) uncovered.Remove((i, row[i], j, row[j]));
            rows.Add(row);
        }
        return rows;
    }

    private sealed class Builder
    {
        private readonly FormDesignContext _ctx;
        /// <summary>Why the wizard leading to this form could not be driven, when it could
        /// not. Reported as a gap so a flow that was not reached says so rather than being
        /// quietly tested at the wrong screen.</summary>
        private string? _chainRefusal;
        private readonly DiscoveredFormModel _form;
        private readonly TestingProfile _profile;
        private readonly ApplicationKnowledge _known;
        private readonly List<DesignedTest> _tests = new();
        private readonly List<DesignedGap> _gaps = new();
        private readonly List<DesignedHumanTask> _human = new();
        private readonly List<DesignedFinding> _findings = new();
        private readonly HashSet<TestCategory> _applicable = new();
        private readonly HashSet<string> _keys = new(StringComparer.Ordinal);

        private readonly List<FormFieldModel> _fields;
        private readonly FormButtonModel? _submit;
        private readonly FormButtonModel? _next;
        private readonly FormButtonModel? _previous;
        private readonly bool _transactional;
        private readonly bool _credentialForm;
        private readonly FormFieldModel? _usernameField;

        public Builder(FormDesignContext ctx)
        {
            _ctx = ctx;
            _profile = ctx.Profile;
            _known = _profile.Known();
            // A button the owner said must never be pressed is removed before anything is
            // designed, so no test can press it however it is chosen.
            _form = _known.NeverPress.Count == 0 ? ctx.Form
                : ctx.Form with { Buttons = ctx.Form.Buttons.Where(b => !_known.Forbids(b.Label)).ToList() };
            // A radio group's locator names every option in it; anything that targets the group
            // as one field (an assertion, a focus check) targets its first option.
            _fields = _form.Fields.Where(f => !f.ReadOnly && !f.Disabled)
                .Select(f => f.ControlType == "radio" && f.Locator.Nth is null ? f with { Locator = f.Locator with { Nth = 0 } } : f)
                .ToList();
            _submit = _form.Buttons.FirstOrDefault(b => b.Visible && _known.SaveLabels.Any(l => string.Equals(l.Trim(), b.Label?.Trim(), StringComparison.OrdinalIgnoreCase)))
                   ?? _form.Buttons.FirstOrDefault(b => b.Role == "submit")
                   ?? SaveControl(_form.Buttons)
                   // A one-page form's "Continue" is its submit control, whatever an older
                   // discovery labelled it.
                   ?? (_form.IsMultiStep ? null : _form.Buttons.FirstOrDefault(b => b.Role == "next" && b.Type == "submit"));
            _next = _form.Buttons.FirstOrDefault(b => b.Role == "next");
            _previous = _form.Buttons.FirstOrDefault(b => b.Role == "previous");
            _transactional = !string.Equals(_form.Method, "get", StringComparison.OrdinalIgnoreCase) || !_form.HasFormElement || _form.Action is null;
            var passwords = _fields.Count(f => f.ControlType == "password");
            _credentialForm = passwords == 1 && _fields.Count <= 3
                && (_fields.Any(f => f.Autocomplete is "current-password") || _fields.Any(f => Mentions(f, "user", "login", "email")));
            // Which field the configured username goes in, decided here rather than by
            // whichever text field comes first.
            //
            // This was "the required text field", and a sign-in form that marks nothing
            // required — the normal shape for an application that validates on the server
            // — got the password from configuration and a synthesised string in the
            // username. The sign-in was refused, correctly, and eleven tests on one
            // application reported the refusal as a defect in a form that works.
            //
            // The field is identified by what it says it is, which is also how a person
            // and a password manager find it, so a second text field beside it (an
            // organization code, a tenant name) is left to synthesis instead of being
            // given the username too.
            _usernameField = !_credentialForm ? null
                : _fields.FirstOrDefault(f => f.Autocomplete is "username" or "email")
                  ?? _fields.FirstOrDefault(f => f.ControlType != "password"
                        && ValueSynthesizer.IsTextLike(f) && Mentions(f, "user", "login", "email"))
                  // A sign-in form whose single text field names itself nothing useful is
                  // still a sign-in form: with one password and one text field there is no
                  // ambiguity about where the username goes.
                  ?? SoleTextField();
        }

        /// <summary>The one text-like field on the form, or null when there is not exactly one.</summary>
        private FormFieldModel? SoleTextField()
        {
            var candidates = _fields
                .Where(f => f.ControlType != "password" && ValueSynthesizer.IsTextLike(f) && !IsConditional(f))
                .ToList();
            return candidates.Count == 1 ? candidates[0] : null;
        }

        public FormDesign Result()
        {
            // A gap is a statement that something is not covered, and it has to be true of the
            // design it is published beside.
            //
            // The API section publishes "server-side validation" — *"the browser's own validation
            // stops an invalid submission before it reaches the server, so whether the server
            // checks too cannot be seen from the page"* — on every form that validates in the
            // browser. The validation scenarios, written later, send the same refused submission
            // straight to the form's action and ask the server to refuse it too
            // (`AssertServerEnforces`), which is precisely the action that gap recommends: "add an
            // API test that posts invalid values directly to the endpoint". On the demo bank,
            // fourteen forms carried both: a test of the server's validation, and a published
            // claim that it was not covered.
            //
            // So the gap is reconciled against what was actually designed, not against what the
            // API section could see when it ran. Where a design asks the server directly, the gap
            // is withdrawn; where it does not — no required field to refuse, no action
            // discovered, a GET filter — the gap stands, because then it is true.
            var asksTheServer = _tests.Any(t => t.Steps.Any(s => s.Action == BrowserActionType.AssertServerEnforces));
            var gaps = asksTheServer
                ? _gaps.Where(g => !(g.Category == TestCategory.Api && g.Missing == "server-side validation")).ToList()
                : _gaps;
            return new(_tests, gaps, _human, _findings, _applicable);
        }

        /// <summary>Whether a submission can be expected to succeed. Not for a sign-in form
        /// with no credentials configured: there is no valid submission to make.</summary>
        private bool CanSucceed => !_credentialForm || _ctx.HasCredentials;

        public void Run()
        {
            // A form nobody can see until something opens it, and nothing found to open it:
            // every test would wait for a field that never appears and time out, which reads
            // as a slow application. Generate none, and say why.
            if (_form.HiddenAtLoad && _form.Opener is null)
            {
                _gaps.Add(new DesignedGap(TestCategory.Functional, null, "a way to open the form",
                    "The form is hidden when its page loads, and discovery found no control on the page that shows it. Tests would wait for fields nobody can see.",
                    "Record a journey that opens the form (for example its \"Contact us\" button), or discover again after adding the opener's route.",
                    CoverageGapStatus.NotCovered));
                Human(TestCategory.Functional, "open-hidden-form", "open and submit the form",
                    "QA NXT could not find what opens this form, so it generated no tests for it.",
                    $"Open {_ctx.PageUrl}, find the control that shows {Title}, fill it in and submit it.",
                    "The form opens, accepts a valid submission and refuses an empty one.");
                _applicable.Add(TestCategory.Functional);
                return;
            }

            if (_submit is null)
            {
                _gaps.Add(new DesignedGap(TestCategory.Functional, null, "a control that submits the form",
                    "Discovery found no submit control for this form, so nothing can be submitted.",
                    "Check the form in the browser; if it submits on change or through a control outside it, add a test by hand.",
                    CoverageGapStatus.NotCovered));
                _applicable.Add(TestCategory.Functional);
            }

            Smoke();
            Functional();
            Required();
            Validation();
            Boundary();
            RepeatableGroups();
            Equivalence();
            InputValidation();
            EncodingReadBack();
            WhatTheRecordShows();
            TimeZoneReadBack();
            DeleteOwnRecord();
            NumberAndAddressInputs();
            NamesAndPhones();
            Pairwise();
            DomainExpectations();
            PastDefectChecks();
            StatedFormats();
            CrossField();
            Dynamic();
            MultiStep();
            Reliability();
            UniqueValues();
            ErrorHandlingAndRecovery();
            StateTransition();
            Security();
            Accessibility();
            Api();
            Performance();
            Responsive();
            EditIsolation();
            WhatTheFormKeeps();
            Compatibility();
            Visual();
            Exploratory();
            Usability();
            HiddenRulesAndStates();
            DataIntegrityAndWorkflow();
        }

        // ---- Infrastructure ------------------------------------------------------------

        private bool Wanted(TestCategory category)
        {
            if (!_profile.Includes(category)) return false;
            _applicable.Add(category);
            return true;
        }

        private void Add(DesignedTest test)
        {
            if (!_keys.Add(test.Key)) return;
            _tests.Add(_form.Opener is null ? test : test with { Steps = WithOpener(test.Steps) });
        }

        /// <summary>For a form behind an opener (a dialog's "Contact us"), presses the opener
        /// before the first step that uses the form after its page is loaded, reloaded or
        /// returned to. Page-level steps (load time, sideways scrolling) do not need it, and a
        /// reload after submitting is of the result page, which has no opener.</summary>
        private List<DesignedStep> WithOpener(IReadOnlyList<DesignedStep> steps)
        {
            var result = new List<DesignedStep>(steps.Count + 2);
            var pending = false;
            var submitted = false;
            foreach (var step in steps)
            {
                var opensPage = step.Action == BrowserActionType.Navigate && string.Equals(step.Url, _ctx.PageUrl, StringComparison.Ordinal);
                if (opensPage || step.Action == BrowserActionType.GoBack)
                {
                    result.Add(step);
                    pending = true;
                    submitted = false;
                    continue;
                }
                if (step.Action == BrowserActionType.Reload)
                {
                    result.Add(step);
                    pending = !submitted;
                    continue;
                }
                if (step.Action == BrowserActionType.Navigate) { result.Add(step); pending = false; continue; }

                var pageLevel = step.Action is BrowserActionType.SetViewport or BrowserActionType.AssertLoadTimeUnder
                    or BrowserActionType.AssertNoHorizontalScroll or BrowserActionType.ClearCookies or BrowserActionType.SetOffline
                    or BrowserActionType.AssertNoServerError or BrowserActionType.AssertRequests
                    or BrowserActionType.AssertNotColourOnly;
                if (pending && !pageLevel)
                {
                    result.Add(new DesignedStep(BrowserActionType.Click, $"Press \"{_form.Opener!.Label}\" to open the form", _form.Opener.Locator));
                    pending = false;
                }
                result.Add(step);
                if (IsSubmission(step)) submitted = true;
            }
            return result;
        }

        private bool IsSubmission(DesignedStep step)
            => step.Action == BrowserActionType.Press && step.Value == "Enter"
               || step.Action == BrowserActionType.Click && _submit is not null && step.Target == _submit.Locator;

        private string Key(TestCategory category, string technique, string? field = null)
            => $"form:{_ctx.FormId:N}|{TestingProfile.CategoryKey(category)}|{technique}" + (field is null ? string.Empty : $"|{field}");

        private string Title => _ctx.FormName;

        private DesignedTest Test(TestCategory category, string technique, string name, string objective, string expected,
            IReadOnlyList<DesignedStep> steps, string? field = null, TestPriority priority = TestPriority.Medium,
            IEnumerable<string>? coverage = null, IReadOnlyDictionary<string, string>? data = null, string? evidence = null)
        {
            var keys = new List<string> { $"form:{_ctx.FormId:N}", $"category:{TestingProfile.CategoryKey(category)}" };
            if (field is not null) keys.Add($"field:{_ctx.FormId:N}/{field}");
            if (coverage is not null) keys.AddRange(coverage);
            return new DesignedTest
            {
                Key = Key(category, technique, field),
                Name = Truncate($"{Title}: {name}", 300),
                Category = category,
                Technique = technique,
                Priority = priority,
                Risk = priority switch
                {
                    TestPriority.Critical => RiskLevel.Critical, TestPriority.High => RiskLevel.High,
                    TestPriority.Low => RiskLevel.Low, _ => RiskLevel.Medium
                },
                Objective = objective,
                Preconditions = $"{Title} is reachable at {_ctx.Route}.",
                Expected = expected,
                FieldKey = field,
                Steps = steps,
                CoverageKeys = keys.Distinct().ToList(),
                TestData = data ?? new Dictionary<string, string>(),
                EvidenceRequirements = evidence ?? "Screenshot on failure, network log, console log, DOM snapshot on failure.",
                Tags = new[] { "form", Slug(_ctx.Route), TestingProfile.CategoryKey(category) }
            };
        }

        private void Gap(TestCategory category, string? field, string missing, string reason, string action,
            CoverageGapStatus status = CoverageGapStatus.NotCovered)
        {
            if (_gaps.Any(g => g.Category == category && g.FieldKey == field && g.Missing == missing)) return;
            _gaps.Add(new DesignedGap(category, field, missing, reason, action, status));
        }

        private void Human(TestCategory category, string technique, string title, string reason, string steps, string expected)
            => _human.Add(new DesignedHumanTask(Key(category, technique), category, Truncate($"{Title}: {title}", 300), reason, steps, expected));

        /// <summary>
        /// SEC-112: where a form carries a price, a discount, a quantity or a limit and no rule is
        /// stated, the gap names those fields and gives the owner a pair of rules to start from:
        /// the figure the server must work out, and the submission it must refuse. The security
        /// scan already asks whether a client-sent price is trusted; what only the owner can say
        /// is what the right figure is.
        /// </summary>
        private void SensitiveRuleChecklist()
        {
            var sensitive = SensitiveFieldNames(_fields);
            if (sensitive.Count == 0) return;
            var first = sensitive[0];
            Gap(TestCategory.Workflow, null, "server-side rules for price, discount and limits",
                $"{Title} sends {Say.Word(sensitive.Count, "a field", "fields")} whose value the server must decide or check itself "
                + $"({string.Join(", ", sensitive)}), and no rule says what the right value is, so a total worked out wrongly, a discount "
                + "beyond its cap or a quantity past its limit would pass every test here.",
                $"State the rules in the business rules file. For example: `rule {first.ToUpperInvariant()}_IS_CAPPED`, `on {_ctx.Route}`, "
                + $"`submit {first} = <a value beyond the cap>`, `expect refused`, paired with the same rule at an allowed value and "
                + "`expect accepted`; and for a figure the screen shows, `expect total == quantity * price` in the policy's own terms. "
                + "Check also: is a coupon refused once used, is a refund refused above what was paid, is a licence or seat limit "
                + "enforced on the server.",
                CoverageGapStatus.HumanRequired);
        }

        private DesignedStep Open() => new(BrowserActionType.Navigate, $"Open {Title}", Url: _ctx.PageUrl);

        /// <summary>
        /// How a test gets to this form. The prologue every test starts with.
        ///
        /// For almost every form this is one step: open its address. For a form that is a
        /// later step of a wizard spread across addresses it is the whole flow leading to
        /// it — open step one, fill it, press its control, fill step two, press its control
        /// — because its address on its own renders whatever the application shows someone
        /// who arrived with no state. On the banking lab, step three of the transfer wizard
        /// opened directly is a confirmation screen with an empty amount, and twenty-seven
        /// tests were written against the first step with nothing driven past it.
        ///
        /// The prologue ends with a precondition rather than an assertion. If the wizard did
        /// not arrive, this test never asked its question, so it is reported blocked and not
        /// failed: running the oracle anyway would judge the application from whichever
        /// screen the browser landed on, and calling that a defect would be inventing one.
        ///
        /// Changing nothing for a form with no chain is deliberate and is what makes this
        /// safe: <see cref="FormDesignContext.StepsToReachThisForm"/> is null unless
        /// discovery observed the flow, and then this is exactly the single Open it was.
        /// </summary>
        private List<DesignedStep> Reach()
        {
            var chain = _ctx.StepsToReachThisForm;
            if (chain is null || chain.Count == 0) return new List<DesignedStep> { Open() };

            var steps = new List<DesignedStep> { new(BrowserActionType.Navigate, $"Open {StepName(chain[0])}", Url: chain[0].PageUrl) };

            foreach (var step in chain)
            {
                var fill = FillPrecedingStep(step);
                if (fill is null)
                {
                    // A step this cannot complete makes the whole prologue a fiction. Falling
                    // back to opening the address would be worse than useless: it would look
                    // like a test of this screen while testing a screen nobody reaches.
                    _chainRefusal ??= $"{StepName(step)} could not be filled with values it should accept, "
                        + "so the steps before this one cannot be driven.";
                    return new List<DesignedStep> { Open() };
                }
                steps.AddRange(fill);
            }

            // Confirmed by the address as well as the form. A form located by position — the
            // only locator a form with no id or test id has — is present on every page of a
            // journey, so on its own this passed on whichever page the browser was left on, and
            // the next step failed and was filed as the test's failure. The address is the
            // step's own (its path, and its step number where the address carries one).
            steps.Add(new DesignedStep(BrowserActionType.AssertPreconditionMet,
                $"Confirm the wizard reached {Title}", _form.Locator,
                Url: _ctx.PageUrl,
                Expected: $"{Title} was not reached by completing {Say.Count(chain.Count, "earlier step")}, "
                    + "so nothing this test checks was observed."));
            return steps;
        }

        /// <summary>Fills one earlier step of a wizard with values it should accept and
        /// presses the control that moves on. Null when a required field cannot be given a
        /// value, which is reported rather than worked around.</summary>
        private List<DesignedStep>? FillPrecedingStep(WizardStep step)
        {
            var markers = MarkersFor(step);
            var advance = step.Form.Buttons.FirstOrDefault(b => b.Role == "next")
                ?? step.Form.Buttons.FirstOrDefault(b => b.Role == "submit")
                ?? step.Form.Buttons.FirstOrDefault(b => b.Type == "submit");
            if (advance is null) return null;

            var steps = new List<DesignedStep>();
            var chosen = new Dictionary<string, string>(StringComparer.Ordinal);

            foreach (var field in step.Form.Fields)
            {
                if (field.ReadOnly || field.Disabled || !field.Visible) continue;
                // Only what the step insists on. An optional field filled here is noise in
                // every one of this form's tests, and a prologue should be the shortest
                // honest route to the screen under test.
                if (!field.Required) continue;
                if (field.ControlType == "password") return null;

                if (markers.TryGetValue(field.Identity, out var marker))
                {
                    steps.Add(SetStep(field, marker));
                    chosen[field.Identity] = marker;
                    continue;
                }
                var value = ValueSynthesizer.Valid(field);
                if (value.Value is null) return null;
                steps.Add(SetStep(field, value.Value));
                chosen[field.Identity] = value.Value;
            }

            steps.Add(new DesignedStep(BrowserActionType.Click, $"Press \"{advance.Label}\" on {StepName(step)}", advance.Locator));
            return steps;
        }

        /// <summary>
        /// Going back to an earlier step and coming forward again must not lose what the
        /// later steps were told.
        ///
        /// This is the question both labs actually plant, and the forward walk cannot ask
        /// it. The banking wizard's own handler is <c>if (step === 1) state.amount = null;</c>
        /// — the amount goes the moment the customer returns to step one, the payee survives,
        /// and they reach the confirmation screen with an empty field and no warning. Driving
        /// the flow forwards, the wizard carries everything correctly, so the forward check
        /// passes and says nothing. Freight's booking wizard loses step two's dimensions the
        /// same way.
        ///
        /// One test per earlier step that has a step after it. Each reaches the end of the
        /// flow, navigates to that earlier step's own address — which is what its Back link
        /// does — fills that step again and presses on, and then asks whether the step after
        /// it still holds the values it was given. Re-filling the step navigated to is what a
        /// customer does; the assertion is about a *later* step, so a value lost between them
        /// is what shows up, and the failure names the field.
        /// </summary>
        private void StepsSurviveGoingBack(IReadOnlyList<WizardStep> chain, List<DesignedStep> reach)
        {
            for (var index = 0; index < chain.Count - 1; index++)
            {
                var back = chain[index];
                var next = chain[index + 1];

                var refill = FillPrecedingStep(back);
                if (refill is null) continue;

                // What the step after it was given and can therefore be asked about: only a
                // value distinctive enough that finding it proves this test put it there.
                var given = new List<SavedValue>();
                foreach (var (identity, marker) in MarkersFor(next))
                {
                    var field = next.Form.Fields.FirstOrDefault(f => f.Identity == identity);
                    if (field is not null) given.Add(new SavedValue(field.DisplayName, marker, field.Locator));
                }
                if (given.Count == 0) continue;

                var payload = JsonSerializer.Serialize(new SavedValuesStep(given), JsonDefaults.Options);
                var steps = new List<DesignedStep>(reach)
                {
                    new(BrowserActionType.Navigate, $"Go back to {StepName(back)}", Url: back.PageUrl)
                };
                steps.AddRange(refill);
                steps.Add(new DesignedStep(BrowserActionType.AssertStepCarriesAnswers,
                    $"Confirm {StepName(next)} still holds {Say.Count(given.Count, "answer")} after going back",
                    Value: payload));

                Add(Test(TestCategory.MultiStep, $"back-to-step:{index + 1}",
                    $"keeps the later answers when the customer goes back to {StepName(back)}",
                    "Returning to an earlier step and pressing on does not empty the steps after it.",
                    $"{StepName(next)} still holds what it was given.",
                    steps, null, TestPriority.High,
                    new[] { "state:step-back", $"wizard:back-to-{index + 1}" }));
            }
        }

        /// <summary>A test's steps: the prologue that reaches this form, then these.</summary>
        private List<DesignedStep> From(params DesignedStep[] rest) => Reach().Concat(rest).ToList();

        /// <summary>
        /// The values a wizard step is filled with that can be recognised again afterwards.
        ///
        /// `QANXT-` and eight hex characters of the step's form and field, which is what the
        /// saved-record read-back uses and for the reason its comment gives: *a value found
        /// on the page was put there by this test and not already showing*. Reusing the
        /// ordinary synthesiser here instead produced a false pass of the worst kind. Its
        /// value for a plain text field is "QA NXT test", and this lab's every page carries
        /// a footer reading "Synthetic application. Part of the QA NXT test lab." — so the
        /// value the oracle looked for was a substring of boilerplate on every screen, and
        /// it passed unconditionally whatever the wizard had done.
        ///
        /// Only free text carries a marker, again as the read-back has it. A select must
        /// hold one of its real options, a number comes back rounded and a date reformatted,
        /// so none of them is a value that can be matched as it went in. Those fields are
        /// still filled — the step has to be completed — they are simply not asked about.
        /// </summary>
        private Dictionary<string, string> MarkersFor(WizardStep step)
        {
            var markers = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (var field in step.Form.Fields)
            {
                if (field.ReadOnly || field.Disabled || !field.Visible || !field.Required) continue;
                if (field.ControlType == "decimal")
                {
                    // An amount is a value worth carrying, and losing one is NB_D31 exactly. Once
                    // the amount stopped being typed as text (defect 154, correctly), a payment
                    // wizard had no field left to mark and the question was silently never asked.
                    // A small figure with unusual pence is distinctive enough to recognise
                    // afterwards and too small to trip a limit; outside the field's own bounds it
                    // is not used.
                    var amount = DistinctiveAmount($"{step.FormId:N}/{field.Identity}");
                    if (WithinBounds(field, amount)) markers[field.Identity] = amount;
                    continue;
                }
                if (!ValueSynthesizer.IsFreeText(field)) continue;
                var marker = $"QANXT-{ShortHash($"{step.FormId:N}/{field.Identity}")}";
                if (!ValueSynthesizer.Satisfies(field, marker)) continue;
                markers[field.Identity] = marker;
            }
            return markers;
        }

        /// <summary>Between 11.11 and 89.99, never a round number of pence, so it reads as
        /// typed rather than as a default or a total the screen already shows.</summary>
        private static string DistinctiveAmount(string seed)
        {
            var hash = (uint)StableHash(seed);
            var pounds = 11 + (int)(hash % 79);
            var pence = 11 + (int)((hash / 79) % 89);
            if (pence % 10 == 0) pence += 1;
            return $"{pounds}.{pence:00}";
        }

        private static int StableHash(string text)
        {
            unchecked
            {
                var hash = (int)2166136261;
                foreach (var ch in text) hash = (hash ^ ch) * 16777619;
                return hash;
            }
        }

        private static bool WithinBounds(FormFieldModel field, string value)
        {
            var number = decimal.Parse(value, System.Globalization.CultureInfo.InvariantCulture);
            static decimal? Read(string? text) => decimal.TryParse(text,
                System.Globalization.NumberStyles.Number, System.Globalization.CultureInfo.InvariantCulture, out var v) ? v : null;
            if (Read(field.Constraint("min")) is { } min && number < min) return false;
            if (Read(field.Constraint("max")) is { } max && number > max) return false;
            return true;
        }

        private static string StepName(WizardStep step)
            => string.IsNullOrWhiteSpace(step.Form.StepIndicatorText)
                ? (string.IsNullOrWhiteSpace(step.FormName) ? "the earlier step" : step.FormName)
                : step.Form.StepIndicatorText!.Trim();
        private DesignedStep SubmitStep(string? value = null) => new(BrowserActionType.Click,
            value is null ? $"Press \"{_submit!.Label}\"" : $"Press \"{_submit!.Label}\" repeatedly", _submit!.Locator, Value: value);
        private DesignedStep Rejected(string why) => new(BrowserActionType.AssertFormRejected, why, _form.Locator);

        /// <summary>
        /// A refusal, and then the question of whether the refusal is real.
        ///
        /// A rule enforced in the browser alone is not enforced. The form's own endpoint is
        /// reachable without a browser, so after establishing that the page refused these
        /// values, the same submission is sent straight to the action and the refusal is
        /// asked for again. Three of the freight lab's planted defects are exactly this —
        /// a credit limit checked on the form and not in the handler, a settlement hidden
        /// from a viewer and not refused, a rejected declaration the UI will not offer to
        /// release and the endpoint will — and the engine passed over all three, because
        /// every test it wrote went through the DOM.
        ///
        /// Emitted only where it can mean something. A GET filter box enforces nothing, a
        /// form whose action discovery never saw cannot be addressed, and the pair is only
        /// legible when the browser-side refusal is checked first: on its own, a server
        /// accepting a value nothing objects to is an unconstrained field, not a defect.
        /// </summary>
        /// <summary>A step of a journey discovery joined: one with steps before it, or one whose
        /// submission was observed leading to the next step's address.</summary>
        private bool IsJourneyStep => _ctx.StepsToReachThisForm is { Count: > 0 }
            || FormTestDesigner.NextStepAddress(_form.SubmittingLedTo, _ctx.PageUrl) is not null;

        private IEnumerable<DesignedStep> RefusedEverywhere(string why, string? rule = null)
        {
            yield return Rejected(why);
            foreach (var step in ServerAlso(rule)) yield return step;
        }

        /// <summary>The server half of <see cref="RefusedEverywhere"/>, for a scenario that
        /// already emits its own refusal step and only needs the endpoint asked too.</summary>
        private IEnumerable<DesignedStep> ServerAlso(string? rule)
        {

            if ((!_transactional && !IsJourneyStep) || _form.Action is null) yield break;
            // A GET filter box enforces nothing. A GET step of a journey does: the server decides
            // whether the answers move the customer on, and a term of 361 months refused by the
            // browser and accepted by the server is the same defect whichever verb carries it.
            if (string.Equals(_form.Method, "get", StringComparison.OrdinalIgnoreCase) && !IsJourneyStep) yield break;

            // The locator is serialised as itself, through the same options the rest of the
            // wire uses. Hand-building it produced "testid" where the worker's grammar says
            // "testId", which resolves to no strategy at all — and dropped the fallbacks,
            // name and nth that make the locator work in the first place.
            var payload = JsonSerializer.Serialize(new ServerEnforcementStep(_form.Locator, rule),
                JsonDefaults.Options);

            yield return new DesignedStep(BrowserActionType.AssertServerEnforces,
                "Confirm the server refuses it too, and not only the browser", Value: payload);
        }
        /// <summary>
        /// What "the submission was accepted" means, which depends on what the form is for.
        ///
        /// AssertFormAccepted looks for a success message or for the form to be gone, and
        /// neither happens on a search or filter box: it re-renders the same page with the
        /// same controls, which is the correct behaviour and exactly what the oracle reads
        /// as a silent refusal. Measured on a ten-page crawl of a freight application: 19 of
        /// 26 failures were this, all of them on the four GET forms — "Customers accepts a
        /// complete valid submission" failing on a list page's search box. Every application
        /// has a search box on every list page, so this fires everywhere and buries the
        /// findings that matter.
        ///
        /// _transactional already distinguishes the two, and already gates the reliability
        /// and data-integrity tests. It was not applied here. For a form that changes
        /// nothing, the honest claim is that the application handled the submission without
        /// erroring — which is what AssertNoServerError establishes, along with no uncaught
        /// script error and no stack trace shown to the user.
        /// </summary>
        private DesignedStep Accepted(string why) => _transactional
            ? new(BrowserActionType.AssertFormAccepted, why, _form.Locator)
            : new(BrowserActionType.AssertNoServerError,
                $"{why} — a filter re-renders its own page, so acceptance here means the "
                + "application handled it without erroring");
        /// <summary>The text the owner said the screen shows once a save worked, checked after a
        /// valid submission. Acceptance is otherwise read from how the page behaves, which is
        /// a guess on a screen that saves in place.</summary>
        private IEnumerable<DesignedStep> SavedWhen()
            => _known.SavedWhen.Select(text => new DesignedStep(BrowserActionType.AssertText,
                $"Confirm the screen says \"{text}\", which the owner said it shows once a save worked",
                new LocatorDescriptor { Strategy = LocatorStrategy.Css, Value = "body" }, Expected: text));

        private DesignedStep NoServerError() => new(BrowserActionType.AssertNoServerError, "Confirm the application handled it without a server error or leaked detail");

        private static bool Mentions(FormFieldModel field, params string[] terms)
        {
            var haystack = $"{field.Name} {field.Label} {field.AccessibleName} {field.Placeholder} {field.ElementId} {field.Autocomplete}".ToLowerInvariant();
            return terms.Any(t => haystack.Contains(t, StringComparison.Ordinal));
        }

        private bool IsStepHidden(FormFieldModel field) => _form.IsMultiStep && field.Group != _form.VisibleGroup;
        private bool IsConditional(FormFieldModel field) => !field.Visible && !IsStepHidden(field);

        // ---- Filling a form validly -----------------------------------------------------

        private sealed record Fill(List<DesignedStep> Steps, Dictionary<string, string> Data, string? Failure);

        /// <summary>The steps that fill the form with values it should accept, field by field,
        /// step by step for a wizard. <paramref name="overrides"/> replaces a field's value
        /// (<see cref="Omit"/> leaves it untouched); <paramref name="reveal"/> forces a trigger
        /// value so a conditional field appears. Optional fields are filled only when
        /// <paramref name="includeOptional"/> says so.</summary>
        private Fill FillValid(IReadOnlyDictionary<string, string>? overrides = null, bool includeOptional = true,
            int throughGroup = int.MaxValue, bool clickNextAfterLastGroup = false)
        {
            overrides ??= new Dictionary<string, string>();
            // A value given for a conditional field means that field has to be shown first:
            // its trigger is set to the answer the probe saw reveal it. Without this a test
            // of the referral code typed nothing, because the field it meant was hidden.
            var withTriggers = new Dictionary<string, string>(overrides, StringComparer.Ordinal);
            foreach (var (key, value) in overrides)
            {
                if (value == Omit) continue;
                var conditional = _fields.FirstOrDefault(f => f.Identity == key);
                if (conditional is null || !IsConditional(conditional)) continue;
                var reveal = _form.Dependencies.FirstOrDefault(d => d.Shows.Contains(key));
                if (reveal is not null && !withTriggers.ContainsKey(reveal.Trigger)) withTriggers[reveal.Trigger] = reveal.TriggerValue;
            }
            // A value forced into a new password goes into its confirmation too. Otherwise a
            // boundary test of the password is refused because the two differ, and an exactly-
            // minimum password the application accepts reads as the minimum not being honoured.
            foreach (var (key, value) in overrides)
            {
                if (value == Omit || _fields.FirstOrDefault(f => f.Identity == key) is not { ControlType: "password" }) continue;
                foreach (var twin in _fields.Where(f => f.ControlType == "password" && f.Identity != key && IsConfirmation(f) && !overrides.ContainsKey(f.Identity)))
                    withTriggers[twin.Identity] = value;
            }
            overrides = withTriggers;
            var steps = new List<DesignedStep>();
            var data = new Dictionary<string, string>(StringComparer.Ordinal);
            var revealed = new HashSet<string>(StringComparer.Ordinal);
            var groups = _form.IsMultiStep ? _fields.Select(f => f.Group).Distinct().OrderBy(g => g).ToList() : new List<int> { 0 };

            foreach (var group in groups)
            {
                if (group > throughGroup) break;
                foreach (var field in _fields.Where(f => !_form.IsMultiStep || f.Group == group))
                {
                    if (IsConditional(field) && !revealed.Contains(field.Identity)) continue;
                    var hasOverride = overrides.TryGetValue(field.Identity, out var forced);
                    if (hasOverride && forced == Omit) continue;

                    var optional = !field.Required;
                    if (!hasOverride && optional && !includeOptional) continue;
                    if (!hasOverride && field.ControlType is "checkbox" or "switch" && optional) continue;

                    string? value = forced;
                    if (!hasOverride)
                    {
                        var synthesis = SynthesiseFor(field, revealed, data);
                        if (!synthesis.Ok)
                        {
                            if (optional) continue;
                            return new Fill(steps, data, $"{field.DisplayName}: {synthesis.Reason}");
                        }
                        value = synthesis.Value;
                    }

                    steps.Add(SetStep(field, value!));
                    data[field.Identity] = value!;
                    foreach (var dependency in _form.Dependencies.Where(d => d.Trigger == field.Identity && d.TriggerValue == TriggerValueOf(field, value!)))
                        foreach (var shown in dependency.Shows) revealed.Add(shown);
                }

                var isLast = group == groups.Last() || group == throughGroup;
                if (_form.IsMultiStep && _next is not null && (!isLast || clickNextAfterLastGroup) && group < groups.Last())
                    steps.Add(new DesignedStep(BrowserActionType.Click, $"Press \"{_next.Label}\"", _next.Locator));
            }
            return new Fill(steps, data, null);
        }

        private static string TriggerValueOf(FormFieldModel field, string value)
            => field.ControlType is "checkbox" or "switch" ? (value == "off" ? "off" : "on") : value;

        /// <summary>A field asking for a password a second time: its name or label says so.</summary>
        private static bool IsConfirmation(FormFieldModel field)
            => System.Text.RegularExpressions.Regex.IsMatch($"{field.Name} {field.ElementId} {field.Label} {field.AccessibleName}",
                @"confirm|repeat|again|re-?type|re-?enter|verify|verification|password_?2|password2", System.Text.RegularExpressions.RegexOptions.IgnoreCase);

        private ValueSynthesizer.Synthesis SynthesiseFor(FormFieldModel field, HashSet<string> revealed, Dictionary<string, string> chosen)
        {
            // A sign-in form is filled with the application's configured credentials. Without
            // them it is filled with credentials that cannot be valid, which is enough for
            // every test that expects a refusal; tests that expect acceptance check
            // CanSucceed and are not generated.
            if (_credentialForm && field.ControlType == "password")
                return ValueSynthesizer.Synthesis.Of(_ctx.HasCredentials ? "${secret:app_password}" : "Not-the-Passw0rd!");
            if (_credentialForm && _usernameField is not null && field.Identity == _usernameField.Identity)
                return ValueSynthesizer.Synthesis.Of(_ctx.HasCredentials ? "${secret:app_username}" : "qa-nxt-unknown-user");

            // The owner's own value for this field, ahead of anything synthesised: they know
            // what a valid id number or account code looks like in this application.
            if (_known.ValueFor(field) is { } known) return ValueSynthesizer.Synthesis.Of(known);
            if (_known.FormatFor(field) is { } format && ValueSynthesizer.Satisfies(field, format.Valid)) return ValueSynthesizer.Synthesis.Of(format.Valid);
            // Then what anyone in the project's business would type: an IBAN into an IBAN box.
            if (DomainKnowledge.ValidValueFor(_ctx.Domain, field) is { } usual) return ValueSynthesizer.Synthesis.Of(usual);

            switch (field.ControlType)
            {
                case "select":
                case "multiselect":
                {
                    // A select repopulated by another field takes its options from what the
                    // probe saw for the value that field was given.
                    var parent = _form.Dependencies.FirstOrDefault(d => d.OptionsOf.ContainsKey(field.Identity)
                        && chosen.TryGetValue(d.Trigger, out var parentValue) && parentValue == d.TriggerValue);
                    var options = parent is not null
                        ? parent.OptionsOf[field.Identity].Where(o => !IsPlaceholderLabel(o)).ToList()
                        : field.Options.Where(o => !o.Disabled && o.Value.Length > 0).Select(o => o.Value).ToList();
                    if (options.Count == 0)
                        return ValueSynthesizer.Synthesis.Cannot("It has no option with a value to choose.");

                    // Two selects drawn from the same list must not both take its first option.
                    //
                    // Each select was filled independently, so a transfer form's "From site"
                    // and "To site" — the same list of warehouses — both received the first
                    // one, and the application correctly refused a transfer from Felixstowe
                    // to Felixstowe. The happy-path test then reported that a valid
                    // submission was rejected.
                    //
                    // Measured on a 137-screen freight application: this shape appears on
                    // every transfer, every origin-and-destination pair and every
                    // move-between form, and the engine cannot fill any of them. The values
                    // it chose were each individually valid, which is why nothing in the
                    // single-field synthesis could see the problem.
                    //
                    // Where the list is too short to go round — three selects over two
                    // options — the first option is taken again rather than giving up: a
                    // duplicate is what the application has to cope with anyway, and no test
                    // at all is worse than one that may be refused.
                    var takenFromTheSameList = chosen
                        .Select(entry => (Value: entry.Value,
                            Other: _fields.FirstOrDefault(f => f.Identity == entry.Key)))
                        .Where(pair => pair.Other is not null
                                    && pair.Other.ControlType is "select" or "multiselect"
                                    && DrawsFromTheSameList(pair.Other, field))
                        .Select(pair => pair.Value)
                        .ToHashSet(StringComparer.Ordinal);

                    var pick = options.FirstOrDefault(option => !takenFromTheSameList.Contains(option))
                               ?? options[0];
                    return ValueSynthesizer.Synthesis.Of(pick);
                }
                case "radio":
                {
                    var option = field.Options.FirstOrDefault(o => !o.Disabled);
                    return option is not null ? ValueSynthesizer.Synthesis.Of(option.Value) : ValueSynthesizer.Synthesis.Cannot("It has no option.");
                }
                case "checkbox":
                case "switch":
                    return ValueSynthesizer.Synthesis.Of("on");
                case "file":
                    return ValueSynthesizer.ValidUpload(field);
                case "range":
                    return ValueSynthesizer.Synthesis.Cannot("A slider cannot be typed into.");
                default:
                    if (SliderBeside(field) is { } slider) return ValueSynthesizer.Valid(slider);
                    return ValueSynthesizer.Valid(field);
            }
        }

        /// <summary>
        /// The slider a plain text box stands beside, when the box is that slider's typed value.
        ///
        /// Settings screens draw a threshold as a slider with a box showing its number, and the
        /// box is usually an untyped input. Filled as free text it got "QA NXT test" in a
        /// percentage, so the valid submission was invalid. A text box next to a slider in the
        /// same group, either side, is filled with a number the slider itself would accept.
        /// </summary>
        private FormFieldModel? SliderBeside(FormFieldModel field)
        {
            if (field.ControlType != "text") return null;
            var all = _form.Fields;
            var index = all.FindIndex(f => f.Identity == field.Identity);
            if (index < 0) return null;
            foreach (var neighbour in new[] { index - 1, index + 1 })
            {
                if (neighbour < 0 || neighbour >= all.Count) continue;
                var candidate = all[neighbour];
                if (candidate.ControlType == "range" && candidate.Group == field.Group
                    && (SharesAWord(candidate, field) || decimal.TryParse(field.DefaultValue, System.Globalization.NumberStyles.Float,
                        System.Globalization.CultureInfo.InvariantCulture, out _)))
                    return candidate;
            }
            return null;
        }

        // Adjacent is not enough on its own: a slider sits between two fields, and the one that is
        // its value is the one named like it ("threshold" beside "thresholdRange") or already
        // holding its number.
        private static bool SharesAWord(FormFieldModel a, FormFieldModel b)
        {
            static HashSet<string> Words(FormFieldModel f) => System.Text.RegularExpressions.Regex
                .Split(System.Text.RegularExpressions.Regex.Replace($"{f.Label} {f.Name} {f.Key} {f.ElementId}", "([a-z])([A-Z])", "$1 $2"), @"[^A-Za-z]+")
                .Where(w => w.Length >= 4).Select(w => w.ToLowerInvariant())
                .Where(w => w is not ("value" or "input" or "field" or "range" or "slider"))
                .ToHashSet();
            return Words(a).Overlaps(Words(b));
        }

        /// <summary>
        /// Whether two selects offer the same choices, so giving them the same value means
        /// naming one thing twice.
        ///
        /// Compared by the option values rather than by field name, because a from/to pair
        /// is only one of the shapes this takes: a swap between accounts, a reassignment
        /// between users and a move between sites all read differently and behave the same.
        /// </summary>
        private static bool DrawsFromTheSameList(FormFieldModel a, FormFieldModel b)
        {
            var left = a.Options.Where(o => o.Value.Length > 0).Select(o => o.Value).ToHashSet(StringComparer.Ordinal);
            if (left.Count == 0) return false;
            var right = b.Options.Where(o => o.Value.Length > 0).Select(o => o.Value).ToHashSet(StringComparer.Ordinal);
            return left.SetEquals(right);
        }

        private static bool IsPlaceholderLabel(string label)
            => label.Length == 0 || Regex.IsMatch(label, @"^(choose|select|please|--|—|\.\.\.|…)", RegexOptions.IgnoreCase);

        /// <summary>The step that puts a value into a field, in whatever way the control takes one.</summary>
        private DesignedStep SetStep(FormFieldModel field, string value) => field.ControlType switch
        {
            "select" or "multiselect" => new(BrowserActionType.Select, $"Choose \"{value}\" in {field.DisplayName}", field.Locator, value),
            "radio" => new(BrowserActionType.Check, $"Choose \"{value}\" in {field.DisplayName}", RadioOption(field, value)),
            "checkbox" or "switch" => value == "off"
                ? new(BrowserActionType.Uncheck, $"Clear {field.DisplayName}", field.Locator)
                : new(BrowserActionType.Check, $"Tick {field.DisplayName}", field.Locator),
            "file" => new(BrowserActionType.Upload, $"Attach a generated file to {field.DisplayName}", field.Locator, value),
            _ => new(BrowserActionType.Fill, $"Enter {Describe(value)} in {field.DisplayName}", field.Locator, value)
        };

        private static LocatorDescriptor RadioOption(FormFieldModel field, string value)
            => new() { Strategy = LocatorStrategy.Css, Value = $"{field.Locator.Value}[value=\"{value.Replace("\"", "\\\"")}\"]" };

        private static string Describe(string value)
        {
            if (value.StartsWith("${secret:", StringComparison.Ordinal)) return "the configured credential";
            if (value.Length > 40) return $"a {value.Length}-character value";
            if (value.Length == 0) return "nothing";
            if (value.Trim().Length == 0) return $"{Say.Count(value.Length, "space")}";
            return $"\"{value}\"";
        }

        // ---- Smoke and functional -------------------------------------------------------

        private void Smoke()
        {
            if (!Wanted(TestCategory.Smoke)) return;
            var steps = Reach();
            foreach (var field in _fields.Where(f => f.Visible && f.ControlType != "radio"))
                steps.Add(new(BrowserActionType.AssertVisible, $"Confirm {field.DisplayName} is shown", field.Locator));
            // A save control disabled until something changes is the normal shape of a settings
            // screen, and asserting it enabled on arrival reported that design as a bug.
            if (_submit is not null && _submit.Visible && !_submit.Disabled)
                steps.Add(new(BrowserActionType.AssertEnabled, $"Confirm \"{_submit.Label}\" can be pressed", _submit.Locator));
            if (steps.Count == 1) steps.Add(new(BrowserActionType.AssertVisible, "Confirm the form is shown", _form.Locator));
            Add(Test(TestCategory.Smoke, "renders", "renders with its fields and an enabled submit control",
                "Every field discovery found is shown and the form can be submitted.",
                "All fields are visible and the submit control is enabled.", steps, priority: TestPriority.High));
        }

        private void Functional()
        {
            if (_submit is null || !Wanted(TestCategory.Functional)) return;
            var full = FillValid();
            if (!CanSucceed)
            {
                Gap(TestCategory.Functional, null, "a successful sign-in",
                    "This is a sign-in form and the application has no credentials configured in QA NXT, so a valid submission cannot be made.",
                    "Configure the application's credentials, then generate again.", CoverageGapStatus.HumanRequired);
                Human(TestCategory.Functional, "credential-sign-in", "sign in with valid credentials",
                    "The application has no credentials configured in QA NXT, so a successful sign-in cannot be automated.",
                    $"Open {_ctx.PageUrl}. Sign in with a valid account.", "You are signed in and taken to the signed-in area.");
                return;
            }
            if (full.Failure is not null)
            {
                Gap(TestCategory.Functional, null, "a valid submission",
                    $"No valid value could be produced for {full.Failure}", "Add a valid test-data value for the field, or a test by hand.",
                    CoverageGapStatus.NotCovered);
                return;
            }

            var priority = _transactional ? TestPriority.Critical : TestPriority.High;
            Add(Test(TestCategory.Functional, "happy-path", "accepts a complete valid submission",
                "A submission with every field validly completed is accepted.",
                "The form is accepted: a confirmation is shown or the application moves on, with no error.",
                Reach().Concat(full.Steps).Append(SubmitStep()).Append(Accepted("Confirm the submission was accepted")).Concat(SavedWhen()).Append(NoServerError()).ToList(),
                priority: priority, data: full.Data, coverage: _fields.Select(f => $"field:{_ctx.FormId:N}/{f.Identity}")));

            // Not on a sign-in form whose credential fields are not marked required: the
            // minimal submission is then an empty one, which every sign-in refuses and
            // should. The test reported that correct refusal as a defect.
            var optionalCredential = _credentialForm
                && _fields.Any(f => !f.Required
                    && (f.ControlType == "password"
                        || (_usernameField is not null && f.Identity == _usernameField.Identity)));
            if (optionalCredential)
            {
                Gap(TestCategory.Functional, null, "a submission with only the required fields",
                    "This is a sign-in form and its credential fields are not marked required, so a "
                    + "submission with only the required fields carries no credentials. Every sign-in "
                    + "refuses that, correctly, so there is nothing for the test to establish.",
                    "Mark the credential fields required if they are, or test this by hand.",
                    CoverageGapStatus.Unsupported);
            }
            if (!optionalCredential && _fields.Any(f => !f.Required && !IsConditional(f)))
            {
                var minimal = FillValid(includeOptional: false);
                if (minimal.Failure is null)
                {
                    Add(Test(TestCategory.Functional, "required-only", "accepts a submission with only the required fields",
                        "Optional fields really are optional.",
                        "The form is accepted with every optional field left empty.",
                        Reach().Concat(minimal.Steps).Append(SubmitStep()).Append(Accepted("Confirm the submission was accepted"))
                            // FUN-020: the optional fields left empty must not come back as "undefined",
                            // "null" or NaN on the screen the submission lands on.
                            .Append(new DesignedStep(BrowserActionType.AssertNoBrokenValues,
                                "Confirm no field left empty is shown as \"undefined\", \"null\" or NaN", Value: "{\"emptyFields\":true}"))
                            .ToList(),
                        priority: TestPriority.High, data: minimal.Data));
                }
            }
        }

        // ---- Required fields ------------------------------------------------------------

        private void Required()
        {
            if (_submit is null) return;
            var required = _fields.Where(f => f.Required && !IsConditional(f)).ToList();
            if (required.Count == 0 || !Wanted(TestCategory.Negative)) return;

            // A wizard refuses an empty first step at "Next"; that is the multi-step test's job.
            if (!_form.IsMultiStep)
                Add(Test(TestCategory.Negative, "submit-empty", "refuses an empty submission",
                    "Submitting without completing the required fields is refused.",
                    "The form is not accepted and says what is missing.",
                    From(SubmitStep(), Rejected("Confirm the submission was refused") ),
                    priority: TestPriority.High, coverage: required.Select(f => $"rule:{_ctx.FormId:N}/{f.Identity}/required")));

            // ACC-028: the same empty submission, pressed from the keyboard, asking whether what the
            // page then says reaches a screen reader. Empty, so nothing is saved.
            if (!_form.IsMultiStep && Wanted(TestCategory.Accessibility))
                Add(Test(TestCategory.Accessibility, "status-announced", "announces what it says after a submission (WCAG 4.1.3)",
                    "The messages shown when the form is submitted empty are in a live region, take focus, or are named by the field focus moves to.",
                    "Every new message reaches a screen reader without the user going to look for it.",
                    From(new DesignedStep(BrowserActionType.AssertStatusAnnounced, $"Press \"{_submit.Label}\" from the keyboard with the form empty and follow what it says", _submit.Locator)),
                    priority: TestPriority.Medium));

            foreach (var field in required.Where(CanBeLeftEmpty))
            {
                var fill = Omitting(field, Omit)!;
                if (fill.Failure is not null) { FillGap(TestCategory.Negative, field, fill.Failure); continue; }
                Add(Test(TestCategory.Negative, "required", $"refuses a submission without {field.DisplayName}",
                    $"{field.DisplayName} is required: leaving only it empty is refused.",
                    $"The form is not accepted and {field.DisplayName} is reported as missing.",
                    fill.Steps.Concat(RefusedEverywhere($"Confirm the submission without {field.DisplayName} was refused", $"{field.DisplayName} is required")).ToList(),
                    field.Identity, TestPriority.High, new[] { $"rule:{_ctx.FormId:N}/{field.Identity}/required" }, fill.Data));

                if (ValueSynthesizer.IsTextLike(field) && field.ControlType != "password")
                {
                    var spaces = Omitting(field, "   ")!;
                    if (spaces.Failure is null)
                    {
                        Add(Test(TestCategory.Negative, "whitespace-only", $"refuses {field.DisplayName} containing only spaces",
                            $"Spaces alone are not a value for {field.DisplayName}.",
                            $"The form is not accepted; {field.DisplayName} is treated as empty.",
                            spaces.Steps.Append(Rejected("Confirm the whitespace-only value was refused")).ToList(),
                            field.Identity, TestPriority.Medium, new[] { $"rule:{_ctx.FormId:N}/{field.Identity}/whitespace" }, spaces.Data));
                    }

                    var valid = ValueSynthesizer.Valid(field);
                    if (valid.Ok && !_credentialForm)
                    {
                        var cleared = Omitting(field, valid.Value!)!;
                        var index = cleared.Steps.FindIndex(st => st.Target == field.Locator && st.Action == BrowserActionType.Fill);
                        if (cleared.Failure is null && index >= 0)
                        {
                            cleared.Steps.Insert(index + 1, new(BrowserActionType.Clear, $"Clear {field.DisplayName} again", field.Locator));
                            Add(Test(TestCategory.Negative, "required-after-clear", $"refuses {field.DisplayName} after it is typed and cleared",
                                "A required field that was completed and then emptied is still required.",
                                $"The form is not accepted and {field.DisplayName} is reported as missing.",
                                cleared.Steps.Append(Rejected("Confirm the cleared field was refused")).ToList(),
                                field.Identity, TestPriority.Medium, new[] { $"rule:{_ctx.FormId:N}/{field.Identity}/required" }, cleared.Data));
                        }
                    }
                }
            }

            foreach (var field in _fields.Where(f => f.Required && !CanBeLeftEmpty(f)))
            {
                Gap(TestCategory.Negative, field.Identity, "an empty choice",
                    $"{field.DisplayName} always has an option selected, so leaving it empty cannot be tried in the browser.",
                    "Check the server refuses a request without it, with an API test.", CoverageGapStatus.PartiallyCovered);
            }
        }

        /// <summary>The steps that leave one field out and press the control that should then
        /// refuse: the submit button, or for a field on an earlier wizard step, that step's
        /// "Next" — a wizard stops there, and filling the later steps would never happen.</summary>
        /// <summary>Whether the browser lets a person leave this field empty at all.
        ///
        /// A required select whose every option carries a value always has one chosen, so a test
        /// that "leaves it out" submits the default instead — and the demo bank's dispute form,
        /// asked to refuse a submission without a transaction, accepted one with a transaction
        /// in it, and that was filed as an application defect: "Expected the submission to be
        /// refused, but it was accepted". The same design already published the gap saying this
        /// cannot be tried in the browser. Every test that omits a field asks this first.</summary>
        private static bool CanBeLeftEmpty(FormFieldModel field)
            => !(field.ControlType == "select" && field.Options.Count > 0 && field.Options.All(o => o.Value.Length > 0));

        private Fill? Omitting(FormFieldModel field, string replacement)
        {
            var overrides = new Dictionary<string, string> { [field.Identity] = replacement };
            if (!_form.IsMultiStep)
            {
                var fill = FillValid(overrides);
                if (fill.Failure is not null) return fill;
                fill.Steps.InsertRange(0, Reach());
                fill.Steps.Add(SubmitStep());
                return fill;
            }
            var groups = _fields.Select(f => f.Group).Distinct().OrderBy(g => g).ToList();
            var partial = FillValid(overrides, throughGroup: field.Group);
            if (partial.Failure is not null) return partial;
            partial.Steps.InsertRange(0, Reach());
            partial.Steps.Add(field.Group == groups[^1] || _next is null
                ? SubmitStep()
                : new DesignedStep(BrowserActionType.Click, $"Press \"{_next.Label}\"", _next.Locator));
            return partial;
        }

        private DesignedStep SubmitStepOrNext()
            => _form.IsMultiStep && _next is not null && !(_submit?.Visible ?? false)
                ? new DesignedStep(BrowserActionType.Click, $"Press \"{_next.Label}\"", _next.Locator)
                : SubmitStep();

        private void FillGap(TestCategory category, FormFieldModel field, string failure)
            => Gap(category, field.Identity, $"tests of {field.DisplayName}",
                $"The rest of the form could not be completed validly ({failure}), so {field.DisplayName} cannot be tested on its own.",
                "Provide a valid value for the field named, then generate again.");

        // ---- Validation: declared formats -----------------------------------------------

        private void Validation()
        {
            if (_submit is null || !Wanted(TestCategory.Validation)) return;
            foreach (var field in _fields)
            {
                var invalids = new List<(string Value, string What, string Rule)>();
                switch (field.ControlType)
                {
                    case "email":
                        invalids.Add(("plainaddress", "an address with no @", "email"));
                        invalids.Add(("user@", "an address with no domain", "email"));
                        invalids.Add(("user@@example.test", "an address with two @ signs", "email"));
                        break;
                    case "url":
                        invalids.Add(("not a web address", "text that is not a web address", "url"));
                        invalids.Add(("example", "an address with no scheme", "url"));
                        break;
                }
                invalids.AddRange(ValueSynthesizer.PatternViolations(field).Select(v => (v.Value, v.What, "pattern")));

                if (ValueSynthesizer.IsNumeric(field) && field.ControlType != "range")
                {
                    // Not for a slider: it snaps an off-step value to the nearest step, so the value
                    // cannot be entered and the fill fails for a reason that is not the application's.
                    var limits = ValueSynthesizer.NumericLimitsOf(field);
                    var valid = ValueSynthesizer.Valid(field);
                    if (limits.Step is > 0 && valid.Ok)
                    {
                        var off = decimal.Parse(valid.Value!, System.Globalization.CultureInfo.InvariantCulture) + limits.Step.Value / 2;
                        if ((limits.Max is null || off <= limits.Max) && !limits.OnStep(off))
                            invalids.Add((off.ToString(System.Globalization.CultureInfo.InvariantCulture), $"a value between two of its steps of {limits.Step}", "step"));
                    }
                }

                if (field.ControlType == "file")
                {
                    var accepted = ValueSynthesizer.AcceptedExtensions(field);
                    if (accepted.Count > 0 && !accepted.Contains("exe"))
                    {
                        var steps = FillValid(new Dictionary<string, string> { [field.Identity] = UploadFixture.For("exe", 512) });
                        if (steps.Failure is null)
                        {
                            Add(Test(TestCategory.Validation, "file-type", $"refuses a file type {field.DisplayName} does not accept",
                                $"{field.DisplayName} accepts {field.Constraint("accept")}; anything else is refused.",
                                "The form is not accepted and the file type is reported.",
                                Reach().Concat(steps.Steps).Append(SubmitStep()).Append(Rejected("Confirm the wrong file type was refused")).ToList(),
                                field.Identity, TestPriority.High, new[] { $"rule:{_ctx.FormId:N}/{field.Identity}/accept" }, steps.Data));
                        }
                    }
                    // FUN-064: an empty file, and a file named as an accepted type whose bytes are
                    // a program. A required upload given nothing, or given a program under a
                    // harmless name, must be refused; only a server that reads the content can.
                    var expected = accepted.FirstOrDefault(e => e != "exe");
                    if (expected is not null)
                    {
                        foreach (var (key, value, what, why) in new[]
                        {
                            ("file-empty", UploadFixture.Empty(expected), $"an empty .{expected} file", "an empty file carries nothing to accept"),
                            ("file-disguised", UploadFixture.Disguised(expected, 2048), $"a program named as a .{expected} file",
                                "the name says one type and the content is a Windows program")
                        })
                        {
                            if (key == "file-empty" && !field.Required) continue;
                            var steps = FillValid(new Dictionary<string, string> { [field.Identity] = value });
                            if (steps.Failure is not null) continue;
                            Add(Test(TestCategory.Validation, key, $"refuses {what} in {field.DisplayName}",
                                $"{field.DisplayName} accepts {field.Constraint("accept")}, and {why}.",
                                "The form is not accepted.",
                                Reach().Concat(steps.Steps).Append(SubmitStep()).Append(Rejected($"Confirm {what} was refused")).ToList(),
                                field.Identity, TestPriority.Medium, new[] { $"rule:{_ctx.FormId:N}/{field.Identity}/{key}" }, steps.Data));
                        }
                    }
                    // FUN-063 and FUN-064: where the upload states its limit, a file just under it
                    // must be taken and one over it refused. A limit it does not state stays a gap.
                    var limit = ValueSynthesizer.DeclaredUploadLimit(field);
                    if (limit is null || expected is null)
                    {
                        Gap(TestCategory.Boundary, field.Identity, "a maximum file size",
                            "The page states no file size limit for this upload, so there is no limit to test without inventing one.",
                            "If the application limits upload size, say so beside the field, or verify the limit by hand.",
                            CoverageGapStatus.Unknown);
                    }
                    else if (limit.Over > UploadFixture.MaxBytes)
                    {
                        Gap(TestCategory.Boundary, field.Identity, "a maximum file size",
                            $"The page states \"{limit.Stated}\", and a file over that is larger than the {UploadFixture.MaxBytes / (1024 * 1024)} MB the test engine will send.",
                            "Verify the limit by hand.", CoverageGapStatus.Unsupported);
                    }
                    else
                    {
                        foreach (var (key, bytes, accept) in new[] { ("file-size-under", limit.Under, true), ("file-size-over", limit.Over, false) })
                        {
                            var steps = FillValid(new Dictionary<string, string> { [field.Identity] = UploadFixture.For(expected, (int)bytes) });
                            if (steps.Failure is not null) continue;
                            var what = accept ? $"a .{expected} file just under the stated limit" : $"a .{expected} file over the stated limit";
                            Add(Test(TestCategory.Boundary, key, accept ? $"accepts {what} in {field.DisplayName}" : $"refuses {what} in {field.DisplayName}",
                                $"{field.DisplayName} states \"{limit.Stated}\".",
                                accept ? $"The form is accepted with a {bytes:N0}-byte file." : $"The form is not accepted with a {bytes:N0}-byte file.",
                                Reach().Concat(steps.Steps).Append(SubmitStep())
                                    .Append(accept ? Accepted("Confirm a file within the limit was accepted") : Rejected("Confirm a file over the limit was refused")).ToList(),
                                field.Identity, TestPriority.Medium, new[] { $"rule:{_ctx.FormId:N}/{field.Identity}/max-size" }, steps.Data));
                        }
                    }
                    continue;
                }

                var index = 0;
                foreach (var (value, what, rule) in invalids)
                {
                    index++;
                    var fill = FillValid(new Dictionary<string, string> { [field.Identity] = value });
                    if (fill.Failure is not null) { FillGap(TestCategory.Validation, field, fill.Failure); break; }
                    Add(Test(TestCategory.Validation, $"format-{index}", $"refuses {what} in {field.DisplayName}",
                        $"{field.DisplayName} refuses {what}.",
                        $"The form is not accepted and {field.DisplayName} is reported as invalid.",
                        Reach().Concat(fill.Steps).Append(SubmitStep()).Concat(RefusedEverywhere($"Confirm {what} was refused", what)).ToList(),
                        field.Identity, TestPriority.High,
                        new[] { $"rule:{_ctx.FormId:N}/{field.Identity}/{rule}" },
                        fill.Data));
                }
            }
        }

        // ---- What the project's business domain expects ----------------------------------

        /// <summary>The refusals a tester from the project's business checks without being told:
        /// a negative payment, a date of birth next year, a parcel that weighs nothing. Each test
        /// names the domain and the reason, so a failure reads as that business's expectation.</summary>
        private void DomainExpectations()
        {
            if (_submit is null || _credentialForm || !Wanted(TestCategory.Validation) || !DomainKnowledge.Knows(_ctx.Domain)) return;
            var domainLabel = QaNxt.Domain.Projects.BusinessDomains.LabelOf(_ctx.Domain)!;
            var today = DateOnly.FromDateTime(DateTime.UtcNow);
            foreach (var field in _fields)
            {
                foreach (var refusal in DomainKnowledge.RefusalsFor(_ctx.Domain, field, today))
                {
                    // A scheme the owner stated is asked by StatedFormats, once.
                    if (refusal.Technique == "domain-check-digit" && _known.FormatFor(field) is not null) continue;
                    if (StatedAcceptance(field, refusal, today) is { } stated)
                    {
                        Gap(TestCategory.Validation, field.Identity, $"{refusal.What} in {field.DisplayName} refused ({domainLabel})",
                            $"Conflict: the stated rule {stated.RuleId} says {field.DisplayName} = {stated.Value} is accepted, and the {domainLabel.ToLowerInvariant()} rule would refuse it: {refusal.Why} "
                            + "The stated rule wins, so the domain test was not designed and the stated rule is tested as written.",
                            $"Confirm {stated.RuleId} with whoever owns the requirement; if it is wrong, correct it in the business rules file and the domain test comes back.",
                            CoverageGapStatus.PartiallyCovered);
                        continue;
                    }
                    var fill = FillValid(new Dictionary<string, string> { [field.Identity] = refusal.Value });
                    if (fill.Failure is not null) { FillGap(TestCategory.Validation, field, fill.Failure); continue; }
                    var test = Test(TestCategory.Validation, refusal.Technique, $"refuses {refusal.What} in {field.DisplayName} ({domainLabel})",
                        $"{refusal.Why} {field.DisplayName} refuses {refusal.What}.",
                        $"The form is not accepted and {field.DisplayName} is reported as invalid.",
                        Reach().Concat(fill.Steps).Append(SubmitStep()).Concat(RefusedEverywhere($"Confirm {refusal.What} was refused", refusal.What)).ToList(),
                        field.Identity, TestPriority.High,
                        new[] { $"domain:{_ctx.Domain}", $"rule:{_ctx.FormId:N}/{field.Identity}/{refusal.Technique}" },
                        fill.Data);
                    Add(test with { Tags = test.Tags.Append($"domain:{_ctx.Domain}").ToList() });
                }
            }
        }

        /// <summary>EXP-011: a defect found before is asked again of every field of its kind, on every
        /// form, so a fix that regresses, or the same mistake made on a new form, is caught.</summary>
        private void PastDefectChecks()
        {
            if (_submit is null || _credentialForm || !Wanted(TestCategory.Validation)) return;
            foreach (var defect in _ctx.PastDefects ?? Array.Empty<OwnerExpectations.PastDefect>())
            {
                foreach (var field in _fields.Where(f => defect.Words.All(DomainKnowledge.Words(f).Contains)))
                {
                    var what = defect.Value.Length == 0 ? "an empty value" : $"\"{defect.Value}\"";
                    var fill = FillValid(new Dictionary<string, string> { [field.Identity] = defect.Value });
                    if (fill.Failure is not null) { FillGap(TestCategory.Validation, field, fill.Failure); continue; }
                    var test = Test(TestCategory.Validation, "past-defect", $"refuses {what} in {field.DisplayName} (past defect, line {defect.Line})",
                        $"A defect found before, recorded on line {defect.Line} for every \"{defect.Component}\" field: {defect.Why}.",
                        $"The form is not accepted and {field.DisplayName} is reported as invalid.",
                        Reach().Concat(fill.Steps).Append(SubmitStep()).Concat(RefusedEverywhere($"Confirm {what} was refused", what)).ToList(),
                        field.Identity, TestPriority.High,
                        new[] { $"past-defect:{defect.Line}", $"rule:{_ctx.FormId:N}/{field.Identity}/past-defect-{defect.Line}" },
                        fill.Data);
                    Add(test with { Tags = test.Tags.Append("past-defect").ToList() });
                }
            }
        }

        /// <summary>TSC-009: a stated `expect accepted` value for this field that the domain refusal
        /// would refuse. A refusal of a negative is contradicted by any negative, of zero by zero, of
        /// a future date by any future date, of an impossible size by one at least as large, and
        /// otherwise only by the same value.</summary>
        private BusinessRuleFile.AcceptedValue? StatedAcceptance(FormFieldModel field, DomainRefusal refusal, DateOnly today)
        {
            var names = new[] { field.Name, field.Key, field.ElementId, field.Label, field.AccessibleName }
                .Where(n => !string.IsNullOrWhiteSpace(n)).Select(n => n!.Trim().TrimEnd('*', ':').Trim()).ToList();
            foreach (var stated in _ctx.StatedAcceptances ?? Array.Empty<BusinessRuleFile.AcceptedValue>())
            {
                if (!names.Contains(stated.Field, StringComparer.OrdinalIgnoreCase)) continue;
                var inv = CultureInfo.InvariantCulture;
                if (decimal.TryParse(refusal.Value, NumberStyles.Float, inv, out var r) && decimal.TryParse(stated.Value, NumberStyles.Float, inv, out var v))
                {
                    if ((r < 0 && v < 0) || (r == 0 && v == 0) || (r > 0 && v >= r)) return stated;
                }
                else if (DateOnly.TryParseExact(refusal.Value, "yyyy-MM-dd", inv, DateTimeStyles.None, out _)
                         && DateOnly.TryParseExact(stated.Value, "yyyy-MM-dd", inv, DateTimeStyles.None, out var d))
                {
                    if (d > today) return stated;
                }
                else if (string.Equals(refusal.Value, stated.Value, StringComparison.OrdinalIgnoreCase)) return stated;
            }
            return null;
        }

        /// <summary>NEG-021: a field the owner said carries a check digit gets the valid sample with
        /// one digit changed, in any domain and whatever it is called. A field that looks as if it
        /// might carry one, with nothing stated and nothing recognised, is said to need review.</summary>
        private void StatedFormats()
        {
            if (_submit is null || _credentialForm || !Wanted(TestCategory.Validation)) return;
            foreach (var field in _fields)
            {
                if (_known.FormatFor(field) is { } scheme)
                {
                    if (!ValueSynthesizer.Satisfies(field, scheme.Valid) || !ValueSynthesizer.Satisfies(field, scheme.Mistyped))
                    {
                        Gap(TestCategory.Validation, field.Identity, $"{scheme.What} with a wrong check digit",
                            $"{field.DisplayName} is stated to hold {scheme.What} ({scheme.Name}), and its own limits refuse the sample {scheme.Valid}, so a mistyped one cannot be typed into it.",
                            "Check the stated format, or the field's length and pattern.", CoverageGapStatus.Unknown);
                        continue;
                    }
                    var what = $"{scheme.What} with a wrong check digit";
                    var fill = FillValid(new Dictionary<string, string> { [field.Identity] = scheme.Mistyped });
                    if (fill.Failure is not null) { FillGap(TestCategory.Validation, field, fill.Failure); continue; }
                    Add(Test(TestCategory.Validation, "stated-check-digit", $"refuses {what} in {field.DisplayName}",
                        $"The owner stated that {field.DisplayName} holds {scheme.What}: {scheme.Why} The value entered is {scheme.Valid} with one digit changed.",
                        $"The form is not accepted and {field.DisplayName} is reported as invalid.",
                        Reach().Concat(fill.Steps).Append(SubmitStep()).Concat(RefusedEverywhere($"Confirm {what} was refused", what)).ToList(),
                        field.Identity, TestPriority.High,
                        new[] { $"rule:{_ctx.FormId:N}/{field.Identity}/stated-check-digit" },
                        fill.Data));
                }
                else if (DomainKnowledge.MayCarryCheckDigit(field)
                         && DomainKnowledge.CheckDigitSchemeFor(_ctx.Domain ?? string.Empty, DomainKnowledge.Words(field)) is null)
                {
                    Gap(TestCategory.Validation, field.Identity, "a mistyped check digit",
                        $"Needs review: {field.DisplayName} looks as if it may hold a number with a check digit, and no format is stated for it, so a mistyped one was not tried.",
                        $"If it does, add to the application's knowledge: format for {field.DisplayName}: card, iban, container, awb, gtin or gb-vat", CoverageGapStatus.Unknown);
                }
            }
        }

        private static readonly Regex AddItemWords = new(
            @"^\s*(\+\s*)?add\b(?!.*\b(to (cart|basket|bag|wishlist|favou?rites))\b)|^\s*\+\s*$|\badd (another|more|a|an|new) (row|line|item|entry|person|passenger|guest|member|product|address|contact)",
            RegexOptions.IgnoreCase | RegexOptions.Compiled);

        /// <summary>NEG-023: a form whose own "Add item" control adds a group of fields is tried
        /// with no items, with the most it offers and with one more. The control is a button that
        /// does not submit; the limit is whatever the form stops offering at, read at run time.</summary>
        private void RepeatableGroups()
        {
            if (_submit is null || !CanSucceed || !Wanted(TestCategory.Boundary)) return;
            var add = _form.Buttons.FirstOrDefault(b => b.Visible && !b.Disabled && b.Type == "button"
                && AddItemWords.IsMatch(b.Label ?? string.Empty));
            if (add is null) return;
            if (!_form.HasFormElement)
            {
                Gap(TestCategory.Boundary, null, "a list of items at its limits",
                    $"\"{add.Label}\" adds items to this form, but the form is not drawn as a form element, so a submission with none or with one item too many cannot be sent to the server on its own.",
                    "Add an API test for the endpoint behind the form with no items and with more than the form allows.", CoverageGapStatus.NotCovered);
                return;
            }
            var fill = FillValid();
            if (fill.Failure is not null) { Gap(TestCategory.Boundary, null, "a list of items at its limits", $"No valid submission could be produced ({fill.Failure}).", "Provide valid test data."); return; }
            var payload = JsonSerializer.Serialize(new { form = _form.Locator, add = add.Locator, addLabel = add.Label }, JsonDefaults.Options);
            Add(Test(TestCategory.Boundary, "repeatable-group-limits", $"handles no items, the most \"{add.Label}\" allows, and one more",
                $"\"{add.Label}\" is pressed until the form stops offering another item. The most it allows is submitted, one item more is sent to the server directly, and so is a submission with none.",
                "The most the form allows is accepted, one more is refused by the server, and none is refused or accepted without a server error.",
                Reach().Concat(fill.Steps)
                    .Append(new(BrowserActionType.AssertRepeatableGroup, $"Try the list of items at its limits by pressing \"{add.Label}\"", Value: payload)).ToList(),
                null, TestPriority.Medium, new[] { $"rule:{_ctx.FormId:N}/repeatable-group" }, fill.Data));
        }

        // ---- Boundaries ---------------------------------------------------------------

        private void Boundary()
        {
            if (_submit is null || !Wanted(TestCategory.Boundary)) return;
            foreach (var field in _fields)
            {
                if (CanSucceed && DomainKnowledge.IsTwoDecimalAmount(field)) ThirdDecimal(field);
                if (ValueSynthesizer.TextDateFormat(field) is { } dateFormat)
                    TextDateBoundaries(field, dateFormat);
                else if (ValueSynthesizer.IsTextLike(field) && field.ControlType != "password" || field.ControlType == "password" && !_credentialForm)
                {
                    if (field.ControlType == "text" && DomainKnowledge.Words(field) is var w && (w.Contains("date") || w.Contains("dob")))
                        Gap(TestCategory.Boundary, field.Identity, "impossible and misreadable dates",
                            $"{field.DisplayName} looks like a date typed as text, but the screen does not say in which order it is written (DD/MM/YYYY or MM/DD/YYYY), so 29 February, 31 April and a day that reads as a month were not tried.",
                            "Show the expected order in the field's placeholder or hint, or use a date control.", CoverageGapStatus.Unknown);
                    TextBoundaries(field);
                }
                else if (ValueSynthesizer.IsNumeric(field))
                    NumberBoundaries(field);
                else if (field.ControlType is "date" or "month")
                    DateBoundaries(field);
            }
        }

        /// <summary>NEG-011: an amount with a third decimal. 37.419 rounds to 37.42 and truncates
        /// to 37.41, so the screen afterwards says which happened. Refused, kept or rounded passes;
        /// cut off without a word fails. A confirmation step it leads to is submitted first.</summary>
        private void ThirdDecimal(FormFieldModel field)
        {
            const string entered = "37.419";
            var fill = FillValid(new Dictionary<string, string> { [field.Identity] = entered });
            if (fill.Failure is not null) { FillGap(TestCategory.Boundary, field, fill.Failure); return; }
            var figures = JsonSerializer.Serialize(new { entered, truncated = "37.41", rounded = "37.42" }, JsonDefaults.Options);
            Add(Test(TestCategory.Boundary, "third-decimal", $"does not cut off a third decimal in {field.DisplayName}",
                $"{field.DisplayName} is an amount in a currency with two decimals. {entered} is refused, kept, or rounded to 37.42, never cut to 37.41 without a word.",
                $"The form refuses {entered}, or the screen after it (and after a confirmation step, if there is one) shows {entered} or 37.42.",
                Reach().Concat(fill.Steps).Append(SubmitStep())
                    .Append(new(BrowserActionType.AssertFigureNotTruncated, $"Confirm {entered} was not cut off to 37.41", Value: figures)).ToList(),
                field.Identity, TestPriority.High, new[] { $"boundary:{_ctx.FormId:N}/{field.Identity}/third-decimal" }, fill.Data));
        }

        /// <summary>
        /// NEG-001: a value at the field's maximum is accepted, and the record has to hold all of
        /// it. A column narrower than the field keeps the first part and nothing on the form says
        /// so. The value is a recognisable marker padded to exactly the maximum, so a page showing
        /// its first characters and not the rest has cut it, which the read-back names. The
        /// form's other free-text fields carry their own markers, so a page that lost the value
        /// whole is told apart from a confirmation page too.
        /// </summary>
        private void MaxLengthReadBack(FormFieldModel field, int max)
        {
            if (max < 20 || !_transactional || !CanSucceed || _credentialForm || !Wanted(TestCategory.DataIntegrity)) return;
            if (!ValueSynthesizer.IsFreeText(field) || IsConditional(field) || IsStepHidden(field)) return;
            const string filler = "abcdefghijklmnopqrstuvwxyz0123456789";
            var start = $"QANXT-{ShortHash($"{_ctx.FormId:N}/{field.Identity}/max")}-";
            var value = (start + string.Concat(Enumerable.Repeat(filler, max / filler.Length + 1)))[..max];
            if (!ValueSynthesizer.Satisfies(field, value)) return;

            var markers = new Dictionary<string, string>(StringComparer.Ordinal) { [field.Identity] = value };
            foreach (var other in _fields.Where(f => f.Identity != field.Identity && ValueSynthesizer.IsFreeText(f) && !IsConditional(f) && !IsStepHidden(f)))
            {
                var marker = $"QANXT-{ShortHash($"{_ctx.FormId:N}/{other.Identity}")}";
                if (ValueSynthesizer.Satisfies(other, marker)) markers[other.Identity] = marker;
            }
            var fill = FillValid(markers);
            if (fill.Failure is not null) { FillGap(TestCategory.DataIntegrity, field, fill.Failure); return; }
            var asked = new SavedValuesStep(markers
                .Select(pair => new SavedValue(_fields.First(f => f.Identity == pair.Key).DisplayName, pair.Value)).ToList());
            Add(Test(TestCategory.DataIntegrity, "maxlength-read-back", $"keeps all {max} characters of {field.DisplayName} in the saved record",
                $"{field.DisplayName} allows {max} characters. A value of exactly {max} is accepted and the saved record shows all of it, not the first part.",
                $"The submission is accepted and the record the application moves to shows the whole {max}-character value. A page showing only its start fails; a page showing nothing submitted reaches no verdict.",
                Reach().Concat(fill.Steps).Append(SubmitStep())
                    .Append(Accepted("Confirm the submission was accepted"))
                    .Append(new DesignedStep(BrowserActionType.AssertSavedValuesReadBack,
                        $"Reopen wherever the application went and confirm all {max} characters of {field.DisplayName} are there",
                        Value: JsonSerializer.Serialize(asked, JsonDefaults.Options))).ToList(),
                field.Identity, TestPriority.High, new[] { $"data:{_ctx.FormId:N}/{field.Identity}/maxlength-read-back" }, fill.Data));
        }

        /// <summary>
        /// DAT-002: text in other scripts survives the round trip. Once per form, in its first
        /// free-text field that takes it: a marker, then accented Latin, Chinese, Greek, an emoji
        /// with a skin tone and Arabic. The saved record has to show it unchanged (composed and
        /// decomposed accents count as the same). Intact up to the first non-ASCII character and
        /// different after is reported as an encoding fault; a page showing none of the
        /// submission reaches no verdict, as for every read-back.
        /// </summary>
        /// <summary>
        /// FUN-079, NEG-003, UIV-023, FUN-077, DAT-017, FUN-058, FUN-065, MOB-014: what a saved record
        /// looks like afterwards. A box saved the other way from how it started; a sign-in name or
        /// address sent with spaces round it; the message shown after saving; the record's history;
        /// a changed name on the home page; an uploaded file's name and bytes; a photo taken on its
        /// side. Each submits, so each needs a form that changes something and can be completed.
        /// </summary>
        private void WhatTheRecordShows()
        {
            if (_submit is null || !_transactional || !CanSucceed || _credentialForm) return;
            var usable = _fields.Where(f => !IsConditional(f) && !IsStepHidden(f) && !f.ReadOnly).ToList();
            List<DesignedStep>? Saved(Dictionary<string, string> values, FormFieldModel? field, out Dictionary<string, string> data)
            {
                var fill = FillValid(values);
                data = fill.Data;
                if (fill.Failure is not null) { if (field is not null) FillGap(TestCategory.DataIntegrity, field, fill.Failure); return null; }
                return Reach().Concat(fill.Steps).Append(SubmitStep()).Append(Accepted("Confirm the submission was accepted")).ToList();
            }
            string Json(object o) => JsonSerializer.Serialize(o, JsonDefaults.Options);

            if (Wanted(TestCategory.DataIntegrity)
                && usable.FirstOrDefault(f => f.ControlType is "checkbox" or "switch" && !f.Required && !string.IsNullOrEmpty(f.Name)) is { } box)
            {
                var tick = !box.Checked;
                if (Saved(new() { [box.Identity] = tick ? "on" : "off" }, box, out var data) is { } steps)
                    Add(Test(TestCategory.DataIntegrity, "checkbox-read-back", $"keeps {box.DisplayName} {(tick ? "ticked" : "unticked")} when saved that way",
                        $"{box.DisplayName} starts {(box.Checked ? "ticked" : "unticked")}, is saved the other way, and the record shows the choice as saved.",
                        "The record the application moves to shows the box as it was saved. A record shown as text, or a form that stays where it is, reaches no verdict.",
                        steps.Append(new DesignedStep(BrowserActionType.AssertSavedFieldState, $"Reopen the record and read {box.DisplayName}",
                            Value: Json(new { field = box.Name, label = box.DisplayName, @checked = tick }))).ToList(),
                        box.Identity, TestPriority.Medium, new[] { $"data:{_ctx.FormId:N}/{box.Identity}/checkbox-read-back" }, data));
            }

            if (Wanted(TestCategory.DataIntegrity)
                && usable.FirstOrDefault(f => f.ControlType is "text" or "" && !string.IsNullOrEmpty(f.Name) && Mentions(f, "email", "e-mail", "username", "user name", "login")) is { } id
                && ValueSynthesizer.Valid(id) is { Value: { } valid })
            {
                var spaced = $"  {valid} ";
                if (ValueSynthesizer.Satisfies(id, spaced) && Saved(new() { [id.Identity] = spaced }, id, out var data) is { } steps)
                    Add(Test(TestCategory.DataIntegrity, "spaces-trimmed", $"does not store {id.DisplayName} with the spaces typed round it",
                        $"{id.DisplayName} is something a person is looked up or signs in by. Sent as \"{spaced}\", it must be stored without the spaces.",
                        "The record shows the value without its spaces. A field that holds some other value afterwards reaches no verdict.",
                        steps.Append(new DesignedStep(BrowserActionType.AssertSavedFieldState, $"Reopen the record and read {id.DisplayName}",
                            Value: Json(new { field = id.Name, label = id.DisplayName, sent = spaced, email = true }))).ToList(),
                        id.Identity, TestPriority.Medium, new[] { $"data:{_ctx.FormId:N}/{id.Identity}/spaces-trimmed" }, data));
            }

            if (Wanted(TestCategory.Usability))
            {
                var fill = FillValid(new Dictionary<string, string>());
                if (fill.Failure is null)
                    Add(Test(TestCategory.Usability, "save-message", "shows a message after saving that can be read and covers nothing",
                        "A message shown after saving (a toast, status or alert) stays at least 2 seconds and is not drawn over the page's controls.",
                        "The message stays 2 seconds or more and no control sits under it. No message, or a move to another page, reaches no verdict.",
                        Reach().Concat(fill.Steps).Append(new DesignedStep(BrowserActionType.AssertToastBehaves, "Save and watch the message that follows", _submit.Locator)).ToList(),
                        null, TestPriority.Low, new[] { $"usability:{_ctx.FormId:N}/save-message" }, fill.Data));
            }

            // A form that opens with values in it is an edit of a record that exists.
            var current = usable.FirstOrDefault(f => ValueSynthesizer.IsFreeText(f) && !string.IsNullOrWhiteSpace(f.DefaultValue));
            if (current is not null && Wanted(TestCategory.DataIntegrity))
            {
                var marker = $"QANXT-{ShortHash($"{_ctx.FormId:N}/{current.Identity}/history")}";
                if (ValueSynthesizer.Satisfies(current, marker) && Saved(new() { [current.Identity] = marker }, current, out var data) is { } steps)
                    Add(Test(TestCategory.DataIntegrity, "history-recorded", $"records the change to {current.DisplayName} in the record's history",
                        $"{current.DisplayName} is changed from \"{current.DefaultValue}\" to a marker. The record's history, audit or activity view must show the old value, the new one and when.",
                        "The history shows both values and a time. A record with no history view reaches no verdict.",
                        steps.Append(new DesignedStep(BrowserActionType.AssertHistoryRecorded, "Open the record's history and find the change",
                            Value: Json(new { marker, previous = current.DefaultValue }))).ToList(),
                        current.Identity, TestPriority.Medium, new[] { $"data:{_ctx.FormId:N}/{current.Identity}/history" }, data));
            }

            if (Wanted(TestCategory.Functional) && Regex.IsMatch(_ctx.PageUrl ?? "", "profile|account|settings|my-details|me\\b", RegexOptions.IgnoreCase)
                && usable.FirstOrDefault(f => ValueSynthesizer.IsFreeText(f) && Mentions(f, "name") && !Mentions(f, "user", "company", "business", "file") && !string.IsNullOrWhiteSpace(f.DefaultValue)) is { } shown)
            {
                var marker = $"QANXT-{ShortHash($"{_ctx.FormId:N}/{shown.Identity}/shown")}";
                var fill = FillValid(new Dictionary<string, string> { [shown.Identity] = marker });
                if (ValueSynthesizer.Satisfies(shown, marker) && fill.Failure is null)
                    Add(Test(TestCategory.Functional, "name-shown-elsewhere", $"shows the changed {shown.DisplayName} on the home page",
                        $"The home page shows the current {shown.DisplayName}, \"{shown.DefaultValue}\". After it is changed, it must show the new one.",
                        "The home page shows the new name. A home page that never showed the old one reaches no verdict.",
                        Reach().Concat(fill.Steps).Append(new DesignedStep(BrowserActionType.AssertNameShownElsewhere, "Save and read the home page",
                            _submit.Locator, Json(new { old = shown.DefaultValue, marker, path = "/" }))).ToList(),
                        shown.Identity, TestPriority.Medium, new[] { $"data:{_ctx.FormId:N}/{shown.Identity}/shown-elsewhere" }, fill.Data));
            }

            foreach (var file in usable.Where(f => f.ControlType == "file").Take(1))
            {
                var accepted = ValueSynthesizer.AcceptedExtensions(file);
                var ext = accepted.Count == 0 ? "txt" : accepted[0];
                foreach (var (key, name, what) in new[]
                {
                    ("upload-read-back", $"Ünïcode report 2026 (1).{ext}", "with accents, spaces and brackets"),
                    ("upload-long-name", $"{new string('r', 199 - ext.Length)}.{ext}", "200 characters long")
                })
                {
                    var fixture = $"fixture:{ext}:300:name={Uri.EscapeDataString(name)}";
                    if (Wanted(TestCategory.DataIntegrity) && Saved(new() { [file.Identity] = fixture }, file, out var data) is { } steps)
                        Add(Test(TestCategory.DataIntegrity, key, $"keeps the name and content of a file {what} attached to {file.DisplayName}",
                            $"A file named \"{(name.Length > 40 ? name[..20] + "…" + name[^8..] : name)}\", {what}, is uploaded. The record lists it under that name and downloads the same bytes.",
                            "The name is unchanged and the download matches byte for byte. A record that shows no file name reaches no verdict.",
                            steps.Append(new DesignedStep(BrowserActionType.AssertUploadReadBack, "Reopen the record, find the file and download it",
                                Value: Json(new { name, fixture }))).ToList(),
                            file.Identity, TestPriority.Medium, new[] { $"data:{_ctx.FormId:N}/{file.Identity}/{key}" }, data));
                }
                // FUN-066: the upload's own request is cut off; the failure must be shown and a second press must send it.
                var retryFixture = $"fixture:{ext}:2000";
                var retryFill = FillValid(new Dictionary<string, string> { [file.Identity] = retryFixture });
                if (Wanted(TestCategory.Recovery) && retryFill.Failure is null)
                    Add(Test(TestCategory.Recovery, "upload-retry", $"reports an upload to {file.DisplayName} that is cut off, and sends it when pressed again",
                        "The connection drops while the form's own request carries the file. The page must say it failed, and pressing the button again must send the file and be accepted.",
                        "An error is shown, the retry is sent and answered below 400. A form that uploads by a page load reaches no verdict, because the browser shows that failure.",
                        Reach().Concat(retryFill.Steps).Append(new DesignedStep(BrowserActionType.AssertUploadRetryWorks, "Cut the upload off, then press the button again", _form.Locator,
                            Json(new { submit = _submit.Locator, file = file.Locator, fixture = retryFixture }))).ToList(),
                        file.Identity, TestPriority.Medium, new[] { $"recovery:{_ctx.FormId:N}/{file.Identity}/upload-retry" }, retryFill.Data));
                var photo = accepted.FirstOrDefault(e => e is "jpg" or "jpeg") ?? (accepted.Count == 0 && Mentions(file, "photo", "image", "picture", "avatar") ? "jpg" : null);
                if (photo is not null && file.Constraint("accept") is var acc && (acc is null || acc.Contains("image", StringComparison.OrdinalIgnoreCase) || acc.Contains("jp", StringComparison.OrdinalIgnoreCase))
                    && Wanted(TestCategory.Compatibility) && Saved(new() { [file.Identity] = $"fixture:{photo}:0:sideways" }, file, out var pdata) is { } psteps)
                    Add(Test(TestCategory.Compatibility, "photo-upright", $"shows a photo taken on its side upright after it is attached to {file.DisplayName}",
                        "A phone stores a photo taken on its side as a wide picture with an instruction to turn it. The application must show it upright, by keeping the instruction or by turning the picture.",
                        "The photo is shown taller than wide. A record that shows no image reaches no verdict.",
                        psteps.Append(new DesignedStep(BrowserActionType.AssertPhotoShownUpright, "Reopen the record and measure the photo")).ToList(),
                        file.Identity, TestPriority.Low, new[] { $"compat:{_ctx.FormId:N}/{file.Identity}/photo-upright" }, pdata));
            }
        }

        /// <summary>The values of a choice: up to four real options of a select or radio group, or on and off.</summary>
        private static List<string> ChoiceValues(FormFieldModel field) => field.ControlType switch
        {
            "select" or "radio" => field.Options.Where(o => !o.Disabled && o.Value.Length > 0 && !IsPlaceholderLabel(o.Label))
                .Select(o => o.Value).Distinct().Take(4).ToList(),
            "checkbox" or "switch" when !field.Required => new List<string> { "on", "off" },
            _ => new List<string>()
        };

        /// <summary>
        /// NEG-035, EXP-015: a form with three or more choices is submitted with an all-pairs set of
        /// their values, each handled without a server error. Faults that need two choices to meet
        /// are the common ones; every pair is met here in far fewer submissions than every combination.
        /// </summary>
        private void Pairwise()
        {
            if (_submit is null || !CanSucceed || _credentialForm || !Wanted(TestCategory.Equivalence)) return;
            var factors = _fields.Where(f => !IsConditional(f) && !IsStepHidden(f) && !f.ReadOnly)
                .Select(f => (Field: f, Values: ChoiceValues(f))).Where(x => x.Values.Count >= 2).Take(8).ToList();
            if (factors.Count < 3) return;
            const int Cap = 12;
            var sizes = factors.Select(x => x.Values.Count).ToList();
            var rows = PairwiseRows(sizes);
            var pairs = 0;
            for (var i = 0; i < sizes.Count; i++) for (var j = i + 1; j < sizes.Count; j++) pairs += sizes[i] * sizes[j];
            var every = sizes.Aggregate(1L, (n, v) => n * v);
            var used = rows.Take(Cap).ToList();
            var covered = new HashSet<(int, int, int, int)>();
            foreach (var row in used)
                for (var i = 0; i < sizes.Count; i++) for (var j = i + 1; j < sizes.Count; j++) covered.Add((i, row[i], j, row[j]));
            var names = string.Join(", ", factors.Select(x => x.Field.DisplayName));
            var summary = $"{used.Count} submissions meet {covered.Count} of the {pairs} pairs of values of {factors.Count} choices ({names}), in place of the {every} it would take to try every combination."
                + (covered.Count < pairs ? $" The set is capped at {Cap}, so {pairs - covered.Count} pairs are not met." : "");
            for (var n = 0; n < used.Count; n++)
            {
                var values = new Dictionary<string, string>();
                for (var i = 0; i < factors.Count; i++) values[factors[i].Field.Identity] = factors[i].Values[used[n][i]];
                var fill = FillValid(values);
                if (fill.Failure is not null) { FillGap(TestCategory.Equivalence, factors[0].Field, fill.Failure); return; }
                var described = string.Join(", ", factors.Select((x, i) => $"{x.Field.DisplayName} = {x.Values[used[n][i]]}"));
                Add(Test(TestCategory.Equivalence, $"pairwise-{n + 1}", $"handles combination {n + 1} of {used.Count} of its choices: {described}",
                    summary + " An application may refuse a combination; it must not fail on one.",
                    "Accepted or refused with a message, never a server error or leaked detail.",
                    Reach().Concat(fill.Steps).Append(SubmitStep()).Append(NoServerError()).ToList(),
                    null, TestPriority.Low, new[] { $"pairwise:{_ctx.FormId:N}/{n + 1}" }, fill.Data));
            }
        }

        private void EncodingReadBack()
        {
            if (!_transactional || !CanSucceed || _credentialForm || !Wanted(TestCategory.DataIntegrity)) return;
            foreach (var field in _fields.Where(f => ValueSynthesizer.IsFreeText(f) && !IsConditional(f) && !IsStepHidden(f)))
            {
                var value = $"QANXT-{ShortHash($"{_ctx.FormId:N}/{field.Identity}/enc")} Zoë Ñandú 李雷 Ωμέγα 👋🏽 مرحبا";
                if (!ValueSynthesizer.Satisfies(field, value)) continue;
                var markers = new Dictionary<string, string>(StringComparer.Ordinal) { [field.Identity] = value };
                foreach (var other in _fields.Where(f => f.Identity != field.Identity && ValueSynthesizer.IsFreeText(f) && !IsConditional(f) && !IsStepHidden(f)))
                {
                    var marker = $"QANXT-{ShortHash($"{_ctx.FormId:N}/{other.Identity}")}";
                    if (ValueSynthesizer.Satisfies(other, marker)) markers[other.Identity] = marker;
                }
                var fill = FillValid(markers);
                if (fill.Failure is not null) { FillGap(TestCategory.DataIntegrity, field, fill.Failure); return; }
                var asked = new SavedValuesStep(markers.Select(pair => new SavedValue(_fields.First(f => f.Identity == pair.Key).DisplayName, pair.Value)).ToList());
                Add(Test(TestCategory.DataIntegrity, "encoding-read-back", $"keeps accents, other scripts and emoji in {field.DisplayName} unchanged",
                    $"{field.DisplayName} is saved with accented Latin, Chinese, Greek, an emoji and Arabic, and the saved record shows them as sent.",
                    "The submission is accepted and the record the application moves to shows the value unchanged. Intact up to the first accented character and different after is an encoding fault; a page showing nothing submitted reaches no verdict.",
                    Reach().Concat(fill.Steps).Append(SubmitStep())
                        .Append(Accepted("Confirm the submission was accepted"))
                        .Append(new DesignedStep(BrowserActionType.AssertSavedValuesReadBack,
                            $"Reopen wherever the application went and confirm {field.DisplayName} reads back unchanged",
                            Value: JsonSerializer.Serialize(asked, JsonDefaults.Options))).ToList(),
                    field.Identity, TestPriority.Medium, new[] { $"data:{_ctx.FormId:N}/{field.Identity}/encoding-read-back" }, fill.Data));
                return;
            }
        }

        /// <summary>
        /// FUN-052, DAT-004: a saved date or date and time read back in other time zones. The value
        /// is on 2026-03-08, the day the United States moves its clocks, so a fixed offset shows. A
        /// date must be the same day everywhere; a date and time the same wall-clock time or the
        /// same moment converted. Once per form, in its first date or date-and-time field.
        /// </summary>
        private void TimeZoneReadBack()
        {
            if (!_transactional || !CanSucceed || _credentialForm || !Wanted(TestCategory.DataIntegrity)) return;
            foreach (var field in _fields.Where(f => f.ControlType is "date" or "datetime" && !IsConditional(f) && !IsStepHidden(f)))
            {
                var kind = field.ControlType == "date" ? "date" : "datetime";
                var value = kind == "date" ? "2026-03-08" : "2026-03-08T10:30";
                // ISO dates order as text, so a declared min or max is compared directly.
                bool InRange(string v) =>
                    (field.Constraint("min") is not { Length: > 0 } lo || string.CompareOrdinal(v, lo) >= 0)
                    && (field.Constraint("max") is not { Length: > 0 } hi || string.CompareOrdinal(v, hi) <= 0);
                if (!ValueSynthesizer.Satisfies(field, value) || !InRange(value))
                {
                    var fallback = ValueSynthesizer.Valid(field);
                    if (!fallback.Ok || !InRange(fallback.Value!)) continue;
                    value = fallback.Value!;
                }
                var fill = FillValid(new Dictionary<string, string> { [field.Identity] = value });
                if (fill.Failure is not null) { FillGap(TestCategory.DataIntegrity, field, fill.Failure); return; }
                var asked = JsonSerializer.Serialize(new { label = field.DisplayName, entered = value, kind }, JsonDefaults.Options);
                Add(Test(TestCategory.DataIntegrity, "time-zone-read-back", $"shows {field.DisplayName} correctly in other time zones",
                    $"{field.DisplayName} is saved as {value.Replace('T', ' ')} and the saved record is read in the saving time zone, Los Angeles and Kolkata.",
                    kind == "date"
                        ? "The record shows the same day in every time zone."
                        : "The record shows the time as typed, or the same moment converted with the offset in force on that date, in every time zone.",
                    Reach().Concat(fill.Steps).Append(SubmitStep())
                        .Append(Accepted("Confirm the submission was accepted"))
                        .Append(new DesignedStep(BrowserActionType.AssertTimeSurvivesTimeZones,
                            $"Read the saved record in two more time zones and compare {field.DisplayName}", Value: asked)).ToList(),
                    field.Identity, TestPriority.Medium, new[] { $"data:{_ctx.FormId:N}/{field.Identity}/time-zone-read-back" }, fill.Data));
                return;
            }
        }

        /// <summary>
        /// FUN-033: the record this test creates is deleted again. The save carries a marker in
        /// the form's first free-text field, and the delete step acts only on a page showing that
        /// marker, so nothing but the test's own record is ever removed. The worker refuses the
        /// step where the environment does not permit destructive tests.
        /// </summary>
        private void DeleteOwnRecord()
        {
            if (!_transactional || !CanSucceed || _credentialForm || !Wanted(TestCategory.Functional)) return;
            var field = _fields.FirstOrDefault(f => ValueSynthesizer.IsFreeText(f) && !IsConditional(f) && !IsStepHidden(f)
                && ValueSynthesizer.Satisfies(f, $"QANXT-{ShortHash($"{_ctx.FormId:N}/{f.Identity}/delete")}"));
            if (field is null) return;
            var marker = $"QANXT-{ShortHash($"{_ctx.FormId:N}/{field.Identity}/delete")}";
            var fill = FillValid(new Dictionary<string, string> { [field.Identity] = marker });
            if (fill.Failure is not null) { FillGap(TestCategory.Functional, field, fill.Failure); return; }
            Add(Test(TestCategory.Functional, "delete-own-record", $"deletes a {_ctx.FormName} record it created, after asking",
                $"A record saved through {_ctx.FormName} can be deleted: the application asks first, refusing keeps it, and confirming removes it.",
                "Delete asks for confirmation; refusing leaves the record in place; after confirming, the record's address answers 404/410 or no longer shows it, and neither the page the application moved to nor its search finds it. Runs only where destructive tests are permitted, and only on the test's own record.",
                Reach().Concat(fill.Steps).Append(SubmitStep())
                    .Append(Accepted("Confirm the submission was accepted"))
                    .Append(new DesignedStep(BrowserActionType.AssertCreatedRecordDeletes,
                        "Delete the record just created and confirm it is gone",
                        Value: JsonSerializer.Serialize(new { marker }, JsonDefaults.Options))).ToList(),
                field.Identity, TestPriority.Medium, new[] { $"functional:{_ctx.FormId:N}/delete-own-record" }, fill.Data));
        }

        private void BoundaryCase(FormFieldModel field, string technique, string value, bool accepted, string what)
        {
            if (accepted && !CanSucceed) return;
            if (!accepted && field.ControlType == "range")
            {
                // A slider cannot be put outside its own range. The browser snaps the value back to
                // the nearest end, so the step that sets it fails with "Malformed value" and the test
                // reports a failure that says nothing about the application. Reported by a user on a
                // settings screen: "refuses zero in Liveliness Threshold" failed as Unknown at 30%.
                // Out-of-range values on a slider are not something a person can enter; whether the
                // server refuses them when sent directly is a request-level question.
                Gap(TestCategory.Boundary, field.Identity, "values outside the slider's range",
                    $"{field.DisplayName} is a slider, and a slider cannot be moved outside its own range, so {what} cannot be entered through the screen and was not tried.",
                    "If the server must refuse out-of-range values sent directly, the security scan's request tampering checks ask that; or add it as a business rule.",
                    CoverageGapStatus.PartiallyCovered);
                return;
            }
            var fill = FillValid(new Dictionary<string, string> { [field.Identity] = value });
            if (fill.Failure is not null) { FillGap(TestCategory.Boundary, field, fill.Failure); return; }
            Add(Test(TestCategory.Boundary, technique, $"{(accepted ? "accepts" : "refuses")} {what} in {field.DisplayName}",
                $"{field.DisplayName} {(accepted ? "accepts" : "refuses")} {what}.",
                accepted ? "The form is accepted." : $"The form is not accepted and {field.DisplayName} is reported as invalid.",
                Reach().Concat(fill.Steps).Append(SubmitStep())
                    .Append(accepted ? Accepted($"Confirm {what} was accepted") : Rejected($"Confirm {what} was refused"))
                    .Concat(accepted ? Array.Empty<DesignedStep>() : ServerAlso(what)).ToList(),
                field.Identity, accepted ? TestPriority.Medium : TestPriority.High,
                new[] { $"boundary:{_ctx.FormId:N}/{field.Identity}/{technique}" }, fill.Data));
        }

        private void TextBoundaries(FormFieldModel field)
        {
            var (min, max) = ValueSynthesizer.LengthLimits(field);
            if (min is null && max is null)
            {
                if (ValueSynthesizer.IsFreeText(field) || field.ControlType is "email" or "url" or "tel")
                    Gap(TestCategory.Boundary, field.Identity, "a length limit",
                        $"{field.DisplayName} declares no minimum or maximum length, so its length boundaries are unknown and none were invented.",
                        "If the application limits it, add the limit to the field (minlength/maxlength) or verify it by hand.",
                        CoverageGapStatus.Unknown);
                return;
            }

            if (min is { } lo && lo > 0)
            {
                // A minimum the screen states in words is named as that, so a refusal that fails
                // reads as the page's own claim not being kept.
                var stated = ValueSynthesizer.MinimumIsStated(field) ? " the screen states" : "";
                if (lo - 1 >= 1 && ValueSynthesizer.OfLength(field, lo - 1) is { } below) BoundaryCase(field, "minlength-1", below, false, $"{lo - 1} characters (one below the minimum of {lo}{stated})");
                if (ValueSynthesizer.OfLength(field, lo) is { } at) BoundaryCase(field, "minlength", at, true, $"exactly {lo} characters (the minimum{stated})");
                if ((max is null || lo + 1 <= max) && ValueSynthesizer.OfLength(field, lo + 1) is { } above) BoundaryCase(field, "minlength+1", above, true, $"{lo + 1} characters (one above the minimum)");
            }

            if (max is { } hi && hi > 0)
            {
                if (hi - 1 >= (min ?? 1) && ValueSynthesizer.OfLength(field, hi - 1) is { } below) BoundaryCase(field, "maxlength-1", below, true, $"{hi - 1} characters (one below the maximum of {hi})");
                if (ValueSynthesizer.OfLength(field, hi) is { } at) BoundaryCase(field, "maxlength", at, true, $"exactly {hi} characters (the maximum)");
                MaxLengthReadBack(field, hi);

                // Above the maximum, the browser refuses to hold the extra character. That is
                // the declared behaviour of maxlength, and it is what is checked: the field
                // ends up holding no more than the maximum.
                if (field.ControlType is not "email")
                {
                    // The field has to be on screen to be typed into: a conditional field is
                    // revealed by the answer that shows it, a later wizard step is reached by
                    // completing the steps before it.
                    var reach = Reach();
                    var reachable = true;
                    if (IsConditional(field))
                    {
                        var reveal = _form.Dependencies.FirstOrDefault(d => d.Shows.Contains(field.Identity));
                        var trigger = reveal is null ? null : _fields.FirstOrDefault(f => f.Identity == reveal.Trigger);
                        if (reveal is null || trigger is null) reachable = false;
                        else reach.Add(SetStep(trigger, trigger.ControlType is "checkbox" or "switch" ? (reveal.TriggerValue == "off" ? "off" : "on") : reveal.TriggerValue));
                    }
                    else if (IsStepHidden(field))
                    {
                        var before = FillValid(throughGroup: field.Group - 1, clickNextAfterLastGroup: true);
                        if (before.Failure is not null) reachable = false;
                        else reach.AddRange(before.Steps);
                    }
                    if (reachable)
                    {
                        var over = ValueSynthesizer.OfLength(field, hi + 1) ?? new string('a', hi + 1);
                        Add(Test(TestCategory.Boundary, "maxlength+1", $"holds no more than {hi} characters in {field.DisplayName}",
                            $"{field.DisplayName} keeps at most its maximum of {hi} characters.",
                            $"After typing {hi + 1} characters the field holds at most {hi}.",
                            reach.Append(new(BrowserActionType.Fill, $"Enter {hi + 1} characters in {field.DisplayName}", field.Locator, over))
                                .Append(new(BrowserActionType.AssertValueLength, $"Confirm {field.DisplayName} holds at most {hi} characters", field.Locator, $"<={hi}")).ToList(),
                            field.Identity, TestPriority.High, new[] { $"boundary:{_ctx.FormId:N}/{field.Identity}/maxlength+1" }));
                    }
                }
            }
            else if (ValueSynthesizer.IsFreeText(field))
            {
                Gap(TestCategory.Boundary, field.Identity, "a maximum length",
                    $"{field.DisplayName} declares no maximum length, so its upper boundary is unknown. A very long value is still sent by the input-validation tests.",
                    "If the application limits it, declare maxlength or verify the limit by hand.", CoverageGapStatus.Unknown);
            }
        }

        private void NumberBoundaries(FormFieldModel field)
        {
            var limits = ValueSynthesizer.NumericLimitsOf(field);
            if (limits.Min is null && limits.Max is null)
            {
                Gap(TestCategory.Boundary, field.Identity, "a numeric range",
                    $"{field.DisplayName} declares no minimum or maximum, so its numeric boundaries are unknown and none were invented.",
                    "If the application limits it, declare min/max or verify the range by hand.", CoverageGapStatus.Unknown);
                return;
            }
            var d = limits.Delta;
            if (limits.Min is { } min)
            {
                BoundaryCase(field, "min-1", limits.Format(min - d), false, $"{limits.Format(min - d)} (one step below the minimum of {limits.Format(min)})");
                BoundaryCase(field, "min", limits.Format(min), true, $"{limits.Format(min)} (the minimum)");
                if (limits.Max is null || min + d <= limits.Max) BoundaryCase(field, "min+1", limits.Format(min + d), true, $"{limits.Format(min + d)} (one step above the minimum)");
                if (min > 0 && min - d > 0) BoundaryCase(field, "zero", "0", false, "zero");
                if (min >= 0) BoundaryCase(field, "negative", limits.Format(-d), false, "a negative value");
            }
            if (limits.Max is { } max)
            {
                if (!limits.OnStep(max))
                {
                    Gap(TestCategory.Boundary, field.Identity, "the maximum itself",
                        $"{limits.Format(max)} is not reachable in steps of {limits.Step} from {limits.Format(limits.Min ?? 0)}, so the browser would refuse it for its step, not its maximum.",
                        "Check the field's min, max and step agree.", CoverageGapStatus.PartiallyCovered);
                }
                else
                {
                    if (limits.Min is null || max - d >= limits.Min) BoundaryCase(field, "max-1", limits.Format(max - d), true, $"{limits.Format(max - d)} (one step below the maximum)");
                    BoundaryCase(field, "max", limits.Format(max), true, $"{limits.Format(max)} (the maximum)");
                }
                BoundaryCase(field, "max+1", limits.Format(max + d), false, $"{limits.Format(max + d)} (one step above the maximum of {limits.Format(max)})");
                BoundaryCase(field, "very-large", "999999999999", false, "a very large number");
            }
            if (limits.Decimals > 0 && limits.Step is > 0)
            {
                var valid = ValueSynthesizer.Valid(field);
                if (valid.Ok)
                {
                    var precise = valid.Value + "1";
                    BoundaryCase(field, "precision", precise, false, $"more decimal places than its step of {limits.Step} allows");
                }
            }
        }

        /// <summary>
        /// A date typed as text, in an order the screen states. A browser's date control will not
        /// hold 31 April; a text box will, so only the application stands between the user and an
        /// impossible date. Days that do not exist must be refused, and the one that exists every
        /// fourth year accepted. The order is asked with a day above 12, which can only be read
        /// one way: written in the stated order it is accepted, written the other way round it is
        /// refused. An application reading 03/04 as 4 March when it shows DD/MM fails one of the two.
        /// Length boundaries are not asked of it: "aaaaaaaaaa" is not a date of ten characters.
        /// </summary>
        private void TextDateBoundaries(FormFieldModel field, string format)
        {
            var words = DomainKnowledge.Words(field);
            var past = words.Contains("birth") || words.Contains("dob");
            var (leap, common) = past ? (2000, 2001) : (2028, 2027);
            string Write(int y, int m, int d, string f) => f.Replace("yyyy", y.ToString("D4")).Replace("MM", m.ToString("D2")).Replace("dd", d.ToString("D2"));
            var shown = format.ToUpperInvariant();
            BoundaryCase(field, "impossible-date-feb29", Write(common, 2, 29, format), false, $"29 February {common}, a year with no leap day ({shown})");
            BoundaryCase(field, "impossible-date-apr31", Write(common, 4, 31, format), false, $"31 April {common}, which does not exist ({shown})");
            BoundaryCase(field, "leap-day", Write(leap, 2, 29, format), true, $"29 February {leap}, a leap day ({shown})");
            var swapped = format.Replace("dd", "\u0001").Replace("MM", "dd").Replace("\u0001", "MM");
            BoundaryCase(field, "day-month-order", Write(leap, 4, 13, format), true, $"13 April {leap} written {shown}, a day that cannot be read as a month");
            BoundaryCase(field, "day-month-order-swapped", Write(leap, 4, 13, swapped), false, $"13 April {leap} written {swapped.ToUpperInvariant()}, the other order, which has no thirteenth month");
        }

        /// <summary>A 29 February the field's range allows, nearest its start; 2028 when it has none.
        /// The browser's control keeps impossible days out, so whether the server accepts the
        /// one that exists only every fourth year is the question left to ask.</summary>
        public static DateOnly? LeapDayWithin(DateOnly? min, DateOnly? max)
        {
            var from = min?.Year ?? (max is { } m ? m.Year - 8 : 2028);
            var to = max?.Year ?? from + 8;
            for (var y = from; y <= to && y <= from + 400; y++)
            {
                if (!DateTime.IsLeapYear(y)) continue;
                var d = new DateOnly(y, 2, 29);
                if ((min is null || d >= min) && (max is null || d <= max)) return d;
            }
            return null;
        }

        private void DateBoundaries(FormFieldModel field)
        {
            var month = field.ControlType == "month";
            DateOnly? Parse(string? s) => month ? ValueSynthesizer.ParseMonth(s) : ValueSynthesizer.ParseDate(s);
            string Format(DateOnly d) => d.ToString(month ? "yyyy-MM" : "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
            DateOnly Step(DateOnly d, int n) => month ? d.AddMonths(n) : d.AddDays(n);
            var unit = month ? "month" : "day";

            var min = Parse(field.Constraint("min"));
            var max = Parse(field.Constraint("max"));
            if (!month && LeapDayWithin(min, max) is { } leapDay)
                BoundaryCase(field, "leap-day", Format(leapDay), true, $"{Format(leapDay)} (29 February, a leap day)");
            if (min is null && max is null)
            {
                Gap(TestCategory.Boundary, field.Identity, "a date range",
                    $"{field.DisplayName} declares no earliest or latest date, so its boundaries are unknown and none were invented.",
                    "If the application limits it, declare min/max or verify the range by hand.", CoverageGapStatus.Unknown);
                // NEG-016: with no range declared, whether 1900, 2999 or today is allowed is the
                // application's decision and no verdict on it is invented. What is asked is that
                // the answer, whichever it is, does not break: no server error, and no date
                // drawn as "Invalid Date" or NaN on the screen the submission lands on.
                var today = DateOnly.FromDateTime(DateTime.UtcNow);
                foreach (var (technique, date, what) in new[]
                {
                    ("far-past", new DateOnly(1900, 1, 1), "a date in 1900"),
                    ("far-future", new DateOnly(2999, 12, 31), "a date in 2999"),
                    ("today", today, "today's date")
                })
                {
                    var value = Format(date);
                    var fill = FillValid(new Dictionary<string, string> { [field.Identity] = value });
                    if (fill.Failure is not null) { FillGap(TestCategory.Boundary, field, fill.Failure); break; }
                    Add(Test(TestCategory.Boundary, technique, $"answers {what} in {field.DisplayName} without breaking",
                        $"{field.DisplayName} declares no range, so whether {value} is allowed is the application's decision; whichever it makes, nothing breaks.",
                        "No server error, and no date shown as \"Invalid Date\" or NaN, whether the form takes the value or refuses it.",
                        Reach().Concat(fill.Steps).Append(SubmitStep())
                            .Append(new(BrowserActionType.AssertNoServerError, $"Confirm {value} caused no server error"))
                            .Append(new(BrowserActionType.AssertNoBrokenValues, $"Confirm no date on the page is drawn as Invalid Date or NaN after {value}")).ToList(),
                        field.Identity, TestPriority.Low, new[] { $"boundary:{_ctx.FormId:N}/{field.Identity}/{technique}" }, fill.Data));
                }
                Human(TestCategory.Boundary, $"date-extremes-{field.Identity}", $"decide whether {field.DisplayName} may be in 1900, in 2999, or today",
                    $"{field.DisplayName} declares no earliest or latest date. The automated tests check that 1900-01-01, 2999-12-31 and today break nothing; whether each should be allowed is a business decision they cannot make.",
                    $"Enter {Format(new DateOnly(1900, 1, 1))}, then {Format(new DateOnly(2999, 12, 31))}, then today's date in {field.DisplayName}, submitting each time.",
                    "Each is accepted or refused as the business intends, and an accepted one is shown back with the same date.");
                return;
            }
            if (min is { } lo)
            {
                BoundaryCase(field, "min-1", Format(Step(lo, -1)), false, $"{Format(Step(lo, -1))} (one {unit} before the earliest)");
                BoundaryCase(field, "min", Format(lo), true, $"{Format(lo)} (the earliest allowed)");
            }
            if (max is { } hi)
            {
                BoundaryCase(field, "max", Format(hi), true, $"{Format(hi)} (the latest allowed)");
                BoundaryCase(field, "max+1", Format(Step(hi, 1)), false, $"{Format(Step(hi, 1))} (one {unit} after the latest)");
            }
        }

        // ---- Equivalence partitions -----------------------------------------------------

        /// <summary>Above this many options a select is partitioned (first, middle, last)
        /// rather than every option exercised: equivalence partitioning in the literal sense,
        /// and recorded as a gap so the choice is visible.</summary>
        private const int EveryOptionUpTo = 25;

        private void Equivalence()
        {
            if (_submit is null || !CanSucceed || !Wanted(TestCategory.Equivalence)) return;
            foreach (var field in _fields.Where(f => !IsConditional(f)))
            {
                if (field.ControlType is "select" or "radio")
                {
                    var options = field.Options.Where(o => !o.Disabled && o.Value.Length > 0).ToList();
                    if (_form.Dependencies.Any(d => d.OptionsOf.ContainsKey(field.Identity))) continue;
                    var chosen = options.Count <= EveryOptionUpTo ? options
                        : new[] { options[0], options[options.Count / 2], options[^1] }.ToList();
                    if (options.Count > EveryOptionUpTo)
                        Gap(TestCategory.Equivalence, field.Identity, $"{options.Count - 3} of {options.Count} options individually",
                            $"{field.DisplayName} has {options.Count} options; the first, middle and last were chosen as representatives.",
                            "Select the remaining options by hand if they behave differently.", CoverageGapStatus.PartiallyCovered);
                    foreach (var option in chosen)
                    {
                        var fill = FillValid(new Dictionary<string, string> { [field.Identity] = option.Value });
                        if (fill.Failure is not null) { FillGap(TestCategory.Equivalence, field, fill.Failure); break; }
                        Add(Test(TestCategory.Equivalence, $"option:{option.Value}", $"accepts \"{option.Label}\" in {field.DisplayName}",
                            $"Each choice in {field.DisplayName} is accepted.", "The form is accepted.",
                            Reach().Concat(fill.Steps).Append(SubmitStep()).Append(Accepted($"Confirm \"{option.Label}\" was accepted")).ToList(),
                            field.Identity, TestPriority.Low, new[] { $"partition:{_ctx.FormId:N}/{field.Identity}/{option.Value}" }, fill.Data));
                    }
                }
                else if (field.ControlType is "checkbox" or "switch" && !field.Required)
                {
                    var fill = FillValid(new Dictionary<string, string> { [field.Identity] = "on" });
                    if (fill.Failure is null)
                        Add(Test(TestCategory.Equivalence, "checked", $"accepts {field.DisplayName} ticked",
                            $"{field.DisplayName} is optional and accepted when ticked.", "The form is accepted.",
                            Reach().Concat(fill.Steps).Append(SubmitStep()).Append(Accepted("Confirm the submission was accepted")).ToList(),
                            field.Identity, TestPriority.Low, new[] { $"partition:{_ctx.FormId:N}/{field.Identity}/checked" }, fill.Data));
                }
                else if (ValueSynthesizer.IsTextLike(field) || ValueSynthesizer.IsNumeric(field) || ValueSynthesizer.IsDateLike(field))
                {
                    if (_credentialForm) continue;
                    var alternate = ValueSynthesizer.Valid(field, variant: 1);
                    var first = ValueSynthesizer.Valid(field);
                    if (!alternate.Ok || alternate.Value == first.Value) continue;
                    var fill = FillValid(new Dictionary<string, string> { [field.Identity] = alternate.Value! });
                    if (fill.Failure is not null) continue;
                    Add(Test(TestCategory.Equivalence, "valid-partition", $"accepts a second representative valid value in {field.DisplayName}",
                        $"{field.DisplayName} accepts more than one value from its valid partition.", "The form is accepted.",
                        Reach().Concat(fill.Steps).Append(SubmitStep()).Append(Accepted("Confirm the value was accepted")).ToList(),
                        field.Identity, TestPriority.Low, new[] { $"partition:{_ctx.FormId:N}/{field.Identity}/valid" }, fill.Data));
                }
            }
        }

        // ---- Input validation (robustness) ---------------------------------------------

        private static readonly (string Technique, string Value, string What, bool MultilineOnly)[] RobustnessValues =
        {
            ("leading-trailing-spaces", "  QA NXT  ", "leading and trailing spaces", false),
            ("multiple-spaces", "QA    NXT", "several spaces in a row", false),
            ("tab", "QA\tNXT", "a tab character", false),
            ("newline", "first line\nsecond line", "a line break", true),
            ("unicode", "Zoë Ñandú 李雷 Ωμέγα", "accented, CJK and Greek characters", false),
            ("emoji", "Hello 👋🏽 QA", "emoji", false),
            ("right-to-left", "مرحبا بالعالم שלום", "Arabic and Hebrew right-to-left text", false),
            ("combining", "Cafe\u0301 Zoe\u0308 n\u0303", "letters built from combining accents", false),
            ("html-entities", "&amp;lt;b&amp;gt; &amp;amp; &#60;", "HTML entities that decode twice", false),
            ("html-characters", "<b>&\"'</b>", "HTML special characters", false),
            ("url-encoded", "%3Cb%3E%20%26", "URL-encoded characters", false),
            ("malformed-encoding", "%E0%A4%A", "a malformed percent-encoding", false),
            ("repeated", new string('Z', 200), "200 repeated characters", false),
            ("null-like", "null", "the word null", false),
            ("undefined-like", "undefined", "the word undefined", false),
            ("nan-like", "NaN", "the text NaN", false)
        };

        private void InputValidation()
        {
            if (_submit is null || !Wanted(TestCategory.InputValidation)) return;
            foreach (var field in _fields.Where(ValueSynthesizer.IsFreeText))
            {
                var (_, max) = ValueSynthesizer.LengthLimits(field);
                var values = RobustnessValues.Where(v => !v.MultilineOnly || field.ControlType is "textarea" or "richtext")
                    .Select(v => (v.Technique, Value: max is { } m && v.Value.Length > m ? v.Value[..m] : v.Value, v.What)).ToList();
                values.Add(("very-long", new string('L', max is { } limit ? limit : 5000), max is { } l ? $"{l} characters (its maximum)" : "5000 characters"));

                foreach (var (technique, value, what) in values)
                {
                    var fill = FillValid(new Dictionary<string, string> { [field.Identity] = value });
                    if (fill.Failure is not null) { FillGap(TestCategory.InputValidation, field, fill.Failure); break; }
                    Add(Test(TestCategory.InputValidation, technique, $"handles {what} in {field.DisplayName}",
                        $"{field.DisplayName} copes with {what}: accepted or refused, but never an error.",
                        "The application accepts or refuses the value cleanly. A server error, an uncaught script error or internal detail on the page is a failure.",
                        Reach().Concat(fill.Steps).Append(SubmitStep()).Append(NoServerError()).ToList(),
                        field.Identity, TestPriority.Low, new[] { $"input:{_ctx.FormId:N}/{field.Identity}/{technique}" }, fill.Data));
                }
            }
        }

        /// <summary>NEG-006: names as people have them. An apostrophe ends a string in a query
        /// built by concatenation, and a one-letter name trips a minimum nobody stated.</summary>
        private static readonly (string Technique, string Value, string What)[] NameValues =
        {
            ("apostrophe-name", "O'Brien", "a name with an apostrophe (O'Brien)"),
            ("single-letter-name", "Q", "a one-letter name"),
            ("hyphenated-name", "Smith-Jones", "a hyphenated name"),
            ("particle-name", "van der Berg", "a name with lower-case particles")
        };

        /// <summary>NEG-020: telephone numbers written the ways people write them, for a phone
        /// field that states no pattern. Each is asked only to be handled cleanly; which ones the
        /// application keeps is its rule, which nothing states.</summary>
        private static readonly (string Technique, string Value, string What)[] PhoneValues =
        {
            ("phone-country-code", "+44 20 7946 0000", "an international number with a country code and spaces"),
            ("phone-spaces", "020 7946 0000", "a national number with spaces"),
            ("phone-punctuation", "(020) 7946-0000", "brackets and a hyphen"),
            ("phone-too-short", "12", "two digits, too short to be a number"),
            ("phone-too-long", "+44207946000012345678", "twenty digits, longer than any number")
        };

        private void NamesAndPhones()
        {
            if (_submit is null || !Wanted(TestCategory.InputValidation)) return;
            var names = _fields.Where(f => ValueSynthesizer.IsFreeText(f) && Mentions(f, "name") && !Mentions(f, "user", "company", "business", "file")).Select(f => (f, NameValues));
            var phones = _fields.Where(f => (f.ControlType == "tel" || Mentions(f, "phone", "mobile")) && !f.Constraints.ContainsKey("pattern")).Select(f => (f, PhoneValues));
            foreach (var (field, values) in names.Concat(phones))
                foreach (var (technique, value, what) in values)
                {
                    var (_, max) = ValueSynthesizer.LengthLimits(field);
                    if (max is { } m && value.Length > m) continue;
                    var fill = FillValid(new Dictionary<string, string> { [field.Identity] = value });
                    if (fill.Failure is not null) { FillGap(TestCategory.InputValidation, field, fill.Failure); break; }
                    Add(Test(TestCategory.InputValidation, technique, $"handles {what} in {field.DisplayName}",
                        $"{field.DisplayName} copes with {what}: accepted or refused, but never an error.",
                        "The application accepts or refuses the value cleanly. A server error, an uncaught script error or internal detail on the page is a failure.",
                        Reach().Concat(fill.Steps).Append(SubmitStep()).Append(NoServerError()).ToList(),
                        field.Identity, TestPriority.Low, new[] { $"input:{_ctx.FormId:N}/{field.Identity}/{technique}" }, fill.Data));
                }
        }

        /// <summary>Numbers as people and other programs write them. Each is asked only to be
        /// handled cleanly (accepted or refused, never a crash), because whether "1,000" means a
        /// thousand is the application's decision; whether it produces a stack trace is not.
        /// A browser's number box refuses letters and separators itself, so those go only to
        /// text boxes that hold numbers.</summary>
        private static readonly (string Technique, string Value, string What, bool TextOnly)[] NumberRobustnessValues =
        {
            ("exponent", "1e5", "exponent notation (1e5)", false),
            ("plus-sign", "+5", "a leading plus sign", true),
            ("leading-zeros", "007", "leading zeros", false),
            ("negative-zero", "-0", "negative zero", false),
            ("int32-overflow", "2147483648", "one past the largest 32-bit integer", false),
            ("int64-overflow", "9223372036854775808", "one past the largest 64-bit integer", false),
            ("letters", "abc", "letters", true),
            ("thousands-separator", "1,000", "a thousands separator", true),
            ("comma-decimal", "1.000,50", "a comma as the decimal mark", true)
        };

        private void NumberAndAddressInputs()
        {
            if (_submit is null || !Wanted(TestCategory.InputValidation)) return;
            foreach (var field in _fields.Where(f => f.ControlType is "number" or "numericText" or "decimal"))
            {
                foreach (var (technique, value, what, textOnly) in NumberRobustnessValues)
                {
                    if (textOnly && field.ControlType == "number") continue;
                    var fill = FillValid(new Dictionary<string, string> { [field.Identity] = value });
                    if (fill.Failure is not null) { FillGap(TestCategory.InputValidation, field, fill.Failure); break; }
                    Add(Test(TestCategory.InputValidation, $"number:{technique}", $"handles {what} in {field.DisplayName}",
                        $"{field.DisplayName} copes with {what}: accepted or refused, but never an error.",
                        "The application accepts or refuses the value cleanly. A server error, an uncaught script error or internal detail on the page is a failure.",
                        Reach().Concat(fill.Steps).Append(SubmitStep()).Append(NoServerError()).ToList(),
                        field.Identity, TestPriority.Low, new[] { $"input:{_ctx.FormId:N}/{field.Identity}/number-{technique}" }, fill.Data));
                }
            }

            // Addresses every mail system delivers to. Refusing them turns away real customers,
            // so these are expected to be accepted, as the second valid value already is.
            if (!_credentialForm)
            {
                foreach (var field in _fields.Where(f => f.ControlType == "email"))
                {
                    foreach (var (technique, value, what) in new[]
                    {
                        ("plus-address", "qa.nxt+orders@example.test", "an address with a plus tag"),
                        ("subdomain", "qa.nxt@mail.eu.example.test", "an address on a subdomain")
                    })
                    {
                        var fill = FillValid(new Dictionary<string, string> { [field.Identity] = value });
                        if (fill.Failure is not null) break;
                        Add(Test(TestCategory.Equivalence, $"email:{technique}", $"accepts {what} in {field.DisplayName}",
                            $"{field.DisplayName} accepts {what}, which is a valid, deliverable address.", "The form is accepted.",
                            Reach().Concat(fill.Steps).Append(SubmitStep()).Append(Accepted($"Confirm {what} was accepted")).ToList(),
                            field.Identity, TestPriority.Low, new[] { $"partition:{_ctx.FormId:N}/{field.Identity}/email-{technique}" }, fill.Data));
                    }
                }
            }

            // A web address field that stores javascript: or data: hands every later reader a
            // link that runs script. The browser's own url type accepts both, so only the
            // server can refuse them.
            foreach (var field in _fields.Where(f => f.ControlType == "url"))
            {
                foreach (var (technique, value, what) in new[]
                {
                    ("javascript-scheme", "javascript:alert(document.domain)", "a javascript: address"),
                    ("data-scheme", "data:text/html,<b>QA NXT</b>", "a data: address")
                })
                {
                    var fill = FillValid(new Dictionary<string, string> { [field.Identity] = value });
                    if (fill.Failure is not null) break;
                    Add(Test(TestCategory.Validation, $"url:{technique}", $"refuses {what} in {field.DisplayName}",
                        $"{field.DisplayName} refuses {what}: stored, it becomes a link that runs script for whoever opens it (CWE-79).",
                        "The form is refused. Accepting it stores a link that runs script.",
                        Reach().Concat(fill.Steps).Append(SubmitStep()).Append(Rejected($"Confirm {what} was refused")).ToList(),
                        field.Identity, TestPriority.Medium, new[] { $"validation:{_ctx.FormId:N}/{field.Identity}/{technique}" }, fill.Data));
                }
            }
        }

        // ---- Cross-field rules ------------------------------------------------------------

        private sealed record Relationship(string Kind, FormFieldModel First, FormFieldModel Second, string Description);

        private List<Relationship> Relationships()
        {
            var result = new List<Relationship>();
            var confirm = new Regex(@"confirm|repeat|again|verify|retype|re-enter", RegexOptions.IgnoreCase);
            foreach (var second in _fields.Where(f => confirm.IsMatch($"{f.Name} {f.Label}")))
            {
                var first = _fields.FirstOrDefault(f => f != second && f.ControlType == second.ControlType && !confirm.IsMatch($"{f.Name} {f.Label}"));
                if (first is not null) result.Add(new("equals", first, second, $"{second.DisplayName} must match {first.DisplayName}"));
            }

            // Orderings where the second value must not precede the first.
            //
            // This decides whether a form's date pair is cross-field tested at all, and it
            // held seven pairs: start/end, from/to, begin/finish, min/max, first/last,
            // checkin/checkout, departure/return. That is the vocabulary of a travel booking
            // site and a generic numeric range, and it misses every domain vocabulary there
            // is. Measured on a 137-screen freight application: 2,348 tests were designed
            // across 20 categories and not one was cross-field, because its forms say
            // "Collection date" and "Estimated delivery" — words no pair contained. A
            // shipment that delivered before it was collected saved without complaint, and
            // nothing had been written that would ask.
            //
            // So this is a vocabulary, and a vocabulary will always miss some. It is worth
            // widening to the orderings that recur across industries rather than leaving it
            // at the one it was written against. Every entry below holds whatever the
            // application is: nothing is delivered before it is collected, expires before it
            // takes effect, or is discharged before admission.
            //
            // Arrival and departure are deliberately absent. Which precedes which depends on
            // whether the form describes a journey's own legs or a stay between them, and a
            // pair that is wrong half the time generates failures on correct applications.
            // departure/return stays, because a return follows a departure either way.
            var pairs = new[]
            {
                // Generic ranges.
                ("start", "end"), ("from", "to"), ("begin", "finish"), ("min", "max"),
                ("first", "last"), ("earliest", "latest"), ("lower", "upper"),
                ("open", "close"), ("opened", "closed"),
                // Travel and hospitality.
                ("checkin", "checkout"), ("departure", "return"),
                // Logistics and freight.
                ("collection", "delivery"), ("collected", "delivered"),
                ("pickup", "dropoff"), ("pickup", "delivery"),
                ("despatch", "delivery"), ("dispatch", "delivery"),
                ("loaded", "unloaded"), ("shipped", "received"),
                // Billing and contracts.
                ("issue", "due"), ("issued", "due"), ("invoice", "due"),
                ("effective", "expiry"), ("effective", "expiration"), ("valid", "expiry"),
                ("commencement", "termination"),
                // Employment, healthcare, case handling.
                ("hire", "termination"), ("admission", "discharge"),
                ("ordered", "completed"), ("created", "completed"),
                ("submitted", "approved"), ("requested", "fulfilled")
            };
            foreach (var (a, b) in pairs)
            {
                var first = _fields.FirstOrDefault(f => Word(f, a) && (ValueSynthesizer.IsDateLike(f) || ValueSynthesizer.IsNumeric(f)));
                var second = first is null ? null : _fields.FirstOrDefault(f => f != first && Word(f, b) && f.ControlType == first.ControlType);
                if (first is not null && second is not null && !result.Any(r => r.First == first && r.Second == second))
                    result.Add(new("ordered", first, second, $"{second.DisplayName} must not be before {first.DisplayName}"));
            }
            return result;

            static bool Word(FormFieldModel f, string word)
                => Regex.IsMatch($"{f.Name} {f.Label}", $@"(^|[^a-z]){word}|{word}(?=[A-Z]|$|[^a-z])", RegexOptions.IgnoreCase);
        }

        private void CrossField()
        {
            if (_submit is null) return;
            var relationships = Relationships();
            if (relationships.Count == 0) return;
            if (!Wanted(TestCategory.CrossField)) return;

            foreach (var rel in relationships)
            {
                var technique = $"{rel.Kind}:{rel.First.Identity}:{rel.Second.Identity}";
                if (rel.Kind == "equals")
                {
                    var a = ValueSynthesizer.Valid(rel.First);
                    var b = ValueSynthesizer.Valid(rel.First, variant: 1);
                    if (!a.Ok || !b.Ok || a.Value == b.Value) continue;
                    var fill = FillValid(new Dictionary<string, string> { [rel.First.Identity] = a.Value!, [rel.Second.Identity] = b.Value! });
                    if (fill.Failure is not null) continue;
                    Add(Test(TestCategory.CrossField, technique, $"refuses {rel.Second.DisplayName} that does not match {rel.First.DisplayName}",
                        rel.Description + ".", $"The form is not accepted and the mismatch is reported.",
                        Reach().Concat(fill.Steps).Append(SubmitStep()).Concat(RefusedEverywhere("Confirm the mismatch was refused", "the two values do not match")).ToList(),
                        rel.Second.Identity, TestPriority.High, new[] { $"rule:{_ctx.FormId:N}/{rel.Second.Identity}/equals:{rel.First.Identity}" }, fill.Data));
                }
                else
                {
                    var (early, late) = OrderedPair(rel.First);
                    if (early is null || late is null) continue;
                    var reversed = FillValid(new Dictionary<string, string> { [rel.First.Identity] = late, [rel.Second.Identity] = early });
                    if (reversed.Failure is null)
                        Add(Test(TestCategory.CrossField, technique + ":reversed", $"refuses {rel.Second.DisplayName} before {rel.First.DisplayName}",
                            rel.Description + ".", "The form is not accepted and the order is reported.",
                            Reach().Concat(reversed.Steps).Append(SubmitStep()).Concat(RefusedEverywhere("Confirm the reversed range was refused", "the range runs backwards")).ToList(),
                            rel.Second.Identity, TestPriority.High, new[] { $"rule:{_ctx.FormId:N}/{rel.Second.Identity}/after:{rel.First.Identity}" }, reversed.Data));
                    var equal = FillValid(new Dictionary<string, string> { [rel.First.Identity] = early, [rel.Second.Identity] = early });
                    if (equal.Failure is null && CanSucceed)
                        Add(Test(TestCategory.CrossField, technique + ":equal", $"accepts {rel.Second.DisplayName} equal to {rel.First.DisplayName}",
                            "The boundary of the rule — the two values equal — is accepted.", "The form is accepted.",
                            Reach().Concat(equal.Steps).Append(SubmitStep()).Append(Accepted("Confirm equal values were accepted")).ToList(),
                            rel.Second.Identity, TestPriority.Medium, new[] { $"boundary:{_ctx.FormId:N}/{rel.Second.Identity}/equal:{rel.First.Identity}" }, equal.Data));
                }
            }
        }

        private static (string? Early, string? Late) OrderedPair(FormFieldModel field)
        {
            var a = ValueSynthesizer.Valid(field);
            var b = ValueSynthesizer.Valid(field, variant: 1);
            if (!a.Ok || !b.Ok || a.Value == b.Value) return (null, null);
            return string.CompareOrdinal(a.Value, b.Value) < 0 || ValueSynthesizer.IsNumeric(field)
                && decimal.Parse(a.Value!, System.Globalization.CultureInfo.InvariantCulture) < decimal.Parse(b.Value!, System.Globalization.CultureInfo.InvariantCulture)
                ? (a.Value, b.Value) : (b.Value, a.Value);
        }

        // ---- Dynamic fields ---------------------------------------------------------------

        private void Dynamic()
        {
            if (_form.Dependencies.Count == 0 || !Wanted(TestCategory.Dynamic)) return;
            var byKey = _fields.ToDictionary(f => f.Identity, StringComparer.Ordinal);

            foreach (var dep in _form.Dependencies)
            {
                if (!byKey.TryGetValue(dep.Trigger, out var trigger)) continue;
                var setTrigger = SetStep(trigger, trigger.ControlType is "checkbox" or "switch" ? (dep.TriggerValue == "off" ? "off" : "on") : dep.TriggerValue);

                foreach (var shownKey in dep.Shows)
                {
                    if (!byKey.TryGetValue(shownKey, out var shown)) continue;
                    var technique = $"shows:{dep.Trigger}={dep.TriggerValue}:{shownKey}";
                    Add(Test(TestCategory.Dynamic, technique, $"shows {shown.DisplayName} when {trigger.DisplayName} is \"{dep.TriggerValue}\"",
                        $"Answering {trigger.DisplayName} with \"{dep.TriggerValue}\" reveals {shown.DisplayName}.",
                        $"{shown.DisplayName} appears.",
                        From(new(BrowserActionType.AssertHidden, $"Confirm {shown.DisplayName} starts hidden", shown.Locator), setTrigger,
                            new(BrowserActionType.AssertVisible, $"Confirm {shown.DisplayName} is now shown", shown.Locator) ),
                        shownKey, TestPriority.High, new[] { $"dependency:{_ctx.FormId:N}/{dep.Trigger}/{shownKey}" }));

                    // Hidden again when the answer changes back.
                    var other = trigger.ControlType is "checkbox" or "switch"
                        ? SetStep(trigger, dep.TriggerValue == "off" ? "on" : "off")
                        : trigger.Options.FirstOrDefault(o => o.Value.Length > 0 && o.Value != dep.TriggerValue
                            && !_form.Dependencies.Any(d => d.Trigger == dep.Trigger && d.TriggerValue == o.Value && d.Shows.Contains(shownKey))) is { } alt
                            ? SetStep(trigger, alt.Value) : null;
                    if (other is not null)
                        Add(Test(TestCategory.Dynamic, technique + ":hides-again", $"hides {shown.DisplayName} again when {trigger.DisplayName} changes back",
                            $"{shown.DisplayName} is only shown while it applies.", $"{shown.DisplayName} is hidden again.",
                            From(setTrigger, new(BrowserActionType.AssertVisible, $"Confirm {shown.DisplayName} is shown", shown.Locator),
                                other, new(BrowserActionType.AssertHidden, $"Confirm {shown.DisplayName} is hidden again", shown.Locator) ),
                            shownKey, TestPriority.Medium, new[] { $"dependency:{_ctx.FormId:N}/{dep.Trigger}/{shownKey}" }));

                    // FUN-024: a field typed into and then hidden again must not be sent. A form
                    // that only hides the field still submits it, so the server receives an
                    // answer to a question that no longer applies — a referral code on a
                    // personal account, a company name on a private one.
                    if (other is not null && _submit is not null && ValueSynthesizer.IsFreeText(shown))
                    {
                        var marker = $"QANXT-{ShortHash($"{_ctx.FormId:N}/{shownKey}/hidden")}";
                        var path = EndpointPath();
                        var method = SubmitMethod();
                        // The form's other free-text fields carry markers of their own, so a record
                        // page that shows them without this one is the server discarding it.
                        var markers = new Dictionary<string, string>(StringComparer.Ordinal)
                        {
                            [dep.Trigger] = dep.TriggerValue == "off" ? "off" : dep.TriggerValue,
                            [shownKey] = marker
                        };
                        var kept = new List<SavedValue>();
                        foreach (var otherField in _fields.Where(f => f.Identity != shownKey && f.Identity != dep.Trigger
                                     && ValueSynthesizer.IsFreeText(f) && !IsConditional(f) && !IsStepHidden(f)))
                        {
                            var otherMarker = $"QANXT-{ShortHash($"{_ctx.FormId:N}/{otherField.Identity}")}";
                            if (!ValueSynthesizer.Satisfies(otherField, otherMarker)) continue;
                            markers[otherField.Identity] = otherMarker;
                            kept.Add(new SavedValue(otherField.DisplayName, otherMarker));
                        }
                        var fill = ValueSynthesizer.Satisfies(shown, marker) && (path is not null || method is not null)
                            ? FillValid(markers)
                            : null;
                        // The value has to have been typed: a field ordered before its trigger is
                        // never revealed by the fill, and a test that typed nothing proves nothing.
                        if (fill is { Failure: null } && fill.Data.TryGetValue(shownKey, out var typed) && typed == marker)
                        {
                            var lacks = JsonSerializer.Serialize(new { method, urlContains = path, minCount = 1, premiseMinCount = 1, scope = "submission", bodyLacks = marker, keptValues = kept.Select(k => new { label = k.Label, value = k.Value }) }, JsonDefaults.Options);
                            Add(Test(TestCategory.Dynamic, technique + ":not-sent-when-hidden", $"does not send {shown.DisplayName} once it is hidden again",
                                $"A value typed into {shown.DisplayName} while it was shown is not submitted after {trigger.DisplayName} changes back and hides it.",
                                $"The submission does not carry the value typed into the hidden {shown.DisplayName}.",
                                Reach().Concat(fill.Steps).Append(other)
                                    .Append(new(BrowserActionType.AssertHidden, $"Confirm {shown.DisplayName} is hidden again", shown.Locator))
                                    .Append(SubmitStep())
                                    .Append(new(BrowserActionType.AssertRequests, $"Confirm the submission does not carry what was typed into {shown.DisplayName}", Value: lacks)).ToList(),
                                shownKey, TestPriority.Medium, new[] { $"dependency:{_ctx.FormId:N}/{dep.Trigger}/{shownKey}/not-sent" }, fill.Data));
                        }
                    }

                    if (shown.Required && _submit is not null)
                    {
                        var fill = FillValid(new Dictionary<string, string> { [dep.Trigger] = dep.TriggerValue == "off" ? "off" : dep.TriggerValue, [shownKey] = Omit });
                        if (fill.Failure is null)
                            Add(Test(TestCategory.Dynamic, technique + ":required-when-shown", $"requires {shown.DisplayName} once it is shown",
                                $"{shown.DisplayName} is required when {trigger.DisplayName} is \"{dep.TriggerValue}\".",
                                $"The form is not accepted while {shown.DisplayName} is empty.",
                                Reach().Concat(fill.Steps).Append(SubmitStep()).Concat(RefusedEverywhere($"Confirm the empty {shown.DisplayName} was refused", $"{shown.DisplayName} became required")).ToList(),
                                shownKey, TestPriority.High, new[] { $"rule:{_ctx.FormId:N}/{shownKey}/required-when:{dep.Trigger}" }, fill.Data));
                    }
                }

                foreach (var (childKey, options) in dep.OptionsOf)
                {
                    if (!byKey.TryGetValue(childKey, out var child)) continue;
                    var offered = options.Where(o => !IsPlaceholderLabel(o)).ToList();
                    if (offered.Count == 0) continue;
                    var technique = $"options:{dep.Trigger}={dep.TriggerValue}:{childKey}";
                    Add(Test(TestCategory.Dynamic, technique, $"offers {child.DisplayName} options for \"{dep.TriggerValue}\"",
                        $"Choosing \"{dep.TriggerValue}\" in {trigger.DisplayName} fills {child.DisplayName} with its own options.",
                        $"{child.DisplayName} offers \"{offered[0]}\".",
                        From(setTrigger, new(BrowserActionType.AssertText, $"Confirm {child.DisplayName} offers \"{offered[0]}\"", child.Locator, Expected: offered[0]) ),
                        childKey, TestPriority.Medium, new[] { $"dependency:{_ctx.FormId:N}/{dep.Trigger}/{childKey}" }));

                    // A stale child: choose one parent and its child, then change the parent.
                    var otherParent = _form.Dependencies.FirstOrDefault(d => d.Trigger == dep.Trigger && d.TriggerValue != dep.TriggerValue
                        && d.OptionsOf.TryGetValue(childKey, out var o) && !o.Contains(offered[0]));
                    if (otherParent is not null)
                        Add(Test(TestCategory.Dynamic, technique + ":stale", $"does not keep a {child.DisplayName} from another {trigger.DisplayName}",
                            $"Changing {trigger.DisplayName} after choosing {child.DisplayName} does not leave a choice that no longer applies.",
                            $"{child.DisplayName} no longer holds \"{offered[0]}\".",
                            From(setTrigger, SetStep(child, offered[0]), SetStep(trigger, otherParent.TriggerValue),
                                new(BrowserActionType.AssertVisible, $"Check {child.DisplayName} after the change", child.Locator,
                                    ExtraAssertion: AssertionType.ValueEquals, ExtraExpected: offered[0], ExtraNegate: true) ),
                            childKey, TestPriority.Medium, new[] { $"dependency:{_ctx.FormId:N}/{dep.Trigger}/{childKey}/reset" }));
                }
            }
        }

        // ---- Wizards ---------------------------------------------------------------------

        private void MultiStep()
        {
            if (!_form.IsMultiStep)
            {
                // A wizard whose steps are separate pages is invisible to everything below.
                //
                // `IsMultiStep` means one form with its fields in groups — a wizard the browser
                // runs. The other common shape is a wizard the server runs: one page per step
                // at `?step=1`, `?step=2`, each with its own form, and a Back *link* rather than
                // a Previous button. Both of this family's gates miss it, so `MultiStep` used to
                // return here without a word, and so did `RetainsAnswersGoingBack` — which is
                // the one thing that would have caught FP_D15.
                //
                // That check already exists and is right: it fills through a step, presses
                // back, and asserts with AssertValue that every field still holds what was
                // entered. Measured on freight, following its Back link by hand:
                //
                //   defect on    step 2 after Back: pieces "", weight "", declaredValue ""
                //   defect off   step 2 after Back: pieces 9, weight 777, declaredValue 4242
                //
                // The oracle is not what is missing. Reaching a wizard spread across pages is,
                // and that is a journey across four URLs rather than a form, so it is named here
                // instead of guessed at.
                // A wizard spread across addresses, now driven rather than named.
                //
                // What used to be here was a gap: the step tests model a wizard held in one
                // form with its fields grouped, nothing could fill a step and carry its
                // state to the next address, and the reader was told to record a journey by
                // hand. The chain discovery observes supplies what was missing, and every
                // test of this form already starts by driving it (see Reach), so the only
                // thing left to add is the question that needs more than one step to ask.
                if (Wanted(TestCategory.MultiStep)) { StepsCarryTheirAnswers(); RefusesStepOutOfOrder(); }
                return;
            }
            if (!Wanted(TestCategory.MultiStep)) return;
            if (_next is null)
            {
                Gap(TestCategory.MultiStep, null, "moving between steps", "The form has steps but no control to move to the next one was recognised.",
                    "Write the step navigation by hand.");
                return;
            }

            var groups = _fields.Select(f => f.Group).Distinct().OrderBy(g => g).ToList();
            var first = _fields.Where(f => f.Group == groups[0]).ToList();
            var second = _fields.Where(f => groups.Count > 1 && f.Group == groups[1]).ToList();
            var firstRequired = first.FirstOrDefault(f => f.Required);
            var secondVisible = second.FirstOrDefault(f => !IsConditional(f));

            if (firstRequired is not null && secondVisible is not null)
                Add(Test(TestCategory.MultiStep, "next-empty", "refuses to move on from an incomplete first step",
                    "The wizard does not advance past a step with required fields missing.",
                    "The first step stays shown and the missing field is reported.",
                    From(new(BrowserActionType.Click, $"Press \"{_next.Label}\"", _next.Locator),
                        new(BrowserActionType.AssertHidden, $"Confirm {secondVisible.DisplayName} is still hidden", secondVisible.Locator),
                        new(BrowserActionType.AssertFieldInvalid, $"Confirm {firstRequired.DisplayName} is reported", firstRequired.Locator) ),
                    firstRequired.Identity, TestPriority.High, new[] { "state:step-incomplete" }));

            var advance = FillValid(throughGroup: groups[0], clickNextAfterLastGroup: true);
            if (advance.Failure is null && secondVisible is not null)
            {
                Add(Test(TestCategory.MultiStep, "next-valid", "moves on from a completed first step",
                    "A completed step leads to the next one.", $"{secondVisible.DisplayName} is shown.",
                    Reach().Concat(advance.Steps).Append(new(BrowserActionType.AssertVisible, $"Confirm {secondVisible.DisplayName} is shown", secondVisible.Locator)).ToList(),
                    null, TestPriority.High, new[] { "state:step-advanced" }, advance.Data));

                if (_previous is not null) RetainsAnswersGoingBack(groups);

                Add(Test(TestCategory.Recovery, "wizard-refresh", "survives a refresh part way through",
                    "Reloading the page in the middle of the wizard does not break it.",
                    "The page reloads without an error and the form is usable.",
                    Reach().Concat(advance.Steps).Append(new(BrowserActionType.Reload, "Reload the page"))
                        .Append(NoServerError()).Append(new(BrowserActionType.AssertVisible, "Confirm the form is still shown", _form.Locator)).ToList(),
                    null, TestPriority.Medium, new[] { "state:step-refreshed" }, advance.Data));
                _applicable.Add(TestCategory.Recovery);

                Add(Test(TestCategory.Exploratory, "wizard-back", "survives the browser's back button part way through",
                    "The browser's own back button in the middle of the wizard does not break the application.",
                    "No error; the application is still usable.",
                    Reach().Concat(advance.Steps).Append(new(BrowserActionType.GoBack, "Press the browser's back button")).Append(NoServerError()).ToList(),
                    null, TestPriority.Low, new[] { "state:step-history" }, advance.Data));
                _applicable.Add(TestCategory.Exploratory);
            }

            var last = _fields.Where(f => f.Group == groups[^1] && f.Required).ToList();
            if (last.Count > 0 && _submit is not null)
            {
                var fill = FillValid(last.ToDictionary(f => f.Identity, _ => Omit));
                if (fill.Failure is null)
                    Add(Test(TestCategory.MultiStep, "final-incomplete", "refuses the final submission with the last step incomplete",
                        "The last step's required fields are enforced at the end.", "The form is not accepted.",
                        Reach().Concat(fill.Steps).Append(SubmitStep()).Concat(RefusedEverywhere("Confirm the incomplete submission was refused", "the submission is incomplete")).ToList(),
                        null, TestPriority.High, new[] { "state:step-final-incomplete" }, fill.Data));
            }

            Gap(TestCategory.MultiStep, null, "direct navigation to a later step",
                "The steps share one address, so there is no later step to open directly.",
                "If steps have their own URLs, add a test that opens step 2 first.", CoverageGapStatus.Unsupported);
            Human(TestCategory.MultiStep, "resume", "resume an abandoned application",
                "Whether an abandoned wizard can be resumed later depends on the product's intent, which the page does not state.",
                $"Start {Title}, complete the first step, close the browser, return later.", "The product behaves as its requirements say: resumes or starts again cleanly.");
        }

        /// <summary>
        /// SEC-016: can this step be completed without the steps before it?
        ///
        /// The test opens this step's address in a session that never did the earlier steps,
        /// fills it with values it should accept, and submits. The flow must not arrive where
        /// it arrives when the step is done in order. A refusal can look like many things (an
        /// error, a redirect to step one, a message page), so the only verdict drawn is that one
        /// outcome. The address compared is the path plus the step named in its query, never
        /// the values typed, so a different amount cannot make the check pass by accident.
        /// Asked only of a GET step whose arrival discovery observed. A POST step's arrival
        /// says nothing (defect 235), and there it is named as a gap.
        /// </summary>
        private void RefusesStepOutOfOrder()
        {
            var chain = _ctx.StepsToReachThisForm;
            if (chain is null || chain.Count == 0 || _submit is null) return;
            var next = FormTestDesigner.NextStepAddress(_form.SubmittingLedTo, _ctx.PageUrl);
            if (!string.Equals(_form.Method, "get", StringComparison.OrdinalIgnoreCase) || next is null)
            {
                Gap(TestCategory.MultiStep, null, "completing this step without the steps before it",
                    "Where this step leads was not observed as an address naming the next step, so a submission "
                    + "made out of order cannot be told from one made in order.",
                    $"Open {Title} directly in a new session, submit it, and check the flow sends you back to the start.",
                    CoverageGapStatus.NotCovered);
                return;
            }
            var fill = FillValid(includeOptional: false);
            if (fill.Failure is not null) return;
            var steps = new List<DesignedStep>
            {
                Open(),
                new(BrowserActionType.AssertPreconditionMet, $"Confirm {Title} is offered when opened directly", _form.Locator,
                    Url: _ctx.PageUrl,
                    Expected: $"{Title} was not offered when opened out of order, so there was nothing to submit; "
                        + "the application may already refuse the shortcut, and nothing was observed either way."),
            };
            steps.AddRange(fill.Steps);
            steps.Add(SubmitStep());
            steps.Add(new(BrowserActionType.AssertUrlNotReached, "Confirm the flow did not move on", Expected: next));
            Add(Test(TestCategory.MultiStep, "out-of-order", "refuses this step when the earlier steps were skipped",
                $"Opened directly, without {Say.Count(chain.Count, "earlier step")}, {Title} must not lead on as if they had been done.",
                $"The browser does not arrive at {next}.", steps, null, TestPriority.High,
                new[] { "state:step-skipped", "security:workflow-bypass" }, fill.Data));
        }


        /// <summary>
        /// Does this step still hold what the steps before it were told?
        ///
        /// The one question a suite built from a single screen cannot ask, and the one a
        /// wizard spread across addresses gets wrong most often. The part-finished state
        /// lives on the server, and dropping a field of it breaks nothing visible: the step
        /// renders, its form is valid, the submit works, and the customer confirms a payment
        /// carrying an amount they never typed. Both labs have it planted — the banking
        /// wizard empties the amount captured in step two, the freight booking wizard
        /// empties step two's dimensions — and neither was reachable before.
        ///
        /// The values looked for are the ones the prologue actually entered, so a value
        /// found on this screen was put there by this test. The oracle's three outcomes
        /// include no verdict for a step that shows nothing back, because a bare "Confirm
        /// payment" button is a correct design and not a screen that lost the record.
        /// </summary>
        private void StepsCarryTheirAnswers()
        {
            var chain = _ctx.StepsToReachThisForm;
            if (chain is null || chain.Count == 0)
            {
                // Not a wizard this can speak about. Said only where the page looks like one
                // step of a flow, so an ordinary form is not given a gap about wizards.
                if (IsOneStepOfAWizard())
                {
                    Gap(TestCategory.MultiStep, null, "what this wizard keeps between its steps",
                        _chainRefusal ?? "This form's page looks like one step of a wizard whose steps are separate "
                        + "addresses, but no earlier step was observed leading to it, so the flow before it cannot "
                        + "be driven and what it keeps between steps cannot be asked.",
                        "Check that discovery reaches the earlier steps — a step whose own submit changes data is "
                        + "never submitted while mapping — or record a journey through the wizard.",
                        CoverageGapStatus.NotCovered);
                    _applicable.Add(TestCategory.MultiStep);
                }
                return;
            }

            var reach = Reach();
            if (reach.Count <= 1)
            {
                Gap(TestCategory.MultiStep, null, "what this wizard keeps between its steps",
                    _chainRefusal ?? "The steps leading to this page could not be driven.",
                    "Fill the earlier steps by hand and check that this one still holds the answers.",
                    CoverageGapStatus.NotCovered);
                _applicable.Add(TestCategory.MultiStep);
                return;
            }

            // What the prologue typed, read back off the steps it typed into rather than
            // guessed at: a value asserted here has to be one this test actually entered.
            var entered = new List<SavedValue>();
            foreach (var step in chain)
            {
                if (FillPrecedingStep(step) is null) continue;
                foreach (var (identity, marker) in MarkersFor(step))
                {
                    var field = step.Form.Fields.FirstOrDefault(f => f.Identity == identity);
                    if (field is not null) entered.Add(new SavedValue(field.DisplayName, marker, field.Locator));
                }
            }

            if (entered.Count == 0)
            {
                Gap(TestCategory.MultiStep, null, "what this wizard keeps between its steps",
                    "No field on the steps leading to this page can hold a value distinctive enough to "
                    + "recognise on it afterwards, so a value found there could have been showing already. "
                    + "A flow of choices, tick boxes, numbers and dates carries nothing that can be matched "
                    + "as it went in.",
                    "Check by hand that the choices made earlier are still in effect on this step.",
                    CoverageGapStatus.NotCovered);
                _applicable.Add(TestCategory.MultiStep);
                return;
            }

            StepsSurviveGoingBack(chain, reach);

            var payload = JsonSerializer.Serialize(new SavedValuesStep(entered), JsonDefaults.Options);
            Add(Test(TestCategory.MultiStep, "carries-answers", "still holds what the earlier steps were told",
                $"Driving {Say.Count(chain.Count, "earlier step")} to reach this one carries every answer with it.",
                "Every value entered earlier is still shown or still held by this step.",
                reach.Append(new DesignedStep(BrowserActionType.AssertStepCarriesAnswers,
                    $"Confirm {Say.Count(entered.Count, "answer")} from the earlier steps survived", Value: payload)).ToList(),
                null, TestPriority.High, new[] { "state:step-advanced", $"wizard:{chain.Count + 1}-steps" }));
            _applicable.Add(TestCategory.MultiStep);
        }

        /// <summary>
        /// Going back must not empty the step you came from — checked for every step, not
        /// only the first.
        ///
        /// This checked step one alone, and only its text fields. A wizard that re-renders a
        /// later step from its defaults rather than from the draft loses exactly what step
        /// one keeps, and the freight lab's booking wizard does: complete steps one to
        /// three, press Back twice, and step two's dimensions and handling instructions are
        /// blank. The test that would have seen it was never written, because the only step
        /// it looked at was the one the bug spares.
        ///
        /// Numbers, dates and selects are read back too. <c>assertValue</c> reads them all
        /// through the control's own value, and a wizard that forgets a quantity has lost as
        /// much as one that forgets a name. Checkboxes, radios and passwords are left out:
        /// a tick is not a value the control reports, and a password field is deliberately
        /// not read back.
        /// </summary>
        private void RetainsAnswersGoingBack(List<int> groups)
        {
            if (_previous is null) return;

            for (var index = 0; index < groups.Count - 1; index++)
            {
                var group = groups[index];
                var reached = FillValid(throughGroup: group, clickNextAfterLastGroup: true);
                if (reached.Failure is not null)
                {
                    Gap(TestCategory.MultiStep, null, $"what step {index + 1} keeps after going back",
                        $"Step {index + 1} could not be completed to get past it: {reached.Failure}",
                        "Add a valid test-data value for the field, or test this step by hand.",
                        CoverageGapStatus.NotCovered);
                    continue;
                }

                var fields = _fields
                    .Where(f => f.Group == group && !IsConditional(f)
                        && reached.Data.ContainsKey(f.Identity) && KeepsItsOwnValue(f))
                    .ToList();
                if (fields.Count == 0) continue;

                var steps = Reach().Concat(reached.Steps)
                    .Append(new(BrowserActionType.Click, $"Press \"{_previous.Label}\"", _previous.Locator)).ToList();
                foreach (var field in fields)
                    steps.Add(new(BrowserActionType.AssertValue,
                        $"Confirm {field.DisplayName} still holds what was entered", field.Locator,
                        Expected: reached.Data[field.Identity]));

                var which = index == 0 ? "the first step" : $"step {index + 1}";
                Add(Test(TestCategory.MultiStep,
                    index == 0 ? "previous-keeps-answers" : $"previous-keeps-answers-{index + 1}",
                    $"keeps {which}'s answers after going back",
                    $"Going back to {which} does not lose what was entered there.",
                    $"Every answer on {which} is still there.", steps, null, TestPriority.High,
                    new[] { index == 0 ? "state:step-returned" : $"state:step-returned-{index + 1}" },
                    reached.Data));
            }
        }

        /// <summary>Whether the control reports what was entered, so that reading it back
        /// means something. A checkbox's state is not its value, and a password field is not
        /// read back on purpose.</summary>
        private static bool KeepsItsOwnValue(FormFieldModel field) =>
            field.ControlType is not ("password" or "file" or "checkbox" or "radio" or "switch" or "hidden");

        // ---- Buttons and duplicates ------------------------------------------------------

        /// <summary>Where this form submits, or null when that is not known.
        ///
        /// The form's own action is the answer when it has one. Without one, discovery's
        /// correlated endpoints are the only evidence, and this took the first non-GET one
        /// among them — which is a guess the moment a page calls more than one.
        ///
        /// A client-rendered application does, always. The booking form on a clinical
        /// scheduler was given /api/session, the sign-in, because that was the first
        /// non-GET call the page made; three tests then failed with "expected at least 1
        /// request to http://host/api/session but saw 0 (sent instead ...)", naming an
        /// endpoint that form has nothing to do with.
        ///
        /// So one candidate is an answer and several are not. The caller treats null as
        /// "check that the submission reached the server, without naming where", and
        /// records the candidates as a gap rather than choosing between them.</summary>
        private string? EndpointPath()
        {
            if (_form.Action is { Length: > 0 } action && Uri.TryCreate(action, UriKind.Absolute, out var uri)) return uri.AbsolutePath;
            var writes = WritesThisFormCouldMake()
                .Select(e => e.Path)
                .Distinct(StringComparer.Ordinal)
                .ToList();
            return writes.Count == 1 ? writes[0] : null;
        }

        /// <summary>The write endpoints correlated to this form's page, for a gap that has to
        /// say what the choice was between.</summary>
        private IReadOnlyList<string> EndpointCandidates()
            => WritesThisFormCouldMake()
                .Select(e => $"{e.Method} {e.Path}")
                .Distinct(StringComparer.Ordinal)
                .ToList();

        /// <summary>The write calls seen on this form's page that submitting it could be.
        ///
        /// A sign-in page often ends any old session as it loads. IdentitySense's did — a POST
        /// to /auth/logout — and that was the one write discovery saw there, so the sign-in
        /// form was tested for submitting to logout and reported as "sends the wrong requests"
        /// when it correctly posted to /auth/login and was answered 200. Ending a session is
        /// never what submitting a form means, unless the form is the one that signs out.</summary>
        private IEnumerable<CorrelatedEndpoint> WritesThisFormCouldMake()
            => _ctx.Endpoints
                .Where(e => !string.Equals(e.Method, "GET", StringComparison.OrdinalIgnoreCase))
                .Where(e => !EndsASession(e.Path) || IsASignOutForm());

        private static readonly Regex SessionEnd = new(@"(^|/)(log-?out|sign-?out|log-?off|sign-?off|end-?session)(/|$|\?)", RegexOptions.IgnoreCase);

        private static bool EndsASession(string path) => SessionEnd.IsMatch(path);

        private bool IsASignOutForm()
            => SessionEnd.IsMatch("/" + (_submit?.Label ?? string.Empty).Replace(' ', '-'))
               || SessionEnd.IsMatch("/" + (_ctx.FormName ?? string.Empty).Replace(' ', '-'));

        /// <summary>Which verb the submission is expected to use, or null when it cannot be known.
        ///
        /// This used to ignore the form's own method unless the form also carried an action,
        /// and fall back to any non-GET endpoint discovery had seen, else POST. A form
        /// without an action submits to the current URL — that is HTML's default, not a sign
        /// of scripting — so every action-less form was tested for a POST. A client-rendered
        /// search form that fetches with GET failed two tests that way: "expected at least 1
        /// POST request(s) but saw 0 (no submission was sent at all)", on a form that had
        /// sent its submission and rendered the answer.
        ///
        /// Now a declared method is believed, and where nothing declares one — a form with
        /// neither method nor action, or no form element at all — the answer is null and the
        /// caller checks that the submission reached *something* instead of asserting a verb
        /// it is guessing at. Null is reported as a gap, not passed over.</summary>
        private string? SubmitMethod()
        {
            // A method other than GET is a deliberate declaration whatever the action says.
            if (_form.HasFormElement && !string.Equals(_form.Method, "get", StringComparison.OrdinalIgnoreCase))
                return _form.Method.ToUpperInvariant();
            // An explicit GET with somewhere to send it is a real GET.
            if (_form.HasFormElement && _form.Action is not null) return _form.Method.ToUpperInvariant();
            // No form element: a pseudo-form, certainly scripted. An endpoint discovery
            // actually observed is evidence; "POST" would only have been a guess.
            if (!_form.HasFormElement)
                return WritesThisFormCouldMake().FirstOrDefault()?.Method.ToUpperInvariant();
            return null;
        }

        private void Reliability()
        {
            if (_submit is null || !_transactional || !CanSucceed || !Wanted(TestCategory.Reliability)) return;
            var fill = FillValid();
            if (fill.Failure is not null) { Gap(TestCategory.Reliability, null, "duplicate-submission tests", $"No valid submission could be produced ({fill.Failure}).", "Provide valid test data."); return; }
            var path = EndpointPath();
            var method = SubmitMethod();
            // "At most one submission" needs to know which requests are submissions. With no
            // declared verb and no observed endpoint, counting every request a client-rendered
            // page makes would report the page's own data fetches as duplicate submissions.
            if (method is null && path is null)
            {
                Gap(TestCategory.Reliability, null, "duplicate-submission tests",
                    "This form declares neither a method nor an action and discovery observed no endpoint for it, "
                    + "so a second submission cannot be told apart from the requests the page makes anyway.",
                    "Discover the application again with interaction enabled, or add an API test that names the endpoint.",
                    CoverageGapStatus.NotCovered);
                return;
            }
            var requests = JsonSerializer.Serialize(new { method, urlContains = path, maxCount = 1, countUnrefusedOnly = true }, JsonDefaults.Options);

            // The same expectation, plus the number of submissions this test is trying to
            // cause. Without it the test passes when the page's own script disables the
            // button after the first press: one request goes out, "at most one submission"
            // is satisfied, and the result reads as the application being safe against
            // double submission when all that was shown is that this browser would not send
            // the second. The handler — which is where the guard has to be, because anything
            // that is not a browser can send both — was never asked.
            var repeatedRequests = JsonSerializer.Serialize(
                new { method, urlContains = path, maxCount = 1, premiseMinCount = 2, countUnrefusedOnly = true },
                JsonDefaults.Options);

            Add(Test(TestCategory.Reliability, "rapid-repeat-submit", "sends one submission when the submit control is pressed twice quickly",
                "An impatient second press does not submit the form twice.",
                "Exactly one submission reaches the server.",
                Reach().Concat(fill.Steps).Append(SubmitStep("repeat:2:120"))
                    .Append(new(BrowserActionType.AssertRequests, $"Confirm at most one {method ?? "submission"} was sent", Value: repeatedRequests)).ToList(),
                null, TestPriority.High, new[] { "state:duplicate-click" }, fill.Data));

            Add(Test(TestCategory.Reliability, "refresh-after-submit", "does not submit again when the result page is refreshed",
                "Refreshing after a successful submission does not repeat it.",
                "Only the original submission reaches the server.",
                Reach().Concat(fill.Steps).Append(SubmitStep()).Append(Accepted("Confirm the submission was accepted"))
                    .Append(new(BrowserActionType.Reload, "Refresh the page")).Append(new(BrowserActionType.AssertRequests, $"Confirm only one {method ?? "submission"} was sent", Value: requests)).ToList(),
                null, TestPriority.High, new[] { "state:refresh-after-success" }, fill.Data));

            // NEG-030: the network drops during the submission and comes back. The user presses
            // submit again, which must be taken, and the server must end with one submission,
            // not one per attempt: the first never reached it, and an application that also
            // queued it and sent it on reconnecting has made two records.
            if (!_form.HasFormElement || _form.Action is null)
            {
                var once = JsonSerializer.Serialize(new { method, urlContains = path, minCount = 1, maxCount = 1, countAnsweredOnly = true, scope = "test" }, JsonDefaults.Options);
                // MOB-010, REC-010: one submission is half of it; the other half is that what was
                // typed before the network dropped is what was saved. Free-text fields carry
                // markers and the record is read back after the retry.
                var markers = _fields.Where(f => ValueSynthesizer.IsFreeText(f) && !IsConditional(f) && !IsStepHidden(f))
                    .Select(f => (f, marker: $"QANXT-{ShortHash($"{_ctx.FormId:N}/{f.Identity}/offline")}"))
                    .Where(m => ValueSynthesizer.Satisfies(m.f, m.marker))
                    .ToDictionary(m => m.f.Identity, m => m.marker, StringComparer.Ordinal);
                var offlineFill = markers.Count > 0 && _transactional ? FillValid(markers) : fill;
                if (offlineFill.Failure is not null) offlineFill = fill;
                var steps = Reach().Concat(offlineFill.Steps)
                    .Append(new(BrowserActionType.SetOffline, "Disconnect the network", Value: "true"))
                    .Append(SubmitStep())
                    .Append(new(BrowserActionType.Wait, "Give the failed attempt a second to settle"))
                    .Append(new(BrowserActionType.SetOffline, "Reconnect the network", Value: "false"))
                    .Append(new(BrowserActionType.Wait, "Give the page a second to notice the network is back"))
                    .Append(SubmitStep())
                    .Append(Accepted("Confirm the retry was accepted"))
                    .Append(new(BrowserActionType.AssertRequests, $"Confirm exactly one {method ?? "submission"} reached the server", Value: once)).ToList();
                var readsBack = !ReferenceEquals(offlineFill, fill);
                if (readsBack)
                    steps.Add(new DesignedStep(BrowserActionType.AssertSavedValuesReadBack, "Reopen the saved record and confirm it holds what was typed before the network dropped",
                        Value: JsonSerializer.Serialize(new SavedValuesStep(markers.Select(m => new SavedValue(_fields.First(f => f.Identity == m.Key).DisplayName, m.Value)).ToList()), JsonDefaults.Options)));
                Add(Test(TestCategory.Reliability, "offline-then-retry", "makes one submission, holding what was typed, when it is retried after the network returns",
                    "A submission attempted with the network down, then retried once it is back, is taken once and keeps what was typed.",
                    readsBack
                        ? "The retry is accepted, exactly one submission reaches the server, and the saved record holds the values typed before the network dropped."
                        : "The retry is accepted, and exactly one submission reaches the server.",
                    steps, null, TestPriority.Medium, new[] { "state:network-offline" }, offlineFill.Data));
            }

            Add(Test(TestCategory.Reliability, "back-after-submit", "does not submit again on the browser's back button",
                "Going back after a successful submission does not repeat it or break the application.",
                "Only the original submission reaches the server and nothing errors.",
                Reach().Concat(fill.Steps).Append(SubmitStep()).Append(Accepted("Confirm the submission was accepted"))
                    .Append(new(BrowserActionType.GoBack, "Press the browser's back button")).Append(NoServerError())
                    .Append(new(BrowserActionType.AssertRequests, $"Confirm only one {method ?? "submission"} was sent", Value: requests)).ToList(),
                null, TestPriority.Medium, new[] { "state:back-after-success" }, fill.Data));
        }

        // ---- Errors and recovery -------------------------------------------------------

        private void ErrorHandlingAndRecovery()
        {
            if (_submit is null) return;
            var required = _fields.Where(f => f.Required && !IsConditional(f) && !IsStepHidden(f)).ToList();

            if (Wanted(TestCategory.ErrorHandling))
            {
                foreach (var field in _fields.Where(f => f.Required && !IsConditional(f) && CanBeLeftEmpty(f)))
                {
                    var fill = Omitting(field, Omit)!;
                    if (fill.Failure is not null) continue;
                    Add(Test(TestCategory.ErrorHandling, "error-on-field", $"reports the missing {field.DisplayName} on that field",
                        "A validation error is shown against the field it is about, not only in general.",
                        $"{field.DisplayName} is marked invalid or has its message beside it, and the message says what is wrong or how to put it right.",
                        // USA-004: "Invalid" or a red border alone tells nobody what to change.
                        fill.Steps.Append(new(BrowserActionType.AssertFieldInvalid, $"Confirm {field.DisplayName} is reported", field.Locator))
                            .Append(new(BrowserActionType.AssertErrorExplains, $"Confirm {field.DisplayName}'s message says what to change", field.Locator)).ToList(),
                        field.Identity, TestPriority.Medium, new[] { $"message:{_ctx.FormId:N}/{field.Identity}/required" }, fill.Data));
                }

                if (!_form.HasFormElement || _form.Action is null)
                {
                    var fill = FillValid();
                    if (fill.Failure is null)
                        Add(Test(TestCategory.ErrorHandling, "network-offline", "tells the user when the network is down",
                            "A submission that cannot reach the server is reported rather than lost silently.",
                            "The form stays and an error message is shown.",
                            Reach().Concat(fill.Steps).Append(new(BrowserActionType.SetOffline, "Disconnect the network", Value: "true"))
                                .Append(SubmitStep()).Append(Rejected("Confirm the failure was reported")).ToList(),
                            null, TestPriority.Medium, new[] { "state:network-offline" }, fill.Data));
                    // NEG-031: the server fails the save. The test answers the form's own request
                    // with a 500 and the page must not report success. Blocked, not passed, where
                    // the form turns out to submit by a page load after all.
                    if (fill.Failure is null && _submit is not null && !_credentialForm)
                        Add(Test(TestCategory.ErrorHandling, "server-failure", "does not report a failed save as done",
                            "When the server fails the submission, the user is told, and is never shown a success.",
                            "No success message; the form stays or an error is shown.",
                            Reach().Concat(fill.Steps).Append(new(BrowserActionType.AssertHandlesBackendFailure,
                                "Fail the form's request with a server error and confirm no success is shown", _form.Locator,
                                Value: JsonSerializer.Serialize(new { submit = _submit.Locator, mode = "server-error" }, JsonDefaults.Options))).ToList(),
                            null, TestPriority.Medium, new[] { "state:server-failure" }, fill.Data));
                }
                else
                {
                    Gap(TestCategory.ErrorHandling, null, "a network failure during submission",
                        "This form submits by navigating, so a network failure is shown by the browser's own error page, not by the application.",
                        "Nothing to do unless the application intercepts submission.", CoverageGapStatus.Unsupported);
                }
                Gap(TestCategory.ErrorHandling, null, "server timeouts and authorization errors",
                    "A timeout or a 401/403 cannot be provoked from the page without changing the server.",
                    "Use the failure lab or an API test to provoke them.", CoverageGapStatus.PartiallyCovered);
            }

            if (!_form.IsMultiStep && Wanted(TestCategory.Recovery))
            {
                var target = required.FirstOrDefault(f => ValueSynthesizer.IsTextLike(f) && f.ControlType != "password") ?? required.FirstOrDefault();
                if (target is not null)
                {
                    var broken = FillValid(new Dictionary<string, string> { [target.Identity] = Omit });
                    // The corrected value is the one a valid fill would use, whatever kind of
                    // control it is: a select is corrected by choosing an option, not by typing.
                    var valid = FillValid();
                    if (broken.Failure is null && valid.Failure is null && valid.Data.TryGetValue(target.Identity, out var good) && !_credentialForm)
                    {
                        var steps = Reach().Concat(broken.Steps).Append(SubmitStep())
                            .Append(Rejected("Confirm the first attempt was refused"))
                            .Append(SetStep(target, good));
                        // A server-rendered form gives back what was typed except passwords;
                        // they have to be entered again, as a person would.
                        // Answering the corrected field can rebuild the fields that depend on it — a
                        // new country empties the region list — so those are answered again, as a
                        // person would have to.
                        foreach (var dependency in _form.Dependencies.Where(d => d.Trigger == target.Identity))
                            foreach (var child in dependency.OptionsOf.Keys.Concat(dependency.Shows).Distinct())
                                if (valid.Data.TryGetValue(child, out var childValue) && _fields.FirstOrDefault(f => f.Identity == child) is { } childField)
                                    steps = steps.Append(SetStep(childField, childValue));
                        foreach (var password in _fields.Where(f => f.ControlType == "password" && f != target && broken.Data.ContainsKey(f.Identity)))
                            steps = steps.Append(SetStep(password, broken.Data[password.Identity]));
                        foreach (var file in _fields.Where(f => f.ControlType == "file" && broken.Data.ContainsKey(f.Identity)))
                            steps = steps.Append(SetStep(file, broken.Data[file.Identity]));
                        Add(Test(TestCategory.Recovery, "correct-and-resubmit", $"accepts the form once {target.DisplayName} is corrected",
                            "After an error, correcting the field and submitting again works, and the error clears.",
                            "The second submission is accepted.",
                            steps.Append(SubmitStep()).Append(Accepted("Confirm the corrected submission was accepted")).ToList(),
                            target.Identity, TestPriority.High, new[] { "state:invalid-to-valid" }, broken.Data));
                    }
                }
            }
        }

        /// <summary>
        /// Whether this form is one step of a wizard, by its address or by its own fields.
        ///
        /// The address is one way a server-rendered wizard says so and it is not the only way.
        /// Measured on a retail banking target whose payment flow is three steps: step one is
        /// served at `/payments/transfer` with no query at all, and the step it is heading for
        /// is carried in the form —
        ///
        ///   &lt;form method="get" action="/payments/transfer"&gt;
        ///     &lt;input type="hidden" name="step" value="2"&gt;
        ///
        /// — so reading the address alone, the product had nothing to say about that wizard:
        /// no step tests, which is correct and already recorded, and no gap either, which is
        /// not. Seventeen of that target's thirty-four planted defects sit behind those three
        /// steps, and the run was silent about the shape of the thing it could not reach.
        ///
        /// A hidden field named for a step is the form declaring it. Values are not available
        /// here — discovery records hidden inputs by name, deliberately, because a hidden
        /// field's value is as often a token or a record id as it is data — and the name is
        /// enough: `page` is excluded by the same name list that excludes it from the query,
        /// and for the same reason.
        /// </summary>
        /// <summary>Whether this form's page is one step of a flow. One definition, in
        /// <see cref="WizardChain"/>, so the chain that joins the steps and the designer
        /// that writes their tests cannot disagree about what a step is.</summary>
        private bool IsOneStepOfAWizard()
            => WizardChain.DeclaresAStep(_form, _ctx.PageUrl);


        /// <summary>
        /// A value that looks like a record's own reference, submitted twice.
        ///
        /// Raised as a question rather than asserted, and that is the whole of the design.
        /// FP_D04 — two invoices carrying the same reference — is real, and measured both
        /// ways on the live application:
        ///
        ///   defect on   submit 1: "Invoice MF-U-9560 raised."   submit 2: "Invoice MF-U-9560 raised."
        ///   defect off  submit 1: "Invoice MF-U-16963 raised."  submit 2: "Invoice MF-U-16963 already exists."
        ///
        /// So the behaviour is observable and the engine could perform it. What the engine
        /// cannot know is whether the rule exists. Freight's Reference field declares nothing
        /// about uniqueness — its only hint is "Leave blank to generate one" — and a field
        /// named "reference" is as often a customer's own purchase-order number, which several
        /// records legitimately share, as it is a key.
        ///
        /// Asserting uniqueness anyway would fail every application that allows duplicates by
        /// design. That is the same mistake as deriving a record's owner from a crawl and
        /// calling a shared record a leak: half a premise, held as if it were the whole one.
        /// It was caught there by a control group and it is not being repeated here.
        ///
        /// What the product owes instead is to stop being silent. The gap is named, and the
        /// steps are written out so answering it takes a minute rather than a design session.
        /// A stated requirement turns this into an automated test through the requirement path,
        /// which is the instrument for a rule somebody has actually written down.
        /// </summary>
        private void UniqueValues()
        {
            if (!_transactional) return;

            var candidates = _fields.Where(field => LooksLikeARecordReference(field.Name)).ToList();
            if (candidates.Count == 0) return;

            foreach (var field in candidates)
            {
                Gap(TestCategory.DataIntegrity, field.Name, $"a uniqueness check on {field.DisplayName}",
                    $"{field.DisplayName} reads like a record's own reference, and whether two records may "
                    + "carry the same one is a rule this form does not state. Asserting it either way would "
                    + "be the generator deciding a business rule: a reference is as often a counterparty's "
                    + "number, legitimately shared, as it is a key.",
                    $"State the rule in business-rules.txt and it becomes an automated test: a first line and a "
                    + $"submit line both carrying {field.Name} = X-{{unique}}, then expect refused. Or answer the task "
                    + "below once by hand.",
                    CoverageGapStatus.HumanRequired);

                Human(TestCategory.DataIntegrity, $"unique-{field.Name}",
                    $"decide whether {field.DisplayName} must be unique",
                    $"Whether two records may carry the same {field.DisplayName} is not stated on the form, "
                    + "so no verdict here would mean anything.",
                    $"Open {_ctx.PageUrl}. Submit the form with a {field.DisplayName} of your choosing, then "
                    + $"submit it again with the same {field.DisplayName} and everything else valid.",
                    $"If {field.DisplayName} is meant to be unique, the second submission is refused and says "
                    + "so. If it is not, both are accepted and that is correct — say so, and this stops being "
                    + "asked.");
            }

            _applicable.Add(TestCategory.DataIntegrity);
        }

        /// <summary>
        /// Whether a field's name says it holds a record's own reference.
        ///
        /// Short on purpose, and it excludes the near misses deliberately: "name" is a person's
        /// or a product's, "number" alone is a quantity as often as an identifier, and "email"
        /// is unique on an account form and shared on a contact form. Each entry here is a name
        /// whose ordinary meaning is the identifier a record is known by.
        /// </summary>
        private static bool LooksLikeARecordReference(string name)
        {
            var reduced = new string((name ?? string.Empty).Where(char.IsLetterOrDigit).ToArray())
                .ToLowerInvariant();
            return reduced is "reference" or "ref" or "code" or "sku" or "barcode" or "slug"
                or "registration" or "accountnumber" or "accountref" or "identifier"
                or "invoicenumber" or "ordernumber" or "vatnumber" or "taxid";
        }

        private void StateTransition()
        {
            if (_submit is null || !CanSucceed || !Wanted(TestCategory.StateTransition)) return;
            var fill = FillValid();
            if (fill.Failure is not null) return;

            if (_fields.Any(f => f.Required) && !_form.IsMultiStep && !_credentialForm)
                Add(Test(TestCategory.StateTransition, "empty-invalid-valid-submitted", "moves from empty to invalid to valid to submitted",
                    "The form passes through each state in turn: empty, refused, completed, accepted.",
                    "The empty submission is refused and the completed one accepted.",
                    From(SubmitStep(), Rejected("Confirm the empty form was refused") )
                        .Concat(fill.Steps).Append(SubmitStep()).Append(Accepted("Confirm the completed form was accepted")).ToList(),
                    null, TestPriority.Medium, new[] { "state:empty", "state:invalid", "state:valid", "state:submitted" }, fill.Data));

            var firstText = _fields.FirstOrDefault(f => ValueSynthesizer.IsTextLike(f) && !IsConditional(f) && !IsStepHidden(f));
            var partial = firstText is null ? null : fill.Steps.FirstOrDefault(s => s.Target == firstText.Locator);
            if (partial is not null)
                Add(Test(TestCategory.StateTransition, "partial-reload", "is usable after a reload while partly filled",
                    "Reloading a partly completed form does not leave it broken.",
                    "The form reloads without an error and can still be submitted.",
                    From(partial, new(BrowserActionType.Reload, "Reload the page"), NoServerError(),
                        new(BrowserActionType.AssertEnabled, $"Confirm \"{_submit.Label}\" can still be pressed", _submit.Locator) ),
                    null, TestPriority.Low, new[] { "state:partial", "state:reloaded" }));

            Add(Test(TestCategory.StateTransition, "submitted-back", "is usable again after a submission and going back",
                "After a submission, returning to the form leaves it usable.",
                "No error; the form is shown again.",
                Reach().Concat(fill.Steps).Append(SubmitStep()).Append(Accepted("Confirm the submission was accepted"))
                    .Append(new(BrowserActionType.Navigate, $"Open {Title} again", Url: _ctx.PageUrl)).Append(NoServerError())
                    .Append(new(BrowserActionType.AssertVisible, "Confirm the form is shown", _form.Locator)).ToList(),
                null, TestPriority.Low, new[] { "state:submitted", "state:returned" }, fill.Data));
        }

        // ---- Security ------------------------------------------------------------------

        private void Security()
        {
            if (!Wanted(TestCategory.Security)) return;

            if (_submit is not null && _profile.AllowSafeSecurityProbes)
            {
                foreach (var field in _fields.Where(ValueSynthesizer.IsFreeText))
                {
                    var marker = $"qanxt-probe-{ShortHash(_ctx.FormId + field.Identity)}";
                    var probe = $"<{marker}></{marker}>";
                    var (_, max) = ValueSynthesizer.LengthLimits(field);
                    if (max is { } m && probe.Length > m) { Gap(TestCategory.Security, field.Identity, "a reflection probe", $"{field.DisplayName} is too short to hold the marker.", "Check reflection by hand.", CoverageGapStatus.PartiallyCovered); continue; }
                    var fill = FillValid(new Dictionary<string, string> { [field.Identity] = probe });
                    if (fill.Failure is not null) continue;
                    Add(Test(TestCategory.Security, "markup-reflection", $"does not reflect markup typed into {field.DisplayName}",
                        "Text typed into the form never comes back as live page markup (a cross-site scripting indicator). The probe is an inert custom element: no script, no handler.",
                        "The marker element does not exist in the resulting page.",
                        Reach().Concat(fill.Steps).Append(SubmitStep())
                            .Append(new(BrowserActionType.AssertNoMarkupInjection, "Confirm the input was not written back as markup", Value: marker)).Append(NoServerError()).ToList(),
                        field.Identity, TestPriority.High, new[] { $"security:{_ctx.FormId:N}/{field.Identity}/reflection" }, fill.Data));
                }
            }
            else if (!_profile.AllowSafeSecurityProbes)
            {
                Gap(TestCategory.Security, null, "reflection probes", "Safe security probes are switched off for this application.",
                    "Allow safe probes in the testing configuration if the security scope permits.", CoverageGapStatus.NotCovered);
            }

            if (_form.HasFormElement && _form.Action is not null && !string.Equals(_form.Method, "get", StringComparison.OrdinalIgnoreCase))
            {
                var scope = CssOf(_form.Locator);
                var tokenSelector = $"{scope ?? string.Empty} input[type=\"hidden\"]:is([name*=\"csrf\" i], [name*=\"xsrf\" i], [name*=\"_token\" i], [name*=\"authenticity\" i], [name*=\"verification\" i], [name*=\"antiforgery\" i])".Trim();
                Add(Test(TestCategory.Security, "anti-forgery-token", "carries an anti-forgery token",
                    "A state-changing form includes a token that ties the submission to the page (a CSRF indicator).",
                    "A hidden anti-forgery field is present in the form.",
                    From(new DesignedStep(BrowserActionType.AssertPresent, "Confirm an anti-forgery token is present",
                        new LocatorDescriptor { Strategy = LocatorStrategy.Css, Value = tokenSelector }) ),
                    null, TestPriority.High, new[] { $"security:{_ctx.FormId:N}/csrf" }));
            }
            else if (_transactional && (!_form.HasFormElement || _form.Action is null))
            {
                Gap(TestCategory.Security, null, "an anti-forgery token",
                    "This form submits with script, so a token would travel in a header that the page does not declare.",
                    "Check the request carries an anti-forgery header or a same-site cookie.", CoverageGapStatus.HumanRequired);
            }

            var password = _fields.FirstOrDefault(f => f.ControlType == "password");
            if (password is not null)
            {
                Add(Test(TestCategory.Security, "password-masked", $"masks what is typed into {password.DisplayName}",
                    "A password is never shown on screen as it is typed.", "The field is a password field.",
                    From(new DesignedStep(BrowserActionType.AssertAttribute, $"Confirm {password.DisplayName} is masked", password.Locator, Expected: "password", Attribute: "type") ),
                    password.Identity, TestPriority.High, new[] { $"security:{_ctx.FormId:N}/{password.Identity}/masked" }));
                if (string.Equals(_form.Method, "get", StringComparison.OrdinalIgnoreCase) && _form.HasFormElement && _form.Action is not null)
                    _findings.Add(new(FormFindingKind.SecurityIndicator, "password-in-url", password.Identity,
                        "This form submits with GET, so the password would travel in the URL and end up in history and logs.", "serious"));
                if (_credentialForm)
                {
                    Human(TestCategory.Security, "brute-force", "lock out or slow down repeated failed sign-ins",
                        "Proving it takes many failed sign-ins, which can lock a real account. Run it deliberately, against a test account, or with the security engine's authentication checks.",
                        $"Sign in at {_ctx.PageUrl} with a wrong password ten times in a row.", "Attempts are slowed, challenged or locked after a reasonable number.");
                    Human(TestCategory.Security, "account-enumeration", "give the same answer for an unknown user and a wrong password",
                        "Comparing the two needs a real account to compare against.",
                        "Sign in once with an unknown username, once with a known username and a wrong password.", "Both attempts give the same message and take about the same time.");
                }
            }

            foreach (var field in _fields.Where(f => f.ControlType is "cardNumber" || f.Autocomplete is { } a && a.StartsWith("cc-", StringComparison.Ordinal)))
            {
                if (field.Autocomplete is null or "on")
                    _findings.Add(new(FormFindingKind.SecurityIndicator, "card-autocomplete", field.Identity,
                        $"{field.DisplayName} holds card data and does not declare its autocomplete purpose.", "warning"));
            }

            Gap(TestCategory.Security, null, "authorization, access control and object references",
                "Who may submit this form, and with whose records, is a property of the account, not the page; it is tested at application level by the security engine against its scope.",
                "Run the security engine's access-control checks on this application.", CoverageGapStatus.PartiallyCovered);
        }

        private static string? CssOf(LocatorDescriptor locator) => locator.Strategy switch
        {
            LocatorStrategy.Css when locator.Nth is null && locator.Value != "body" => locator.Value,
            // The engine resolves a test id through data-testid, so that is the attribute.
            LocatorStrategy.TestId => $"[data-testid=\"{locator.Value}\"]",
            _ => locator.Fallbacks.Select(CssOf).FirstOrDefault(c => c is not null)
        };

        private static string ShortHash(string value)
            => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value)))[..8].ToLowerInvariant();

        // ---- Accessibility -------------------------------------------------------------

        private void Accessibility()
        {
            if (!Wanted(TestCategory.Accessibility)) return;
            var include = CssOf(_form.Locator);
            var descriptor = JsonSerializer.Serialize(new { include, failOn = "serious" }, JsonDefaults.Options);
            Add(Test(TestCategory.Accessibility, "axe", "has no serious automated accessibility violations",
                "The form passes the automated WCAG rules axe-core can check. Automated rules cover part of accessibility, not all of it.",
                "No serious or critical violation is reported for the form.",
                From(new DesignedStep(BrowserActionType.CheckAccessibility, "Run the accessibility rules on the form", Value: descriptor) ),
                null, TestPriority.High, new[] { $"a11y:{_ctx.FormId:N}/rules" },
                evidence: "axe-core results (violations, incomplete, passes), screenshot."));
            // USA-003: axe passes a field named only by its placeholder or aria-label; a sighted
            // person sees no label. Asked of the form itself, so a run scoped to the form says which.
            Add(Test(TestCategory.Accessibility, "visible-labels", "shows a label beside or above every field",
                "Every field the form draws has a label a person can read where they look for it, not only a placeholder that disappears or an aria-label that is never drawn.",
                "Each drawn field has a visible label above it or to its left (a checkbox or radio: to its right), within 48 px.",
                From(new DesignedStep(BrowserActionType.AssertFieldsHaveVisibleLabels, "Read where each field's visible label is", _form.Locator)),
                null, TestPriority.Medium, new[] { $"a11y:{_ctx.FormId:N}/visible-labels" }));
            if (include is null)
                Gap(TestCategory.Accessibility, null, "a scan scoped to the form", "The form has no selector the scanner can be scoped with, so the whole page is scanned.",
                    "Give the form an id or test id.", CoverageGapStatus.PartiallyCovered);

            if (_submit is not null && _fields.Any(f => f.Required))
                Add(Test(TestCategory.Accessibility, "axe-error-state", "has no serious accessibility violations while showing errors",
                    "The error state is as accessible as the empty one.", "No serious or critical violation in the error state.",
                    From(SubmitStepOrNext(), new(BrowserActionType.CheckAccessibility, "Run the accessibility rules on the form with its errors shown", Value: descriptor) ),
                    null, TestPriority.Medium, new[] { $"a11y:{_ctx.FormId:N}/rules-error-state", "state:invalid" }));

            if (_submit is not null)
            {
                foreach (var field in _fields.Where(f => f.Required && !IsConditional(f) && CanBeLeftEmpty(f)))
                {
                    var fill = Omitting(field, Omit)!;
                    if (fill.Failure is not null) continue;
                    Add(Test(TestCategory.Accessibility, "error-associated", $"announces the error for {field.DisplayName} with the field",
                        "A screen reader user hears a field's error when they reach the field: it is marked invalid and its message is referenced by it.",
                        $"{field.DisplayName} has aria-invalid and an aria-describedby (or browser validation) message.",
                        fill.Steps.Append(new(BrowserActionType.AssertErrorAssociated, $"Confirm the error is tied to {field.DisplayName}", field.Locator)).ToList(),
                        field.Identity, TestPriority.Medium, new[] { $"a11y:{_ctx.FormId:N}/{field.Identity}/error-association" }, fill.Data));
                }
            }

            // Tab order through consecutive simple controls in the first visible group.
            // Built from the start of the form and stopped at the first control Tab treats
            // differently (a radio group is one stop, a file input has its own button) or that
            // is read-only, rather than skipping it: skipping would expect focus to jump a
            // control the browser in fact stops on.
            var chain = new List<FormFieldModel>();
            foreach (var field in _form.Fields.Where(f => f.Visible && !f.Disabled && !IsStepHidden(f)))
            {
                // Date and time inputs take Tab between their own segments (day, month, year),
                // so focus legitimately stays inside them; the chain stops there rather than
                // calling that a defect.
                if (field.ReadOnly || field.ControlType is "radio" or "file" or "richtext" || ValueSynthesizer.IsDateLike(field)) break;
                chain.Add(field);
            }
            if (chain.Count < 2 && _form.Fields.Count(f => f.Visible) >= 2)
                Gap(TestCategory.Accessibility, null, "keyboard order through the whole form",
                    "The form starts with, or soon reaches, a control that handles Tab itself (a date, a radio group or a file input), so the order past it is not checked automatically.",
                    "Tab through the form by hand.", CoverageGapStatus.PartiallyCovered);
            if (chain.Count >= 2)
            {
                // Focus is put in the first field by pressing Tab in it, not by clicking: a click on
                // a select opens its list, and Tab then closes the list instead of moving on.
                var steps = Reach();
                for (var i = 1; i < chain.Count; i++)
                {
                    steps.Add(i == 1
                        ? new(BrowserActionType.Press, $"Press Tab in {chain[0].DisplayName}", chain[0].Locator, "Tab")
                        : new(BrowserActionType.Press, "Press Tab", Value: "Tab"));
                    // Buttons and switches between two fields are passed over: one Tab from a
                    // field straight to the next is not what a page owes its keyboard users.
                    steps.Add(new(BrowserActionType.AssertFocused, $"Confirm Tab reaches {chain[i].DisplayName} next among the fields", chain[i].Locator, "tab-until"));
                }
                Add(Test(TestCategory.Accessibility, "tab-order", "moves keyboard focus through its fields in order",
                    "Tab moves through the form's fields in the order they are shown.", "Focus reaches each field in turn.",
                    steps, null, TestPriority.Medium, new[] { $"a11y:{_ctx.FormId:N}/tab-order" }));
            }

            var lastText = _fields.LastOrDefault(f => f.ControlType is "text" or "email" or "tel" or "url" or "search" or "number" or "password" && !IsConditional(f) && !IsStepHidden(f));
            if (_submit is not null && lastText is not null && !_form.IsMultiStep && CanSucceed)
            {
                var fill = FillValid();
                if (fill.Failure is null)
                    Add(Test(TestCategory.Accessibility, "keyboard-submit", "can be submitted with the keyboard alone",
                        "Pressing Enter in a field submits the form, so it needs no mouse.", "The form is accepted.",
                        Reach().Concat(fill.Steps).Append(new(BrowserActionType.Press, $"Press Enter in {lastText.DisplayName}", lastText.Locator, "Enter"))
                            .Append(Accepted("Confirm the keyboard submission was accepted")).ToList(),
                        null, TestPriority.Medium, new[] { $"a11y:{_ctx.FormId:N}/keyboard-submit" }, fill.Data));
            }

            foreach (var field in _fields.Where(f => !f.HasAssociatedLabel))
                _findings.Add(new(FormFindingKind.AccessibilityIndicator, "no-label", field.Identity,
                    $"{field.DisplayName} has no label tied to it{(field.Placeholder is not null ? "; its placeholder is not a label" : string.Empty)}.", "serious"));

            Human(TestCategory.Accessibility, "screen-reader", "read and complete with a screen reader",
                "Whether a form makes sense when heard is a judgement no rule engine makes.",
                $"With NVDA, JAWS or VoiceOver, complete {Title} at {_ctx.PageUrl}, including one mistake.",
                "Every field, its purpose, whether it is required and every error are announced clearly.");
            Human(TestCategory.Accessibility, "focus-visible", "show where keyboard focus is at every step",
                "Whether a focus indicator is clearly visible is a visual judgement.",
                $"Tab through {Title}.", "A clearly visible focus indicator is on every control in turn.");
        }

        // ---- API correlation ----------------------------------------------------------

        private void Api()
        {
            if (_submit is null || !Wanted(TestCategory.Api)) return;
            var path = EndpointPath();
            var scripted = !_form.HasFormElement || _form.Action is null;
            var candidates = EndpointCandidates();
            if (path is null && !scripted)
            {
                Gap(TestCategory.Api, null, "the endpoint the form submits to",
                    candidates.Count > 1
                        ? $"This form declares no action and its page calls {candidates.Count} write endpoints "
                          + $"({string.Join(", ", candidates)}), so which one the submission goes to was not observed. "
                          + "Choosing one would name an endpoint this form may have nothing to do with."
                        : "Neither the form's action nor any call observed during discovery tells where this form submits.",
                    "Discover the application again with interaction enabled, or add an API test.", CoverageGapStatus.NotCovered);
                return;
            }
            var method = SubmitMethod();
            var fill = FillValid();
            if (fill.Failure is not null || !CanSucceed) return;

            // A GET carries its values in the URL, not a body; a file upload's body is not
            // visible to the browser's network log at all.
            var multipart = _form.Enctype?.Contains("multipart", StringComparison.OrdinalIgnoreCase) == true || _fields.Any(f => f.ControlType == "file");
            if (multipart)
                Gap(TestCategory.Api, null, "the uploaded payload",
                    "The body of a file upload is not exposed to the browser's network log, so which values reached the endpoint cannot be read.",
                    "Check the stored record, or add an API test that posts the same fields.", CoverageGapStatus.PartiallyCovered);
            // An unknown verb may turn out to be a GET, which carries its values in the URL
            // rather than a body, so a body marker cannot be required of it either.
            var marker = method is null or "GET" || multipart ? null : _fields.Where(f => ValueSynthesizer.IsFreeText(f) && fill.Data.ContainsKey(f.Identity))
                .Select(f => fill.Data[f.Identity]).FirstOrDefault(v => !v.StartsWith("${", StringComparison.Ordinal) && v.Length >= 3);
            if (method is null)
                Gap(TestCategory.Api, null, "the verb the form submits with",
                    "This form declares neither a method nor an action, so which verb its submission uses cannot be read "
                    + "from the page. The test checks that the submission reached the server and was accepted, without "
                    + "asserting a verb.",
                    "Declare the form's method, or add an API test that names the request.", CoverageGapStatus.PartiallyCovered);
            // A form that submits with script has no declared endpoint; discovery does not
            // submit forms, so it has not seen one either. The test then checks the one
            // request the submission makes, wherever it goes, and the report names it.
            if (path is null)
                Gap(TestCategory.Api, null, "the endpoint's address",
                    candidates.Count > 1
                        ? $"This form's page calls {candidates.Count} write endpoints ({string.Join(", ", candidates)}) "
                          + "and the form declares no action, so which one it submits to was not observed. The test "
                          + "checks whichever request the submission makes."
                        : "This form submits with script and discovery never submits forms, so the endpoint was not "
                          + "observed. The test checks whichever request the submission makes.",
                    "Discover with interaction, or name the endpoint in an API test.", CoverageGapStatus.PartiallyCovered);
            // Scoped to the submission, not to the last navigation, where neither the verb nor
            // the address narrows what is being counted. A check that names neither and
            // counts from the page load judges the page's own traffic: on a client-rendered
            // scheduler it read the `GET /api/me` the page fires while loading, found it
            // answered 401, and reported the submission as having failed.
            var scope = method is null && path is null ? "submission" : null;
            var request = JsonSerializer.Serialize(new { method, urlContains = path, minCount = 1, statusIn = new[] { "2xx", "3xx" }, bodyContains = marker, scope }, JsonDefaults.Options);
            var verb = method ?? "a request";
            Add(Test(TestCategory.Api, "valid-reaches-endpoint", $"sends a valid submission to {verb} {path ?? "its endpoint"}",
                "What is typed is what the endpoint receives, and the endpoint accepts it.",
                $"One {verb} to {path ?? "its endpoint"} succeeds{(marker is null ? string.Empty : ", carrying the value entered")}.",
                Reach().Concat(fill.Steps).Append(SubmitStep()).Append(new(BrowserActionType.AssertRequests, $"Confirm {verb} {path ?? "the endpoint"} received the submission", Value: request)).ToList(),
                null, TestPriority.High, new[] { $"api:{method} {path ?? "(scripted)"}", $"api-mapping:{_ctx.FormId:N}" }, fill.Data,
                "Network log with request and response bodies."));

            if (!_form.IsMultiStep && (_form.NoValidate || !_form.HasFormElement || _form.Action is null))
            {
                var invalid = JsonSerializer.Serialize(new { method, urlContains = path, minCount = 1, statusIn = new[] { "2xx", "4xx" } }, JsonDefaults.Options);
                if (_fields.Any(f => f.Required && !IsConditional(f)))
                    Add(Test(TestCategory.Api, "server-validates", "is validated by the server, not only the browser",
                        "An empty submission reaches the server and is refused there, without a server error.",
                        "The server answers without a 5xx and the form is refused.",
                        From(SubmitStepOrNext(), Rejected("Confirm the submission was refused"),
                            new(BrowserActionType.AssertRequests, $"Confirm the server answered {method} {path} without an error", Value: invalid) ),
                        null, TestPriority.High, new[] { $"api:{method} {path ?? "(scripted)"}", $"api-validation:{_ctx.FormId:N}" }));
            }
            else
            {
                Gap(TestCategory.Api, null, "server-side validation",
                    "The browser's own validation stops an invalid submission before it reaches the server, so whether the server checks too cannot be seen from the page.",
                    "Add an API test that posts invalid values directly to the endpoint.", CoverageGapStatus.PartiallyCovered);
            }
        }

        // ---- Performance ----------------------------------------------------------------

        private void Performance()
        {
            if (!Wanted(TestCategory.Performance)) return;
            Add(Test(TestCategory.Performance, "page-load", $"loads within {_profile.PageLoadBudgetMs} ms",
                "The form's page is ready within the configured budget.", $"The page loads in under {_profile.PageLoadBudgetMs} ms.",
                From(new DesignedStep(BrowserActionType.AssertLoadTimeUnder, $"Confirm the page loaded within {_profile.PageLoadBudgetMs} ms", Value: _profile.PageLoadBudgetMs.ToString(System.Globalization.CultureInfo.InvariantCulture)) ),
                null, TestPriority.Medium, new[] { $"performance:{_ctx.FormId:N}/load" }, evidence: "Navigation timing."));

            var path = EndpointPath();
            var fill = FillValid();
            if (_submit is not null && fill.Failure is null && (path is not null || _form.HasFormElement))
            {
                var request = JsonSerializer.Serialize(new { method = SubmitMethod(), urlContains = path, minCount = 1, maxDurationMs = _profile.SubmitBudgetMs }, JsonDefaults.Options);
                Add(Test(TestCategory.Performance, "submit-response", $"answers a submission within {_profile.SubmitBudgetMs} ms",
                    "The server responds to a valid submission within the configured budget.", $"The submission is answered in under {_profile.SubmitBudgetMs} ms.",
                    Reach().Concat(fill.Steps).Append(SubmitStep()).Append(new(BrowserActionType.AssertRequests, $"Confirm the response came within {_profile.SubmitBudgetMs} ms", Value: request)).ToList(),
                    null, TestPriority.Medium, new[] { $"performance:{_ctx.FormId:N}/submit" }, fill.Data, "Network timings."));
            }
        }

        // ---- Responsive, compatibility, visual ------------------------------------------

        private void Responsive()
        {
            var smaller = _profile.Viewports.Skip(1).ToList();
            if (smaller.Count == 0 || !Wanted(TestCategory.Responsive)) return;
            foreach (var viewport in smaller)
            {
                // The viewport is set first, so the whole prologue — a wizard's earlier
                // steps included — is driven at the size being tested.
                var steps = new List<DesignedStep>
                {
                    new(BrowserActionType.SetViewport, $"Use a {viewport.Name} screen ({viewport.Size})", Value: viewport.Size)
                };
                steps.AddRange(Reach());
                steps.Add(new(BrowserActionType.AssertNoHorizontalScroll, "Confirm nothing scrolls sideways"));
                steps.AddRange(_fields.Where(f => f.Visible && f.ControlType != "radio")
                    .Select(f => new DesignedStep(BrowserActionType.AssertVisible, $"Confirm {f.DisplayName} is shown", f.Locator)));
                if (_submit is { Visible: true }) steps.Add(new(BrowserActionType.AssertVisible, $"Confirm \"{_submit.Label}\" is shown", _submit.Locator));
                // MOB-017: shown is not usable. Every field drawn must also sit inside the window,
                // uncut by a clipping container and uncovered.
                steps.Add(new(BrowserActionType.AssertFieldsInView, "Confirm every field is inside the window, uncut and uncovered", _form.Locator));
                Add(Test(TestCategory.Responsive, $"viewport:{viewport.Name}", $"fits a {viewport.Name} screen ({viewport.Size})",
                    $"The form is usable at {viewport.Size} without sideways scrolling.", "Nothing overflows, every field is shown, and none is off the window, cut off or covered.",
                    steps, null, TestPriority.Medium, new[] { $"viewport:{viewport.Size}", $"responsive:{_ctx.FormId:N}/{viewport.Name}" }));
            }
            Rotation(smaller[^1]);
        }

        /// <summary>
        /// A phone turned on its side half-way through a form (MOB-003). Re-laying the page out
        /// must not throw away what was typed: an application that re-renders its form on
        /// resize, or keeps field values only in components that remount, loses them here.
        /// Half the fields are filled, the screen is turned and turned back, and each filled
        /// field is read at both orientations.
        /// </summary>
        private void Rotation(NamedViewport phone)
        {
            if (phone.Width >= phone.Height) return;
            var fill = FillValid();
            if (fill.Failure is not null) return;
            var typed = _fields.Where(f => f.Visible && ValueSynthesizer.IsTextLike(f) && !IsConditional(f) && !IsStepHidden(f)
                    && fill.Data.ContainsKey(f.Identity) && KeepsItsOwnValue(f))
                .ToList();
            if (typed.Count == 0) return;
            var half = typed.Take(Math.Max(1, (typed.Count + 1) / 2)).ToList();
            var targets = half.Select(f => f.Locator).ToHashSet();
            var rotated = $"{phone.Height}x{phone.Width}";
            var steps = new List<DesignedStep> { new(BrowserActionType.SetViewport, $"Use a {phone.Name} screen upright ({phone.Size})", Value: phone.Size) };
            steps.AddRange(Reach());
            steps.AddRange(fill.Steps.Where(st => st.Target is not null && targets.Contains(st.Target)));
            foreach (var (size, how) in new[] { (rotated, "on its side"), (phone.Size, "upright again") })
            {
                steps.Add(new(BrowserActionType.SetViewport, $"Turn the {phone.Name} {how} ({size})", Value: size));
                foreach (var field in half)
                    steps.Add(new(BrowserActionType.AssertValue, $"Confirm {field.DisplayName} still holds what was typed", field.Locator,
                        Expected: fill.Data[field.Identity]));
            }
            Add(Test(TestCategory.Responsive, "rotate-mid-form", $"keeps what was typed when a {phone.Name} is turned",
                $"Turning a {phone.Name} on its side half-way through the form, and back, keeps every value already typed.",
                "Each filled field holds its value at both orientations.",
                steps, null, TestPriority.Medium, new[] { $"viewport:{phone.Size}", $"viewport:{rotated}", "state:partial" }, fill.Data));
        }

        /// <summary>
        /// An edit form: saving a change to one field must leave every other field as it was
        /// (FUN-031). An edit form is one whose fields arrive filled with the record; at least two
        /// must, or there is nothing an edit could disturb. The field edited is a plain text field
        /// with room for the marked value the worker types, so a refusal is about the edit rather
        /// than about the value. The worker reads every field before and after, puts the old value
        /// back, and treats a value another test wrote as no verdict.
        /// </summary>
        /// <summary>FUN-022, FUN-027, FUN-026, MOB-011, REC-009, LOC-002: what the form does with
        /// what was typed when it is refused, cancelled, put aside or reopened. Each is read in the
        /// worker from the form as drawn; none of them keeps a record.</summary>
        private void WhatTheFormKeeps()
        {
            if (_credentialForm) return;
            var named = _fields.Where(f => !string.IsNullOrEmpty(f.Name)).ToList();
            var text = named.Where(f => f.ControlType is "text" or "email" or "textarea" || f.HtmlType is "text" or "email").ToList();
            DesignedStep On(BrowserActionType action, string description, string? value = null) => new(action, description, _form.Locator, Value: value);

            if (Wanted(TestCategory.Validation) && _submit is not null && named.Count(f => f.Required) >= 2)
                Add(Test(TestCategory.Validation, "required-together", "marks every required field at once when submitted empty",
                    "A person who submits the form empty is told about every required field together, not one at a time.",
                    "Each required field carries an error after one empty submission.",
                    Reach().Append(On(BrowserActionType.AssertRequiredErrorsTogether, "Submit the form empty and read the error beside each required field")).ToList(),
                    null, TestPriority.Medium, new[] { "state:required-together" }, null));

            var email = named.FirstOrDefault(f => f.HtmlType == "email" || f.ControlType == "email");
            if (Wanted(TestCategory.Validation) && _submit is not null && email is not null && named.Count >= 2)
            {
                var fill = FillValid();
                if (fill.Failure is null)
                    Add(Test(TestCategory.Validation, "correction-keeps-values", "keeps the other fields when it refuses one",
                        $"When {email.DisplayName} is refused, everything else typed into the form is still there to correct it.",
                        "After the refusal, every other field holds what was typed.",
                        Reach().Concat(fill.Steps).Append(On(BrowserActionType.AssertCorrectionKeepsValues,
                            $"Put \"not-an-email\" in {email.DisplayName}, submit, and read every other field",
                            JsonSerializer.Serialize(new { field = email.Name, invalid = "not-an-email" }, JsonDefaults.Options))).ToList(),
                        null, TestPriority.Medium, new[] { "state:correction" }, fill.Data));
            }

            if (Wanted(TestCategory.Functional) && _form.Buttons.Any(b => Regex.IsMatch(b.Label ?? "", @"^\s*(cancel|discard)\s*$", RegexOptions.IgnoreCase)) && text.Count > 0)
                Add(Test(TestCategory.Functional, "cancel-discards", "throws away what was typed when cancelled",
                    "Typing into the form and pressing Cancel keeps nothing: the form opens empty again.",
                    "The text typed before Cancel is nowhere on the form when it is opened again.",
                    Reach().Append(On(BrowserActionType.AssertCancelDiscards, "Type a marker, press Cancel, and open the form again")).ToList(),
                    null, TestPriority.Medium, new[] { "state:cancel" }, null));

            // NEG-028: once per wizard, from its second step: the first step is opened in two tabs.
            if (Wanted(TestCategory.MultiStep) && _ctx.StepsToReachThisForm is { Count: 1 } chain)
            {
                var first = chain[0];
                var next = first.Form.Buttons.FirstOrDefault(b => b.Role is "submit" or "next" && b.Visible)?.Label;
                Add(Test(TestCategory.MultiStep, "wizard-two-tabs", "keeps each tab's answers when the wizard is open twice",
                    $"With {first.FormName} open in two tabs of one session and answered differently in each, the step after it in the first tab carries the first tab's answers.",
                    "The first tab's next step shows its own answers, not the second tab's.",
                    new List<DesignedStep>
                    {
                        new(BrowserActionType.Navigate, $"Open {first.FormName}", Value: first.PageUrl),
                        new(BrowserActionType.AssertWizardTabsSeparate, "Answer the first step differently in two tabs, continue in each, and read the first tab", first.Form.Locator,
                            Value: JsonSerializer.Serialize(new { next }, JsonDefaults.Options))
                    }, null, TestPriority.Medium, new[] { "state:wizard-two-tabs" }, null));
            }

            if (text.Count == 0) return;
            if (Wanted(TestCategory.Compatibility))
                Add(Test(TestCategory.Compatibility, "other-scripts-kept", "keeps text in other scripts as typed",
                    "Japanese, Arabic, accented Latin, Devanagari and emoji typed into each free-text field are still there, unchanged, after the field is left.",
                    "Each field's value equals what was typed.",
                    Reach().Append(On(BrowserActionType.AssertOtherScriptsKept, "Type text in other scripts into each field and read it back")).ToList(),
                    null, TestPriority.Low, new[] { "state:other-scripts" }, null));
            if (Wanted(TestCategory.Performance))
                Add(Test(TestCategory.Performance, "huge-paste", "stays responsive when 100,000 characters are pasted",
                    "Pasting 100,000 characters into a free-text field does not stop the page answering for more than two seconds, and does not exceed the field's limit.",
                    "The page draws again within 2 s and the field holds no more than it allows.",
                    Reach().Append(On(BrowserActionType.AssertHugePasteResponsive, "Paste 100,000 characters into a free-text field")).ToList(),
                    null, TestPriority.Low, new[] { "state:huge-paste" }, null));
            if (Wanted(TestCategory.Security))
                Add(Test(TestCategory.Security, "pasted-markup", "does not keep pasted markup as markup",
                    "Formatted text pasted into the form, carrying a script and an event handler, arrives as plain text in plain fields and without active content in an editor, and no script runs.",
                    "No markup in plain fields, no script or handler in an editor, nothing executed.",
                    Reach().Append(On(BrowserActionType.AssertPastedMarkupClean, "Paste formatted text with markup into each field")).ToList(),
                    null, TestPriority.Medium, new[] { "state:pasted-markup" }, null));
            if (Wanted(TestCategory.Recovery))
                Add(Test(TestCategory.Recovery, "draft-restored", "restores a draft it saves while typing",
                    "Where the form saves a draft as it is typed into, by a request or in local storage, a reload brings every value back.",
                    "After a reload each field holds what was typed; a form that saves nothing gets no verdict.",
                    Reach().Append(On(BrowserActionType.AssertDraftRestored, "Type into the fields, wait for a draft to be saved, and reload")).ToList(),
                    null, TestPriority.Low, new[] { "state:draft" }, null));
            // At a phone's size, set before the form is reached, like every responsive test.
            var phone = _profile.Viewports.Where(v => v.Width < v.Height).OrderBy(v => v.Width).FirstOrDefault() ?? new NamedViewport("phone", 390, 844);
            if (Wanted(TestCategory.Responsive))
                Add(Test(TestCategory.Responsive, "survives-being-hidden", "keeps what was typed when the page is hidden and shown again",
                    "As when a phone switches to another app and back, the page is hidden and shown, and the form keeps every value.",
                    "Every text field holds what was typed, and no script error is raised.",
                    new List<DesignedStep> { new(BrowserActionType.SetViewport, $"Use a {phone.Name} screen ({phone.Size})", Value: phone.Size) }
                        .Concat(Reach()).Append(On(BrowserActionType.AssertSurvivesBeingHidden, "Type into the fields, hide the page for 1.5 s and show it again")).ToList(),
                    null, TestPriority.Low, new[] { "state:hidden" }, null));
            if (Wanted(TestCategory.Recovery))
                Add(Test(TestCategory.Recovery, "reopens-safely", "opens in a safe state after the browser is closed mid-form",
                    "With the browser closed part-way through the form and opened again with only what it kept, the form opens without error, signed in.",
                    "No error status or script error, no sign-in asked for, and the form present (empty or with a draft).",
                    Reach().Append(On(BrowserActionType.AssertReopensSafely, "Type into the fields, then reopen the address in a new browser with the same storage")).ToList(),
                    null, TestPriority.Low, new[] { "state:reopen" }, null));
            if (Wanted(TestCategory.Compatibility))
                Add(Test(TestCategory.Compatibility, "language-switch-keeps-values", "keeps what was typed when the language is switched",
                    "Where the page offers a language control, switching it part-way through the form keeps every value typed.",
                    "Every text field holds what was typed after the switch.",
                    Reach().Append(On(BrowserActionType.AssertLanguageSwitchKeepsValues, "Type into the fields and switch the language")).ToList(),
                    null, TestPriority.Low, new[] { "state:language-switch" }, null));
        }

        private void EditIsolation()
        {
            if (_submit is null || !CanSucceed || !Wanted(TestCategory.DataIntegrity)) return;
            var prefilled = _fields.Where(f => f.Visible && !string.IsNullOrWhiteSpace(f.DefaultValue) && !string.IsNullOrEmpty(f.Name)
                && f.ControlType is not ("password" or "file" or "hidden")).ToList();
            if (prefilled.Count < 2) return;
            var target = prefilled.FirstOrDefault(f => f.ControlType == "text" && !IsConditional(f) && !IsStepHidden(f)
                && !f.Constraints.ContainsKey("pattern") && ValueSynthesizer.LengthLimits(f) is var (_, max) && (max is null || max >= 20));
            if (target is null) return;
            Add(Test(TestCategory.DataIntegrity, "edit-touches-only-its-field",
                $"changes nothing but {target.DisplayName} when only {target.DisplayName} is edited",
                $"Saving a change to {target.DisplayName} alone leaves every other field of the record as it was.",
                $"After saving and reopening the form, {target.DisplayName} holds the new value and the other {prefilled.Count - 1} filled field(s) hold what they held before.",
                Reach().Append(new DesignedStep(BrowserActionType.AssertEditTouchesOnlyItsField,
                    $"Change {target.DisplayName} alone, save, reopen the form and read every field", target.Locator)).ToList(),
                target.Identity, TestPriority.High, new[] { "state:edit", $"edit-isolation:{_ctx.FormId:N}" }, null));
        }

        private void Compatibility()
        {
            if (_submit is null || !CanSucceed || !Wanted(TestCategory.Compatibility)) return;
            var fill = FillValid();
            if (fill.Failure is not null) return;
            foreach (var browser in _profile.Browsers)
            {
                var name = browser.ToString().ToLowerInvariant();
                var test = Test(TestCategory.Compatibility, $"browser:{name}", $"accepts a valid submission in {browser}",
                    $"The form works the same in {browser}. Runs only in a {browser} run; a run in another browser skips it.",
                    "The form is accepted.",
                    Reach().Concat(fill.Steps).Append(SubmitStep()).Append(Accepted("Confirm the submission was accepted")).ToList(),
                    null, TestPriority.Medium, new[] { $"browser:{name}", $"compatibility:{_ctx.FormId:N}/{name}" }, fill.Data);
                Add(test with { Tags = test.Tags.Append($"browser:{name}").ToList() });
            }
        }

        private void Visual()
        {
            if (!Wanted(TestCategory.Visual)) return;
            var selector = CssOf(_form.Locator);
            string Descriptor(string name, NamedViewport? viewport) => JsonSerializer.Serialize(new
            {
                name, selector, maxDifferencePercent = _profile.VisualThresholdPercent, autoMask = true,
                viewport = viewport is null ? null : new { width = viewport.Width, height = viewport.Height }
            }, JsonDefaults.Options);

            var formKey = $"{Slug(_ctx.Route)}-{ShortHash(_ctx.FormId.ToString())}";
            Add(Test(TestCategory.Visual, "baseline", "looks the same as its approved baseline",
                "The form's appearance has not changed unexpectedly. The first run records the baseline.",
                "No difference above the threshold; a difference asks for review.",
                From(new DesignedStep(BrowserActionType.CheckVisual, "Compare the form with its baseline", Value: Descriptor($"{formKey}-default", null)) ),
                null, TestPriority.Low, new[] { $"visual:{_ctx.FormId:N}/default" }, evidence: "Baseline, actual and difference images."));

            if (_submit is not null && _fields.Any(f => f.Required))
                Add(Test(TestCategory.Visual, "error-state", "shows its errors the same way as its approved baseline",
                    "The error state's appearance has not changed unexpectedly.", "No difference above the threshold.",
                    From(SubmitStepOrNext(), new(BrowserActionType.CheckVisual, "Compare the error state with its baseline", Value: Descriptor($"{formKey}-errors", null)) ),
                    null, TestPriority.Low, new[] { $"visual:{_ctx.FormId:N}/errors", "state:invalid" }, evidence: "Baseline, actual and difference images."));

            var mobile = _profile.Viewports.LastOrDefault();
            if (mobile is not null && _profile.Viewports.Count > 1)
                Add(Test(TestCategory.Visual, $"viewport:{mobile.Name}", $"looks the same as its approved {mobile.Name} baseline",
                    $"The form's appearance at {mobile.Size} has not changed unexpectedly.", "No difference above the threshold.",
                    new List<DesignedStep> { new(BrowserActionType.SetViewport, $"Use a {mobile.Name} screen", Value: mobile.Size) }
                        .Concat(Reach())
                        .Append(new DesignedStep(BrowserActionType.CheckVisual, $"Compare the form at {mobile.Size} with its baseline", Value: Descriptor($"{formKey}-{mobile.Name}", mobile)))
                        .ToList(),
                    null, TestPriority.Low, new[] { $"visual:{_ctx.FormId:N}/{mobile.Name}", $"viewport:{mobile.Size}" }, evidence: "Baseline, actual and difference images."));
        }

        // ---- Exploratory -----------------------------------------------------------------

        private void Exploratory()
        {
            if (_submit is null || !Wanted(TestCategory.Exploratory)) return;
            var fill = FillValid();
            if (fill.Failure is null && !_credentialForm)
                Add(Test(TestCategory.Exploratory, "session-cleared", "copes with the session disappearing before submission",
                    "If cookies vanish (session expired, signed out elsewhere) between opening and submitting, the application recovers rather than crashing.",
                    "No server error: the user is asked to sign in again, or the submission is handled.",
                    Reach().Concat(fill.Steps).Append(new(BrowserActionType.ClearCookies, "Clear the session"))
                        .Append(SubmitStep()).Append(NoServerError()).ToList(),
                    null, TestPriority.Medium, new[] { "state:session-expired" }, fill.Data));

            if (_fields.Any(f => f.Required))
                Add(Test(TestCategory.Exploratory, "repeated-invalid-submit", "copes with an invalid form being submitted again and again",
                    "Pressing submit repeatedly on an incomplete form keeps refusing it without errors.",
                    "No error, and the form is still refused.",
                    From(SubmitStepOrNext() with { Value = _form.IsMultiStep ? null : "repeat:3:200" }, NoServerError() ),
                    null, TestPriority.Low, new[] { "state:repeated-invalid" }));

            var firstText = _fields.FirstOrDefault(f => ValueSynthesizer.IsTextLike(f) && f.Visible && f.ControlType != "password");
            var value = firstText is null ? null : ValueSynthesizer.Valid(firstText);
            if (firstText is not null && value is { Ok: true })
                Add(Test(TestCategory.Exploratory, "away-and-back", "copes with leaving part way and coming back",
                    "Leaving a partly filled form for another page and returning with the back button does not break it.",
                    "No error; the form is shown and usable.",
                    From(SetStep(firstText, value.Value!), new(BrowserActionType.Navigate, "Go to the application's home page", Url: new Uri(new Uri(_ctx.PageUrl), "/").ToString()),
                        new(BrowserActionType.GoBack, "Press the browser's back button"), NoServerError(),
                        new(BrowserActionType.AssertVisible, "Confirm the form is shown", _form.Locator) ),
                    null, TestPriority.Low, new[] { "state:navigated-away" }));

            var optional = _fields.Where(f => !f.Required && !IsConditional(f)).ToList();
            var required = _fields.Where(f => f.Required && !IsConditional(f)).ToList();
            if (optional.Count > 0 && required.Count > 0 && !_form.IsMultiStep)
            {
                var overrides = required.ToDictionary(f => f.Identity, _ => Omit);
                var fill2 = FillValid(overrides);
                if (fill2.Failure is null && fill2.Steps.Count > 0)
                    Add(Test(TestCategory.Exploratory, "optional-without-required", "refuses the optional fields alone",
                        "An unusual combination — every optional field completed, every required one left empty — is still refused.",
                        "The form is not accepted.",
                        Reach().Concat(fill2.Steps).Append(SubmitStepOrNext()).Append(Rejected("Confirm the submission was refused")).ToList(),
                        null, TestPriority.Low, new[] { "state:unusual-combination" }, fill2.Data));
            }
        }

        // ---- Usability heuristics (read from the structure, never failures) -------------

        private void Usability()
        {
            if (!Wanted(TestCategory.Usability)) return;
            foreach (var field in _fields.Where(f => !f.HasAssociatedLabel && f.Placeholder is not null))
                _findings.Add(new(FormFindingKind.UsabilityHeuristic, "placeholder-as-label", field.Identity,
                    $"{field.DisplayName} uses its placeholder as its only label; the hint vanishes as soon as typing starts.", "warning"));
            var perStep = _fields.GroupBy(f => f.Group).Select(g => g.Count()).DefaultIfEmpty(0).Max();
            if (perStep > 12)
                _findings.Add(new(FormFindingKind.UsabilityHeuristic, "long-form", null,
                    $"{perStep} fields in one step. Long forms are abandoned more; consider grouping or steps.", "info"));
            if (_submit is not null && Regex.IsMatch(_submit.Label, @"^(submit|ok|go|send)$", RegexOptions.IgnoreCase))
                _findings.Add(new(FormFindingKind.UsabilityHeuristic, "generic-action", null,
                    $"The submit control says \"{_submit.Label}\", which does not say what happens. A label naming the outcome is clearer.", "info"));
            if (_submit is null)
                _findings.Add(new(FormFindingKind.UsabilityHeuristic, "no-primary-action", null, "No primary action was recognised for this form.", "warning"));
            foreach (var field in _fields.Where(f => f.Autocomplete is null && (Mentions(f, "email") || Mentions(f, "name") || Mentions(f, "phone", "tel") || Mentions(f, "address", "postcode", "zip"))))
                _findings.Add(new(FormFindingKind.UsabilityHeuristic, "no-autocomplete", field.Identity,
                    $"{field.DisplayName} looks like personal data but does not declare autocomplete, so browsers cannot fill it.", "info"));
            var labels = _fields.Where(f => f.Label is not null).GroupBy(f => f.Label!.Trim().ToLowerInvariant()).Where(g => g.Count() > 1);
            foreach (var duplicate in labels)
                _findings.Add(new(FormFindingKind.UsabilityHeuristic, "duplicate-label", null,
                    $"{duplicate.Count()} fields share the label \"{duplicate.First().Label}\".", "warning"));

            Human(TestCategory.Usability, "review", "usability review",
                "Clarity of labels and messages, field order and whether every field is needed are judgements, not checks.",
                $"Complete {Title} as a first-time user, making one mistake.", "Labels, order, messages and the outcome are clear; no field feels unnecessary.");
        }

        /// <summary>States a record should not be moved on from.
        ///
        /// Deliberately short and unambiguous. Every word here names a state whose whole
        /// meaning is that the record is finished with — a state machine that still accepts
        /// a transition out of one of these is not enforcing anything. "Completed" and
        /// "settled" are left out on purpose: plenty of workflows legitimately act on a
        /// completed record, and a check that fires on them would be noise.</summary>
        private static readonly string[] TerminalStates =
        {
            "cancelled", "canceled", "rejected", "declined", "void", "voided",
            "revoked", "withdrawn", "expired", "archived", "terminated", "refunded"
        };

        /// <summary>The two questions a page answers by drawing nothing.
        ///
        /// Both ask whether a rule the page keeps is a rule the server keeps, which is the
        /// same question <see cref="ServerAlso"/> asks about validation. They are separated
        /// out because the evidence for them is an absence — a control that is not offered,
        /// a transition that is not shown — and an absence is exactly what a suite built
        /// from a page's controls can never notice.
        ///
        /// Each is emitted only where discovery established the premise: a control it saw
        /// disabled or withheld, a state it saw on the page. A test that opens by asking a
        /// question about a record whose state it had to guess is not worth the run.</summary>
        private void HiddenRulesAndStates()
        {
            if (!_transactional || _form.Action is null) return;
            if (string.Equals(_form.Method, "get", StringComparison.OrdinalIgnoreCase)) return;

            if (Wanted(TestCategory.Security))
            {
                // A submit the page will not let this identity press. Discovery recorded it
                // that way, so the permission or the rule behind it is real — and the only
                // question left is whether anything but this page honours it.
                var withheld = _form.Buttons.FirstOrDefault(b =>
                    string.Equals(b.Role, "submit", StringComparison.OrdinalIgnoreCase) && (b.Disabled || !b.Visible));

                if (withheld is not null)
                {
                    var payload = JsonSerializer.Serialize(
                        new HiddenControlStep(withheld.Locator, _form.Locator,
                            $"press \"{Truncate(withheld.Label, 60)}\""),
                        JsonDefaults.Options);

                    Add(Test(TestCategory.Security, "hidden-means-forbidden",
                        $"refuses the submission \"{Truncate(withheld.Label, 40)}\" is withheld for",
                        $"The rule that stops this identity pressing \"{withheld.Label}\" is enforced by the handler and not only by the page.",
                        "The server refuses the submission, as the page does.",
                        From(
                            new DesignedStep(BrowserActionType.AssertHiddenMeansForbidden,
                                $"Confirm the server refuses what \"{Truncate(withheld.Label, 40)}\" will not send", Value: payload)),
                        null, TestPriority.High,
                        new[] { $"rule:{_ctx.FormId:N}/authorization/hidden-control" },
                        null,
                        "The request as sent, the status, the response body; DOM snapshot on failure."));
                }
            }

            if (!Wanted(TestCategory.StateTransition)) return;

            foreach (var state in (_ctx.PageStateWords ?? Array.Empty<string>())
                         .Select(word => word.Trim().ToLowerInvariant())
                         .Where(word => TerminalStates.Contains(word))
                         .Distinct()
                         .Take(2))
            {
                var payload = JsonSerializer.Serialize(
                    new StateForbidsStep(state, _form.Locator, $"submit {Title}"), JsonDefaults.Options);

                Add(Test(TestCategory.StateTransition, $"terminal-state:{state}",
                    $"refuses this submission while the record is {state}",
                    $"A record that is {state} is finished with, and the handler says so rather than leaving it to which controls the page draws.",
                    $"The server refuses the submission while the record is {state}.",
                    From(
                        new DesignedStep(BrowserActionType.AssertStateForbidsAction,
                            $"Confirm the server refuses this while the record is {state}", Value: payload)),
                    null, TestPriority.High,
                    new[] { $"rule:{_ctx.FormId:N}/state/{state}" },
                    null,
                    "The request as sent, the status, the response body; DOM snapshot on failure."));
            }
        }


        /// <summary>
        /// Press Save, then go and look at the record — the first thing any tester does, and
        /// the one thing this engine declared out of reach.
        ///
        /// The gap it declared said a stored record is only observable where the application
        /// shows it back. That is true of the database and false of the page: an application
        /// that answers a save with a redirect has chosen to show the record, and the values
        /// it was given should be in what it shows. So the test submits recognisable values,
        /// lets the acceptance oracle establish that the submission was accepted, and then
        /// has the worker reopen wherever the application went and look for them.
        ///
        /// Recognisable means a marker the application cannot already be showing: QANXT- and
        /// eight hex characters of the form and field, so the same form always produces the
        /// same suite and a value found on the page was put there by this test. Only free
        /// text carries one. A number can come back rounded, a date reformatted, a selection
        /// rendered as its label rather than its value, and an amount converted into another
        /// unit — all correct, none of it a value that comes back as it went in.
        ///
        /// A field is skipped where the marker will not fit what it declares: a maximum
        /// length below the marker, a minimum above it, or a pattern it does not match.
        ///
        /// The oracle is the last step on purpose: it navigates, so nothing after it would
        /// be looking at the page the rest of the test left behind.
        /// </summary>
        private bool ReadBackAfterSaving()
        {
            // _transactional is the whole test of "this form changes something", and it
            // already knows what a bare method attribute does not. A form built by client
            // JavaScript carries HTML's default method of GET and posts with fetch anyway:
            // the clinical scheduler's booking form reads method=get, action=null, and
            // creates appointments. A separate check on the method threw that form out, so
            // the one application in the set where reading the record back matters most got
            // no round-trip test at all.
            if (_submit is null || !_transactional || !CanSucceed || _credentialForm) return false;

            var markers = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (var field in _fields.Where(f => ValueSynthesizer.IsFreeText(f) && !IsConditional(f) && !IsStepHidden(f)))
            {
                var marker = $"QANXT-{ShortHash($"{_ctx.FormId:N}/{field.Identity}")}";
                if (!ValueSynthesizer.Satisfies(field, marker)) continue;
                markers[field.Identity] = marker;
            }
            if (markers.Count == 0)
            {
                Gap(TestCategory.DataIntegrity, null, "reading the saved record back",
                    "No free-text field on this form can hold a value distinctive enough to recognise on the page "
                    + "afterwards, so a value found there could have been there already. Numbers, dates and selections "
                    + "are not read back, because an application may legitimately round, reformat or convert them.",
                    "Check the stored record by hand, or add an API test against the application's read endpoint.",
                    CoverageGapStatus.NotCovered);
                return false;
            }

            var fill = FillValid(markers);
            if (fill.Failure is not null)
            {
                FillGap(TestCategory.DataIntegrity, _fields.First(f => markers.ContainsKey(f.Identity)), fill.Failure);
                return false;
            }

            var asked = new SavedValuesStep(markers
                .Select(pair => new SavedValue(
                    _fields.First(f => f.Identity == pair.Key).DisplayName, pair.Value))
                .ToList());

            var steps = Reach().Concat(fill.Steps).Append(SubmitStep())
                .Append(Accepted("Confirm the submission was accepted"))
                .Append(new DesignedStep(BrowserActionType.AssertSavedValuesReadBack,
                    "Reopen wherever the application went and confirm the saved values are there",
                    Value: JsonSerializer.Serialize(asked, JsonDefaults.Options)))
                .ToList();

            // One marker can confirm a record and cannot refute one: a page showing nothing
            // submitted is a confirmation page as often as it is a lost record, and with a
            // single value there is no third value present to tell them apart.
            if (markers.Count == 1)
                Gap(TestCategory.DataIntegrity, null, "a record shown back incompletely",
                    "This form has one field whose value can be recognised on a page afterwards. A page showing it "
                    + "proves the record was kept; a page showing nothing cannot be told from a confirmation page, so "
                    + "a lost value would not be reported.",
                    "Check the record by hand, or add an API test against the application's read endpoint.",
                    CoverageGapStatus.PartiallyCovered);

            Add(Test(TestCategory.DataIntegrity, "round-trip", "shows what was saved when the record is opened again",
                "The values a submission carried are still there when the page the application moved to is "
                + "reopened from its address.",
                "Every recognisable value submitted is on the page. If the application stays on the form instead, "
                + "the test reaches no verdict and says so.",
                steps, null, TestPriority.High,
                new[] { $"data:{_ctx.FormId:N}/round-trip" }, fill.Data));
            return true;
        }

        private void DataIntegrityAndWorkflow()
        {
            if (_submit is not null && _transactional && Wanted(TestCategory.DataIntegrity))
            {
                var readsBack = ReadBackAfterSaving();
                Gap(TestCategory.DataIntegrity, null, "the stored record",
                    readsBack
                        ? "QA NXT has no access to the application's database. Where the application moves to a page "
                          + "of its own after saving, that page is reopened and the values submitted are looked for "
                          + "in it. A page that shows part of the record is a defect in the part it lost; a page that "
                          + "shows none of it is a confirmation page, which is correct behaviour and tells the test "
                          + "nothing, so the record behind it is still unverified."
                        : "QA NXT has no access to the application's database, and a stored record is only observable where the application shows it back.",
                    "Verify the stored record by hand, or add an API test against the application's read endpoint.",
                    readsBack ? CoverageGapStatus.PartiallyCovered : CoverageGapStatus.HumanRequired);
                Human(TestCategory.DataIntegrity, "record-stored", "store exactly what was submitted",
                    "The stored record is not visible to the browser.",
                    $"Submit {Title} with recognisable values, then find the record in the application or its database.",
                    "One record exists, with every value as entered; an invalid submission created none.");
            }
            if (_fields.Count >= 2 && Wanted(TestCategory.Workflow))
            {
                // Rules the owner stated for this screen are tested, by the page designer, as
                // tests of their own. Telling that owner to "record the form's business rules"
                // was advice they had already taken; what is still true is that a rule nobody
                // wrote down cannot be checked, so the gap stays and says which part is covered.
                var stated = _ctx.StatedRules ?? Array.Empty<string>();
                if (stated.Count == 0)
                {
                    Gap(TestCategory.Workflow, null, "business rules between fields beyond those named",
                        "Rules such as \"business accounts need a company number\" exist in requirements, not in the page; only rules visible in names or observed in behaviour were tested.",
                        "Record the form's business rules, or import the manual tests that cover them.", CoverageGapStatus.HumanRequired);
                    Human(TestCategory.Workflow, "business-rules", "apply its business rules",
                        "Business correctness is defined by requirements the application does not expose.",
                        $"Walk through {Title} against its requirements.", "Every documented rule is enforced.");
                    SensitiveRuleChecklist();
                }
                else
                {
                    var named = string.Join(", ", stated);
                    Gap(TestCategory.Workflow, null, "business rules between fields beyond those named",
                        $"{Say.Count(stated.Count, "rule")} stated for this screen ({named}) {(stated.Count == 1 ? "is" : "are")} tested by the page's own tests; a rule nobody wrote down is still a requirement the page does not show.",
                        "Add any further rules for this screen to the business rules file.", CoverageGapStatus.PartiallyCovered);
                    Human(TestCategory.Workflow, "business-rules", "apply its business rules beyond those stated",
                        $"The stated {(stated.Count == 1 ? "rule" : "rules")} ({named}) {(stated.Count == 1 ? "is" : "are")} tested; any other rule is defined by requirements the application does not expose.",
                        $"Walk through {Title} against requirements not in the business rules file.", "Every documented rule is enforced.");
                }
            }
        }
    }

    private static string Slug(string route)
    {
        var cleaned = new string(route.Where(c => char.IsLetterOrDigit(c) || c == '-').ToArray()).ToLowerInvariant();
        return string.IsNullOrEmpty(cleaned) ? "root" : cleaned[..Math.Min(cleaned.Length, 40)];
    }

    private static string Truncate(string value, int max) => value.Length <= max ? value : value[..max];
}
