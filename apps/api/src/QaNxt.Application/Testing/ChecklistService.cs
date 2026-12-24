using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Testing;

namespace QaNxt.Application.Testing;

public sealed record ChecklistTemplateView(string Id, string Label, string EntryPrompt, string EntryExample, int ItemsPerEntry);

public sealed record CreateChecklistRequest(Guid ProjectId, Guid? ApplicationId, string Template, string Name, IReadOnlyList<string> Entries);

public sealed record ChecklistItemView(Guid TaskId, string Title, HumanTaskStatus Status, string? Comments);

/// <summary>One checklist and how far it got. <paramref name="PassShare"/> is passed over passed
/// and failed: blocked and not-applicable items are not a verdict, and pending ones are not yet.
/// Null until at least one item has passed or failed.</summary>
public sealed record ChecklistView(
    string Id, string Template, string TemplateLabel, string Name, DateTimeOffset CreatedAt,
    int Total, int Passed, int Failed, int Blocked, int NotApplicable, int Pending, double? PassShare,
    IReadOnlyList<ChecklistItemView> Items, string Summary);

public interface IChecklistService
{
    IReadOnlyList<ChecklistTemplateView> Templates();
    Task<Result<ChecklistView>> CreateAsync(CreateChecklistRequest request, CancellationToken ct = default);
    Task<Result<IReadOnlyList<ChecklistView>>> ListAsync(Guid projectId, CancellationToken ct = default);
}

/// <summary>USA-012, UAT-004 and UAT-006: guided checks a person makes, from a template, with a
/// pass share.
///
/// Some things only a person can judge: whether someone new to the application finishes a task
/// without help, whether a letter's wording is the approved wording, whether a business scenario
/// plays out the way the business expects. The tool does not pretend to answer those. It writes
/// the check down precisely, one verification task per item, with steps and an expected result,
/// and counts the verdicts. Each item is an ordinary human verification task, so the verdict,
/// comment and evidence rules are the ones every other person check follows: a failure must say
/// what was wrong.</summary>
public sealed class ChecklistService : IChecklistService
{
    public const string Origin = "checklist";
    private const int MaxEntries = 50;

    private sealed record Item(string Title, TestCategory Category, string Reason, string Steps, string Expected);
    private sealed record Template(string Id, string Label, string EntryPrompt, string EntryExample, Func<string, IReadOnlyList<Item>> Expand);

    private static readonly Template[] All =
    {
        new("first-time-user", "First-time user tasks",
            "One main task per line, as you would say it to someone new, e.g. \"Pay a bill to a new payee\".",
            "Pay a bill to a new payee",
            task => new[]
            {
                new Item($"First-time user: {task}", TestCategory.Usability,
                    "Whether someone new to the application can finish a main task unaided is a question only a person can answer.",
                    "1. Find someone who has not used this application.\n"
                    + $"2. Give them only the goal: \"{task}\". Do not show them where to start, and do not answer questions about the screen.\n"
                    + "3. Watch without helping. Note where they hesitate, what they misread, and how long it takes.\n"
                    + "4. Stop when they finish, ask for help, or give up.",
                    "They finish the task without help. Record it as failed if they needed help or gave up, and say at which step.")
            }),
        new("outgoing-document", "Documents that leave the business",
            "One document type per line, e.g. \"Invoice\", \"Arrears letter\", \"Monthly statement\".",
            "Monthly statement",
            document => new[]
            {
                Doc(document, "figures", "Every figure agrees with the screen it came from and with the others on the page: totals, tax, balances, carried-forward amounts."),
                Doc(document, "recipient", "The name, address and account details are the recipient's own, and nothing belonging to another customer appears."),
                Doc(document, "formats", "Dates, currency and numbers are written the way the recipient's country writes them."),
                Doc(document, "wording", "The wording is the approved template's wording, and any legal or regulatory text it must carry is present and current."),
                Doc(document, "leftovers", "There is no test data, internal note, record id, or placeholder (such as {{name}} or lorem ipsum)."),
                Doc(document, "approval", "It carries the sign-off the business requires: signatory, reference or template version.")
            }),
        new("business-scenario", "Business scenarios",
            "One scenario per line: its name, then its steps in business language after a colon, separated by semicolons. Data after a vertical bar.",
            "Month-end close: post the last invoices; run the close; check the ledger balances | Period: March, two invoices of 1,200.00",
            line =>
            {
                var (name, steps, data) = Scenario(line);
                return new[]
                {
                    new Item($"Business scenario: {name}", TestCategory.Workflow,
                        "A business scenario is judged by the people who own the process, in their own words.",
                        string.Join("\n", steps.Select((s, i) => $"{i + 1}. {s}")) + (data.Length > 0 ? $"\nData: {data}" : ""),
                        "Each step behaves the way the business expects. Record any step that did not, and what happened instead.")
                };
            })
    };

