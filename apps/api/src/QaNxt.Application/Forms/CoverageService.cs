using QaNxt.Application.Applications;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using QaNxt.Application.Text;

namespace QaNxt.Application.Forms;

/// <summary>One category's numbers on one form.
///
/// <c>Status</c> is "covered", "partial", "not-run", "n/a" (nothing in the form calls for it)
/// or "not-selected" (the testing configuration left it out). Only covered, partial and
/// not-run count towards the score; n/a and not-selected never lower it.</summary>
public sealed record CategoryCoverage(
    string Category, string Status, int Generated, int Executed, int Passed, int Failed, int Blocked,
    int OpenGaps, int HumanTasks, int Weight, double? CoveragePercent);

public sealed record FormCoverage(
    Guid FormId, string Name, string Route, string PageUrl, int Fields, int RequiredFields, bool IsMultiStep,
    int Generated, int Executed, int Passed, int Failed, int Blocked, int NotRun,
    double? CoveragePercent, double? PassPercent, int Gaps, int HumanTasks, int HumanTasksOpen, int Findings,
    IReadOnlyList<CategoryCoverage> Categories);

public sealed record DimensionCoverage(string Dimension, int Discovered, int Tested, int Executed, string Detail);

public sealed record GapView(
    Guid Id, Guid? FormId, string? FormName, string? FieldKey, string Category, string Missing, string Reason,
    string RecommendedAction, string Status, Guid? DisputeTaskId = null, string? DisputeStatus = null);

public sealed record SurfaceSummary(
    int DiscoveredPages, int DiscoveredForms, int DiscoveredFields, int DiscoveredEndpoints,
    int TestableTests, int ExecutedTests, int PassedTests, int FailedTests,
    int PartiallyCovered, int HumanRequired, int Unsupported, int UnknownBoundaries, int NotCovered);

public sealed record ApplicationCoverage(
    Guid ApplicationId, string ApplicationName, TestingMode Mode, IReadOnlyList<string> SelectedCategories,
    SurfaceSummary Surface, double? OverallCoveragePercent, double? PassPercent,
    IReadOnlyList<FormCoverage> Forms, IReadOnlyList<DimensionCoverage> Dimensions,
    IReadOnlyList<CategoryCoverage> Categories, IReadOnlyList<GapView> Gaps,
    IReadOnlyDictionary<string, int> HumanTasksByStatus, string Statement,
    /// <summary>TSC-010: the general relations tested where no exact answer exists.</summary>
    IReadOnlyList<RelationCoverage>? Relations = null);

/// <summary>One structural finding, as the engine recorded it.
///
/// A finding is what reading a form's structure said was wrong with it — a password field on
/// a GET form, an input with no label, a field that reflects what is typed into it. Coverage
/// counts them per form and until now that count was the only way to see them: the engine
/// knew which form, which field, how serious and in what words, and a user could read the
/// number 1. "Every decision auditable" is not satisfied by a count.</summary>
public sealed record FormFindingView(
    Guid Id, Guid FormId, string FormName, string Route, string Kind, string Code,
    string? FieldKey, string Severity, string Message, DateTimeOffset DetectedAt);

public interface ICoverageService
{
    Task<Result<ApplicationCoverage>> ForApplicationAsync(Guid applicationId, CancellationToken ct = default);

    /// <summary>Every structural finding on an application, worst first.</summary>
    Task<Result<IReadOnlyList<FormFindingView>>> FindingsAsync(Guid applicationId, CancellationToken ct = default);

    /// <summary>TSC-051: every page against every page check, with where each one stands.</summary>
    Task<Result<CheckGrid>> CheckGridAsync(Guid applicationId, CancellationToken ct = default);
}

/// <summary>TSC-051: one page's result for one check. Status is one of passed, failed, needs-review,
/// skipped, not-run or not-applicable.</summary>
public sealed record CheckCell(string Status, Guid? TestCaseId, string? Note);

public sealed record CheckGridRow(Guid PageId, string Route, string Name, IReadOnlyDictionary<string, CheckCell> Cells);

