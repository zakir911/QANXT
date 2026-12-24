using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Projects;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>REG-010: an intended behaviour change is accepted by a person, versioned and recorded.</summary>
public class BehaviourChangeTests
{
    private static readonly Guid OrgId = Guid.Parse("dddddddd-dddd-dddd-dddd-dddddddddddd");
    private static readonly Guid UserId = Guid.Parse("eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee");
    private static readonly DateTimeOffset Now = new(2026, 12, 24, 12, 0, 0, TimeSpan.Zero);

    private sealed class Tenant : ITenantContext
    {
        private int _depth;
        public Guid? OrganizationId { get; private set; } = OrgId;
        public bool IsSystemContext => _depth > 0;
        public void SetOrganization(Guid organizationId) => OrganizationId = organizationId;
        public IDisposable EnterSystemContext(string reason) { _depth++; return new Scope(() => _depth--); }
        private sealed class Scope(Action onDispose) : IDisposable { public void Dispose() => onDispose(); }
    }
    private sealed class Clock : IClock { public DateTimeOffset UtcNow => Now; }
    private sealed class User : ICurrentUser
    {
        public Guid? UserId => BehaviourChangeTests.UserId;
        public Guid? OrganizationId => OrgId;
        public string? Email => "lead@qanxt.test";
        public bool IsAuthenticated => true;
        public IReadOnlySet<string> Permissions => new HashSet<string>();
        public bool HasPermission(string permission) => true;
        public string? CorrelationId => null;
    }
    private sealed class Audit : IAuditLogger
    {
        public List<string> Entries { get; } = new();
        public Task LogAsync(AuditAction action, string entityType, Guid? entityId, string summary, object? changes = null, bool succeeded = true,
            Guid? organizationId = null, Guid? projectId = null, Guid? userId = null, string? userEmail = null, CancellationToken ct = default)
        { Entries.Add($"{action}: {summary}"); return Task.CompletedTask; }
    }

    private sealed class Harness
    {
        public QaNxtDbContext Db { get; }
        public Audit Audit { get; } = new();
        public BehaviourChangeService Service { get; }
        public TestCase Test { get; }
        public TestStep Step { get; }
        public Harness(BrowserActionType kind = BrowserActionType.AssertText, string expected = "Total")
        {
            var tenant = new Tenant();
            Db = new QaNxtDbContext(new DbContextOptionsBuilder<QaNxtDbContext>().UseInMemoryDatabase(Guid.NewGuid().ToString()).Options, tenant, new Clock());
            var project = new Project { OrganizationId = OrgId, Name = "Bank", Key = "BK" };
            Test = new TestCase { OrganizationId = OrgId, ProjectId = project.Id, Reference = "TC-0042", Name = "Statement heading", Tags = string.Empty };
            Step = new TestStep { OrganizationId = OrgId, TestCaseId = Test.Id, Order = 3, Description = "The heading reads Total", Action = kind, Value = expected };
            using (tenant.EnterSystemContext("seed"))
            {
                Db.AddRange(project, Test, Step);
                Db.SaveChanges();
            }
            Service = new BehaviourChangeService(Db, new User(), new Clock(), Audit);
        }
        public Guid Failed(string message, ExecutionStatus status = ExecutionStatus.Failed, bool tied = true, BrowserActionType? kind = null)
        {
            var action = new TestAction { OrganizationId = OrgId, TestExecutionId = Guid.NewGuid(), TestStepId = tied ? Step.Id : null, Order = 3,
                Action = kind ?? Step.Action, Status = status, ErrorMessage = message };
            Db.TestActions.Add(action);
            Db.SaveChanges();
            return action.Id;
        }
    }

    private const string TextFailed = "Expected the element to contain \"Total\" but it read \"Total (incl. VAT)\" (waited 5000ms).";

