using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Security;

namespace QaNxt.Application.Compliance;

/// <summary>One obligation of a rule pack, and what in the product gives evidence about it.</summary>
/// <param name="FindingCategories">Security finding categories that show it broken.</param>
/// <param name="BrowserChecks">Browser assertions whose result shows it held or broken.</param>
/// <param name="PersonCheck">Why a person has to check it, when nothing the product runs can.</param>
public sealed record ComplianceClause(string Id, string Title, string[] FindingCategories, BrowserActionType[] BrowserChecks, string? PersonCheck = null);

public sealed record CompliancePack(string Id, string Name, string Version, IReadOnlyList<ComplianceClause> Clauses);

public sealed record ClauseStatus(string Id, string Title, string Status, string Explanation, IReadOnlyList<string> Evidence);

public sealed record PackReport(string Id, string Name, string Version, int Failing, int Passing, int NoFinding, int NotTested, int PersonChecks, IReadOnlyList<ClauseStatus> Clauses);

public sealed record ComplianceReport(Guid ProjectId, IReadOnlyList<string> Selected, IReadOnlyList<PackReport> Packs, string Summary);

public sealed record SelectPacksRequest(string[] Packs);

public interface IComplianceService
{
    IReadOnlyList<CompliancePack> Catalogue();
    Task<Result<IReadOnlyList<string>>> SelectAsync(Guid projectId, SelectPacksRequest request, CancellationToken ct = default);
    Task<Result<ComplianceReport>> ReportAsync(Guid projectId, CancellationToken ct = default);
}

/// <summary>
/// CMP-015: the rules that apply, chosen by the user, each clause read against what was tested.
/// </summary>
/// <remarks>
/// <para>
/// A pack names the edition it was written against, so a report says which text it measured.
/// Each clause lists the evidence that bears on it: security finding categories and browser
/// checks. A clause nothing in a web test can see (a retention period, a breach process, a
/// request answered within a month) is a person check, with the reason.
/// </para>
/// <para>
/// The status is never stronger than its evidence. An open finding or a failed browser check
/// makes a clause failing. Only browser checks that ran and passed make it passing. A clause
/// whose only evidence is security findings, with none open, reads "no open finding", not
/// passed: a scan records how many checks it ran, not which, so the absence of a finding is
/// not a pass. These are test results against stated obligations, not a legal certification.
/// </para>
/// </remarks>
public sealed class ComplianceService : IComplianceService
{
    private static readonly string[] Confidentiality =
        ["PersonalDataExposure", "SensitiveDataExposure", "BOLA", "BrokenObjectPropertyLevelAuthorization", "MissingAuthorization", "PersonalDataInUrl"];
    private static readonly string[] InTransit = ["CleartextTransport", "WeakTransport", "MixedContent", "CleartextCredentials"];
    private static readonly string[] AccessControl = ["BOLA", "MissingAuthorization", "BrokenFunctionLevelAuthorization", "PrivilegeEscalation", "ForcedBrowsing"];
    private static readonly string[] Injection =
        ["SqlInjection", "NoSqlInjection", "CommandInjection", "ReflectedXSS", "StoredXSS", "DomXSS", "MissingCsrfToken", "PathTraversal", "XmlEntityExpansion"];
    private static readonly string[] Sessions = ["SessionOutlivesStatedLimit", "ExcessiveSessionLifetime", "SessionNotInvalidatedOnLogout"];
    private static readonly string[] SignIn = ["NoAccountLockout", "DefaultCredentials", "SecondFactorSkippable", "WeakPasswordAccepted"];
    private static readonly BrowserActionType[] Consent = [BrowserActionType.AssertNoPreTickedConsent, BrowserActionType.AssertConsentHonoured];
    private static readonly BrowserActionType[] Tracking = [BrowserActionType.AssertNoTrackingWithoutConsent];
    private static readonly BrowserActionType[] Deletion = [BrowserActionType.AssertCreatedRecordDeletes];
    private static readonly string[] None = [];
    private static readonly BrowserActionType[] NoChecks = [];

