using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Applications;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Domain.Applications;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Projects;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>E2E-001: a recorded flow named critical must state its expected final result, a check
/// after its last action; without one the coverage plan says it needs review, naming the step.</summary>
public sealed class CriticalFlowResultTests
{
    private static readonly Guid OrgId = Guid.NewGuid();
    private static readonly DateTimeOffset Noon = new(2026, 12, 24, 12, 0, 0, TimeSpan.Zero);
    private const string Critical = "critical \"Place an order\"";
    private const string Missing = "the expected final result of the critical flow \"Place an order\"";

    private static async Task<List<CoverageGap>> Gaps(string? rules, params (BrowserActionType, string)[] recorded)
        => (await Generate(rules, recorded, null)).Gaps;

    private static async Task<(List<CoverageGap> Gaps, QaNxtDbContext Db)> Generate(string? rules, (BrowserActionType, string)[] recorded, (BrowserActionType, string)[]? alternative)
    {
        var (service, db, applicationId) = Seed(rules, recorded, alternative);
        var result = await service.GenerateAsync(new GenerateFormTestsRequest(applicationId));
        result.IsSuccess.Should().BeTrue(result.IsSuccess ? string.Empty : result.Error!.Message);
        return (db.CoverageGaps.AsNoTracking().ToList(), db);
    }

    [Fact]
    public async Task A_critical_flow_that_checks_nothing_needs_review()
        => (await Gaps(Critical, (BrowserActionType.Navigate, "Open the shop"), (BrowserActionType.Click, "Press Buy")))
            .Should().ContainSingle(g => g.Missing == Missing && g.Reason == "Needs review: the critical flow \"Place an order\" records 2 steps and checks nothing, so it passes whatever the application ends up showing.");

    [Fact]
    public async Task A_critical_flow_whose_last_steps_are_unchecked_needs_review_naming_the_last_one()
        => (await Gaps(Critical, (BrowserActionType.Navigate, "Open the shop"), (BrowserActionType.AssertVisible, "The basket shows"),
                (BrowserActionType.Click, "Press Buy"), (BrowserActionType.Click, "Press Confirm")))
            .Should().ContainSingle(g => g.Missing == Missing && g.Reason == "Needs review: the critical flow \"Place an order\" checks nothing after its last step, \"Press Confirm\" (2 steps unchecked at the end), so its final result is not stated.");

    [Fact]
    public async Task A_critical_flow_that_ends_on_a_check_is_not_a_gap()
        => (await Gaps(Critical, (BrowserActionType.Navigate, "Open the shop"), (BrowserActionType.Click, "Press Buy"), (BrowserActionType.AssertText, "Order placed")))
            .Should().NotContain(g => g.Missing == Missing);

    [Fact]
    public async Task A_critical_flow_checked_along_the_way_and_at_the_end_is_not_a_gap()
        => (await Gaps(Critical, (BrowserActionType.Navigate, "Open the shop"), (BrowserActionType.AssertVisible, "The basket shows"),
                (BrowserActionType.Click, "Press Buy"), (BrowserActionType.AssertText, "Order placed")))
            .Should().NotContain(g => g.Missing == Missing);

    private const string WithAlternative = Critical + "\nalternative \"Pay with a declined card\" for \"Place an order\"";
    private static readonly (BrowserActionType, string)[] Checked = { (BrowserActionType.Navigate, "Open the shop"), (BrowserActionType.AssertText, "Order placed") };

    [Fact]
    public async Task An_alternative_path_is_marked_to_run_with_the_critical_flow()
    {
        var (gaps, db) = await Generate(WithAlternative, Checked, new[] { (BrowserActionType.Click, "Pay with card 4000"), (BrowserActionType.AssertText, "Card declined") });
        var path = db.TestCases.AsNoTracking().Single(t => t.Name == "Pay with a declined card");
        path.Tags.Split(',').Should().Contain(new[] { "critical", "alternative-path" });
        path.Priority.Should().Be(TestPriority.High);
        gaps.Should().NotContain(g => g.Missing.Contains("alternative"));
    }

