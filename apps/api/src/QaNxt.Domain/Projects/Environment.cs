using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;

namespace QaNxt.Domain.Projects;

/// <summary>A deployment of the application under test (QA, staging, …). Environment
/// variables are stored as an encrypted JSON blob when they hold secrets.</summary>
public class Environment : BaseEntity, ITenantOwned
{
    public Guid OrganizationId { get; set; }
    public Guid ProjectId { get; set; }
    public Project? Project { get; set; }

    public string Name { get; set; } = string.Empty;
    /// <summary>Short, unique within the project; what `--environment` takes.</summary>
    public string Key { get; set; } = string.Empty;
    public EnvironmentKind Kind { get; set; } = EnvironmentKind.Development;

    public string BaseUrl { get; set; } = string.Empty;
    /// <summary>Where the API lives when it is not served from the same origin as the UI.</summary>
    public string? ApiBaseUrl { get; set; }

    public bool IsProduction { get; set; }

    /// <summary>Testing a production environment needs this set deliberately, per
    /// environment, on top of the environment being marked production. Two switches rather
    /// than one, because the cost of getting this wrong is paid by real customers.</summary>
    public bool ProductionTestingAuthorized { get; set; }
    public string? ProductionAuthorizationNote { get; set; }
    public Guid? ProductionAuthorizedByUserId { get; set; }
    public DateTimeOffset? ProductionAuthorizedAt { get; set; }

    /// <summary>Whether a security scan of this environment may sign in with the credentials
    /// its application declares. A third switch, off even when the two above are on.
    ///
    /// <para>Without it a production scan reads the unauthenticated surface and nothing else,
    /// because a sign-in is a POST and the guard refuses every state change against
    /// production. That is safe and it is narrow: broken access control — IDOR, horizontal and
    /// vertical privilege escalation, the largest category there is — can only be examined by
    /// an identity, so a scan that cannot hold one finds missing headers and little else.</para>
    ///
    /// <para>It authorizes <em>authentication</em> and nothing more. Every other state change
    /// against production stays refused, and so does a sign-in attempt carrying a password the
    /// application did not declare: the lockout probe deliberately submits wrong ones, and a
    /// scan must never risk locking a real person out of a real system.</para>
    ///
    /// <para>Per environment rather than per organization because whoever owns a deployment is
    /// the one who knows whether a synthetic account may sign in to it.</para></summary>
    public bool ProductionSignInAuthorized { get; set; }

    /// <summary>Comma-separated hosts this environment may reach, on top of the
    /// application's own allowlist. Narrowing, never widening.</summary>
    public string? AllowedDomains { get; set; }

    /// <summary>Requests per minute QA NXT will make of this environment. Zero means the
    /// platform default.</summary>
    public int RateLimitPerMinute { get; set; }

    public bool IsEnabled { get; set; } = true;
    /// <summary>Production environments refuse destructive test data operations by default.</summary>
    public bool AllowDestructiveTests { get; set; }
    public string? VariablesJson { get; set; }
    public string? EncryptedSecretsJson { get; set; }
}
