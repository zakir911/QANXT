using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Diagnosis;
using QaNxt.Domain.Common;
using QaNxt.Domain.Diagnosis;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Evidence;
using QaNxt.Domain.Projects;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;
using Xunit;
using ApplicationEntity = QaNxt.Domain.Applications.Application;

namespace QaNxt.UnitTests.Diagnosis;

/// <summary>
/// Turning failures into the defects a developer acts on.
/// </summary>
/// <remarks>
/// This service is judged on what it does *not* file. Every defect it proposes is work for a
/// person: somebody reads it, decides whether it is real, and either acts or clears it. Noise
/// here is not a cosmetic problem — it is the mechanism by which a team stops reading the
/// output at all, and once that happens the real defect in the same list goes unread with the
/// rest.
///
/// Two things it must get right in opposite directions. A test that broke because the page was
/// redesigned, or the environment was down, or its own data went stale, is not a defect in the
/// application; one such miss already cost 26 failures filed against an application whose only
/// fault was a dropdown option the test still expected. And twenty tests failing on one server
/// crash are one defect, not twenty, which is why correlation is by symptom and place and
/// never by which test noticed.
/// </remarks>
public class DefectServiceTests
{
    private static readonly Guid OrgId = Guid.Parse("dddddddd-dddd-dddd-dddd-dddddddddddd");
    private static readonly Guid UserId = Guid.Parse("eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee");
    private static readonly DateTimeOffset Now = new(2026, 11, 30, 12, 0, 0, TimeSpan.Zero);

    private sealed class TestTenantContext : ITenantContext
    {
        private int _depth;
        public Guid? OrganizationId { get; private set; } = OrgId;
        public bool IsSystemContext => _depth > 0;
        public void SetOrganization(Guid organizationId) => OrganizationId = organizationId;
        public IDisposable EnterSystemContext(string reason) { _depth++; return new Scope(() => _depth--); }
        private sealed class Scope(Action onDispose) : IDisposable { public void Dispose() => onDispose(); }
    }

    private sealed class FixedClock : IClock { public DateTimeOffset UtcNow => Now; }

    private sealed class TestCurrentUser : ICurrentUser
    {
        public Guid? UserId => DefectServiceTests.UserId;
        public Guid? OrganizationId => OrgId;
        public string? Email => "triage@qanxt.test";
        public bool IsAuthenticated => true;
        public IReadOnlySet<string> Permissions => new HashSet<string>();
        public bool HasPermission(string permission) => true;
        public string? CorrelationId => null;
    }

    private sealed class RecordingAudit : IAuditLogger
    {
        public List<(AuditAction Action, string Summary)> Entries { get; } = new();
        public Task LogAsync(AuditAction action, string entityType, Guid? entityId, string summary,
            object? changes = null, bool succeeded = true, Guid? organizationId = null,
            Guid? projectId = null, Guid? userId = null, string? userEmail = null,
            CancellationToken ct = default)
        {
            Entries.Add((action, summary));
            return Task.CompletedTask;
        }
    }

    private sealed class Harness
    {
        public QaNxtDbContext Db { get; }
        public Project Project { get; }
        public ApplicationEntity Application { get; }
        public DefectService Service { get; }
        public RecordingAudit Audit { get; } = new();
        private readonly TestTenantContext _tenant;

        public Harness()
        {
            _tenant = new TestTenantContext();
            var options = new DbContextOptionsBuilder<QaNxtDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString())
                .ConfigureWarnings(w => w.Ignore(
                    Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning))
                .Options;
            Db = new QaNxtDbContext(options, _tenant, new FixedClock());

            Project = new Project { OrganizationId = OrgId, Name = "Freight", Key = "FR" };
            Application = new ApplicationEntity
            {
                OrganizationId = OrgId, ProjectId = Project.Id,
                Name = "Meridian Freight", BaseUrl = "https://freight.test"
            };
            using (_tenant.EnterSystemContext("seed"))
            {
                Db.Projects.Add(Project);
                Db.Applications.Add(Application);
                Db.SaveChanges();
            }

            Service = new DefectService(Db, new TestCurrentUser(), new FixedClock(), Audit,
                NullLogger<DefectService>.Instance);
        }

        public TestCase NewTest(string reference, Guid? formId = null,
            TestPriority priority = TestPriority.High, string? fieldKey = null,
            string? generationKey = null, TestCategory category = TestCategory.Functional)
        {
            var testCase = new TestCase
            {
                OrganizationId = OrgId, ProjectId = Project.Id, ApplicationId = Application.Id,
                ApplicationFormId = formId, Reference = reference, Name = reference,
                Tags = string.Empty, Priority = priority, FieldKey = fieldKey,
                GenerationKey = generationKey, Category = category,
                ExpectedResults = "The form refuses it.", Objective = "Check the rule."
            };
            using (_tenant.EnterSystemContext("seed"))
            {
                Db.TestCases.Add(testCase);
                Db.TestSteps.Add(new TestStep
                {
                    OrganizationId = OrgId, TestCaseId = testCase.Id, Order = 1,
                    Description = "Open the form", Action = BrowserActionType.Navigate
                });
                Db.SaveChanges();
            }
            return testCase;
        }

        public Guid NewForm(string name = "Credit note", string pageUrl = "https://freight.test/billing/credit-notes/new")
        {
            var form = new Domain.Applications.ApplicationForm
            {
                OrganizationId = OrgId, ApplicationId = Application.Id,
                Name = name, PageUrl = pageUrl, Route = "/billing/credit-notes/new"
            };
            using (_tenant.EnterSystemContext("seed"))
            {
                Db.ApplicationForms.Add(form);
                Db.SaveChanges();
            }
            return form.Id;
        }

        /// <summary>A failure, with the execution and optional action and server error behind it.</summary>
        public Failure NewFailure(TestCase testCase, FailureCategory category,
            string message = "The form accepted an invalid amount.",
            BrowserActionType? actionType = null, string? actionUrl = null,
            (string Method, string Url, int Status)? serverError = null, Guid? runId = null)
        {
            var execution = new TestExecution
            {
                OrganizationId = OrgId, TestRunId = runId ?? Guid.NewGuid(), TestCaseId = testCase.Id,
                Status = ExecutionStatus.Failed, Browser = BrowserType.Chromium
            };
            Guid? actionId = null;
            using (_tenant.EnterSystemContext("seed"))
            {
                Db.TestExecutions.Add(execution);
                if (actionType is { } kind)
                {
                    var action = new TestAction
                    {
                        OrganizationId = OrgId, TestExecutionId = execution.Id, Order = 1,
                        Action = kind, Description = "the step", Status = ExecutionStatus.Failed,
                        Url = actionUrl, ErrorMessage = message
                    };
                    Db.TestActions.Add(action);
                    actionId = action.Id;
                }
                if (serverError is { } error)
                {
                    Db.NetworkEvents.Add(new NetworkEvent
                    {
                        OrganizationId = OrgId, TestExecutionId = execution.Id,
                        Method = error.Method, Url = error.Url, StatusCode = error.Status,
                        OccurredAt = Now
                    });
                }
                Db.SaveChanges();
            }

            var failure = new Failure
            {
                OrganizationId = OrgId, ProjectId = Project.Id,
                TestExecutionId = execution.Id, TestCaseId = testCase.Id, TestActionId = actionId,
                RawMessage = message, Signature = Guid.NewGuid().ToString("N"),
                Category = category, CategoryConfidence = 85,
                FirstSeenAt = Now, LastSeenAt = Now, CreatedAt = Now
            };
            using (_tenant.EnterSystemContext("seed"))
            {
                Db.Failures.Add(failure);
                Db.SaveChanges();
            }
            return failure;
        }

