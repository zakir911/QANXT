using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Security;
using QaNxt.Application.Testing;
using QaNxt.Domain.Common;
using QaNxt.Domain.Diagnosis;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Testing;

namespace QaNxt.Application.Diagnosis;

public sealed record DefectSummary(
    Guid Id, string Reference, string Title, DefectSeverity Severity, DefectStatus Status, string? Category,
    int AffectedTestCount, int OccurrenceCount, DateTimeOffset? FirstSeenAt, DateTimeOffset? LastSeenAt,
    Guid? ApplicationFormId, Guid? RegressionTestCaseId, bool ProposedByAi,
    string? ExternalKey = null, string? ExternalUrl = null,
    /// <summary>The kind of testing that found it: its own category, else the test that failed.</summary>
    Testing.TestingType? TestingType = null);

public sealed record DefectDetail(
    DefectSummary Summary, string Description, string StepsToReproduce, string ExpectedBehaviour, string ActualBehaviour,
    string? Signature, IReadOnlyList<AffectedTest> AffectedTests,
    /// <summary>What its retest says: whether it may be resolved, and why. "Needs review" when nothing can replay it.</summary>
    string? Retest = null);

/// <summary>A defect a person found, with what they did and what should have happened.</summary>
public sealed record ManualDefectRequest(
    Guid ProjectId, Guid? ApplicationId, string Title, string StepsToReproduce, string ExpectedBehaviour,
    string ActualBehaviour, DefectSeverity Severity = DefectSeverity.Major);

public sealed record AffectedTest(Guid TestCaseId, string Reference, string Name, Guid FailureId, Guid ExecutionId, DateTimeOffset At);

public sealed record FailureReport(
    Guid FailureId, Guid TestCaseId, string TestReference, string TestName, string? Category, string? Technique,
    string ApplicationName, string? PageUrl, string? FormName, string? Field, string Severity, string Priority,
    string Expected, string Actual, string Error, string? StackTrace, string? Url, string Browser, string? BrowserVersion,
    string? Viewport, DateTimeOffset At, Guid ExecutionId, Guid TestRunId, string? Environment,
    IReadOnlyList<object> ApiExchanges, IReadOnlyList<object> ConsoleLogs, IReadOnlyList<object> NetworkLogs,
    IReadOnlyList<object> Artifacts, object? TestData, IReadOnlyList<string> ReproductionSteps,
    Guid? DefectId, string FailureCategory, string? DiagnosisSummary);

public interface IDefectService
{
    /// <summary>Correlates a recorded failure with the defect that explains it, proposing a new
    /// defect when none does. Returns null when the failure is not an application defect.</summary>
    Task<Defect?> CorrelateAsync(Failure failure, CancellationToken ct = default);
    Task<IReadOnlyList<DefectSummary>> ListAsync(Guid projectId, Guid? applicationId, DefectStatus? status, CancellationToken ct = default);
    Task<Result<DefectDetail>> GetAsync(Guid id, CancellationToken ct = default);
    Task<Result<DefectSummary>> SetStatusAsync(Guid id, DefectStatus status, string? note, CancellationToken ct = default);
    Task<Result<Guid>> CreateRegressionTestAsync(Guid id, CancellationToken ct = default);
    Task<Result<DefectDetail>> CreateManualAsync(ManualDefectRequest request, CancellationToken ct = default);
    Task<Result<FailureReport>> FailureReportAsync(Guid failureId, CancellationToken ct = default);
}

/// <summary>From failures to defects, and from confirmed defects to regression tests.
///
/// A defect is proposed, never asserted: the platform says "these twelve failures look like
/// one problem" and a person confirms it. Correlation is by symptom and place — the same
/// server error from the same endpoint, the same accepted-invalid behaviour on the same
/// field, the same accessibility rule on the same form — and deliberately not by test, which
/// is what used to make twenty tests failing on one crash look like twenty problems.
/// Every affected test stays linked through its failure.
///
/// A regression test is made only from a confirmed defect. It is a copy of the test that
/// caught it, filed in the project's regression suite, and it is never regenerated, so it
/// survives whatever later happens to the form it came from.</summary>
public sealed class DefectService : IDefectService
{
    private readonly IQaNxtDbContext _db;
    private readonly ICurrentUser _currentUser;
    private readonly IClock _clock;
    private readonly IAuditLogger _audit;
    private readonly ILogger<DefectService> _logger;

    public DefectService(IQaNxtDbContext db, ICurrentUser currentUser, IClock clock, IAuditLogger audit, ILogger<DefectService> logger)
    {
        _db = db;
        _currentUser = currentUser;
        _clock = clock;
        _audit = audit;
        _logger = logger;
    }

    // The test's own data no longer suiting the environment is in here too: it was missing while
    // the classifier had no rule that produced it, and a stale dropdown option made 26 failures
    // on one run, every one of which would have been filed against the application.
    private static readonly FailureCategory[] NotDefects = FailureKinds.NotTheApplication;

