namespace QaNxt.Api.Configuration;

/// <summary>Branding is configuration, never a literal in logic. The console reads these
/// from /api/v1/meta, so renaming the product is an environment change.</summary>
public sealed class ProductOptions
{
    public string Name { get; set; } = "QA NXT";
    public string Tagline { get; set; } = "Your AI Quality Engineer";
    /// <summary>Left empty, the version is the one stamped into this build from the repository
    /// (<see cref="BuildInfo"/>), so it moves with every commit. Set it only to override that.</summary>
    public string Version { get; set; } = string.Empty;
}

public sealed class SecurityOptions
{
    public string[] CorsOrigins { get; set; } = Array.Empty<string>();
    public int RateLimitPermitPerMinute { get; set; } = 300;
    /// <summary>Hosts every project may target, on top of each application's own allowlist.</summary>
    public string[] GlobalTargetAllowlist { get; set; } = Array.Empty<string>();
    /// <summary>Local development targets the demo bank on localhost, so this defaults on
    /// in Development and must be turned off for any internet-facing deployment.</summary>
    public bool AllowPrivateNetworkTargets { get; set; }
    /// <summary>Shared secret a worker presents to exchange for job-scoped tokens.</summary>
    public string WorkerToken { get; set; } = string.Empty;
}

/// <summary>Where the console reads the golden test report from. The API never writes
/// these files; it only serves what a golden run produced.</summary>
public sealed class VerificationOptions
{
    /// <summary>Absolute, or relative to the API's content root. Empty means "find the
    /// repository's verification/reports by walking up from the content root", which is
    /// what a local development stack wants.</summary>
    public string ReportDirectory { get; set; } = string.Empty;
}
