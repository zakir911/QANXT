using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Forms;
using QaNxt.Application.Testing;
using AppEntity = QaNxt.Domain.Applications.Application;
using QaNxt.Domain.Applications;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Identity;
using QaNxt.Domain.Projects;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>TSC-052: a person can challenge the reason the tool gave for a gap. The challenge
/// becomes a review task carrying both reasons; it does not change the gap or the figure, it
/// survives the gap being rewritten by regeneration, and a second challenge joins the first.</summary>
public class GapDisputeTests
{
    private static readonly Guid OrgId = Guid.Parse("52525252-5252-5252-5252-525252525252");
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
    private sealed class Person(Guid? id) : ICurrentUser
    {
        public Guid? UserId => id;
        public Guid? OrganizationId => OrgId;
        public string? Email => "tester@qanxt.test";
        public bool IsAuthenticated => id is not null;
        public IReadOnlySet<string> Permissions => new HashSet<string>();
        public bool HasPermission(string permission) => true;
        public string? CorrelationId => null;
    }
    private sealed class Audit : IAuditLogger
    {
        public List<string> Lines { get; } = new();
        public Task LogAsync(AuditAction action, string entityType, Guid? entityId, string summary,
            object? changes = null, bool succeeded = true, Guid? organizationId = null,
            Guid? projectId = null, Guid? userId = null, string? userEmail = null, CancellationToken ct = default)
        { Lines.Add(summary); return Task.CompletedTask; }
    }

    private readonly QaNxtDbContext _db;
    private readonly Audit _audit = new();
    private readonly User _tester;
    private readonly Guid _applicationId;
    private readonly Guid _formId;
    private readonly Guid _projectId;

    public GapDisputeTests()
    {
        _db = new QaNxtDbContext(new DbContextOptionsBuilder<QaNxtDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .ConfigureWarnings(w => w.Ignore(Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning))
            .Options, new Tenant(), new Clock());
        var project = new Project { OrganizationId = OrgId, Name = "Shop", Key = "SH" };
        var application = new AppEntity { OrganizationId = OrgId, ProjectId = project.Id, Name = "Shop", BaseUrl = "http://127.0.0.1:4400", AllowedDomains = "127.0.0.1" };
        var form = new ApplicationForm { OrganizationId = OrgId, ApplicationId = application.Id, Name = "Checkout", Route = "/checkout", PageUrl = "http://127.0.0.1:4400/checkout", FormKey = "checkout", IsPresent = true };
        _tester = new User { OrganizationId = OrgId, Email = "tester@qanxt.test", NormalizedEmail = "TESTER@QANXT.TEST", DisplayName = "Asha Rao" };
        _db.Projects.Add(project); _db.Applications.Add(application); _db.ApplicationForms.Add(form); _db.Users.Add(_tester);
        _db.SaveChanges();
        (_projectId, _applicationId, _formId) = (project.Id, application.Id, form.Id);
    }

    private HumanVerificationService As(Guid? user) => new(_db, new Person(user), new Clock(), _audit, null!);

    private CoverageGap Gap(string missing = "server-side size limit", string field = "postcode")
    {
        var gap = new CoverageGap
        {
            OrganizationId = OrgId, ProjectId = _projectId, ApplicationId = _applicationId, ApplicationFormId = _formId, FieldKey = field,
            Category = TestCategory.Boundary, Missing = missing, Reason = "The field declares no maximum, so no limit can be tested.",
            RecommendedAction = "State the limit.", Status = CoverageGapStatus.Unknown
        };
        _db.CoverageGaps.Add(gap); _db.SaveChanges();
        return gap;
    }

    /// <summary>What the form engine does on every generation: delete its gaps and write them again.</summary>
    private CoverageGap Regenerate(CoverageGap gap)
    {
        _db.CoverageGaps.Remove(gap); _db.SaveChanges();
        return Gap(gap.Missing, gap.FieldKey!);
    }

    [Fact]
    public async Task A_disputed_gap_becomes_a_review_task_carrying_both_reasons_and_the_gap_is_unchanged()
    {
        var gap = Gap();
        var result = await As(_tester.Id).DisputeGapAsync(gap.Id, new DisputeGapRequest("  The API documents a 10 character limit.  "));

        result.IsSuccess.Should().BeTrue();
        var task = result.Value!;
        task.Origin.Should().Be(CoverageGapIdentity.DisputeOrigin);
        task.Status.Should().Be(HumanTaskStatus.Pending);
        task.Title.Should().Be("Review a disputed gap: server-side size limit");
        task.Category.Should().Be("boundary");
        task.FormId.Should().Be(_formId);
        task.Reason.Should().Be("The tool recorded \"server-side size limit\" as Unknown because: The field declares no maximum, so no limit can be tested. "
            + "Asha Rao disputes that reason: \"The API documents a 10 character limit.\"");
        task.Steps.Should().StartWith("1. Open the form Checkout, field postcode.");
        task.Comments.Should().Be("Asha Rao: \"The API documents a 10 character limit.\"");
        _audit.Lines.Should().ContainSingle().Which.Should().Be("Asha Rao disputed the reason for the gap \"server-side size limit\" on the form Checkout, field postcode; it is now a review task.");

        var stored = _db.CoverageGaps.AsNoTracking().Single();
        stored.Status.Should().Be(CoverageGapStatus.Unknown, "whether the tool was wrong is what the review decides");
        stored.Reason.Should().Be(gap.Reason);
    }