    public async Task<Defect?> CorrelateAsync(Failure failure, CancellationToken ct = default)
    {
        var testCase = await _db.TestCases.FirstOrDefaultAsync(tc => tc.Id == failure.TestCaseId, ct);
        if (testCase is null) return null;
        var action = failure.TestActionId is null ? null : await _db.TestActions.FirstOrDefaultAsync(a => a.Id == failure.TestActionId, ct);

        // Only behaviour the application got wrong becomes a defect. A test that broke
        // because the page was redesigned, or because the environment was down, is a test
        // or environment problem, and proposing it as a defect is noise somebody must clear.
        var oracle = action is not null && (BrowserActionVerbs.IsAssertion(action.Action)
            || action.Action is BrowserActionType.CheckAccessibility or BrowserActionType.CheckVisual);
        if (NotDefects.Contains(failure.Category)) return null;
        if (failure.Category != FailureCategory.ApplicationDefect && !oracle) return null;

        // Control first. A form's other tests judge the application by what a submission does,
        // so they mean something only once a valid submission is known to work. When the form's
        // own valid submission failed in this run, every such failure is "could not be checked",
        // not a defect: measured on a settings screen, the happy path pressed the wrong control
        // and twenty-three tests behind it were filed as one bug the application never had.
        var runId = await _db.TestExecutions.Where(e => e.Id == failure.TestExecutionId)
            .Select(e => (Guid?)e.TestRunId).FirstOrDefaultAsync(ct);
        if (runId is { } run && IsControl(testCase))
        {
            await HoldBackDependentsAsync(testCase, run, ct);
        }
        else if (runId is { } run2 && DependsOnControl(testCase)
                 && await ControlFailedAsync(testCase, run2, ct) is { } control)
        {
            await HoldBackAsync(failure, control, ct);
            await _db.SaveChangesAsync(ct);
            return null;
        }

        // A check about the form's own elements that fails because the test is no longer on
        // the form's page — a back button that returned somewhere else, a redirect after
        // sign-in — says where the test ended up, not what the form does.
        var form0 = testCase.ApplicationFormId is null ? null : await _db.ApplicationForms.FirstOrDefaultAsync(f => f.Id == testCase.ApplicationFormId, ct);
        if (action is not null && form0 is not null && ElementCheck(action.Action)
            && failure.RawMessage.Contains("No element matched", StringComparison.OrdinalIgnoreCase)
            && !SamePage(action.Url, form0.PageUrl))
        {
            failure.Category = FailureCategory.TestDefect;
            failure.CategoryConfidence = 75;
            await _db.SaveChangesAsync(ct);
            return null;
        }

        var serverError = await _db.NetworkEvents
            .Where(n => n.TestExecutionId == failure.TestExecutionId && n.StatusCode >= 500)
            .OrderBy(n => n.OccurredAt).FirstOrDefaultAsync(ct);
        var (signature, symptom, sharedComponent) = SignatureAndComponent(failure, testCase, action, serverError);

        var defect = await _db.Defects.FirstOrDefaultAsync(d => d.ProjectId == failure.ProjectId && d.Signature == signature
            && d.Status != DefectStatus.Rejected && d.Status != DefectStatus.Duplicate, ct);
        var now = _clock.UtcNow;

        // Remembered triage. A person who marked this symptom in this place "not a bug" has
        // answered it, and proposing it again every run is the noise that makes a team stop
        // reading the list. It joins the dismissed defect, so the count of how often it keeps
        // happening stays visible to whoever dismissed it, and nothing new is proposed. A
        // rejection is a person's decision, so only a person reopening it brings it back.
        if (defect is null)
        {
            var dismissed = await _db.Defects
                .Where(d => d.ProjectId == failure.ProjectId && d.Signature == signature && d.Status == DefectStatus.Rejected)
                .OrderByDescending(d => d.LastSeenAt).FirstOrDefaultAsync(ct);
            if (dismissed is not null)
            {
                failure.DefectId = dismissed.Id;
                dismissed.OccurrenceCount += 1;
                dismissed.LastSeenAt = now;
                await _db.SaveChangesAsync(ct);
                return null;
            }
        }

        if (defect is null)
        {
            var form = testCase.ApplicationFormId is null ? null : await _db.ApplicationForms.FirstOrDefaultAsync(f => f.Id == testCase.ApplicationFormId, ct);
            var steps = await _db.TestSteps.Where(s => s.TestCaseId == testCase.Id).OrderBy(s => s.Order).Select(s => s.Description).ToListAsync(ct);
            var profileJson = testCase.ApplicationId is null ? null
                : await _db.Applications.Where(a => a.Id == testCase.ApplicationId).Select(a => a.TestingConfigJson).FirstOrDefaultAsync(ct);
            var rated = SeverityRules.Rate(Forms.TestingProfile.FromJson(profileJson).SeverityRules, testCase.Category, testCase.Priority);
            defect = new Defect
            {
                OrganizationId = failure.OrganizationId,
                ProjectId = failure.ProjectId,
                FailureId = failure.Id,
                TestCaseId = testCase.Id,
                TestExecutionId = failure.TestExecutionId,
                ApplicationId = testCase.ApplicationId,
                ApplicationFormId = testCase.ApplicationFormId,
                Category = testCase.Category,
                Signature = signature,
                // Where it happened leads the title: the form, or for a page-level check the page.
                Title = Truncate($"{(form is not null ? form.Name + ": " : PagePath(action?.Url) is { } path ? path + ": " : string.Empty)}{symptom}", 300),
                Description = Truncate($"Proposed from failing test {testCase.Reference} ({testCase.Name}). "
                    + $"{(testCase.Objective.Length > 0 ? "It checks: " + testCase.Objective + " " : string.Empty)}"
                    + "Every test that fails with the same symptom in the same place is attached to this defect."
                    + FixAdvice(failure.RawMessage)
                    + $"\n\nSeverity rule: {SeverityRules.Describe(rated.Rule)} ({(rated.Custom ? "this application's own rule" : "built-in rule")})."
                    + $"\n\nTechnical detail (the engine's own message):\n{failure.RawMessage}", 8000),
                StepsToReproduce = Truncate(string.Join("\n", steps.Select((s, i) => $"{i + 1}. {s}")), 8000),
                ExpectedBehaviour = Truncate(testCase.ExpectedResults, 4000),
                // What happened, in a sentence; the engine's exact message is in the description.
                ActualBehaviour = Truncate(Reporting.PlainLanguage.Actual(action?.Action, failure.RawMessage), 4000),
                // A server crash is at least major whatever test reached it: the input that
                // found it is incidental, the failure is not.
                // An accessibility finding is as serious as the scanner says it is, not as the test
                // that found it was prioritised: text a little short of the contrast ratio is not
                // "Major" because the check that measured it was high priority.
                Severity = serverError is not null ? (DefectSeverity)Math.Min((int)rated.Severity, (int)DefectSeverity.Major)
                    : action?.Action == BrowserActionType.CheckAccessibility && Reporting.PlainLanguage.AccessibilityFindings(failure.RawMessage) is { Count: > 0 } a11y
                        ? Reporting.PlainLanguage.AccessibilitySeverity(a11y)
                    : rated.Severity,
                Status = DefectStatus.Proposed,
                Confidence = failure.CategoryConfidence,
                ProposedByAi = false,
                EvidenceRefsJson = JsonSerializer.Serialize(new { executionId = failure.TestExecutionId, failureId = failure.Id }),
                FirstSeenAt = now,
                CreatedAt = now
            };
            _db.Defects.Add(defect);
            await _audit.LogAsync(AuditAction.DefectCreated, nameof(Defect), defect.Id,
                $"Defect proposed from {testCase.Reference}: {defect.Title}", projectId: failure.ProjectId, ct: ct);
        }
        else if (sharedComponent is not null && action is not null)
        {
            // A component's problem is titled after the page it was first seen on until a second
            // page shows the same component failing the same rule. Then it is no page's problem,
            // and a title naming only the first page would hide the rest (the complaint about
            // BUG-01), so it is retitled for the component with the number of pages drawing it.
            var actionIds = await _db.Failures.Where(f => f.DefectId == defect.Id && f.TestActionId != null)
                .Select(f => f.TestActionId!.Value).ToListAsync(ct);
            var pages = await _db.TestActions.Where(a => actionIds.Contains(a.Id)).Select(a => a.Url).ToListAsync(ct);
            var keys = pages.Append(action.Url).Select(PageKey).Where(k => k is not null).Distinct().ToList();
            if (keys.Count > 1)
            {
                defect.Title = Truncate($"Across pages: {Regex.Replace(symptom, @"\s*\(\d+ elements?\)", string.Empty)}, in a component shared by {keys.Count} pages ({sharedComponent})", 300);
            }
        }

        // REG-013: a resolved defect whose failure comes back is open again. Resolving it said the
        // symptom was gone; a run showing it is the evidence that it is not, so the defect is
        // reopened with the run and build that brought it back, rather than counted silently.
        if (defect.Status == DefectStatus.Resolved)
        {
            var returnedIn = await _db.TestExecutions.Where(e => e.Id == failure.TestExecutionId)
                .Join(_db.TestRuns, e => e.TestRunId, r => r.Id, (e, r) => new { r.Name, r.ApplicationBuildRef }).FirstOrDefaultAsync(ct);
            var build = string.IsNullOrWhiteSpace(returnedIn?.ApplicationBuildRef) ? "a build that was not recorded" : $"build {returnedIn!.ApplicationBuildRef}";
            var reason = $"Reopened: the failure returned in {(returnedIn is null ? "a run" : $"run \"{returnedIn.Name}\"")} on {build}, in {testCase.Reference}.";
            defect.Status = DefectStatus.Open;
            defect.Description = Truncate($"{defect.Description}\n\n{now:yyyy-MM-dd}: {reason}", 8000);
            await _audit.LogAsync(AuditAction.DefectStatusChanged, nameof(Defect), defect.Id,
                $"Defect status changed from Resolved to Open. {reason}", projectId: defect.ProjectId, ct: ct);
        }

        failure.DefectId = defect.Id;
        defect.OccurrenceCount += 1;
        defect.LastSeenAt = now;
        await _db.SaveChangesAsync(ct);
        defect.AffectedTestCount = await _db.Failures.Where(f => f.DefectId == defect.Id).Select(f => f.TestCaseId).Distinct().CountAsync(ct);
        await _db.SaveChangesAsync(ct);
        return defect;
    }

    private const string ControlTechnique = "|happy-path";

    /// <summary>The test that establishes a form works at all: its complete valid submission.</summary>
    public static bool IsControl(TestCase testCase)
        => testCase.ApplicationFormId is not null
           && testCase.GenerationKey is { } key && key.EndsWith(ControlTechnique, StringComparison.Ordinal);

    /// <summary>
    /// Whether a form test's verdict rests on a valid submission working. Checks of what the
    /// form looks like (accessibility, visual, layout, timing, that it renders) are answered by
    /// reading the page and stand on their own; everything that submits, or compares against
    /// what a submission should do, does not.
    /// </summary>
    public static bool DependsOnControl(TestCase testCase)
        => testCase.ApplicationFormId is not null && !IsControl(testCase)
           && testCase.Category is not (TestCategory.Accessibility or TestCategory.Visual or TestCategory.Responsive
               or TestCategory.Performance or TestCategory.Usability or TestCategory.Smoke);

    /// <summary>The form's control test, when its latest attempt in this run did not pass.</summary>
    private async Task<TestCase?> ControlFailedAsync(TestCase testCase, Guid runId, CancellationToken ct)
    {
        var controls = await _db.TestCases
            .Where(tc => tc.ApplicationFormId == testCase.ApplicationFormId && tc.GenerationKey != null
                         && tc.GenerationKey.EndsWith(ControlTechnique))
            .ToListAsync(ct);
        foreach (var control in controls)
        {
            var latest = await _db.TestExecutions
                .Where(e => e.TestRunId == runId && e.TestCaseId == control.Id)
                .OrderByDescending(e => e.Attempt).FirstOrDefaultAsync(ct);
            if (latest?.Status is ExecutionStatus.Failed or ExecutionStatus.Error or ExecutionStatus.Blocked)
                return control;
        }
        return null;
    }

    private async Task HoldBackAsync(Failure failure, TestCase control, CancellationToken ct)
    {
        failure.Category = FailureCategory.TestDefect;
        failure.CategoryConfidence = 70;
        var analysis = await _db.FailureAnalyses.FirstOrDefaultAsync(a => a.FailureId == failure.Id, ct);
        if (analysis is not null)
        {
            analysis.Category = FailureCategory.TestDefect;
            analysis.Confidence = 70;
            analysis.IsLikelyApplicationDefect = false;
            analysis.Summary = "Could not be checked: this form's own valid submission failed in this run.";
            analysis.LikelyCause = $"{control.Reference} ({control.Name}) did not pass, so a valid submission is not known "
                + "to work here. What this test expected depends on that, so its failure says nothing reliable about the application.";
            analysis.SuggestedAction = $"Look at {control.Reference} first. If it is a real problem it is the bug; "
                + "if it is the test (wrong button, wrong data), correct it and run again.";
        }
    }

    /// <summary>The control failed after other tests on its form were already filed: take those
    /// back, and drop a proposed defect that has nothing left behind it.</summary>
    private async Task HoldBackDependentsAsync(TestCase control, Guid runId, CancellationToken ct)
    {
        if (await ControlFailedAsync(control, runId, ct) is null) return;
        var filed = await (from f in _db.Failures
                           join e in _db.TestExecutions on f.TestExecutionId equals e.Id
                           join tc in _db.TestCases on f.TestCaseId equals tc.Id
                           where e.TestRunId == runId && f.DefectId != null
                                 && tc.ApplicationFormId == control.ApplicationFormId && tc.Id != control.Id
                           select new { Failure = f, Test = tc }).ToListAsync(ct);
        var touched = new HashSet<Guid>();
        foreach (var item in filed.Where(x => DependsOnControl(x.Test)))
        {
            touched.Add(item.Failure.DefectId!.Value);
            item.Failure.DefectId = null;
            await HoldBackAsync(item.Failure, control, ct);
        }
        await _db.SaveChangesAsync(ct);
        foreach (var defectId in touched)
        {
            var defect = await _db.Defects.FirstOrDefaultAsync(d => d.Id == defectId, ct);
            if (defect is null) continue;
            var remaining = await _db.Failures.Where(f => f.DefectId == defectId).Select(f => f.TestCaseId).ToListAsync(ct);
            if (remaining.Count == 0 && defect.Status == DefectStatus.Proposed)
            {
                _db.Defects.Remove(defect);
            }
            else
            {
                defect.OccurrenceCount = remaining.Count;
                defect.AffectedTestCount = remaining.Distinct().Count();
            }
        }
        await _db.SaveChangesAsync(ct);
    }

    /// <summary>What makes two failures the same problem. The symptom and where it happened;
    /// never which test noticed.</summary>
    private static (string Signature, string Symptom) Signature(Failure failure, TestCase testCase, TestAction? action,
        Domain.Evidence.NetworkEvent? serverError)
    {
        var (signature, symptom, _) = SignatureAndComponent(failure, testCase, action, serverError);
        return (signature, symptom);
    }

    /// <summary>The signature and symptom, and the shared component an accessibility finding is
    /// keyed on when it is keyed on one.</summary>
    private static (string Signature, string Symptom, string? SharedComponent) SignatureAndComponent(Failure failure, TestCase testCase, TestAction? action,
        Domain.Evidence.NetworkEvent? serverError)
    {
        string key;
        string symptom;
        string? sharedComponent = null;
        var place = testCase.ApplicationFormId?.ToString("N") ?? testCase.ApplicationId?.ToString("N") ?? "project";

        if (serverError is not null)
        {
            var path = Uri.TryCreate(serverError.Url, UriKind.Absolute, out var uri) ? uri.AbsolutePath : serverError.Url;
            path = Regex.Replace(path, @"/\d+|/[0-9a-f]{8,}(-[0-9a-f]{4,})*", "/{id}");
            key = $"server|{serverError.Method}|{path}|{serverError.StatusCode}";
            symptom = $"{serverError.Method} {path} fails with HTTP {serverError.StatusCode}";
        }
        else if (action is not null && action.Action == BrowserActionType.AssertFormRejected && failure.RawMessage.Contains("accepted", StringComparison.OrdinalIgnoreCase))
        {
            var rule = RuleOf(testCase);
            key = $"accepts-invalid|{place}|{testCase.FieldKey}|{rule}";
            symptom = $"accepts an invalid {testCase.FieldKey ?? "submission"}{(rule is null ? string.Empty : $" ({rule})")}";
        }
        else if (action is not null && action.Action == BrowserActionType.CheckAccessibility)
        {
            var rules = Regex.Matches(failure.RawMessage, @"\b([a-z]+(?:-[a-z]+)+)\b").Select(m => m.Groups[1].Value).Distinct().OrderBy(r => r).Take(5);
            var ruleList = Regex.Matches(failure.RawMessage, @"([a-z]+(?:-[a-z]+)+) \((critical|serious|moderate|minor)\)").Select(m => m.Groups[1].Value).Distinct().ToList();
            var elements = Regex.Match(failure.RawMessage, @"and (\d+) other element").Success ? int.Parse(Regex.Match(failure.RawMessage, @"and (\d+) other element").Groups[1].Value) + 1 : (int?)null;
            // Keyed by the page the rules were broken on, not by which test looked. A page's
            // own test and a form's test on that page scan the same markup: keyed on the form,
            // IdentitySense's settings screen became two identical bugs; keyed on the
            // application, three different pages became one bug titled after the first.
            // Record ids are folded, so every verification detail page is one place.
            //
            // Except where the page breaks one rule and names a shared component as where it
            // starts. IdentitySense's tab bar was too faint on five pages, and keyed by page that
            // was five Minor bugs with one fix between them. A component is told apart by its
            // classes and role, never its position, so the same tab bar is one place however
            // many pages draw it, and a page whose problem starts somewhere else stays its own.
            sharedComponent = ruleList.Count == 1 ? SharedComponent(failure.RawMessage) : null;
            key = sharedComponent is null
                ? $"a11y|{testCase.ApplicationId?.ToString("N") ?? "project"}|{PageKey(action.Url) ?? place}|{string.Join(',', rules)}"
                : $"a11y-component|{testCase.ApplicationId?.ToString("N") ?? "project"}|{sharedComponent}|{ruleList[0]}";
            var findings = Reporting.PlainLanguage.AccessibilityFindings(failure.RawMessage);
            symptom = findings.Count > 0 ? Reporting.PlainLanguage.AccessibilityTitle(findings)
                : ruleList.Count == 0 ? "has accessibility problems"
                : $"breaks the accessibility rule{(ruleList.Count > 1 ? "s" : string.Empty)} {string.Join(", ", ruleList)}{(elements is null ? string.Empty : $" on {elements} element{(elements == 1 ? string.Empty : "s")}")}";
        }
        else if (action is not null)
        {
            var normalised = Regex.Replace(failure.RawMessage.ToLowerInvariant(), @"""[^""]*""|\d+", "#");

            // A form that refuses the valid submission refuses it whatever field a test was
            // varying, so the field is not part of what makes this defect distinct. Keyed on
            // the field, one credit-note form that the signed-in identity may not use
            // produced twelve defects with one cause between them — the note's length, the
            // amount's maximum, the keyboard route, the back button, each filed separately.
            // The normalised message stays in the key, so two different refusals on one form
            // are still two defects.
            var fieldMatters = action.Action != BrowserActionType.AssertFormAccepted;
            // A page-level test has no form, and keyed on the application two pages failing in the
            // same words became one bug titled after the first: a twelve-page lab's review screen,
            // scrolling sideways by 526px, was filed inside "Page /loan: overflows a small screen",
            // whose text describes the loan page's 52px. Fixing what that bug says leaves the review
            // page broken. Such a test is keyed by the page it failed on, the step included where a
            // journey's steps share an address — unless the message names a part of the site every
            // page draws (its navigation, header or footer), which is one fix however many pages
            // show it.
            var where = testCase.ApplicationFormId is not null ? place
                : SiteWidePart(failure.RawMessage) is { } part ? $"{place}|part:{part}"
                : $"{place}|{JourneyPageKey(action.Url) ?? "?"}";
            key = $"{action.Action}|{where}|{(fieldMatters ? testCase.FieldKey : null)}|{normalised[..Math.Min(normalised.Length, 200)]}";
            symptom = action.Action switch
            {
                BrowserActionType.AssertErrorAssociated => $"does not tie the error to {testCase.FieldKey}",
                BrowserActionType.AssertRequests => failure.RawMessage.Contains("at most", StringComparison.Ordinal)
                    ? "sends a submission more than once"
                    : failure.RawMessage.Contains("new reference", StringComparison.Ordinal) ? "creates a second record when the same submission is sent again"
                    : failure.RawMessage.Contains("within", StringComparison.Ordinal) ? "responds more slowly than its budget" : "sends the wrong requests",
                BrowserActionType.AssertBusinessRule => BusinessRuleSymptom(failure.RawMessage),
                BrowserActionType.AssertFormRejected when failure.RawMessage.Contains("nothing told", StringComparison.Ordinal)
                    => "refuses a wrong value without telling the user what is wrong",
                BrowserActionType.AssertNoMarkupInjection => $"writes input from {testCase.FieldKey} back into the page as markup",
                BrowserActionType.AssertNoHorizontalScroll => "overflows a small screen",
                BrowserActionType.AssertNotColourOnly => "says what a row is with colour and nothing else",
                BrowserActionType.AssertTotalsAddUp => "shows a total that is not the sum of its lines",
                BrowserActionType.AssertNoBrokenValues => "prints a value the program failed to produce",
                BrowserActionType.AssertResourcesLoad => "answers with an error status or is missing one of its own files",
                BrowserActionType.AssertLayoutSound => "has a control or text that cannot be used or read as drawn",
                BrowserActionType.AssertLoadingEnds => "keeps showing a loading indicator that never ends",
                BrowserActionType.AssertNoPreTickedConsent => "ticks a marketing-consent box for the user",
                BrowserActionType.AssertInputKeyboards => "brings up the wrong keyboard on a phone for a field",
                BrowserActionType.AssertMotionCanStop => "shows moving content nobody can pause",
                BrowserActionType.AssertNoTrackingWithoutConsent => "tracks visitors or sends personal data elsewhere before consent",
                BrowserActionType.AssertColumnsSort => "has a column that does not sort when asked",
                BrowserActionType.AssertPagerMoves => "pages through its list wrongly",
                BrowserActionType.AssertWebVitals => "loads slowly, shifts or answers input slowly (Core Web Vitals)",
                BrowserActionType.AssertSurvivesThirdPartyFailure => "loses its own content when another site it uses is down",
                BrowserActionType.AssertLayoutAcrossWidths => "breaks its layout at a common screen width",
                BrowserActionType.AssertCurrencyMinorUnits => "shows an amount with the wrong decimals for its currency",
                BrowserActionType.AssertFigureNotTruncated => "cuts off an amount's extra decimal instead of refusing it",
                BrowserActionType.AssertFiltersNarrow => "keeps rows a filter excludes",
                BrowserActionType.AssertExportMatchesTable => "exports a file that does not hold what the screen shows",
                BrowserActionType.AssertWorkflow => "lets a record move in a way its workflow does not allow",
                BrowserActionType.AssertMeaningfulAlternatives => "gives an image or icon a text alternative that says nothing, such as a file name",
                BrowserActionType.AssertStructureCoded => "draws headings or lists that are not coded as headings or lists",
                BrowserActionType.AssertFocusOrderFollowsLayout => "moves keyboard focus in an order that does not follow the layout",
                BrowserActionType.AssertConsentHonoured => "keeps tracking after consent is refused or withdrawn",
                BrowserActionType.AssertTimeSurvivesTimeZones => "shows a saved date or time wrongly in another time zone",
                BrowserActionType.AssertCreatedRecordDeletes => "deletes a record without asking or offering undo, or keeps showing it after deleting it",
                BrowserActionType.AssertPermissionsHandled => "breaks when location, camera or notifications are refused",
                BrowserActionType.AssertUsableOnSlowNetwork => "breaks on a slow mobile connection",
                BrowserActionType.AssertFieldsInView => "has a form field that runs off the screen, is cut off or is covered",
                BrowserActionType.AssertTextExpands => "cuts off its labels when the text is longer, as in German or Finnish",
                BrowserActionType.AssertDataStatesDesigned => "does not tell the user when its data fails to load or is still loading",
                BrowserActionType.AssertFieldsHaveVisibleLabels => "has a field with no visible label beside or above it",
                BrowserActionType.AssertLayoutWithDataExtremes => "breaks its layout when its data is empty or very long",
                BrowserActionType.AssertTestRecordsOnce => "lists one submission as more than one record, or a record whose page is gone",
                BrowserActionType.AssertFeatureFallbacks => "throws a script error in a browser that lacks a feature it uses",
                BrowserActionType.AssertPagerReachesEnd => "pages to the end of its list wrongly: an empty last page, rows never reached, or a row on two pages",
                BrowserActionType.AssertNoDeadClicks => "has something drawn as clickable that does nothing when pressed",
                BrowserActionType.AssertAutofillAccepted => "loses autofilled values, or keeps its submit disabled, when a password manager fills a form",
                BrowserActionType.AssertNoRepeatedRequests => "asks the server for the same data more than once while it loads",
                BrowserActionType.AssertTimeLimitExtendable => "ends a session with no warning, or with no working way to extend it",
                BrowserActionType.AssertChartsReadable => "a chart has no name, no legend for several series, or draws nothing silently",
                BrowserActionType.AssertSpellingConsistent => "a word is spelled differently from elsewhere in the application",
                BrowserActionType.AssertRepeatedItemsAligned => "repeated items do not line up",
                BrowserActionType.AssertLowEndLoad => "the page loads too slowly on a slow phone",
                BrowserActionType.AssertSeededWalk => "a seeded walk over visible links meets a script or server error",
                BrowserActionType.AssertBrowserFeatures => "a download, new window or copy button does not work",
                BrowserActionType.AssertDisabledLooksDisabled => "a disabled control looks enabled",
                BrowserActionType.AssertConsistentAcrossPages => "help, button order or shared components differ between pages",
                BrowserActionType.AssertTablesReadable => "a table has an unnamed column, misaligned numbers or spilling cells",
                BrowserActionType.AssertWideContentScrolls => "wide content makes a phone page scroll sideways",
                BrowserActionType.AssertMediaControls => "a video or audio cannot be controlled or has no captions",
                BrowserActionType.AssertFocusNotHidden => "a focused control is hidden under a fixed or sticky bar",
                BrowserActionType.AssertMatchesProduction => "the environment's response settings differ from production",
                BrowserActionType.AssertScriptsMinified => "the application's own scripts are readable or their source maps are served",
                BrowserActionType.AssertUnits => "a quantity is shown in the other system of units",
                BrowserActionType.AssertReadingLevel => "instructions read above the agreed grade",
                BrowserActionType.AssertServicesAnswer => "a third-party service does not answer as stated",
                BrowserActionType.AssertCookiesListed => "a cookie the cookie policy does not list is set",
                BrowserActionType.AssertFieldDefault => "a field opens with a value other than the stated default",
                BrowserActionType.AssertLogoUndistorted => "the logo is stretched or enlarged past its pixels",
                BrowserActionType.AssertStyleGuide => "a font or colour outside the style guide is used",
                BrowserActionType.AssertGlossary => "a name the glossary rules out is shown",
                BrowserActionType.AssertReachableWithin => "a screen cannot be reached within the stated number of clicks",
                BrowserActionType.AssertPageBudget => "a page is over the stated weight, request or unused-script budget",
                BrowserActionType.AssertVersionShown => "the application does not show the build meant to be deployed",
                BrowserActionType.AssertSocketReconnects => "after its live connection was closed by the server the page did not reconnect, fetch, or tell the person",
                BrowserActionType.AssertResponseTimeWithin => "a read the owner gave a time limit answered slower than that limit at the 95th percentile",
                BrowserActionType.AssertBackAfterSignOut => "the browser's Back button showed a private page again after signing out",
                BrowserActionType.AssertDeleteRestores => "a deleted record did not come back whole when restored",
                BrowserActionType.AssertDuplicateMakesCopy => "duplicating a record did not copy everything, or changed the original",
                BrowserActionType.AssertUploadRetryWorks => "an upload cut off midway was not reported, or could not be sent again",
                BrowserActionType.AssertPhotoShownUpright => "a photo taken on its side was shown on its side",
                BrowserActionType.AssertUploadReadBack => "an uploaded file came back under another name or with different content",
                BrowserActionType.AssertNameShownElsewhere => "a name saved on one screen was not the one another screen showed afterwards",
                BrowserActionType.AssertHistoryRecorded => "the record's history did not show what changed, when or by whom",
                BrowserActionType.AssertToastBehaves => "the message shown after saving vanished too quickly to read or covered controls of the page",
                BrowserActionType.AssertSavedFieldState => "a box ticked or a value typed with spaces was not kept as sent when the record was read back",
                BrowserActionType.AssertWizardTabsSeparate => "mixes the answers of the same wizard open in two tabs",
                BrowserActionType.AssertDraftRestored => "loses a draft it saved while typing",
                BrowserActionType.AssertPastedMarkupClean => "keeps pasted markup as markup",
                BrowserActionType.AssertHugePasteResponsive => "freezes on a very long paste",
                BrowserActionType.AssertOtherScriptsKept => "alters text typed in another script",
                BrowserActionType.AssertCellsHoldText => "draws a cell's text over the next",
                BrowserActionType.AssertListStateKept => "forgets its filter or sort after a record is opened",
                BrowserActionType.AssertPageSizeHolds => "breaks when the page size is changed",
                BrowserActionType.AssertSearchIgnoresAccents => "does not find a word typed without its accents",
                BrowserActionType.AssertFilterClears => "does not bring every row back when its filter is cleared",
                BrowserActionType.AssertBreadcrumbsLead => "has a breadcrumb that does not lead to each level",
                BrowserActionType.AssertLanguageSwitchKeepsValues => "loses what was typed when the language is switched",
                BrowserActionType.AssertJourneyResumesElsewhere => "cannot be continued on another device",
                BrowserActionType.AssertReopensSafely => "is not in a safe state when reopened after the browser closed",
                BrowserActionType.AssertSurvivesBeingHidden => "loses a form when the page is hidden and shown",
                BrowserActionType.AssertCancelDiscards => "keeps what was typed after Cancel",
                BrowserActionType.AssertCorrectionKeepsValues => "clears other fields when refusing one",
                BrowserActionType.AssertRequiredErrorsTogether => "reports required fields one at a time",
                BrowserActionType.AssertPrimaryActionVisible => "puts its main action below the first screen",
                BrowserActionType.AssertDialogsCloseAndBlock => "has a dialog that does not close or block the page",
                BrowserActionType.AssertReorderWorks => "does not reorder or keep the order when dragged",
                BrowserActionType.AssertDatePickerAgrees => "fills a different date from the one picked",
                BrowserActionType.AssertMultiValueControls => "mishandles several values or a search with no match",
                BrowserActionType.AssertOptionListsClean => "offers a choice twice or a blank choice",
                BrowserActionType.AssertSelectAllFollows => "has a select-all box that does not follow its rows",
                BrowserActionType.AssertRadioGroupsExclusive => "lets a radio group hold more than one answer",
                BrowserActionType.AssertWorksOffline => "does not open offline though it is installable",
                BrowserActionType.AssertNotIndexable => "lets search engines index a non-production environment",
                BrowserActionType.AssertHealthAddressHealthy => "reports itself unhealthy at its health address",
                BrowserActionType.AssertMissingAddressHandled => "handles an address that does not exist badly",
                BrowserActionType.AssertScrollsSmoothly => "stalls while scrolling",
                BrowserActionType.AssertNoMemoryGrowth => "keeps memory each time a dialog is opened and closed",
                BrowserActionType.AssertUnsupportedLanguageHandled => "fails for a language it does not offer",
                BrowserActionType.AssertWorksWithContentBlocker => "breaks when a content blocker refuses advertising or analytics",
                BrowserActionType.AssertHoldsAtPixelRatios => "breaks its layout at another pixel ratio or zoom",
                BrowserActionType.AssertSafeAreaRespected => "draws fixed bars under a phone's notch or home bar",
                BrowserActionType.AssertBreakpointsHold => "breaks its layout next to a breakpoint its stylesheets declare",
                BrowserActionType.AssertTextCompressed => "sends text uncompressed",
                BrowserActionType.AssertStaticFilesCached => "serves static files the browser can neither keep nor revalidate",
                BrowserActionType.AssertWorksWithoutScript => "is blank with JavaScript turned off",
                BrowserActionType.AssertLeadsSomewhere => "leaves the user with no way onward",
                BrowserActionType.AssertSpecificControlNames => "names controls only Click here, Submit or OK",
                BrowserActionType.AssertOwnTitle => "has no title of its own, or no site icon",
                BrowserActionType.AssertImagesSound => "shows a broken or stretched image",
                BrowserActionType.AssertOneFormatPerKind => "writes dates or amounts in more than one format on one page",
                BrowserActionType.AssertDarkModeReadable => "loses colour contrast in dark mode",
                BrowserActionType.AssertTargetSize => "has controls too small and too close together to press",
                BrowserActionType.AssertSkipLinkWorks => "has a skip link that does not move focus past the navigation",
                BrowserActionType.AssertTextSpacingHolds => "cuts text off when a reader increases text spacing",
                BrowserActionType.AssertPersonalAutocomplete => "leaves fields about the user without an autocomplete purpose",
                BrowserActionType.AssertLayoutAcrossBrowsers => "lays a screen out differently from the reference browser by more than the stated tolerance",
                BrowserActionType.AssertChangeBehaves => "does not do what the change request expects with valid data",
                BrowserActionType.AssertDataRequestHonoured => "does not honour a request to correct or erase data everywhere the data is shown",
                BrowserActionType.AssertNoPersonalDataLeaks => "sends personal data a person typed to analytics, a tag manager or an error reporter",
                BrowserActionType.AssertExploratoryWalk => "breaks a rule every screen must keep during an exploratory walk: a server error, a script error, a broken layout or a lost session",
                BrowserActionType.AssertLifecycle => "does not let a record move through the states its owner states, or does not show the state it reached",
                BrowserActionType.AssertRawTotal => "shows a total that the records behind it do not add up to",
                BrowserActionType.AssertDateBoundaryCounted => "counts a record on a period's boundary in the wrong period, twice, or not at all",
                BrowserActionType.AssertJourneyEffect => "does not apply a journey's stated effect to another screen, or leaves part of a refused submission behind",
                BrowserActionType.AssertImportHandlesFiles => "mishandles an import file: a valid row missing, a duplicate imported twice, a bad row accepted or not named, or a crash",
                BrowserActionType.AssertRecordKept => "lets a record made on an earlier build stop opening, showing its values or saving an edit",
                BrowserActionType.AssertCreatedRecordFollows => "does not show a record it saved on every screen that should show it",
                BrowserActionType.AssertNotification => "sends no email, a duplicate, or one missing what it must say, for an action",
                BrowserActionType.AssertRoleChangeApplies => "lets a session made before a role change keep the right that was taken away",
                BrowserActionType.AssertAccountCloses => "lets a closed account sign in again, or keeps its open session working",
                BrowserActionType.AssertDependentsFollow => "leaves a screen that depends on a record showing its old state after the record changes",
                BrowserActionType.AssertParentDelete => "deletes a record others depend on against the stated rule, or leaves its dependents pointing at nothing",
                BrowserActionType.AssertBulkAction => "changes rows that were not selected, or leaves selected rows unchanged without saying why, when a bulk action runs",
                BrowserActionType.AssertSaveAfterDelete => "crashes, brings a deleted record back, or loses the change without a word when a record deleted elsewhere is saved",
                BrowserActionType.AssertRecordedFigures => "lists different figures from the ones recorded before, or an earlier record no longer opens",
                BrowserActionType.AssertErrorExplains => "shows an error that does not say what is wrong or how to fix it",
                BrowserActionType.AssertDisclosuresWork => "has a menu, tab, accordion, tooltip or carousel that does not open, show its content or close",
                BrowserActionType.AssertCustomControlsOperable => "draws a control of its own that the keyboard cannot operate or that does not say what state it is in",
                BrowserActionType.AssertStatusAnnounced => "shows a message after a submission that no screen reader announces",
                BrowserActionType.AssertDialogFocus => "leaves keyboard focus outside a dialog it opens, or loses it when the dialog closes",
                BrowserActionType.AssertNoKeyboardTrap => "holds keyboard focus in a circle so the rest of the page cannot be reached",
                BrowserActionType.AssertFocusVisible => "hides where the keyboard is: focus is not drawn, or is under something fixed to the screen",
                BrowserActionType.AssertControlBoundaries => "draws a field whose edge cannot be told from the page around it",
                BrowserActionType.AssertTextResizes => "loses content or controls when its text is made twice as large",
                BrowserActionType.AssertRepeatableGroup => "mishandles a list of items at its limits: none, the most the form allows, or one more",
                BrowserActionType.AssertEditTouchesOnlyItsField => "changes another field when one field is edited",
                BrowserActionType.AssertHoverContentReachableByTouch => "has a hover menu a touch screen cannot reach",
                BrowserActionType.AssertWorksInEveryLocale => "breaks in another language or time zone",
                BrowserActionType.AssertAccess => "does not give this account the access its owner stated",
                BrowserActionType.AssertSearchFinds => "search does not find a record it should",
                BrowserActionType.AssertConcurrentEdit => "handles the same record saved from two tabs other than its owner states",
                BrowserActionType.AssertGesture => "does not respond to a touch gesture as its owner states",
                BrowserActionType.AssertDisplayedCountMatches => "states a count that does not match the rows it shows",
                BrowserActionType.AssertPercentageLineConsistent => "shows a percentage line that does not derive from any figure above it",
                BrowserActionType.AssertHiddenMeansForbidden => "hides a control from this identity without refusing the request behind it",
                BrowserActionType.AssertStateForbidsAction => "allows an action its current state should forbid",
                BrowserActionType.AssertSavedValuesReadBack => "does not show what was saved when the record it moved to is opened again",
                BrowserActionType.AssertStepCarriesAnswers => "drops an answer between the steps of its wizard",
                BrowserActionType.AssertServerEnforces => failure.RawMessage.Contains("its own defect", StringComparison.Ordinal)
                    ? "fails on a value its own form refuses, instead of rejecting it"
                    : "enforces a rule in the browser only, so the endpoint accepts what the form refuses",
                BrowserActionType.AssertPresent when (testCase.Technique ?? string.Empty).Contains("csrf", StringComparison.OrdinalIgnoreCase)
                    || testCase.Name.Contains("forgery", StringComparison.OrdinalIgnoreCase)
                    => "has no anti-forgery token, so another website could submit it on a signed-in user's behalf",
                BrowserActionType.AssertPresent => "is missing something the page should show",
                BrowserActionType.AssertValue => $"loses the value of {testCase.FieldKey ?? "a field"}",
                BrowserActionType.AssertNoServerError => "shows an error",
                BrowserActionType.AssertLoadTimeUnder => "loads more slowly than its budget",
                BrowserActionType.AssertFormAccepted => RefusedForPermission(failure.RawMessage)
                    ? "refuses every submission from this identity, and says so: the form is shown to an "
                      + "account the application will not accept it from, so nothing about its rules could be tested"
                    : "refuses a valid submission",
                _ => FirstSentence(failure.RawMessage)
            };
        }
        else
        {
            key = $"message|{place}|{Regex.Replace(failure.RawMessage.ToLowerInvariant(), @"\d+", "#")}";
            symptom = FirstSentence(failure.RawMessage);
        }
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(key))).ToLowerInvariant();
        return (hash, symptom, sharedComponent);
    }

    /// <summary>
    /// Whether the application said the identity may not do this, rather than that the
    /// values were wrong.
    ///
    /// The difference matters because the conclusions are opposite. "Refuses a valid
    /// submission" is a defect in the form's validation; "you do not have permission to
    /// raise credit notes" is the application working correctly and QA NXT being signed in
    /// as the wrong account, which makes every rule on that form untested rather than
    /// broken. One freight form produced twelve defects titled the wrong thing because the
    /// distinction was not drawn.
    ///
    /// Matched on a deliberately narrow vocabulary. "Not allowed" is left out: an
    /// application that says a date is not allowed is talking about the value.
    /// </summary>
    /// <summary>
    /// "breaks the rule: A payment amount below a penny is refused (it was accepted)". The rule's
    /// own sentence is what the owner wrote and recognises; how it broke is a short clause after it.
    /// </summary>
    public static string BusinessRuleSymptom(string raw)
    {
        var rule = Reporting.PlainLanguage.RuleStatement(raw);
        var how = raw.Contains("must stay unchanged", StringComparison.Ordinal) ? " (a refused submission still changed data)"
            : raw.Contains("accepted where the rule says it must be refused", StringComparison.Ordinal) ? " (the server accepted what it must refuse)"
            : raw.Contains("refused where the rule says it must be accepted", StringComparison.Ordinal) ? " (the server refused what it must accept)"
            : raw.Contains("does not hold", StringComparison.Ordinal) ? " (the figures shown do not match)"
            : string.Empty;
        return $"breaks the business rule \"{rule}\"{how}";
    }

    private static bool RefusedForPermission(string message)
    {
        var text = message.ToLowerInvariant();
        return text.Contains("permission", StringComparison.Ordinal)
            || text.Contains("not authorised", StringComparison.Ordinal)
            || text.Contains("not authorized", StringComparison.Ordinal)
            || text.Contains("unauthorised", StringComparison.Ordinal)
            || text.Contains("unauthorized", StringComparison.Ordinal)
            || text.Contains("forbidden", StringComparison.Ordinal)
            || text.Contains("access denied", StringComparison.Ordinal);
    }

    private static string? RuleOf(TestCase testCase)
    {
        if (testCase.Technique is null) return null;
        return testCase.Category switch
        {
            // Every value under a minimum is the same defect when the minimum is not enforced;
            // min-1, zero and a negative value are three tests of one rule.
            TestCategory.Boundary => testCase.Technique is "min-1" or "zero" or "negative" or "minlength-1" ? "below its minimum"
                : testCase.Technique is "max+1" or "very-large" or "maxlength+1" ? "above its maximum" : testCase.Technique,
            TestCategory.CrossField => "a cross-field rule",
            TestCategory.Dynamic => "a conditional requirement",
            TestCategory.Negative => testCase.Technique == "whitespace-only" ? "whitespace only" : "missing",
            _ => testCase.Technique
        };
    }

    private static string FirstSentence(string message)
    {
        var end = message.IndexOfAny(new[] { '.', '\n' });
        var sentence = end > 0 ? message[..end] : message;
        return sentence.Length > 160 ? sentence[..160] : sentence;
    }

    /// <summary>How to fix each accessibility rule broken, as lines for the description.</summary>
    private static string FixAdvice(string raw)
    {
        var findings = Reporting.PlainLanguage.AccessibilityFindings(raw);
        return findings.Count == 0 ? string.Empty
            : "\n\nHow to fix:\n" + string.Join("\n", findings.Select(f => $"- {char.ToUpperInvariant(f.Plain[0])}{f.Plain[1..]}: {f.Fix}"));
    }

    private static string? PagePath(string? url) => Uri.TryCreate(url, UriKind.Absolute, out var uri) ? $"Page {uri.AbsolutePath}" : null;

    /// <summary>
    /// The shared component an accessibility finding names first, written so that the same
    /// component reads the same on every page, or null when it names nothing shared.
    ///
    /// The scanner reports "at .py-1\.5.hover\:text-foreground[role="tab"]:nth-child(2) and 3 other
    /// elements" on one page and ".hover\:text-foreground.py-1\.5[role="tab"]:nth-child(1)" on
    /// another: the same tab, in a different position, its classes in a different order. The last
    /// part of the path is kept, positions are dropped and its classes and attributes sorted. A
    /// bare tag or an id is not a shared component, so it yields null and the page stays the key.
    /// </summary>
    public static string? SharedComponent(string message)
    {
        var at = Regex.Match(message, @"\(\w+\) [^;]*? at (.+?)(?: and \d+ other elements?)?(?: — |;|$)");
        if (!at.Success) return null;
        var last = Regex.Split(at.Groups[1].Value.Trim(), @"\s*>\s*|\s+(?![^\[]*\])").LastOrDefault(p => p.Length > 0);
        if (last is null) return null;
        var withoutPosition = Regex.Replace(last, @":(nth-child|nth-of-type|first-child|last-child)(\([^)]*\))?", string.Empty);
        var parts = Regex.Matches(withoutPosition, @"\.(?:\\.|[^.\[#:])+|\[[^\]]+\]").Select(m => m.Value).ToList();
        if (parts.Count == 0 || withoutPosition.Contains('#')) return null;
        var tag = Regex.Match(withoutPosition, @"^[a-z][a-z0-9-]*").Value;
        return tag + string.Join(string.Empty, parts.OrderBy(p => p, StringComparer.Ordinal));
    }

    /// <summary>The page an address is, and which step of it where the address names one:
    /// <c>/loan?step=12</c> and <c>/loan?step=1</c> are different screens.</summary>
    internal static string? JourneyPageKey(string? url)
    {
        if (PageKey(url) is not { } page) return null;
        var query = new Uri(url!).Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries)
            .Select(pair => pair.Split('=', 2))
            .Where(pair => Forms.WizardChain.NamesAStep(pair[0]))
            .Select(pair => $"{pair[0].ToLowerInvariant()}={(pair.Length > 1 ? pair[1] : string.Empty)}")
            .OrderBy(pair => pair, StringComparer.Ordinal);
        var step = string.Join('&', query);
        return step.Length == 0 ? page : $"{page}?{step}";
    }

    /// <summary>The site-wide part a failure names as where it happens — navigation, header or
    /// footer — or null when it names a part of one page.</summary>
    internal static string? SiteWidePart(string message)
    {
        var named = Regex.Match(message, @"\b(?:element reaching furthest is|at) ((?:nav|header|footer)\b[^\s,;]*)", RegexOptions.IgnoreCase);
        return named.Success ? named.Groups[1].Value.ToLowerInvariant() : null;
    }

    /// <summary>The page an address is, with record ids folded so every instance of one screen
    /// is one place.</summary>
    internal static string? PageKey(string? url)
        => Uri.TryCreate(url, UriKind.Absolute, out var uri)
            ? Regex.Replace(uri.AbsolutePath.TrimEnd('/').ToLowerInvariant(), @"/\d+|/[0-9a-f]{8,}(-[0-9a-f]{4,})*", "/{id}") is { Length: > 0 } p ? p : "/"
            : null;

    private static bool ElementCheck(BrowserActionType action) => action is BrowserActionType.AssertVisible or BrowserActionType.AssertHidden
        or BrowserActionType.AssertValue or BrowserActionType.AssertFocused or BrowserActionType.AssertErrorAssociated
        or BrowserActionType.AssertFieldInvalid or BrowserActionType.AssertFieldValid or BrowserActionType.AssertText or BrowserActionType.AssertEnabled;

    private static bool SamePage(string? actual, string? expected)
    {
        if (actual is null || expected is null) return true;
        if (!Uri.TryCreate(actual, UriKind.Absolute, out var a) || !Uri.TryCreate(expected, UriKind.Absolute, out var e)) return true;
        return string.Equals(a.Host, e.Host, StringComparison.OrdinalIgnoreCase)
            && string.Equals(a.AbsolutePath.TrimEnd('/'), e.AbsolutePath.TrimEnd('/'), StringComparison.OrdinalIgnoreCase);
    }


    public async Task<IReadOnlyList<DefectSummary>> ListAsync(Guid projectId, Guid? applicationId, DefectStatus? status, CancellationToken ct = default)
    {
        var query = _db.Defects.Where(d => d.ProjectId == projectId);
        if (applicationId is not null) query = query.Where(d => d.ApplicationId == applicationId);
        if (status is not null) query = query.Where(d => d.Status == status);
        var defects = await query.OrderBy(d => d.Severity).ThenByDescending(d => d.AffectedTestCount).ThenBy(d => d.CreatedAt).ToListAsync(ct);
        var ordered = await _db.Defects.Where(d => d.ProjectId == projectId).OrderBy(d => d.CreatedAt).Select(d => d.Id).ToListAsync(ct);
        var fromTests = await TestTypesAsync(defects, ct);
        return defects.Select(d => Summary(d, ordered.IndexOf(d.Id) + 1, fromTests)).ToList();
    }

    /// <summary>The testing type of the test behind each defect that has no category of its own.</summary>
    private async Task<IReadOnlyDictionary<Guid, Testing.TestingType>> TestTypesAsync(IReadOnlyCollection<Defect> defects, CancellationToken ct)
    {
        var ids = defects.Where(d => d.Category is null && d.TestCaseId is not null).Select(d => d.TestCaseId!.Value).Distinct().ToList();
        if (ids.Count == 0) return new Dictionary<Guid, Testing.TestingType>();
        var tests = await _db.TestCases.Where(tc => ids.Contains(tc.Id))
            .Select(tc => new { tc.Id, tc.Category, tc.Kind, tc.Source, tc.Tags }).ToListAsync(ct);
        return tests.Select(tc => (tc.Id, Type: Testing.TestingTypes.ForTestCase(tc.Category, tc.Kind, tc.Source, tc.Tags)))
            .Where(t => t.Type is not null).ToDictionary(t => t.Id, t => t.Type!);
    }

    private static DefectSummary Summary(Defect d, int number, IReadOnlyDictionary<Guid, Testing.TestingType>? fromTests = null) => new(
        d.Id, $"DEF-{number:0000}", d.Title, d.Severity, d.Status, d.Category is null ? null : Forms.TestingProfile.CategoryKey(d.Category.Value),
        d.AffectedTestCount, d.OccurrenceCount, d.FirstSeenAt, d.LastSeenAt, d.ApplicationFormId, d.RegressionTestCaseId, d.ProposedByAi,
        d.ExternalKey, d.ExternalUrl,
        Testing.TestingTypes.For(d.Category)
            ?? (d.TestCaseId is { } testId && fromTests is not null && fromTests.TryGetValue(testId, out var type) ? type : null));

    public async Task<Result<DefectDetail>> GetAsync(Guid id, CancellationToken ct = default)
    {
        var defect = await _db.Defects.FirstOrDefaultAsync(d => d.Id == id, ct);
        if (defect is null) return Error.NotFound("The defect");
        var number = await _db.Defects.CountAsync(d => d.ProjectId == defect.ProjectId && d.CreatedAt <= defect.CreatedAt, ct);
        var affected = await (from f in _db.Failures
                              join tc in _db.TestCases on f.TestCaseId equals tc.Id
                              where f.DefectId == id
                              orderby f.CreatedAt
                              select new AffectedTest(tc.Id, tc.Reference, tc.Name, f.Id, f.TestExecutionId, f.CreatedAt)).ToListAsync(ct);
        var retest = await RetestAsync(defect, ct);
        return Result<DefectDetail>.Success(new DefectDetail(Summary(defect, number, await TestTypesAsync(new[] { defect }, ct)), defect.Description, defect.StepsToReproduce,
            defect.ExpectedBehaviour, defect.ActualBehaviour, defect.Signature, affected, retest.Explanation));
    }

    public const string RetestOrigin = "defect-retest";
    public static string RetestKey(Guid defectId) => $"{RetestOrigin}|{defectId:N}";

    /// <summary>
    /// SAN-004: a defect is resolved when the steps that showed it have been repeated and it no
    /// longer occurs, not when somebody says it is fixed.
    /// </summary>
    /// <remarks>
    /// A defect with a regression test may be resolved only once that test's latest run passed.
    /// A defect a person reported is retested by a person, through the retest task made with it.
    /// A defect found by a test that has no regression test yet must get one first, because the
    /// test that found it may since have been regenerated. Anything else has nothing to replay,
    /// and says "Needs review" rather than letting the status move on a word.
    /// </remarks>
    public static (bool MayResolve, string Explanation) RetestVerdict(
        string? regressionReference, ExecutionStatus? regressionLatest, DateTimeOffset? regressionAt,
        HumanTaskStatus? retestTask, bool foundByTest)
    {
        if (regressionReference is not null)
        {
            return regressionLatest switch
            {
                ExecutionStatus.Passed or ExecutionStatus.Healed =>
                    (true, $"Its regression test {regressionReference} passed on {regressionAt:yyyy-MM-dd HH:mm} UTC, so the defect no longer occurs."),
                null => (false, $"Its regression test {regressionReference} has not run yet. Run it; the defect can be resolved once it passes."),
                var status => (false, $"Its regression test {regressionReference} last finished {status.ToString().ToLowerInvariant()}, so the defect still occurs or has not been shown gone.")
            };
        }
        if (retestTask is { } task)
        {
            return task == HumanTaskStatus.Passed
                ? (true, "A person repeated its steps and saw the expected result.")
                : (false, task == HumanTaskStatus.Pending
                    ? "Its retest is waiting for a person to repeat the steps."
                    : $"Its retest was recorded as {task.ToString().ToLowerInvariant()}, so the defect has not been shown gone.");
        }
        return foundByTest
            ? (false, "Make its regression test and run it. The defect can be resolved once that test passes.")
            : (false, "Needs review: there are no steps or test to repeat, so nothing can show the defect is gone.");
    }

    private async Task<(bool MayResolve, string Explanation)> RetestAsync(Defect defect, CancellationToken ct)
    {
        string? reference = null;
        ExecutionStatus? latest = null;
        DateTimeOffset? at = null;
        if (defect.RegressionTestCaseId is { } regressionId)
        {
            reference = await _db.TestCases.Where(tc => tc.Id == regressionId).Select(tc => tc.Reference).FirstOrDefaultAsync(ct);
            var last = await _db.TestExecutions.Where(e => e.TestCaseId == regressionId && e.CompletedAt != null)
                .OrderByDescending(e => e.CompletedAt).Select(e => new { e.Status, e.CompletedAt }).FirstOrDefaultAsync(ct);
            latest = last?.Status;
            at = last?.CompletedAt;
        }
        var key = RetestKey(defect.Id);
        var task = await _db.HumanVerificationTasks.Where(t => t.ProjectId == defect.ProjectId && t.GenerationKey == key)
            .Select(t => (HumanTaskStatus?)t.Status).FirstOrDefaultAsync(ct);
        return RetestVerdict(reference, latest, at, task, defect.TestCaseId is not null);
    }

    public async Task<Result<DefectDetail>> CreateManualAsync(ManualDefectRequest request, CancellationToken ct = default)
    {
        if (!await _db.Projects.AnyAsync(p => p.Id == request.ProjectId, ct)) return Error.NotFound("The project");
        if (string.IsNullOrWhiteSpace(request.Title)) return Error.Validation("Give the defect a title.");
        if (string.IsNullOrWhiteSpace(request.StepsToReproduce) || string.IsNullOrWhiteSpace(request.ExpectedBehaviour))
            return Error.Validation("Give the steps to reproduce it and what should have happened. They are what its retest repeats, and a defect nobody can repeat cannot be shown fixed.");
        var defect = new Defect
        {
            ProjectId = request.ProjectId, ApplicationId = request.ApplicationId,
            Title = Truncate(request.Title.Trim(), 300), Description = Truncate(request.ActualBehaviour.Trim(), 8000),
            StepsToReproduce = Truncate(request.StepsToReproduce.Trim(), 8000), ExpectedBehaviour = Truncate(request.ExpectedBehaviour.Trim(), 4000),
            ActualBehaviour = Truncate(request.ActualBehaviour.Trim(), 4000), Severity = request.Severity,
            // A person reported it, so nobody needs to confirm the proposal: it starts open.
            Status = DefectStatus.Open, Confidence = 100, ProposedByAi = false,
            Signature = $"manual:{Guid.NewGuid():N}", CreatedByUserId = _currentUser.UserId,
            FirstSeenAt = _clock.UtcNow, LastSeenAt = _clock.UtcNow, OccurrenceCount = 1, CreatedAt = _clock.UtcNow
        };
        _db.Defects.Add(defect);
        await _db.SaveChangesAsync(ct);
        var number = await _db.Defects.CountAsync(d => d.ProjectId == defect.ProjectId && d.CreatedAt <= defect.CreatedAt, ct);
        _db.HumanVerificationTasks.Add(new HumanVerificationTask
        {
            ProjectId = defect.ProjectId, ApplicationId = defect.ApplicationId, Category = TestCategory.Regression,
            Title = Truncate($"Retest DEF-{number:0000}: {defect.Title}", 300),
            Reason = "A defect a person reported. Repeat its steps once it is said to be fixed; pass only if the expected result is seen.",
            Steps = Truncate(defect.StepsToReproduce, 4000), ExpectedResult = Truncate(defect.ExpectedBehaviour, 2000),
            Origin = RetestOrigin, GenerationKey = RetestKey(defect.Id), CreatedAt = _clock.UtcNow
        });
        await _db.SaveChangesAsync(ct);
        await _audit.LogAsync(AuditAction.DefectCreated, nameof(Defect), defect.Id,
            $"Defect DEF-{number:0000} reported by a person, with a retest task.", projectId: defect.ProjectId, ct: ct);
        return await GetAsync(defect.Id, ct);
    }

    public async Task<Result<DefectSummary>> SetStatusAsync(Guid id, DefectStatus status, string? note, CancellationToken ct = default)
    {
        var defect = await _db.Defects.FirstOrDefaultAsync(d => d.Id == id, ct);
        if (defect is null) return Error.NotFound("The defect");
        var previous = defect.Status;
        if (status == DefectStatus.Resolved && previous != DefectStatus.Resolved)
        {
            var (mayResolve, explanation) = await RetestAsync(defect, ct);
            if (!mayResolve) return Error.Validation($"Not resolved. {explanation}");
            note = string.IsNullOrWhiteSpace(note) ? explanation : $"{note.Trim()} {explanation}";
        }
        defect.Status = status;
        defect.UpdatedByUserId = _currentUser.UserId;
        if (!string.IsNullOrWhiteSpace(note)) defect.Description = Truncate($"{defect.Description}\n\n{_clock.UtcNow:yyyy-MM-dd}: {note.Trim()}", 8000);
        await _db.SaveChangesAsync(ct);
        await _audit.LogAsync(AuditAction.DefectStatusChanged, nameof(Defect), defect.Id,
            $"Defect status changed from {previous} to {status}."
            + (string.IsNullOrWhiteSpace(note) ? string.Empty : $" {note.Trim()}"),
            projectId: defect.ProjectId, ct: ct);
        var number = await _db.Defects.CountAsync(d => d.ProjectId == defect.ProjectId && d.CreatedAt <= defect.CreatedAt, ct);
        return Result<DefectSummary>.Success(Summary(defect, number, await TestTypesAsync(new[] { defect }, ct)));
    }

    public async Task<Result<Guid>> CreateRegressionTestAsync(Guid id, CancellationToken ct = default)
    {
        var defect = await _db.Defects.FirstOrDefaultAsync(d => d.Id == id, ct);
        if (defect is null) return Error.NotFound("The defect");
        if (defect.Status is DefectStatus.Proposed or DefectStatus.Rejected or DefectStatus.Duplicate)
            return Error.Validation("Confirm the defect first. A regression test is made from a confirmed defect, so that a proposal nobody has looked at cannot become a permanent test.");
        if (defect.RegressionTestCaseId is { } existingId && await _db.TestCases.AnyAsync(tc => tc.Id == existingId, ct))
            return Result<Guid>.Success(existingId);
        if (defect.TestCaseId is null) return Error.Validation("The defect has no test to make a regression test from.");

        var source = await _db.TestCases.Include(tc => tc.Steps).ThenInclude(s => s.Assertions)
            .FirstOrDefaultAsync(tc => tc.Id == defect.TestCaseId, ct);
        if (source is null) return Error.NotFound("The test that found the defect");

        var suiteName = "Regression — confirmed defects";
        var suite = await _db.TestSuites.FirstOrDefaultAsync(s => s.ProjectId == defect.ProjectId && s.Name == suiteName, ct);
        if (suite is null)
        {
            suite = new TestSuite
            {
                ProjectId = defect.ProjectId, Name = suiteName, CreatedByUserId = _currentUser.UserId, CreatedAt = _clock.UtcNow,
                Description = "One test per confirmed defect, copied from the test that caught it. Never regenerated, so it outlives changes to the form."
            };
            _db.TestSuites.Add(suite);
            await _db.SaveChangesAsync(ct);
        }

        var reference = await TestRepositoryService.NextReferenceAsync(_db, defect.ProjectId, ct);
        var copy = TestRepositoryService.Copy(source, suite.Id, reference, _currentUser.UserId, _clock.UtcNow);
        var number = await _db.Defects.CountAsync(d => d.ProjectId == defect.ProjectId && d.CreatedAt <= defect.CreatedAt, ct);
        copy.Name = Truncate($"Regression DEF-{number:0000}: {source.Name}", 300);
        copy.Category = TestCategory.Regression;
        copy.Technique = $"defect:{defect.Id:N}";
        copy.Source = TestCaseSource.DefectRegression;
        copy.SourceDefectId = defect.Id;
        copy.GenerationKey = null;
        copy.Tags = Truncate(string.Join(',', source.Tags.Split(',', StringSplitOptions.RemoveEmptyEntries).Append("regression").Append($"defect:DEF-{number:0000}").Distinct()), 500);
        copy.Objective = Truncate($"Guards against DEF-{number:0000} returning: {defect.Title}. {source.Objective}", 2000);
        _db.TestCases.Add(copy);
        defect.RegressionTestCaseId = copy.Id;
        await _db.SaveChangesAsync(ct);

        // SAN-005: the fix has to hold for the values next to the one that found it.
        var neighbourNote = await AddNeighbourTestsAsync(source, copy, suite.Id, number, ct);

        await _audit.LogAsync(AuditAction.TestCaseCreated, nameof(TestCase), copy.Id,
            $"Regression test {copy.Reference} made from defect DEF-{number:0000}. {neighbourNote}", projectId: defect.ProjectId, ct: ct);
        return Result<Guid>.Success(copy.Id);
    }

    /// <summary>One more regression test per neighbouring value of the input the defect was found with,
    /// where <see cref="RegressionNeighbours"/> can name one that is certainly in the same class.</summary>
    private async Task<string> AddNeighbourTestsAsync(TestCase source, TestCase copy, Guid suiteId, int number, CancellationToken ct)
    {
        if (source.ApplicationFormId is null || string.IsNullOrWhiteSpace(source.FieldKey))
            return "No neighbouring values: the test is not about one field of a form.";
        var modelJson = await _db.ApplicationForms.Where(f => f.Id == source.ApplicationFormId).Select(f => f.ModelJson).FirstOrDefaultAsync(ct);
        var field = Forms.DiscoveredFormModel.FromJson(modelJson)?.Fields.FirstOrDefault(f => f.Key == source.FieldKey);
        if (field is null) return "No neighbouring values: the field is no longer on the form.";

        var names = new[] { field.TestId, field.ElementId, field.Name, field.Label }.Where(n => !string.IsNullOrWhiteSpace(n)).Select(n => $"\"{n}\"").ToList();
        var fills = source.Steps.Where(st => st.Action == BrowserActionType.Fill && st.Value is not null).OrderBy(st => st.Order).ToList();
        var step = fills.LastOrDefault(st => st.TargetJson is { } target && names.Any(target.Contains));
        if (step is null) return $"No neighbouring values: no step types into {field.Label ?? field.Key}.";

        var (values, reason) = RegressionNeighbours.For(field, step.Value!);
        if (values.Count == 0) return reason!;
        foreach (var neighbour in values)
        {
            var reference = await TestRepositoryService.NextReferenceAsync(_db, source.ProjectId, ct);
            var variant = TestRepositoryService.Copy(copy, suiteId, reference, _currentUser.UserId, _clock.UtcNow);
            variant.Steps.Single(st => st.Order == step.Order).Value = neighbour.Value;
            variant.Name = Truncate($"Regression DEF-{number:0000} neighbour {neighbour.Value}: {source.Name}", 300);
            variant.Category = TestCategory.Regression;
            variant.Technique = $"{copy.Technique}:neighbour";
            variant.Source = TestCaseSource.DefectRegression;
            variant.SourceDefectId = copy.SourceDefectId;
            variant.GenerationKey = null;
            variant.Tags = copy.Tags;
            variant.Objective = Truncate($"The fix for DEF-{number:0000} holds for {neighbour.Value} ({neighbour.Why}) as well as for {step.Value}. {source.Objective}", 2000);
            _db.TestCases.Add(variant);
            await _db.SaveChangesAsync(ct);
        }
        return $"{values.Count} neighbouring value(s) also tested: {string.Join(", ", values.Select(n => $"{n.Value} ({n.Why})"))}.";
    }

    public async Task<Result<FailureReport>> FailureReportAsync(Guid failureId, CancellationToken ct = default)
    {
        var failure = await _db.Failures.Include(f => f.Analysis).FirstOrDefaultAsync(f => f.Id == failureId, ct);
        if (failure is null) return Error.NotFound("The failure");
        var execution = await _db.TestExecutions.Include(e => e.TestRun).FirstOrDefaultAsync(e => e.Id == failure.TestExecutionId, ct);
        if (execution is null) return Error.NotFound("The execution");
        var testCase = await _db.TestCases.Include(tc => tc.Steps).FirstOrDefaultAsync(tc => tc.Id == failure.TestCaseId, ct);
        if (testCase is null) return Error.NotFound("The test");
        var application = testCase.ApplicationId is null ? null : await _db.Applications.FirstOrDefaultAsync(a => a.Id == testCase.ApplicationId, ct);
        var form = testCase.ApplicationFormId is null ? null : await _db.ApplicationForms.FirstOrDefaultAsync(f => f.Id == testCase.ApplicationFormId, ct);
        var action = failure.TestActionId is null ? null : await _db.TestActions.FirstOrDefaultAsync(a => a.Id == failure.TestActionId, ct);
        var environment = execution.TestRun?.EnvironmentId is null ? null
            : await _db.Environments.Where(e => e.Id == execution.TestRun.EnvironmentId).Select(e => e.Name).FirstOrDefaultAsync(ct);

        var network = await _db.NetworkEvents.Where(n => n.TestExecutionId == execution.Id).OrderBy(n => n.OccurredAt).ToListAsync(ct);
        var console = await _db.ConsoleEvents.Where(c => c.TestExecutionId == execution.Id).OrderBy(c => c.OccurredAt)
            .Select(c => (object)new { c.Level, c.Message, c.Url, c.OccurredAt }).ToListAsync(ct);
        var artifacts = await _db.Artifacts.Where(a => a.TestExecutionId == execution.Id)
            .Select(a => (object)new { a.Id, Kind = a.Kind.ToString(), a.Name, a.ContentType, a.SizeBytes }).ToListAsync(ct);
        var viewport = testCase.Steps.Where(s => s.Action == BrowserActionType.SetViewport).Select(s => s.Value).LastOrDefault();

        // The API exchanges around the failure: what the page asked, and what came back.
        var exchanges = network.Where(n => n.ResourceType is "xhr" or "fetch" or "document" && n.Method != "GET" || n.StatusCode >= 400)
            .Select(n => (object)new { n.Method, n.Url, n.StatusCode, n.DurationMs, request = n.RequestBodyExcerpt, response = n.ResponseBodyExcerpt }).ToList();

        return Result<FailureReport>.Success(new FailureReport(
            failure.Id, testCase.Id, testCase.Reference, testCase.Name,
            testCase.Category is null ? null : Forms.TestingProfile.CategoryKey(testCase.Category.Value), testCase.Technique,
            application?.Name ?? "(unknown)", form?.PageUrl ?? action?.Url, form?.Name, testCase.FieldKey,
            SeverityRules.Rate(Forms.TestingProfile.FromJson(application?.TestingConfigJson).SeverityRules, testCase.Category, testCase.Priority).Severity.ToString(), testCase.Priority.ToString(), testCase.ExpectedResults, failure.RawMessage,
            action?.ErrorMessage ?? execution.ErrorMessage ?? failure.RawMessage, failure.RawStack, action?.Url,
            execution.Browser.ToString(), execution.BrowserVersion, viewport ?? "1440x900 (default)",
            failure.CreatedAt, execution.Id, execution.TestRunId, environment,
            exchanges, console,
            network.Select(n => (object)new { n.Method, n.Url, n.StatusCode, n.DurationMs, n.IsFailed, n.FailureText }).ToList(),
            artifacts,
            string.IsNullOrEmpty(testCase.TestDataJson) ? null : JsonSerializer.Deserialize<Dictionary<string, string>>(testCase.TestDataJson),
            testCase.Steps.OrderBy(s => s.Order).Select(s => $"{s.Order}. {s.Description}").ToList(),
            failure.DefectId, failure.Category.ToString(), failure.Analysis?.Summary));
    }

    private static string Truncate(string value, int max) => value.Length <= max ? value : value[..max];
}
