using System.Net;
using System.Text;
using QaNxt.Application.Text;
using QaNxt.Domain.Security;

namespace QaNxt.Application.Security;

/// <summary>
/// One security scan as a single HTML file to hand to developers: what the scan found, each
/// finding with what was seen, why it matters, how to fix it and how to see it again, and what
/// the scan did not test. The Security page offered a spreadsheet and nothing a developer could
/// read from top to bottom.
/// </summary>
public static class SecurityScanReport
{
    private static readonly SecuritySeverity[] Order =
        { SecuritySeverity.Critical, SecuritySeverity.High, SecuritySeverity.Medium, SecuritySeverity.Low, SecuritySeverity.Informational };

    public static string FileName(SecurityScanSummary scan) => $"qanxt-security-report-{scan.Reference}.html";

    public static string Html(SecurityScanSummary scan, string applicationName, string? applicationUrl, DateTimeOffset generatedAt)
    {
        // Set aside (false positive, accepted) is a decision already made; it is listed, not counted.
        var open = scan.Findings.Where(IsOpen).OrderBy(f => Array.IndexOf(Order, f.Severity)).ThenBy(f => f.Title, StringComparer.Ordinal).ToList();
        var setAside = scan.Findings.Where(f => !IsOpen(f)).ToList();
        var configured = scan.ChecksConfigured?.Count ?? 0;
        var executed = scan.ChecksExecuted?.Count ?? 0;

        var html = new StringBuilder();
        html.Append("<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">")
            .Append($"<title>Security report — {E(applicationName)} — {E(scan.Reference)}</title><style>{Css}</style></head><body><main>");

        html.Append("<header class=\"top\"><p class=\"eyebrow\">QA NXT security report</p>")
            .Append($"<h1>{E(applicationName)}</h1>")
            .Append($"<p class=\"lede\">{E(Headline(open.Count, executed, configured, scan.Status))}</p>")
            .Append("<div class=\"tiles\">")
            .Append(Tile("Open findings", open.Count, open.Count > 0 ? "bad" : null));
        foreach (var severity in Order.Take(4))
            html.Append(Tile(severity == SecuritySeverity.Low ? "Low or informational" : severity.ToString(),
                open.Count(f => severity == SecuritySeverity.Low ? f.Severity is SecuritySeverity.Low or SecuritySeverity.Informational : f.Severity == severity),
                severity is SecuritySeverity.Critical or SecuritySeverity.High ? "bad" : null));
        html.Append(Tile("New in this scan", open.Count(f => f.IsNew), null))
            .Append($"<div class=\"tile{(configured > 0 && executed < configured ? " warn" : string.Empty)}\"><span>{executed} of {configured}</span>Checks that ran</div>")
            .Append(Tile("Requests the authorization refused", scan.RequestsBlocked, scan.RequestsBlocked > 0 ? "warn" : null))
            .Append("</div>");
        if (scan.RefusalExplanation is { } refused) html.Append($"<p class=\"notice\">{E(refused)}</p>");
        html.Append("</header>");

        // ---- Index ----
        html.Append($"<section><h2>Findings ({open.Count})</h2>");
        if (open.Count == 0)
            html.Append("<p class=\"muted\">No open findings from the checks that ran. This is not a statement that the application is secure: ")
                .Append(executed < configured ? $"{configured - executed} of the {configured} checks did not run, and " : string.Empty)
                .Append("anything the scan did not reach is untested rather than clean.</p>");
        else
        {
            html.Append("<div class=\"scroll\"><table class=\"index findings\"><colgroup><col class=\"c-id\"><col class=\"c-sev\"><col><col class=\"c-where\"><col class=\"c-status\"></colgroup><thead><tr><th>#</th><th>Severity</th><th>Finding</th><th>Where</th><th>Status</th></tr></thead><tbody>");
            for (var i = 0; i < open.Count; i++)
            {
                var f = open[i];
                html.Append($"<tr><td class=\"nowrap\"><a href=\"#F{i + 1:00}\">F{i + 1:00}</a><br><span class=\"muted\">{E(f.Reference)}</span></td>")
                    .Append($"<td class=\"nowrap\">{Badge(f.Severity)}</td><td><a class=\"plain\" href=\"#F{i + 1:00}\"><strong>{E(f.PlainTitle)}</strong></a>{(f.IsNew ? " <span class=\"tag\">new</span>" : string.Empty)}{(f.PlainTitle == f.Title ? string.Empty : $"<br><span class=\"muted small\">{E(f.Title)}</span>")}</td>")
                    .Append($"<td><code>{E(Where(f))}</code></td><td>{E(Human(f.Status.ToString()))}</td></tr>");
            }
            html.Append("</tbody></table></div>");
        }
        html.Append("</section>");

        // ---- Worth checking by hand ----
        var open200 = AnsweredWithoutCredentials(scan.UntestedAreas ?? Array.Empty<string>());
        if (open200.Count > 0)
        {
            html.Append($"<section class=\"check\"><h2>Worth checking by hand ({open200.Count})</h2>")
                .Append("<p>These addresses answered a request that carried no sign-in at all. If any of them shows real data in a private browser window, "
                    + "it is open to anyone and should be fixed before anything else here. If it shows an error or the sign-in page, the application "
                    + "is refusing with a 200 status, which is harmless but hides refusals from monitoring.</p><ul class=\"untested\">");
            foreach (var place in open200) html.Append($"<li><code>{E(place)}</code></li>");
            html.Append("</ul></section>");
        }

        // ---- About ----
        html.Append("<details class=\"about\"><summary>About this scan</summary><dl class=\"grid\">")
            .Append(Def("Application", applicationUrl is null ? applicationName : $"{applicationName} — {applicationUrl}"))
            .Append(Def("Scan", scan.Reference))
            .Append(Def("Profile", Human(scan.Profile.ToString())))
            .Append(Def("Status", Human(scan.Status)))
            .Append(Def("Started", Stamp(scan.StartedAt)))
            .Append(Def("Finished", scan.CompletedAt is { } done ? Stamp(done) : "not finished"))
            .Append(Def("Requests sent", scan.RequestsIssued.ToString()))
            .Append(Def("Security gate", $"{GateLabel(scan.Gate.Outcome)}: {scan.Gate.Rules.Count(r => r.Measured && r.Passed)} of {scan.Gate.Rules.Count} rules passed"))
            .Append("</dl>");
        html.Append("<ul class=\"rules\">");
        foreach (var rule in scan.Gate.Rules)
            html.Append($"<li class=\"{(!rule.Measured ? "warn" : rule.Passed ? "good" : "bad")}\"><strong>{E(rule.Name)}</strong>{(!rule.Measured ? " (not measured)" : string.Empty)} — {E(rule.Explanation)}</li>");
        html.Append("</ul></details>");

        // ---- Each finding ----
        for (var i = 0; i < open.Count; i++)
        {
            var f = open[i];
            html.Append($"<article class=\"finding\" id=\"F{i + 1:00}\"><header><p class=\"eyebrow\">F{i + 1:00} · {E(f.Reference)} ({E(Human(f.Status.ToString()))})</p>")
                .Append($"<h2>{E(f.PlainTitle)}</h2>{(f.PlainTitle == f.Title ? string.Empty : $"<p class=\"muted small technical\">Technical name: {E(f.Title)}</p>")}<p class=\"meta\">{Badge(f.Severity)} <span class=\"tag\">{E(Human(f.Confidence.ToString()))} confidence</span> <span class=\"tag\"><code>{E(f.Category)}</code></span>")
                .Append(string.Join(" ", new[] { f.Cwe, f.OwaspWebCategory is null ? null : $"OWASP {f.OwaspWebCategory}", f.OwaspApiCategory is null ? null : $"OWASP API {f.OwaspApiCategory}" }
                    .Where(s => s is not null).Select(s => $"<span class=\"tag\">{E(s)}</span>")))
                .Append("</p></header>")
                .Append($"<p><strong>Where:</strong> <code>{E(Where(f))}</code>{(f.Parameter is null ? string.Empty : $" · {(f.Category.Contains("Header", StringComparison.OrdinalIgnoreCase) ? "header" : "field")} <code>{E(f.Parameter)}</code>")}")
                .Append($"{(f.ObservedAsRole is null ? string.Empty : $" · {E(IsAnonymous(f.ObservedAsRole) ? "not signed in" : "signed in as " + f.ObservedAsRole)}")}</p>")
                .Append(Section("In plain words", f.PlainExplanation, "plainwords"))
                .Append(FixList(f))
                .Append(Section("What was found", f.Description, null))
                .Append(f.PlainExplanation == f.Impact ? string.Empty : Section("Why it matters", f.Impact, null))
                .Append(Section("Why this severity", f.SeverityExplanation, null));
            if (!string.IsNullOrWhiteSpace(f.ReproductionSteps))
                html.Append($"<h3>How to see it again</h3><pre>{E(f.ReproductionSteps)}</pre>");
            if (f.Description is null && f.Impact is null && f.Remediation is null && f.ReproductionSteps is null)
                html.Append("<p class=\"muted\">This finding was recorded without a description.</p>");
            html.Append($"<p class=\"muted small\">{(f.TestId is null ? string.Empty : $"Check {E(f.TestId)} · ")}first seen {Stamp(f.FirstSeenAt)}, last seen {Stamp(f.LastSeenAt)}</p></article>");
        }

        html.Append($"<section class=\"aside\"><h2>A person still needs to test this</h2><p>{E(ManualTestAdvice(open))}</p></section>");

        // ---- What was not tested ----
        var untested = scan.UntestedAreas ?? Array.Empty<string>();
        if (untested.Count > 0)
        {
            var groups = GroupUntested(untested);
            html.Append($"<section class=\"aside\"><h2>What this scan could not test ({untested.Count})</h2>")
                .Append($"<p>{untested.Count} checks and addresses the scan could not decide, grouped by the reason. These are untested, not passed. Open a reason for the places it covers.</p>")
                .Append("<table class=\"index\"><colgroup><col><col class=\"c-status\"></colgroup><thead><tr><th>Why</th><th>Places</th></tr></thead><tbody>");
            foreach (var (reason, places) in groups)
            {
                html.Append($"<tr><td><details><summary>{E(reason)}</summary><ul class=\"untested\">");
                foreach (var place in places) html.Append($"<li><code>{E(place)}</code></li>");
                html.Append($"</ul></details></td><td class=\"nowrap\">{places.Count}</td></tr>");
            }
            html.Append("</tbody></table></section>");
        }

        if (setAside.Count > 0)
        {
            html.Append($"<section class=\"aside\"><h2>Set aside ({setAside.Count})</h2><p>Findings a person has marked as a false positive, an accepted risk or resolved, with their reason.</p><ul>");
            foreach (var f in setAside)
                html.Append($"<li>{E(f.Reference)} — {E(f.Title)} ({E(Human(f.Status.ToString()))}){(f.DispositionNote is null ? string.Empty : $": {E(f.DispositionNote)}")}</li>");
            html.Append("</ul></section>");
        }

        html.Append($"<footer>Generated by QA NXT on {Stamp(generatedAt)}. A security finding describes how to break the application: share this report only with the people fixing it. These results are test evidence from automated checks, not a legal or compliance certification.</footer></main></body></html>");
        return html.ToString();
    }

    /// <summary>
    /// "injection.sql on /search: Refused by the scope guard: ..." grouped by everything after the
    /// first ": " that follows the address, largest group first. Sixty-eight lines in one list was
    /// a wall nobody read; on a real scan they are three or four reasons.
    /// </summary>
    public static IReadOnlyList<(string Reason, IReadOnlyList<string> Places)> GroupUntested(IEnumerable<string> lines)
        => lines.Select(line =>
            {
                var on = line.IndexOf(" on ", StringComparison.Ordinal);
                var colon = line.IndexOf(": ", on < 0 ? 0 : on, StringComparison.Ordinal);
                return colon < 0
                    ? (Reason: line.Trim(), Place: "")
                    : (Reason: line[(colon + 2)..].Trim().TrimEnd('.') + ".", Place: line[..colon].Trim());
            })
            .GroupBy(x => x.Reason, StringComparer.Ordinal)
            .OrderByDescending(g => g.Count()).ThenBy(g => g.Key, StringComparer.Ordinal)
            .Select(g => (g.Key, (IReadOnlyList<string>)g.Select(x => x.Place).Where(p => p.Length > 0).ToList()))
            .ToList();

    /// <summary>The addresses a check found answering with no sign-in, once each.</summary>
    public static IReadOnlyList<string> AnsweredWithoutCredentials(IEnumerable<string> untested)
        => untested.Where(line => line.Contains("Answered without credentials:", StringComparison.Ordinal))
            .Select(line =>
            {
                var head = line[..line.IndexOf(": ", StringComparison.Ordinal)];
                var on = head.IndexOf(" on ", StringComparison.Ordinal);
                return on < 0 ? head : head[(on + 4)..];
            })
            .Distinct(StringComparer.Ordinal).ToList();

    private static bool IsOpen(SecurityFindingSummary f)
        => f.Status is not (SecurityFindingStatus.FalsePositive or SecurityFindingStatus.Accepted or SecurityFindingStatus.Resolved);

    private static bool IsAnonymous(string role) => role.Equals("unauthenticated", StringComparison.OrdinalIgnoreCase) || role.Equals("anonymous", StringComparison.OrdinalIgnoreCase);

    /// <summary>The gate's outcome as the Security page says it.</summary>
    /// <summary>What an automated scan cannot settle, and how strongly a manual penetration
    /// test is advised given what this one found. Always present: a clean automated scan is
    /// the case most likely to be read as "secure", and it is not that.</summary>
    public static string ManualTestAdvice(IReadOnlyCollection<SecurityFindingSummary> open)
    {
        var serious = open.Count(f => f.Severity is SecuritySeverity.Critical or SecuritySeverity.High);
        const string scope = "Automated checks decide what sending requests can decide. Business-logic abuse, chained "
            + "attacks, token forgery and the checks the WSTG coverage map lists as manual need a person.";
        return serious > 0
            ? $"{scope} With {serious} critical or high finding{(serious == 1 ? string.Empty : "s")} open, a manual penetration test "
              + "is recommended before release, after these are fixed, to look for what sits behind them."
            : $"{scope} No critical or high finding is open, which is not the same as secure: for an application that "
              + "handles money, personal data or sign-in, a manual penetration test is still recommended before release.";
    }

    public static string GateLabel(SecurityGateOutcome outcome) => outcome switch
    {
        SecurityGateOutcome.Pass => "Passed",
        SecurityGateOutcome.Fail => "Failed",
        _ => "Needs review"
    };

    public static string Headline(int open, int executed, int configured, string status)
    {
        if (status != "completed") return "This scan has not reported, so it says nothing about the application yet.";
        var partial = configured > 0 && executed < configured;
        var found = open == 0 ? "No open findings" : $"{Say.Count(open, "open finding")}";
        return partial
            ? $"{found}, and only {executed} of {configured} checks ran, so there may be more."
            : $"{found} from all {configured} checks.";
    }

    private static string Where(SecurityFindingSummary f) => $"{(f.HttpMethod is null ? string.Empty : f.HttpMethod + " ")}{f.Endpoint ?? "the application"}";
    private static string Badge(SecuritySeverity s) => $"<span class=\"sev sev-{s.ToString().ToLowerInvariant()}\">{s}</span>";
    private static string Tile(string label, int value, string? tone) => $"<div class=\"tile{(tone is null ? string.Empty : " " + tone)}\"><span>{value}</span>{E(label)}</div>";
    private static string Def(string term, string value) => $"<div><dt>{E(term)}</dt><dd>{E(value)}</dd></div>";
    private static string Section(string title, string? body, string? css)
        => string.IsNullOrWhiteSpace(body) ? string.Empty : $"<div class=\"part{(css is null ? string.Empty : " " + css)}\"><h3>{E(title)}</h3><p>{E(body).Replace("\n", "<br>")}</p></div>";
    /// <summary>
    /// The fix as numbered steps anyone can follow, then the engine's own advice for this exact
    /// finding when it says something the general steps do not.
    /// </summary>
    private static string FixList(SecurityFindingSummary f)
    {
        if (f.FixSteps.Count == 0) return string.Empty;
        var html = new StringBuilder("<div class=\"part fix\"><h3>How to fix it</h3><ol>");
        foreach (var step in f.FixSteps) html.Append($"<li>{E(step)}</li>");
        html.Append("</ol>");
        if (!string.IsNullOrWhiteSpace(f.Remediation) && !f.FixSteps.Contains(f.Remediation))
            html.Append($"<p class=\"small\"><strong>For this finding:</strong> {E(f.Remediation)}</p>");
        return html.Append("</div>").ToString();
    }
    private static string Stamp(DateTimeOffset at) => at.UtcDateTime.ToString("yyyy-MM-dd HH:mm 'UTC'");
    /// <summary>"NeedsReview", "needs_review" and "needs-review" all read as "Needs review".</summary>
    public static string Human(string value)
    {
        if (string.IsNullOrWhiteSpace(value)) return string.Empty;
        var words = System.Text.RegularExpressions.Regex.Replace(value.Replace('_', ' ').Replace('-', ' '), "(?<=[a-z0-9])(?=[A-Z])", " ").ToLowerInvariant().Trim();
        return char.ToUpperInvariant(words[0]) + words[1..];
    }

    private static string E(string? value) => WebUtility.HtmlEncode(value ?? string.Empty);

    private const string Css = """
:root{--ink:#1d2330;--muted:#5b6475;--line:#dfe3ea;--bg:#ffffff;--soft:#f5f7fa;--bad:#b42318;--bad-bg:#fdecea;--good:#067647;--good-bg:#e7f6ec;--warn:#b54708;--warn-bg:#fef4e6;--brand:#3b5bdb}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 "IBM Plex Sans",system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1080px;margin:0 auto;padding:32px 24px}h1{font-size:28px;margin:4px 0 6px}h2{font-size:20px;margin:0 0 10px}h3{font-size:14px;margin:14px 0 4px;color:var(--muted);text-transform:uppercase;letter-spacing:.02em}
.eyebrow{margin:0;font-size:12px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.06em}.lede{font-size:17px;margin:0 0 16px}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}.tile{border:1px solid var(--line);border-radius:10px;padding:10px 14px;font-size:13px;color:var(--muted)}.tile span{display:block;font:700 24px/1.2 "Martian Mono",ui-monospace,monospace;color:var(--ink)}
.tile.bad span{color:var(--bad)}.tile.warn span{color:var(--warn)}
section,details.about{margin-top:28px}table{width:100%;border-collapse:collapse;font-size:14px}table{table-layout:fixed}th,td{text-align:left;border-bottom:1px solid var(--line);padding:8px 6px;vertical-align:top;overflow-wrap:break-word;word-break:normal;hyphens:manual}.nowrap{white-space:nowrap}.scroll{overflow-x:auto}table.findings{min-width:760px}col.c-id{width:170px}col.c-sev{width:120px}col.c-where{width:30%}col.c-status{width:110px}th{font-size:12px;color:var(--muted);text-transform:uppercase}
a{color:var(--brand)}a.plain{color:inherit;text-decoration:none}a.plain:hover{text-decoration:underline}
.sev{display:inline-block;border-radius:4px;padding:1px 10px;font-size:12px;font-weight:700;text-transform:uppercase}.sev-critical,.sev-high{background:var(--bad);color:#fff}.sev-medium{background:var(--warn-bg);color:var(--warn)}.sev-low,.sev-informational{background:var(--soft);color:var(--muted)}
.tag{display:inline-block;border:1px solid var(--line);border-radius:4px;padding:0 8px;font-size:12px;color:var(--muted);margin:2px 0}
.finding{border:1px solid var(--line);border-radius:12px;padding:20px 24px;margin-top:24px}.part.fix{background:var(--good-bg);border-radius:6px;padding:2px 14px 8px}.part.fix ol{margin:4px 0 6px;padding-left:22px}.part.fix li{margin:3px 0}.part.plainwords p{font-size:16px}.technical{margin:-6px 0 6px}
pre{background:#0f1420;color:#e6e9ef;border-radius:8px;padding:12px 14px;overflow-x:auto;font-size:12.5px;white-space:pre-wrap;word-break:break-word}
code{font-family:"IBM Plex Mono",ui-monospace,Menlo,Consolas,monospace;font-size:.92em;overflow-wrap:anywhere;word-break:normal}.muted{color:var(--muted)}.small{font-size:13px}
.notice{margin:12px 0 0;font-size:13px;color:var(--warn);background:var(--warn-bg);border-radius:8px;padding:6px 10px}
details.about{border:1px solid var(--line);border-radius:8px;padding:8px 14px;background:var(--soft)}summary{cursor:pointer;font-weight:600}
dl.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:8px 16px}dt{font-size:12px;color:var(--muted)}dd{margin:0}
ul.rules li.good{color:var(--good)}ul.rules li.bad{color:var(--bad)}ul.rules li.warn{color:var(--warn)}ul.untested li{font-size:13px;margin:4px 0;word-break:break-word}td details summary{font-weight:400}
.check{border:1px solid var(--warn);background:var(--warn-bg);border-radius:10px;padding:12px 18px}.aside{border-top:1px solid var(--line);padding-top:18px}footer{margin-top:40px;color:var(--muted);font-size:13px;border-top:1px solid var(--line);padding-top:14px}
@media print{main{max-width:none;padding:0}.finding{page-break-inside:avoid}a{color:inherit}}
""";
}
