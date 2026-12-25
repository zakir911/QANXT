using System.Globalization;
using System.Text.RegularExpressions;

namespace QaNxt.Application.Forms;

/// <summary>
/// Owner statements about the application as a whole, each of which designs one site-level test:
/// the build meant to be deployed (SMK-006), a page budget (PER-004), a click limit (USA-001), a
/// glossary (UIV-015), a style guide (UIV-008), the logo (UIV-010), a field's default (FUN-023,
/// DAT-003), the cookie policy (CMP-003) and the third-party services depended on (SMK-016).
/// Nothing here is guessed: with no statement, no test is designed.
/// </summary>
public sealed record SiteExpectations
{
    public sealed record Version(string Value, string Path, int Line);
    public sealed record Budget(long? Bytes, int? Requests, double? UnusedShare, int Line);
    public sealed record ClickLimit(string Path, int Clicks, int Line);
    public sealed record Term(string Right, IReadOnlyList<string> Wrong, int Line);
    public sealed record FieldDefault(string Path, string Field, string Expected, int Line);
    public sealed record Service(string Url, int Status, int Line);

    public List<Version> Versions { get; } = new();
    public List<Budget> Budgets { get; } = new();
    public List<ClickLimit> ClickLimits { get; } = new();
    public List<Term> Glossary { get; } = new();
    public List<string> Fonts { get; } = new();
    public List<string> Colours { get; } = new();
    public List<string> Logos { get; } = new();
    public List<FieldDefault> Defaults { get; } = new();
    public List<string> Cookies { get; } = new();
    public List<Service> Services { get; } = new();
    /// <summary>SMK-018: how long the smoke tests may take, said on each run against it.</summary>
    public TimeSpan? SmokeLimit { get; private set; }
    /// <summary>USA-007: the school grade the instructions may read at.</summary>
    public int? ReadingGrade { get; private set; }
    /// <summary>LOC-012: "metric" or "imperial".</summary>
    public string? Units { get; private set; }
    /// <summary>SEC-109: the application's own scripts must ship minified with no public source map.</summary>
    public bool MinifiedScripts { get; private set; }
    /// <summary>E2E-010: production's address, whose response settings this environment must match.</summary>
    public string? Production { get; private set; }
    /// <summary>UIV-012: words the spelling check accepts as they are written.</summary>
    public List<string> ApprovedWords { get; } = new();
    /// <summary>MOB-012: how long the start page may take on a slow phone.</summary>
    public TimeSpan? LowEndLimit { get; private set; }
    /// <summary>ACC-018: how long the session lasts without activity, so the time-limit check watches that long.</summary>
    public int? TimeLimitMinutes { get; private set; }
    private int _smokeLine;

    public bool Any => (LowEndLimit is null ? 0 : 1) + (TimeLimitMinutes is null ? 0 : 1) + (ReadingGrade is null ? 0 : 1) + (Units is null ? 0 : 1) + (MinifiedScripts ? 1 : 0) + (Production is null ? 0 : 1) + Versions.Count + Budgets.Count + ClickLimits.Count + Glossary.Count + Fonts.Count + Colours.Count + Logos.Count
                       + Defaults.Count + Cookies.Count + Services.Count > 0;

    public const string Keywords = "spelling|time-limit|low-end|reading-level|units|minified-scripts|production|smoke-time|version|page-budget|clicks|glossary|style|logo|default|cookies|service";

