using QaNxt.Application.Applications;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Security;
using QaNxt.Domain.Applications;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Testing;
using QaNxt.Application.Testing;
using QaNxt.Application.Text;

namespace QaNxt.Application.Forms;

public sealed record GenerateFormTestsRequest(
    Guid ApplicationId,
    /// <summary>Only these forms; empty means every form discovery found.</summary>
    Guid[]? FormIds = null,
    string? SuiteName = null);

public sealed record FormGenerationSummary(
    Guid FormId, string Name, string Route, int Fields, int Tests, int Gaps, int HumanTasks, int Findings,
    IReadOnlyDictionary<string, int> TestsByCategory, IReadOnlyList<string> NotApplicable);

public sealed record GenerateFormTestsResult(
    Guid TestSuiteId, string TestSuiteName, int Forms, int TestsCreated, int TestsUpdated, int TestsUnchanged,
    int TestsDeprecated, int TestsLeftAsEdited, int Gaps, int HumanTasks, int Findings,
    bool UsedAi, string Engine, IReadOnlyList<FormGenerationSummary> PerForm, IReadOnlyList<string> Warnings,
    int Pages = 0, int PageTests = 0, IReadOnlyList<PageGenerationSummary>? PerPage = null);

/// <summary>What the page designer made for one discovered page.</summary>
public sealed record PageGenerationSummary(Guid PageId, string Name, string Route, int Tests, bool ReachedByClicking,
    IReadOnlyDictionary<string, int> TestsByCategory);

public sealed record ApplicationFormSummary(
    Guid Id, string FormKey, string Name, string Route, string PageUrl, string Method, string? Action,
    bool IsMultiStep, bool HasCsrfToken, int FieldCount, int RequiredFieldCount, int DependencyCount,
    bool IsPresent, DateTimeOffset LastSeenAt, DateTimeOffset? ChangedAt);

public interface IFormTestingService
{
    Task<Result<IReadOnlyList<ApplicationFormSummary>>> ListFormsAsync(Guid applicationId, CancellationToken ct = default);
    Task<Result<DiscoveredFormModel>> GetFormModelAsync(Guid formId, CancellationToken ct = default);
    Task<Result<TestingProfile>> GetProfileAsync(Guid applicationId, CancellationToken ct = default);
    Task<Result<TestingProfile>> SaveProfileAsync(Guid applicationId, TestingProfile profile, CancellationToken ct = default);
    Task<Result<GenerateFormTestsResult>> GenerateAsync(GenerateFormTestsRequest request, CancellationToken ct = default);
}

/// <summary>Turns every discovered form into its test suite, its gaps, its human tasks and
/// its findings, and keeps them in step with the application as it changes.
///
/// No model is consulted. The project's AI switch does not apply here, because nothing
/// here is AI: a project with AI turned off generates exactly the same tests.
///
/// Regeneration is careful about what it owns. A generated test keeps its identity (its
/// generation key) across runs, so its history survives. A test a person edited is never
/// overwritten — the edit is theirs, and "nothing changes itself without asking". A test
/// whose field disappeared is deprecated, not deleted, so its results still mean something.
/// A verdict somebody gave a human verification task is never reset.</summary>
public sealed class FormTestingService : IFormTestingService
{
    private readonly IQaNxtDbContext _db;
    private readonly ICurrentUser _currentUser;
    private readonly IClock _clock;
    private readonly IAuditLogger _audit;
    private readonly Applications.IApplicationService _applications;
    private readonly ILogger<FormTestingService> _logger;

    public FormTestingService(IQaNxtDbContext db, ICurrentUser currentUser, IClock clock, IAuditLogger audit,
        Applications.IApplicationService applications, ILogger<FormTestingService> logger)
    {
        _db = db;
        _currentUser = currentUser;
        _clock = clock;
        _audit = audit;
        _applications = applications;
        _logger = logger;
    }

    public async Task<Result<IReadOnlyList<ApplicationFormSummary>>> ListFormsAsync(Guid applicationId, CancellationToken ct = default)
    {
        if (!await _db.Applications.AnyAsync(a => a.Id == applicationId, ct)) return Error.NotFound("The application");
        var forms = await _db.ApplicationForms.Where(f => f.ApplicationId == applicationId)
            .OrderBy(f => f.Route).ThenBy(f => f.FormKey)
            .Select(f => new ApplicationFormSummary(f.Id, f.FormKey, f.Name, f.Route, f.PageUrl, f.Method, f.Action,
                f.IsMultiStep, f.HasCsrfToken, f.FieldCount, f.RequiredFieldCount, f.DependencyCount, f.IsPresent, f.LastSeenAt, f.ChangedAt))
            .ToListAsync(ct);
        return Result<IReadOnlyList<ApplicationFormSummary>>.Success(forms);
    }

    public async Task<Result<DiscoveredFormModel>> GetFormModelAsync(Guid formId, CancellationToken ct = default)
    {
        var form = await _db.ApplicationForms.FirstOrDefaultAsync(f => f.Id == formId, ct);
        if (form is null) return Error.NotFound("The form");
        var model = DiscoveredFormModel.FromJson(form.ModelJson);
        return model is null
            ? Error.Validation("The stored form could not be read; discover the application again.")
            : Result<DiscoveredFormModel>.Success(model);
    }

    public async Task<Result<TestingProfile>> GetProfileAsync(Guid applicationId, CancellationToken ct = default)
    {
        var application = await _db.Applications.FirstOrDefaultAsync(a => a.Id == applicationId, ct);
        if (application is null) return Error.NotFound("The application");
        return Result<TestingProfile>.Success(TestingProfile.FromJson(application.TestingConfigJson));
    }

    public async Task<Result<TestingProfile>> SaveProfileAsync(Guid applicationId, TestingProfile profile, CancellationToken ct = default)
    {
        var application = await _db.Applications.FirstOrDefaultAsync(a => a.Id == applicationId, ct);
        if (application is null) return Error.NotFound("The application");
        var problems = profile.Validate();
        if (problems.Count > 0) return Error.Validation(string.Join(" ", problems));

        application.TestingConfigJson = profile.ToJson();
        application.UpdatedByUserId = _currentUser.UserId;
        await _db.SaveChangesAsync(ct);
        await _audit.LogAsync(AuditAction.ConfigurationChanged, nameof(Domain.Applications.Application), application.Id,
            $"Testing configuration for '{application.Name}' set to {profile.Mode} with {profile.EffectiveCategories().Count} categories.",
            projectId: application.ProjectId, ct: ct);
        return Result<TestingProfile>.Success(profile);
    }

