using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Applications;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using AppEntity = QaNxt.Domain.Applications.Application;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Projects;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>TSC-031: roles and requirements are coverage dimensions. A configured account no test
/// runs as, and a stated business rule no test checks, count against coverage and are named.</summary>
public class RoleRequirementCoverageTests
{
    private static readonly Guid OrgId = Guid.Parse("31313131-3131-3131-3131-313131313131");
    private static readonly DateTimeOffset Noon = new(2026, 12, 24, 12, 0, 0, TimeSpan.Zero);

    private sealed class Tenant : ITenantContext
    {
        private int _depth;
        public Guid? OrganizationId { get; private set; } = OrgId;
        public bool IsSystemContext => _depth > 0;
        public void SetOrganization(Guid organizationId) => OrganizationId = organizationId;
        public IDisposable EnterSystemContext(string reason) { _depth++; return new Scope(() => _depth--); }
        private sealed class Scope(Action onDispose) : IDisposable { public void Dispose() => onDispose(); }
    }
    private sealed class Clock : IClock { public DateTimeOffset UtcNow => Noon; }

    /// <summary>Only the credential read is real; everything else is never called by coverage.</summary>
    private sealed class Accounts(ApplicationCredentials? credentials) : IApplicationService
    {
        public Task<ApplicationCredentials> ResolveCredentialsAsync(AppEntity application, CancellationToken ct = default)
            => credentials is null
                ? throw new InvalidOperationException("The stored credentials could not be decrypted.")
                : Task.FromResult(credentials);
        private static NotSupportedException No() => new("not used by coverage");
        public Task<IReadOnlyList<ApplicationSummary>> ListAsync(Guid? projectId, CancellationToken ct = default) => throw No();
        public Task<Result<ApplicationDetail>> GetAsync(Guid id, CancellationToken ct = default) => throw No();
        public Task<Result<ApplicationDetail>> CreateAsync(CreateApplicationRequest request, CancellationToken ct = default) => throw No();
        public Task<Result<ApplicationDetail>> UpdateAsync(Guid id, UpdateApplicationRequest request, CancellationToken ct = default) => throw No();
        public Task<Result> DeleteAsync(Guid id, CancellationToken ct = default) => throw No();
    }

    private static readonly ApplicationCredentials TwoMore = new("okafor", "pw", null, null, AdditionalIdentities: new[]
    {
        new ApplicationIdentity("teller duarte", "duarte", "pw"),
        new ApplicationIdentity("supervisor vance", "vance", "pw"),
        new ApplicationIdentity("no password", "x", "")
    });

    private static (QaNxtDbContext Db, Guid ApplicationId) Seed(string? rules, params (string? RunAs, string? Technique, string? Requirement, ExecutionStatus? Status)[] tests)
    {
        var db = new QaNxtDbContext(new DbContextOptionsBuilder<QaNxtDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .ConfigureWarnings(w => w.Ignore(Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning))
            .Options, new Tenant(), new Clock());
        var project = new Project { OrganizationId = OrgId, Name = "Bank", Key = "BK" };
        var application = new AppEntity { OrganizationId = OrgId, ProjectId = project.Id, Name = "Bank", BaseUrl = "http://127.0.0.1:4400", AllowedDomains = "127.0.0.1", BusinessRules = rules };
        db.Projects.Add(project); db.Applications.Add(application);
        var n = 0;
        foreach (var t in tests)
            db.TestCases.Add(new TestCase
            {
                OrganizationId = OrgId, ProjectId = project.Id, ApplicationId = application.Id, Name = $"t{++n}", Category = TestCategory.Functional,
                Lifecycle = TestCaseLifecycle.Active, RunAsAccount = t.RunAs, Technique = t.Technique ?? "page", RequirementReference = t.Requirement,
                LastStatus = t.Status, LastExecutedAt = t.Status is null ? null : Noon
            });
        db.SaveChanges();
        return (db, application.Id);
    }

    private static async Task<DimensionCoverage> Dimension(QaNxtDbContext db, Guid applicationId, string name, ApplicationCredentials? credentials = null, bool withAccounts = true)
        => (await new CoverageService(db, withAccounts ? new Accounts(credentials) : null).ForApplicationAsync(applicationId)).Value!.Dimensions.Single(d => d.Dimension == name);

