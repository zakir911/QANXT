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

namespace QaNxt.UnitTests.Applications;

/// <summary>
/// TSC-005: a person corrects the discovered map. A page can be renamed, taken off the map with a
/// reason, and put back; a removed page and its forms get no tests, and the correction is audited.
/// </summary>
public sealed class PageCorrectionTests
{
    private static readonly Guid OrgId = Guid.NewGuid();
    private static readonly DateTimeOffset Noon = new(2026, 12, 24, 12, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task A_removed_page_and_its_form_get_no_tests_and_restoring_it_brings_them_back()
    {
        var (forms, corrections, db, applicationId, refund, about, audit) = Seed();

        (await forms.GenerateAsync(new GenerateFormTestsRequest(applicationId))).IsSuccess.Should().BeTrue();
        var before = db.TestCases.AsNoTracking().ToList();
        before.Should().Contain(t => t.ApplicationFormId != null, "the refund form is tested while the page is on the map");
        before.Should().Contain(t => t.Name.Contains("/refund"));

        var removed = await corrections.CorrectAsync(applicationId, refund, new CorrectPageRequest(Removed: true, Reason: "  retired screen, kept for old links  "));
        removed.IsSuccess.Should().BeTrue();
        removed.Value!.RemovedAt.Should().Be(Noon);
        removed.Value.RemovedReason.Should().Be("retired screen, kept for old links");
        audit.Summaries.Should().ContainSingle().Which.Should().Be("Page /refund of 'Ledger': removed from the map: retired screen, kept for old links.");

        db.TestCases.RemoveRange(db.TestCases); db.SaveChanges();
        (await forms.GenerateAsync(new GenerateFormTestsRequest(applicationId))).IsSuccess.Should().BeTrue();
        var after = db.TestCases.AsNoTracking().ToList();
        after.Should().NotContain(t => t.ApplicationFormId != null, "the form is on a removed page");
        after.Should().NotContain(t => t.Name.Contains("/refund"));
        after.Should().Contain(t => t.Name.Contains("/about"), "the page still on the map is still tested");

        (await corrections.CorrectAsync(applicationId, refund, new CorrectPageRequest(Removed: false))).Value!.RemovedAt.Should().BeNull();
        audit.Summaries.Last().Should().Be("Page /refund of 'Ledger': restored to the map.");
        db.TestCases.RemoveRange(db.TestCases); db.SaveChanges();
        await forms.GenerateAsync(new GenerateFormTestsRequest(applicationId));
        db.TestCases.AsNoTracking().Should().Contain(t => t.ApplicationFormId != null);
        _ = about;
    }

    [Fact]
    public async Task Removing_needs_a_reason_a_name_can_be_set_and_cleared_and_an_unchanged_request_audits_nothing()
    {
        var (_, corrections, db, applicationId, refund, about, audit) = Seed();

        var refused = await corrections.CorrectAsync(applicationId, refund, new CorrectPageRequest(Removed: true, Reason: "   "));
        refused.IsSuccess.Should().BeFalse();
        refused.Error!.Message.Should().StartWith("Say why the page is being removed");
        db.ApplicationPages.AsNoTracking().Single(p => p.Id == refund).RemovedAt.Should().BeNull();

        (await corrections.CorrectAsync(applicationId, about, new CorrectPageRequest(DisplayName: " About us "))).Value!.DisplayName.Should().Be("About us");
        (await corrections.CorrectAsync(applicationId, about, new CorrectPageRequest(DisplayName: new string('x', 201)))).IsSuccess.Should().BeFalse();
        (await corrections.CorrectAsync(applicationId, about, new CorrectPageRequest(DisplayName: "About us"))).IsSuccess.Should().BeTrue();
        (await corrections.CorrectAsync(applicationId, about, new CorrectPageRequest(Removed: false))).IsSuccess.Should().BeTrue();
        (await corrections.CorrectAsync(applicationId, about, new CorrectPageRequest(DisplayName: ""))).Value!.DisplayName.Should().BeNull();
        audit.Summaries.Should().Equal("Page /about of 'Ledger': renamed to \"About us\".", "Page /about of 'Ledger': name cleared (was \"About us\").");

        (await corrections.CorrectAsync(Guid.NewGuid(), about, new CorrectPageRequest(DisplayName: "x"))).IsSuccess.Should().BeFalse("a page is corrected only through its own application");
    }

    private static (FormTestingService, PageCorrectionService, QaNxtDbContext, Guid, Guid, Guid, Audit) Seed()
    {
        var tenant = new TenantContext();
        var db = new QaNxtDbContext(new DbContextOptionsBuilder<QaNxtDbContext>().UseInMemoryDatabase(Guid.NewGuid().ToString())
            .ConfigureWarnings(w => w.Ignore(Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning)).Options, tenant, new Clock());
        var project = new Project { OrganizationId = OrgId, Name = "Ledger", Key = "LDG" };
        var application = new QaNxt.Domain.Applications.Application
        {
            OrganizationId = OrgId, ProjectId = project.Id, Name = "Ledger", BaseUrl = "http://127.0.0.1:4800/", AllowedDomains = "127.0.0.1"
        };
        var page = new ApplicationPage { OrganizationId = OrgId, ApplicationId = application.Id, Url = "http://127.0.0.1:4800/refund", NormalizedUrl = "http://127.0.0.1:4800/refund", Route = "/refund", Title = "Refund", Kind = PageKind.Form, HttpStatus = 200 };
        var about = new ApplicationPage { OrganizationId = OrgId, ApplicationId = application.Id, Url = "http://127.0.0.1:4800/about", NormalizedUrl = "http://127.0.0.1:4800/about", Route = "/about", Title = "About", Kind = PageKind.Detail, HttpStatus = 200 };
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
            db.Projects.Add(project); db.Applications.Add(application); db.ApplicationPages.AddRange(page, about); db.ApplicationForms.Add(form);
            db.SaveChanges();
        }
        tenant.SetOrganization(OrgId);
        var audit = new Audit();
        return (new FormTestingService(db, new User(), new Clock(), new Audit(), new NoCredentials(), NullLogger<FormTestingService>.Instance),
            new PageCorrectionService(db, new Clock(), new User(), audit), db, application.Id, page.Id, about.Id, audit);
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
        public List<string> Summaries { get; } = new();
        public Task LogAsync(AuditAction action, string entityType, Guid? entityId, string summary, object? changes = null, bool succeeded = true,
            Guid? organizationId = null, Guid? projectId = null, Guid? userId = null, string? userEmail = null, CancellationToken ct = default)
        { Summaries.Add(summary); return Task.CompletedTask; }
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