    public async Task<Result<GenerateFormTestsResult>> GenerateAsync(GenerateFormTestsRequest request, CancellationToken ct = default)
    {
        var application = await _db.Applications.FirstOrDefaultAsync(a => a.Id == request.ApplicationId, ct);
        if (application is null) return Error.NotFound("The application");
        var project = await _db.Projects.FirstOrDefaultAsync(p => p.Id == application.ProjectId, ct);
        if (project is null) return Error.NotFound("The project");

        // TSC-005: a form on a page a person removed gets no tests. Wizard chains below still read
        // every form, because reaching step two may mean driving through a removed step one.
        var query = _db.ApplicationForms.Where(f => f.ApplicationId == application.Id && f.IsPresent
            && !_db.ApplicationPages.Any(p => p.Id == f.ApplicationPageId && p.RemovedAt != null));
        if (request.FormIds is { Length: > 0 }) query = query.Where(f => request.FormIds.Contains(f.Id));
        var forms = await query.OrderBy(f => f.Route).ThenBy(f => f.FormKey).ToListAsync(ct);
        // Every page gets page-level tests, so an application whose pages have no forms still
        // has something to test. Pages are designed only when the whole application is asked
        // for, not for a selection of forms.
        var designPages = request.FormIds is { Length: > 0 } ? new List<DesignPage>() : await LoadDesignPagesAsync(application.Id, ct);

        // The wizard chains, built from every form in the application rather than from the
        // selection being regenerated. A wizard's later step is reached by completing the
        // step before it, and regenerating one form of a flow must not lose the chain that
        // makes its tests reachable: a prologue that quietly disappears when somebody
        // regenerates a single form is the kind of difference nobody notices until the
        // suite has been green for a month against a screen nothing reached.
        var chains = await BuildWizardChainsAsync(application.Id, ct);
        if (forms.Count == 0 && designPages.All(p => p.Kind == PageKind.Login))
        {
            return Error.Validation(request.FormIds is { Length: > 0 }
                ? "None of the selected forms is present in the latest discovery."
                : "Discovery has not found any forms in this application yet. Run discovery first; if it has run, the pages it reached have no forms.");
        }

        var profile = TestingProfile.FromJson(application.TestingConfigJson);
        // Only whether credentials exist is needed here; their values go no further than this line.
        var credentials = await _applications.ResolveCredentialsAsync(application, ct);
        var hasCredentials = !string.IsNullOrEmpty(credentials.Username) && !string.IsNullOrEmpty(credentials.Password);
        // The further accounts a test can sign in as. A screen only one of them reached is tested
        // as that account; one reached by an account no longer configured keeps its gap.
        var runnableAccounts = Testing.ExecutionIdentity.ConfiguredAccounts(credentials);
        bool CanRunAs(string? account) => account is { Length: > 0 } && runnableAccounts.Contains(account.Trim());
        var pageIds = forms.Select(f => f.ApplicationPageId).Distinct().ToList();
        var endpoints = await _db.ApiEndpoints.Where(e => e.ApplicationId == application.Id && e.TriggeredByPageId != null && pageIds.Contains(e.TriggeredByPageId.Value))
            .Select(e => new { e.TriggeredByPageId, e.Method, e.UrlTemplate }).ToListAsync(ct);

        var suite = await ResolveSuiteAsync(project.Id, request.SuiteName ?? $"{application.Name} — form tests", ct);
        var warnings = new List<string>();
        var policy = new BrowserActionPolicy(AllowScriptExecution: false, AllowXPathLocators: true,
            (string url, out string reason) => { reason = string.Empty; return true; });

        var existing = await _db.TestCases
            .Where(tc => tc.ProjectId == project.Id && tc.ApplicationId == application.Id && tc.GenerationKey != null)
            .Include(tc => tc.Steps).ThenInclude(s => s.Assertions)
            .ToListAsync(ct);
        var byKey = existing.ToDictionary(tc => tc.GenerationKey!, StringComparer.Ordinal);
        var reference = await NextReferenceNumberAsync(project.Id, ct);
        var formIds = forms.Select(f => f.Id).ToList();

        // Gaps and findings are derived state: rebuilt for the forms generated now.
        //
        // Scoped to the gaps this engine owns. The clause used to take every gap on the
        // application with no form attached, which was safe while this engine was the only
        // thing that produced one. Discovery now records a gap per state-changing link it
        // refused to follow — no form, because a link has none — and a design run deleted
        // every one of them, silently, between the crawl that found them and the report that
        // should have shown them.
        _db.CoverageGaps.RemoveRange(await _db.CoverageGaps.Where(g => g.ApplicationId == application.Id
            && g.Source == CoverageGapSources.FormEngine
            && (g.ApplicationFormId == null || formIds.Contains(g.ApplicationFormId.Value))).ToListAsync(ct));
        _db.FormFindings.RemoveRange(await _db.FormFindings.Where(f => formIds.Contains(f.ApplicationFormId)).ToListAsync(ct));
        var tasks = await _db.HumanVerificationTasks.Where(t => t.ApplicationId == application.Id && t.GenerationKey != null).ToListAsync(ct);
        var tasksByKey = tasks.ToDictionary(t => t.GenerationKey!, StringComparer.Ordinal);

        // What each form's page says about the state of the record on it.
        //
        // Read from the short text discovery recorded — a status badge, a chip, a heading —
        // because a state-transition test cannot be designed without knowing the state the
        // record is actually in. Long text is not a state: a paragraph that happens to
        // contain "cancelled" is prose, and designing a test from it would produce a check
        // whose premise fails on every run.
        var stateWordsByPage = (await _db.ApplicationElements.AsNoTracking()
                .Where(e => pageIds.Contains(e.ApplicationPageId) && e.IsVisible
                            && e.AccessibleName != null && e.AccessibleName != "")
                .Select(e => new { e.ApplicationPageId, e.AccessibleName })
                .ToListAsync(ct))
            .Where(e => e.AccessibleName!.Length <= 24)
            .GroupBy(e => e.ApplicationPageId)
            .ToDictionary(
                group => group.Key,
                group => (IReadOnlyList<string>)group
                    .Select(e => e.AccessibleName!.Trim())
                    .Distinct(StringComparer.OrdinalIgnoreCase)
                    .ToList());

        int created = 0, updated = 0, unchanged = 0, deprecated = 0, leftAsEdited = 0, gapCount = 0, taskCount = 0, findingCount = 0;
        var perForm = new List<FormGenerationSummary>();
        var designedKeys = new HashSet<string>(StringComparer.Ordinal);

        var statedRules = BusinessRuleFile.Blocks(application.BusinessRules);
        var pastDefects = OwnerExpectations.Parse(application.BusinessRules).PastDefects;
        var pastDefectLinesUsed = new HashSet<string>(StringComparer.Ordinal);
        // A form may only say its screen's stated rules are tested where the page designer will
        // actually test them: a page this run designs, not the sign-in page, and not one only
        // another account reached, which gets a gap instead of tests. Where that is not known —
        // a regeneration of chosen forms designs no pages — the form keeps the plain advice,
        // because a gap that understates coverage is honest and one that overstates it is not.
        var routesWithRuleTests = designPages
            .Where(p => p.Kind != PageKind.Login && (string.IsNullOrEmpty(p.ReachedAsAccount) || CanRunAs(p.ReachedAsAccount)))
            .Select(p => p.Route)
            .ToHashSet(StringComparer.Ordinal);
        // Read from the pages themselves rather than from designPages, which is empty when only
        // chosen forms are regenerated: whether a screen refuses the execution identity does not
        // depend on what else is being designed.
        var formPageIds = forms.Select(f => f.ApplicationPageId).Distinct().ToList();
        var reachedOnlyAs = await _db.ApplicationPages
            .Where(p => formPageIds.Contains(p.Id) && p.ReachedAsAccount != null)
            .Select(p => new { p.Id, p.ReachedAsAccount })
            .ToDictionaryAsync(p => p.Id, p => p.ReachedAsAccount!, ct);
        foreach (var form in forms)
        {
            var model = DiscoveredFormModel.FromJson(form.ModelJson);
            if (model is null)
            {
                warnings.Add($"The stored model of {form.Name} ({form.Route}) could not be read; discover the application again.");
                continue;
            }

            var design = FormTestDesigner.Design(new FormDesignContext(
                form.Id, model, form.PageUrl, form.Route, FormName(form, model), hasCredentials,
                endpoints.Where(e => e.TriggeredByPageId == form.ApplicationPageId).Select(e => new CorrelatedEndpoint(e.Method, e.UrlTemplate)).ToList(),
                profile,
                stateWordsByPage.TryGetValue(form.ApplicationPageId, out var words) ? words : Array.Empty<string>(),
                chains.StepsLeadingTo.TryGetValue(form.Id, out var leadingTo) ? leadingTo : null,
                routesWithRuleTests.Contains(form.Route)
                    ? BusinessRuleFile.For(statedRules, form.Route).Select(rule => rule.Id).ToList()
                    : null,
                reachedOnlyAs.TryGetValue(form.ApplicationPageId, out var onlyAs) ? onlyAs : null,
                CanRunAs(onlyAs),
                project.Domain,
                BusinessRuleFile.For(statedRules, form.Route).SelectMany(BusinessRuleFile.AcceptedValues).ToList(),
                pastDefects));

            pastDefectLinesUsed.UnionWith(design.Tests.SelectMany(t => t.CoverageKeys).Where(k => k.StartsWith("past-defect:", StringComparison.Ordinal)));
            var formTests = 0;
            foreach (var designed in design.Tests)
            {
                var invalid = Invalid(designed, policy);
                if (invalid is not null)
                {
                    // Never stored as a test that would fail for a reason the platform already
                    // knows; recorded as a gap, so the omission is visible.
                    warnings.Add($"{designed.Name}: not stored, a step is not executable ({invalid}).");
                    _db.CoverageGaps.Add(NewGap(project.Id, application.Id, form.Id, new DesignedGap(designed.Category, designed.FieldKey,
                        designed.Name, $"The designed test could not be expressed as executable steps: {invalid}", "Report this as a QA NXT defect.", CoverageGapStatus.NotCovered)));
                    gapCount++;
                    continue;
                }

                designedKeys.Add(designed.Key);
                formTests++;
                if (byKey.TryGetValue(designed.Key, out var testCase))
                {
                    switch (Reconcile(testCase, designed, form.Id))
                    {
                        case Outcome.Unchanged: unchanged++; break;
                        case Outcome.Updated: updated++; break;
                        case Outcome.LeftAsEdited: leftAsEdited++; break;
                    }
                }
                else
                {
                    testCase = NewTestCase(designed, suite, project.Id, application.Id, form.Id, $"TC-{reference++:0000}");
                    _db.TestCases.Add(testCase);
                    WriteSteps(testCase, designed);
                    byKey[designed.Key] = testCase;
                    created++;
                }
            }

            foreach (var gap in design.Gaps)
            {
                _db.CoverageGaps.Add(NewGap(project.Id, application.Id, form.Id, gap));
                gapCount++;
            }

            foreach (var task in design.HumanTasks)
            {
                taskCount++;
                if (tasksByKey.TryGetValue(task.Key, out var existingTask))
                {
                    existingTask.Title = task.Title;
                    existingTask.Reason = task.Reason;
                    existingTask.Steps = task.Steps;
                    existingTask.ExpectedResult = task.Expected;
                    continue;
                }
                var newTask = new HumanVerificationTask
                {
                    ProjectId = project.Id, ApplicationId = application.Id, ApplicationFormId = form.Id,
                    Title = task.Title, Category = task.Category, Reason = task.Reason, Steps = task.Steps,
                    ExpectedResult = task.Expected, Origin = "generated", GenerationKey = task.Key, CreatedAt = _clock.UtcNow
                };
                _db.HumanVerificationTasks.Add(newTask);
                tasksByKey[task.Key] = newTask;
            }

            foreach (var finding in design.Findings)
            {
                _db.FormFindings.Add(new FormFinding
                {
                    ApplicationId = application.Id, ApplicationFormId = form.Id, Kind = finding.Kind, Code = finding.Code,
                    FieldKey = finding.FieldKey, Message = Truncate(finding.Message, 1000), Severity = finding.Severity, CreatedAt = _clock.UtcNow
                });
                findingCount++;
            }

            perForm.Add(new FormGenerationSummary(form.Id, FormName(form, model), form.Route, model.Fields.Count, formTests,
                design.Gaps.Count, design.HumanTasks.Count, design.Findings.Count,
                design.Tests.GroupBy(t => TestingProfile.CategoryKey(t.Category)).ToDictionary(g => g.Key, g => g.Count()),
                profile.EffectiveCategories().Where(c => !design.Applicable.Contains(c)).Select(TestingProfile.CategoryKey).ToList()));
        }

        // Tests made for these forms that the design no longer contains: the field or the
        // rule is gone. Deprecated, never deleted.
        foreach (var testCase in existing.Where(tc => tc.ApplicationFormId is { } id && formIds.Contains(id) && !designedKeys.Contains(tc.GenerationKey!)
                     && tc.Lifecycle is TestCaseLifecycle.Active or TestCaseLifecycle.Draft && tc.Source == TestCaseSource.RuleGenerated))
        {
            Snapshot(testCase, "Deprecated: the form no longer has what this test checked.");
            testCase.SetLifecycle(TestCaseLifecycle.Deprecated);
            deprecated++;
        }

        // ---- Every page, with or without a form ----------------------------------------
        var perPage = new List<PageGenerationSummary>();
        var pageTests = 0;
        var drafted = 0;
        if (designPages.Count > 0)
        {
            var hasSignIn = application.AuthStrategy != AuthenticationStrategy.None;
            var signInNames = designPages.Where(p => p.Kind == PageKind.Login)
                .SelectMany(p => p.Elements).Select(e => e.Name.Trim()).ToHashSet(StringComparer.OrdinalIgnoreCase);
            var paths = await NavigationPathsAsync(application.Id, designPages, ct);
            // Why a page has no path, where the crawl's own record says: a click whose control
            // was not named, or a click from the sign-in page.
            var loginPageIds = designPages.Where(p => p.Kind == PageKind.Login).Select(p => p.Id).ToHashSet();
            var clickedInto = await _db.PageTransitions.Where(t => t.ApplicationId == application.Id)
                .Select(t => new { t.FromPageId, t.ToPageId, t.TriggerElementId }).ToListAsync(ct);
            var clickedFromSignIn = clickedInto.Where(t => loginPageIds.Contains(t.FromPageId)).Select(t => t.ToPageId).ToHashSet();
            var clickedUnnamed = clickedInto.Where(t => !loginPageIds.Contains(t.FromPageId) && t.TriggerElementId == null)
                .Select(t => t.ToPageId).ToHashSet();
            var submittedInto = await SubmitControlsAsync(
                clickedInto.Where(t => t.TriggerElementId != null).Select(t => t.TriggerElementId!.Value), ct);
            var reachedBySubmitting = clickedInto
                .Where(t => t.TriggerElementId is { } trigger && submittedInto.Contains(trigger))
                .Select(t => t.ToPageId).ToHashSet();
            // Read once for the whole application rather than per page: the file is the same
            // file, and re-reading it 137 times would be the only expensive thing about it.
            var businessRules = statedRules;
            var designedPageKeys = new HashSet<string>(StringComparer.Ordinal);

            foreach (var page in designPages.Where(p => p.Kind != PageKind.Login))
            {
                var path = paths.TryGetValue(page.Id, out var found) ? found : Array.Empty<NavigationHop>();
                var design = PageTestDesigner.Design(
                    new PageDesignContext(page, path, hasSignIn, signInNames, profile, businessRules,
                        path.Count > 0 ? NoPathBecause.ReachedByAddress
                            : clickedFromSignIn.Contains(page.Id) ? NoPathBecause.ClickedFromSignIn
                            : reachedBySubmitting.Contains(page.Id) ? NoPathBecause.ReachedBySubmittingAForm
                            : clickedUnnamed.Contains(page.Id) ? NoPathBecause.ControlNotIdentified
                            : NoPathBecause.ReachedByAddress,
                        CanRunAs(page.ReachedAsAccount),
                        designPages.Where(p => p.Kind != PageKind.Login).Select(p => (p.Route, p.Title)).ToList(),
                        chains.StepsLeadingToPage is { } toPage && toPage.TryGetValue(WizardChain.VisitKey(page.Url), out var journey) ? journey : null));
                if (profile.PageChecksAsEachAccount)
                    design = design with { Tests = design.Tests.Concat(PageTestDesigner.AsEachAccount(design, page, CanRunAs)).ToList() };
                var made = 0;
                foreach (var designed in design.Tests)
                {
                    var invalid = Invalid(designed, policy);
                    if (invalid is not null)
                    {
                        warnings.Add($"{designed.Name}: not stored, a step is not executable ({invalid}).");
                        continue;
                    }
                    designedPageKeys.Add(designed.Key);
                    made++;
                    if (byKey.TryGetValue(designed.Key, out var testCase))
                    {
                        switch (Reconcile(testCase, designed, null))
                        {
                            case Outcome.Unchanged: unchanged++; break;
                            case Outcome.Updated: updated++; break;
                            case Outcome.LeftAsEdited: leftAsEdited++; break;
                        }
                    }
                    else
                    {
                        testCase = NewTestCase(designed, suite, project.Id, application.Id, null, $"TC-{reference++:0000}");
                        if (FiledAsDraft(profile, designed))
                        {
                            testCase.SetLifecycle(TestCaseLifecycle.Draft);
                            drafted++;
                        }
                        _db.TestCases.Add(testCase);
                        WriteSteps(testCase, designed);
                        byKey[designed.Key] = testCase;
                        created++;
                    }
                }
                foreach (var gap in design.Gaps)
                {
                    _db.CoverageGaps.Add(NewGap(project.Id, application.Id, null, gap));
                    gapCount++;
                }
                pageTests += made;
                perPage.Add(new PageGenerationSummary(page.Id, PageTestDesigner.PageName(page), page.Route, made, path.Count > 0,
                    design.Tests.GroupBy(t => TestingProfile.CategoryKey(t.Category)).ToDictionary(g => g.Key, g => g.Count())));
            }

            // A page discovery no longer finds keeps its tests, deprecated, never deleted.
            foreach (var testCase in existing.Where(tc => tc.GenerationKey!.StartsWith("page:", StringComparison.Ordinal)
                         && !designedPageKeys.Contains(tc.GenerationKey!)
                         && tc.Lifecycle is TestCaseLifecycle.Active or TestCaseLifecycle.Draft && tc.Source == TestCaseSource.RuleGenerated))
            {
                Snapshot(testCase, "Deprecated: the page, or what this test checked on it, is no longer found.");
                testCase.SetLifecycle(TestCaseLifecycle.Deprecated);
                deprecated++;
            }
        }

        // ---- What the owner stated in the business-rules file beyond its rules -------------
        // Landing pages, who may open what, a known search, the critical flow. Designed only on a
        // whole-application generation, like the page suites, because they are about the
        // application rather than about any one form.
        if (designPages.Count > 0)
        {
            var statements = OwnerExpectations.Parse(application.BusinessRules);
            var owner = OwnerExpectations.Plan(statements, application.BaseUrl,
                application.AuthStrategy != AuthenticationStrategy.None, runnableAccounts, credentials.Username);
            var designedOwnerKeys = new HashSet<string>(StringComparer.Ordinal);
            var ownerTests = owner.Tests.ToList();
            if (statements.Explores.Count == 0) ownerTests.Add(OwnerExpectations.Walk(application.BaseUrl, "/", 25, 1, null));
            // FUN-006, SMK-005, DEP-012, MOB-015: asked once of the whole application. The
            // environment is the project's own one whose address is this application's host.
            var host = Uri.TryCreate(application.BaseUrl, UriKind.Absolute, out var appUri) ? appUri.Authority : null;
            var environments = await _db.Environments.Where(e => e.ProjectId == application.ProjectId).Select(e => new { e.BaseUrl, e.Kind, e.IsProduction }).ToListAsync(ct);
            var environment = environments.FirstOrDefault(e => host is not null && Uri.TryCreate(e.BaseUrl, UriKind.Absolute, out var u) && string.Equals(u.Authority, host, StringComparison.OrdinalIgnoreCase));
            ownerTests.AddRange(SiteChecks.Tests(application.BaseUrl,
                environment is null ? null : environment.IsProduction ? EnvironmentKind.Production : environment.Kind,
                statements.Healths.FirstOrDefault()?.Path, profile, statements.ResponseTimes,
                (application.ObservedSocketPaths ?? string.Empty).Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries),
                // Screens a person works in, signed-in ones first: where a live connection is most likely opened.
                designPages.Where(p => p.Kind != PageKind.Login && p.HttpStatus is null or (>= 200 and < 300))
                    .OrderByDescending(p => p.RequiresAuthentication).Select(p => p.Url).Take(8).ToList(),
                statements.Site));
            foreach (var designed in ownerTests)
            {
                if (Invalid(designed, policy) is { } invalid)
                {
                    warnings.Add($"{designed.Name}: not stored, a step is not executable ({invalid}).");
                    continue;
                }
                designedOwnerKeys.Add(designed.Key);
                if (byKey.TryGetValue(designed.Key, out var testCase))
                {
                    switch (Reconcile(testCase, designed, null))
                    {
                        case Outcome.Unchanged: unchanged++; break;
                        case Outcome.Updated: updated++; break;
                        case Outcome.LeftAsEdited: leftAsEdited++; break;
                    }
                }
                else
                {
                    testCase = NewTestCase(designed, suite, project.Id, application.Id, null, $"TC-{reference++:0000}");
                    _db.TestCases.Add(testCase);
                    WriteSteps(testCase, designed);
                    byKey[designed.Key] = testCase;
                    created++;
                }
            }
            foreach (var testCase in existing.Where(tc => tc.GenerationKey!.StartsWith("owner:", StringComparison.Ordinal)
                         && !designedOwnerKeys.Contains(tc.GenerationKey!)
                         && tc.Lifecycle is TestCaseLifecycle.Active or TestCaseLifecycle.Draft && tc.Source == TestCaseSource.RuleGenerated))
            {
                Snapshot(testCase, "Deprecated: the owner no longer states what this test checked.");
                testCase.SetLifecycle(TestCaseLifecycle.Deprecated);
                deprecated++;
            }
            var ownerGaps = owner.Gaps.ToList();
            // UAT-005: what the business's own policies are is the owner's to state; a policy every
            // business in the domain has, and no stated rule mentions, is a check nobody runs.
            var domainLabel = QaNxt.Domain.Projects.BusinessDomains.LabelOf(project.Domain);
            foreach (var topic in DomainKnowledge.UnstatedPolicies(project.Domain, application.BusinessRules))
                ownerGaps.Add(new DesignedGap(TestCategory.Functional, null, $"the {domainLabel?.ToLowerInvariant()} policy on {topic.Topic}",
                    $"Needs review: every {domainLabel?.ToLowerInvariant()} application has a policy on {topic.Topic}, and no stated rule mentions it, so it is not checked.",
                    $"State it in the business rules (for example: {topic.Example}), or confirm with the owner that it does not apply.", CoverageGapStatus.HumanRequired));
            // EXP-011: a past defect whose kind of field no designed form carries is recorded and
            // asks nothing; saying so lets the owner correct the words or see the field has gone.
            foreach (var defect in pastDefects.Where(d => !pastDefectLinesUsed.Contains($"past-defect:{d.Line}")))
                ownerGaps.Add(new DesignedGap(TestCategory.Validation, null, $"the past defect on line {defect.Line} (\"{defect.Component}\")",
                    $"No field on the forms designed in this generation carries every word of \"{defect.Component}\", so the defect it records is not asked again.",
                    "Use the words the field is labelled or named by, or remove the line if the field is gone.", CoverageGapStatus.NotCovered));
            // E2E-001: a critical flow, or an alternative of one, is only as good as what it checks
            // at the end. A recording of what to do, with nothing stated about what should then be
            // true, passes on any outcome that does not throw.
            async Task FinalResultGap(TestCase recording, string recordingName, string kind)
            {
                var steps = await _db.TestSteps.Where(st => st.TestCaseId == recording.Id).OrderBy(st => st.Order)
                    .Select(st => new { st.Action, st.Description }).ToListAsync(ct);
                var lastCheck = steps.FindLastIndex(st => BrowserActionVerbs.IsAssertion(st.Action));
                var lastAction = steps.FindLastIndex(st => !BrowserActionVerbs.IsAssertion(st.Action));
                if (steps.Count == 0 || (lastCheck >= 0 && lastAction < lastCheck)) return;
                var uncheckedAtEnd = steps.Skip(lastCheck + 1).Count(st => !BrowserActionVerbs.IsAssertion(st.Action));
                ownerGaps.Add(new DesignedGap(TestCategory.Workflow, null, $"the expected final result of the {kind} \"{recordingName}\"",
                    lastCheck < 0
                        ? $"Needs review: the {kind} \"{recordingName}\" records {Say.Count(steps.Count, "step")} and checks nothing, so it passes whatever the application ends up showing."
                        : $"Needs review: the {kind} \"{recordingName}\" checks nothing after its last step, \"{steps[lastAction].Description}\" ({Say.Count(uncheckedAtEnd, "step")} unchecked at the end), so its final result is not stated.",
                    "Add a check at the end of the recording for what must be true when the flow is done: the confirmation, the status, the figure.", CoverageGapStatus.NotCovered));
            }
            // The critical flow is a test a person recorded. Naming it marks it to run in every
            // smoke and regression selection; nothing else about it changes.
            foreach (var name in owner.CriticalTests)
            {
                var named = await _db.TestCases.Where(tc => tc.ProjectId == project.Id && tc.Lifecycle != TestCaseLifecycle.Deprecated
                        && tc.Name.ToLower() == name.ToLower()).ToListAsync(ct);
                if (named.Count != 1)
                {
                    ownerGaps.Add(new DesignedGap(TestCategory.Workflow, null, $"the critical flow \"{name}\"",
                        named.Count == 0 ? $"No test in this project is called \"{name}\", so the critical flow is not marked to run."
                            : $"{named.Count} tests are called \"{name}\", and which one is the critical flow cannot be told.",
                        "Record the flow under that name, or correct the name on the critical line.", CoverageGapStatus.NotCovered));
                    continue;
                }
                var flow = named[0];
                var tags = flow.Tags.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();
                var changed = false;
                foreach (var tag in new[] { "critical", "smoke" })
                    if (!tags.Contains(tag, StringComparer.OrdinalIgnoreCase)) { tags.Add(tag); changed = true; }
                if (flow.Priority != TestPriority.Critical) { flow.Priority = TestPriority.Critical; changed = true; }
                if (changed) { flow.Tags = string.Join(",", tags); updated++; }

                await FinalResultGap(flow, name, "critical flow");
            }
            // E2E-003: an alternative or failure path of a critical flow runs with it.
            foreach (var alternative in owner.AlternativeTests)
            {
                var named = await _db.TestCases.Where(tc => tc.ProjectId == project.Id && tc.Lifecycle != TestCaseLifecycle.Deprecated
                        && tc.Name.ToLower() == alternative.Name.ToLower()).ToListAsync(ct);
                if (named.Count != 1)
                {
                    ownerGaps.Add(new DesignedGap(TestCategory.Workflow, null, $"the alternative path \"{alternative.Name}\"",
                        named.Count == 0 ? $"No test in this project is called \"{alternative.Name}\", so the alternative of \"{alternative.For}\" is not marked to run."
                            : $"{named.Count} tests are called \"{alternative.Name}\", and which one is the alternative cannot be told.",
                        "Record the path under that name, or correct the name on the alternative line.", CoverageGapStatus.NotCovered));
                    continue;
                }
                var path = named[0];
                var tags = path.Tags.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();
                var changed = false;
                foreach (var tag in new[] { "critical", "alternative-path" })
                    if (!tags.Contains(tag, StringComparer.OrdinalIgnoreCase)) { tags.Add(tag); changed = true; }
                if (path.Priority is not (TestPriority.Critical or TestPriority.High)) { path.Priority = TestPriority.High; changed = true; }
                if (changed) { path.Tags = string.Join(",", tags); updated++; }
                await FinalResultGap(path, alternative.Name, "alternative path");
            }
            foreach (var gap in ownerGaps)
            {
                _db.CoverageGaps.Add(NewGap(project.Id, application.Id, null, gap));
                gapCount++;
            }
        }