    private static ComplianceClause Person(string id, string title, string why) => new(id, title, None, NoChecks, why);

    public static readonly IReadOnlyList<CompliancePack> Packs =
    [
        new("gdpr", "GDPR", "Regulation (EU) 2016/679, in force from 25 May 2018",
        [
            new("Art. 5(1)(f)", "Personal data kept confidential", Confidentiality.Concat(InTransit).ToArray(), NoChecks),
            new("Art. 6(1)(a), ePrivacy Art. 5(3)", "No tracking before consent", None, Tracking),
            new("Art. 7", "Consent is an action the person takes, and is honoured", None, Consent),
            new("Art. 25", "Data protection by default", ["PersonalDataInUrl", "CacheablePrivatePage"], NoChecks),
            new("Art. 32", "Security of processing", Injection.Concat(Sessions).Concat(SignIn).ToArray(), NoChecks),
            new("Art. 17", "Erasure", None, Deletion, null),
            Person("Art. 15", "Right of access", "Answering a request for a copy is a business process with a one-month deadline; a web test cannot see it."),
            Person("Art. 5(1)(e)", "Storage limitation (retention)", "How long records are kept is decided in storage and policy, which a web test cannot see."),
            Person("Art. 33", "Breach notification within 72 hours", "A notification process, not application behaviour.")
        ]),
        new("dpdp", "India DPDP", "Digital Personal Data Protection Act, 2023 (No. 22 of 2023)",
        [
            new("s. 6", "Consent: free, specific, informed and withdrawable", None, Consent.Concat(Tracking).ToArray()),
            new("s. 8(5)", "Reasonable security safeguards", Confidentiality.Concat(InTransit).Concat(Injection).ToArray(), NoChecks),
            new("s. 12", "Correction and erasure", None, Deletion),
            Person("s. 11", "Right to a summary of personal data", "Answering the request is a business process a web test cannot see."),
            Person("s. 8(7)", "Erase once the purpose is served", "Retention is decided in storage and policy, which a web test cannot see.")
        ]),
        new("ccpa", "CCPA", "California Consumer Privacy Act as amended by CPRA; Cal. Code Regs. tit. 11, § 7000 et seq.",
        [
            new("§ 1798.120, § 7025", "Opting out of sale or sharing is honoured", None, [BrowserActionType.AssertConsentHonoured]),
            new("§ 1798.105", "Deletion", None, Deletion),
            new("§ 1798.150", "Reasonable security", Confidentiality.Concat(InTransit).Concat(Injection).ToArray(), NoChecks),
            Person("§ 1798.100, § 1798.130", "Notice at collection and right to know", "The notice's wording and the request process are reviewed by a person.")
        ]),
        new("pci-dss", "PCI DSS", "PCI DSS v4.0.1 (June 2024)",
        [
            new("Req. 3.4.1", "Card numbers masked when displayed", ["SensitiveDataExposure", "PersonalDataExposure"], NoChecks),
            new("Req. 4.2.1", "Strong cryptography in transit", InTransit, NoChecks),
            new("Req. 6.2.4", "Common attacks addressed in the software", Injection, NoChecks),
            new("Req. 6.3.3", "Known vulnerabilities patched", ["KnownVulnerableComponent", "VulnerableComponent", "UnsupportedComponent"], NoChecks),
            new("Req. 6.4.3, 11.6.1", "Payment page scripts authorised and unchanged", ["UnauthorisedScript", "ChangedScript", "ObfuscatedScript", "MissingSubresourceIntegrity"], NoChecks),
            new("Req. 8.3.4", "Lockout after repeated failed sign-ins", ["NoAccountLockout"], NoChecks),
            new("Req. 8.3.6", "Passwords of at least twelve characters", ["WeakPasswordAccepted"], NoChecks),
            new("Req. 8.2.8", "Idle sessions end within fifteen minutes", ["SessionOutlivesStatedLimit", "ExcessiveSessionLifetime"], NoChecks),
            Person("Req. 10", "Logging and monitoring", "Logs are written on the server, which a web test cannot read.")
        ]),
        new("hipaa", "HIPAA", "HIPAA Security Rule, 45 CFR Part 164 Subpart C",
        [
            new("§ 164.312(a)(1)", "Access control", AccessControl, NoChecks),
            new("§ 164.312(a)(2)(iii)", "Automatic logoff", Sessions, NoChecks),
            new("§ 164.312(d)", "Person or entity authentication", SignIn, NoChecks),
            new("§ 164.312(e)(1)", "Transmission security", InTransit, NoChecks),
            Person("§ 164.312(b)", "Audit controls", "Audit records are kept on the server, which a web test cannot read."),
            Person("§ 164.312(c)(1)", "Integrity of stored health information", "Needs access to storage.")
        ]),
        new("sox", "SOX", "Sarbanes-Oxley Act of 2002, § 404 (IT general controls over financial applications)",
        [
            new("ITGC: segregation of duties", "One person cannot both make and approve", ["SegregationOfDuties", "PrivilegeEscalation"], NoChecks),
            new("ITGC: logical access", "Only authorised roles reach financial functions", AccessControl, NoChecks),
            Person("ITGC: change management", "Changes are approved before release", "A process over the release pipeline, not application behaviour."),
            Person("ITGC: calculations", "Financial figures follow stated policy", "State each rule in business-rules.txt; those tests then decide it, and this clause stays a person check until a person maps them.")
        ])
    ];

