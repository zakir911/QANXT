using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Diagnosis;
using QaNxt.Domain.Diagnosis;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Projects;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;
using Xunit;

namespace QaNxt.UnitTests.Diagnosis;

/// <summary>
/// The approval workflow for locator healing.
/// </summary>
/// <remarks>
/// This is where one of the two house rules is actually enforced: nothing changes itself
/// without asking. The worker may heal a run in flight, but a stored test changes only here,
/// only on a person's instruction, and the change is always reversible because the original
/// locator is kept rather than reconstructed.
///
/// A defect in this file would not look like a defect. It would look like the product quietly
/// getting better at keeping tests green — which is exactly what a testing tool must never do
/// on its own, because a test edited to pass is a test that has stopped asking its question.
/// </remarks>
public class HealingServiceTests
{
    private static readonly Guid OrgId = Guid.Parse("55555555-5555-5555-5555-555555555555");
    private static readonly Guid UserId = Guid.Parse("66666666-6666-6666-6666-666666666666");
    private static readonly DateTimeOffset Noon = new(2026, 11, 30, 12, 0, 0, TimeSpan.Zero);

    private sealed class TestTenantContext : ITenantContext
    {
        private int _depth;
        public Guid? OrganizationId { get; private set; } = OrgId;
        public bool IsSystemContext => _depth > 0;
        public void SetOrganization(Guid organizationId) => OrganizationId = organizationId;
        public IDisposable EnterSystemContext(string reason) { _depth++; return new Scope(() => _depth--); }
        private sealed class Scope(Action onDispose) : IDisposable { public void Dispose() => onDispose(); }
    }

    private sealed class FixedClock : IClock { public DateTimeOffset UtcNow => Noon; }

    private sealed class TestCurrentUser : ICurrentUser
    {
        public Guid? UserId => HealingServiceTests.UserId;
        public Guid? OrganizationId => OrgId;
        public string? Email => "reviewer@qanxt.test";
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

    private static LocatorDescriptor Role(string name) => new()
    {
        Strategy = LocatorStrategy.Role, Value = "button", Name = name
    };

    private static LocatorDescriptor Css(string selector) => new()
    {
        Strategy = LocatorStrategy.Css, Value = selector
    };

    private sealed class Harness
    {
        public QaNxtDbContext Db { get; }
        public HealingService Service { get; }
        public RecordingAudit Audit { get; } = new();
        public TestCase TestCase { get; }
        public TestStep Step { get; }
        public HealingEvent Event { get; }

        public Harness(HealingOutcome outcome = HealingOutcome.Proposed,
            string? originalJson = null, string? healedJson = null, bool withStep = true)
        {
            var tenant = new TestTenantContext();
            var options = new DbContextOptionsBuilder<QaNxtDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString())
                .ConfigureWarnings(w => w.Ignore(
                    Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning))
                .Options;
            Db = new QaNxtDbContext(options, tenant, new FixedClock());

            var project = new Project { OrganizationId = OrgId, Name = "Freight", Key = "FR" };
            TestCase = new TestCase
            {
                OrganizationId = OrgId, ProjectId = project.Id,
                Name = "Raise an invoice", Version = 3
            };
            Step = new TestStep
            {
                OrganizationId = OrgId, TestCaseId = TestCase.Id, Order = 1,
                Description = "Press Raise", Action = BrowserActionType.Click,
                TargetJson = (originalJson is null ? Role("Raise") : Css("#old")).ToJson()
            };

            Event = new HealingEvent
            {
                OrganizationId = OrgId, ProjectId = project.Id,
                TestCaseId = TestCase.Id, TestStepId = withStep ? Step.Id : Guid.NewGuid(),
                OriginalLocatorJson = originalJson ?? Role("Raise").ToJson(),
                HealedLocatorJson = healedJson ?? Role("Raise an invoice").ToJson(),
                Reason = "The accessible name changed.", Confidence = 88,
                PolicyAtTime = HealingPolicy.Suggest, Outcome = outcome,
                OccurredAt = Noon.AddMinutes(-5)
            };