    private static Item Doc(string document, string aspect, string expected) => new(
        $"{document}: {aspect}", TestCategory.Functional,
        "Whether a document is fit to send is decided by a person who knows what it must say.",
        $"1. Produce a {document} from the application for a realistic record.\n2. Open it as the recipient would receive it.\n3. Check: {expected}",
        expected);

    private readonly IQaNxtDbContext _db;
    private readonly IClock _clock;

    public ChecklistService(IQaNxtDbContext db, IClock clock)
    {
        _db = db;
        _clock = clock;
    }

    public IReadOnlyList<ChecklistTemplateView> Templates()
        => All.Select(t => new ChecklistTemplateView(t.Id, t.Label, t.EntryPrompt, t.EntryExample, t.Expand(t.EntryExample).Count)).ToList();

    public async Task<Result<ChecklistView>> CreateAsync(CreateChecklistRequest request, CancellationToken ct = default)
    {
        var template = All.FirstOrDefault(t => t.Id == request.Template);
        if (template is null) return Error.Validation($"There is no checklist template \"{request.Template}\". The templates are: {string.Join(", ", All.Select(t => t.Id))}.");
        var entries = (request.Entries ?? Array.Empty<string>()).Select(e => e?.Trim() ?? "").Where(e => e.Length > 0).Distinct().ToList();
        if (entries.Count == 0) return Error.Validation($"A checklist needs at least one entry. {template.EntryPrompt}");
        if (entries.Count > MaxEntries) return Error.Validation($"A checklist is limited to {MaxEntries} entries.");
        if (template.Id == "business-scenario")
        {
            var stepless = entries.FirstOrDefault(e => Scenario(e).Steps.Count == 0);
            if (stepless is not null) return Error.Validation($"\"{stepless}\" has no steps. Write the steps after a colon, separated by semicolons.");
        }
        if (!await _db.Projects.AnyAsync(p => p.Id == request.ProjectId, ct)) return Error.NotFound("The project");

        var name = string.IsNullOrWhiteSpace(request.Name) ? template.Label : request.Name.Trim().Replace("|", "/");
        if (name.Length > 200) name = name[..200];
        var batch = Guid.NewGuid().ToString("N");
        var index = 0;
        foreach (var entry in entries)
            foreach (var item in template.Expand(entry))
                _db.HumanVerificationTasks.Add(new HumanVerificationTask
                {
                    ProjectId = request.ProjectId, ApplicationId = request.ApplicationId,
                    Title = Clip(item.Title, 300), Category = item.Category, Reason = Clip(item.Reason, 2000),
                    Steps = Clip(item.Steps, 4000), ExpectedResult = Clip(item.Expected, 2000),
                    Origin = Origin, GenerationKey = Key(template.Id, batch, index++, name), CreatedAt = _clock.UtcNow
                });
        await _db.SaveChangesAsync(ct);
        var made = await ListAsync(request.ProjectId, ct);
        return Result<ChecklistView>.Success(made.Value!.First(c => c.Id == batch));
    }

