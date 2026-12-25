using System.Text.Json;
using System.Text.RegularExpressions;
using QaNxt.Application.Contracts;
using QaNxt.Domain.Enums;

namespace QaNxt.Application.Forms;

/// <summary>
/// What an owner states about the application that no page says about itself, written in the
/// same business-rules file as the rules, one statement to a line:
/// <code>
/// landing  teller duarte     /teller/home
/// access   teller duarte     /admin                     refused
/// access   supervisor vance  /admin                     allowed
/// access   teller duarte     /admin "Freeze account"    withheld
/// access   supervisor vance  /admin "Freeze account"    offered
/// search   /transactions     "Tesco"  finds "TESCO STORES"
/// critical "Pay a payee"
/// concurrent /customers/c-1/edit "Name" refused      # or last-wins
/// swipe left on /gallery "Photo 1" shows "Photo 2"
/// pinch out on /map "Map"
/// session idle 15m
/// session absolute 8h
/// socket /live/t-1 sends {"type":"approve","shift":"s-1"} only admin
/// </code>
/// The session lines are read by the security scan, which waits out each stated limit (up to
/// thirty minutes) and asks whether the session has ended.
/// </summary>
/// <remarks>
/// Each line becomes one ordinary test, run as the account it names, so the run reports it like
/// any other. A refusal is only designed where some other account is stated to be allowed the
/// same screen (and a withheld control where another is offered it). A refusal on its own passes
/// on a screen that does not exist, and that would be a pass about nothing. Where something is not
/// stated at all, generation says so as a gap that needs review, because silence is the state in
/// which a missing check goes unnoticed.
/// </remarks>
public static class OwnerExpectations
{
    public const string Primary = "primary";

    public sealed record Landing(string Account, string Path, int Line);
    /// <param name="Method">For an endpoint (API-015), GET or HEAD; null for a screen.</param>
    public sealed record Access(string Account, string Path, string? Control, string Verdict, int Line, string? Method = null);
    public sealed record Search(string Path, string Term, string Finds, int Line, bool Exact = false);
    public sealed record Critical(string Name, int Line);
    /// <summary>E2E-003: a recorded alternative or failure path of a critical flow.</summary>
    public sealed record Alternative(string Name, string For, int Line);
    /// <summary>A record the owner says how to create: the screen, the field that carries a marker, other values, the save control.</summary>
    public sealed record Creation(string Path, string Field, IReadOnlyList<(string Field, string Value)> With, string Press);
    /// <summary>FUN-030 / INT-001: a created record, and every screen that must show it.</summary>
    public sealed record Follow(Creation Create, IReadOnlyList<string> Shows, int Line);
    /// <summary>SAN-002: a change request's valid data and the behaviour it expects.</summary>
    public sealed record ChangeRequest(string Ref, string Path, IReadOnlyList<(string Field, string Value)> With, string Press, IReadOnlyList<string> Shows, string? On, int Line);
    /// <summary>CBR-005: a screen whose layout in every browser must match the reference browser's within a tolerance.</summary>
    public sealed record BrowserLayout(string Path, int Tolerance, string Reference, int Line);
    /// <summary>SMK-005: the address the application reports its health at.</summary>
    public sealed record HealthAddress(string Path, int Line);
    /// <summary>API-028: the 95th-percentile time a read must answer within.</summary>
    public sealed record ResponseTime(string Method, string Path, int Milliseconds, int Line);
    /// <summary>API-009: the largest request body the application says it accepts.</summary>
    public sealed record RequestLimit(long Bytes, int Line);
    /// <summary>CMP-005: a correction (edit, save) or erasure (one control) of a created record, and the screens it must reach.</summary>
    public sealed record DataRequest(string Kind, Creation Create, string? Edit, string Control, IReadOnlyList<string> Screens, int Line);
    /// <summary>SEC-104: how the records tests create are removed: a listing that shows one by its marker, and the control beside it.</summary>
    public sealed record Cleanup(string List, string Press, int Line);
    /// <summary>CMP-009: a form carrying personal data, whose values must not leave for analytics or error reports.</summary>
    public sealed record Private(string Path, IReadOnlyList<string> Fields, string Press, string? Then, int Line);
    /// <summary>EXP-002 / EXP-003 / EXP-006: an exploratory walk from a screen, of so many steps, from a seed.</summary>
    public sealed record Explore(string Start, int Steps, int Seed, int Line);
    /// <summary>EXP-011: a defect found before, kept by component: every field of that kind on every
    /// form is given the value that broke it, and must refuse it.</summary>
    public sealed record PastDefect(string Component, string Value, string Why, int Line)
    {
        /// <summary>The component's words, lower-cased; a field matches when it carries all of them.</summary>
        public IReadOnlyList<string> Words => Regex.Split(this.Component.ToLowerInvariant(), "[^a-z]+").Where(w => w.Length > 0).ToList();
    }
    /// <summary>E2E-004 / TSC-003: a record created, then moved through each state by a control on its page.</summary>
    public sealed record Lifecycle(Creation Create, IReadOnlyList<(string Press, string Shows)> Steps, int Line);
    /// <summary>DAT-014: a record dated on a period boundary, and a report filtered by {from} and {to}.</summary>
    public sealed record Dates(Creation Create, string DateField, string Report, int Line);
    /// <summary>DAT-013: a figure on a screen recalculated from a JSON source of the raw records.</summary>
    public sealed record RawTotal(string Figure, string Screen, string Field, string Source, int Line);
    /// <summary>E2E-009: a journey moves a figure on another screen by a stated amount. E2E-008 / DAT-009:
    /// a submission refused part-way leaves the figure and every named screen as they were.</summary>
    public sealed record Effect(Creation Create, string Figure, string On, decimal? By, IReadOnlyList<string> NothingOn, int Line);
    /// <summary>FUN-068 / INT-020: an import screen, its file field, its columns and where imported rows show.</summary>
    public sealed record Import(string Path, string Field, string Press, IReadOnlyList<string> Columns, string Shows, (string Column, string Value)? Bad, int Line);
    /// <summary>REG-014 / DEP-002: a record kept across runs and builds, optionally edited each time.</summary>
    public sealed record Keep(string Name, Creation Create, string? Edit, string? Save, int Line);
    /// <summary>DAT-011: a listing whose figures are recorded once and held to by every later run.</summary>
    public sealed record Snapshot(string Name, string Path, int Line);
    /// <summary>FUN-059: an account that closes itself, and must stop working.</summary>
    public sealed record CloseAccount(string Account, string Path, string Press, int Line);
    /// <summary>FUN-061: a right the primary account takes away from another while it is signed in.</summary>
    public sealed record RoleChange(string Account, string Admin, string Press, string Refused, int Line);
    /// <summary>FUN-071: an email an action sends, to whom, and what it says.</summary>
    public sealed record Notify(string Path, string Press, string To, IReadOnlyList<string> Contains, int Line, bool Nothing = false);
    /// <summary>INT-002: a change made on one record, and what each dependent screen shows after.</summary>
    public sealed record Affects(string Path, string Press, IReadOnlyList<(string Screen, string Shows)> Then, int Line);
    /// <summary>FUN-034: deleting a record another depends on, and what the owner says must happen.</summary>
    public sealed record DeleteParent(string Path, string Press, string Child, string Expect, int Line);
    /// <summary>FUN-038: a bulk action run on named rows of a listing.</summary>
    public sealed record Bulk(string Path, IReadOnlyList<string> Select, string Press, string Column, string To, int Line);
    /// <summary>NEG-027: an edit screen held open while the record is deleted, then saved.</summary>
    public sealed record DeletedWhileOpen(string EditPath, string Field, string DeletePath, string Press, string? By, int Line);
    public sealed record Concurrent(string Path, string Field, string Verdict, int Line);
    public sealed record Gesture(string Kind, string Direction, string Path, string Target, string? Shows, int Line);
    public sealed record Problem(int Line, string Text, string Reason);
    /// <summary>How long a session may last: <c>idle</c> with nothing sent, or <c>absolute</c> however active.</summary>
    public sealed record SessionLimit(string Kind, int Seconds, int Line);
    /// <summary>A message on a socket that only accounts holding <c>Role</c> may send. Read by the security scan.</summary>
    public sealed record SocketRule(string Path, string Message, string Role, int Line);

    /// <summary>A `workflow` block: its name, the account it runs as (null for the primary), the
    /// record it walks, and the block's text, which the worker reads.</summary>
    public sealed record Workflow(string Id, string? Account, string Record, string Text, int Line, string? Problem)
    {
        /// <summary>E2E-002: the accounts a `move` or `refuse` line says makes it (`by manager kim`).</summary>
        public IReadOnlyList<string> Actors { get; init; } = Array.Empty<string>();
    }

    private static readonly Regex ByAccount = new(@"\sby\s+(.+?)\s+on\s+/", RegexOptions.IgnoreCase);

    /// <summary>E2E-002: the accounts the move and refuse lines of a workflow's text are made by,
    /// in the order first named. The worker is sent credentials for exactly these.</summary>
    /// <summary>NEG-027: the account a `deleted-while-open` step deletes the record as, if any.</summary>
    public static string? DeleterOf(string? stepValue) => StringField(stepValue, "by");

    /// <summary>FUN-059: the account a `close-account` step closes.</summary>
    public static string? ClosedAccountOf(string? stepValue) => StringField(stepValue, "account");

    /// <summary>FUN-061: the account whose role a `role-change` step changes.</summary>
    public static string? ChangedAccountOf(string? stepValue) => StringField(stepValue, "account");

    private static string? StringField(string? stepValue, string name)
    {
        if (string.IsNullOrWhiteSpace(stepValue)) return null;
        try
        {
            using var doc = System.Text.Json.JsonDocument.Parse(stepValue);
            return doc.RootElement.ValueKind == System.Text.Json.JsonValueKind.Object && doc.RootElement.TryGetProperty(name, out var v) && v.ValueKind == System.Text.Json.JsonValueKind.String ? v.GetString() : null;
        }
        catch (System.Text.Json.JsonException) { return null; }
    }

    public static IReadOnlyList<string> WorkflowActors(string? text)
    {
        var found = new List<string>();
        foreach (var raw in (text ?? string.Empty).Replace("\r\n", "\n").Split('\n'))
        {
            var line = raw.Trim();
            if (!Regex.IsMatch(line, @"^(move|refuse)\s", RegexOptions.IgnoreCase)) continue;
            if (ByAccount.Match(line) is { Success: true } m)
            {
                var name = m.Groups[1].Value.Trim();
                if (!found.Contains(name, StringComparer.OrdinalIgnoreCase)) found.Add(name);
            }
        }
        return found;
    }

    private static readonly Regex WorkflowStart = new(@"^workflow\s+(\S+)$", RegexOptions.IgnoreCase);
    private static readonly Regex WorkflowKey = new(@"^(means|as|record|status|move|refuse)\s+(.+)$", RegexOptions.IgnoreCase);

    /// <summary>Reads every `workflow` block. A block runs until a line that is not one of its keys.
    /// The worker reads the moves; here only the account, the record and whether the block has
    /// what a walk needs are read, so a block that cannot run is a gap, not a test.</summary>
    public static IReadOnlyList<Workflow> ParseWorkflows(string? text)
    {
        var found = new List<Workflow>();
        if (string.IsNullOrWhiteSpace(text)) return found;
        string? id = null; string? account = null; string record = string.Empty; var start = 0;
        var lines = new List<string>(); var hasStatus = false; var moves = 0;
        void Finish()
        {
            if (id is null) return;
            var problem = record.Length == 0 ? "it names no record (expected: record /address-of-one-record)"
                : !hasStatus ? "it does not say what the record screen calls its state (expected: status <name>)"
                : moves == 0 ? "it states no move (expected: move <from> -> <to> on /screen submit <field> = <value>)"
                : null;
            var body = string.Join("\n", lines);
            found.Add(new Workflow(id, account, record, body, start, problem) { Actors = WorkflowActors(body) });
            id = null; account = null; record = string.Empty; lines = new List<string>(); hasStatus = false; moves = 0;
        }
        var number = 0;
        foreach (var raw in text.Replace("\r\n", "\n").Split('\n'))
        {
            number++;
            var line = Regex.Replace(raw, @"\s+#.*$|^#.*$", string.Empty).Trim();
            if (line.Length == 0) continue;
            if (WorkflowStart.Match(line) is { Success: true } s) { Finish(); id = s.Groups[1].Value; start = number; lines.Add(line); continue; }
            if (id is null) continue;
            if (WorkflowKey.Match(line) is not { Success: true } k) { Finish(); continue; }
            lines.Add("  " + line);
            var value = k.Groups[2].Value.Trim();
            switch (k.Groups[1].Value.ToLowerInvariant())
            {
                case "as": account = value; break;
                case "record": record = value; break;
                case "status": hasStatus = true; break;
                case "move": moves++; break;
            }
        }
        Finish();
        return found;
    }