    [Fact]
    public async Task The_value_read_becomes_the_expectation_versioned_and_recorded_against_the_person()
    {
        var h = new Harness();
        var result = await h.Service.AcceptAsync(h.Failed(TextFailed), new AcceptBehaviourRequest("Totals now show VAT, per CR-118"));
        result.IsSuccess.Should().BeTrue(result.Error?.Message);
        result.Value!.Previous.Should().Be("Total");
        result.Value.Accepted.Should().Be("Total (incl. VAT)");
        result.Value.Version.Should().Be(2);
        h.Step.Value.Should().Be("Total (incl. VAT)");
        h.Test.UpdatedByUserId.Should().Be(UserId, "so regeneration leaves an accepted change alone");

        var versions = h.Db.TestCaseVersions.Where(v => v.TestCaseId == h.Test.Id).OrderBy(v => v.Version).ToList();
        versions.Select(v => v.Version).Should().Equal(1, 2);
        versions[0].SnapshotJson.Should().Contain("\"Value\":\"Total\"", "the old expectation is kept");
        versions[1].ChangedByUserId.Should().Be(UserId);
        versions[1].ChangeSummary.Should().Be("Accepted new behaviour at step 3: \"Total\" is now \"Total (incl. VAT)\". Reason: Totals now show VAT, per CR-118");
        h.Audit.Entries.Should().ContainSingle().Which.Should().StartWith("TestCaseUpdated: TC-0042: Accepted new behaviour");
    }

    [Fact]
    public async Task A_field_value_assertion_can_be_accepted_too()
    {
        var h = new Harness(BrowserActionType.AssertValue, "10.00");
        var result = await h.Service.AcceptAsync(h.Failed("Expected the value \"10.00\" but found \"10.50\" (waited 100ms)."), new AcceptBehaviourRequest("Fee rose"));
        result.IsSuccess.Should().BeTrue();
        h.Step.Value.Should().Be("10.50");
    }

    [Theory]
    [InlineData("", "Say why")]
    [InlineData("   ", "Say why")]
    public async Task A_reason_is_required(string reason, string message)
    {
        var h = new Harness();
        (await h.Service.AcceptAsync(h.Failed(TextFailed), new AcceptBehaviourRequest(reason))).Error!.Message.Should().StartWith(message);
        h.Step.Value.Should().Be("Total");
    }

    [Fact]
    public async Task An_empty_reading_is_never_accepted()
    {
        var h = new Harness();
        var r = await h.Service.AcceptAsync(h.Failed("Expected the element to contain \"Total\" but it read \"\" (waited 5000ms)."), new AcceptBehaviourRequest("x"));
        r.Error!.Message.Should().StartWith("The assertion read nothing.");
        h.Step.Value.Should().Be("Total");
        h.Db.TestCaseVersions.Should().BeEmpty();
    }

    [Fact]
    public async Task A_test_changed_since_the_run_is_not_changed_again()
    {
        var h = new Harness(expected: "Grand total");
        var r = await h.Service.AcceptAsync(h.Failed(TextFailed), new AcceptBehaviourRequest("x"));
        r.Error!.Message.Should().Be("The test has changed since this run: the step now expects \"Grand total\", not \"Total\". Run it again and accept from that run.");
    }

    [Fact]
    public async Task Only_a_failed_assertion_tied_to_a_step_that_read_a_value_can_be_accepted()
    {
        var h = new Harness();
        (await h.Service.AcceptAsync(h.Failed(TextFailed, ExecutionStatus.Passed), new AcceptBehaviourRequest("x"))).Error!.Message.Should().StartWith("Only a failed assertion");
        (await h.Service.AcceptAsync(h.Failed(TextFailed, tied: false), new AcceptBehaviourRequest("x"))).Error!.Message.Should().StartWith("This result is not tied");
        (await h.Service.AcceptAsync(h.Failed("No element matched testId=total"), new AcceptBehaviourRequest("x"))).Error!.Message.Should().StartWith("Only a text or field-value assertion");
        (await h.Service.AcceptAsync(h.Failed(TextFailed, kind: BrowserActionType.Click), new AcceptBehaviourRequest("x"))).IsSuccess.Should().BeFalse("a click's failure reads no value");
        (await h.Service.AcceptAsync(Guid.NewGuid(), new AcceptBehaviourRequest("x"))).IsSuccess.Should().BeFalse();
        h.Step.Value.Should().Be("Total");
    }

    [Fact]
    public void A_quoted_value_containing_quotes_is_read_whole()
        => BehaviourChangeService.Observed(BrowserActionType.AssertText,
            "Expected the element to contain \"Say \"hi\"\" but it read \"Say \"hello\"\" (waited 1ms).")
            .Should().Be(("Say \"hi\"", "Say \"hello\""));
}