public sealed record CheckGrid(IReadOnlyList<string> Checks, IReadOnlyList<CheckGridRow> Pages, IReadOnlyDictionary<string, int> Totals);

/// <summary>Measures coverage from what actually ran.
///
/// Every number here is counted from stored tests, their latest executions, gaps and tasks.
/// None is estimated. A category's coverage is the share of its tests that have been
/// executed, with each open gap counted as a test that could not be: so a category with
/// ten tests run and two unknown boundaries is at 83%, not 100%. Coverage is not the pass
/// rate — a form whose every test ran and half failed is fully covered and half broken —
/// and the two are reported side by side so neither can stand in for the other.</summary>
public sealed partial class CoverageService : ICoverageService
{
    /// <summary>Distinct pages named by the tests' page coverage keys ("page:{id}").</summary>
    private static int PagesIn(IEnumerable<TestRow> tests, Func<TestRow, bool> filter)
        => tests.Where(filter).SelectMany(t => CoverageKeys(t.Keys)).Where(k => k.StartsWith("page:", StringComparison.Ordinal)).Distinct().Count();

    /// <summary>Whether a page-level test names this page.</summary>
    private static bool PagesIn(IEnumerable<TestRow> tests, Func<TestRow, bool> filter, Guid pageId)
        => tests.Where(filter).SelectMany(t => CoverageKeys(t.Keys)).Contains($"page:{pageId:N}");

    private static IEnumerable<string> CoverageKeys(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return Array.Empty<string>();
        try { return System.Text.Json.JsonSerializer.Deserialize<List<string>>(json) ?? new List<string>(); }
        catch (System.Text.Json.JsonException) { return Array.Empty<string>(); }
    }

    /// <summary>
    /// The statuses that mean a test ran and the application answered.
    ///
    /// Blocked is not one of them, though it was. The executor sets it when a test never
    /// started — a sign-in that failed, a reload on an application whose session does not
    /// survive one — and says so in the message it stores: "Preconditions were not met",
    /// "Not run". Counting those as executed put them in the numerator of the coverage
    /// percentage, so an application QA NXT could not sign in to reported coverage for
    /// tests that never opened a page. Blocked is still counted and reported in its own
    /// column, which is where a test that could not run belongs.
    ///
    /// Skipped is excluded for the same reason and always was.
    /// </summary>
    private static readonly ExecutionStatus[] Verdicts =
    {
        ExecutionStatus.Passed, ExecutionStatus.Healed, ExecutionStatus.Flaky, ExecutionStatus.Failed,
        ExecutionStatus.Error, ExecutionStatus.TimedOut
    };

    private readonly IQaNxtDbContext _db;

    private readonly IApplicationService? _applications;

    /// <param name="applications">Reads which accounts are configured, for the roles dimension.
    /// Without it the roles dimension counts only the accounts tests already run as.</param>
    public CoverageService(IQaNxtDbContext db, IApplicationService? applications = null)
    {
        _db = db;
        _applications = applications;
    }

    private sealed record SeenStates(int Count, int Tested, int Executed, string Detail);