            using (tenant.EnterSystemContext("seed"))
            {
                Db.Projects.Add(project);
                Db.TestCases.Add(TestCase);
                if (withStep) Db.TestSteps.Add(Step);
                Db.HealingEvents.Add(Event);
                Db.SaveChanges();
            }

            Service = new HealingService(Db, new TestCurrentUser(), new FixedClock(), Audit,
                NullLogger<HealingService>.Instance);
        }

        public string StepTargetNow()
            => Db.TestSteps.AsNoTracking().First(s => s.Id == Step.Id).TargetJson;
    }

    // ---- a stored test changes only on a person's instruction ------------------------

    [Fact]
    public async Task Approving_is_the_only_thing_that_rewrites_the_stored_locator()
    {
        var harness = new Harness();
        var before = harness.StepTargetNow();

        // Listing and reading a proposal change nothing.
        await harness.Service.ListAsync(null, null, 50);
        await harness.Service.GetAsync(harness.Event.Id);
        harness.StepTargetNow().Should().Be(before);

        var approved = await harness.Service.ApproveAsync(harness.Event.Id, "looks right");

        approved.IsSuccess.Should().BeTrue();
        harness.StepTargetNow().Should().NotBe(before);
        harness.StepTargetNow().Should().Contain("Raise an invoice");
    }

    [Fact]
    public async Task Rejecting_leaves_the_stored_locator_exactly_as_it_was()
    {
        var harness = new Harness();
        var before = harness.StepTargetNow();

        var rejected = await harness.Service.RejectAsync(harness.Event.Id, "the control moved on purpose");

        rejected.IsSuccess.Should().BeTrue();
        rejected.Value!.Outcome.Should().Be(HealingOutcome.Rejected);
        harness.StepTargetNow().Should().Be(before);
    }

    [Fact]
    public async Task An_approval_is_attributable_to_the_person_who_gave_it_and_the_moment_they_did()
    {
        var harness = new Harness();
        var approved = await harness.Service.ApproveAsync(harness.Event.Id, "approved on the call");

        approved.Value!.ReviewedByUserId.Should().Be(UserId);
        approved.Value.ReviewedAt.Should().Be(Noon);
        approved.Value.ReviewComment.Should().Be("approved on the call");
    }

    [Fact]
    public async Task An_approval_leaves_a_trail_naming_both_locators_and_the_confidence()
    {
        var harness = new Harness();
        await harness.Service.ApproveAsync(harness.Event.Id, null);

        var entry = harness.Audit.Entries.Should()
            .ContainSingle(e => e.Action == AuditAction.HealingApproved).Subject;
        entry.Summary.Should().Contain("Press Raise");
        entry.Summary.Should().Contain("88% confidence");
        entry.Summary.Should().Contain("->");
    }

    [Fact]
    public async Task A_rejection_leaves_a_trail_too_and_says_so_when_no_reason_was_given()
    {
        var harness = new Harness();
        await harness.Service.RejectAsync(harness.Event.Id, null);

        harness.Audit.Entries.Should().ContainSingle(e => e.Action == AuditAction.HealingRejected)
            .Which.Summary.Should().Contain("no comment given");
    }

    [Fact]
    public async Task Approving_versions_the_test_so_past_executions_still_describe_what_they_ran()
    {
        var harness = new Harness();
        await harness.Service.ApproveAsync(harness.Event.Id, null);

        var testCase = harness.Db.TestCases.AsNoTracking().First(tc => tc.Id == harness.TestCase.Id);
        testCase.Version.Should().Be(4);
        testCase.UpdatedByUserId.Should().Be(UserId);
    }

    [Fact]
    public async Task Approving_counts_the_heal_on_the_step_so_a_repeatedly_repaired_step_is_visible()
    {
        var harness = new Harness();
        await harness.Service.ApproveAsync(harness.Event.Id, null);

        harness.Db.TestSteps.AsNoTracking().First(s => s.Id == harness.Step.Id)
            .HealCount.Should().Be(1);
    }

    // ---- reverting is exact, not reconstructed --------------------------------------