    public sealed record Statements(
        IReadOnlyList<Landing> Landings, IReadOnlyList<Access> Accesses, IReadOnlyList<Search> Searches,
        IReadOnlyList<Critical> Criticals, IReadOnlyList<Problem> Problems,
        IReadOnlyList<Concurrent>? Concurrents = null, IReadOnlyList<Gesture>? Gestures = null,
        IReadOnlyList<SessionLimit>? SessionLimits = null, IReadOnlyList<SocketRule>? SocketRules = null)
    {
        public IReadOnlyList<SocketRule> SocketRules { get; init; } = SocketRules ?? Array.Empty<SocketRule>();
        public IReadOnlyList<SessionLimit> SessionLimits { get; init; } = SessionLimits ?? Array.Empty<SessionLimit>();
        public int? IdleSeconds => this.SessionLimits.LastOrDefault(l => l.Kind == "idle")?.Seconds;
        public int? AbsoluteSeconds => this.SessionLimits.LastOrDefault(l => l.Kind == "absolute")?.Seconds;
        public IReadOnlyList<Concurrent> Concurrents { get; init; } = Concurrents ?? Array.Empty<Concurrent>();
        public IReadOnlyList<Gesture> Gestures { get; init; } = Gestures ?? Array.Empty<Gesture>();
        /// <summary>FUN-073/074/075: workflows the owner stated, each walked by one test.</summary>
        public IReadOnlyList<Workflow> Workflows { get; init; } = Array.Empty<Workflow>();
        /// <summary>DAT-011: listings whose figures are recorded and held to.</summary>
        public IReadOnlyList<Snapshot> Snapshots { get; init; } = Array.Empty<Snapshot>();
        /// <summary>NEG-027: saves made after the record was deleted elsewhere.</summary>
        public IReadOnlyList<DeletedWhileOpen> DeletedWhileOpen { get; init; } = Array.Empty<DeletedWhileOpen>();
        /// <summary>FUN-038: bulk actions on named rows.</summary>
        public IReadOnlyList<Bulk> Bulks { get; init; } = Array.Empty<Bulk>();
        /// <summary>FUN-034: deletes of records others depend on.</summary>
        public IReadOnlyList<DeleteParent> DeleteParents { get; init; } = Array.Empty<DeleteParent>();
        /// <summary>INT-002: changes that must reach the screens depending on a record.</summary>
        public IReadOnlyList<Affects> Affects { get; init; } = Array.Empty<Affects>();
        /// <summary>FUN-059: accounts closed by their owner.</summary>
        public IReadOnlyList<CloseAccount> CloseAccounts { get; init; } = Array.Empty<CloseAccount>();
        /// <summary>FUN-061: rights taken away while the account is signed in.</summary>
        public IReadOnlyList<RoleChange> RoleChanges { get; init; } = Array.Empty<RoleChange>();
        /// <summary>FUN-071: emails actions send.</summary>
        public IReadOnlyList<Notify> Notifies { get; init; } = Array.Empty<Notify>();
        /// <summary>E2E-003: recorded alternative and failure paths of critical flows.</summary>
        public IReadOnlyList<Alternative> Alternatives { get; init; } = Array.Empty<Alternative>();
        public IReadOnlyList<Follow> Follows { get; init; } = Array.Empty<Follow>();
        public IReadOnlyList<Keep> Keeps { get; init; } = Array.Empty<Keep>();
        public IReadOnlyList<Import> Imports { get; init; } = Array.Empty<Import>();
        public IReadOnlyList<Effect> Effects { get; init; } = Array.Empty<Effect>();
        public IReadOnlyList<Dates> Dates { get; init; } = Array.Empty<Dates>();
        public IReadOnlyList<RawTotal> Totals { get; init; } = Array.Empty<RawTotal>();
        public IReadOnlyList<Lifecycle> Lifecycles { get; init; } = Array.Empty<Lifecycle>();
        public IReadOnlyList<PastDefect> PastDefects { get; init; } = Array.Empty<PastDefect>();
        public IReadOnlyList<Explore> Explores { get; init; } = Array.Empty<Explore>();
        public IReadOnlyList<Private> Privates { get; init; } = Array.Empty<Private>();
        public IReadOnlyList<Cleanup> Cleanups { get; init; } = Array.Empty<Cleanup>();
        public IReadOnlyList<DataRequest> DataRequests { get; init; } = Array.Empty<DataRequest>();
        public IReadOnlyList<ChangeRequest> Changes { get; init; } = Array.Empty<ChangeRequest>();
        public IReadOnlyList<BrowserLayout> BrowserLayouts { get; init; } = Array.Empty<BrowserLayout>();
        public IReadOnlyList<HealthAddress> Healths { get; init; } = Array.Empty<HealthAddress>();
        public IReadOnlyList<ResponseTime> ResponseTimes { get; init; } = Array.Empty<ResponseTime>();
        public IReadOnlyList<RequestLimit> RequestLimits { get; init; } = Array.Empty<RequestLimit>();
        public long? RequestLimitBytes => this.RequestLimits.FirstOrDefault()?.Bytes;
        /// <summary>Statements about the application as a whole that design site-level tests.</summary>
        public SiteExpectations Site { get; init; } = new();
        public TimeSpan? SmokeTimeLimit => this.Site.SmokeLimit;
        public bool Any => (this.Site.Any ? 1 : 0) + this.ResponseTimes.Count + this.Healths.Count + this.Changes.Count + this.BrowserLayouts.Count + this.DataRequests.Count + this.Cleanups.Count + this.Privates.Count + this.Explores.Count + this.PastDefects.Count + this.Lifecycles.Count + this.Dates.Count + this.Totals.Count + this.Effects.Count + this.Imports.Count + this.Follows.Count + this.Keeps.Count + this.Alternatives.Count + this.Notifies.Count + this.RoleChanges.Count + this.CloseAccounts.Count + this.Affects.Count + this.DeleteParents.Count + this.Bulks.Count + this.DeletedWhileOpen.Count + this.Snapshots.Count + this.Workflows.Count + Landings.Count + Accesses.Count + Searches.Count + Criticals.Count + this.Concurrents.Count + this.Gestures.Count > 0;
    }

    private static readonly Regex Keyword = new(@"^(landing|access|search|critical|concurrent|swipe|pinch|session|socket|snapshot|deleted-while-open|bulk|delete-parent|affects|close-account|role-change|notify|alternative|follow|keep|import|effect|dates|total|lifecycle|past-defect|explore|private|cleanup|correct|erase|change|browsers|health|response-time|request-limit|" + SiteExpectations.Keywords + @")(?![\w-])", RegexOptions.IgnoreCase);
    private static readonly Regex SocketLine = new(@"^socket\s+(/\S+)\s+sends\s+(\{.*\})\s+only\s+([\w-]+)$", RegexOptions.IgnoreCase);
    private static readonly Regex SessionLine = new(@"^session\s+(idle|absolute)\s+(\d+)\s*(s|m|h)$", RegexOptions.IgnoreCase);
    private static readonly Regex ConcurrentLine = new(@"^concurrent\s+(/\S*)\s+""([^""]+)""\s+(refused|last-wins)$", RegexOptions.IgnoreCase);
    private static readonly Regex SwipeLine = new(@"^swipe\s+(left|right|up|down)\s+on\s+(/\S*)\s+""([^""]+)""\s+shows\s+""([^""]+)""$", RegexOptions.IgnoreCase);
    private static readonly Regex PinchLine = new(@"^pinch\s+(out|in)\s+on\s+(/\S*)\s+""([^""]+)""$", RegexOptions.IgnoreCase);
    private static readonly Regex LandingLine = new(@"^landing\s+(.+?)\s+(/\S*)$", RegexOptions.IgnoreCase);
    private static readonly Regex AccessLine = new(@"^access\s+(.+?)\s+(?:(GET|HEAD)\s+)?(/\S*)(?:\s+""([^""]+)"")?\s+(allowed|refused|offered|withheld)$", RegexOptions.IgnoreCase);
    private static readonly Regex AccessWrite = new(@"^access\s+.+?\s+(POST|PUT|PATCH|DELETE)\s+/", RegexOptions.IgnoreCase);
    private static readonly Regex SearchLine = new(@"^search\s+(/\S*)\s+""([^""]+)""\s+finds\s+""([^""]+)""(\s+exact)?$", RegexOptions.IgnoreCase);
    private static readonly Regex SnapshotLine = new(@"^snapshot\s+([\w.-]{1,100})\s+on\s+(/\S*)$", RegexOptions.IgnoreCase);
    private static readonly Regex DeletedWhileOpenLine = new(@"^deleted-while-open\s+(/\S*)\s+""([^""]+)""\s+delete\s+on\s+(/\S*)\s+press\s+""([^""]+)""(?:\s+by\s+(.+?))?$", RegexOptions.IgnoreCase);
    private static readonly Regex BulkLine = new(@"^bulk\s+(/\S*)\s+select\s+((?:""[^""]+""\s*,\s*)*""[^""]+"")\s+press\s+""([^""]+)""\s+sets\s+""([^""]+)""\s+to\s+""([^""]+)""$", RegexOptions.IgnoreCase);
    private static readonly Regex DeleteParentLine = new(@"^delete-parent\s+(/\S*)\s+press\s+""([^""]+)""\s+with\s+child\s+(/\S*)\s+(blocked|cascade)$", RegexOptions.IgnoreCase);
    private static readonly Regex AffectsLine = new(@"^affects\s+(/\S*)\s+press\s+""([^""]+)""\s+then\s+(.+)$", RegexOptions.IgnoreCase);
    private static readonly Regex AffectsEach = new(@"^(/\S*)\s+shows\s+""([^""]+)""$", RegexOptions.IgnoreCase);
    private static readonly Regex CloseAccountLine = new(@"^close-account\s+(.+?)\s+on\s+(/\S*)\s+press\s+""([^""]+)""$", RegexOptions.IgnoreCase);
    private static readonly Regex RoleChangeLine = new(@"^role-change\s+(.+?)\s+on\s+(/\S*)\s+press\s+""([^""]+)""\s+then\s+(/\S*)\s+refused$", RegexOptions.IgnoreCase);
    /// <summary>FUN-072: an action that must send nothing to an address, such as a notification the account opted out of.</summary>
    private static readonly Regex NotifyNothingLine = new(@"^notify\s+(/\S*)\s+press\s+""([^""]+)""\s+sends\s+nothing\s+to\s+""([^""]+)""$", RegexOptions.IgnoreCase);
    private static readonly Regex NotifyLine = new(@"^notify\s+(/\S*)\s+press\s+""([^""]+)""\s+sends\s+to\s+""([^""]+)""\s+containing\s+(.+)$", RegexOptions.IgnoreCase);
    private static readonly Regex QuotedList = new(@"^""[^""]+""(\s*,\s*""[^""]+"")*$");
    private static readonly Regex EmailAddress = new(@"^[^@\s]+@[^@\s]+\.[^@\s]+$");
    private static readonly Regex AlternativeLine = new(@"^alternative\s+""([^""]+)""\s+for\s+""([^""]+)""$", RegexOptions.IgnoreCase);
    private static readonly Regex CreationPart = new(@"(/\S*)\s+""([^""]+)""(?:\s+with\s+((?:""[^""]+""\s*=\s*""[^""]*""\s*,?\s*)+))?\s+press\s+""([^""]+)""", RegexOptions.IgnoreCase);
    private static readonly Regex ImportLine = new(@"^import\s+(/\S*)\s+""([^""]+)""\s+press\s+""([^""]+)""\s+columns\s+(.+?)\s+shows\s+on\s+(\S+)(?:\s+bad\s+""([^""]+)""\s*=\s*""([^""]*)"")?$", RegexOptions.IgnoreCase);
    private static readonly Regex EffectLine = new(@"^effect\s+(.+?)\s+(?:changes\s+""([^""]+)""\s+on\s+(\S+)\s+by\s+(\S+)|refused\s+leaves\s+""([^""]+)""\s+on\s+(\S+)\s+unchanged(?:\s+and\s+nothing\s+on\s+(.+))?)$", RegexOptions.IgnoreCase);
    private static readonly Regex DatesLine = new(@"^dates\s+(/\S*)\s+""([^""]+)""\s+date\s+""([^""]+)""(.*?)\s+report\s+(\S+)$", RegexOptions.IgnoreCase);
    private static readonly Regex TotalLine = new(@"^total\s+""([^""]+)""\s+on\s+(\S+)\s+equals\s+sum\s+of\s+""([^""]+)""\s+in\s+(\S+)$", RegexOptions.IgnoreCase);
    private static readonly Regex LifecycleLine = new(@"^lifecycle\s+(.+?)\s+then\s+(.+)$", RegexOptions.IgnoreCase);
    private static readonly Regex LifecycleSteps = new(@"^""[^""]+""\s+shows\s+""[^""]+""(\s*,\s*""[^""]+""\s+shows\s+""[^""]+"")*$", RegexOptions.IgnoreCase);
    private static readonly Regex PastDefectLine = new(@"^past-defect\s+""([^""]+)""\s+""([^""]*)""\s+because\s+""([^""]+)""$", RegexOptions.IgnoreCase);
    private static readonly Regex ExploreLine = new(@"^explore\s+(/\S*)(?:\s+steps\s+(\d+))?(?:\s+seed\s+(\d+))?$", RegexOptions.IgnoreCase);
    private static readonly Regex PrivateLine = new(@"^private\s+(/\S*)\s+(.+?)\s+press\s+""([^""]+)""(?:\s+then\s+(\S+))?$", RegexOptions.IgnoreCase);
    private static readonly Regex CleanupLine = new(@"^cleanup\s+(/\S*)\s+press\s+""([^""]+)""$", RegexOptions.IgnoreCase);
    private static readonly Regex CorrectLine = new(@"^correct\s+(.+?)(?:\s+edit\s+""([^""]+)"")?\s+save\s+""([^""]+)""\s+shows\s+on\s+(.+)$", RegexOptions.IgnoreCase);
    private static readonly Regex EraseLine = new(@"^erase\s+(.+?)\s+then\s+""([^""]+)""\s+gone\s+from\s+(.+)$", RegexOptions.IgnoreCase);
    private static readonly Regex ChangeLine = new(@"^change\s+""([^""]+)""\s+(/\S*)\s+(?:with\s+(.+?)\s+)?press\s+""([^""]+)""\s+shows\s+(.+?)(?:\s+on\s+(\S+))?$", RegexOptions.IgnoreCase);
    private static readonly Regex HealthLine = new(@"^health\s+(/\S*)$", RegexOptions.IgnoreCase);
    private static readonly Regex ResponseTimeLine = new(@"^response-time\s+(?:(GET|HEAD|POST|PUT|PATCH|DELETE)\s+)?(/\S*)\s+(\d+)\s*(ms|s)$", RegexOptions.IgnoreCase);
    private static readonly Regex RequestLimitLine = new(@"^request-limit\s+(\d+)\s*(b|kb|mb)$", RegexOptions.IgnoreCase);
    private static readonly Regex BrowsersLine = new(@"^browsers\s+(/\S*)\s+tolerance\s+(\d+)\s*px(?:\s+reference\s+(\w+))?$", RegexOptions.IgnoreCase);
    private static readonly Regex FollowLine = new(@"^follow\s+(.+?)\s+shows\s+on\s+(.+)$", RegexOptions.IgnoreCase);
    private static readonly Regex KeepLine = new(@"^keep\s+(.+?)\s+(/\S*\s.+?)(?:\s+edit\s+""([^""]+)""\s+save\s+""([^""]+)"")?$", RegexOptions.IgnoreCase);
    private static readonly Regex WithPair = new(@"""([^""]+)""\s*=\s*""([^""]*)""");
    private static Creation? ReadCreation(string text)
    {
        var m = CreationPart.Match(text.Trim());
        if (!m.Success || m.Index != 0 || m.Length != text.Trim().Length) return null;
        var with = WithPair.Matches(m.Groups[3].Value).Select(p => (p.Groups[1].Value.Trim(), p.Groups[2].Value)).ToList();
        return new Creation(m.Groups[1].Value, m.Groups[2].Value.Trim(), with, m.Groups[4].Value.Trim());
    }
    private static readonly Regex CriticalLine = new(@"^critical\s+""([^""]+)""$", RegexOptions.IgnoreCase);