    /// <summary>TSC-050: the loading, empty and error states discovery saw pages in, each a state
    /// of its page. A loading or error state is tested where that page has the data-states test,
    /// which forces both; an empty state has no check that reads it, and says so.</summary>
    private async Task<SeenStates> ObservedStatesAsync(Guid applicationId, CancellationToken ct)
    {
        var pages = await _db.ApplicationPages.Active()
            .Where(p => p.ApplicationId == applicationId && p.ObservedStates != null)
            .Select(p => new { p.Id, p.ObservedStates }).ToListAsync(ct);
        if (pages.Count == 0) return new SeenStates(0, 0, 0, string.Empty);
        var dataStates = (await _db.TestCases
                .Where(tc => tc.ApplicationId == applicationId && tc.Lifecycle == TestCaseLifecycle.Active && tc.Technique == "data-states")
                .Select(tc => new { tc.CoverageKeysJson, tc.LastStatus, tc.LastExecutedAt }).ToListAsync(ct))
            .Select(t => (Keys: CoverageKeys(t.CoverageKeysJson).ToHashSet(StringComparer.Ordinal),
                Executed: t.LastExecutedAt is not null && t.LastStatus is { } s && Verdicts.Contains(s)))
            .ToList();
        var states = pages.SelectMany(p => Domain.Applications.ApplicationPage.ReadStates(p.ObservedStates).Select(s => (p.Id, s.Kind))).Distinct().ToList();
        bool Forced(string kind) => kind is "loading" or "error";
        var tested = states.Count(s => Forced(s.Kind) && dataStates.Any(t => t.Keys.Contains($"page:{s.Id:N}")));
        var executed = states.Count(s => Forced(s.Kind) && dataStates.Any(t => t.Executed && t.Keys.Contains($"page:{s.Id:N}")));
        string Of(string kind) => $"{states.Count(s => s.Kind == kind)} {kind}";
        var empty = states.Count(s => s.Kind == "empty");
        return new SeenStates(states.Count, tested, executed,
            $"{Say.Count(states.Count, "page state")} discovery saw ({Of("loading")}, {Of("empty")}, {Of("error")}); "
            + "a loading or error state counts as tested where its page has the data-states test"
            + (empty == 0 ? "." : ", and no check reads an empty state yet, so each one counts as untested."));
    }

    /// <summary>TSC-031: the account a test signs in as; null is the primary one.</summary>
    internal const string PrimaryAccount = "the primary account";

    private sealed record TraceRow(string? Technique, string? RequirementReference, string? RunAsAccount, bool Executed);

    /// <summary>TSC-031: roles and requirements as coverage dimensions.
    ///
    /// A role is an account the application is tested as: the primary one and each further
    /// account configured. A role with no test is a role nobody checked, which is what a coverage
    /// figure over pages alone hides when a screen is only offered to a supervisor.
    ///
    /// A requirement is a business rule the owner stated, or a requirement a test names as its
    /// source (an imported manual test, a test generated from a requirement). A stated rule whose
    /// screen was never reached has no test, and is counted as untested rather than left out.</summary>
    private async Task<IReadOnlyList<DimensionCoverage>> RolesAndRequirementsAsync(Domain.Applications.Application application, CancellationToken ct)
    {
        var rows = (await _db.TestCases
                .Where(tc => tc.ApplicationId == application.Id && tc.Lifecycle == TestCaseLifecycle.Active)
                .Select(tc => new { tc.Technique, tc.RequirementReference, tc.RunAsAccount, tc.LastStatus, tc.LastExecutedAt })
                .ToListAsync(ct))
            .Select(t => new TraceRow(t.Technique, t.RequirementReference, t.RunAsAccount,
                t.LastExecutedAt is not null && t.LastStatus is { } s && Verdicts.Contains(s)))
            .ToList();
        static string Account(string? runAs) => string.IsNullOrWhiteSpace(runAs) ? PrimaryAccount : runAs.Trim();

        var roles = new List<string> { PrimaryAccount };
        var unreadable = false;
        if (_applications is not null)
        {
            try
            {
                var credentials = await _applications.ResolveCredentialsAsync(application, ct);
                roles.AddRange(Testing.ExecutionIdentity.ConfiguredAccounts(credentials).OrderBy(a => a, StringComparer.OrdinalIgnoreCase));
            }
            catch (InvalidOperationException)
            {
                // Credentials that will not decrypt must not take the coverage page down with them.
                unreadable = true;
            }
        }
        foreach (var account in rows.Select(r => Account(r.RunAsAccount)).Distinct(StringComparer.OrdinalIgnoreCase))
            if (!roles.Contains(account, StringComparer.OrdinalIgnoreCase)) roles.Add(account);
        var rolesTested = roles.Where(r => rows.Any(t => string.Equals(Account(t.RunAsAccount), r, StringComparison.OrdinalIgnoreCase))).ToList();
        var rolesRun = roles.Where(r => rows.Any(t => t.Executed && string.Equals(Account(t.RunAsAccount), r, StringComparison.OrdinalIgnoreCase))).ToList();
        var untestedRoles = roles.Except(rolesTested, StringComparer.OrdinalIgnoreCase).ToList();

        var stated = BusinessRuleFile.Blocks(application.BusinessRules).Select(b => b.Id).Distinct(StringComparer.Ordinal).ToList();
        bool TestsRule(TraceRow t, string id) => string.Equals(t.Technique, $"business-rule-{id}", StringComparison.Ordinal);
        var referenced = rows.Where(t => !string.IsNullOrWhiteSpace(t.RequirementReference))
            .Select(t => t.RequirementReference!.Trim()).Distinct(StringComparer.Ordinal).ToList();
        var rulesTested = stated.Where(id => rows.Any(t => TestsRule(t, id))).ToList();
        var rulesRun = stated.Count(id => rows.Any(t => t.Executed && TestsRule(t, id)));
        var referencesRun = referenced.Count(r => rows.Any(t => t.Executed && string.Equals(t.RequirementReference?.Trim(), r, StringComparison.Ordinal)));
        var untestedRules = stated.Except(rulesTested, StringComparer.Ordinal).ToList();

        static string Few(IReadOnlyList<string> items) => items.Count <= 5 ? string.Join(", ", items) : $"{string.Join(", ", items.Take(5))} and {items.Count - 5} more";
        return new[]
        {
            new DimensionCoverage("Roles", roles.Count, rolesTested.Count, rolesRun.Count,
                "Accounts the application is tested as: the primary one and each further account configured; with tests; whose tests have run."
                + (untestedRoles.Count == 0 ? string.Empty : $" No test runs as {Few(untestedRoles)}.")
                + (unreadable ? " The stored credentials could not be read, so only the accounts tests already run as are counted." : string.Empty)),
            new DimensionCoverage("Requirements", stated.Count + referenced.Count, rulesTested.Count + referenced.Count, rulesRun + referencesRun,
                $"{Say.Count(stated.Count, "business rule")} the owner stated and {Say.Count(referenced.Count, "requirement")} tests name as their source; with tests; whose tests have run."
                + (untestedRules.Count == 0 ? string.Empty : $" No test checks {Few(untestedRules)}, because the screen each names was not reached or the rule names no screen."))
        };
    }