    private static readonly Regex VersionLine = new(@"^version\s+(\S+)\s+at\s+(/\S*)$", RegexOptions.IgnoreCase);
    private static readonly Regex BudgetLine = new(@"^page-budget((?:\s+(?:\d+\s*(?:kb|mb)|\d+\s+requests|\d+\s*%\s+unused))+)$", RegexOptions.IgnoreCase);
    private static readonly Regex ClicksLine = new(@"^clicks\s+(/\S*)\s+(\d+)$", RegexOptions.IgnoreCase);
    private static readonly Regex SpellingLine = new(@"^spelling\s+allow\s+(""[^""]+""(?:\s*,\s*""[^""]+"")*)$", RegexOptions.IgnoreCase);
    private static readonly Regex GlossaryLine = new(@"^glossary\s+""([^""]+)""\s+not\s+(""[^""]+""(?:\s*,\s*""[^""]+"")*)$", RegexOptions.IgnoreCase);
    private static readonly Regex FontsLine = new(@"^style\s+fonts\s+(""[^""]+""(?:\s*,\s*""[^""]+"")*)$", RegexOptions.IgnoreCase);
    // Written without "#": a space followed by "#" starts a comment in the business rules.
    private static readonly Regex ColoursLine = new(@"^style\s+colou?rs\s+([0-9a-f]{3}(?:[0-9a-f]{3})?(?:\s*,\s*[0-9a-f]{3}(?:[0-9a-f]{3})?)*)$", RegexOptions.IgnoreCase);
    private static readonly Regex LogoLine = new(@"^logo\s+(\S.*)$", RegexOptions.IgnoreCase);
    private static readonly Regex DefaultLine = new(@"^default\s+(/\S*)\s+""([^""]+)""\s+""([^""]*)""$", RegexOptions.IgnoreCase);
    private static readonly Regex CookiesLine = new(@"^cookies\s+([\w*.\-]+(?:\s*,\s*[\w*.\-]+)*)$", RegexOptions.IgnoreCase);
    private static readonly Regex SmokeLine = new(@"^smoke-time\s+(\d+)\s*(s|m)$", RegexOptions.IgnoreCase);
    private static readonly Regex TimeLimitLine = new(@"^time-limit\s+(\d+)\s*m$", RegexOptions.IgnoreCase);
    private static readonly Regex LowEndLine = new(@"^low-end\s+(\d+(?:\.\d+)?)\s*s$", RegexOptions.IgnoreCase);
    private static readonly Regex ReadingLine = new(@"^reading-level\s+(\d+)$", RegexOptions.IgnoreCase);
    private static readonly Regex UnitsLine = new(@"^units\s+(metric|imperial)$", RegexOptions.IgnoreCase);
    private static readonly Regex MinifiedLine = new(@"^minified-scripts$", RegexOptions.IgnoreCase);
    private static readonly Regex ProductionLine = new(@"^production\s+(https?://[^\s/]+)/?$", RegexOptions.IgnoreCase);
    private static readonly Regex ServiceLine = new(@"^service\s+(https?://\S+)\s+(\d{3})$", RegexOptions.IgnoreCase);

    private static IReadOnlyList<string> Quoted(string text) => Regex.Matches(text, @"""([^""]+)""").Select(x => x.Groups[1].Value.Trim()).ToList();