    public async Task<Result<IReadOnlyList<ChecklistView>>> ListAsync(Guid projectId, CancellationToken ct = default)
    {
        if (!await _db.Projects.AnyAsync(p => p.Id == projectId, ct)) return Error.NotFound("The project");
        var tasks = await _db.HumanVerificationTasks.Where(t => t.ProjectId == projectId && t.Origin == Origin && t.GenerationKey != null)
            .Select(t => new { t.Id, t.Title, t.Status, t.Comments, t.GenerationKey, t.CreatedAt }).ToListAsync(ct);
        var views = tasks
            .Select(t => (Task: t, Key: Parse(t.GenerationKey!)))
            .Where(x => x.Key is not null)
            .GroupBy(x => x.Key!.Value.Batch)
            .Select(g =>
            {
                var first = g.First().Key!.Value;
                var items = g.OrderBy(x => x.Key!.Value.Index).Select(x => new ChecklistItemView(x.Task.Id, x.Task.Title, x.Task.Status, x.Task.Comments)).ToList();
                return View(g.Key, first.Template, first.Name, g.Min(x => x.Task.CreatedAt), items);
            })
            .OrderByDescending(v => v.CreatedAt).ToList();
        return Result<IReadOnlyList<ChecklistView>>.Success(views);
    }

    public static ChecklistView View(string batch, string template, string name, DateTimeOffset createdAt, IReadOnlyList<ChecklistItemView> items)
    {
        int Count(HumanTaskStatus s) => items.Count(i => i.Status == s);
        int passed = Count(HumanTaskStatus.Passed), failed = Count(HumanTaskStatus.Failed), blocked = Count(HumanTaskStatus.Blocked),
            notApplicable = Count(HumanTaskStatus.NotApplicable), pending = Count(HumanTaskStatus.Pending);
        double? share = passed + failed == 0 ? null : (double)passed / (passed + failed);
        var label = All.FirstOrDefault(t => t.Id == template)?.Label ?? template;
        var summary = share is null
            ? $"No item has a verdict yet; {pending} of {items.Count} waiting."
            : $"{passed} of {passed + failed} decided items passed ({Math.Round(share.Value * 100, MidpointRounding.AwayFromZero).ToString(System.Globalization.CultureInfo.InvariantCulture)}%)"
              + (pending > 0 ? $"; {pending} still waiting" : "")
              + (blocked > 0 ? $"; {blocked} blocked" : "")
              + (notApplicable > 0 ? $"; {notApplicable} not applicable" : "") + ".";
        return new ChecklistView(batch, template, label, name, createdAt, items.Count, passed, failed, blocked, notApplicable, pending, share, items, summary);
    }

    /// <summary>A business scenario line: "name: step; step | data". Without a colon the whole
    /// line is the name and there are no steps.</summary>
    public static (string Name, IReadOnlyList<string> Steps, string Data) Scenario(string line)
    {
        var bar = line.IndexOf('|');
        var data = bar >= 0 ? line[(bar + 1)..].Trim() : "";
        var head = bar >= 0 ? line[..bar] : line;
        var colon = head.IndexOf(':');
        if (colon < 0) return (head.Trim(), Array.Empty<string>(), data);
        var steps = head[(colon + 1)..].Split(';').Select(s => s.Trim()).Where(s => s.Length > 0).ToList();
        return (head[..colon].Trim(), steps, data);
    }

    public static string Key(string template, string batch, int index, string name) => $"checklist|{template}|{batch}|{index:D4}|{name}";

    public static (string Template, string Batch, int Index, string Name)? Parse(string key)
    {
        var parts = key.Split('|', 5);
        if (parts.Length != 5 || parts[0] != "checklist" || !int.TryParse(parts[3], out var index)) return null;
        return (parts[1], parts[2], index, parts[4]);
    }

    private static string Clip(string value, int max) => value.Length > max ? value[..max] : value;
}
