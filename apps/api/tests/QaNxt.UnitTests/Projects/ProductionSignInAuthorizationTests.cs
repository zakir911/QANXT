using QaNxt.Application.Abstractions;
using QaNxt.Application.Projects;
using QaNxt.Domain.Enums;
using QaNxt.Infrastructure.Persistence;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;
using EnvironmentEntity = QaNxt.Domain.Projects.Environment;

namespace QaNxt.UnitTests.Projects;

/// <summary>
/// Authorizing a security scan to sign in to a production environment.
/// </summary>
/// <remarks>
/// <para>
/// Production refuses every state-changing request, and a sign-in is a POST. Measured on the
/// lab: seven requests refused, the sign-in among them, so a production scan held no identity
/// and every check needing one reported inconclusive. Safe, and nearly useless — broken access
/// control is the largest category there is and none of it can be examined anonymously.
/// </para>
/// <para>
/// So the environment's owner may authorize authentication, as a third switch on top of the
/// two that already exist. What these pin is the shape of that decision rather than what the
/// scan then does: it is off unless asked for, it cannot stand without the authorization it
/// depends on, and withdrawing that authorization takes it with it. A flag that outlived the
/// permission it hangs off would be an authorization nobody granted.
/// </para>
/// </remarks>
public class ProductionSignInAuthorizationTests
{
    private static readonly Guid OrgId = Guid.Parse("11111111-1111-1111-1111-111111111111");
    private static readonly Guid ProjectId = Guid.Parse("33333333-3333-3333-3333-333333333333");
    private static readonly Guid UserId = Guid.Parse("44444444-4444-4444-4444-444444444444");
    private static readonly DateTimeOffset Noon = new(2026, 12, 7, 12, 0, 0, TimeSpan.Zero);

    private const string Reason =
        "Authorized by Ada for the pre-release soak, reviewed with the platform team on 2026-12-07.";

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

    private sealed class Owner : ICurrentUser
    {
        public Guid? UserId => ProductionSignInAuthorizationTests.UserId;
        public Guid? OrganizationId => OrgId;
        public string? Email => "ada@example.test";
        public bool IsAuthenticated => true;
        public IReadOnlySet<string> Permissions => new HashSet<string>();
        public bool HasPermission(string permission) => true;
        public string? CorrelationId => null;
    }

    private sealed class RecordingAudit : IAuditLogger
    {
        public List<string> Summaries { get; } = new();
        public Task LogAsync(AuditAction action, string entityType, Guid? entityId, string summary,
            object? changes = null, bool succeeded = true, Guid? organizationId = null,
            Guid? projectId = null, Guid? userId = null, string? userEmail = null,
            CancellationToken ct = default)
        {
            Summaries.Add(summary);
            return Task.CompletedTask;
        }
    }

    private static (EnvironmentService service, QaNxtDbContext db, RecordingAudit audit, Guid id)
        WithProductionEnvironment()
    {
        var tenant = new TestTenantContext();
        var options = new DbContextOptionsBuilder<QaNxtDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .Options;
        var db = new QaNxtDbContext(options, tenant, new FixedClock());

        var environment = new EnvironmentEntity
        {
            Id = Guid.NewGuid(), OrganizationId = OrgId, ProjectId = ProjectId,
            Name = "Production", Key = "prod", Kind = EnvironmentKind.Production,
            BaseUrl = "https://app.example.test", IsProduction = true
        };
        db.Environments.Add(environment);
        db.SaveChanges();

        var audit = new RecordingAudit();
        var service = new EnvironmentService(db, new Owner(), audit, new FixedClock(),
            NullLogger<EnvironmentService>.Instance);
        return (service, db, audit, environment.Id);
    }

    [Fact]
    public async Task Authorizing_production_does_not_authorize_signing_in_to_it()
    {
        // The default, and the whole reason this is a third switch rather than part of the
        // second. Somebody authorizing production testing has not thereby agreed that a scan
        // may create sessions on it.
        var (service, db, _, id) = WithProductionEnvironment();

        var result = await service.AuthorizeProductionAsync(id, new AuthorizeProductionRequest(true, Reason));

        result.IsSuccess.Should().BeTrue();
        result.Value!.ProductionTestingAuthorized.Should().BeTrue();
        result.Value.ProductionSignInAuthorized.Should().BeFalse();
        (await db.Environments.FirstAsync(e => e.Id == id))
            .ProductionSignInAuthorized.Should().BeFalse();
    }

    [Fact]
    public async Task Signing_in_can_be_authorized_alongside_it()
    {
        var (service, db, audit, id) = WithProductionEnvironment();

        var result = await service.AuthorizeProductionAsync(
            id, new AuthorizeProductionRequest(true, Reason, SignInAuthorized: true));

        result.IsSuccess.Should().BeTrue();
        result.Value!.ProductionSignInAuthorized.Should().BeTrue();
        (await db.Environments.FirstAsync(e => e.Id == id))
            .ProductionSignInAuthorized.Should().BeTrue();

        // The trail says which of the two was granted. "Production testing authorized" on its
        // own cannot be read back later to mean "and it may sign in", and somebody auditing
        // this afterwards is entitled to know which.
        audit.Summaries.Should().Contain(s =>
            s.Contains("including signing in with the application's declared credentials"));
    }

    [Fact]
    public async Task Authorizing_the_sign_in_without_authorizing_production_grants_nothing()
    {
        // The combination that must not be reachable: a sign-in authorization standing on an
        // environment nobody may test. It would be an authorization nobody granted, and the
        // launcher reads both.
        var (service, db, _, id) = WithProductionEnvironment();

        var result = await service.AuthorizeProductionAsync(
            id, new AuthorizeProductionRequest(false, string.Empty, SignInAuthorized: true));

        result.IsSuccess.Should().BeTrue();
        result.Value!.ProductionTestingAuthorized.Should().BeFalse();
        result.Value.ProductionSignInAuthorized.Should().BeFalse();
        (await db.Environments.FirstAsync(e => e.Id == id))
            .ProductionSignInAuthorized.Should().BeFalse();
    }

    [Fact]
    public async Task Withdrawing_the_authorization_takes_the_sign_in_with_it()
    {
        // Withdrawing authorization is meant to stop testing. A flag left standing afterwards
        // would be the one thing that outlived the decision it belonged to.
        var (service, db, _, id) = WithProductionEnvironment();
        await service.AuthorizeProductionAsync(
            id, new AuthorizeProductionRequest(true, Reason, SignInAuthorized: true));
        (await db.Environments.FirstAsync(e => e.Id == id))
            .ProductionSignInAuthorized.Should().BeTrue("the precondition this test needs");

        await service.AuthorizeProductionAsync(id, new AuthorizeProductionRequest(false, string.Empty));

        var after = await db.Environments.FirstAsync(e => e.Id == id);
        after.ProductionTestingAuthorized.Should().BeFalse();
        after.ProductionSignInAuthorized.Should().BeFalse();
    }

    [Fact]
    public async Task Granting_it_still_needs_a_written_reason()
    {
        // The existing rule, asserted again from this side: the new flag is not a way around
        // having to say why. An authorization nobody can account for later is indistinguishable
        // from an accident.
        var (service, db, _, id) = WithProductionEnvironment();

        var result = await service.AuthorizeProductionAsync(
            id, new AuthorizeProductionRequest(true, "too short", SignInAuthorized: true));

        result.IsSuccess.Should().BeFalse();
        (await db.Environments.FirstAsync(e => e.Id == id))
            .ProductionSignInAuthorized.Should().BeFalse();
    }
}