    /// <summary>Reads one line if it is a site statement. Returns null when it is not one; otherwise
    /// the reason it was refused, or an empty string when it was taken.</summary>
    public string? Read(string line, int number)
    {
        Match m;
        if ((m = SmokeLine.Match(line)).Success)
        {
            if (SmokeLimit is not null) return $"The smoke time limit is already stated, on line {_smokeLine}.";
            var amount = int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
            if (amount == 0) return "A smoke time limit has to be more than zero.";
            SmokeLimit = m.Groups[2].Value.Equals("m", StringComparison.OrdinalIgnoreCase) ? TimeSpan.FromMinutes(amount) : TimeSpan.FromSeconds(amount);
            _smokeLine = number; return "";
        }
        if ((m = TimeLimitLine.Match(line)).Success)
        {
            var minutes = int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
            if (minutes is < 1 or > 120) return "A session time limit is between 1 and 120 minutes.";
            TimeLimitMinutes = minutes; return "";
        }
        if ((m = LowEndLine.Match(line)).Success)
        {
            var seconds = double.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
            if (seconds <= 0) return "A slow-phone time limit has to be more than zero.";
            LowEndLimit = TimeSpan.FromSeconds(seconds); return "";
        }
        if ((m = ReadingLine.Match(line)).Success)
        {
            var grade = int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
            if (grade is < 1 or > 18) return "State a reading grade from 1 to 18: the school year a reader needs (8 is plain English).";
            ReadingGrade = grade; return "";
        }
        if ((m = UnitsLine.Match(line)).Success) { Units = m.Groups[1].Value.ToLowerInvariant(); return ""; }
        if (MinifiedLine.IsMatch(line)) { MinifiedScripts = true; return ""; }
        if ((m = ProductionLine.Match(line)).Success) { Production = m.Groups[1].Value; return ""; }
        if ((m = VersionLine.Match(line)).Success)
        {
            if (Versions.Count > 0) return $"The build meant to be deployed is already stated, on line {Versions[0].Line}.";
            Versions.Add(new(m.Groups[1].Value, m.Groups[2].Value, number)); return "";
        }
        if ((m = BudgetLine.Match(line)).Success)
        {
            if (Budgets.Count > 0) return $"The page budget is already stated, on line {Budgets[0].Line}.";
            long? bytes = null; int? requests = null; double? unused = null;
            foreach (Match part in Regex.Matches(m.Groups[1].Value, @"(\d+)\s*(kb|mb)|(\d+)\s+requests|(\d+)\s*%\s+unused", RegexOptions.IgnoreCase))
            {
                if (part.Groups[1].Success) bytes = long.Parse(part.Groups[1].Value, CultureInfo.InvariantCulture) * (part.Groups[2].Value.Equals("mb", StringComparison.OrdinalIgnoreCase) ? 1024L * 1024 : 1024L);
                else if (part.Groups[3].Success) requests = int.Parse(part.Groups[3].Value, CultureInfo.InvariantCulture);
                else unused = int.Parse(part.Groups[4].Value, CultureInfo.InvariantCulture) / 100.0;
            }
            if (bytes is 0 || requests is 0) return "A page budget has to be more than zero.";
            if (unused is > 1) return "An unused share is a percentage from 0 to 100.";
            Budgets.Add(new(bytes, requests, unused, number)); return "";
        }
        if ((m = ClicksLine.Match(line)).Success)
        {
            var clicks = int.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture);
            if (clicks is < 1 or > 6) return "State a click limit from 1 to 6; the search follows every link a person sees, and beyond six that is most of the application.";
            ClickLimits.Add(new(m.Groups[1].Value, clicks, number)); return "";
        }
        if ((m = SpellingLine.Match(line)).Success) { ApprovedWords.AddRange(Quoted(m.Groups[1].Value)); return ""; }
        if ((m = GlossaryLine.Match(line)).Success)
        {
            var right = m.Groups[1].Value.Trim(); var wrong = Quoted(m.Groups[2].Value);
            if (wrong.Any(w => w.Equals(right, StringComparison.OrdinalIgnoreCase))) return $"\"{right}\" cannot be both the right name and a wrong one.";
            Glossary.Add(new(right, wrong, number)); return "";
        }
        if ((m = FontsLine.Match(line)).Success) { Fonts.AddRange(Quoted(m.Groups[1].Value)); return ""; }
        if ((m = ColoursLine.Match(line)).Success) { Colours.AddRange(m.Groups[1].Value.Split(',').Select(c => "#" + c.Trim().ToLowerInvariant())); return ""; }
        if ((m = LogoLine.Match(line)).Success) { Logos.Add(m.Groups[1].Value.Trim()); return ""; }
        if ((m = DefaultLine.Match(line)).Success) { Defaults.Add(new(m.Groups[1].Value, m.Groups[2].Value.Trim(), m.Groups[3].Value, number)); return ""; }
        if ((m = CookiesLine.Match(line)).Success) { Cookies.AddRange(m.Groups[1].Value.Split(',').Select(c => c.Trim())); return ""; }
        if ((m = ServiceLine.Match(line)).Success) { Services.Add(new(m.Groups[1].Value, int.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture), number)); return ""; }
        return null;
    }

    public static string Hint(string keyword) => keyword switch
    {
        "low-end" => "Write it as: low-end 5s (the start page on a slow phone)",
        "time-limit" => "Write it as: time-limit 20m (how long a session lasts without activity)",
        "reading-level" => "Write it as: reading-level 8",
        "units" => "Write it as: units metric (or units imperial)",
        "minified-scripts" => "Write it as: minified-scripts",
        "production" => "Write it as: production https://app.example.com (the address only, no path)",
        "smoke-time" => "Write it as: smoke-time 5m (or 90s)",
        "version" => "Write it as: version 2.4.1 at /api/version",
        "page-budget" => "Write it as: page-budget 1500KB 60 requests 40% unused (any of the three)",
        "clicks" => "Write it as: clicks /payments/new 3",
        "spelling" => "Write it as: spelling allow \"Qanxt\", \"Payee\"",
        "glossary" => "Write it as: glossary \"Sign in\" not \"Log in\", \"Login\"",
        "style" => "Write it as: style fonts \"Inter\", \"Arial\" or style colours 0a2540, ffffff (hex, without #)",
        "logo" => "Write it as: logo img.site-logo",
        "default" => "Write it as: default /customers/new \"Country\" \"United Kingdom\" (\"\" for empty)",
        "cookies" => "Write it as: cookies session, csrftoken, _ga*",
        "service" => "Write it as: service https://maps.example.com/health 200",
        _ => ""
    };
}
