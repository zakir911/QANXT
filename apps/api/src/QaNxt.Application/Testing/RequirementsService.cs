using System.Text;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Testing;

namespace QaNxt.Application.Testing;

public sealed record RequirementRow(Guid Id, string Key, string Title, string Owner);

public sealed record RejectedRequirementRow(int Line, string Reason);

public sealed record RequirementImportResult(int Added, int Updated, IReadOnlyList<RejectedRequirementRow> Rejected, string Summary);

/// <summary>One test that names a requirement, with what its latest run said.</summary>
public sealed record RequirementTest(Guid TestCaseId, string Reference, string Name, string Outcome);

/// <summary>One requirement and the tests that answer it. <paramref name="Status"/> is
/// "untested" (no test names it), "not-run", "failing" or "passing".</summary>
public sealed record RequirementTrace(string Key, string Title, string Owner, string Status, IReadOnlyList<RequirementTest> Tests);

/// <summary>A test naming a requirement key that is not on the list.</summary>
public sealed record OrphanTest(Guid TestCaseId, string Reference, string Name, string NamesRequirement);

public sealed record RequirementTraceability(
    IReadOnlyList<RequirementTrace> Requirements, IReadOnlyList<OrphanTest> TestsNamingUnknownRequirements,
    int TestsNamingNoRequirement, string Summary);

public interface IRequirementsService
{
    Task<Result<IReadOnlyList<RequirementRow>>> ListAsync(Guid projectId, CancellationToken ct = default);
    /// <summary>Adds or updates requirements from CSV with a header row naming a key, a title and an owner column.</summary>
    Task<Result<RequirementImportResult>> ImportAsync(Guid projectId, string csv, CancellationToken ct = default);
    Task<Result<RequirementTraceability>> TraceabilityAsync(Guid projectId, CancellationToken ct = default);
}

/// <summary>UAT-003: the requirements a business stated, each with its owner, matched against
/// the requirement each test names.
///
/// The join is exact on the key, case aside: a test's <c>RequirementReference</c> may name more
/// than one, separated by commas, semicolons or spaces. Nothing is matched by similarity, because
/// a test credited to the wrong requirement is worse than one credited to none: it makes a
/// requirement look covered by a test that checks something else.
///
/// Orphans are reported both ways. A requirement no test names is "untested", and says who to ask
/// about it. A test naming a key nobody stated is listed by name, since either the key is mistyped
/// or the list is missing a requirement. Tests that name no requirement at all are counted, not
/// listed: generated tests name none, and a list of thousands hides the few that matter.</summary>
public sealed class RequirementsService : IRequirementsService
{
    private readonly IQaNxtDbContext _db;
    private readonly IClock _clock;

    public RequirementsService(IQaNxtDbContext db, IClock clock)
    {
        _db = db;
        _clock = clock;
    }

    private static readonly string[] KeyHeaders = { "key", "id", "requirement", "requirement id", "requirement key", "ref", "reference" };
    private static readonly string[] TitleHeaders = { "title", "name", "summary", "requirement title", "description" };
    private static readonly string[] OwnerHeaders = { "owner", "business owner", "owned by", "product owner", "approver" };

    public async Task<Result<IReadOnlyList<RequirementRow>>> ListAsync(Guid projectId, CancellationToken ct = default)
    {
        if (!await _db.Projects.AnyAsync(p => p.Id == projectId, ct)) return Error.NotFound("The project");
        var rows = await _db.Requirements.Where(r => r.ProjectId == projectId).OrderBy(r => r.Key)
            .Select(r => new RequirementRow(r.Id, r.Key, r.Title, r.Owner)).ToListAsync(ct);
        return Result<IReadOnlyList<RequirementRow>>.Success(rows);
    }

    public async Task<Result<RequirementImportResult>> ImportAsync(Guid projectId, string csv, CancellationToken ct = default)
    {
        if (!await _db.Projects.AnyAsync(p => p.Id == projectId, ct)) return Error.NotFound("The project");
        var parsed = Parse(csv);
        if (parsed.Error is not null) return Error.Validation(parsed.Error);

        var existing = await _db.Requirements.Where(r => r.ProjectId == projectId).ToListAsync(ct);
        var byKey = existing.ToDictionary(r => r.Key, StringComparer.OrdinalIgnoreCase);
        int added = 0, updated = 0;
        foreach (var row in parsed.Rows)
        {
            if (byKey.TryGetValue(row.Key, out var requirement))
            {
                if (requirement.Title == row.Title && requirement.Owner == row.Owner) continue;
                requirement.Title = row.Title;
                requirement.Owner = row.Owner;
                requirement.UpdatedAt = _clock.UtcNow;
                updated++;
            }
            else
            {
                requirement = new Requirement { ProjectId = projectId, Key = row.Key, Title = row.Title, Owner = row.Owner, CreatedAt = _clock.UtcNow };
                _db.Requirements.Add(requirement);
                byKey[row.Key] = requirement;
                added++;
            }
        }
        await _db.SaveChangesAsync(ct);
        var summary = $"{added} added, {updated} updated" + (parsed.Rejected.Count > 0 ? $", {parsed.Rejected.Count} rows not imported" : "") + ".";
        return Result<RequirementImportResult>.Success(new RequirementImportResult(added, updated, parsed.Rejected, summary));
    }

