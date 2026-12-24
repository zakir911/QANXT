using QaNxt.Domain.Enums;

namespace QaNxt.Application.Testing;

/// <summary>
/// TSC-007: where a test's expected result comes from, so a reader can weigh a failure. A
/// requirement a person wrote, a rule the owner stated, a rule of the project's business, a
/// picture someone approved, or a general rule of the web: a failure against the owner's own
/// rule means something different from a failure against a convention the application may
/// deliberately not follow.
/// </summary>
public static class ExpectationSource
{
    public sealed record Label(string Key, string Name, string Explanation);

    public static readonly Label Person = new("person", "Written by a person",
        "A person wrote this test or imported it from a manual test; its expected result is theirs.");
    public static readonly Label Stated = new("stated", "Stated by the owner",
        "The application's owner stated this rule (the business rules file or the application's knowledge).");
    public static readonly Label Domain = new("domain", "Domain rule",
        "A rule true of practically every application in the project's business, such as a payment never being negative.");
    public static readonly Label Baseline = new("baseline", "Approved baseline",
        "The expected result is a picture of the screen that a person approved.");
    public static readonly Label Defect = new("defect", "Confirmed defect",
        "Made from a defect a person confirmed, so the expected result is the corrected behaviour.");
    public static readonly Label Model = new("model", "Model suggestion",
        "A language model proposed this expected result; treat a failure as a question until a person has checked it.");
    public static readonly Label General = new("general", "General rule",
        "A rule of the web or of accessibility (WCAG, HTTP, how a form behaves), not anything this application stated.");

    public static Label Of(TestCaseSource source, string? technique, string? requirementReference = null)
    {
        var t = technique ?? string.Empty;
        if (source == TestCaseSource.DefectRegression || t.StartsWith("defect:", StringComparison.Ordinal)) return Defect;
        if (source is TestCaseSource.Manual or TestCaseSource.Imported or TestCaseSource.RecordedJourney || t == "imported") return Person;
        if (source == TestCaseSource.AiGenerated) return Model;
        if (t.StartsWith("business-rule-", StringComparison.Ordinal) || t.StartsWith("stated-", StringComparison.Ordinal)
            || t.StartsWith("owner-", StringComparison.Ordinal) || !string.IsNullOrWhiteSpace(requirementReference)) return Stated;
        // Every domain refusal the designer adds is named domain-<what> (DomainKnowledge.RefusalsFor).
        if (t.StartsWith("domain-", StringComparison.Ordinal)) return Domain;
        if (t is "baseline" or "page-baseline") return Baseline;
        return General;
    }
}