    [Fact]
    public async Task An_alternative_path_that_ends_unchecked_needs_review_like_the_flow()
        => (await Generate(WithAlternative, Checked, new[] { (BrowserActionType.AssertVisible, "The card form"), (BrowserActionType.Click, "Pay with card 4000") })).Gaps
            .Should().ContainSingle(g => g.Missing == "the expected final result of the alternative path \"Pay with a declined card\""
                && g.Reason.Contains("checks nothing after its last step, \"Pay with card 4000\""));

    [Fact]
    public async Task An_alternative_with_no_recording_of_that_name_is_a_gap()
        => (await Generate(WithAlternative, Checked, null)).Gaps
            .Should().ContainSingle(g => g.Missing == "the alternative path \"Pay with a declined card\"" && g.Reason.StartsWith("No test in this project is called"));

    [Fact]
    public async Task A_flow_not_named_critical_is_not_asked_for_a_final_result()
        => (await Gaps("search /x \"a\" finds \"b\"", (BrowserActionType.Navigate, "Open the shop"), (BrowserActionType.Click, "Press Buy")))
            .Should().NotContain(g => g.Missing == Missing);

    /// <summary>EXP-011: the seeded form has an Amount field; a past defect for amounts reaches it,
    /// and one for a kind of field no form carries is reported rather than silently asking nothing.</summary>
    [Fact]
    public async Task A_past_defect_reaches_the_form_and_one_matching_no_field_is_a_gap()
    {
        var (gaps, db) = await Generate("past-defect \"amount\" \"-1\" because \"refunds went negative\"\npast-defect \"postcode\" \"ZZ\" because \"a bad postcode was saved\"", Checked, null);
        db.TestCases.Where(tc => tc.Name.Contains("(past defect, line 1)")).Should().ContainSingle();
        gaps.Should().ContainSingle(g => g.Missing == "the past defect on line 2 (\"postcode\")" && g.Reason.Contains("carries every word of \"postcode\""));
        gaps.Should().NotContain(g => g.Missing.StartsWith("the past defect on line 1"));
    }

    /// <summary>UAT-005: the seeded project is a bank. Its policies no stated rule mentions are listed for
    /// a person; one the rules do mention is not.</summary>
    [Fact]
    public async Task A_banking_policy_no_rule_mentions_is_listed_for_a_person()
    {
        var gaps = await Gaps("critical \"Place an order\"\nThe daily transfer limit is 5,000.", Checked);
        var policy = gaps.Where(g => g.Missing.StartsWith("the banking policy on ")).ToList();
        policy.Should().Contain(g => g.Missing == "the banking policy on fees and charges" && g.Status == CoverageGapStatus.HumanRequired && g.Reason.StartsWith("Needs review"));
        policy.Should().NotContain(g => g.Missing == "the banking policy on transaction limits", "the rules mention a limit");
    }

    /// <summary>EXP-002: with no explore line a walk from the home screen is generated; a stated walk replaces it.</summary>
    [Fact]
    public async Task A_default_exploratory_walk_is_generated_unless_one_is_stated()
    {
        var (_, db) = await Generate("critical \"Place an order\"", Checked, null);
        db.TestCases.Where(tc => tc.Name.StartsWith("An exploratory walk of 25 steps from / ")).Should().ContainSingle();
        var (_, stated) = await Generate("critical \"Place an order\"\nexplore /refund steps 10 seed 4", Checked, null);
        stated.TestCases.Where(tc => tc.Name.StartsWith("An exploratory walk")).Select(tc => tc.Name).Should().Equal("An exploratory walk of 10 steps from /refund keeps every screen's rules (seed 4)");
    }

