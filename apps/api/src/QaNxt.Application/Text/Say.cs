using System.Globalization;

namespace QaNxt.Application.Text;

/// <summary>
/// Wording for the counts the control plane sends to a screen.
/// </summary>
/// <remarks>
/// <para>
/// The product wrote "(s)" after every countable noun — 346 of them across 57 files, reaching
/// the dashboard as "57 failure(s) are new" and the security card as "1 application(s)". It is
/// a note the programmer left for the reader to finish, and a QA lead showing a release pack to
/// an auditor is the last person who should be doing agreement in their head.
/// </para>
/// <para>
/// Counts also carry a thousands separator here. "7774 test(s)" read as a part number; "7,774
/// tests" reads as a quantity. The console formats its own figures the same way, so a number
/// does not change shape as it crosses the wire.
/// </para>
/// </remarks>
public static class Say
{
    /// <summary>"1 failure", "3 failures", "7,774 tests".</summary>
    public static string Count(int count, string singular, string? plural = null)
        => $"{Number(count)} {Word(count, singular, plural)}";

    /// <summary>The noun alone, agreeing with <paramref name="count"/>.</summary>
    public static string Word(int count, string singular, string? plural = null)
        => count == 1 ? singular : (plural ?? singular + "s");

    /// <summary>A whole number with its thousands separated.</summary>
    public static string Number(int count)
        => count.ToString("N0", CultureInfo.InvariantCulture);

    /// <summary>"1 of 4 categories" — the noun agrees with the total, not the selection.</summary>
    public static string OutOf(int some, int all, string singular, string? plural = null)
        => $"{Number(some)} of {Number(all)} {Word(all, singular, plural)}";

    /// <summary>
    /// The verb that goes with a count: <c>Verb(1, "is", "are")</c>.
    /// </summary>
    /// <remarks>
    /// Making the noun agree and leaving the verb behind trades one wrong sentence for
    /// another. "1 finding(s) were detected" was at least uniformly clumsy; "1 finding were
    /// detected" is simply wrong, and it appears in a pack somebody signs. The verb belongs
    /// to the same count as the noun.
    /// </remarks>
    public static string Verb(int count, string singular, string plural)
        => count == 1 ? singular : plural;

    /// <summary>"1 finding is", "3 findings are".</summary>
    public static string CountIs(int count, string singular, string? plural = null)
        => $"{Count(count, singular, plural)} {Verb(count, "is", "are")}";

    /// <summary>"1 finding was", "3 findings were".</summary>
    public static string CountWas(int count, string singular, string? plural = null)
        => $"{Count(count, singular, plural)} {Verb(count, "was", "were")}";

    /// <summary>"1 finding has", "3 findings have".</summary>
    public static string CountHas(int count, string singular, string? plural = null)
        => $"{Count(count, singular, plural)} {Verb(count, "has", "have")}";
}
