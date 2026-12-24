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

/// <summary>
/// TSC-009, through the service: the application's business rules file reaches the form designer,
/// and a stated rule that accepts what the project's domain refuses is stored as a conflict gap,
/// with the domain test left out.
/// </summary>
public sealed class StatedRuleConflictServiceTests
{
    private static readonly Guid OrgId = Guid.NewGuid();
    private static readonly DateTimeOffset Noon = new(2026, 12, 24, 12, 0, 0, TimeSpan.Zero);

    private const string Refunds = "rule REFUNDS_ARE_NEGATIVE\n  on /refund\n  means A refund is entered as a negative amount.\n  submit amount = -25.00\n  expect accepted\n";

    [Theory]
    [InlineData(Refunds, true)]
    [InlineData(null, false)]
    [InlineData("rule ELSEWHERE\n  on /adjustments\n  submit amount = -25.00\n  expect accepted\n", false)]
    public async Task The_rules_file_reaches_the_designer_and_a_conflict_is_stored_as_a_gap(string? rules, bool conflict)
    {
        var (service, db, applicationId) = Seed(rules);
        var result = await service.GenerateAsync(new GenerateFormTestsRequest(applicationId));
        result.IsSuccess.Should().BeTrue(result.IsSuccess ? string.Empty : result.Error!.Message);

        var gaps = db.CoverageGaps.AsNoTracking().ToList();
        var tests = db.TestCases.AsNoTracking().Select(t => t.Name).ToList();
        if (conflict)
        {
            gaps.Should().ContainSingle(g => g.Reason.StartsWith("Conflict: the stated rule REFUNDS_ARE_NEGATIVE says Amount = -25.00 is accepted"));
            tests.Should().NotContain(n => n.Contains("refuses a negative amount"));
        }
        else
        {
            gaps.Should().NotContain(g => g.Reason.StartsWith("Conflict:"));
            tests.Should().Contain(n => n.Contains("refuses a negative amount in Amount"));
        }
    }

    private static (FormTestingService, QaNxtDbContext, Guid) Seed(string? rules)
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