    /// <summary>FUN-006, SMK-005, DEP-012, MOB-015: the site checks are generated once, with the
    /// kind of the project environment at this application's address and the stated health address.</summary>
    [Theory]
    [InlineData("http://127.0.0.1:4800", EnvironmentKind.Staging, false, "Staging")]
    [InlineData("http://127.0.0.1:4800/app/", EnvironmentKind.Qa, true, "Production")]
    [InlineData("http://127.0.0.1:9999", EnvironmentKind.Staging, false, null)]
    public async Task The_site_checks_carry_the_matching_environment_and_health_address(string environmentUrl, EnvironmentKind kind, bool production, string? expected)
    {
        var (service, db, applicationId) = Seed("critical \"Place an order\"\nhealth /healthz", Checked, null,
            new QaNxt.Domain.Projects.Environment { OrganizationId = OrgId, Name = "E", Key = "e", BaseUrl = environmentUrl, Kind = kind, IsProduction = production });
        (await service.GenerateAsync(new GenerateFormTestsRequest(applicationId))).IsSuccess.Should().BeTrue();
        var steps = db.TestSteps.AsNoTracking().ToList();
        string? Value(BrowserActionType action) => steps.Single(s => s.Action == action).Value;
        var indexing = System.Text.Json.JsonDocument.Parse(Value(BrowserActionType.AssertNotIndexable)!).RootElement;
        (indexing.TryGetProperty("environment", out var e) ? e.GetString() : null).Should().Be(expected);
        Value(BrowserActionType.AssertHealthAddressHealthy).Should().Contain("\"path\":\"/healthz\"");
        steps.Count(s => s.Action == BrowserActionType.AssertMissingAddressHandled).Should().Be(1);
        steps.Count(s => s.Action == BrowserActionType.AssertWorksOffline).Should().Be(1);
    }