    private sealed record TestRow(Guid Id, TestCategory? Category, Guid? FormId, string? FieldKey, string? Keys,
        ExecutionStatus? Status, DateTimeOffset? LastExecutedAt, string? Technique = null);

    private static bool Executed(TestRow t) => t.LastExecutedAt is not null && t.Status is { } s && Verdicts.Contains(s);
    private static bool Passed(TestRow t) => t.Status is ExecutionStatus.Passed or ExecutionStatus.Healed or ExecutionStatus.Flaky;
    private static bool Failed(TestRow t) => t.Status is ExecutionStatus.Failed or ExecutionStatus.Error or ExecutionStatus.TimedOut;
    private static bool Blocked(TestRow t) => t.Status is ExecutionStatus.Blocked;
    private static bool Uncovered(CoverageGapStatus s) => s is CoverageGapStatus.NotCovered or CoverageGapStatus.PartiallyCovered or CoverageGapStatus.Unknown;

    /// <summary>Findings are ordered worst first, then by form and field, so that reading the
    /// first few is reading the ones worth acting on.</summary>
    private static int SeverityRank(string severity) => severity.ToLowerInvariant() switch
    {
        "serious" or "critical" => 0,
        "warning" or "moderate" => 1,
        _ => 2
    };

    public async Task<Result<IReadOnlyList<FormFindingView>>> FindingsAsync(Guid applicationId, CancellationToken ct = default)
    {
        if (!await _db.Applications.AnyAsync(a => a.Id == applicationId, ct)) return Error.NotFound("The application");

        var forms = await _db.ApplicationForms.Where(f => f.ApplicationId == applicationId)
            .Select(f => new { f.Id, f.Name, f.Route }).ToListAsync(ct);
        var findings = await _db.FormFindings.Where(f => f.ApplicationId == applicationId).ToListAsync(ct);

        var views = findings
            .Select(f =>
            {
                var form = forms.FirstOrDefault(x => x.Id == f.ApplicationFormId);
                return new FormFindingView(
                    f.Id, f.ApplicationFormId, form?.Name ?? "(form no longer discovered)", form?.Route ?? string.Empty,
                    f.Kind.ToString(), f.Code, f.FieldKey, f.Severity, f.Message, f.CreatedAt);
            })
            .OrderBy(v => SeverityRank(v.Severity))
            .ThenBy(v => v.Route, StringComparer.Ordinal)
            .ThenBy(v => v.FieldKey ?? string.Empty, StringComparer.Ordinal)
            .ThenBy(v => v.Code, StringComparer.Ordinal)
            .ToList();

        return Result<IReadOnlyList<FormFindingView>>.Success(views);
    }