    [Fact]
    public async Task Reverting_restores_the_original_locator_byte_for_byte()
    {
        // The original is kept on the event precisely so this is not guesswork.
        var harness = new Harness();
        var before = harness.StepTargetNow();

        await harness.Service.ApproveAsync(harness.Event.Id, null);
        harness.StepTargetNow().Should().NotBe(before);

        var reverted = await harness.Service.RevertAsync(harness.Event.Id, "it broke the next run");

        reverted.IsSuccess.Should().BeTrue();
        reverted.Value!.Outcome.Should().Be(HealingOutcome.Reverted);
        harness.StepTargetNow().Should().Be(before);
    }

    [Fact]
    public async Task Reverting_versions_the_test_again_rather_than_pretending_nothing_happened()
    {
        var harness = new Harness();
        await harness.Service.ApproveAsync(harness.Event.Id, null);
        await harness.Service.RevertAsync(harness.Event.Id, null);

        harness.Db.TestCases.AsNoTracking().First(tc => tc.Id == harness.TestCase.Id)
            .Version.Should().Be(5);
    }

    [Fact]
    public async Task Only_an_approved_proposal_can_be_reverted()
    {
        foreach (var outcome in new[]
                 { HealingOutcome.Proposed, HealingOutcome.Rejected, HealingOutcome.Failed })
        {
            var harness = new Harness(outcome);
            var reverted = await harness.Service.RevertAsync(harness.Event.Id, null);

            reverted.IsSuccess.Should().BeFalse($"a {outcome} proposal was never applied");
            reverted.Error!.Message.Should().Contain("Only an approved proposal can be reverted");
        }
    }

    [Fact]
    public async Task A_revert_leaves_a_trail_naming_what_was_restored()
    {
        var harness = new Harness();
        await harness.Service.ApproveAsync(harness.Event.Id, null);
        await harness.Service.RevertAsync(harness.Event.Id, null);

        harness.Audit.Entries.Should().Contain(e => e.Action == AuditAction.HealingApplied
                                                 && e.Summary.Contains("restored"));
    }

    // ---- a decision is made once ---------------------------------------------------

    [Fact]
    public async Task A_proposal_already_decided_cannot_be_decided_again()
    {
        foreach (var outcome in new[]
                 { HealingOutcome.Approved, HealingOutcome.Rejected, HealingOutcome.Reverted })
        {
            var harness = new Harness(outcome);

            var approved = await harness.Service.ApproveAsync(harness.Event.Id, null);
            approved.IsSuccess.Should().BeFalse($"a {outcome} proposal is already decided");
            approved.Error!.Code.Should().Be("already_reviewed");

            var rejected = await harness.Service.RejectAsync(harness.Event.Id, null);
            rejected.IsSuccess.Should().BeFalse($"a {outcome} proposal is already decided");
            rejected.Error!.Code.Should().Be("already_reviewed");
        }
    }

    [Fact]
    public async Task Approving_twice_does_not_rewrite_the_locator_a_second_time()
    {
        var harness = new Harness();
        await harness.Service.ApproveAsync(harness.Event.Id, "first");
        var afterFirst = harness.StepTargetNow();

        var again = await harness.Service.ApproveAsync(harness.Event.Id, "second");

        again.IsSuccess.Should().BeFalse();
        harness.StepTargetNow().Should().Be(afterFirst);
        harness.Db.TestSteps.AsNoTracking().First(s => s.Id == harness.Step.Id)
            .HealCount.Should().Be(1);
    }

    // ---- refusing rather than guessing ---------------------------------------------

    [Fact]
    public async Task A_proposal_that_does_not_exist_is_not_found_on_every_verb()
    {
        var harness = new Harness();
        var missing = Guid.NewGuid();

        (await harness.Service.GetAsync(missing)).IsSuccess.Should().BeFalse();
        (await harness.Service.ApproveAsync(missing, null)).IsSuccess.Should().BeFalse();
        (await harness.Service.RejectAsync(missing, null)).IsSuccess.Should().BeFalse();
        (await harness.Service.RevertAsync(missing, null)).IsSuccess.Should().BeFalse();
    }

    [Fact]
    public async Task A_proposal_whose_step_is_gone_is_refused_rather_than_applied_elsewhere()
    {
        var harness = new Harness(withStep: false);
        var approved = await harness.Service.ApproveAsync(harness.Event.Id, null);

        approved.IsSuccess.Should().BeFalse();
        approved.Error!.Message.Should().Contain("test step this proposal refers to");
    }