    private static (FormTestingService, QaNxtDbContext, Guid) Seed(string? rules, (BrowserActionType Action, string Description)[] recorded, (BrowserActionType Action, string Description)[]? alternative = null,
        QaNxt.Domain.Projects.Environment? environment = null)
    {
        var tenant = new TenantContext();
        var db = new QaNxtDbContext(new DbContextOptionsBuilder<QaNxtDbContext>().UseInMemoryDatabase(Guid.NewGuid().ToString())
            .ConfigureWarnings(w => w.Ignore(Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning)).Options, tenant, new Clock());
        var project = new Project { OrganizationId = OrgId, Name = "Ledger", Key = "LDG", Domain = "banking" };
        var application = new QaNxt.Domain.Applications.Application
        {
            OrganizationId = OrgId, ProjectId = project.Id, Name = "Ledger", BaseUrl = "http://127.0.0.1:4800/", AllowedDomains = "127.0.0.1", BusinessRules = rules
        };
        var page = new ApplicationPage { OrganizationId = OrgId, ApplicationId = application.Id, Url = "http://127.0.0.1:4800/refund", NormalizedUrl = "http://127.0.0.1:4800/refund", Route = "/refund", Title = "Refund", Kind = PageKind.Form };
        var model = new DiscoveredFormModel
        {
            Key = "refund", Name = "Refund", Action = "/refund", Method = "post", HasFormElement = true, HasCsrfToken = false, NoValidate = false,
            Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Css, Value = "form" },
            Fields = new() { new FormFieldModel { Key = "amount", Name = "amount", Label = "Amount", ControlType = "number", HasAssociatedLabel = true,
                Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Label, Value = "Amount" } } },
            Buttons = new() { new FormButtonModel { Label = "Refund", Type = "submit", Role = "submit", Visible = true,
                Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "button", Name = "Refund" } } }
        };
        var form = new ApplicationForm
        {
            OrganizationId = OrgId, ApplicationId = application.Id, ApplicationPageId = page.Id, FormKey = "refund", Name = "Refund",
            Route = "/refund", PageUrl = page.Url, Method = "post", FieldCount = 1, ModelJson = model.ToJson(), IsPresent = true, LastSeenAt = Noon
        };
        using (tenant.EnterSystemContext("seed"))
        {
            db.Projects.Add(project); db.Applications.Add(application); db.ApplicationPages.Add(page); db.ApplicationForms.Add(form);
            if (environment is not null) { environment.ProjectId = project.Id; db.Environments.Add(environment); }
            if (recorded.Length > 0)
            {
                var flow = new TestCase { OrganizationId = OrgId, ProjectId = project.Id, Reference = "TC-9001", Name = "Place an order", Source = TestCaseSource.RecordedJourney };
                db.TestCases.Add(flow);
                for (var i = 0; i < recorded.Length; i++)
                    db.TestSteps.Add(new TestStep { OrganizationId = OrgId, TestCaseId = flow.Id, Order = i + 1, Action = recorded[i].Action, Description = recorded[i].Description, Url = "http://127.0.0.1:4800/shop" });
            }
            if (alternative is not null)
            {
                var path = new TestCase { OrganizationId = OrgId, ProjectId = project.Id, Reference = "TC-9002", Name = "Pay with a declined card", Source = TestCaseSource.RecordedJourney, Priority = TestPriority.Low };
                db.TestCases.Add(path);
                for (var i = 0; i < alternative.Length; i++)
                    db.TestSteps.Add(new TestStep { OrganizationId = OrgId, TestCaseId = path.Id, Order = i + 1, Action = alternative[i].Action, Description = alternative[i].Description, Url = "http://127.0.0.1:4800/shop" });
            }
            db.SaveChanges();
        }
        tenant.SetOrganization(OrgId);
        return (new FormTestingService(db, new User(), new Clock(), new Audit(), new NoCredentials(), NullLogger<FormTestingService>.Instance), db, application.Id);
    }

    private sealed class TenantContext : ITenantContext
    {
        private int _depth;
        public Guid? OrganizationId { get; private set; }
        public bool IsSystemContext => _depth > 0;
        public void SetOrganization(Guid organizationId) => OrganizationId = organizationId;
        public IDisposable EnterSystemContext(string reason) { _depth++; return new Scope(() => _depth--); }
        private sealed class Scope(Action onDispose) : IDisposable { public void Dispose() => onDispose(); }
    }

    private sealed class Clock : IClock { public DateTimeOffset UtcNow => Noon; }

    private sealed class User : ICurrentUser
    {
        public Guid? UserId => Guid.Empty;
        public Guid? OrganizationId => OrgId;
        public string? Email => null;
        public bool IsAuthenticated => true;
        public IReadOnlySet<string> Permissions => new HashSet<string>();
        public bool HasPermission(string permission) => true;
        public string? CorrelationId => null;
    }

    private sealed class Audit : IAuditLogger
    {
        public Task LogAsync(AuditAction action, string entityType, Guid? entityId, string summary, object? changes = null, bool succeeded = true,
            Guid? organizationId = null, Guid? projectId = null, Guid? userId = null, string? userEmail = null, CancellationToken ct = default) => Task.CompletedTask;
    }

    private sealed class NoCredentials : IApplicationService
    {
        public Task<ApplicationCredentials> ResolveCredentialsAsync(QaNxt.Domain.Applications.Application application, CancellationToken ct = default)
            => Task.FromResult(new ApplicationCredentials(null, null, null, null));
        public Task<IReadOnlyList<ApplicationSummary>> ListAsync(Guid? projectId, CancellationToken ct = default) => throw new NotSupportedException();
        public Task<QaNxt.Domain.Common.Result<ApplicationDetail>> GetAsync(Guid id, CancellationToken ct = default) => throw new NotSupportedException();
        public Task<QaNxt.Domain.Common.Result<ApplicationDetail>> CreateAsync(CreateApplicationRequest request, CancellationToken ct = default) => throw new NotSupportedException();
        public Task<QaNxt.Domain.Common.Result<ApplicationDetail>> UpdateAsync(Guid id, UpdateApplicationRequest request, CancellationToken ct = default) => throw new NotSupportedException();
        public Task<QaNxt.Domain.Common.Result> DeleteAsync(Guid id, CancellationToken ct = default) => throw new NotSupportedException();
    }
}