    public async Task<Result<ApplicationCoverage>> ForApplicationAsync(Guid applicationId, CancellationToken ct = default)
    {
        var application = await _db.Applications.FirstOrDefaultAsync(a => a.Id == applicationId, ct);
        if (application is null) return Error.NotFound("The application");
        var profile = TestingProfile.FromJson(application.TestingConfigJson);
        var selected = profile.EffectiveCategories();

        var forms = await _db.ApplicationForms.Where(f => f.ApplicationId == applicationId && f.IsPresent)
            .OrderBy(f => f.Route).ThenBy(f => f.FormKey).ToListAsync(ct);
        var tests = (await _db.TestCases
            .Where(tc => tc.ApplicationId == applicationId && tc.Lifecycle == TestCaseLifecycle.Active)
            .Select(tc => new { tc.Id, tc.Category, tc.ApplicationFormId, tc.FieldKey, tc.CoverageKeysJson, tc.LastStatus, tc.LastExecutedAt, tc.Technique })
            .ToListAsync(ct))
            .Select(t => new TestRow(t.Id, t.Category, t.ApplicationFormId, t.FieldKey, t.CoverageKeysJson, t.LastStatus, t.LastExecutedAt, t.Technique))
            .ToList();
        var gaps = await _db.CoverageGaps.Where(g => g.ApplicationId == applicationId).ToListAsync(ct);
        // A dispute is a review of the tool's own reasoning, not a check of the application, so it
        // is not counted as a human check; it is shown on the gap it disputes.
        // A form-change confirmation (SAN-011) asks about the release, not a category of testing.
        var tasks = await _db.HumanVerificationTasks.Where(t => t.ApplicationId == applicationId && t.Origin != Domain.Testing.CoverageGapIdentity.DisputeOrigin && t.Origin != FormChanges.Origin)
            .Select(t => new { t.ApplicationFormId, t.Category, t.Status }).ToListAsync(ct);
        var disputes = (await _db.HumanVerificationTasks.Where(t => t.ApplicationId == applicationId && t.Origin == Domain.Testing.CoverageGapIdentity.DisputeOrigin)
                .OrderByDescending(t => t.CreatedAt).Select(t => new { t.Id, t.GenerationKey, t.Status }).ToListAsync(ct))
            .GroupBy(t => t.GenerationKey ?? string.Empty).ToDictionary(g => g.Key, g => g.First(), StringComparer.Ordinal);
        var findings = await _db.FormFindings.Where(f => f.ApplicationId == applicationId)
            .GroupBy(f => f.ApplicationFormId).Select(g => new { g.Key, Count = g.Count() }).ToListAsync(ct);
        var pages = await _db.ApplicationPages.Active().CountAsync(p => p.ApplicationId == applicationId, ct);
        var endpoints = await _db.ApiEndpoints.Where(e => e.ApplicationId == applicationId).Select(e => new { e.Method, e.UrlTemplate }).ToListAsync(ct);
        var journeys = await _db.Journeys.CountAsync(j => j.ApplicationId == applicationId, ct);

        var formCoverage = new List<FormCoverage>();
        foreach (var form in forms)
        {
            var formTests = tests.Where(t => t.FormId == form.Id).ToList();
            var formGaps = gaps.Where(g => g.ApplicationFormId == form.Id).ToList();
            var formTasks = tasks.Where(t => t.ApplicationFormId == form.Id).ToList();
            var categories = Enum.GetValues<TestCategory>()
                .Select(c => Category(c, formTests.Where(t => t.Category == c).ToList(), formGaps.Where(g => g.Category == c).ToList(),
                    formTasks.Count(t => t.Category == c), selected.Contains(c), profile.WeightOf(c)))
                .ToList();

            formCoverage.Add(new FormCoverage(form.Id, form.Name, form.Route, form.PageUrl, form.FieldCount, form.RequiredFieldCount, form.IsMultiStep,
                formTests.Count, formTests.Count(Executed), formTests.Count(Passed), formTests.Count(Failed), formTests.Count(Blocked),
                formTests.Count(t => !Executed(t)),
                Score(categories), PassRate(formTests), formGaps.Count, formTasks.Count, formTasks.Count(t => t.Status == HumanTaskStatus.Pending),
                findings.FirstOrDefault(f => f.Key == form.Id)?.Count ?? 0, categories));
        }

        var appCategories = Enum.GetValues<TestCategory>()
            .Select(c => Category(c, tests.Where(t => t.Category == c).ToList(), gaps.Where(g => g.Category == c).ToList(),
                tasks.Count(t => t.Category == c), selected.Contains(c), profile.WeightOf(c)))
            .ToList();

        var keyed = tests.Select(t => (Test: t, Keys: Keys(t.Keys))).ToList();
        (int Tested, int Executed) Count(string prefix)
        {
            var all = keyed.SelectMany(k => k.Keys.Where(key => key.StartsWith(prefix, StringComparison.Ordinal))).ToHashSet();
            var run = keyed.Where(k => Executed(k.Test)).SelectMany(k => k.Keys.Where(key => key.StartsWith(prefix, StringComparison.Ordinal))).ToHashSet();
            return (all.Count, run.Count);
        }

        var models = forms.Select(f => DiscoveredFormModel.FromJson(f.ModelJson)).Where(m => m is not null).ToList();
        var totalFields = forms.Sum(f => f.FieldCount);
        var field = Count("field:");
        var rules = Count("rule:");
        var boundaries = Count("boundary:");
        var api = Count("api:");
        var security = Count("security:");
        var a11y = Count("a11y:");
        var states = Count("state:");
        var viewports = Count("viewport:");
        var browsers = await _db.TestExecutions
            .Where(e => e.TestCase!.ApplicationId == applicationId && e.CompletedAt != null && Verdicts.Contains(e.Status))
            .Select(e => e.Browser).Distinct().ToListAsync(ct);
        var unknownBoundaries = gaps.Count(g => g.Category == TestCategory.Boundary && g.Status == CoverageGapStatus.Unknown);
        var formsWithTests = formCoverage.Count(f => f.Generated > 0);
        var formsExecuted = formCoverage.Count(f => f.Executed > 0);

        // TSC-057: a route the owner listed that discovery never reached is a page nobody has
        // tested, so it counts in the denominator rather than vanishing from it.
        var unreached = gaps.Count(g => g.Source == QaNxt.Domain.Testing.CoverageGapSources.Discovery
            && g.Missing.StartsWith(Discovery.DiscoveryIngestService.UnreachedRouteGapPrefix, StringComparison.Ordinal));
        var seen = await ObservedStatesAsync(applicationId, ct);
        var dimensions = new List<DimensionCoverage>
        {
            new("Pages", pages + unreached, Math.Min(pages, PagesIn(tests, _ => true) + forms.Select(f => f.ApplicationPageId).Distinct().Count(f => !PagesIn(tests, _ => true, f))),
                Math.Min(pages, PagesIn(tests, Executed)),
                unreached == 0
                    ? "Pages discovered; pages with tests (page-level or form); pages whose tests have run."
                    : $"Pages discovered plus {Say.Count(unreached, "listed route")} discovery did not reach; pages with tests (page-level or form); pages whose tests have run."),
            new("Forms", forms.Count, formsWithTests, formsExecuted, "Forms discovered; with generated tests; with executed tests."),
            new("Fields", totalFields, field.Tested, field.Executed, "Fields discovered; with at least one test; whose tests have run."),
            new("Validation rules", rules.Tested + gaps.Count(g => g.Category is TestCategory.Validation or TestCategory.Negative or TestCategory.CrossField && Uncovered(g.Status)), rules.Tested, rules.Executed,
                "Rules observable from the page (required, format, pattern, step, cross-field), plus rules that could not be tested."),
            new("Boundaries", boundaries.Tested + unknownBoundaries, boundaries.Tested, boundaries.Executed,
                $"Declared boundaries tested; {Say.Count(unknownBoundaries, "boundary", "boundaries")} unknown because no limit is declared, and none was invented."),
            new("APIs", endpoints.Count + api.Tested, api.Tested, api.Executed, "Endpoints observed in discovery or as form targets; correlated with a form; exercised by a run."),
            new("Testing types", selected.Count, appCategories.Count(c => c.Generated > 0), appCategories.Count(c => c.Executed > 0), "Categories selected; with generated tests; with executed tests."),
            new("Browsers", profile.Browsers.Count, profile.Browsers.Count, browsers.Count(b => profile.Browsers.Contains(b)),
                $"Browsers configured; executed in: {(browsers.Count == 0 ? "none yet" : string.Join(", ", browsers))}."),
            new("Viewports", profile.Viewports.Count, viewports.Tested, viewports.Executed, $"Viewports configured: {string.Join(", ", profile.Viewports.Select(v => $"{v.Name} {v.Size}"))}."),
            new("Security controls", security.Tested, security.Tested, security.Executed, "Per-form security checks (reflection, anti-forgery, password handling)."),
            new("Accessibility checks", a11y.Tested, a11y.Tested, a11y.Executed, "Automated rules, error association, keyboard order and keyboard submission. Human checks are separate."),
            new("States", states.Tested + seen.Count, states.Tested + seen.Tested, states.Executed + seen.Executed,
                "Form and application states the tests drive through" + (seen.Count == 0 ? "." : $", plus {seen.Detail}")),
            new("Workflows", journeys, tests.Count(t => t.Category == TestCategory.Workflow), tests.Count(t => t.Category == TestCategory.Workflow && Executed(t)),
                "Recorded journeys; workflow tests generated and run.")
        };
        dimensions.AddRange(await RolesAndRequirementsAsync(application, ct));

        var surface = new SurfaceSummary(pages, forms.Count, totalFields, endpoints.Count,
            tests.Count, tests.Count(Executed), tests.Count(Passed), tests.Count(Failed),
            gaps.Count(g => g.Status == CoverageGapStatus.PartiallyCovered), gaps.Count(g => g.Status == CoverageGapStatus.HumanRequired) + tasks.Count(t => t.Status == HumanTaskStatus.Pending),
            gaps.Count(g => g.Status == CoverageGapStatus.Unsupported), unknownBoundaries, gaps.Count(g => g.Status == CoverageGapStatus.NotCovered));

        var overall = Score(appCategories);
        var statement = forms.Count == 0
            ? "No forms have been discovered, so there is nothing to measure."
            : tests.Count(Executed) == 0
                ? $"{Say.Count(tests.Count, "test")} {Say.Verb(tests.Count, "exists", "exist")} for {Say.Count(forms.Count, "form")} and none has run yet, so coverage is 0%."
                : $"{tests.Count(Executed)} of {Say.CountHas(tests.Count, "active test")} run across {formsExecuted} of {Say.Count(forms.Count, "form")}. "
                  + $"{Say.CountIs(surface.PartiallyCovered + surface.NotCovered + unknownBoundaries, "gap")} counted against coverage; "
                  + $"{Say.Count(surface.HumanRequired, "item")} {Say.Verb(surface.HumanRequired, "needs", "need")} a person and {surface.Unsupported} cannot be automated here. "
                  + "Coverage is measured, not claimed: it is not 100% unless every applicable test ran and nothing is open.";

        var formNames = forms.ToDictionary(f => f.Id, f => f.Name);
        return Result<ApplicationCoverage>.Success(new ApplicationCoverage(application.Id, application.Name, profile.Mode,
            selected.Select(TestingProfile.CategoryKey).ToList(), surface, overall, PassRate(tests), formCoverage, dimensions, appCategories,
            gaps.OrderBy(g => g.Status).ThenBy(g => g.Category).Select(g => new GapView(g.Id, g.ApplicationFormId,
                g.ApplicationFormId is { } id && formNames.TryGetValue(id, out var name) ? name : null, g.FieldKey,
                TestingProfile.CategoryKey(g.Category), g.Missing, g.Reason, g.RecommendedAction, StatusKey(g.Status),
                disputes.TryGetValue(Domain.Testing.CoverageGapIdentity.Key(g), out var dispute) ? dispute.Id : null,
                dispute?.Status.ToString().ToLowerInvariant())).ToList(),
            tasks.GroupBy(t => t.Status.ToString().ToLowerInvariant()).ToDictionary(g => g.Key, g => g.Count()),
            statement, Relations.Coverage(tests.Select(t => (t.Technique, Executed(t), Passed(t))))));
    }