        // Things no form-level design can cover, said once per application.
        foreach (var gap in ApplicationGaps(profile))
        {
            _db.CoverageGaps.Add(NewGap(project.Id, application.Id, null, gap));
            gapCount++;
        }

        await _db.SaveChangesAsync(ct);

        if (leftAsEdited > 0)
            warnings.Add($"{Say.CountWas(leftAsEdited, "test")} edited by a person and the form has changed since. They were left as edited; review them against the form.");
        if (deprecated > 0)
            warnings.Add($"{Say.CountWas(deprecated, "generated test")} deprecated because what they tested is no longer on the form.");
        if (drafted > 0)
            warnings.Add($"{Say.CountWas(drafted, "journey")} inferred from discovery's click paths and filed as drafts. Confirm, edit or reject each in the test repository (Lifecycle: Draft); a draft does not run or count until it is confirmed.");

        await _audit.LogAsync(AuditAction.TestCaseCreated, nameof(TestSuite), suite.Id,
            $"Test generation for '{application.Name}': {Say.Count(forms.Count, "form")}, {Say.Count(perPage.Count, "page")}, {created} created, {updated} updated, {deprecated} deprecated, {Say.Count(gapCount, "gap")}. Deterministic engine; no AI.",
            projectId: project.Id, ct: ct);