    [Fact]
    public async Task A_dispute_needs_a_person_and_a_reason_and_a_gap_that_exists()
    {
        var gap = Gap();
        (await As(null).DisputeGapAsync(gap.Id, new DisputeGapRequest("wrong"))).Error!.Code.Should().Be(Error.Forbidden("x").Code);
        (await As(_tester.Id).DisputeGapAsync(gap.Id, new DisputeGapRequest("   "))).Error!.Message.Should().Be("Say why the reason is wrong, so the review has something to check.");
        (await As(_tester.Id).DisputeGapAsync(Guid.NewGuid(), new DisputeGapRequest("wrong"))).Error!.Code.Should().Be(Error.NotFound("x").Code);
        _db.HumanVerificationTasks.Should().BeEmpty();
    }

    [Fact]
    public async Task A_second_dispute_of_a_gap_under_review_joins_it_even_after_the_gap_was_regenerated()
    {
        var gap = Gap();
        var first = (await As(_tester.Id).DisputeGapAsync(gap.Id, new DisputeGapRequest("Documented as 10."))).Value!;
        var rewritten = Regenerate(gap);
        rewritten.Id.Should().NotBe(gap.Id);

        var second = (await As(_tester.Id).DisputeGapAsync(rewritten.Id, new DisputeGapRequest("Also enforced by the server."))).Value!;
        second.Id.Should().Be(first.Id);
        second.Comments.Should().Be("Asha Rao: \"Documented as 10.\"\nAsha Rao: \"Also enforced by the server.\"");
        _db.HumanVerificationTasks.Count().Should().Be(1);

        // Once reviewed, a new objection opens a new review rather than reopening a verdict.
        await As(_tester.Id).RecordVerdictAsync(first.Id, new RecordHumanVerdictRequest(HumanTaskStatus.Passed, "The reason stands."));
        var third = (await As(_tester.Id).DisputeGapAsync(rewritten.Id, new DisputeGapRequest("New evidence."))).Value!;
        third.Id.Should().NotBe(first.Id);
        _db.HumanVerificationTasks.Count().Should().Be(2);
    }

    [Fact]
    public async Task A_different_gap_on_the_same_form_is_a_different_dispute()
    {
        var limit = Gap();
        var other = Gap("server-side format check");
        var otherField = Gap("server-side size limit", "city");
        var a = (await As(_tester.Id).DisputeGapAsync(limit.Id, new DisputeGapRequest("x"))).Value!;
        var b = (await As(_tester.Id).DisputeGapAsync(other.Id, new DisputeGapRequest("y"))).Value!;
        var c = (await As(_tester.Id).DisputeGapAsync(otherField.Id, new DisputeGapRequest("z"))).Value!;
        // The same field and the same missing check on another form is another gap.
        var shipping = new ApplicationForm { OrganizationId = OrgId, ApplicationId = _applicationId, Name = "Shipping", Route = "/shipping", PageUrl = "http://127.0.0.1:4400/shipping", FormKey = "shipping", IsPresent = true };
        _db.ApplicationForms.Add(shipping); _db.SaveChanges();
        var onShipping = Gap();
        onShipping.ApplicationFormId = shipping.Id; _db.SaveChanges();
        var d = (await As(_tester.Id).DisputeGapAsync(onShipping.Id, new DisputeGapRequest("w"))).Value!;
        new[] { a.Id, b.Id, c.Id, d.Id }.Distinct().Should().HaveCount(4);
    }

    [Fact]
    public async Task Coverage_shows_the_dispute_on_its_gap_after_regeneration_and_does_not_count_it_as_a_human_check()
    {
        var gap = Gap();
        var coverage = new CoverageService(_db);
        var before = (await coverage.ForApplicationAsync(_applicationId)).Value!;

        var task = (await As(_tester.Id).DisputeGapAsync(gap.Id, new DisputeGapRequest("Documented as 10."))).Value!;
        var rewritten = Regenerate(gap);
        Gap("server-side format check");

        var after = (await coverage.ForApplicationAsync(_applicationId)).Value!;
        var shown = after.Gaps.Single(g => g.Id == rewritten.Id);
        shown.DisputeTaskId.Should().Be(task.Id);
        shown.DisputeStatus.Should().Be("pending");
        after.Gaps.Single(g => g.Missing == "server-side format check").DisputeTaskId.Should().BeNull();
        after.HumanTasksByStatus.Should().BeEquivalentTo(before.HumanTasksByStatus, "a dispute reviews the tool's reasoning, not the application");
        after.Forms.Single().HumanTasks.Should().Be(before.Forms.Single().HumanTasks);
    }
}