    [Fact]
    public async Task A_proposed_locator_that_cannot_be_read_is_refused_and_changes_nothing()
    {
        var harness = new Harness(healedJson: "not json at all");
        var before = harness.StepTargetNow();

        var approved = await harness.Service.ApproveAsync(harness.Event.Id, null);

        approved.IsSuccess.Should().BeFalse();
        approved.Error!.Message.Should().Contain("could not be read");
        harness.StepTargetNow().Should().Be(before);
        harness.Db.HealingEvents.AsNoTracking().First(h => h.Id == harness.Event.Id)
            .Outcome.Should().Be(HealingOutcome.Proposed);
    }

    [Fact]
    public async Task An_original_locator_that_cannot_be_read_blocks_the_revert_rather_than_guessing_one()
    {
        var harness = new Harness(originalJson: "{ broken");
        await harness.Service.ApproveAsync(harness.Event.Id, null);
        var afterApproval = harness.StepTargetNow();

        var reverted = await harness.Service.RevertAsync(harness.Event.Id, null);

        reverted.IsSuccess.Should().BeFalse();
        reverted.Error!.Message.Should().Contain("cannot be reverted automatically");
        harness.StepTargetNow().Should().Be(afterApproval);
    }

    [Fact]
    public async Task A_review_comment_longer_than_the_column_is_cut_rather_than_losing_the_decision()
    {
        var harness = new Harness();
        var approved = await harness.Service.ApproveAsync(harness.Event.Id, new string('x', 3000));

        approved.IsSuccess.Should().BeTrue();
        approved.Value!.ReviewComment!.Length.Should().Be(2000);
    }

    [Fact]
    public async Task An_empty_comment_is_stored_as_none_rather_than_as_an_empty_string()
    {
        var harness = new Harness();
        (await harness.Service.ApproveAsync(harness.Event.Id, "")).Value!.ReviewComment.Should().BeNull();
    }

    // ---- what the list shows -------------------------------------------------------

    [Fact]
    public async Task The_list_names_the_test_and_the_step_a_proposal_belongs_to()
    {
        var harness = new Harness();
        var listed = await harness.Service.ListAsync(null, null, 50);

        listed.Should().ContainSingle();
        listed[0].TestCaseName.Should().Be("Raise an invoice");
        listed[0].StepDescription.Should().Be("Press Raise");
        listed[0].OriginalLocator.Should().NotBe(harness.Event.OriginalLocatorJson);
    }

    [Fact]
    public async Task A_proposal_whose_test_or_step_was_deleted_still_lists_rather_than_vanishing()
    {
        // A proposal nobody can see is a decision nobody will take.
        var harness = new Harness(withStep: false);
        var listed = await harness.Service.ListAsync(null, null, 50);

        listed.Should().ContainSingle();
        listed[0].StepDescription.Should().Be("(deleted step)");
    }

    [Fact]
    public async Task A_locator_that_cannot_be_read_is_shown_as_its_raw_text_rather_than_hidden()
    {
        var harness = new Harness(healedJson: "not json at all");
        var listed = await harness.Service.ListAsync(null, null, 50);

        listed[0].HealedLocator.Should().Be("not json at all");
    }

    [Fact]
    public async Task The_list_filters_by_project_and_by_outcome()
    {
        var harness = new Harness();
        (await harness.Service.ListAsync(harness.Event.ProjectId, null, 50)).Should().ContainSingle();
        (await harness.Service.ListAsync(Guid.NewGuid(), null, 50)).Should().BeEmpty();
        (await harness.Service.ListAsync(null, HealingOutcome.Proposed, 50)).Should().ContainSingle();
        (await harness.Service.ListAsync(null, HealingOutcome.Approved, 50)).Should().BeEmpty();
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-5)]
    [InlineData(100_000)]
    public async Task A_nonsense_page_size_is_clamped_rather_than_returning_nothing_or_everything(int limit)
    {
        var harness = new Harness();
        (await harness.Service.ListAsync(null, null, limit)).Should().ContainSingle();
    }
}