        public IDisposable Seeding() => _tenant.EnterSystemContext("seed");

        public void NewExecution(TestCase testCase, Guid runId, ExecutionStatus status, int attempt = 1)
        {
            using (_tenant.EnterSystemContext("seed"))
            {
                Db.TestExecutions.Add(new TestExecution
                {
                    OrganizationId = OrgId, TestRunId = runId, TestCaseId = testCase.Id,
                    Status = status, Browser = BrowserType.Chromium, Attempt = attempt
                });
                Db.SaveChanges();
            }
        }
    }

    // ---- control first ---------------------------------------------------------------

    private static string Key(Guid form, string technique) => $"form:{form:N}|functional|{technique}";

    /// <summary>
    /// Measured on a customer's settings screen: the happy path pressed a switch instead of
    /// Save, failed, and twenty-three tests behind it were filed as one bug the application did
    /// not have. A form's other tests judge it by what a submission does, so while its own valid
    /// submission fails they could not be checked.
    /// </summary>
    [Fact]
    public async Task A_form_test_is_not_filed_when_the_forms_own_valid_submission_failed_first()
    {
        var harness = new Harness();
        var form = harness.NewForm();
        var run = Guid.NewGuid();
        var control = harness.NewTest("T-HAPPY", form, generationKey: Key(form, "happy-path"));
        harness.NewExecution(control, run, ExecutionStatus.Failed);
        var dependent = harness.NewTest("T-REQ", form, generationKey: Key(form, "required|amount"),
            category: TestCategory.Validation);

        var failure = harness.NewFailure(dependent, FailureCategory.ApplicationDefect, runId: run,
            actionType: BrowserActionType.AssertFormRejected);
        var defect = await harness.Service.CorrelateAsync(failure);

        defect.Should().BeNull();
        harness.Db.Defects.AsNoTracking().Should().BeEmpty();
        harness.Db.Failures.AsNoTracking().Single(f => f.Id == failure.Id).Category
            .Should().Be(FailureCategory.TestDefect);
    }

    /// <summary>The paired acceptance: the same failure with the control passing is a defect.
    /// Without it the hold-back could swallow everything and the test above would still pass.</summary>
    [Fact]
    public async Task The_same_failure_is_filed_when_the_valid_submission_passed()
    {
        var harness = new Harness();
        var form = harness.NewForm();
        var run = Guid.NewGuid();
        var control = harness.NewTest("T-HAPPY", form, generationKey: Key(form, "happy-path"));
        harness.NewExecution(control, run, ExecutionStatus.Failed, attempt: 1);
        harness.NewExecution(control, run, ExecutionStatus.Passed, attempt: 2);
        var dependent = harness.NewTest("T-REQ", form, generationKey: Key(form, "required|amount"),
            category: TestCategory.Validation);

        var failure = harness.NewFailure(dependent, FailureCategory.ApplicationDefect, runId: run,
            actionType: BrowserActionType.AssertFormRejected);

        (await harness.Service.CorrelateAsync(failure)).Should().NotBeNull();
    }

    [Fact]
    public async Task A_check_of_how_the_form_looks_stands_on_its_own()
    {
        var harness = new Harness();
        var form = harness.NewForm();
        var run = Guid.NewGuid();
        var control = harness.NewTest("T-HAPPY", form, generationKey: Key(form, "happy-path"));
        harness.NewExecution(control, run, ExecutionStatus.Failed);
        var a11y = harness.NewTest("T-A11Y", form, generationKey: Key(form, "axe"),
            category: TestCategory.Accessibility);

        var failure = harness.NewFailure(a11y, FailureCategory.ApplicationDefect, runId: run,
            actionType: BrowserActionType.CheckAccessibility, message: "Contrast is too low.");

        (await harness.Service.CorrelateAsync(failure)).Should().NotBeNull();
    }

    /// <summary>Order of completion is not order of design: a dependent test can finish and be
    /// filed before the valid submission fails. The control's failure takes it back.</summary>
    [Fact]
    public async Task A_dependent_filed_before_the_control_failed_is_taken_back()
    {
        var harness = new Harness();
        var form = harness.NewForm();
        var run = Guid.NewGuid();
        var dependent = harness.NewTest("T-REQ", form, generationKey: Key(form, "required|amount"),
            category: TestCategory.Validation);
        var early = harness.NewFailure(dependent, FailureCategory.ApplicationDefect, runId: run,
            actionType: BrowserActionType.AssertFormRejected);
        (await harness.Service.CorrelateAsync(early)).Should().NotBeNull();

        var control = harness.NewTest("T-HAPPY", form, generationKey: Key(form, "happy-path"));
        var controlFailure = harness.NewFailure(control, FailureCategory.ApplicationDefect, runId: run,
            actionType: BrowserActionType.AssertText, message: "Expected a confirmation.");
        var controlDefect = await harness.Service.CorrelateAsync(controlFailure);

        controlDefect.Should().NotBeNull("the valid submission failing is itself the thing to look at");
        var defects = harness.Db.Defects.AsNoTracking().ToList();
        defects.Should().ContainSingle().Which.Id.Should().Be(controlDefect!.Id);
        harness.Db.Failures.AsNoTracking().Single(f => f.Id == early.Id).DefectId.Should().BeNull();
    }

    // ---- what must never become a defect -------------------------------------------

    [Theory]
    [InlineData(FailureCategory.LocatorChange)]
    [InlineData(FailureCategory.TestDefect)]
    [InlineData(FailureCategory.EnvironmentDefect)]
    [InlineData(FailureCategory.NetworkIssue)]
    [InlineData(FailureCategory.AuthenticationIssue)]
    [InlineData(FailureCategory.ThirdPartyDependency)]
    public async Task A_failure_that_is_the_tests_or_the_environments_fault_is_not_filed(
        FailureCategory category)
    {
        // Proposing it is noise somebody has to clear, and a team that clears noise stops
        // reading the list.
        //
        // The failing step is an assertion on purpose. An assertion is an oracle, so a failure
        // carrying one gets past the "is this even about the application" guard on that basis
        // alone — which means this list is the only thing standing between a redesigned page
        // and a defect filed against the application. Written without the assertion, these
        // tests passed whether the list existed or not, and mutation testing is what showed it.
        var harness = new Harness();
        var failure = harness.NewFailure(harness.NewTest("T-1"), category,
            actionType: BrowserActionType.AssertFormRejected,
            message: "The form accepted an invalid amount.");

        var defect = await harness.Service.CorrelateAsync(failure);

        defect.Should().BeNull();
        harness.Db.Defects.AsNoTracking().Should().BeEmpty();
    }

    [Fact]
    public async Task A_stale_test_fixture_is_not_the_applications_fault()
    {
        // DataIssue was missing from this list while the classifier had no rule producing it.
        // When one arrived, a stale dropdown option made 26 failures on a single run and every
        // one would have been filed against the application.
        var harness = new Harness();
        var failure = harness.NewFailure(harness.NewTest("T-1"), FailureCategory.DataIssue,
            actionType: BrowserActionType.AssertFormRejected,
            message: "The form accepted an invalid amount.");

        (await harness.Service.CorrelateAsync(failure)).Should().BeNull();
        harness.Db.Defects.AsNoTracking().Should().BeEmpty();
    }

    [Fact]
    public async Task A_failure_pointing_at_no_test_files_nothing_rather_than_throwing()
    {
        // The title, the steps and the severity all come from the test, so without one there is
        // nothing to propose. Throwing here would lose the failure as well as the defect.
        var harness = new Harness();
        var failure = harness.NewFailure(harness.NewTest("T-1"), FailureCategory.ApplicationDefect);
        failure.TestCaseId = Guid.NewGuid();

        (await harness.Service.CorrelateAsync(failure)).Should().BeNull();
        harness.Db.Defects.AsNoTracking().Should().BeEmpty();
    }

    [Fact]
    public async Task An_unclassified_failure_with_no_oracle_behind_it_is_not_filed()
    {
        // Something failed and nothing establishes the application did it. Filing that is a
        // guess with a ticket number.
        var harness = new Harness();
        var failure = harness.NewFailure(harness.NewTest("T-1"), FailureCategory.Unknown,
            actionType: BrowserActionType.Click);

        (await harness.Service.CorrelateAsync(failure)).Should().BeNull();
    }

    [Fact]
    public async Task A_failing_assertion_is_enough_even_without_a_category()
    {
        // An assertion is an oracle: it said what should be true and it was not.
        var harness = new Harness();
        var failure = harness.NewFailure(harness.NewTest("T-1"), FailureCategory.Unknown,
            actionType: BrowserActionType.AssertFormRejected,
            message: "The form accepted an invalid amount.");

        (await harness.Service.CorrelateAsync(failure)).Should().NotBeNull();
    }

    [Fact]
    public async Task An_element_check_that_ran_on_the_wrong_page_is_reclassified_as_a_test_problem()
    {
        // A check about the form's own elements that fails because the test ended up somewhere
        // else says where the test went, not what the form does.
        var harness = new Harness();
        var formId = harness.NewForm(pageUrl: "https://freight.test/billing/credit-notes/new");
        var failure = harness.NewFailure(harness.NewTest("T-1", formId: formId),
            FailureCategory.ApplicationDefect,
            message: "No element matched the locator.",
            actionType: BrowserActionType.AssertVisible,
            actionUrl: "https://freight.test/dashboard");

        var defect = await harness.Service.CorrelateAsync(failure);

        defect.Should().BeNull();
        var stored = harness.Db.Failures.AsNoTracking().First(f => f.Id == failure.Id);
        stored.Category.Should().Be(FailureCategory.TestDefect);
        harness.Db.Defects.AsNoTracking().Should().BeEmpty();
    }

    [Fact]
    public async Task The_same_element_check_on_the_forms_own_page_is_still_a_defect()
    {
        var harness = new Harness();
        var formId = harness.NewForm(pageUrl: "https://freight.test/billing/credit-notes/new");
        var failure = harness.NewFailure(harness.NewTest("T-1", formId: formId),
            FailureCategory.ApplicationDefect,
            message: "No element matched the locator.",
            actionType: BrowserActionType.AssertVisible,
            actionUrl: "https://freight.test/billing/credit-notes/new");

        (await harness.Service.CorrelateAsync(failure)).Should().NotBeNull();
    }

    // ---- one problem, however many tests noticed it --------------------------------

    [Fact]
    public async Task Twenty_tests_failing_on_one_server_crash_are_one_defect()
    {
        // The whole reason correlation is by symptom and place. Keyed on the test, this was
        // twenty defects with one cause between them.
        var harness = new Harness();
        var crash = ("POST", "https://freight.test/api/orders", 500);

        for (var i = 0; i < 20; i++)
        {
            var failure = harness.NewFailure(harness.NewTest($"T-{i}"), FailureCategory.ApplicationDefect,
                message: "The server answered 500.", actionType: BrowserActionType.AssertNoServerError,
                serverError: crash);
            await harness.Service.CorrelateAsync(failure);
        }

        var defects = harness.Db.Defects.AsNoTracking().ToList();
        defects.Should().ContainSingle();
        defects[0].OccurrenceCount.Should().Be(20);
        defects[0].AffectedTestCount.Should().Be(20);
        defects[0].Title.Should().Contain("/api/orders");
    }

    [Fact]
    public async Task A_resolved_defect_whose_failure_returns_is_reopened_with_the_run_and_build()
    {
        var harness = new Harness();
        var crash = ("POST", "https://freight.test/api/orders", 500);
        await harness.Service.CorrelateAsync(harness.NewFailure(harness.NewTest("T-1"), FailureCategory.ApplicationDefect,
            message: "The server answered 500.", actionType: BrowserActionType.AssertNoServerError, serverError: crash));
        var defect = harness.Db.Defects.Single();
        defect.Status = DefectStatus.Resolved;
        var run = new TestRun { OrganizationId = OrgId, ProjectId = harness.Project.Id, Name = "Nightly 41", ApplicationBuildRef = "2.4.2" };
        harness.Db.TestRuns.Add(run);
        harness.Db.SaveChanges();

        await harness.Service.CorrelateAsync(harness.NewFailure(harness.NewTest("T-2"), FailureCategory.ApplicationDefect,
            message: "The server answered 500.", actionType: BrowserActionType.AssertNoServerError, serverError: crash, runId: run.Id));

        var after = harness.Db.Defects.AsNoTracking().Single();
        after.Status.Should().Be(DefectStatus.Open);
        after.Description.Should().EndWith("Reopened: the failure returned in run \"Nightly 41\" on build 2.4.2, in T-2.");
        after.OccurrenceCount.Should().Be(2);
        harness.Audit.Entries.Should().Contain(e => e.Action == AuditAction.DefectStatusChanged && e.Summary.StartsWith("Defect status changed from Resolved to Open."));
    }

    [Fact]
    public async Task An_open_defect_seen_again_is_only_counted()
    {
        var harness = new Harness();
        var crash = ("POST", "https://freight.test/api/orders", 500);
        for (var i = 0; i < 2; i++)
            await harness.Service.CorrelateAsync(harness.NewFailure(harness.NewTest($"T-{i}"), FailureCategory.ApplicationDefect,
                message: "The server answered 500.", actionType: BrowserActionType.AssertNoServerError, serverError: crash));
        var defect = harness.Db.Defects.AsNoTracking().Single();
        defect.Status.Should().Be(DefectStatus.Proposed);
        defect.Description.Should().NotContain("Reopened");
        harness.Audit.Entries.Should().NotContain(e => e.Action == AuditAction.DefectStatusChanged);
    }

    // ---- one component, many pages ---------------------------------------------------

    private static string ContrastMessage(string target, int others)
        => "1 violation(s) against wcag2a, wcag2aa, wcag21aa: 1 serious. 1 at serious or worse: color-contrast (serious) "
           + $"Elements must meet minimum color contrast ratio thresholds at {target}{(others > 0 ? $" and {others} other elements" : string.Empty)}"
           + " — https://dequeuniversity.com/rules/axe/4.13/color-contrast?application=axeAPI.";

    [Fact]
    public async Task One_faint_component_on_five_pages_is_one_bug()
    {
        // IdentitySense: the tab bar was too faint on five pages, filed as five Minor bugs with
        // one fix. The scanner named it in a different position and class order on each page.
        var harness = new Harness();
        var pages = new (string Url, string Target, int Others)[]
        {
            ("https://ids.test/admin/verifications?status=failed", ".py-1\\.5.hover\\:text-foreground[role=\"tab\"]:nth-child(1)", 9),
            ("https://ids.test/admin/", ".hover\\:text-foreground.py-1\\.5[role=\"tab\"]:nth-child(1)", 19),
            ("https://ids.test/admin/logs", ".py-1\\.5.hover\\:text-foreground[role=\"tab\"]:nth-child(2)", 3),
            ("https://ids.test/admin/magic-link", ".py-1\\.5.hover\\:text-foreground[role=\"tab\"]", 3),
            ("https://ids.test/admin/monitor", "div > .py-1\\.5.hover\\:text-foreground[role=\"tab\"]:nth-child(3)", 4),
        };
        foreach (var (url, target, others) in pages)
            await harness.Service.CorrelateAsync(harness.NewFailure(harness.NewTest(url), FailureCategory.ApplicationDefect,
                message: ContrastMessage(target, others), actionType: BrowserActionType.CheckAccessibility, actionUrl: url));

        var defect = harness.Db.Defects.AsNoTracking().Should().ContainSingle().Subject;
        defect.AffectedTestCount.Should().Be(5);
        defect.OccurrenceCount.Should().Be(5);
        defect.Title.Should().Be("Across pages: text is too faint to read against its background, in a component shared by 5 pages (.hover\\:text-foreground.py-1\\.5[role=\"tab\"])");
        defect.Title.Should().NotContain("/admin/verifications", "no single page leads a bug that five pages share");
    }

    private static string Overflow(int by, string element)
        => $"The page can be scrolled sideways by {by}px in a 390px-wide window; the element reaching furthest is {element}, whose right edge is at {390 + by}px.";

    [Fact]
    public async Task Two_pages_overflowing_in_the_same_words_are_two_bugs()
    {
        // A twelve-page lab: the loan's last step overflows by 52px and the onboarding review by
        // 526px, both on a table.summary. Keyed on the application, the review page was filed
        // inside "Page /loan: overflows a small screen", whose text describes the 52px; fixing
        // what that bug says leaves the review page broken.
        var harness = new Harness();
        foreach (var (url, by) in new[] { ("http://lend.test/loan?step=12&go=1", 52), ("http://lend.test/onboard/review", 526), ("http://lend.test/loan?step=12", 52) })
            await harness.Service.CorrelateAsync(harness.NewFailure(harness.NewTest(url), FailureCategory.ApplicationDefect,
                message: Overflow(by, "table.summary"), actionType: BrowserActionType.AssertNoHorizontalScroll, actionUrl: url));

        var defects = harness.Db.Defects.AsNoTracking().ToList();
        defects.Should().HaveCount(2, "two pages are two fixes, and one page seen twice is one");
        defects.Should().ContainSingle(d => d.Title.Contains("/onboard/review"));
    }

    [Fact]
    public async Task A_navigation_bar_overflowing_on_every_page_is_one_bug()
    {
        // The paired case: the demo bank's nav.nav scrolled sideways on every page, one fix.
        var harness = new Harness();
        foreach (var url in new[] { "https://bank.test/accounts", "https://bank.test/payees", "https://bank.test/statements" })
            await harness.Service.CorrelateAsync(harness.NewFailure(harness.NewTest(url), FailureCategory.ApplicationDefect,
                message: Overflow(313, "nav.nav"), actionType: BrowserActionType.AssertNoHorizontalScroll, actionUrl: url));

        harness.Db.Defects.AsNoTracking().Should().ContainSingle().Which.AffectedTestCount.Should().Be(3);
    }

    [Fact]
    public async Task Pages_whose_faint_text_starts_somewhere_else_stay_their_own_bugs()
    {
        // The paired case: different components are different fixes, and a finding that names
        // only a tag or an id says nothing shared.
        var harness = new Harness();
        var pages = new (string Url, string Target)[]
        {
            ("https://ids.test/admin/verifications/1", ".bg-pink-100"),
            ("https://ids.test/admin/api-keys", ".bg-warning-soft"),
            ("https://ids.test/admin/a", "#total"),
            ("https://ids.test/admin/b", "#total"),
        };
        foreach (var (url, target) in pages)
            await harness.Service.CorrelateAsync(harness.NewFailure(harness.NewTest(url), FailureCategory.ApplicationDefect,
                message: ContrastMessage(target, 0), actionType: BrowserActionType.CheckAccessibility, actionUrl: url));

        harness.Db.Defects.AsNoTracking().Should().HaveCount(4);
    }

    [Fact]
    public async Task A_page_breaking_several_rules_is_still_that_pages_bug()
    {
        // Settings broke three rules at once; one shared component does not explain the page.
        var harness = new Harness();
        const string several = "3 violation(s) against wcag2a: 2 critical, 1 serious. button-name (critical) Buttons must have discernible text at .peer.w-11 and 4 other elements — https://x; "
            + "color-contrast (serious) Elements must meet minimum color contrast ratio thresholds at .font-medium.text-foreground and 3 other elements — https://x; label (critical) Form elements must have labels at input — https://x.";
        foreach (var url in new[] { "https://ids.test/admin/settings", "https://ids.test/admin/settings2" })
            await harness.Service.CorrelateAsync(harness.NewFailure(harness.NewTest(url), FailureCategory.ApplicationDefect,
                message: several, actionType: BrowserActionType.CheckAccessibility, actionUrl: url));

        harness.Db.Defects.AsNoTracking().Should().HaveCount(2);
    }

    [Theory]
    [InlineData(".py-1\\.5.hover\\:text-foreground[role=\"tab\"]:nth-child(2)", ".hover\\:text-foreground.py-1\\.5[role=\"tab\"]")]
    [InlineData("main > div:nth-of-type(2) > button.btn.primary", "button.btn.primary")]
    [InlineData("#total", null)]
    [InlineData("td", null)]
    public void A_component_is_named_without_its_position(string target, string? expected)
        => DefectService.SharedComponent(ContrastMessage(target, 2)).Should().Be(expected);

    [Fact]
    public async Task The_same_crash_at_different_record_ids_is_still_one_defect()
    {
        // The identifier in the path is incidental: /api/orders/41 and /api/orders/9007 are the
        // same endpoint failing.
        var harness = new Harness();

        foreach (var id in new[] { "41", "9007", "a3f91b2c4d5e6f70" })
        {
            var failure = harness.NewFailure(harness.NewTest($"T-{id}"), FailureCategory.ApplicationDefect,
                message: "The server answered 500.", actionType: BrowserActionType.AssertNoServerError,
                serverError: ("GET", $"https://freight.test/api/orders/{id}", 500));
            await harness.Service.CorrelateAsync(failure);
        }

        harness.Db.Defects.AsNoTracking().Should().ContainSingle();
    }

    [Fact]
    public async Task Two_different_endpoints_crashing_are_two_defects()
    {
        var harness = new Harness();

        foreach (var path in new[] { "/api/orders", "/api/invoices" })
        {
            var failure = harness.NewFailure(harness.NewTest($"T{path}"), FailureCategory.ApplicationDefect,
                message: "The server answered 500.", actionType: BrowserActionType.AssertNoServerError,
                serverError: ("POST", $"https://freight.test{path}", 500));
            await harness.Service.CorrelateAsync(failure);
        }

        harness.Db.Defects.AsNoTracking().Should().HaveCount(2);
    }

    [Fact]
    public async Task One_test_failing_the_same_way_twice_counts_once_against_the_affected_tests()
    {
        // OccurrenceCount is how often it happened; AffectedTestCount is how many tests see it.
        // Conflating them makes one flapping test look like a widespread problem.
        var harness = new Harness();
        var testCase = harness.NewTest("T-1");
        var crash = ("POST", "https://freight.test/api/orders", 500);

        for (var i = 0; i < 3; i++)
        {
            var failure = harness.NewFailure(testCase, FailureCategory.ApplicationDefect,
                message: "The server answered 500.", actionType: BrowserActionType.AssertNoServerError,
                serverError: crash);
            await harness.Service.CorrelateAsync(failure);
        }

        var defect = harness.Db.Defects.AsNoTracking().Single();
        defect.OccurrenceCount.Should().Be(3);
        defect.AffectedTestCount.Should().Be(1);
    }

    /// <summary>
    /// Remembered triage. This used to assert the opposite — a new defect proposed every run
    /// for a symptom a person had already dismissed — on the reasoning that absorbing failures
    /// into a rejected defect would bury them. Measured on a customer's runs, the opposite
    /// buried more: the same false bugs came back every run until the list stopped being read.
    /// The owner asked for "not a bug" to carry into the next run, so it does. Nothing is
    /// hidden: the dismissed defect counts every recurrence, the report lists each one as
    /// "rejected as a product defect", and a person reopening it brings it straight back.
    /// </summary>
    [Fact]
    public async Task A_symptom_a_person_dismissed_is_not_proposed_again()
    {
        var harness = new Harness();
        var crash = ("POST", "https://freight.test/api/orders", 500);

        var first = harness.NewFailure(harness.NewTest("T-1"), FailureCategory.ApplicationDefect,
            message: "The server answered 500.", actionType: BrowserActionType.AssertNoServerError,
            serverError: crash);
        var defect = await harness.Service.CorrelateAsync(first);
        await harness.Service.SetStatusAsync(defect!.Id, DefectStatus.Rejected, "not a defect");

        var second = harness.NewFailure(harness.NewTest("T-2"), FailureCategory.ApplicationDefect,
            message: "The server answered 500.", actionType: BrowserActionType.AssertNoServerError,
            serverError: crash);
        var again = await harness.Service.CorrelateAsync(second);

        again.Should().BeNull("a dismissed symptom is not a live defect");
        harness.Db.Defects.AsNoTracking().Should().ContainSingle()
            .Which.OccurrenceCount.Should().Be(2, "the recurrence is counted where the person who dismissed it will see it");
        harness.Db.Failures.AsNoTracking().Single(f => f.Id == second.Id).DefectId.Should().Be(defect.Id);
    }

    /// <summary>The paired case: a person reopening it is what brings it back.</summary>
    [Fact]
    public async Task A_dismissed_symptom_that_was_reopened_is_a_defect_again()
    {
        var harness = new Harness();
        var crash = ("POST", "https://freight.test/api/orders", 500);
        var first = harness.NewFailure(harness.NewTest("T-1"), FailureCategory.ApplicationDefect,
            message: "The server answered 500.", actionType: BrowserActionType.AssertNoServerError,
            serverError: crash);
        var defect = await harness.Service.CorrelateAsync(first);
        await harness.Service.SetStatusAsync(defect!.Id, DefectStatus.Rejected, "not a defect");
        await harness.Service.SetStatusAsync(defect.Id, DefectStatus.Open, "it is after all");

        var second = harness.NewFailure(harness.NewTest("T-2"), FailureCategory.ApplicationDefect,
            message: "The server answered 500.", actionType: BrowserActionType.AssertNoServerError,
            serverError: crash);

        (await harness.Service.CorrelateAsync(second))!.Id.Should().Be(defect.Id);
    }

    /// <summary>A dismissal is about one symptom in one place, not about the test that saw it.</summary>
    [Fact]
    public async Task A_different_symptom_is_still_proposed_after_a_dismissal()
    {
        var harness = new Harness();
        var first = harness.NewFailure(harness.NewTest("T-1"), FailureCategory.ApplicationDefect,
            message: "The server answered 500.", actionType: BrowserActionType.AssertNoServerError,
            serverError: ("POST", "https://freight.test/api/orders", 500));
        var defect = await harness.Service.CorrelateAsync(first);
        await harness.Service.SetStatusAsync(defect!.Id, DefectStatus.Rejected, "not a defect");

        var other = harness.NewFailure(harness.NewTest("T-1"), FailureCategory.ApplicationDefect,
            message: "The server answered 500.", actionType: BrowserActionType.AssertNoServerError,
            serverError: ("POST", "https://freight.test/api/invoices", 500));

        (await harness.Service.CorrelateAsync(other)).Should().NotBeNull();
    }

    // ---- what the proposal says ------------------------------------------------------

    [Fact]
    public async Task A_defect_is_proposed_and_never_asserted()
    {
        var harness = new Harness();
        var failure = harness.NewFailure(harness.NewTest("T-1"), FailureCategory.ApplicationDefect,
            actionType: BrowserActionType.AssertFormRejected);

        var defect = await harness.Service.CorrelateAsync(failure);

        defect!.Status.Should().Be(DefectStatus.Proposed);
        defect.ProposedByAi.Should().BeFalse();
    }

    [Fact]
    public async Task A_server_crash_is_at_least_major_whatever_test_reached_it()
    {
        // The input that found it is incidental; the crash is not.
        var harness = new Harness();
        var failure = harness.NewFailure(harness.NewTest("T-1", priority: TestPriority.Low),
            FailureCategory.ApplicationDefect, message: "The server answered 500.",
            actionType: BrowserActionType.AssertNoServerError,
            serverError: ("POST", "https://freight.test/api/orders", 500));

        var defect = await harness.Service.CorrelateAsync(failure);

        ((int)defect!.Severity).Should().BeLessThanOrEqualTo((int)DefectSeverity.Major);
    }

    [Fact]
    public async Task The_proposal_carries_the_steps_the_test_took_and_what_it_expected()
    {
        // A defect a developer cannot reproduce is a defect that gets closed unfixed.
        var harness = new Harness();
        var failure = harness.NewFailure(harness.NewTest("T-1"), FailureCategory.ApplicationDefect,
            actionType: BrowserActionType.AssertFormRejected);

        var defect = await harness.Service.CorrelateAsync(failure);

        defect!.StepsToReproduce.Should().Contain("1. Open the form");
        defect.ExpectedBehaviour.Should().Be("The form refuses it.");
        defect.ActualBehaviour.Should().Contain("accepted an invalid amount");
        defect.EvidenceRefsJson.Should().Contain("executionId").And.Contain("failureId");
    }

    [Fact]
    public async Task The_title_says_where_it_happened_before_what_happened()
    {
        var harness = new Harness();
        var formId = harness.NewForm(name: "Raise a credit note");
        var failure = harness.NewFailure(harness.NewTest("T-1", formId: formId, fieldKey: "amountGbp"),
            FailureCategory.ApplicationDefect, message: "The form accepted an invalid amount.",
            actionType: BrowserActionType.AssertFormRejected);

        var defect = await harness.Service.CorrelateAsync(failure);

        defect!.Title.Should().StartWith("Raise a credit note: ");
        defect.Title.Should().Contain("accepts an invalid amountGbp");
    }

    [Fact]
    public async Task The_failure_is_linked_to_the_defect_so_every_affected_test_stays_reachable()
    {
        var harness = new Harness();
        var failure = harness.NewFailure(harness.NewTest("T-1"), FailureCategory.ApplicationDefect,
            actionType: BrowserActionType.AssertFormRejected);

        var defect = await harness.Service.CorrelateAsync(failure);

        harness.Db.Failures.AsNoTracking().First(f => f.Id == failure.Id)
            .DefectId.Should().Be(defect!.Id);
    }

    [Fact]
    public async Task Proposing_a_defect_leaves_a_trail()
    {
        var harness = new Harness();
        var failure = harness.NewFailure(harness.NewTest("T-1"), FailureCategory.ApplicationDefect,
            actionType: BrowserActionType.AssertFormRejected);

        await harness.Service.CorrelateAsync(failure);

        harness.Audit.Entries.Should().Contain(e => e.Action == AuditAction.DefectCreated);
    }

    // ---- a regression test comes only from a confirmed defect ----------------------

    [Theory]
    [InlineData(DefectStatus.Proposed)]
    [InlineData(DefectStatus.Rejected)]
    [InlineData(DefectStatus.Duplicate)]
    public async Task A_proposal_nobody_has_looked_at_cannot_become_a_permanent_test(DefectStatus status)
    {
        var harness = new Harness();
        var failure = harness.NewFailure(harness.NewTest("T-1"), FailureCategory.ApplicationDefect,
            actionType: BrowserActionType.AssertFormRejected);
        var defect = await harness.Service.CorrelateAsync(failure);
        if (status != DefectStatus.Proposed)
            await harness.Service.SetStatusAsync(defect!.Id, status, null);

        var made = await harness.Service.CreateRegressionTestAsync(defect!.Id);

        made.IsSuccess.Should().BeFalse();
        made.Error!.Message.Should().Contain("Confirm the defect first");
        harness.Db.TestCases.AsNoTracking().Should().NotContain(tc => tc.Category == TestCategory.Regression);
    }

    [Fact]
    public async Task A_confirmed_defect_yields_a_regression_test_that_is_never_regenerated()
    {
        // GenerationKey is what the form engine uses to recognise and replace a test it made.
        // Cleared, so this test outlives whatever happens to the form it came from.
        //
        // Held in two places: TestRepositoryService.Copy clears it for every copy, and the
        // defect path restates it. Deleting either line alone leaves this test green, which is
        // what mutation testing showed — the property is real, the second assignment is a
        // restatement of intent rather than the thing that enforces it.
        var harness = new Harness();
        var failure = harness.NewFailure(harness.NewTest("T-1"), FailureCategory.ApplicationDefect,
            actionType: BrowserActionType.AssertFormRejected);
        var defect = await harness.Service.CorrelateAsync(failure);
        await harness.Service.SetStatusAsync(defect!.Id, DefectStatus.Open, "confirmed");

        var made = await harness.Service.CreateRegressionTestAsync(defect.Id);

        made.IsSuccess.Should().BeTrue();
        var copy = harness.Db.TestCases.AsNoTracking().First(tc => tc.Id == made.Value);
        copy.Category.Should().Be(TestCategory.Regression);
        copy.Source.Should().Be(TestCaseSource.DefectRegression);
        copy.SourceDefectId.Should().Be(defect.Id);
        copy.GenerationKey.Should().BeNull();
        copy.Tags.Should().Contain("regression");
        copy.Objective.Should().Contain("Guards against");
    }

    /// <summary>SAN-005: a regression test from a field's defect is joined by tests of its neighbouring values.</summary>
    [Fact]
    public async Task A_regression_test_for_a_value_over_the_maximum_also_tests_its_neighbours_above_it_and_not_the_maximum()
    {
        var harness = new Harness();
        var formId = harness.NewForm();
        var form = harness.Db.ApplicationForms.Single(f => f.Id == formId);
        form.ModelJson = new QaNxt.Application.Forms.DiscoveredFormModel
        {
            Key = "credit", Name = "Credit note",
            Fields = new() { new() { Key = "amount", TestId = "credit-amount", Label = "Amount", ControlType = "number",
                Constraints = new() { ["max"] = "100" } } }
        }.ToJson();
        var test = harness.NewTest("T-1", formId, fieldKey: "amount");
        // Another field is typed into first, so the step about Amount has to be found by its target.
        harness.Db.TestSteps.Add(new TestStep { OrganizationId = test.OrganizationId, TestCaseId = test.Id, Order = 2, Description = "Type a reason",
            Action = BrowserActionType.Fill, TargetJson = "{\"strategy\":\"testId\",\"value\":\"credit-reason\"}", Value = "Damaged" });
        harness.Db.TestSteps.Add(new TestStep { OrganizationId = test.OrganizationId, TestCaseId = test.Id, Order = 3, Description = "Type 101 into Amount",
            Action = BrowserActionType.Fill, TargetJson = "{\"strategy\":\"testId\",\"value\":\"credit-amount\"}", Value = "101" });
        harness.Db.SaveChanges();
        var defect = await harness.Service.CorrelateAsync(harness.NewFailure(test, FailureCategory.ApplicationDefect, actionType: BrowserActionType.AssertFormRejected));
        await harness.Service.SetStatusAsync(defect!.Id, DefectStatus.Open, null);

        var made = await harness.Service.CreateRegressionTestAsync(defect.Id);

        var regression = harness.Db.TestCases.AsNoTracking().Include(tc => tc.Steps).Where(tc => tc.Category == TestCategory.Regression).ToList();
        regression.Should().HaveCount(2, "101 is itself the first value above 100, so 102 is the one new neighbour");
        regression.Single(tc => tc.Id == made.Value).Steps.Single(st => st.Order == 3).Value.Should().Be("101");
        var neighbours = regression.Where(tc => tc.Id != made.Value).ToList();
        neighbours.Select(tc => tc.Steps.Single(st => st.Order == 3).Value).Should().BeEquivalentTo("102");
        neighbours.Single().Steps.Single(st => st.Order == 2).Value.Should().Be("Damaged");
        neighbours.Should().OnlyContain(tc => tc.SourceDefectId == defect.Id && tc.Technique!.EndsWith(":neighbour"));
        neighbours.Single().Objective.Should().Contain("holds for 102 (one step further above the maximum) as well as for 101");
        harness.Audit.Entries.Last().Summary.Should().Contain("1 neighbouring value(s) also tested: 102");
    }

    [Fact]
    public async Task Asking_twice_returns_the_same_regression_test_rather_than_a_second_copy()
    {
        var harness = new Harness();
        var failure = harness.NewFailure(harness.NewTest("T-1"), FailureCategory.ApplicationDefect,
            actionType: BrowserActionType.AssertFormRejected);
        var defect = await harness.Service.CorrelateAsync(failure);
        await harness.Service.SetStatusAsync(defect!.Id, DefectStatus.Open, null);

        var first = await harness.Service.CreateRegressionTestAsync(defect.Id);
        var second = await harness.Service.CreateRegressionTestAsync(defect.Id);

        second.Value.Should().Be(first.Value);
        harness.Db.TestCases.AsNoTracking().Count(tc => tc.Category == TestCategory.Regression).Should().Be(1);
    }

    [Fact]
    public async Task Regression_tests_are_filed_in_one_suite_per_project()
    {
        var harness = new Harness();
        foreach (var reference in new[] { "T-1", "T-2" })
        {
            var failure = harness.NewFailure(harness.NewTest(reference), FailureCategory.ApplicationDefect,
                message: $"The form accepted an invalid {reference}.",
                actionType: BrowserActionType.AssertFormRejected);
            var defect = await harness.Service.CorrelateAsync(failure);
            await harness.Service.SetStatusAsync(defect!.Id, DefectStatus.Open, null);
            await harness.Service.CreateRegressionTestAsync(defect.Id);
        }

        harness.Db.TestSuites.AsNoTracking()
            .Count(s => s.Name == "Regression — confirmed defects").Should().Be(1);
    }

    [Fact]
    public async Task A_defect_that_does_not_exist_yields_no_regression_test()
    {
        var harness = new Harness();
        (await harness.Service.CreateRegressionTestAsync(Guid.NewGuid())).IsSuccess.Should().BeFalse();
    }

    // ---- triage ----------------------------------------------------------------------

    [Fact]
    public async Task Confirming_a_defect_records_who_and_when()
    {
        var harness = new Harness();
        var failure = harness.NewFailure(harness.NewTest("T-1"), FailureCategory.ApplicationDefect,
            actionType: BrowserActionType.AssertFormRejected);
        var defect = await harness.Service.CorrelateAsync(failure);

        var updated = await harness.Service.SetStatusAsync(defect!.Id, DefectStatus.Open, "reproduced by hand");

        updated.IsSuccess.Should().BeTrue();
        updated.Value!.Status.Should().Be(DefectStatus.Open);
        // A status change is its own event. It used to be recorded as DefectCreated, so a
        // reader counting proposals got every rejection as well.
        harness.Audit.Entries.Should().Contain(e => e.Action == AuditAction.DefectStatusChanged
                                                 && e.Summary.Contains("from Proposed to Open")
                                                 && e.Summary.Contains("reproduced by hand"));
        harness.Audit.Entries.Count(e => e.Action == AuditAction.DefectCreated).Should().Be(1);
    }

    // ---- SAN-004: resolved only once the retest passes ------------------------------------

    private static async Task<Guid> ConfirmedAsync(Harness harness, string reference = "T-9")
    {
        var failure = harness.NewFailure(harness.NewTest(reference), FailureCategory.ApplicationDefect,
            actionType: BrowserActionType.AssertFormRejected);
        var defect = (await harness.Service.CorrelateAsync(failure))!;
        (await harness.Service.SetStatusAsync(defect.Id, DefectStatus.Open, null)).IsSuccess.Should().BeTrue();
        return defect.Id;
    }

    private static void Ran(Harness harness, Guid testCaseId, ExecutionStatus status, DateTimeOffset at)
    {
        using (harness.Seeding())
        {
            harness.Db.TestExecutions.Add(new TestExecution
            {
                OrganizationId = OrgId, TestRunId = Guid.NewGuid(), TestCaseId = testCaseId,
                Status = status, Browser = BrowserType.Chromium, CompletedAt = at
            });
            harness.Db.SaveChanges();
        }
    }

    [Fact]
    public async Task A_defect_found_by_a_test_is_resolved_only_after_its_regression_test_passes()
    {
        var harness = new Harness();
        var id = await ConfirmedAsync(harness);

        var early = await harness.Service.SetStatusAsync(id, DefectStatus.Resolved, "fixed in 2.3");
        early.IsSuccess.Should().BeFalse();
        early.Error!.Message.Should().Be("Not resolved. Make its regression test and run it. The defect can be resolved once that test passes.");

        var regression = (await harness.Service.CreateRegressionTestAsync(id)).Value;
        (await harness.Service.SetStatusAsync(id, DefectStatus.Resolved, null)).Error!.Message.Should().Contain("has not run yet");

        Ran(harness, regression, ExecutionStatus.Passed, Now.AddHours(-2));
        Ran(harness, regression, ExecutionStatus.Failed, Now.AddHours(-1));
        var failing = await harness.Service.SetStatusAsync(id, DefectStatus.Resolved, null);
        failing.Error!.Message.Should().Contain("last finished failed", "the latest run decides, not any pass");
        (await harness.Service.GetAsync(id)).Value!.Retest.Should().Contain("last finished failed");

        Ran(harness, regression, ExecutionStatus.Passed, Now);
        var resolved = await harness.Service.SetStatusAsync(id, DefectStatus.Resolved, "fixed in 2.3");
        resolved.IsSuccess.Should().BeTrue();
        resolved.Value!.Status.Should().Be(DefectStatus.Resolved);
        harness.Audit.Entries.Should().Contain(e => e.Action == AuditAction.DefectStatusChanged
            && e.Summary.Contains("to Resolved") && e.Summary.Contains("fixed in 2.3") && e.Summary.Contains("passed on"));
    }

    [Fact]
    public async Task Other_status_changes_are_not_held_back_by_the_retest()
    {
        var harness = new Harness();
        var id = await ConfirmedAsync(harness);
        (await harness.Service.SetStatusAsync(id, DefectStatus.InProgress, null)).IsSuccess.Should().BeTrue();
        (await harness.Service.SetStatusAsync(id, DefectStatus.Rejected, "not a bug")).IsSuccess.Should().BeTrue();
    }

    [Fact]
    public async Task A_defect_a_person_reports_carries_a_retest_task_that_decides_whether_it_can_be_resolved()
    {
        var harness = new Harness();
        var refused = await harness.Service.CreateManualAsync(new ManualDefectRequest(harness.Project.Id, null, "Totals wrong", "", "", "x"));
        refused.IsSuccess.Should().BeFalse("without steps and an expected result there is nothing to retest");

        var made = await harness.Service.CreateManualAsync(new ManualDefectRequest(harness.Project.Id, harness.Application.Id,
            "Invoice total ignores the discount", "Open invoice 12; apply 10% discount", "Total falls to 90.00", "Total stays 100.00"));
        made.IsSuccess.Should().BeTrue();
        var detail = made.Value!;
        detail.Summary.Status.Should().Be(DefectStatus.Open);
        detail.Summary.ProposedByAi.Should().BeFalse();
        detail.Retest.Should().Be("Its retest is waiting for a person to repeat the steps.");

        var task = harness.Db.HumanVerificationTasks.Single(t => t.GenerationKey == DefectService.RetestKey(detail.Summary.Id));
        task.Steps.Should().Be("Open invoice 12; apply 10% discount");
        task.ExpectedResult.Should().Be("Total falls to 90.00");
        task.Title.Should().StartWith("Retest DEF-0001:");

        (await harness.Service.SetStatusAsync(detail.Summary.Id, DefectStatus.Resolved, null)).IsSuccess.Should().BeFalse();
        task.Status = HumanTaskStatus.Failed;
        harness.Db.SaveChanges();
        (await harness.Service.SetStatusAsync(detail.Summary.Id, DefectStatus.Resolved, null)).Error!.Message.Should().Contain("recorded as failed");
        task.Status = HumanTaskStatus.Passed;
        harness.Db.SaveChanges();
        (await harness.Service.SetStatusAsync(detail.Summary.Id, DefectStatus.Resolved, null)).IsSuccess.Should().BeTrue();
    }

    [Fact]
    public void A_defect_with_nothing_to_replay_needs_review()
        => DefectService.RetestVerdict(null, null, null, null, foundByTest: false)
            .Should().Be((false, "Needs review: there are no steps or test to repeat, so nothing can show the defect is gone."));

    [Fact]
    public void A_healed_regression_run_counts_as_passing()
        => DefectService.RetestVerdict("TC-9", ExecutionStatus.Healed, Now, null, true).MayResolve.Should().BeTrue();

    [Fact]
    public void The_regression_test_decides_over_a_retest_task()
        => DefectService.RetestVerdict("TC-9", ExecutionStatus.Failed, Now, HumanTaskStatus.Passed, true).MayResolve.Should().BeFalse();

    [Fact]
    public async Task Setting_the_status_of_a_defect_that_does_not_exist_is_not_found()
    {
        var harness = new Harness();
        (await harness.Service.SetStatusAsync(Guid.NewGuid(), DefectStatus.Open, null))
            .IsSuccess.Should().BeFalse();
    }

    [Fact]
    public async Task The_list_filters_by_project_application_and_status()
    {
        var harness = new Harness();
        var failure = harness.NewFailure(harness.NewTest("T-1"), FailureCategory.ApplicationDefect,
            actionType: BrowserActionType.AssertFormRejected);
        await harness.Service.CorrelateAsync(failure);

        (await harness.Service.ListAsync(harness.Project.Id, null, null)).Should().ContainSingle();
        (await harness.Service.ListAsync(harness.Project.Id, harness.Application.Id, null))
            .Should().ContainSingle();
        (await harness.Service.ListAsync(harness.Project.Id, null, DefectStatus.Proposed))
            .Should().ContainSingle();
        (await harness.Service.ListAsync(harness.Project.Id, null, DefectStatus.Resolved))
            .Should().BeEmpty();
        (await harness.Service.ListAsync(Guid.NewGuid(), null, null)).Should().BeEmpty();
    }

    [Fact]
    public async Task Getting_a_defect_that_does_not_exist_is_not_found()
    {
        var harness = new Harness();
        (await harness.Service.GetAsync(Guid.NewGuid())).IsSuccess.Should().BeFalse();
    }

    [Fact]
    public async Task A_failure_report_for_a_failure_that_does_not_exist_is_not_found()
    {
        var harness = new Harness();
        (await harness.Service.FailureReportAsync(Guid.NewGuid())).IsSuccess.Should().BeFalse();
    }

    // ---- accessibility: one page, one finding ----------------------------------------

    private const string Contrast = "1 violation(s) against wcag2a, wcag2aa: 1 serious. color-contrast (serious) Elements must meet minimum color contrast ratio thresholds at .tab and 3 other elements";

    [Fact]
    public async Task A_pages_own_test_and_a_forms_test_on_that_page_are_one_accessibility_bug()
    {
        // IdentitySense's settings screen: BUG-07 from the page's scan, BUG-08 from the form's,
        // identical violations, filed twice.
        var harness = new Harness();
        var form = harness.NewForm("Settings", "https://freight.test/settings");
        var pageScan = await harness.Service.CorrelateAsync(harness.NewFailure(harness.NewTest("TC-1"), FailureCategory.ApplicationDefect,
            Contrast, BrowserActionType.CheckAccessibility, "https://freight.test/settings"));
        var formScan = await harness.Service.CorrelateAsync(harness.NewFailure(harness.NewTest("TC-2", form), FailureCategory.ApplicationDefect,
            Contrast, BrowserActionType.CheckAccessibility, "https://freight.test/settings"));

        formScan!.Id.Should().Be(pageScan!.Id);
    }

    [Fact]
    public async Task The_same_rule_on_two_different_pages_is_two_bugs()
    {
        // The paired case. Keyed on the application, BUG-01 held the dashboard, the logs and the
        // verifications list under a title naming only the first. The logs page's faint text
        // starts at a different element, so it is a different fix; the same element on two pages
        // is one bug, titled for both (One_faint_component_on_five_pages_is_one_bug).
        var harness = new Harness();
        var dashboard = await harness.Service.CorrelateAsync(harness.NewFailure(harness.NewTest("TC-1"), FailureCategory.ApplicationDefect,
            Contrast, BrowserActionType.CheckAccessibility, "https://freight.test/"));
        var logs = await harness.Service.CorrelateAsync(harness.NewFailure(harness.NewTest("TC-2"), FailureCategory.ApplicationDefect,
            Contrast.Replace(".tab and", ".log-row and"), BrowserActionType.CheckAccessibility, "https://freight.test/logs"));

        logs!.Id.Should().NotBe(dashboard!.Id);
    }

    [Fact]
    public async Task Every_record_of_one_screen_is_one_place()
    {
        var harness = new Harness();
        var first = await harness.Service.CorrelateAsync(harness.NewFailure(harness.NewTest("TC-1"), FailureCategory.ApplicationDefect,
            Contrast, BrowserActionType.CheckAccessibility, "https://freight.test/verifications/280314301107?sessionId=a"));
        var second = await harness.Service.CorrelateAsync(harness.NewFailure(harness.NewTest("TC-2"), FailureCategory.ApplicationDefect,
            Contrast, BrowserActionType.CheckAccessibility, "https://freight.test/verifications/520266463893?sessionId=b"));

        second!.Id.Should().Be(first!.Id);
    }

    /// <summary>TSC-030: the application's own severity rule rates the defect, and the defect says which rule.</summary>
    [Fact]
    public async Task A_defect_is_rated_by_the_applications_own_severity_rule_and_names_it()
    {
        var harness = new Harness();
        var builtIn = await harness.Service.CorrelateAsync(harness.NewFailure(harness.NewTest("TC-1", priority: TestPriority.High),
            FailureCategory.ApplicationDefect, "The total is 100 where 90 was expected."));
        builtIn!.Severity.Should().Be(DefectSeverity.Major);
        builtIn.Description.Should().Contain("Severity rule: a failing high-priority test files a major defect (built-in rule).");

        harness.Application.TestingConfigJson = new QaNxt.Application.Forms.TestingProfile
        {
            SeverityRules = new() { new("functional", "high", "blocker") }
        }.ToJson();
        harness.Db.SaveChanges();
        var own = await harness.Service.CorrelateAsync(harness.NewFailure(harness.NewTest("TC-2", priority: TestPriority.High),
            FailureCategory.ApplicationDefect, "The discount is not applied at all."));

        own!.Id.Should().NotBe(builtIn.Id);
        own.Severity.Should().Be(DefectSeverity.Blocker);
        own.Description.Should().Contain("Severity rule: a failing high-priority functional test files a blocker defect (this application's own rule).");
    }

    [Fact]
    public async Task An_accessibility_bug_is_titled_in_words_and_rated_by_its_impact()
    {
        // "Page /IDSenseAdmin/: breaks the accessibility rule color-contrast on 20 elements",
        // Major, with the selectors as the actual behaviour.
        var harness = new Harness();
        var defect = await harness.Service.CorrelateAsync(harness.NewFailure(harness.NewTest("TC-1"), FailureCategory.ApplicationDefect,
            Contrast, BrowserActionType.CheckAccessibility, "https://freight.test/settings"));

        defect!.Title.Should().Be("Page /settings: text is too faint to read against its background (4 elements)");
        defect.Severity.Should().Be(DefectSeverity.Minor);
        defect.ActualBehaviour.Should().NotContain(".tab").And.Contain("too faint to read");
        defect.Description.Should().Contain("Technical detail").And.Contain(".tab").And.Contain("How to fix");
    }
}