    public async Task<Result<RequirementTraceability>> TraceabilityAsync(Guid projectId, CancellationToken ct = default)
    {
        if (!await _db.Projects.AnyAsync(p => p.Id == projectId, ct)) return Error.NotFound("The project");
        var requirements = await _db.Requirements.Where(r => r.ProjectId == projectId).OrderBy(r => r.Key).ToListAsync(ct);
        var tests = await _db.TestCases.Where(t => t.ProjectId == projectId && t.IsEnabled)
            .Select(t => new { t.Id, t.Reference, t.Name, t.RequirementReference }).ToListAsync(ct);
        var testIds = tests.Select(t => t.Id).ToList();
        var latest = (await _db.TestExecutions.Where(e => testIds.Contains(e.TestCaseId) && e.CompletedAt != null)
                .Select(e => new { e.TestCaseId, e.Status, e.CompletedAt }).ToListAsync(ct))
            .GroupBy(e => e.TestCaseId)
            .ToDictionary(g => g.Key, g => g.OrderByDescending(e => e.CompletedAt).First().Status);

        var keys = requirements.ToDictionary(r => r.Key, StringComparer.OrdinalIgnoreCase);
        var named = new Dictionary<string, List<RequirementTest>>(StringComparer.OrdinalIgnoreCase);
        var orphans = new List<OrphanTest>();
        var namingNone = 0;
        foreach (var test in tests)
        {
            var references = ReferencesIn(test.RequirementReference);
            if (references.Count == 0) { namingNone++; continue; }
            var outcome = OutcomeOf(latest.TryGetValue(test.Id, out var status) ? status : null);
            foreach (var reference in references)
            {
                if (!keys.ContainsKey(reference)) { orphans.Add(new OrphanTest(test.Id, test.Reference, test.Name, reference)); continue; }
                if (!named.TryGetValue(reference, out var list)) named[reference] = list = new List<RequirementTest>();
                list.Add(new RequirementTest(test.Id, test.Reference, test.Name, outcome));
            }
        }

        var traces = requirements.Select(r =>
        {
            var list = named.TryGetValue(r.Key, out var l) ? l : new List<RequirementTest>();
            return new RequirementTrace(r.Key, r.Title, r.Owner, StatusOf(list.Select(t => t.Outcome)), list);
        }).ToList();

        var untested = traces.Count(t => t.Status == "untested");
        var failing = traces.Count(t => t.Status == "failing");
        var summary = requirements.Count == 0
            ? "No requirements have been imported for this project, so no test can be traced to one."
            : $"{traces.Count - untested} of {traces.Count} requirements are named by a test and {untested} by none"
              + (failing > 0 ? $"; {failing} with a failing test" : "")
              + $". {orphans.Count} test reference{(orphans.Count == 1 ? " names" : "s name")} a requirement that is not on the list.";
        return Result<RequirementTraceability>.Success(new RequirementTraceability(traces, orphans, namingNone, summary));
    }

    /// <summary>The requirement keys a test names. Commas, semicolons and spaces separate keys.</summary>
    public static IReadOnlyList<string> ReferencesIn(string? reference)
        => string.IsNullOrWhiteSpace(reference)
            ? Array.Empty<string>()
            : Regex.Split(reference.Trim(), @"[,;\s]+").Where(k => k.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase).ToList();

    /// <summary>What the latest finished run of a test said. Anything that did not reach a
    /// verdict about the application is "not-run": a blocked or cancelled run says nothing.</summary>
    public static string OutcomeOf(ExecutionStatus? status) => status switch
    {
        ExecutionStatus.Passed or ExecutionStatus.Healed => "passed",
        ExecutionStatus.Failed or ExecutionStatus.Flaky or ExecutionStatus.TimedOut or ExecutionStatus.Error => "failed",
        _ => "not-run"
    };