    [Fact]
    public async Task A_configured_account_no_test_runs_as_counts_against_roles_and_is_named()
    {
        var (db, id) = Seed(null, (null, null, null, ExecutionStatus.Passed), ("teller duarte", null, null, null));
        var roles = await Dimension(db, id, "Roles", TwoMore);
        roles.Discovered.Should().Be(3, "the primary account and two further accounts with a password");
        roles.Tested.Should().Be(2);
        roles.Executed.Should().Be(1, "the teller's test has not run");
        roles.Detail.Should().EndWith(" No test runs as supervisor vance.");
    }

    [Fact]
    public async Task An_account_tests_run_as_that_is_no_longer_configured_is_still_counted_and_unreadable_credentials_say_so()
    {
        var (db, id) = Seed(null, (null, null, null, ExecutionStatus.Passed), ("auditor sima", null, null, ExecutionStatus.Failed));
        var roles = await Dimension(db, id, "Roles", TwoMore);
        roles.Discovered.Should().Be(4);
        roles.Executed.Should().Be(2);

        var unreadable = await Dimension(db, id, "Roles", credentials: null);
        unreadable.Discovered.Should().Be(2, "only the accounts tests run as can be counted");
        unreadable.Detail.Should().EndWith("The stored credentials could not be read, so only the accounts tests already run as are counted.");

        var unwired = await Dimension(db, id, "Roles", withAccounts: false);
        unwired.Discovered.Should().Be(2);
        unwired.Detail.Should().NotContain("could not be read");
    }

    [Fact]
    public async Task A_stated_rule_no_test_checks_counts_against_requirements_and_is_named()
    {
        const string rules = "rule R1\n  on /payments\n  means A payment is refused above the balance.\n  submit amount = 999999\n  expect refused\n\n"
            + "rule R2\n  on /statement\n  means A refund is entered as a negative amount.\n  submit amount = -25.00\n  expect accepted\n";
        var (db, id) = Seed(rules,
            (null, "business-rule-R1", null, ExecutionStatus.Passed),
            (null, "business-rule-R2", null, null),
            (null, "page", "REQ-7 refunds within 30 days", null),
            (null, "page", "REQ-7 refunds within 30 days", ExecutionStatus.Failed),
            (null, "page", "REQ-9 export", null));
        var requirements = await Dimension(db, id, "Requirements");
        requirements.Discovered.Should().Be(4, "two stated rules and two referenced requirements");
        requirements.Tested.Should().Be(4);
        requirements.Executed.Should().Be(2, "R1 and REQ-7 have run; R2's test and REQ-9's have not");
        requirements.Detail.Should().StartWith("2 business rules the owner stated and 2 requirements tests name as their source");
        requirements.Detail.Should().NotContain("No test checks");

        var (onlyOne, oneId) = Seed(rules, (null, "business-rule-R1", null, ExecutionStatus.Passed));
        var partial = await Dimension(onlyOne, oneId, "Requirements");
        (partial.Discovered, partial.Tested, partial.Executed).Should().Be((2, 1, 1));
        partial.Detail.Should().EndWith(" No test checks R2, because the screen each names was not reached or the rule names no screen.");
    }

    /// <summary>The primary account is a role even when every test runs as someone else, and a
    /// test that was blocked never ran as anyone.</summary>
    [Fact]
    public async Task The_primary_account_is_a_role_without_tests_and_a_blocked_test_did_not_run()
    {
        var (db, id) = Seed(null, ("teller duarte", null, null, ExecutionStatus.Blocked), ("supervisor vance", null, null, ExecutionStatus.Passed));
        var roles = await Dimension(db, id, "Roles", TwoMore);
        (roles.Discovered, roles.Tested, roles.Executed).Should().Be((3, 2, 1));
        roles.Detail.Should().EndWith(" No test runs as the primary account.");
    }

    [Fact]
    public async Task An_application_with_nothing_stated_has_an_empty_requirements_dimension()
    {
        var (db, id) = Seed(null, (null, null, null, ExecutionStatus.Passed));
        var requirements = await Dimension(db, id, "Requirements");
        (requirements.Discovered, requirements.Tested, requirements.Executed).Should().Be((0, 0, 0));
        requirements.Detail.Should().NotContain("No test checks");
    }
}