    private static CategoryCoverage Category(TestCategory category, List<TestRow> tests, List<Domain.Testing.CoverageGap> gaps,
        int humanTasks, bool selected, int weight)
    {
        var key = TestingProfile.CategoryKey(category);
        var open = gaps.Count(g => Uncovered(g.Status));
        var executed = tests.Count(Executed);
        if (!selected) return new(key, "not-selected", tests.Count, executed, tests.Count(Passed), tests.Count(Failed), tests.Count(Blocked), open, humanTasks, weight, null);
        if (tests.Count == 0 && open == 0) return new(key, humanTasks > 0 ? "human" : "n/a", 0, 0, 0, 0, 0, 0, humanTasks, weight, null);
        var denominator = tests.Count + open;
        var percent = Math.Round(100.0 * executed / denominator, 1);
        var status = executed == 0 ? "not-run" : percent >= 100 ? "covered" : "partial";
        return new(key, status, tests.Count, executed, tests.Count(Passed), tests.Count(Failed), tests.Count(Blocked), open, humanTasks, weight, percent);
    }

    /// <summary>The weighted mean of the categories that count. Null when none does, so an
    /// empty application reads "not measured" rather than 0% or, worse, 100%.</summary>
    private static double? Score(IReadOnlyList<CategoryCoverage> categories)
    {
        var counted = categories.Where(c => c.CoveragePercent is not null && c.Weight > 0).ToList();
        if (counted.Count == 0) return null;
        var total = counted.Sum(c => c.Weight);
        return Math.Round(counted.Sum(c => c.CoveragePercent!.Value * c.Weight) / total, 1);
    }

    private static double? PassRate(IReadOnlyList<TestRow> tests)
    {
        var executed = tests.Where(Executed).ToList();
        return executed.Count == 0 ? null : Math.Round(100.0 * executed.Count(Passed) / executed.Count, 1);
    }

    private static string StatusKey(CoverageGapStatus status) => status switch
    {
        CoverageGapStatus.PartiallyCovered => "partially-covered",
        CoverageGapStatus.NotCovered => "not-covered",
        CoverageGapStatus.HumanRequired => "human-required",
        CoverageGapStatus.Unsupported => "unsupported",
        _ => "unknown"
    };

    private static IReadOnlyList<string> Keys(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return Array.Empty<string>();
        try { return JsonSerializer.Deserialize<List<string>>(json) ?? new List<string>(); }
        catch (JsonException) { return Array.Empty<string>(); }
    }
}