    private readonly IQaNxtDbContext _db;
    public ComplianceService(IQaNxtDbContext db) => _db = db;

    public IReadOnlyList<CompliancePack> Catalogue() => Packs;

    public async Task<Result<IReadOnlyList<string>>> SelectAsync(Guid projectId, SelectPacksRequest request, CancellationToken ct = default)
    {
        var project = await _db.Projects.FirstOrDefaultAsync(p => p.Id == projectId, ct);
        if (project is null) return Error.NotFound("The project");
        var unknown = request.Packs.Where(id => Packs.All(p => p.Id != id)).ToList();
        if (unknown.Count > 0)
            return Error.Validation($"Unknown rule pack: {string.Join(", ", unknown)}. Choose from {string.Join(", ", Packs.Select(p => p.Id))}.");
        var chosen = Packs.Where(p => request.Packs.Contains(p.Id)).Select(p => p.Id).ToList();
        project.CompliancePacks = chosen.Count == 0 ? null : string.Join(',', chosen);
        await _db.SaveChangesAsync(ct);
        return Result<IReadOnlyList<string>>.Success(chosen);
    }

    public static ClauseStatus Judge(ComplianceClause clause, IReadOnlyDictionary<string, int> openFindings, bool scanned,
        IReadOnlyDictionary<BrowserActionType, (int Passed, int Failed)> browser)
    {
        if (clause.PersonCheck is { } why) return new(clause.Id, clause.Title, "person-check", why, []);
        var evidence = new List<string>();
        var open = clause.FindingCategories.Where(openFindings.ContainsKey).ToList();
        evidence.AddRange(open.Select(c => $"{openFindings[c]} open {c} finding(s)"));
        var failed = clause.BrowserChecks.Where(b => browser.TryGetValue(b, out var r) && r.Failed > 0).ToList();
        evidence.AddRange(failed.Select(b => $"{browser[b].Failed} failed {b} check(s)"));
        if (open.Count > 0 || failed.Count > 0)
            return new(clause.Id, clause.Title, "failing", "Evidence shows this obligation broken.", evidence);

        var passed = clause.BrowserChecks.Where(b => browser.TryGetValue(b, out var r) && r.Passed > 0).ToList();
        if (passed.Count > 0)
            return new(clause.Id, clause.Title, "passing",
                clause.FindingCategories.Length > 0 && !scanned
                    ? "Its browser checks passed. No security scan has run, so the rest of its evidence is missing."
                    : "Its browser checks passed and nothing open contradicts it.",
                passed.Select(b => $"{browser[b].Passed} passed {b} check(s)").ToList());
        if (clause.FindingCategories.Length > 0 && scanned)
            return new(clause.Id, clause.Title, "no-finding",
                "No open finding of the kinds that break it. A scan records how many checks it ran, not which, so this is not a pass.", []);
        return new(clause.Id, clause.Title, "not-tested",
            clause.BrowserChecks.Length > 0 ? "None of its browser checks has run." : "No security scan has run.", []);
    }

