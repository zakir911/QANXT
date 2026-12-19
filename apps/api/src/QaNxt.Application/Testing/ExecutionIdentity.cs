using QaNxt.Application.Applications;

namespace QaNxt.Application.Testing;

/// <summary>
/// Which credentials a test signs in with.
///
/// Almost every test runs as the application's primary account. A screen discovery reached only
/// as another configured account is tested as that account, because the primary one is refused
/// it: before this, nine such screens on the demo bank got full suites that could only report
/// their own controls missing (defect 156), and then named gaps instead of tests.
/// </summary>
public static class ExecutionIdentity
{
    /// <summary>The name an additional account is known by everywhere: discovery records it, the
    /// designer stamps it on a test, and this matches it back. Label, else username.</summary>
    public static string NameOf(ApplicationIdentity identity)
        => string.IsNullOrWhiteSpace(identity.Label) ? identity.Username : identity.Label;

    public static IReadOnlySet<string> ConfiguredAccounts(ApplicationCredentials credentials)
        => (credentials.AdditionalIdentities ?? Array.Empty<ApplicationIdentity>())
            .Where(i => !string.IsNullOrWhiteSpace(i.Username) && !string.IsNullOrWhiteSpace(i.Password))
            .Select(i => NameOf(i).Trim())
            .ToHashSet(StringComparer.OrdinalIgnoreCase);

    /// <summary>
    /// The credentials to sign in with for <paramref name="account"/>, or null when that account
    /// is no longer configured. Null account means the primary one, unchanged. The primary's
    /// token and saved browser state belong to the primary and are not carried across: a test
    /// meant to run as a teller must not quietly run with the customer's session.
    /// </summary>
    public static ApplicationCredentials? For(ApplicationCredentials credentials, string? account)
    {
        if (string.IsNullOrWhiteSpace(account)) return credentials;
        var identity = (credentials.AdditionalIdentities ?? Array.Empty<ApplicationIdentity>())
            .FirstOrDefault(i => string.Equals(NameOf(i).Trim(), account.Trim(), StringComparison.OrdinalIgnoreCase)
                                 && !string.IsNullOrWhiteSpace(i.Username) && !string.IsNullOrWhiteSpace(i.Password));
        if (identity is null) return null;
        return credentials with
        {
            Username = identity.Username, Password = identity.Password,
            BearerToken = null, StorageStateJson = null, OtpMode = null, OtpValue = null
        };
    }
}