    /// <summary>The statements in a business-rules file. Lines inside a `rule` block that start
    /// with one of these words are statements too: they are never rule keys.</summary>
    public static Statements Parse(string? text)
    {
        var landings = new List<Landing>();
        var accesses = new List<Access>();
        var searches = new List<Search>();
        var criticals = new List<Critical>();
        var problems = new List<Problem>();
        var concurrents = new List<Concurrent>();
        var gestures = new List<Gesture>();
        var sessionLimits = new List<SessionLimit>();
        var socketRules = new List<SocketRule>();
        var snapshots = new List<Snapshot>();
        var deletedWhileOpen = new List<DeletedWhileOpen>();
        var bulks = new List<Bulk>();
        var deleteParents = new List<DeleteParent>();
        var affects = new List<Affects>();
        var closeAccounts = new List<CloseAccount>();
        var roleChanges = new List<RoleChange>();
        var notifies = new List<Notify>();
        var alternatives = new List<Alternative>();
        var follows = new List<Follow>();
        var keeps = new List<Keep>();
        var imports = new List<Import>();
        var effects = new List<Effect>();
        var dates = new List<Dates>();
        var totals = new List<RawTotal>();
        var lifecycles = new List<Lifecycle>();
        var pastDefects = new List<PastDefect>();
        var explores = new List<Explore>();
        var privates = new List<Private>();
        var cleanups = new List<Cleanup>();
        var dataRequests = new List<DataRequest>();
        var changes = new List<ChangeRequest>();
        var browserLayouts = new List<BrowserLayout>();
        var healths = new List<HealthAddress>();
        var responseTimes = new List<ResponseTime>();
        var requestLimits = new List<RequestLimit>();
        var site = new SiteExpectations();
        if (string.IsNullOrWhiteSpace(text)) return new(landings, accesses, searches, criticals, problems, concurrents, gestures, sessionLimits, socketRules);

        var number = 0;
        foreach (var raw in text.Replace("\r\n", "\n").Split('\n'))
        {
            number++;
            var line = Regex.Replace(raw, @"\s+#.*$|^#.*$", string.Empty).Trim();
            if (!Keyword.IsMatch(line)) continue;
            if (site.Read(line, number) is { } siteResult) { if (siteResult.Length > 0) problems.Add(new(number, line, siteResult)); continue; }
            Match m;
            if ((m = LandingLine.Match(line)).Success) landings.Add(new(m.Groups[1].Value.Trim(), m.Groups[2].Value, number));
            else if (AccessWrite.IsMatch(line))
                problems.Add(new(number, line, "Only GET and HEAD can be stated for an endpoint here: a stated write would be sent for real. Whether an account may write is asked by the security scan's privilege checks."));
            else if ((m = AccessLine.Match(line)).Success)
            {
                var verdict = m.Groups[5].Value.ToLowerInvariant();
                var control = m.Groups[4].Success ? m.Groups[4].Value.Trim() : null;
                var method = m.Groups[2].Success ? m.Groups[2].Value.ToUpperInvariant() : null;
                if (method is not null && (control is not null || verdict is "offered" or "withheld"))
                    problems.Add(new(number, line, "An endpoint is \"allowed\" or \"refused\"; it has no controls to offer or withhold."));
                else if (control is null && verdict is "offered" or "withheld")
                    problems.Add(new(number, line, "\"offered\" and \"withheld\" are about a control: name it in quotes after the screen."));
                else if (control is not null && verdict is "allowed" or "refused")
                    problems.Add(new(number, line, "A named control is \"offered\" or \"withheld\"; \"allowed\" and \"refused\" are about the screen."));
                else accesses.Add(new(m.Groups[1].Value.Trim(), m.Groups[3].Value, control, verdict, number, method));
            }
            else if ((m = SearchLine.Match(line)).Success) searches.Add(new(m.Groups[1].Value, m.Groups[2].Value, m.Groups[3].Value, number, m.Groups[4].Success));
            else if ((m = CriticalLine.Match(line)).Success) criticals.Add(new(m.Groups[1].Value.Trim(), number));
            else if ((m = CorrectLine.Match(line)) is { Success: true } || (m = EraseLine.Match(line)) is { Success: true })
            {
                var erase = line.StartsWith("erase", StringComparison.OrdinalIgnoreCase);
                var creation = ReadCreation(m.Groups[1].Value);
                var screens = m.Groups[erase ? 3 : 4].Value.Split(',').Select(x => x.Trim()).ToList();
                if (creation is null) problems.Add(new(number, line, "Write the record's creation as /screen \"Field for the marker\" [with \"Field\" = \"value\", ...] press \"Save\"."));
                else if (screens.Any(x => !x.StartsWith('/') || x.Contains(' '))) problems.Add(new(number, line, "List the screens as addresses separated by commas; write {value} where the value looked for goes, as in /search?q={value}."));
                else dataRequests.Add(erase
                    ? new("erase", creation, null, m.Groups[2].Value.Trim(), screens, number)
                    : new("correct", creation, m.Groups[2].Success ? m.Groups[2].Value.Trim() : null, m.Groups[3].Value.Trim(), screens, number));
            }
            else if ((m = ChangeLine.Match(line)).Success)
            {
                var with = m.Groups[3].Success ? WithPair.Matches(m.Groups[3].Value).Select(p => (p.Groups[1].Value.Trim(), p.Groups[2].Value)).ToList() : new List<(string, string)>();
                var shows = m.Groups[5].Value.Trim();
                if (m.Groups[3].Success && (with.Count == 0 || Regex.Replace(m.Groups[3].Value, @"""[^""]+""\s*=\s*""[^""]*""\s*,?\s*", "").Trim().Length > 0)) problems.Add(new(number, line, "Write the valid data as with \"Field\" = \"value\", \"Field\" = \"value\"."));
                else if (!QuotedList.IsMatch(shows)) problems.Add(new(number, line, "Write what the change must show in quotes, separated by commas."));
                else if (m.Groups[6].Success && !m.Groups[6].Value.StartsWith('/')) problems.Add(new(number, line, "Name the screen the change shows on as an address, as in /quotes."));
                else if (changes.Any(c => c.Ref.Equals(m.Groups[1].Value.Trim(), StringComparison.OrdinalIgnoreCase))) problems.Add(new(number, line, $"{m.Groups[1].Value.Trim()} is already stated; give each expectation of one change request its own reference, as in CR-42a."));
                else changes.Add(new(m.Groups[1].Value.Trim(), m.Groups[2].Value, with, m.Groups[4].Value.Trim(), Regex.Matches(shows, @"""([^""]+)""").Select(x => x.Groups[1].Value).ToList(), m.Groups[6].Success ? m.Groups[6].Value : null, number));
            }
            else if ((m = ResponseTimeLine.Match(line)).Success)
            {
                var method = m.Groups[1].Success ? m.Groups[1].Value.ToUpperInvariant() : "GET";
                var ms = int.Parse(m.Groups[3].Value, System.Globalization.CultureInfo.InvariantCulture) * (m.Groups[4].Value.Equals("s", StringComparison.OrdinalIgnoreCase) ? 1000 : 1);
                // Timing a call means repeating it twenty times, and a write repeated twenty times is twenty writes.
                if (method is not ("GET" or "HEAD")) problems.Add(new(number, line, $"Only a read is timed, because timing repeats the call twenty times; {method} would change something each time. State a GET or HEAD address."));
                else if (ms <= 0) problems.Add(new(number, line, "A response-time limit has to be more than zero."));
                else responseTimes.Add(new(method, m.Groups[2].Value, ms, number));
            }
            else if ((m = RequestLimitLine.Match(line)).Success)
            {
                var bytes = long.Parse(m.Groups[1].Value, System.Globalization.CultureInfo.InvariantCulture) * (m.Groups[2].Value.ToLowerInvariant() switch { "mb" => 1024L * 1024, "kb" => 1024L, _ => 1L });
                if (requestLimits.Count > 0) problems.Add(new(number, line, $"The request limit is already stated, on line {requestLimits[0].Line}."));
                else if (bytes <= 0 || bytes > 64L * 1024 * 1024) problems.Add(new(number, line, "State a request limit above zero and at most 64MB; a larger body is not sent."));
                else requestLimits.Add(new(bytes, number));
            }
            else if ((m = HealthLine.Match(line)).Success)
            {
                if (healths.Count > 0) problems.Add(new(number, line, $"The health address is already stated as {healths[0].Path}, on line {healths[0].Line}."));
                else healths.Add(new(m.Groups[1].Value, number));
            }
            else if ((m = BrowsersLine.Match(line)).Success)
            {
                var tolerance = int.Parse(m.Groups[2].Value, System.Globalization.CultureInfo.InvariantCulture);
                var reference = m.Groups[3].Success ? m.Groups[3].Value.ToLowerInvariant() : "chromium";
                if (tolerance > 200) problems.Add(new(number, line, "A tolerance above 200px allows any layout; state the most a position may differ."));
                else if (reference is not ("chromium" or "firefox" or "webkit")) problems.Add(new(number, line, "The reference browser is one of chromium, firefox or webkit."));
                else browserLayouts.Add(new(m.Groups[1].Value, tolerance, reference, number));
            }
            else if ((m = CleanupLine.Match(line)).Success)
            {
                if (!m.Groups[1].Value.Contains("{value}", StringComparison.Ordinal)) problems.Add(new(number, line, "Put {value} where the record's marker goes, as in /orders?q={value}, so the listing shows the one record."));
                else if (cleanups.Count > 0) problems.Add(new(number, line, $"Cleanup is already stated on line {cleanups[0].Line}; state it once."));
                else cleanups.Add(new(m.Groups[1].Value, m.Groups[2].Value.Trim(), number));
            }
            else if ((m = PrivateLine.Match(line)).Success)
            {
                var fields = m.Groups[2].Value.Trim();
                if (!QuotedList.IsMatch(fields)) problems.Add(new(number, line, "Write the fields that carry personal data in quotes, separated by commas."));
                else if (m.Groups[4].Success && !m.Groups[4].Value.StartsWith('/')) problems.Add(new(number, line, "Name the screen opened afterwards as an address, as in /welcome."));
                else privates.Add(new(m.Groups[1].Value, Regex.Matches(fields, @"""([^""]+)""").Select(w => w.Groups[1].Value.Trim()).ToList(), m.Groups[3].Value.Trim(), m.Groups[4].Success ? m.Groups[4].Value : null, number));
            }
            else if ((m = ExploreLine.Match(line)).Success)
            {
                var steps = m.Groups[2].Success ? int.Parse(m.Groups[2].Value, System.Globalization.CultureInfo.InvariantCulture) : 25;
                if (steps < 1 || steps > 200) problems.Add(new(number, line, "Take between 1 and 200 steps; a longer walk is better split across seeds."));
                else explores.Add(new(m.Groups[1].Value, steps, m.Groups[3].Success ? int.Parse(m.Groups[3].Value, System.Globalization.CultureInfo.InvariantCulture) : number, number));
            }
            else if ((m = PastDefectLine.Match(line)).Success)
            {
                var defect = new PastDefect(m.Groups[1].Value.Trim(), m.Groups[2].Value, m.Groups[3].Value.Trim(), number);
                if (defect.Words.Count == 0) problems.Add(new(number, line, "Name the kind of field in words, as in \"amount\" or \"date of birth\"."));
                else pastDefects.Add(defect);
            }
            else if ((m = LifecycleLine.Match(line)).Success)
            {
                var creation = ReadCreation(m.Groups[1].Value);
                var steps = m.Groups[2].Value.Trim();
                if (creation is null) problems.Add(new(number, line, "Write the record's creation as /screen \"Field for the marker\" [with \"Field\" = \"value\", ...] press \"Save\"."));
                else if (!LifecycleSteps.IsMatch(steps)) problems.Add(new(number, line, "Write each move as \"Control\" shows \"State\", separated by commas, in the order the record goes through them."));
                else
                {
                    var moves = Regex.Matches(steps, @"""([^""]+)""\s+shows\s+""([^""]+)""", RegexOptions.IgnoreCase).Select(s => (s.Groups[1].Value.Trim(), s.Groups[2].Value.Trim())).ToList();
                    if (moves.Select(s => s.Item2).Distinct(StringComparer.OrdinalIgnoreCase).Count() != moves.Count) problems.Add(new(number, line, "Each state must show a different word; two moves showing the same word cannot be told apart."));
                    else lifecycles.Add(new(creation, moves, number));
                }
            }
            else if ((m = DatesLine.Match(line)).Success)
            {
                var creation = ReadCreation($"{m.Groups[1].Value} \"{m.Groups[2].Value}\"{m.Groups[4].Value}");
                var report = m.Groups[5].Value;
                if (creation is null) problems.Add(new(number, line, "Write the record's creation as /screen \"Field for the marker\" date \"Date field\" [with \"Field\" = \"value\", ...] press \"Save\"."));
                else if (!report.StartsWith('/') || !report.Contains("{from}") || !report.Contains("{to}")) problems.Add(new(number, line, "Write the report as an address with {from} and {to} where the dates go, as in /reports/orders?from={from}&to={to}."));
                else dates.Add(new(creation, m.Groups[3].Value.Trim(), report, number));
            }
            else if ((m = TotalLine.Match(line)).Success)
            {
                if (!m.Groups[2].Value.StartsWith('/')) problems.Add(new(number, line, "Name the screen showing the total as an address, as in /reports/sales."));
                else if (!Regex.IsMatch(m.Groups[3].Value, @"^[\w.]*\[\]\.[\w.]+$")) problems.Add(new(number, line, "Write the field to add up as items[].amount, or [].amount for a bare list."));
                else if (!m.Groups[4].Value.StartsWith('/') && !Uri.TryCreate(m.Groups[4].Value, UriKind.Absolute, out _)) problems.Add(new(number, line, "Name where the records are read from as an address, as in /api/orders."));
                else totals.Add(new(m.Groups[1].Value.Trim(), m.Groups[2].Value, m.Groups[3].Value, m.Groups[4].Value, number));
            }
            else if ((m = EffectLine.Match(line)).Success)
            {
                var creation = ReadCreation(m.Groups[1].Value);
                var refused = m.Groups[5].Success;
                var on = refused ? m.Groups[6].Value : m.Groups[3].Value;
                var nothing = m.Groups[7].Success ? m.Groups[7].Value.Split(',').Select(x => x.Trim()).ToList() : new List<string>();
                if (creation is null) problems.Add(new(number, line, "Write the submission as /screen \"Field for the marker\" [with \"Field\" = \"value\", ...] press \"Submit\"."));
                else if (!on.StartsWith('/') || nothing.Any(x => !x.StartsWith('/') || x.Contains(' '))) problems.Add(new(number, line, "Name each screen as an address, as in /accounts/acc-1."));
                else if (!refused && !decimal.TryParse(m.Groups[4].Value, System.Globalization.NumberStyles.Number, System.Globalization.CultureInfo.InvariantCulture, out _))
                    problems.Add(new(number, line, "Write the change as a number, as in by -10 or by 2.50."));
                else effects.Add(new(creation, refused ? m.Groups[5].Value.Trim() : m.Groups[2].Value.Trim(), on,
                    refused ? null : decimal.Parse(m.Groups[4].Value, System.Globalization.NumberStyles.Number, System.Globalization.CultureInfo.InvariantCulture), nothing, number));
            }
            else if ((m = ImportLine.Match(line)).Success)
            {
                var columns = QuotedList.IsMatch(m.Groups[4].Value.Trim()) ? Regex.Matches(m.Groups[4].Value, @"""([^""]+)""").Select(w => w.Groups[1].Value.Trim()).ToList() : null;
                if (columns is null) problems.Add(new(number, line, "Write the import's columns in quotes, separated by commas, in the order the file carries them."));
                else if (!m.Groups[5].Value.StartsWith('/')) problems.Add(new(number, line, "Name the screen where imported records show as an address, as in /customers."));
                else if (m.Groups[6].Success && !columns.Contains(m.Groups[6].Value.Trim(), StringComparer.OrdinalIgnoreCase)) problems.Add(new(number, line, $"The bad value is for \"{m.Groups[6].Value.Trim()}\", which is not one of the columns."));
                else imports.Add(new(m.Groups[1].Value, m.Groups[2].Value.Trim(), m.Groups[3].Value.Trim(), columns, m.Groups[5].Value,
                    m.Groups[6].Success ? (columns.First(c => c.Equals(m.Groups[6].Value.Trim(), StringComparison.OrdinalIgnoreCase)), m.Groups[7].Value) : null, number));
            }
            else if ((m = FollowLine.Match(line)).Success)
            {
                var creation = ReadCreation(m.Groups[1].Value);
                var screens = m.Groups[2].Value.Split(',').Select(x => x.Trim()).ToList();
                if (creation is null) problems.Add(new(number, line, "Write the record's creation as /screen \"Field for the marker\" [with \"Field\" = \"value\", ...] press \"Save\"."));
                else if (screens.Any(x => !x.StartsWith('/') || x.Contains(' '))) problems.Add(new(number, line, "List the screens that must show the record as addresses separated by commas; write {value} where the marker goes, as in /orders?q={value}."));
                else follows.Add(new(creation, screens, number));
            }
            else if ((m = KeepLine.Match(line)).Success)
            {
                var creation = ReadCreation(m.Groups[2].Value);
                if (creation is null) problems.Add(new(number, line, "Write the record's creation as /screen \"Field for the marker\" [with \"Field\" = \"value\", ...] press \"Save\"."));
                else keeps.Add(new(m.Groups[1].Value.Trim(), creation, m.Groups[3].Success ? m.Groups[3].Value.Trim() : null, m.Groups[4].Success ? m.Groups[4].Value.Trim() : null, number));
            }
            else if ((m = AlternativeLine.Match(line)).Success)
            {
                if (string.Equals(m.Groups[1].Value.Trim(), m.Groups[2].Value.Trim(), StringComparison.OrdinalIgnoreCase))
                    problems.Add(new(number, line, "An alternative path is a different recording from the flow it is an alternative to."));
                else alternatives.Add(new(m.Groups[1].Value.Trim(), m.Groups[2].Value.Trim(), number));
            }
            else if ((m = NotifyNothingLine.Match(line)).Success)
            {
                if (!EmailAddress.IsMatch(m.Groups[3].Value.Trim()))
                    problems.Add(new(number, line, "Name the email address the message is sent to, as the test mailbox receives it."));
                else notifies.Add(new(m.Groups[1].Value, m.Groups[2].Value.Trim(), m.Groups[3].Value.Trim(), Array.Empty<string>(), number, Nothing: true));
            }
            else if ((m = NotifyLine.Match(line)).Success)
            {
                var words = m.Groups[4].Value.Trim();
                if (!EmailAddress.IsMatch(m.Groups[3].Value.Trim()))
                    problems.Add(new(number, line, "Name the email address the message is sent to, as the test mailbox receives it."));
                else if (!QuotedList.IsMatch(words))
                    problems.Add(new(number, line, "Write the words the email must carry in quotes, separated by commas."));
                else notifies.Add(new(m.Groups[1].Value, m.Groups[2].Value.Trim(), m.Groups[3].Value.Trim(),
                    Regex.Matches(words, @"""([^""]+)""").Select(w => w.Groups[1].Value.Trim()).ToList(), number));
            }
            else if ((m = RoleChangeLine.Match(line)).Success)
            {
                if (string.Equals(m.Groups[2].Value, m.Groups[4].Value, StringComparison.OrdinalIgnoreCase))
                    problems.Add(new(number, line, "The screen the role is changed on is the administrator's; name a different screen the account loses."));
                else roleChanges.Add(new(m.Groups[1].Value.Trim(), m.Groups[2].Value, m.Groups[3].Value.Trim(), m.Groups[4].Value, number));
            }
            else if ((m = CloseAccountLine.Match(line)).Success)
            {
                // The run signs in as the primary account for everything else it does; closing it
                // would end the run's own access part way through.
                if (m.Groups[1].Value.Trim().Equals("primary", StringComparison.OrdinalIgnoreCase))
                    problems.Add(new(number, line, "The primary account is the one every test signs in as; name a configured account that is safe to close."));
                else closeAccounts.Add(new(m.Groups[1].Value.Trim(), m.Groups[2].Value, m.Groups[3].Value.Trim(), number));
            }
            else if ((m = AffectsLine.Match(line)).Success)
            {
                var parts = Regex.Split(m.Groups[3].Value.Trim(), @"\s+and\s+(?=/)", RegexOptions.IgnoreCase).Select(p => AffectsEach.Match(p.Trim())).ToList();
                if (parts.Any(p => !p.Success))
                    problems.Add(new(number, line, "Write each dependent screen as /address shows \"words\", joined by and."));
                else if (parts.Any(p => string.Equals(p.Groups[1].Value, m.Groups[1].Value, StringComparison.OrdinalIgnoreCase)))
                    problems.Add(new(number, line, "A dependent screen is the record being changed; name the screens that depend on it."));
                else affects.Add(new(m.Groups[1].Value, m.Groups[2].Value.Trim(), parts.Select(p => (p.Groups[1].Value, p.Groups[2].Value.Trim())).ToList(), number));
            }
            else if ((m = DeleteParentLine.Match(line)).Success)
            {
                if (string.Equals(m.Groups[1].Value, m.Groups[3].Value, StringComparison.OrdinalIgnoreCase))
                    problems.Add(new(number, line, "The child is the record being deleted; name a record that depends on it."));
                else deleteParents.Add(new(m.Groups[1].Value, m.Groups[2].Value.Trim(), m.Groups[3].Value, m.Groups[4].Value.ToLowerInvariant(), number));
            }
            else if ((m = BulkLine.Match(line)).Success)
            {
                var rows = Regex.Matches(m.Groups[2].Value, @"""([^""]+)""").Select(x => x.Groups[1].Value.Trim()).ToList();
                // Two rows at least: a bulk action on one row is an ordinary action, and the question
                // is whether the selection, and only the selection, was acted on.
                if (rows.Count < 2) problems.Add(new(number, line, "Select at least two rows, so the action is a bulk one and the selection can be checked."));
                else if (rows.Distinct(StringComparer.OrdinalIgnoreCase).Count() != rows.Count) problems.Add(new(number, line, "A row is selected twice; name each row once."));
                else bulks.Add(new(m.Groups[1].Value, rows, m.Groups[3].Value.Trim(), m.Groups[4].Value.Trim(), m.Groups[5].Value.Trim(), number));
            }
            else if ((m = DeletedWhileOpenLine.Match(line)).Success)
                deletedWhileOpen.Add(new(m.Groups[1].Value, m.Groups[2].Value.Trim(), m.Groups[3].Value, m.Groups[4].Value.Trim(), m.Groups[5].Success ? m.Groups[5].Value.Trim() : null, number));
            else if ((m = SnapshotLine.Match(line)).Success)
            {
                // Two snapshots under one name would share one recording, so the second would be
                // held to the first one's figures.
                if (snapshots.Any(s => string.Equals(s.Name, m.Groups[1].Value, StringComparison.OrdinalIgnoreCase)))
                    problems.Add(new(number, line, $"The snapshot name '{m.Groups[1].Value}' is already used; give each listing its own name."));
                else snapshots.Add(new(m.Groups[1].Value, m.Groups[2].Value, number));
            }
            else if ((m = ConcurrentLine.Match(line)).Success) concurrents.Add(new(m.Groups[1].Value, m.Groups[2].Value.Trim(), m.Groups[3].Value.ToLowerInvariant(), number));
            else if ((m = SwipeLine.Match(line)).Success) gestures.Add(new("swipe", m.Groups[1].Value.ToLowerInvariant(), m.Groups[2].Value, m.Groups[3].Value.Trim(), m.Groups[4].Value.Trim(), number));
            else if ((m = PinchLine.Match(line)).Success) gestures.Add(new("pinch", m.Groups[1].Value.ToLowerInvariant(), m.Groups[2].Value, m.Groups[3].Value.Trim(), null, number));
            else if ((m = SocketLine.Match(line)).Success && IsJsonObject(m.Groups[2].Value))
                socketRules.Add(new(m.Groups[1].Value, m.Groups[2].Value, m.Groups[3].Value, number));
            else if ((m = SessionLine.Match(line)).Success && int.Parse(m.Groups[2].Value) > 0)
                sessionLimits.Add(new(m.Groups[1].Value.ToLowerInvariant(),
                    int.Parse(m.Groups[2].Value) * (m.Groups[3].Value.ToLowerInvariant() switch { "h" => 3600, "m" => 60, _ => 1 }), number));
            else problems.Add(new(number, line, Keyword.Match(line).Groups[1].Value.ToLowerInvariant() switch
            {
                "landing" => "Write it as: landing <account> /path",
                "access" => "Write it as: access <account> /path allowed|refused, access <account> GET /api/path allowed|refused, or access <account> /path \"Control\" offered|withheld",
                "search" => "Write it as: search /path \"term\" finds \"text on the result\", with exact at the end if only the whole term as typed should match",
                "concurrent" => "Write it as: concurrent /edit-screen \"Field\" refused (or last-wins)",
                "swipe" => "Write it as: swipe left|right|up|down on /path \"what to touch\" shows \"what should come into view\"",
                "pinch" => "Write it as: pinch out|in on /path \"what to pinch\"",
                "session" => "Write it as: session idle 15m, or session absolute 8h (s, m or h, more than zero)",
                "correct" => "Write it as: correct /customers/new \"Name\" press \"Save\" edit \"Edit\" save \"Save\" shows on /customers, /search?q={value}",
                "erase" => "Write it as: erase /customers/new \"Name\" press \"Save\" then \"Delete\" gone from /customers, /report",
                "change" => "Write it as: change \"CR-42\" /quote with \"Amount\" = \"120\" press \"Get quote\" shows \"Monthly £10.00\" [on /quotes]",
                "browsers" => "Write it as: browsers /orders tolerance 8px [reference chromium]",
                "health" => "Write it as: health /healthz",
                "response-time" => "Write it as: response-time GET /api/orders 500ms",
                "request-limit" => "Write it as: request-limit 1MB",
                var k when SiteExpectations.Hint(k).Length > 0 => SiteExpectations.Hint(k),
                "cleanup" => "Write it as: cleanup /orders?q={value} press \"Delete\"",
                "private" => "Write it as: private /signup \"Email\", \"Full name\" press \"Sign up\" then /welcome",
                "explore" => "Write it as: explore /dashboard steps 40 seed 3",
                "past-defect" => "Write it as: past-defect \"amount\" \"-0.01\" because \"a negative amount was accepted in release 3.2\"",
                "lifecycle" => "Write it as: lifecycle /orders/new \"Customer\" press \"Save\" then \"Approve\" shows \"Approved\", \"Ship\" shows \"Shipped\", \"Archive\" shows \"Archived\"",
                "dates" => "Write it as: dates /orders/new \"Customer\" date \"Order date\" press \"Save\" report /reports/orders?from={from}&to={to}",
                "total" => "Write it as: total \"Total\" on /reports/sales equals sum of \"orders[].amount\" in /api/orders",
                "effect" => "Write it as: effect /payments/new \"Reference\" with \"Amount\" = \"10\" press \"Pay\" changes \"Balance\" on /accounts/acc-1 by -10, or ... refused leaves \"Balance\" on /accounts/acc-1 unchanged and nothing on /transactions",
                "import" => "Write it as: import /customers/import \"File\" press \"Import\" columns \"Name\", \"Email\" shows on /customers",
                "follow" => "Write it as: follow /orders/new \"Customer\" with \"Amount\" = \"10\" press \"Save\" shows on /orders, /orders?q={value}, /invoices",
                "keep" => "Write it as: keep a kept order /orders/new \"Customer\" press \"Save\" edit \"Edit\" save \"Save\"",
                "alternative" => "Write it as: alternative \"name of the recorded alternative\" for \"name of the critical flow\"",
                "notify" => "Write it as: notify /screen press \"Approve\" sends to \"buyer@shop.test\" containing \"o-1\", \"approved\" (or sends nothing to \"buyer@shop.test\")",
                "role-change" => "Write it as: role-change <account> on /admin-screen press \"Remove ordering\" then /a-screen-they-lose refused",
                "close-account" => "Write it as: close-account <account> on /settings-screen press \"Close my account\"",
                "affects" => "Write it as: affects /record press \"Cancel order\" then /a-dependent-screen shows \"Void\" and /another shows \"Cancelled\"",
                "delete-parent" => "Write it as: delete-parent /parent-record press \"Delete\" with child /a-record-that-depends-on-it blocked (or cascade)",
                "bulk" => "Write it as: bulk /listing select \"row 1\", \"row 2\" press \"Approve selected\" sets \"Status\" to \"Approved\"",
                "deleted-while-open" => "Write it as: deleted-while-open /edit-screen \"Field\" delete on /record-screen press \"Delete\", with by <account> at the end to delete as another account",
                "snapshot" => "Write it as: snapshot <name> on /listing-path, with a name of letters, digits, dots, dashes or underscores",
                "socket" => "Write it as: socket /path sends {\"type\":\"...\"} only <role>, with the message as one JSON object",
                _ => "Write it as: critical \"Name of the recorded test\""
            }));
        }
        return new(landings, accesses, searches, criticals, problems, concurrents, gestures, sessionLimits, socketRules)
            { Workflows = ParseWorkflows(text), Snapshots = snapshots, DeletedWhileOpen = deletedWhileOpen, Bulks = bulks, DeleteParents = deleteParents, Affects = affects, CloseAccounts = closeAccounts, RoleChanges = roleChanges, Notifies = notifies, Alternatives = alternatives, Follows = follows, Keeps = keeps, Imports = imports, Effects = effects, Dates = dates, Totals = totals, Lifecycles = lifecycles, PastDefects = pastDefects, Explores = explores, Privates = privates, Cleanups = cleanups, DataRequests = dataRequests, Changes = changes, BrowserLayouts = browserLayouts, Healths = healths, ResponseTimes = responseTimes, RequestLimits = requestLimits, Site = site };
    }

    private static bool IsJsonObject(string text)
    {
        try { return System.Text.Json.JsonDocument.Parse(text).RootElement.ValueKind == System.Text.Json.JsonValueKind.Object; }
        catch (System.Text.Json.JsonException) { return false; }
    }

    public sealed record Design(IReadOnlyList<DesignedTest> Tests, IReadOnlyList<DesignedGap> Gaps, IReadOnlyList<string> CriticalTests)
    {
        /// <summary>E2E-003: recorded alternative paths, each with the critical flow it belongs to.</summary>
        public IReadOnlyList<Alternative> AlternativeTests { get; init; } = Array.Empty<Alternative>();
    }

    /// <param name="accounts">Additional accounts that can be signed in as, by label or username.</param>
    /// <param name="primaryUsername">The primary account's username, which may be written instead of "primary".</param>
    public static Design Plan(Statements statements, string baseUrl, bool hasSignIn, IReadOnlySet<string> accounts, string? primaryUsername)
    {
        var tests = new List<DesignedTest>();
        var gaps = new List<DesignedGap>();
        var root = baseUrl.TrimEnd('/');

        foreach (var problem in statements.Problems)
            gaps.Add(Gap(TestCategory.Functional, $"line {problem.Line}: {problem.Text}", $"This line could not be read. {problem.Reason}", "Correct the line in the business-rules file.", CoverageGapStatus.NotCovered));

        // Null for the primary account, the configured name for another, or a reason it cannot run.
        (bool Ok, string? RunAs, string? Why) Resolve(string account, int line)
        {
            if (account.Equals(Primary, StringComparison.OrdinalIgnoreCase)
                || (primaryUsername is { Length: > 0 } && account.Equals(primaryUsername, StringComparison.OrdinalIgnoreCase)))
                return (true, null, null);
            var match = accounts.FirstOrDefault(a => a.Equals(account, StringComparison.OrdinalIgnoreCase));
            return match is not null ? (true, match, null)
                : (false, null, $"line {line} names the account \"{account}\", which is not configured on this application"
                    + (accounts.Count > 0 ? $" (configured: {string.Join(", ", accounts.Order())}, and \"primary\")" : " (only \"primary\" is)"));
        }
        static string? Unaddressable(string path) => Regex.IsMatch(path, @"\{[^}]*\}|/:[A-Za-z]")
            ? "a screen to open needs a real address; a {placeholder} names no record to open" : null;

        // ---- Where each account lands -----------------------------------------------------
        foreach (var landing in statements.Landings)
        {
            if (!hasSignIn) { gaps.Add(Gap(TestCategory.Smoke, $"line {landing.Line}: landing for {landing.Account}", "This application has no sign-in configured, so no account lands anywhere.", "Configure the sign-in, or remove the line.", CoverageGapStatus.NotCovered)); continue; }
            var who = Resolve(landing.Account, landing.Line);
            if (!who.Ok) { gaps.Add(Gap(TestCategory.Smoke, $"landing for {landing.Account}", who.Why!, "Add the account to the application's accounts, or correct the name.", CoverageGapStatus.NotCovered)); continue; }
            tests.Add(Test($"owner:landing:{Key(landing.Account)}", TestCategory.Smoke, "owner-landing",
                $"Signing in as {landing.Account} lands on {landing.Path}",
                $"The owner stated that {landing.Account} lands on {landing.Path} after signing in.",
                $"After signing in, the page is {landing.Path}.", TestPriority.High, who.RunAs,
                new[] { new DesignedStep(BrowserActionType.AssertAccess, $"Confirm the account landed on {landing.Path}", Value: Json(new { expect = "lands", path = landing.Path })) },
                new[] { "owner-stated", "smoke" }));
        }

        // ---- Who may open which screen, and use which control -------------------------------
        foreach (var access in statements.Accesses)
        {
            var target = access.Method is null ? access.Path : $"{access.Method} {access.Path}";
            var label = access.Control is null ? $"{target} {access.Verdict} for {access.Account}" : $"\"{access.Control}\" on {access.Path} {access.Verdict} for {access.Account}";
            var who = Resolve(access.Account, access.Line);
            if (!who.Ok) { gaps.Add(Gap(TestCategory.Security, label, who.Why!, "Add the account to the application's accounts, or correct the name.", CoverageGapStatus.NotCovered)); continue; }
            if (Unaddressable(access.Path) is { } why) { gaps.Add(Gap(TestCategory.Security, label, $"line {access.Line}: {why}.", "Write the address of one record, such as /accounts/acc-1001.", CoverageGapStatus.NotCovered)); continue; }
            var negative = access.Verdict is "refused" or "withheld";
            if (negative)
            {
                var positive = access.Control is null ? "allowed" : "offered";
                var paired = statements.Accesses.Any(a => a.Verdict == positive && !a.Account.Equals(access.Account, StringComparison.OrdinalIgnoreCase)
                    && a.Path.Equals(access.Path, StringComparison.OrdinalIgnoreCase)
                    && string.Equals(a.Control, access.Control, StringComparison.OrdinalIgnoreCase)
                    && string.Equals(a.Method, access.Method, StringComparison.OrdinalIgnoreCase)
                    && Resolve(a.Account, a.Line).Ok);
                if (!paired)
                {
                    gaps.Add(Gap(TestCategory.Security, label,
                        $"line {access.Line} is not paired: no other configured account is stated to be {positive} the same {(access.Method is not null ? "endpoint" : access.Control is null ? "screen" : "control")}. A refusal on its own also passes on {(access.Method is not null ? "an endpoint" : "a screen")} that does not exist, so it would prove nothing.",
                        $"Add: access <an account that may> {target}{(access.Control is null ? "" : $" \"{access.Control}\"")} {positive}", CoverageGapStatus.NotCovered));
                    continue;
                }
            }
            if (access.Method is not null)
            {
                var said = access.Verdict == "allowed" ? $"{target} answers {access.Account} with a success." : $"{target} is refused to {access.Account}: 401, 403, 404 or a move to the sign-in page.";
                tests.Add(Test($"owner:access:{Key(access.Account)}:{access.Method.ToLowerInvariant()}:{access.Path.ToLowerInvariant()}:{access.Verdict}",
                    TestCategory.Security, "owner-access", char.ToUpperInvariant(label[0]) + label[1..],
                    $"The owner stated, on line {access.Line}, that {said[..^1]}", said,
                    negative ? TestPriority.Critical : TestPriority.High, who.RunAs,
                    new[] { new DesignedStep(BrowserActionType.AssertAccess, $"Call {target} with {access.Account}'s own session",
                        Value: Json(new { expect = access.Verdict, path = access.Path, method = access.Method })) },
                    new[] { "owner-stated", "role-matrix", "api" }));
                continue;
            }
            var expected = access.Verdict switch
            {
                "allowed" => $"{access.Path} opens for {access.Account}.",
                "refused" => $"{access.Path} is refused to {access.Account}: an error status, a move to the sign-in page, or a refusal on the page.",
                "offered" => $"\"{access.Control}\" is shown to {access.Account} on {access.Path} and can be used.",
                _ => $"\"{access.Control}\" is not offered to {access.Account} on {access.Path}: absent, hidden or disabled."
            };
            tests.Add(Test($"owner:access:{Key(access.Account)}:{access.Path.ToLowerInvariant()}:{Key(access.Control ?? "")}:{access.Verdict}",
                TestCategory.Security, "owner-access", label.Length > 0 ? char.ToUpperInvariant(label[0]) + label[1..] : label,
                $"The owner stated, on line {access.Line}, that {expected[..^1]}", expected,
                negative ? TestPriority.Critical : TestPriority.High, who.RunAs,
                new[]
                {
                    new DesignedStep(BrowserActionType.Navigate, $"Open {access.Path}", Url: root + access.Path),
                    new DesignedStep(BrowserActionType.AssertAccess, $"Confirm {expected[..^1]}",
                        Value: Json(new { expect = access.Verdict, path = access.Path, control = access.Control }))
                },
                new[] { "owner-stated", "role-matrix" }));
        }

        // ---- A search on known data -------------------------------------------------------
        foreach (var search in statements.Searches)
        {
            if (Unaddressable(search.Path) is { } why) { gaps.Add(Gap(TestCategory.Functional, $"search on {search.Path}", $"line {search.Line}: {why}.", "Write the address of the screen with the search box.", CoverageGapStatus.NotCovered)); continue; }
            tests.Add(Test($"owner:search:{search.Path.ToLowerInvariant()}:{Key(search.Term)}", TestCategory.Smoke, "owner-search",
                $"Searching {search.Path} for \"{search.Term}\" finds \"{search.Finds}\"",
                $"The owner stated, on line {search.Line}, that this search finds a known record.",
                $"\"{search.Finds}\" is shown after searching for \"{search.Term}\", and not after searching for something that cannot exist.",
                TestPriority.High, null,
                new[]
                {
                    new DesignedStep(BrowserActionType.Navigate, $"Open {search.Path}", Url: root + search.Path),
                    new DesignedStep(BrowserActionType.AssertSearchFinds, $"Search for \"{search.Term}\" and look for \"{search.Finds}\"",
                        Value: Json(new { term = search.Term, finds = search.Finds, exact = search.Exact ? true : (bool?)null }))
                },
                new[] { "owner-stated", "smoke" }));
        }

        // ---- A save made after someone else deleted the record (NEG-027) ---------------------
        foreach (var d in statements.DeletedWhileOpen)
        {
            var label = $"a save on {d.EditPath} after the record is deleted";
            if ((Unaddressable(d.EditPath) ?? Unaddressable(d.DeletePath)) is { } why) { gaps.Add(Gap(TestCategory.Negative, label, $"line {d.Line}: {why}.", "Write the addresses of one record that is safe to delete.", CoverageGapStatus.NotCovered)); continue; }
            if (d.By is not null)
            {
                var by = Resolve(d.By, d.Line);
                if (!by.Ok) { gaps.Add(Gap(TestCategory.Negative, label, by.Why!, "Add the account to the application's accounts, or correct the name.", CoverageGapStatus.NotCovered)); continue; }
                if (!hasSignIn) { gaps.Add(Gap(TestCategory.Negative, label, $"line {d.Line}: the record is deleted by {d.By}, and this application has no sign-in form to sign in as them through.", "Configure a form sign-in for the application.", CoverageGapStatus.NotCovered)); continue; }
            }
            tests.Add(Test($"owner:deleted-while-open:{d.EditPath.ToLowerInvariant()}", TestCategory.Negative, "owner-deleted-while-open",
                $"Saving {d.EditPath} after the record is deleted{(d.By is null ? " in another tab" : $" by {d.By}")} is handled",
                $"The owner stated, on line {d.Line}, a record safe to delete, so a save made from a screen opened before it was deleted can be tried.",
                "The save does not crash, does not bring the deleted record back, and tells the person the record no longer exists.",
                TestPriority.Medium, null,
                new[]
                {
                    new DesignedStep(BrowserActionType.Navigate, $"Open {d.EditPath}", Url: root + d.EditPath),
                    new DesignedStep(BrowserActionType.AssertSaveAfterDelete, $"Delete the record on {d.DeletePath}, then save \"{d.Field}\" here",
                        Value: Json(new { field = d.Field, deleteOn = root + d.DeletePath, press = d.Press, by = d.By }))
                },
                new[] { "owner-stated", "writes", "destructive", "negative" }));
        }

        // ---- A created record found everywhere it should be (FUN-030, INT-001) -------------
        object CreationJson(Creation c) => new { create = root + c.Path, field = c.Field, with = c.With.Select(w => new { field = w.Field, value = w.Value }), press = c.Press };
        foreach (var fl in statements.Follows)
        {
            var label = $"a record created on {fl.Create.Path}, on every screen that should show it";
            if (new[] { fl.Create.Path }.Concat(fl.Shows.Select(x => x.Replace("{value}", "v"))).Select(Unaddressable).FirstOrDefault(w => w is not null) is { } why) { gaps.Add(Gap(TestCategory.DataIntegrity, label, $"line {fl.Line}: {why}.", "Write real addresses; use {value} for the marker.", CoverageGapStatus.NotCovered)); continue; }
            tests.Add(Test($"owner:follow:{fl.Create.Path.ToLowerInvariant()}:{Key(fl.Create.Field)}", TestCategory.DataIntegrity, "owner-follow",
                $"A record created on {fl.Create.Path} shows on {string.Join(", ", fl.Shows)}",
                $"The owner stated, on line {fl.Line}, where a record created on {fl.Create.Path} must appear.",
                $"The record's own page and {string.Join(", ", fl.Shows)} show the marker typed into {fl.Create.Field}.",
                TestPriority.High, null,
                new[] { new DesignedStep(BrowserActionType.AssertCreatedRecordFollows, $"Create a record on {fl.Create.Path} and look for it on each screen",
                    Value: Json(new { create = root + fl.Create.Path, field = fl.Create.Field, with = fl.Create.With.Select(w => new { field = w.Field, value = w.Value }), press = fl.Create.Press, shows = fl.Shows.Select(x => root + x) })) },
                new[] { "owner-stated", "writes", "destructive", "integration" }));
        }
        if (statements.Follows.Count == 0)
            gaps.Add(Gap(TestCategory.DataIntegrity, "where a created record must appear: lists, search, reports and other modules",
                "Needs review: no line says where a newly created record must show, so a record is read back on its own page only, not looked for in the list, the search, reports or the next module.",
                "Add: follow /orders/new \"Customer\" press \"Save\" shows on /orders, /orders?q={value}, /invoices", CoverageGapStatus.NotCovered));

        // ---- Personal data must not leave for collection (CMP-009) ---------------------------
        foreach (var pv in statements.Privates)
        {
            var label = $"personal data typed on {pv.Path}, in what the browser sends elsewhere";
            if (new[] { pv.Path, pv.Then ?? "/" }.Select(Unaddressable).FirstOrDefault(w => w is not null) is { } why) { gaps.Add(Gap(TestCategory.Security, label, $"line {pv.Line}: {why}.", "Write real addresses.", CoverageGapStatus.NotCovered)); continue; }
            tests.Add(Test($"owner:private:{pv.Path.ToLowerInvariant()}", TestCategory.Security, "owner-private",
                $"Personal data typed on {pv.Path} ({string.Join(", ", pv.Fields)}) is not sent to analytics or error reports",
                $"The owner stated, on line {pv.Line}, which fields on {pv.Path} carry personal data.",
                "No request to another host, and none to this application's collection addresses, carries what was typed, in its address or its body.",
                TestPriority.High, null,
                new[] { new DesignedStep(BrowserActionType.AssertNoPersonalDataLeaks, $"Type synthetic personal data on {pv.Path} and read every request that leaves",
                    Value: Json(new { screen = root + pv.Path, fields = pv.Fields, press = pv.Press, then = pv.Then is null ? null : root + pv.Then })) },
                new[] { "owner-stated", "writes", "destructive", "privacy" }));
        }
        gaps.Add(Gap(TestCategory.Security, "personal data in server logs",
            statements.Privates.Count == 0
                ? "Needs review: no line names a form that carries personal data, so nothing checks what the browser sends to analytics or error reporters; and server logs are never visible from the browser."
                : "Needs review: what the browser sends elsewhere is checked, but server logs are not visible from the browser, so whether they hold personal data is for a person to check.",
            statements.Privates.Count == 0 ? "Add: private /signup \"Email\", \"Full name\" press \"Sign up\"; and check the server logs by hand." : "Check the server logs by hand after a run.",
            statements.Privates.Count == 0 ? CoverageGapStatus.NotCovered : CoverageGapStatus.HumanRequired));

        // ---- Exploratory walks (EXP-002, EXP-003, EXP-006) ------------------------------------
        foreach (var ex in statements.Explores)
        {
            if (Unaddressable(ex.Start) is { } why) { gaps.Add(Gap(TestCategory.Exploratory, $"an exploratory walk from {ex.Start}", $"line {ex.Line}: {why}.", "Write the address the walk starts from.", CoverageGapStatus.NotCovered)); continue; }
            tests.Add(Walk(root, ex.Start, ex.Steps, ex.Seed, ex.Line));
        }

        // ---- Defects found before, by component (EXP-011) -----------------------------------
        // The form designer turns each into a test on every matching field; the plan only says when
        // there is no library at all.
        if (statements.PastDefects.Count == 0)
            gaps.Add(Gap(TestCategory.Validation, "a library of defects found before, by kind of field",
                "Needs review: no past defect is recorded, so the checks by kind of field are the built-in domain ones only, not what broke in this application before.",
                "Add, for each defect fixed: past-defect \"amount\" \"-0.01\" because \"a negative amount was accepted in release 3.2\"", CoverageGapStatus.NotCovered));

        // ---- A record's whole life (E2E-004, TSC-003) ------------------------------------------
        foreach (var lc in statements.Lifecycles)
        {
            var states = string.Join(" → ", new[] { "created" }.Concat(lc.Steps.Select(s => s.Shows)));
            var label = $"the life of a record created on {lc.Create.Path}";
            if (Unaddressable(lc.Create.Path) is { } why) { gaps.Add(Gap(TestCategory.Workflow, label, $"line {lc.Line}: {why}.", "Write the address records are created on.", CoverageGapStatus.NotCovered)); continue; }
            tests.Add(Test($"owner:lifecycle:{lc.Create.Path.ToLowerInvariant()}", TestCategory.Workflow, "owner-lifecycle",
                $"A record created on {lc.Create.Path} goes {states}",
                $"The owner stated, on line {lc.Line}, the life of a record: {states}.",
                "Each move's control is offered, accepted, and followed by the state's word on the record, which it did not show before.",
                TestPriority.High, null,
                new[] { new DesignedStep(BrowserActionType.AssertLifecycle, $"Create a record and move it {states}",
                    Value: Json(new { create = root + lc.Create.Path, field = lc.Create.Field, with = lc.Create.With.Select(w => new { field = w.Field, value = w.Value }), press = lc.Create.Press,
                        steps = lc.Steps.Select(s => new { press = s.Press, shows = s.Shows }) })) },
                new[] { "owner-stated", "writes", "destructive", "lifecycle" }));
        }
        if (statements.Lifecycles.Count == 0)
            gaps.Add(Gap(TestCategory.Workflow, "the whole life of a record: create, change, use, close, archive",
                "Needs review: no line states the life of a record, so later states (an approved order, an archived one) are not reached by creating the data and making each move first.",
                "Add: lifecycle /orders/new \"Customer\" press \"Save\" then \"Approve\" shows \"Approved\", \"Archive\" shows \"Archived\"", CoverageGapStatus.NotCovered));

        // ---- Reports: boundary dates and totals from raw records (DAT-014, DAT-013) ---------
        foreach (var dt in statements.Dates)
        {
            var label = $"a record dated on a boundary in {dt.Report}";
            if (new[] { dt.Create.Path, dt.Report.Replace("{from}", "f").Replace("{to}", "t") }.Select(Unaddressable).FirstOrDefault(w => w is not null) is { } why) { gaps.Add(Gap(TestCategory.DataIntegrity, label, $"line {dt.Line}: {why}.", "Write real addresses; use {from} and {to} for the dates.", CoverageGapStatus.NotCovered)); continue; }
            tests.Add(Test($"owner:dates:{dt.Create.Path.ToLowerInvariant()}:{Key(dt.DateField)}", TestCategory.DataIntegrity, "owner-dates",
                $"A record dated on a month's last day is counted once, in its own day, by {dt.Report.Split('?')[0]}",
                $"The owner stated, on line {dt.Line}, how records are dated and the report that filters them.",
                "The record appears once for its day and for a span, and not for the day before or after, at 00:00 and 23:59 where the field takes a time.",
                TestPriority.High, null,
                new[] { new DesignedStep(BrowserActionType.AssertDateBoundaryCounted, $"Create records dated on a boundary and ask {dt.Report.Split('?')[0]} for each period",
                    Value: Json(new { create = root + dt.Create.Path, field = dt.Create.Field, date = dt.DateField, with = dt.Create.With.Select(w => new { field = w.Field, value = w.Value }), press = dt.Create.Press, report = root + dt.Report })) },
                new[] { "owner-stated", "writes", "destructive", "report" }));
        }
        if (statements.Dates.Count == 0)
            gaps.Add(Gap(TestCategory.DataIntegrity, "report date filters at a period's boundary and across time zones",
                "Needs review: no line names a dated record and a report filtered by date, so a record on a boundary is not checked to be counted once, in its own period.",
                "Add: dates /orders/new \"Customer\" date \"Order date\" press \"Save\" report /reports/orders?from={from}&to={to}", CoverageGapStatus.NotCovered));
        foreach (var t in statements.Totals)
        {
            var source = t.Source.StartsWith('/') ? root + t.Source : t.Source;
            var label = $"{t.Figure} on {t.Screen} from the records at {t.Source}";
            if (new[] { t.Screen, t.Source }.Select(Unaddressable).FirstOrDefault(w => w is not null) is { } why) { gaps.Add(Gap(TestCategory.DataIntegrity, label, $"line {t.Line}: {why}.", "Write real addresses.", CoverageGapStatus.NotCovered)); continue; }
            tests.Add(Test($"owner:total:{t.Screen.ToLowerInvariant()}:{Key(t.Figure)}", TestCategory.DataIntegrity, "owner-total",
                $"{t.Figure} on {t.Screen} equals the records at {t.Source} added up",
                $"The owner stated, on line {t.Line}, where the records behind {t.Figure} are.",
                $"{t.Figure} equals the sum of {t.Field} over the records, read again before a difference counts.",
                TestPriority.High, null,
                new[] { new DesignedStep(BrowserActionType.AssertRawTotal, $"Add up {t.Field} at {t.Source} and compare {t.Figure}",
                    Value: Json(new { screen = root + t.Screen, figure = t.Figure, source, field = t.Field })) },
                new[] { "owner-stated", "report" }));
        }
        if (statements.Totals.Count == 0)
            gaps.Add(Gap(TestCategory.DataIntegrity, "report totals recalculated from the raw records",
                "Needs review: no line names where the records behind a total are, so a total is checked against the rows the page draws, not against the records.",
                "Add: total \"Total\" on /reports/sales equals sum of \"orders[].amount\" in /api/orders", CoverageGapStatus.NotCovered));

        // ---- A journey's effect, and a refusal part-way (E2E-009, E2E-008, DAT-009) ----------
        foreach (var ef in statements.Effects)
        {
            var refused = ef.By is null;
            var label = refused ? $"a refused submission on {ef.Create.Path} leaving {ef.Figure} unchanged" : $"a submission on {ef.Create.Path} changing {ef.Figure} by {ef.By}";
            if (new[] { ef.Create.Path, ef.On }.Concat(ef.NothingOn).Select(Unaddressable).FirstOrDefault(w => w is not null) is { } why) { gaps.Add(Gap(TestCategory.DataIntegrity, label, $"line {ef.Line}: {why}.", "Write real addresses.", CoverageGapStatus.NotCovered)); continue; }
            tests.Add(Test($"owner:effect:{ef.Create.Path.ToLowerInvariant()}:{Key(ef.Figure)}:{(refused ? "refused" : "by")}", TestCategory.DataIntegrity, refused ? "owner-rollback" : "owner-effect",
                refused ? $"A submission on {ef.Create.Path} refused part-way leaves {ef.Figure} on {ef.On} as it was" : $"A submission on {ef.Create.Path} changes {ef.Figure} on {ef.On} by {ef.By}",
                $"The owner stated, on line {ef.Line}, what a submission on {ef.Create.Path} does to {ef.Figure} on {ef.On}.",
                refused ? $"The submission is refused, {ef.Figure} is unchanged, and no part of it shows on {string.Join(", ", new[] { ef.On }.Concat(ef.NothingOn))}." : $"{ef.Figure} moves by exactly {ef.By}, read again from a fresh start before a wrong reading counts.",
                TestPriority.High, null,
                new[] { new DesignedStep(BrowserActionType.AssertJourneyEffect, label,
                    Value: Json(new { create = root + ef.Create.Path, field = ef.Create.Field, with = ef.Create.With.Select(w => new { field = w.Field, value = w.Value }), press = ef.Create.Press,
                        figure = ef.Figure, on = root + ef.On, by = ef.By, refused, nothingOn = ef.NothingOn.Select(x => root + x) })) },
                new[] { "owner-stated", "writes", "destructive", "journey" }));
        }
        if (!statements.Effects.Any(e => e.By is not null))
            gaps.Add(Gap(TestCategory.DataIntegrity, "what a journey does to figures on other screens",
                "Needs review: no line states how a submission moves a figure elsewhere, so a journey is checked by its own screens and messages, not by its result against the rule.",
                "Add: effect /payments/new \"Reference\" with \"Amount\" = \"10\" press \"Pay\" changes \"Balance\" on /accounts/acc-1 by -10", CoverageGapStatus.NotCovered));
        if (!statements.Effects.Any(e => e.By is null))
            gaps.Add(Gap(TestCategory.DataIntegrity, "what a submission refused part-way leaves behind",
                "Needs review: no line names a value a later step refuses, so whether a failure part-way leaves the earlier steps consistent is not forced.",
                "Add: effect /payments/new \"Reference\" with \"Payee\" = \"nobody\" press \"Pay\" refused leaves \"Balance\" on /accounts/acc-1 unchanged and nothing on /transactions", CoverageGapStatus.NotCovered));

        // ---- Import files (FUN-068, INT-020) -------------------------------------------------
        foreach (var im in statements.Imports)
        {
            var label = $"the import on {im.Path}";
            if (new[] { im.Path, im.Shows }.Select(Unaddressable).FirstOrDefault(w => w is not null) is { } why) { gaps.Add(Gap(TestCategory.DataIntegrity, label, $"line {im.Line}: {why}.", "Write real addresses.", CoverageGapStatus.NotCovered)); continue; }
            tests.Add(Test($"owner:import:{im.Path.ToLowerInvariant()}", TestCategory.DataIntegrity, "owner-import",
                $"The import on {im.Path} handles valid, bad, duplicate, empty and malformed files",
                $"The owner stated, on line {im.Line}, the import screen and its columns ({string.Join(", ", im.Columns)}).",
                $"Valid rows show on {im.Shows} once; a bad row is named by its number and not imported; an empty or malformed file causes no crash and the malformed one is reported.",
                TestPriority.High, null,
                new[] { new DesignedStep(BrowserActionType.AssertImportHandlesFiles, $"Import files built from the columns on {im.Path}",
                    Value: Json(new { screen = root + im.Path, field = im.Field, press = im.Press, columns = im.Columns, shows = root + im.Shows,
                        bad = im.Bad is { } b ? new { column = b.Column, value = b.Value } : null })) },
                new[] { "owner-stated", "writes", "destructive", "import" }));
        }
        if (statements.Imports.Count > 0)
            gaps.Add(Gap(TestCategory.DataIntegrity, "a file that arrives after its cut-off",
                "Needs review: imports are tested with valid, bad, duplicate, empty and malformed files, but what should happen to a file that arrives late depends on a schedule no line states.",
                "Check by hand, against the import schedule.", CoverageGapStatus.HumanRequired));
        else
            gaps.Add(Gap(TestCategory.DataIntegrity, "importing files: valid, with bad rows, duplicate, empty, malformed and late",
                "Needs review: no line names an import screen, so no file is imported.",
                "Add: import /customers/import \"File\" press \"Import\" columns \"Name\", \"Email\" shows on /customers", CoverageGapStatus.NotCovered));

        // ---- A record kept across runs and builds (REG-014, DEP-002) -----------------------
        foreach (var k in statements.Keeps)
        {
            var label = $"the kept record \"{k.Name}\" after an upgrade";
            if (Unaddressable(k.Create.Path) is { } why) { gaps.Add(Gap(TestCategory.Regression, label, $"line {k.Line}: {why}.", "Write the address of the screen records are created on.", CoverageGapStatus.NotCovered)); continue; }
            tests.Add(Test($"owner:keep:{Key(k.Name)}", TestCategory.Regression, "owner-keep",
                $"The record \"{k.Name}\" made on an earlier build still opens{(k.Edit is null ? "" : " and takes an edit")}",
                $"The owner stated, on line {k.Line}, a record to create once and reopen on every later run.",
                $"The record created on {k.Create.Path} in an earlier run still shows its {k.Create.Field}{(k.Edit is null ? "" : ", and an edit is saved and shown")}.",
                TestPriority.High, null,
                new[] { new DesignedStep(BrowserActionType.AssertRecordKept, $"Open the kept record \"{k.Name}\"",
                    Value: Json(new { name = k.Name, create = root + k.Create.Path, field = k.Create.Field, with = k.Create.With.Select(w => new { field = w.Field, value = w.Value }), press = k.Create.Press,
                        edit = k.Edit is null ? null : new { press = k.Edit, save = k.Save } })) },
                new[] { "owner-stated", "writes", "destructive", "upgrade" }));
        }
        if (statements.Keeps.Count == 0)
            gaps.Add(Gap(TestCategory.Regression, "records made on an earlier build, after an upgrade",
                "Needs review: no record is kept from one run to the next, so whether records made before an upgrade still open and take an edit is not checked.",
                "Add: keep a kept order /orders/new \"Customer\" press \"Save\" edit \"Edit\" save \"Save\"", CoverageGapStatus.NotCovered));

        // ---- An email an action sends (FUN-071) -----------------------------------------
        foreach (var n in statements.Notifies)
        {
            var label = $"the email \"{n.Press}\" on {n.Path} sends to {n.To}";
            if (Unaddressable(n.Path) is { } why) { gaps.Add(Gap(TestCategory.Functional, label, $"line {n.Line}: {why}.", "Write the address of one record the action is safe to take on.", CoverageGapStatus.NotCovered)); continue; }
            tests.Add(Test($"owner:notify:{n.Path.ToLowerInvariant()}:{Key(n.Press)}:{n.To.ToLowerInvariant()}{(n.Nothing ? ":nothing" : "")}", TestCategory.Functional, "owner-notify",
                n.Nothing ? $"\"{n.Press}\" on {n.Path} emails nothing to {n.To}" : $"\"{n.Press}\" on {n.Path} emails {n.To} once",
                n.Nothing ? $"The owner stated, on line {n.Line}, that this action sends nothing to {n.To}, for example because the account opted out of that notification. Pair it with a line for a type still sent, so a mailbox that receives nothing at all cannot pass it."
                    : $"The owner stated, on line {n.Line}, the email this action sends and what it must say.",
                n.Nothing ? $"No new email reaches {n.To} within 15 seconds of the press." : $"One new email reaches {n.To} and mentions {string.Join(", ", n.Contains.Select(w => $"\"{w}\""))}.",
                TestPriority.High, null,
                new[]
                {
                    new DesignedStep(BrowserActionType.Navigate, $"Open {n.Path}", Url: root + n.Path),
                    new DesignedStep(BrowserActionType.AssertNotification, $"Press \"{n.Press}\" and read the test mailbox for {n.To}",
                        Value: n.Nothing ? Json(new { press = n.Press, to = n.To, contains = n.Contains, nothing = true }) : Json(new { press = n.Press, to = n.To, contains = n.Contains }))
                },
                new[] { "owner-stated", "writes", "destructive", "notification" }));
        }
        if (statements.Notifies.Count == 0)
            gaps.Add(Gap(TestCategory.Functional, "the emails and notifications actions send",
                "Needs review: no notification is stated, so whether actions send the right email, once, to the right person is not checked. SMS, push and in-app messages are not read by the product.",
                "Add: notify /a-screen press \"Approve\" sends to \"someone@example.test\" containing \"words\", with the application's email pointed at a test mailbox (QANXT_INBOX_URL)", CoverageGapStatus.NotCovered));

        // ---- A right taken away while signed in (FUN-061) ----------------------------------
        foreach (var rc in statements.RoleChanges)
        {
            var label = $"taking \"{rc.Press}\" from {rc.Account} while signed in";
            if (new[] { rc.Admin, rc.Refused }.Select(Unaddressable).FirstOrDefault(w => w is not null) is { } why) { gaps.Add(Gap(TestCategory.Security, label, $"line {rc.Line}: {why}.", "Write the addresses of the administrator's screen and of the screen the account loses.", CoverageGapStatus.NotCovered)); continue; }
            var who = Resolve(rc.Account, rc.Line);
            if (!who.Ok) { gaps.Add(Gap(TestCategory.Security, label, who.Why!, "Add the account to the application's accounts, or correct the name.", CoverageGapStatus.NotCovered)); continue; }
            if (who.RunAs is null) { gaps.Add(Gap(TestCategory.Security, label, $"line {rc.Line}: {rc.Account} is the primary account, which makes the change; name the account whose role it changes.", "Name a configured account that is safe to change.", CoverageGapStatus.NotCovered)); continue; }
            if (!hasSignIn) { gaps.Add(Gap(TestCategory.Security, label, $"line {rc.Line}: this application has no sign-in form, so {rc.Account} cannot be signed in beside the administrator.", "Configure a form sign-in for the application.", CoverageGapStatus.NotCovered)); continue; }
            tests.Add(Test($"owner:role-change:{Key(rc.Account)}:{Key(rc.Press)}", TestCategory.Security, "owner-role-change",
                $"{rc.Account} loses {rc.Refused} at once when \"{rc.Press}\" is pressed on {rc.Admin}",
                $"The owner stated, on line {rc.Line}, a right the administrator can take away and the screen it opens.",
                $"{rc.Account}'s open session opens {rc.Refused} before, and is refused it after \"{rc.Press}\", without signing in again.",
                TestPriority.High, null,
                new[]
                {
                    new DesignedStep(BrowserActionType.Navigate, "Open the application", Url: root),
                    new DesignedStep(BrowserActionType.AssertRoleChangeApplies, $"Press \"{rc.Press}\" on {rc.Admin} and read {rc.Refused} as {rc.Account}",
                        Value: Json(new { account = rc.Account, admin = root + rc.Admin, press = rc.Press, refused = root + rc.Refused }))
                },
                new[] { "owner-stated", "writes", "destructive", "account", "roles" }));
        }

        // ---- An account closed by its owner (FUN-059) -------------------------------------
        foreach (var c in statements.CloseAccounts)
        {
            var label = $"closing the account {c.Account}";
            if (Unaddressable(c.Path) is { } why) { gaps.Add(Gap(TestCategory.Security, label, $"line {c.Line}: {why}.", "Write the address of the screen the account is closed from.", CoverageGapStatus.NotCovered)); continue; }
            var who = Resolve(c.Account, c.Line);
            if (!who.Ok) { gaps.Add(Gap(TestCategory.Security, label, who.Why!, "Add the account to the application's accounts, or correct the name.", CoverageGapStatus.NotCovered)); continue; }
            if (who.RunAs is null) { gaps.Add(Gap(TestCategory.Security, label, $"line {c.Line}: {c.Account} is the primary account, which every test signs in as.", "Name a configured account that is safe to close.", CoverageGapStatus.NotCovered)); continue; }
            if (!hasSignIn) { gaps.Add(Gap(TestCategory.Security, label, $"line {c.Line}: this application has no sign-in form, so whether {c.Account} can still sign in cannot be tried.", "Configure a form sign-in for the application.", CoverageGapStatus.NotCovered)); continue; }
            tests.Add(Test($"owner:close-account:{Key(c.Account)}", TestCategory.Security, "owner-close-account",
                $"{c.Account} closing their account on {c.Path} stops it working",
                $"The owner stated, on line {c.Line}, an account that is safe to close and where it is closed from.",
                $"{c.Account} signs in before; after \"{c.Press}\", a new sign-in is refused and the session it closed from no longer opens the application.",
                TestPriority.High, null,
                new[]
                {
                    new DesignedStep(BrowserActionType.Navigate, "Open the application", Url: root),
                    new DesignedStep(BrowserActionType.AssertAccountCloses, $"Close {c.Account}'s account on {c.Path} and try signing in as them",
                        Value: Json(new { account = c.Account, screen = root + c.Path, press = c.Press }))
                },
                new[] { "owner-stated", "writes", "destructive", "account" }));
            // The sign-in half is measured; what becomes of the account's records is policy.
            gaps.Add(Gap(TestCategory.Security, $"what happens to {c.Account}'s data once the account is closed",
                $"Needs review: line {c.Line} closes the account, and whether its records are kept, anonymised or removed, and for how long, is the owner's data policy, which a test cannot read.",
                "Check the closed account's records against the data policy by hand.", CoverageGapStatus.NotCovered));
        }

        // ---- A change reaching the screens that depend on the record (INT-002) ---------------
        foreach (var a in statements.Affects)
        {
            var label = $"\"{a.Press}\" on {a.Path} reaching the screens that depend on it";
            if (new[] { a.Path }.Concat(a.Then.Select(t => t.Screen)).Select(Unaddressable).FirstOrDefault(w => w is not null) is { } why) { gaps.Add(Gap(TestCategory.DataIntegrity, label, $"line {a.Line}: {why}.", "Write the addresses of one record that is safe to change and of the screens that show it.", CoverageGapStatus.NotCovered)); continue; }
            tests.Add(Test($"owner:affects:{a.Path.ToLowerInvariant()}:{Key(a.Press)}", TestCategory.DataIntegrity, "owner-affects",
                $"\"{a.Press}\" on {a.Path} reaches {string.Join(" and ", a.Then.Select(t => t.Screen))}",
                $"The owner stated, on line {a.Line}, which screens depend on this record and what each shows once it is changed.",
                string.Join("; ", a.Then.Select(t => $"{t.Screen} shows \"{t.Shows}\"")) + $" after \"{a.Press}\", and did not before.",
                TestPriority.High, null,
                new[]
                {
                    new DesignedStep(BrowserActionType.Navigate, $"Open {a.Path}", Url: root + a.Path),
                    new DesignedStep(BrowserActionType.AssertDependentsFollow, $"Press \"{a.Press}\" and read each dependent screen",
                        Value: Json(new { press = a.Press, then = a.Then.Select(t => new { screen = root + t.Screen, shows = t.Shows }) }))
                },
                new[] { "owner-stated", "writes", "destructive", "integration" }));
        }

        // ---- Deleting a record others depend on (FUN-034) ----------------------------------
        foreach (var d in statements.DeleteParents)
        {
            var label = $"deleting {d.Path}, which {d.Child} depends on";
            if ((Unaddressable(d.Path) ?? Unaddressable(d.Child)) is { } why) { gaps.Add(Gap(TestCategory.DataIntegrity, label, $"line {d.Line}: {why}.", "Write the addresses of a parent and a child that are safe to delete.", CoverageGapStatus.NotCovered)); continue; }
            tests.Add(Test($"owner:delete-parent:{d.Path.ToLowerInvariant()}", TestCategory.DataIntegrity, "owner-delete-parent",
                d.Expect == "blocked" ? $"Deleting {d.Path} is refused while {d.Child} depends on it" : $"Deleting {d.Path} also deletes {d.Child}",
                $"The owner stated, on line {d.Line}, that deleting a record with dependents is {(d.Expect == "blocked" ? "refused" : "carried through to them")}.",
                d.Expect == "blocked"
                    ? $"{d.Path} and {d.Child} both still open after \"{d.Press}\" is pressed, and the application says why."
                    : $"Neither {d.Path} nor {d.Child} opens after \"{d.Press}\" is pressed: no record is left pointing at one that is gone.",
                TestPriority.High, null,
                new[]
                {
                    new DesignedStep(BrowserActionType.Navigate, $"Open {d.Path}", Url: root + d.Path),
                    new DesignedStep(BrowserActionType.AssertParentDelete, $"Press \"{d.Press}\" and check {d.Child}",
                        Value: Json(new { press = d.Press, child = root + d.Child, expect = d.Expect }))
                },
                new[] { "owner-stated", "writes", "destructive", "data-integrity" }));
        }

        // ---- A bulk action on the named rows and no others (FUN-038) -------------------------
        foreach (var b in statements.Bulks)
        {
            if (Unaddressable(b.Path) is { } why) { gaps.Add(Gap(TestCategory.Functional, $"\"{b.Press}\" on {b.Path}", $"line {b.Line}: {why}.", "Write the address of the listing screen.", CoverageGapStatus.NotCovered)); continue; }
            tests.Add(Test($"owner:bulk:{b.Path.ToLowerInvariant()}:{Key(b.Press)}", TestCategory.Functional, "owner-bulk",
                $"\"{b.Press}\" on {b.Path} changes the {b.Select.Count} selected rows and no others",
                $"The owner stated, on line {b.Line}, rows that are safe to change in bulk and what the action sets.",
                $"Each selected row's {b.Column} reads \"{b.To}\" afterwards, or the application says which rows failed; no row that was not selected changes.",
                TestPriority.Medium, null,
                new[]
                {
                    new DesignedStep(BrowserActionType.Navigate, $"Open {b.Path}", Url: root + b.Path),
                    new DesignedStep(BrowserActionType.AssertBulkAction, $"Select {string.Join(", ", b.Select.Select(r => $"\"{r}\""))} and press \"{b.Press}\"",
                        Value: Json(new { select = b.Select, press = b.Press, column = b.Column, to = b.To }))
                },
                new[] { "owner-stated", "writes", "destructive", "bulk" }));
        }

        // ---- Figures recorded once and held to (DAT-011) ------------------------------------
        foreach (var snap in statements.Snapshots)
        {
            if (Unaddressable(snap.Path) is { } why) { gaps.Add(Gap(TestCategory.DataIntegrity, $"the {snap.Name} snapshot", $"line {snap.Line}: {why}.", "Write the address of the listing screen.", CoverageGapStatus.NotCovered)); continue; }
            tests.Add(Test($"owner:snapshot:{Key(snap.Name)}", TestCategory.DataIntegrity, "owner-snapshot",
                $"{snap.Path} keeps the figures recorded as '{snap.Name}'",
                $"The owner stated, on line {snap.Line}, that this listing's figures are recorded and held to, so a migration or upgrade that loses or changes data is caught.",
                "The first run records the row count, each figures column's total and a few sample records. Every later run lists the same number of rows, the same totals, and each sample record still opens with the same heading.",
                TestPriority.High, null,
                new[]
                {
                    new DesignedStep(BrowserActionType.Navigate, $"Open {snap.Path}", Url: root + snap.Path),
                    new DesignedStep(BrowserActionType.AssertRecordedFigures, $"Compare the listing with the figures recorded as '{snap.Name}'", Value: snap.Name)
                },
                new[] { "owner-stated", "data-integrity", "migration" }));
        }

        // ---- The same record saved from two tabs --------------------------------------------
        foreach (var c in statements.Concurrents)
        {
            if (Unaddressable(c.Path) is { } why) { gaps.Add(Gap(TestCategory.DataIntegrity, $"two saves on {c.Path}", $"line {c.Line}: {why}.", "Write the address of one record's edit screen.", CoverageGapStatus.NotCovered)); continue; }
            var policy = c.Verdict == "refused"
                ? "the later save is refused, and the person who made it is told; the first save is kept"
                : "the later save replaces the earlier one";
            tests.Add(Test($"owner:concurrent:{c.Path.ToLowerInvariant()}:{Key(c.Field)}", TestCategory.DataIntegrity, "owner-concurrent",
                $"\"{c.Field}\" on {c.Path} saved from two tabs: {(c.Verdict == "refused" ? "the stale save is refused" : "the last save wins")}",
                $"The owner stated, on line {c.Line}, what happens when the record is saved from a screen opened before someone else's save.",
                $"Saved from two tabs opened together, {policy}.",
                TestPriority.High, null,
                new[]
                {
                    new DesignedStep(BrowserActionType.Navigate, $"Open {c.Path}", Url: root + c.Path),
                    new DesignedStep(BrowserActionType.AssertConcurrentEdit, $"Save \"{c.Field}\" from this tab, then from a second tab opened before that save",
                        Value: Json(new { path = c.Path, field = c.Field, expect = c.Verdict }))
                },
                new[] { "owner-stated", "writes", "concurrency" }));
        }

        // ---- Workflows: every allowed move taken, every other move refused ------------------
        foreach (var wf in statements.Workflows)
        {
            var label = $"the {wf.Id} workflow";
            if (wf.Problem is not null) { gaps.Add(Gap(TestCategory.Workflow, label, $"line {wf.Line}: {wf.Problem}.", "Complete the workflow block in the business-rules file.", CoverageGapStatus.NotCovered)); continue; }
            if (Unaddressable(wf.Record) is { } why) { gaps.Add(Gap(TestCategory.Workflow, label, $"line {wf.Line}: {why}.", "Write the address of one record that is safe to change, such as /orders/ord-1.", CoverageGapStatus.NotCovered)); continue; }
            var who = wf.Account is null ? (Ok: true, RunAs: (string?)null, Why: (string?)null) : Resolve(wf.Account, wf.Line);
            if (!who.Ok) { gaps.Add(Gap(TestCategory.Workflow, label, who.Why!, "Add the account to the application's accounts, or correct the name.", CoverageGapStatus.NotCovered)); continue; }
            // E2E-002: every account a move is made by has to be one the worker can sign in as.
            var unknownActor = wf.Actors.Select(a => Resolve(a, wf.Line)).FirstOrDefault(r => !r.Ok);
            if (unknownActor.Why is not null) { gaps.Add(Gap(TestCategory.Workflow, label, unknownActor.Why, "Add the account to the application's accounts, or correct the name on the move.", CoverageGapStatus.NotCovered)); continue; }
            if (wf.Actors.Count > 0 && !hasSignIn) { gaps.Add(Gap(TestCategory.Workflow, label, $"line {wf.Line}: its moves are made by other accounts, and this application has no sign-in form to sign in as them through.", "Configure a form sign-in for the application.", CoverageGapStatus.NotCovered)); continue; }
            tests.Add(Test($"owner:workflow:{Key(wf.Id)}", TestCategory.Workflow, "owner-workflow",
                $"The {wf.Id} workflow allows only the moves it states, on {wf.Record}",
                $"The owner stated, from line {wf.Line}, which moves a record may make from each state, and what each state refuses.",
                "Every allowed move is accepted and lands on the state it names; every move the workflow does not allow from a state leaves the record as it was; every stated refusal is refused.",
                TestPriority.High, who.RunAs,
                new[]
                {
                    new DesignedStep(BrowserActionType.Navigate, $"Open {wf.Record}", Url: root + wf.Record),
                    new DesignedStep(BrowserActionType.AssertWorkflow, $"Walk the {wf.Id} workflow on {wf.Record}", Value: wf.Text)
                },
                new[] { "owner-stated", "writes", "workflow" }));
        }

        // ---- Touch gestures ---------------------------------------------------------------
        foreach (var g in statements.Gestures)
        {
            if (Unaddressable(g.Path) is { } why) { gaps.Add(Gap(TestCategory.Responsive, $"{g.Kind} on {g.Path}", $"line {g.Line}: {why}.", "Write the address of the screen.", CoverageGapStatus.NotCovered)); continue; }
            var outcome = g.Kind == "swipe" ? $"\"{g.Shows}\" comes into view" : $"\"{g.Target}\" {(g.Direction == "out" ? "grows" : "shrinks")}";
            tests.Add(Test($"owner:{g.Kind}:{g.Direction}:{g.Path.ToLowerInvariant()}:{Key(g.Target)}", TestCategory.Responsive, "owner-gesture",
                $"{char.ToUpperInvariant(g.Kind[0])}{g.Kind[1..]} {g.Direction} on \"{g.Target}\" at {g.Path}: {outcome}",
                $"The owner stated, on line {g.Line}, what this gesture does.",
                $"After a real {g.Kind} {g.Direction} on \"{g.Target}\", {outcome}.",
                TestPriority.Medium, null,
                new[]
                {
                    new DesignedStep(BrowserActionType.Navigate, $"Open {g.Path}", Url: root + g.Path),
                    new DesignedStep(BrowserActionType.AssertGesture, $"{char.ToUpperInvariant(g.Kind[0])}{g.Kind[1..]} {g.Direction} on \"{g.Target}\"",
                        Value: Json(new { gesture = g.Kind, direction = g.Direction, target = g.Target, shows = g.Shows }))
                },
                new[] { "owner-stated", "touch" }));
        }

        // ---- Needs review: what is not stated ---------------------------------------------
        if (hasSignIn)
        {
            var landed = statements.Landings.Select(l => l.Account).ToHashSet(StringComparer.OrdinalIgnoreCase);
            var missing = new[] { Primary }.Concat(accounts.Order())
                .Where(a => !landed.Contains(a) && !(a == Primary && primaryUsername is { Length: > 0 } && landed.Contains(primaryUsername))).ToList();
            if (missing.Count > 0)
                gaps.Add(Gap(TestCategory.Smoke, "the page each account lands on after signing in",
                    $"Needs review: no landing page is stated for {string.Join(", ", missing)}, so signing in as {(missing.Count == 1 ? "it" : "them")} is checked only for succeeding.",
                    $"Add a line per account: landing {missing[0]} /its-home-page", CoverageGapStatus.NotCovered));
        }
        // API-015: the matrix's empty cells. For each screen, control or endpoint the owner stated
        // anything about, an account with no statement on it is a cell nobody decided.
        if (accounts.Count > 0 && statements.Accesses.Count > 0)
        {
            var everyone = new[] { Primary }.Concat(accounts.Order()).ToList();
            bool Same(string a, string b) => a.Equals(b, StringComparison.OrdinalIgnoreCase)
                || (primaryUsername is { Length: > 0 } && ((a.Equals(Primary, StringComparison.OrdinalIgnoreCase) && b.Equals(primaryUsername, StringComparison.OrdinalIgnoreCase))
                    || (b.Equals(Primary, StringComparison.OrdinalIgnoreCase) && a.Equals(primaryUsername, StringComparison.OrdinalIgnoreCase))));
            foreach (var cell in statements.Accesses.GroupBy(a => (Method: a.Method?.ToUpperInvariant(), Path: a.Path.ToLowerInvariant(), Control: a.Control?.ToLowerInvariant())))
            {
                var stated = cell.Select(a => a.Account).ToList();
                var unstated = everyone.Where(e => !stated.Any(s => Same(s, e))).ToList();
                if (unstated.Count == 0) continue;
                var first = cell.First();
                var what = first.Method is not null ? $"{first.Method} {first.Path}" : first.Control is null ? first.Path : $"\"{first.Control}\" on {first.Path}";
                gaps.Add(Gap(TestCategory.Security, $"access to {what} for {string.Join(", ", unstated)}",
                    $"Needs review: the owner stated who may {(first.Control is null ? "reach" : "use")} {what}, and not for {string.Join(", ", unstated)}, so {(unstated.Count == 1 ? "that account is" : "those accounts are")} not checked against it.",
                    $"Add: access {unstated[0]} {(first.Method is null ? "" : first.Method + " ")}{first.Path}{(first.Control is null ? "" : $" \"{first.Control}\"")} {(first.Control is null ? "allowed|refused" : "offered|withheld")}",
                    CoverageGapStatus.NotCovered));
            }
        }
        if (accounts.Count > 0 && statements.Accesses.Count == 0)
            gaps.Add(Gap(TestCategory.Security, "which account may open which screen, and use which control",
                "Needs review: no access is stated. What each role may do is read only from what each is shown, which finds a control shown to the wrong role but never a screen the owner meant to restrict and did not.",
                "Add lines such as: access <account> /admin refused, paired with access <another account> /admin allowed", CoverageGapStatus.NotCovered));
        if (statements.Searches.Count == 0)
            gaps.Add(Gap(TestCategory.Smoke, "a search on known data",
                "Needs review: no search is stated, so no test searches for a record the owner knows exists.",
                "Add: search /screen \"term\" finds \"text on the matching row\"", CoverageGapStatus.NotCovered));
        if (statements.Affects.Count == 0)
            gaps.Add(Gap(TestCategory.DataIntegrity, "the screens that depend on a record, after it changes",
                "Needs review: no screen is stated as depending on a record, so whether a cancellation or update in one module reaches the others is not checked.",
                "Add: affects /a-record press \"Cancel\" then /a-dependent-screen shows \"Cancelled\"", CoverageGapStatus.NotCovered));
        if (statements.DeleteParents.Count == 0)
            gaps.Add(Gap(TestCategory.DataIntegrity, "deleting a record others depend on",
                "Needs review: no rule is stated for deleting a record that others depend on, so whether it is refused, carried through, or leaves orphans is not checked.",
                "Add: delete-parent /a-parent-record press \"Delete\" with child /a-record-that-depends-on-it blocked (or cascade)", CoverageGapStatus.NotCovered));
        if (statements.Concurrents.Count == 0)
            gaps.Add(Gap(TestCategory.DataIntegrity, "the same record saved from two tabs",
                "Needs review: no policy is stated for a save made from a screen opened before someone else's save, so whether one person's change is silently lost is not checked.",
                "Add: concurrent /an-edit-screen \"A field\" refused (or last-wins)", CoverageGapStatus.NotCovered));
        if (statements.Workflows.Count == 0)
            gaps.Add(Gap(TestCategory.Workflow, "the states a record moves through, and the moves allowed between them",
                "Needs review: no workflow is stated, so no test sends a move a state should refuse (a skipped approval, a reversed step, a payment from a frozen account) or checks where an allowed move lands.",
                "Add a workflow block: workflow NAME, record /one-record, status <what its screen calls the state>, then a move line per allowed move", CoverageGapStatus.NotCovered));
        if (statements.Workflows.Count > 0 && accounts.Count > 0 && statements.Workflows.All(w => w.Actors.Count == 0))
            gaps.Add(Gap(TestCategory.Workflow, "a journey that crosses roles (request, approve, fulfil)",
                "Needs review: every stated workflow is walked as one account, so no test checks that each role's step is accepted from that role, or that one role cannot take another's step (a requester approving their own request).",
                "Add 'by <account>' to the moves a different role makes: move pending -> approved by manager kim on /requests/r-7 submit action = approve; and refuse pending by <requester> for the step they may not take", CoverageGapStatus.NotCovered));
        if (statements.Criticals.Count == 0)
            gaps.Add(Gap(TestCategory.Workflow, "the single most important business flow",
                "Needs review: no flow is named as the critical one, so nothing makes sure it runs in every smoke and regression selection.",
                "Record the flow, then add: critical \"name of the recorded test\"", CoverageGapStatus.NotCovered));

        // E2E-003: a critical flow tested only on its happy path says nothing about how it fails.
        foreach (var c in statements.Criticals.Where(c => !statements.Alternatives.Any(a => string.Equals(a.For, c.Name, StringComparison.OrdinalIgnoreCase))))
            gaps.Add(Gap(TestCategory.Workflow, $"the alternative and failure paths of the critical flow \"{c.Name}\"",
                $"Needs review: line {c.Line} names \"{c.Name}\" as critical, and no alternative or failure path of it is named, so only the way it succeeds is tested.",
                $"Record how it ends when something goes wrong (a declined card, a refused approval), then add: alternative \"name of that recording\" for \"{c.Name}\"", CoverageGapStatus.NotCovered));
        var alternativesOfCriticals = new List<Alternative>();
        foreach (var a in statements.Alternatives)
        {
            if (statements.Criticals.Any(c => string.Equals(c.Name, a.For, StringComparison.OrdinalIgnoreCase))) alternativesOfCriticals.Add(a);
            else gaps.Add(Gap(TestCategory.Workflow, $"the alternative path \"{a.Name}\"",
                $"line {a.Line} names it as an alternative of \"{a.For}\", which no critical line names.",
                $"Add: critical \"{a.For}\", or correct the name on the alternative line.", CoverageGapStatus.NotCovered));
        }

        // ---- A change request's expected behaviour (SAN-002) ----------------------------------
        foreach (var ch in statements.Changes)
        {
            var label = $"what {ch.Ref} expects on {ch.Path}";
            if (new[] { ch.Path, ch.On ?? "/" }.Select(Unaddressable).FirstOrDefault(w => w is not null) is { } why) { gaps.Add(Gap(TestCategory.Functional, label, $"line {ch.Line}: {why}.", "Write real addresses.", CoverageGapStatus.NotCovered)); continue; }
            tests.Add(Test($"owner:change:{ch.Ref.ToLowerInvariant()}", TestCategory.Functional, "owner-change",
                $"{ch.Ref}: valid data on {ch.Path} shows {string.Join(", ", ch.Shows.Select(s => $"\"{s}\""))}",
                $"The owner stated, on line {ch.Line}, the behaviour change request {ch.Ref} expects.",
                $"After valid data and \"{ch.Press}\", {ch.On ?? "the screen the application moves to"} shows {string.Join(", ", ch.Shows.Select(s => $"\"{s}\""))}, none of which it showed before.",
                TestPriority.Critical, null,
                new[] { new DesignedStep(BrowserActionType.AssertChangeBehaves, $"Try {ch.Ref} on {ch.Path} with valid data",
                    Value: Json(new { @ref = ch.Ref, screen = root + ch.Path, with = ch.With.Select(w => new { field = w.Field, value = w.Value }), press = ch.Press, shows = ch.Shows, on = ch.On is null ? null : root + ch.On })) },
                new[] { "owner-stated", "writes", "destructive", "sanity", $"change:{ch.Ref}" }));
        }
        if (statements.Changes.Count == 0)
            gaps.Add(Gap(TestCategory.Functional, "the expected behaviour of a new or changed feature",
                "Needs review: no line states what a change request expects, so a new feature given valid data is only checked as accepted, not as doing what was asked.",
                "Add, for each change request: change \"CR-42\" /quote with \"Amount\" = \"120\" press \"Get quote\" shows \"Monthly £10.00\". Each is tagged change:CR-42, so a change-impact rule of kind Tag selects it.",
                CoverageGapStatus.NotCovered));

        // ---- Layout across browsers (CBR-005) --------------------------------------------------
        foreach (var bl in statements.BrowserLayouts)
        {
            if (Unaddressable(bl.Path) is { } why) { gaps.Add(Gap(TestCategory.Compatibility, $"the layout of {bl.Path} across browsers", $"line {bl.Line}: {why}.", "Write a real address.", CoverageGapStatus.NotCovered)); continue; }
            tests.Add(Test($"owner:browsers:{bl.Path.ToLowerInvariant()}", TestCategory.Compatibility, "cross-browser-layout",
                $"{bl.Path} is laid out as in {bl.Reference}, within {bl.Tolerance}px, in every browser",
                $"The owner stated, on line {bl.Line}, how far a layout may differ between browsers.",
                $"Run in each browser: no heading, control, field, image, table or landmark is missing, moved or resized by more than {bl.Tolerance}px against {bl.Reference}'s recorded layout.",
                TestPriority.Medium, null,
                new[] { new DesignedStep(BrowserActionType.AssertLayoutAcrossBrowsers, $"Compare the layout of {bl.Path} with {bl.Reference}'s",
                    Value: Json(new { screen = root + bl.Path, tolerance = bl.Tolerance, reference = bl.Reference })) },
                new[] { "owner-stated", "compatibility", "cross-browser" }));
        }
        if (statements.BrowserLayouts.Count == 0)
            gaps.Add(Gap(TestCategory.Compatibility, "the layout differences allowed between browsers",
                "Needs review: no line states a cross-browser tolerance, so layouts are not compared between browsers.",
                "Add: browsers /orders tolerance 8px; then run the suite in chromium first and in each other browser after.",
                CoverageGapStatus.NotCovered));

        // ---- Requests to correct or erase data (CMP-005) --------------------------------------
        foreach (var dr in statements.DataRequests)
        {
            var label = dr.Kind == "correct" ? $"a correction of {dr.Create.Field}, on every screen that shows it" : $"an erasure of a record made on {dr.Create.Path}, from every screen that showed it";
            if (new[] { dr.Create.Path }.Concat(dr.Screens.Select(x => x.Replace("{value}", "v", StringComparison.Ordinal))).Select(Unaddressable).FirstOrDefault(w => w is not null) is { } why) { gaps.Add(Gap(TestCategory.DataIntegrity, label, $"line {dr.Line}: {why}.", "Write real addresses; use {value} for the value looked for.", CoverageGapStatus.NotCovered)); continue; }
            var create = new { create = root + dr.Create.Path, field = dr.Create.Field, with = dr.Create.With.Select(w => new { field = w.Field, value = w.Value }), press = dr.Create.Press };
            tests.Add(Test($"owner:{dr.Kind}:{dr.Create.Path.ToLowerInvariant()}:{Key(dr.Create.Field)}", TestCategory.DataIntegrity, $"owner-{dr.Kind}",
                dr.Kind == "correct"
                    ? $"A correction of {dr.Create.Field} reaches {string.Join(", ", dr.Screens)}"
                    : $"An erased record made on {dr.Create.Path} is gone from {string.Join(", ", dr.Screens)}",
                $"The owner stated, on line {dr.Line}, where a request to {dr.Kind} data must take effect.",
                dr.Kind == "correct"
                    ? $"After {dr.Create.Field} is changed and saved, the record's page and {string.Join(", ", dr.Screens)} show the new value and no longer the old one."
                    : $"After \"{dr.Control}\", neither the record's page nor {string.Join(", ", dr.Screens)} shows it, though each did before.",
                TestPriority.High, null,
                new[] { new DesignedStep(BrowserActionType.AssertDataRequestHonoured, $"Create a record on {dr.Create.Path}, {dr.Kind} it and read each screen",
                    Value: Json(new { kind = dr.Kind, create.create, create.field, create.with, create.press, screens = dr.Screens.Select(x => root + x),
                        edit = dr.Edit, save = dr.Kind == "correct" ? dr.Control : null, erase = dr.Kind == "erase" ? dr.Control : null })) },
                new[] { "owner-stated", "writes", "destructive", "privacy" }));
        }
        foreach (var kind in new[] { "correct", "erase" }.Where(k => statements.DataRequests.All(d => d.Kind != k) && (k == "correct" || statements.CloseAccounts.Count == 0)))
            gaps.Add(Gap(TestCategory.DataIntegrity, kind == "correct" ? "requests to correct personal data" : "requests to erase personal data",
                $"Needs review: no line says where a request to {kind} data must take effect, so whether {(kind == "correct" ? "a corrected value reaches searches, reports and exports" : "erased data leaves searches, reports and exports")} is not checked.",
                kind == "correct" ? "Add: correct /customers/new \"Name\" press \"Save\" edit \"Edit\" save \"Save\" shows on /customers, /search?q={value}" : "Add: erase /customers/new \"Name\" press \"Save\" then \"Delete\" gone from /customers, /report (close-account covers erasing an account).",
                CoverageGapStatus.NotCovered));

        // ---- Removing what tests create (SEC-104) --------------------------------------------
        var creating = new HashSet<BrowserActionType> { BrowserActionType.AssertCreatedRecordFollows, BrowserActionType.AssertLifecycle, BrowserActionType.AssertDataRequestHonoured,
            BrowserActionType.AssertDateBoundaryCounted, BrowserActionType.AssertImportHandlesFiles, BrowserActionType.AssertJourneyEffect };
        var creators = tests.Where(t => t.Steps.Any(s => creating.Contains(s.Action))).ToList();
        if (statements.Cleanups.FirstOrDefault() is { } clean)
        {
            if (Unaddressable(clean.List.Replace("{value}", "x", StringComparison.Ordinal)) is { } why)
                gaps.Add(Gap(TestCategory.Functional, "removing the records tests create", $"line {clean.Line}: {why}.", "Write the listing's real address with {value} for the marker.", CoverageGapStatus.NotCovered));
            else
            {
                var cleanup = new { list = root + clean.List, press = clean.Press };
                for (var i = 0; i < tests.Count; i++)
                {
                    if (!creators.Contains(tests[i])) continue;
                    tests[i] = tests[i] with
                    {
                        Steps = tests[i].Steps.Select(s => creating.Contains(s.Action) && s.Value is not null ? s with { Value = WithCleanup(s.Value, cleanup) } : s).ToList(),
                        Tags = tests[i].Tags.Append("cleans-up").ToList()
                    };
                }
            }
        }
        else if (creators.Count > 0)
            gaps.Add(Gap(TestCategory.Functional, "removing the records tests create",
                $"Needs review: {creators.Count} test(s) create records marked QANXT-… and nothing says how to remove them, so they stay in the application after the run.",
                "Add: cleanup /orders?q={value} press \"Delete\"; or remove records containing QANXT- by hand after a run.", CoverageGapStatus.NotCovered));

        return new(tests, gaps, statements.Criticals.Select(c => c.Name).ToList()) { AlternativeTests = alternativesOfCriticals };
    }

    /// <summary>An exploratory walk: the one a line states, or with no line the default one from the
    /// application's home screen, which every generation adds so exploration is never missing.</summary>
    public static DesignedTest Walk(string baseUrl, string start, int steps, int seed, int? line)
    {
        var root = baseUrl.TrimEnd('/');
        return Test($"owner:explore:{start.ToLowerInvariant()}:{seed}", TestCategory.Exploratory, "exploratory-walk",
            $"An exploratory walk of {steps} steps from {start} keeps every screen's rules (seed {seed})",
            line is null
                ? "No line asks for an exploratory walk, so one runs from the home screen by default."
                : $"The owner asked, on line {line}, for an exploratory walk from {start}.",
            "After every step (a link, odd data typed into a field, a submission when writes are allowed, Back, a reload, more tabs, a jump past steps): no 5xx, no script or console error from the application, no sideways scrolling at a desktop width, and no lost session.",
            TestPriority.Medium, null,
            new[] { new DesignedStep(BrowserActionType.AssertExploratoryWalk, $"Walk {steps} steps from {start} with seed {seed}",
                Value: Json(new { start = root + start, steps, seed })) },
            new[] { "exploratory", line is null ? "default" : "owner-stated" });
    }

    private static DesignedTest Test(string key, TestCategory category, string technique, string name, string objective, string expected,
        TestPriority priority, string? runAs, IReadOnlyList<DesignedStep> steps, IReadOnlyList<string> tags) => new()
    {
        Key = key, Name = name, Category = category, Technique = technique, Priority = priority,
        Risk = priority == TestPriority.Critical ? RiskLevel.High : RiskLevel.Medium,
        Objective = objective, Expected = expected,
        Preconditions = runAs is null ? "The primary account is signed in." : $"Signed in as {runAs}.",
        Steps = steps, RunAsAccount = runAs,
        CoverageKeys = new[] { key, $"category:{TestingProfile.CategoryKey(category)}" },
        Tags = tags
    };

    private static DesignedGap Gap(TestCategory category, string missing, string reason, string action, CoverageGapStatus status)
        => new(category, null, missing, reason, action, status);

    private static string Key(string value) => Regex.Replace(value.Trim().ToLowerInvariant(), @"\s+", "-");
    private static string WithCleanup(string value, object cleanup)
    {
        var node = System.Text.Json.Nodes.JsonNode.Parse(value)!.AsObject();
        node["cleanup"] = System.Text.Json.Nodes.JsonNode.Parse(JsonSerializer.Serialize(cleanup));
        return node.ToJsonString();
    }

    private static string Json(object value) => JsonSerializer.Serialize(value, new JsonSerializerOptions { DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull });
}
