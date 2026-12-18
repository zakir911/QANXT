using QaNxt.Application.Text;
using QaNxt.Domain.Security;

namespace QaNxt.Application.Security;

/// <summary>
/// Why a scan's requests were refused, in words, with what to change.
///
/// IdentitySense's Standard scan ran 5 of 32 checks and reported "120 requests blocked by the
/// authorised scope" and a pass. Every one of those 120 was refused for one reason, that the
/// application's scope did not permit active testing, which is the default, and nothing said
/// so: the reader saw a passing scan and a number. Reproduced on the lab: 4 of 23 checks ran
/// and 38 requests were refused, all for that reason. A refusal is the scope doing its job, so
/// the fix is never to the guard; it is to say which rule refused and where it is changed.
/// </summary>
public static class ScopeRefusals
{
    /// <summary>One sentence naming the commonest reasons with how to change each, or null when
    /// nothing was refused.</summary>
    public static string? Explain(IReadOnlyDictionary<SecurityDenialReason, int> byReason, int checksSkipped)
    {
        var refused = byReason.Where(r => r.Value > 0 && r.Key != SecurityDenialReason.None)
            .OrderByDescending(r => r.Value).ThenBy(r => r.Key).ToList();
        if (refused.Count == 0) return null;

        var total = refused.Sum(r => r.Value);
        var parts = refused.Take(3).Select(r => $"{r.Value} because {Because(r.Key)}").ToList();
        if (refused.Count > 3) parts.Add($"{refused.Skip(3).Sum(r => r.Value)} for other reasons");

        var lead = refused[0].Key;
        return $"{Say.Count(total, "request")} {(total == 1 ? "was" : "were")} refused by this application's security scope: "
            + string.Join("; ", parts) + "."
            + (checksSkipped > 0 ? $" {Say.Count(checksSkipped, "check")} could not run as a result, so this scan says nothing about what {(checksSkipped == 1 ? "it covers" : "they cover")}." : string.Empty)
            + (Fix(lead) is { } fix ? " " + fix : string.Empty);
    }

    /// <summary>What a scan is about to be refused before it starts, so the launch does not
    /// promise every check.</summary>
    public static string? BeforeLaunch(SecurityProfile profile, bool allowActiveTesting)
        => profile != SecurityProfile.Passive && !allowActiveTesting
            ? "This application's security scope does not permit active testing, so only passive checks will run "
              + "and every check that sends a probe will be refused. " + Fix(SecurityDenialReason.ActiveTestingNotAllowed)
            : null;

    private static string Because(SecurityDenialReason reason) => reason switch
    {
        SecurityDenialReason.ActiveTestingNotAllowed => "the scope does not permit active testing",
        SecurityDenialReason.DestructiveTestingNotAllowed => "the scope does not permit destructive testing",
        SecurityDenialReason.DomainNotAllowed => "the address is on a domain the scope does not list",
        SecurityDenialReason.PathNotAllowed => "the path is outside the scope's allowed paths",
        SecurityDenialReason.PathBlocked => "the path is on the scope's blocked list",
        SecurityDenialReason.ProductionNotAuthorized => "the environment is production and the scope or environment does not authorize that",
        SecurityDenialReason.ProfileDoesNotPermit => "the scan profile does not run that kind of check",
        SecurityDenialReason.PermissionDenied => "your account may not run that kind of check",
        SecurityDenialReason.RateLimitExceeded => "the scope's request rate limit was reached",
        SecurityDenialReason.ConcurrencyLimitExceeded => "the scope's concurrent request limit was reached",
        SecurityDenialReason.ScanDurationExceeded => "the scope's time limit for a scan was reached",
        SecurityDenialReason.ScopeMissing or SecurityDenialReason.ScopeDisabled => "the application has no enabled, authorized scope",
        SecurityDenialReason.MethodNotAllowed => "the request named no method the scope allows",
        SecurityDenialReason.UrlRefusedByTargetPolicy => "the address is never a permitted target",
        _ => "the scope refused it"
    };

    private static string? Fix(SecurityDenialReason reason) => reason switch
    {
        SecurityDenialReason.ActiveTestingNotAllowed => "To run them, open Security, choose Edit authorization and tick Active testing, once you are authorized to send probes to this application.",
        SecurityDenialReason.DestructiveTestingNotAllowed => "Destructive checks need Destructive testing ticked under Edit authorization, and should only be allowed against disposable data.",
        SecurityDenialReason.DomainNotAllowed => "If those addresses belong to this application, add their domains to the scope's allowed domains (or allowed API domains).",
        SecurityDenialReason.PathNotAllowed or SecurityDenialReason.PathBlocked => "If those paths should be tested, change the scope's allowed or blocked paths.",
        SecurityDenialReason.ProductionNotAuthorized => "Production testing needs both Production ticked under Edit authorization and the environment itself authorized for it.",
        SecurityDenialReason.ProfileDoesNotPermit => "Run a deeper profile to include them.",
        SecurityDenialReason.RateLimitExceeded or SecurityDenialReason.ConcurrencyLimitExceeded or SecurityDenialReason.ScanDurationExceeded
            => "Raise the scope's limits if the application can take it.",
        _ => null
    };
}