        _logger.LogInformation("Generated form tests for {Application}: {Forms} forms, {Created} created, {Updated} updated, {Gaps} gaps",
            application.Id, forms.Count, created, updated, gapCount);

        return Result<GenerateFormTestsResult>.Success(new GenerateFormTestsResult(suite.Id, suite.Name, forms.Count, created, updated, unchanged, deprecated, leftAsEdited,
            gapCount, taskCount, findingCount, UsedAi: false, Engine: "QA NXT form and page test engine (deterministic)", perForm, warnings,
            perPage.Count, pageTests, perPage));
    }

    /// <summary>Every discovered page with its elements and the locators discovery recorded.</summary>
    private async Task<List<DesignPage>> LoadDesignPagesAsync(Guid applicationId, CancellationToken ct)
    {
        var pages = await _db.ApplicationPages.Active().Where(p => p.ApplicationId == applicationId)
            .OrderBy(p => p.Depth).ThenBy(p => p.Route)
            .Select(p => new { p.Id, p.Url, p.Route, p.Title, p.Kind, p.RequiresAuthentication, p.HttpStatus, p.ReachedAsAccount, p.ControlsOfferedByAccountJson })
            .ToListAsync(ct);
        var ids = pages.Select(p => p.Id).ToList();
        var elements = await _db.ApplicationElements.Where(e => ids.Contains(e.ApplicationPageId) && e.PreferredLocatorJson != null)
            .Select(e => new { e.Id, e.ApplicationPageId, e.Kind, e.AccessibleName, e.Text, e.Label, e.Name, e.IsVisible, e.IsEnabled, e.PreferredLocatorJson })
            .ToListAsync(ct);
        var byPage = elements.GroupBy(e => e.ApplicationPageId).ToDictionary(g => g.Key, g => g
            .Select(e => (e, locator: LocatorDescriptor.FromJson(e.PreferredLocatorJson)))
            .Where(x => x.locator is not null)
            .Select(x => new DesignElement(x.e.Id, x.e.Kind, (x.e.AccessibleName ?? x.e.Text ?? x.e.Label ?? string.Empty).Trim(), x.e.IsVisible, x.locator!,
                string.IsNullOrWhiteSpace(x.e.Name) ? null : x.e.Name.Trim(), x.e.IsEnabled))
            .ToList());
        return pages.Select(p => new DesignPage(p.Id, p.Url, p.Route, p.Title, p.Kind, p.RequiresAuthentication, p.HttpStatus,
            byPage.TryGetValue(p.Id, out var list) ? list : new List<DesignElement>(), p.ReachedAsAccount,
            AccountsIn(p.ControlsOfferedByAccountJson))).ToList();
    }

    /// <summary>The accounts named in a page's per-account control reading; empty when it was not
    /// read or cannot be parsed.</summary>
    public static IReadOnlyList<string> AccountsIn(string? controlsByAccountJson)
    {
        if (string.IsNullOrWhiteSpace(controlsByAccountJson)) return Array.Empty<string>();
        try
        {
            return System.Text.Json.JsonSerializer.Deserialize<Dictionary<string, List<string>>>(controlsByAccountJson)?.Keys.ToList()
                   ?? (IReadOnlyList<string>)Array.Empty<string>();
        }
        catch (System.Text.Json.JsonException) { return Array.Empty<string>(); }
    }

    /// <summary>E2E-014: whether a newly designed test is a journey inferred from a click path that
    /// the owner asked to confirm before it counts. Only new tests: one already confirmed, edited
    /// or rejected keeps the lifecycle a person gave it.</summary>
    public static bool FiledAsDraft(TestingProfile profile, DesignedTest designed)
        => profile.ConfirmInferredJourneys && designed.Category == TestCategory.Workflow
           && designed.Technique == PageTestDesigner.InferredJourneyTechnique;

    /// <summary>For each page, the clicks discovery made to reach it from the first page it
    /// saw after signing in: the page it was found from, and the control pressed there, back
    /// to a page reached by its address. A step whose control was not recorded ends the path.</summary>
    private async Task<Dictionary<Guid, IReadOnlyList<NavigationHop>>> NavigationPathsAsync(Guid applicationId, List<DesignPage> pages, CancellationToken ct)
    {
        var parents = await _db.ApplicationPages.Where(p => p.ApplicationId == applicationId && p.ParentPageId != null)
            .Select(p => new { p.Id, Parent = p.ParentPageId!.Value }).ToDictionaryAsync(p => p.Id, p => p.Parent, ct);
        var triggers = (await _db.PageTransitions.Where(t => t.ApplicationId == applicationId && t.TriggerElementId != null)
                .Select(t => new { t.FromPageId, t.ToPageId, Trigger = t.TriggerElementId!.Value, t.TimesObserved }).ToListAsync(ct))
            .GroupBy(t => (t.FromPageId, t.ToPageId))
            .ToDictionary(g => g.Key, g => g.OrderByDescending(t => t.TimesObserved).First().Trigger);
        var byId = pages.ToDictionary(p => p.Id);
        var submits = await SubmitControlsAsync(triggers.Values, ct);

        var paths = new Dictionary<Guid, IReadOnlyList<NavigationHop>>();
        foreach (var page in pages)
        {
            var hops = new List<NavigationHop>();
            var current = page;
            var seen = new HashSet<Guid> { page.Id };
            while (hops.Count < 8 && parents.TryGetValue(current.Id, out var parentId) && byId.TryGetValue(parentId, out var parent)
                   && parent.Kind != PageKind.Login && seen.Add(parentId)
                   && triggers.TryGetValue((parentId, current.Id), out var triggerId)
                   // A click path can press a button; it cannot fill the form behind it. The demo
                   // bank's wizard paths pressed step one's Continue with the payee still unchosen,
                   // the required field held the page where it was, and the next assertion was made
                   // on the wrong screen. Where a hop is a form's submit, the path starts after it.
                   && !submits.Contains(triggerId)
                   && parent.Elements.FirstOrDefault(e => e.Id == triggerId) is { } control && control.Name.Length > 0)
            {
                hops.Insert(0, new NavigationHop(parent, control, current));
                current = parent;
            }
            paths[page.Id] = hops;
        }
        return paths;
    }

    /// <summary>Which of these controls submit a form: buttons inside one whose type is submit,
    /// or unstated, which is what a button in a form defaults to.</summary>
    private async Task<HashSet<Guid>> SubmitControlsAsync(IEnumerable<Guid> controlIds, CancellationToken ct)
    {
        var ids = controlIds.Distinct().ToList();
        var buttons = await _db.ApplicationElements
            .Where(e => ids.Contains(e.Id) && e.Kind == ElementKind.Button)
            .Select(e => new { e.Id, e.Type, e.ParentSignature })
            .ToListAsync(ct);
        return buttons
            .Where(b => (string.IsNullOrEmpty(b.Type) || b.Type.Equals("submit", StringComparison.OrdinalIgnoreCase))
                        && b.ParentSignature is { } parent && parent.StartsWith("form", StringComparison.OrdinalIgnoreCase))
            .Select(b => b.Id)
            .ToHashSet();
    }

    private static string FormName(ApplicationForm form, DiscoveredFormModel model)
        => string.IsNullOrWhiteSpace(model.Name) ? form.Route : model.Name;

    private static IEnumerable<DesignedGap> ApplicationGaps(TestingProfile profile)
    {
        if (profile.Includes(TestCategory.Performance))
            yield return new DesignedGap(TestCategory.Performance, null, "load, stress, spike and endurance testing",
                "These need many concurrent virtual users over time. The browser worker measures single-user response times; it is not a load generator.",
                "Use a load-testing tool (k6, Gatling, JMeter) against the endpoints listed under API.", CoverageGapStatus.Unsupported);
        if (profile.Includes(TestCategory.Workflow))
            yield return new DesignedGap(TestCategory.Workflow, null, "journeys across several forms",
                "End-to-end workflows are taken from recorded journeys. They are not inferred from discovery, because the order of real business steps is not visible in the page.",
                "Record the application's key journeys with the browser extension.", CoverageGapStatus.PartiallyCovered);
    }

    // ---- Persistence helpers -------------------------------------------------------

    private enum Outcome { Unchanged, Updated, LeftAsEdited }

    /// <summary>Brings an existing generated test in line with its design, unless a person
    /// has edited it.</summary>
    /// <summary>
    /// Reads every form in the application and joins the ones that are steps of a wizard
    /// spread across addresses. See <see cref="WizardChain"/> for what it will and will not
    /// join; what it refuses it names, and those names are written to the run's warnings so
    /// a flow that was not driven says why.
    /// </summary>
    private async Task<WizardChains> BuildWizardChainsAsync(Guid applicationId, CancellationToken ct)
    {
        var all = await _db.ApplicationForms
            .Where(f => f.ApplicationId == applicationId && f.IsPresent)
            .Select(f => new { f.Id, f.PageUrl, f.Name, f.ModelJson })
            .ToListAsync(ct);

        var steps = new List<WizardStep>();
        foreach (var form in all)
        {
            var model = DiscoveredFormModel.FromJson(form.ModelJson);
            if (model is null) continue;
            steps.Add(new WizardStep(form.Id, form.PageUrl, form.Name, model));
        }

        return WizardChain.Build(steps);
    }

    private Outcome Reconcile(TestCase testCase, DesignedTest designed, Guid? formId)
    {
        var current = StoredFingerprint(testCase);
        var wanted = DesignedFingerprint(designed);

        testCase.ApplicationFormId = formId;
        testCase.CoverageKeysJson = JsonSerializer.Serialize(designed.CoverageKeys);
        if (current == wanted) return Outcome.Unchanged;
        if (testCase.UpdatedByUserId is not null) return Outcome.LeftAsEdited;

        Snapshot(testCase, "Regenerated: the discovered form changed.");
        foreach (var step in testCase.Steps.ToList())
        {
            _db.Assertions.RemoveRange(step.Assertions);
            _db.TestSteps.Remove(step);
        }
        testCase.Steps.Clear();
        ApplyMetadata(testCase, designed);
        testCase.Version++;
        WriteSteps(testCase, designed);
        if (testCase.Lifecycle == TestCaseLifecycle.Deprecated) testCase.SetLifecycle(TestCaseLifecycle.Active);
        return Outcome.Updated;
    }

    // Steps and their assertions, with locators compared as canonical JSON: the columns are
    // jsonb, which stores keys in its own order, so the text read back never equals the text
    // written and every regeneration would otherwise look like a change.
    private static string StoredFingerprint(TestCase testCase)
        => string.Join("\n", testCase.Steps.OrderBy(s => s.Order).Select(s =>
            StepLine(s.Action, s.TargetJson, s.Value, s.Url) + string.Concat(s.Assertions
                .OrderBy(a => a.Type).ThenBy(a => a.Negate)
                .Select(a => AssertionLine(a.Type, a.TargetJson, a.ExpectedValue, a.AttributeName, a.Negate)))));

    private static string DesignedFingerprint(DesignedTest designed)
        => string.Join("\n", designed.Steps.Select(s =>
        {
            var target = s.Target?.ToJson();
            var assertions = new List<(AssertionType Type, string? Expected, string? Attribute, bool Negate)>();
            if (AssertionFor(s.Action) is { } verdict)
                assertions.Add((verdict, s.Expected ?? (s.Action == BrowserActionType.AssertCount ? s.Count?.ToString() : null), s.Attribute, false));
            if (s.ExtraAssertion is { } extra) assertions.Add((extra, s.ExtraExpected, null, s.ExtraNegate));
            return StepLine(s.Action, target, s.Value is null ? null : Truncate(s.Value, 4000), s.Url is null ? null : Truncate(s.Url, 2048))
                + string.Concat(assertions.OrderBy(a => a.Type).ThenBy(a => a.Negate)
                    .Select(a => AssertionLine(a.Type, target, a.Expected, a.Attribute, a.Negate)));
        }));

    private static string StepLine(BrowserActionType action, string? target, string? value, string? url)
        => $"{action}|{CanonicalJson(target)}|{value}|{url}";

    private static string AssertionLine(AssertionType type, string? target, string? expected, string? attribute, bool negate)
        => $" [{type}|{CanonicalJson(target)}|{expected}|{attribute}|{negate}]";

    private static string? CanonicalJson(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return null;
        try
        {
            using var document = JsonDocument.Parse(json);
            using var stream = new MemoryStream();
            using (var writer = new Utf8JsonWriter(stream)) Write(document.RootElement, writer);
            return System.Text.Encoding.UTF8.GetString(stream.ToArray());
        }
        catch (JsonException)
        {
            return json;
        }

        static void Write(JsonElement element, Utf8JsonWriter writer)
        {
            switch (element.ValueKind)
            {
                case JsonValueKind.Object:
                    writer.WriteStartObject();
                    foreach (var property in element.EnumerateObject().OrderBy(p => p.Name, StringComparer.Ordinal))
                    {
                        writer.WritePropertyName(property.Name);
                        Write(property.Value, writer);
                    }
                    writer.WriteEndObject();
                    break;
                case JsonValueKind.Array:
                    writer.WriteStartArray();
                    foreach (var item in element.EnumerateArray()) Write(item, writer);
                    writer.WriteEndArray();
                    break;
                default:
                    element.WriteTo(writer);
                    break;
            }
        }
    }

    private void Snapshot(TestCase testCase, string summary)
        => _db.TestCaseVersions.Add(TestCaseHistory.SnapshotOf(testCase, summary, _currentUser.UserId, _clock.UtcNow));

    private TestCase NewTestCase(DesignedTest designed, TestSuite suite, Guid projectId, Guid applicationId, Guid? formId, string reference)
    {
        var testCase = new TestCase
        {
            ProjectId = projectId,
            TestSuiteId = suite.Id,
            ApplicationId = applicationId,
            ApplicationFormId = formId,
            Reference = reference,
            Source = TestCaseSource.RuleGenerated,
            GenerationKey = designed.Key,
            CreatedByUserId = _currentUser.UserId,
            CreatedAt = _clock.UtcNow
        };
        ApplyMetadata(testCase, designed);
        testCase.SetLifecycle(TestCaseLifecycle.Active);
        return testCase;
    }

    private static void ApplyMetadata(TestCase testCase, DesignedTest designed)
    {
        testCase.Name = Truncate(designed.Name, 300);
        testCase.Objective = Truncate(designed.Objective, 2000);
        testCase.Preconditions = Truncate(designed.Preconditions, 2000);
        testCase.ExpectedResults = Truncate(designed.Expected, 4000);
        testCase.Priority = designed.Priority;
        testCase.Risk = designed.Risk;
        testCase.Category = designed.Category;
        testCase.Technique = Truncate(designed.Technique, 120);
        testCase.RunAsAccount = designed.RunAsAccount is null ? null : Truncate(designed.RunAsAccount, 120);
        testCase.FieldKey = designed.FieldKey is null ? null : Truncate(designed.FieldKey, 200);
        testCase.Tags = Truncate(string.Join(',', designed.Tags.Distinct()), 500);
        testCase.CoverageKeysJson = JsonSerializer.Serialize(designed.CoverageKeys);
        testCase.TestDataJson = designed.TestData.Count == 0 ? null : JsonSerializer.Serialize(designed.TestData);
        testCase.EvidenceRequirements = Truncate(designed.EvidenceRequirements, 1000);
        testCase.AutomationStatus = AutomationStatus.Automated;
        testCase.Kind = TestCaseKind.Ui;
    }

    private void WriteSteps(TestCase testCase, DesignedTest designed)
    {
        var order = 1;
        foreach (var step in designed.Steps)
        {
            var testStep = new TestStep
            {
                OrganizationId = testCase.OrganizationId,
                TestCaseId = testCase.Id,
                Order = order++,
                Description = Truncate(step.Description, 1000),
                Action = step.Action,
                TargetJson = step.Target?.ToJson(),
                Value = step.Value is null ? null : Truncate(step.Value, 4000),
                Url = step.Url is null ? null : Truncate(step.Url, 2048),
                CreatedAt = _clock.UtcNow
            };
            _db.TestSteps.Add(testStep);
            testCase.Steps.Add(testStep);

            var verdict = AssertionFor(step.Action);
            if (verdict is not null)
            {
                var assertion = new Assertion
                {
                    OrganizationId = testCase.OrganizationId, TestStepId = testStep.Id, Type = verdict.Value,
                    TargetJson = step.Target?.ToJson(), ExpectedValue = step.Expected ?? (step.Action == BrowserActionType.AssertCount ? step.Count?.ToString() : null),
                    AttributeName = step.Attribute, Description = Truncate(step.Description, 1000), CreatedAt = _clock.UtcNow
                };
                _db.Assertions.Add(assertion);
                testStep.Assertions.Add(assertion);
            }
            if (step.ExtraAssertion is { } extra)
            {
                var assertion = new Assertion
                {
                    OrganizationId = testCase.OrganizationId, TestStepId = testStep.Id, Type = extra,
                    TargetJson = step.Target?.ToJson(), ExpectedValue = step.ExtraExpected, Negate = step.ExtraNegate,
                    Description = Truncate($"{step.Description} ({(step.ExtraNegate ? "must not be" : "must be")} \"{step.ExtraExpected}\")", 1000),
                    CreatedAt = _clock.UtcNow
                };
                _db.Assertions.Add(assertion);
                testStep.Assertions.Add(assertion);
            }
        }
    }

    /// <summary>The planned assertion that records a step's own check, so reports can count
    /// what a test asserts. Verbs whose expectation the engine reads from an assertion
    /// (text, value, attribute) get the matching type; the form oracles get StepVerdict.</summary>
    private static AssertionType? AssertionFor(BrowserActionType action) => action switch
    {
        BrowserActionType.AssertText => AssertionType.TextContains,
        BrowserActionType.AssertVisible => AssertionType.Visible,
        BrowserActionType.AssertHidden => AssertionType.Hidden,
        BrowserActionType.AssertUrl => AssertionType.UrlContains,
        BrowserActionType.AssertValue => AssertionType.ValueEquals,
        BrowserActionType.AssertCount => AssertionType.CountEquals,
        BrowserActionType.AssertAttribute => AssertionType.AttributeEquals,
        BrowserActionType.AssertEnabled => AssertionType.Enabled,
        BrowserActionType.AssertDisabled => AssertionType.Disabled,
        BrowserActionType.CheckAccessibility or BrowserActionType.CheckVisual => AssertionType.StepVerdict,
        _ when BrowserActionVerbs.IsAssertion(action) => AssertionType.StepVerdict,
        _ => null
    };

    private static string? Invalid(DesignedTest designed, BrowserActionPolicy policy)
    {
        foreach (var step in designed.Steps)
        {
            var result = BrowserActionValidator.Validate(new BrowserAction
            {
                Action = step.Action, Description = step.Description, Target = step.Target, Value = step.Value,
                Url = step.Url, Expected = step.Expected, Attribute = step.Attribute, Count = step.Count
            }, policy);
            if (!result.IsValid) return $"step \"{step.Description}\": {string.Join("; ", result.Errors)}";
        }
        return designed.Steps.Any(s => BrowserActionVerbs.IsAssertion(s.Action) || s.Action is BrowserActionType.CheckAccessibility or BrowserActionType.CheckVisual)
            ? null : "it asserts nothing";
    }

    private CoverageGap NewGap(Guid projectId, Guid applicationId, Guid? formId, DesignedGap gap) => new()
    {
        ProjectId = projectId, ApplicationId = applicationId, ApplicationFormId = formId, FieldKey = gap.FieldKey,
        Category = gap.Category, Missing = Truncate(gap.Missing, 500), Reason = Truncate(gap.Reason, 2000),
        RecommendedAction = Truncate(gap.Action, 1000), Status = gap.Status, CreatedAt = _clock.UtcNow
    };

    private async Task<TestSuite> ResolveSuiteAsync(Guid projectId, string name, CancellationToken ct)
    {
        var suite = await _db.TestSuites.FirstOrDefaultAsync(s => s.ProjectId == projectId && s.Name == name, ct);
        if (suite is not null) return suite;
        suite = new TestSuite
        {
            ProjectId = projectId,
            Name = Truncate(name, 200),
            Description = "Generated from the discovered forms by QA NXT's deterministic form test engine. No AI was used.",
            CreatedByUserId = _currentUser.UserId,
            CreatedAt = _clock.UtcNow
        };
        _db.TestSuites.Add(suite);
        await _db.SaveChangesAsync(ct);
        return suite;
    }

    private async Task<int> NextReferenceNumberAsync(Guid projectId, CancellationToken ct)
    {
        var references = await _db.TestCases.IgnoreQueryFilters()
            .Where(tc => tc.ProjectId == projectId && tc.Reference.StartsWith("TC-"))
            .Select(tc => tc.Reference).ToListAsync(ct);
        return references.Select(r => int.TryParse(r[3..], out var n) ? n : 0).DefaultIfEmpty(0).Max() + 1;
    }

    private static string Truncate(string value, int max) => value.Length <= max ? value : value[..max];
}