    public async Task<Result<ComplianceReport>> ReportAsync(Guid projectId, CancellationToken ct = default)
    {
        var project = await _db.Projects.AsNoTracking().FirstOrDefaultAsync(p => p.Id == projectId, ct);
        if (project is null) return Error.NotFound("The project");
        var selected = (project.CompliancePacks ?? string.Empty).Split(',', StringSplitOptions.RemoveEmptyEntries).ToList();
        if (selected.Count == 0)
            return Result<ComplianceReport>.Success(new ComplianceReport(projectId, selected, [],
                "No rule pack is chosen for this project. Choose the rules that apply to see each clause against what was tested."));

        var closed = new[] { SecurityFindingStatus.FalsePositive, SecurityFindingStatus.Resolved, SecurityFindingStatus.Accepted };
        var openFindings = await _db.SecurityFindings.AsNoTracking()
            .Where(f => f.ProjectId == projectId && !closed.Contains(f.Status))
            .GroupBy(f => f.Category).Select(g => new { g.Key, Count = g.Count() })
            .ToDictionaryAsync(g => g.Key, g => g.Count, ct);
        var scanned = await _db.SecurityScans.AsNoTracking().AnyAsync(s => s.ProjectId == projectId && s.CompletedAt != null && s.Status == "completed", ct);

        var kinds = Packs.SelectMany(p => p.Clauses).SelectMany(c => c.BrowserChecks).Distinct().ToList();
        // Each test's latest finished execution, and for each such test which of these checks its steps make.
        var steps = await _db.TestSteps.AsNoTracking()
            .Where(s => kinds.Contains(s.Action) && s.TestCase!.ProjectId == projectId)
            .Select(s => new { s.TestCaseId, s.Action }).Distinct().ToListAsync(ct);
        var testIds = steps.Select(s => s.TestCaseId).Distinct().ToList();
        var latest = (await _db.TestExecutions.AsNoTracking()
                .Where(e => testIds.Contains(e.TestCaseId) && e.CompletedAt != null)
                .Select(e => new { e.TestCaseId, e.Status, e.CompletedAt }).ToListAsync(ct))
            .GroupBy(e => e.TestCaseId).ToDictionary(g => g.Key, g => g.OrderBy(e => e.CompletedAt).Last().Status);
        var browser = kinds.ToDictionary(k => k, k =>
        {
            var tests = steps.Where(s => s.Action == k && latest.ContainsKey(s.TestCaseId)).Select(s => latest[s.TestCaseId]).ToList();
            return (Passed: tests.Count(s => s is ExecutionStatus.Passed or ExecutionStatus.Healed),
                    Failed: tests.Count(s => s is ExecutionStatus.Failed or ExecutionStatus.Error or ExecutionStatus.TimedOut or ExecutionStatus.Flaky));
        });

        var reports = Packs.Where(p => selected.Contains(p.Id)).Select(pack =>
        {
            var clauses = pack.Clauses.Select(c => Judge(c, openFindings, scanned, browser)).ToList();
            int Count(string s) => clauses.Count(c => c.Status == s);
            return new PackReport(pack.Id, pack.Name, pack.Version, Count("failing"), Count("passing"), Count("no-finding"),
                Count("not-tested"), Count("person-check"), clauses);
        }).ToList();
        var failing = reports.Sum(r => r.Failing);
        var summary = $"{failing} clause(s) failing across {reports.Count} rule pack(s); {reports.Sum(r => r.Passing)} passing on browser evidence, "
            + $"{reports.Sum(r => r.NoFinding)} with no open finding, {reports.Sum(r => r.NotTested)} not tested and {reports.Sum(r => r.PersonChecks)} left to a person. "
            + "Test evidence against stated obligations, not a legal certification.";
        return Result<ComplianceReport>.Success(new ComplianceReport(projectId, selected, reports, summary));
    }
}