    /// <summary>A requirement fails when any of its tests last failed; it passes only when every
    /// one of them last passed. One passing test does not cover for another that never ran.</summary>
    public static string StatusOf(IEnumerable<string> outcomes)
    {
        var list = outcomes.ToList();
        if (list.Count == 0) return "untested";
        if (list.Contains("failed")) return "failing";
        return list.All(o => o == "passed") ? "passing" : "not-run";
    }

    public sealed record ParsedRow(string Key, string Title, string Owner);
    public sealed record ParsedCsv(IReadOnlyList<ParsedRow> Rows, IReadOnlyList<RejectedRequirementRow> Rejected, string? Error);

    /// <summary>Reads the CSV: a header row naming the columns, then one requirement per row. A
    /// row with no key or no owner is not imported, and says so: a requirement without an owner
    /// has nobody to ask, which is what the list is for.</summary>
    public static ParsedCsv Parse(string? csv)
    {
        var records = Records(csv ?? string.Empty).Where(r => r.Fields.Any(f => f.Trim().Length > 0)).ToList();
        if (records.Count == 0) return new ParsedCsv(Array.Empty<ParsedRow>(), Array.Empty<RejectedRequirementRow>(), "The file is empty.");
        var header = records[0].Fields.Select(h => h.Trim().ToLowerInvariant()).ToList();
        int Column(string[] names) => header.FindIndex(h => names.Contains(h));
        int key = Column(KeyHeaders), title = Column(TitleHeaders), owner = Column(OwnerHeaders);
        var missing = new List<string>();
        if (key < 0) missing.Add("a key (key, id or requirement)");
        if (owner < 0) missing.Add("an owner (owner or business owner)");
        if (missing.Count > 0)
            return new ParsedCsv(Array.Empty<ParsedRow>(), Array.Empty<RejectedRequirementRow>(),
                $"The header row has no column for {string.Join(" or ", missing)}. It reads: {string.Join(", ", records[0].Fields)}.");

        var rows = new List<ParsedRow>();
        var rejected = new List<RejectedRequirementRow>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var record in records.Skip(1))
        {
            string At(int i) => i >= 0 && i < record.Fields.Count ? record.Fields[i].Trim() : string.Empty;
            var k = At(key);
            var o = At(owner);
            if (k.Length == 0) { rejected.Add(new RejectedRequirementRow(record.Line, "it has no key")); continue; }
            if (Regex.IsMatch(k, @"[,;\s]")) { rejected.Add(new RejectedRequirementRow(record.Line, $"its key \"{k}\" holds a comma, semicolon or space, which separate keys in a test's reference")); continue; }
            if (k.Length > 100) { rejected.Add(new RejectedRequirementRow(record.Line, "its key is longer than 100 characters")); continue; }
            if (o.Length == 0) { rejected.Add(new RejectedRequirementRow(record.Line, $"{k} has no owner")); continue; }
            if (!seen.Add(k)) { rejected.Add(new RejectedRequirementRow(record.Line, $"{k} appears earlier in the file")); continue; }
            var t = At(title);
            rows.Add(new ParsedRow(k, t.Length > 500 ? t[..500] : (t.Length == 0 ? k : t), o.Length > 200 ? o[..200] : o));
        }
        return new ParsedCsv(rows, rejected, null);
    }

    private sealed record CsvRecord(int Line, List<string> Fields);

    /// <summary>RFC 4180 records: quoted fields may hold commas, doubled quotes and line breaks.</summary>
    private static IEnumerable<CsvRecord> Records(string text)
    {
        var fields = new List<string>();
        var field = new StringBuilder();
        bool quoted = false;
        int line = 1, start = 1;
        for (int i = 0; i < text.Length; i++)
        {
            var c = text[i];
            if (quoted)
            {
                if (c == '"' && i + 1 < text.Length && text[i + 1] == '"') { field.Append('"'); i++; }
                else if (c == '"') quoted = false;
                else { if (c == '\n') line++; field.Append(c); }
                continue;
            }
            if (c == '"' && field.Length == 0) quoted = true;
            else if (c == ',') { fields.Add(field.ToString()); field.Clear(); }
            else if (c == '\r') { }
            else if (c == '\n')
            {
                fields.Add(field.ToString()); field.Clear();
                yield return new CsvRecord(start, fields);
                fields = new List<string>();
                line++; start = line;
            }
            else field.Append(c);
        }
        if (field.Length > 0 || fields.Count > 0) { fields.Add(field.ToString()); yield return new CsvRecord(start, fields); }
    }
}
