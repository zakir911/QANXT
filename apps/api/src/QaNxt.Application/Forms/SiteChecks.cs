using System.Text.Json;
using QaNxt.Application.Contracts;
using QaNxt.Domain.Enums;

namespace QaNxt.Application.Forms;

/// <summary>Checks asked once of the whole application rather than of each screen: an address
/// that does not exist (FUN-006), the health address (SMK-005), whether a test environment can
/// be indexed (DEP-012) and whether an installable application opens offline (MOB-015). Each
/// gets no verdict where it does not apply, which the worker says, rather than being left out,
/// so the run shows it was asked.</summary>
public static class SiteChecks
{
    public static IReadOnlyList<DesignedTest> Tests(string baseUrl, EnvironmentKind? environment, string? healthPath, TestingProfile profile,
        IReadOnlyList<OwnerExpectations.ResponseTime>? responseTimes = null,
        IReadOnlyList<string>? socketPaths = null, IReadOnlyList<string>? socketPages = null, SiteExpectations? site = null)
    {
        var root = baseUrl.TrimEnd('/');
        var tests = new List<DesignedTest>();
        string Value(object o) => JsonSerializer.Serialize(o, JsonDefaults.Options);
        DesignedStep Open() => new(BrowserActionType.Navigate, "Open the application", Url: root + "/");

        if (profile.Includes(TestCategory.Functional) || profile.Includes(TestCategory.ErrorHandling))
            tests.Add(Test("site:missing-address", TestCategory.ErrorHandling, "missing-address", "An address that does not exist says so and leads back",
                "Opening an address the application has no page for tells the person so, offers a way back, and is not a server error. Where the server itself writes the not-found page, it answers 404.",
                "The page says the address was not found and links into the application; no 5xx; no server-written not-found page answered 200.",
                TestPriority.Medium, new[] { Open(), new DesignedStep(BrowserActionType.AssertMissingAddressHandled, "Open an address that cannot exist", Value: Value(new { @base = root })) }));

        if (profile.Includes(TestCategory.Smoke))
            tests.Add(Test("site:health", TestCategory.Smoke, "health-address", "The application's health address reports it healthy",
                healthPath is null
                    ? "The usual health addresses are tried, each compared with an address that cannot exist so that a page answering everything is not read as healthy."
                    : $"The owner stated the health address as {healthPath}.",
                "The health address answers 2xx and, where it lists its parts, none is down.",
                TestPriority.High, new[] { Open(), new DesignedStep(BrowserActionType.AssertHealthAddressHealthy, $"Request {healthPath ?? "the usual health addresses"} and an address that cannot exist",
                    Value: Value(new { @base = root, path = healthPath })) }));

        // API-028: each read the owner gave a time limit, called twenty times after one warm-up and
        // judged on the 95th percentile, so one slow answer neither fails it nor hides a slow tail.
        if (profile.Includes(TestCategory.Performance) || profile.Includes(TestCategory.Api))
            foreach (var limit in responseTimes ?? Array.Empty<OwnerExpectations.ResponseTime>())
                tests.Add(Test($"site:response-time:{limit.Method} {limit.Path}", TestCategory.Performance, "response-time",
                    $"{limit.Method} {limit.Path} answers within {limit.Milliseconds} ms at the 95th percentile",
                    $"The owner stated, on line {limit.Line} of the business rules, that {limit.Method} {limit.Path} answers within {limit.Milliseconds} ms. It is called once to warm up and then twenty times, one after another, as the signed-in account.",
                    $"Every call answers 2xx and the 95th-percentile time is at most {limit.Milliseconds} ms.",
                    TestPriority.Medium, new[] { Open(), new DesignedStep(BrowserActionType.AssertResponseTimeWithin, $"Call {limit.Method} {limit.Path} twenty times and compare the 95th percentile with {limit.Milliseconds} ms",
                        Value: Value(new { @base = root, method = limit.Method, path = limit.Path, limitMs = limit.Milliseconds, samples = 20 })) }));

        // API-026: where discovery saw the application open a live connection, it is dropped once
        // and the page has to reopen it, fall back to fetching, or tell the person.
        if (socketPaths is { Count: > 0 } && socketPages is { Count: > 0 } && (profile.Includes(TestCategory.Functional) || profile.Includes(TestCategory.ErrorHandling)))
            tests.Add(Test("site:socket-reconnect", TestCategory.ErrorHandling, "socket-reconnect", "A dropped live connection is reopened or reported",
                $"Discovery saw the application open a live connection to {string.Join(", ", socketPaths)}. The first page that keeps one open is found, the server side is closed as a restart would close it, and the page is watched for ten seconds.",
                "The page opens a new connection, falls back to fetching from the server, or tells the person the connection was lost.",
                TestPriority.Medium, new[] { Open(), new DesignedStep(BrowserActionType.AssertSocketReconnects, "Close the live connection from the server side and watch the page",
                    Value: Value(new { pages = socketPages.Take(8).ToList(), paths = socketPaths })) }));

        if (site is { Any: true }) tests.AddRange(Stated(root, site, socketPages ?? Array.Empty<string>(), Open, Value));
        if (socketPages is { Count: > 0 }) tests.AddRange(General(root, socketPages, profile, Open, Value, site));

        if (profile.Includes(TestCategory.Security))
            tests.Add(Test("site:not-indexable", TestCategory.Security, "not-indexable", "A test environment cannot be indexed by search engines",
                environment is null
                    ? "No environment of the project names this application's address, so whether it is a test site is not known and the check reaches no verdict."
                    : $"This is the project's {environment} environment.",
                "Outside production, robots.txt disallows everything or the home page carries noindex.",
                TestPriority.Medium, new[] { Open(), new DesignedStep(BrowserActionType.AssertNotIndexable, "Read robots.txt and the home page's robots directives",
                    Value: Value(new { @base = root, environment = environment?.ToString() })) }));

        if (profile.Includes(TestCategory.Compatibility) || profile.Includes(TestCategory.Responsive))
            tests.Add(Test("site:offline", TestCategory.Compatibility, "works-offline", "An installable application opens offline",
                "Where the application declares a web app manifest, the manifest is complete, a service worker is registered, and the start address opens with no connection.",
                "Manifest with a name, start address and icons; a service worker; the start address showing content offline.",
                TestPriority.Low, new[] { Open(), new DesignedStep(BrowserActionType.AssertWorksOffline, "Read the manifest, then open the start address offline", Value: Value(new { @base = root })) }));

        return tests;
    }

    /// <summary>One test per thing the owner stated about the application as a whole. Designed
    /// whatever the testing profile, because the owner asked for it by stating it.</summary>
    private static IEnumerable<DesignedTest> Stated(string root, SiteExpectations site, IReadOnlyList<string> pages,
        Func<DesignedStep> open, Func<object, string> value)
    {
        var sample = pages.Count > 0 ? pages.Take(8).ToList() : new List<string> { root + "/" };
        DesignedStep Step(BrowserActionType action, string description, object v) => new(action, description, Value: value(v));
        if (site.ReadingGrade is { } grade)
            yield return Test("site:reading-level", TestCategory.Usability, "reading-level", $"Instructions read at grade {grade} or below",
                $"The business rules agree a reading grade of {grade}. The paragraphs, list items and hints on up to twelve mapped pages are measured with the Flesch-Kincaid grade; navigation, headers and footers are left out.",
                $"Every page with 30 words of instructions reads at grade {grade} or below.", TestPriority.Low,
                new[] { open(), Step(BrowserActionType.AssertReadingLevel, $"Measure the instructions on {sample.Count} pages", new { pages = sample, maxGrade = grade }) });
        if (site.Units is { } units)
            yield return Test("site:units", TestCategory.Validation, "units", $"Quantities are shown in {units} units",
                $"The business rules say the application uses {units} units.", $"No page shows a quantity in {(units == "metric" ? "imperial" : "metric")} units, in its text or its fields.", TestPriority.Medium,
                new[] { open(), Step(BrowserActionType.AssertUnits, $"Read {sample.Count} pages for quantities in the other system", new { pages = sample, system = units }) });
        if (site.MinifiedScripts)
            yield return Test("site:minified-scripts", TestCategory.Security, "minified-scripts", "The application's own scripts are minified and their source maps are not served",
                "The business rules say the browser code must not be shipped readable.", "Each own script over 2 KB is minified, and no source map it names is served.", TestPriority.Medium,
                new[] { open(), Step(BrowserActionType.AssertScriptsMinified, $"Read the scripts {sample.Count} pages load", new { pages = sample }) });
        if (site.Production is { } production)
            yield return Test("site:matches-production", TestCategory.Smoke, "matches-production", "This environment's settings match production",
                $"The business rules name production as {production}. The same addresses are requested from both, read-only, and their security headers, cache and server headers, cookie flags and statuses are compared.",
                "Every compared setting is the same; each difference is listed.", TestPriority.Medium,
                new[] { open(), Step(BrowserActionType.AssertMatchesProduction, $"Compare response settings with {production}", new { @base = root, production, paths = new[] { "/" }.Concat(sample.Select(PathOf)).Distinct().Take(8).ToList() }) });
        if (site.LowEndLimit is { } lowEnd)
            yield return Test("site:low-end", TestCategory.Performance, "low-end-device", $"The start page loads within {lowEnd.TotalSeconds:0.#}s on a slow phone",
                "The browser's CPU is slowed four times and the connection set to 1.6 Mbps with 150 ms latency, as a low-end phone on a mobile network.",
                $"The start page reaches its load event within {lowEnd.TotalSeconds:0.#}s.", TestPriority.Medium,
                new[] { open(), Step(BrowserActionType.AssertLowEndLoad, "Load the start page as a slow phone", new { @base = root + "/", path = "/", limitMs = (int)lowEnd.TotalMilliseconds }) });
        foreach (var v in site.Versions)
            yield return Test("site:version", TestCategory.Smoke, "build-version", $"The application shows build {v.Value}",
                $"The business rules say build {v.Value} is the one meant to be deployed, and that {v.Path} shows it.",
                $"{v.Path} shows {v.Value}.", TestPriority.High, new[] { open(), Step(BrowserActionType.AssertVersionShown, $"Read {v.Path} for {v.Value}", new { @base = root, path = v.Path, version = v.Value }) });
        foreach (var b in site.Budgets)
            yield return Test("site:page-budget", TestCategory.Performance, "page-budget", "Pages stay within the stated budget",
                "The business rules state a page budget: " + string.Join(", ", new[] { b.Bytes is { } x ? $"{x / 1024} KB" : null, b.Requests is { } q ? $"{q} requests" : null, b.UnusedShare is { } u ? $"at most {Math.Round(u * 100)}% of script unused" : null }.OfType<string>()) + ".",
                "Every page measured is within each stated figure.", TestPriority.Medium,
                new[] { open(), Step(BrowserActionType.AssertPageBudget, $"Weigh {sample.Count} pages", new { pages = sample, maxBytes = b.Bytes, maxRequests = b.Requests, maxUnusedShare = b.UnusedShare }) });
        foreach (var c in site.ClickLimits)
            yield return Test($"site:clicks:{c.Path}", TestCategory.Usability, "click-limit", $"{c.Path} is reached within {c.Clicks} clicks",
                $"The business rules say a person reaches {c.Path} from the start page in at most {c.Clicks} clicks.",
                $"Following the links a person sees, {c.Path} is reached within {c.Clicks} clicks.", TestPriority.Medium,
                new[] { open(), Step(BrowserActionType.AssertReachableWithin, $"Follow visible links from the start page towards {c.Path}", new { @base = root, target = c.Path, clicks = c.Clicks }) });
        if (site.Glossary.Count > 0)
            yield return Test("site:glossary", TestCategory.Usability, "glossary", "Names match the glossary",
                "The business rules give a glossary: " + string.Join("; ", site.Glossary.Select(t => $"\"{t.Right}\", not {string.Join(" or ", t.Wrong.Select(w => $"\"{w}\""))}")) + ".",
                "No page shows a name the glossary rules out.", TestPriority.Low,
                new[] { open(), Step(BrowserActionType.AssertGlossary, $"Read {sample.Count} pages for names the glossary rules out", new { pages = sample, terms = site.Glossary.Select(t => new { right = t.Right, wrong = t.Wrong }) }) });
        if (site.Fonts.Count + site.Colours.Count > 0)
            yield return Test("site:style-guide", TestCategory.Visual, "style-guide", "Only the style guide's fonts and colours are used",
                "The business rules give the approved " + string.Join(" and ", new[] { site.Fonts.Count > 0 ? "fonts " + string.Join(", ", site.Fonts) : null, site.Colours.Count > 0 ? "colours " + string.Join(", ", site.Colours) : null }.OfType<string>()) + ".",
                "Every font and colour in use is approved.", TestPriority.Low,
                new[] { open(), Step(BrowserActionType.AssertStyleGuide, $"Read the computed styles of {sample.Count} pages", new { pages = sample, fonts = site.Fonts, colours = site.Colours }) });
        foreach (var logo in site.Logos)
            yield return Test($"site:logo:{logo}", TestCategory.Visual, "logo", "The logo is neither stretched nor blurred",
                $"The business rules name the logo as {logo}.", "It keeps its own shape and has enough pixels for the size it is drawn at.", TestPriority.Low,
                new[] { open(), Step(BrowserActionType.AssertLogoUndistorted, $"Compare {logo} with its own image", new { @base = root, selector = logo }) });
        foreach (var d in site.Defaults)
            yield return Test($"site:default:{d.Path}:{d.Field}", TestCategory.Functional, "stated-default", $"\"{d.Field}\" on {d.Path} opens as stated",
                $"The business rules say \"{d.Field}\" on {d.Path} opens {(d.Expected.Length == 0 ? "empty" : $"as \"{d.Expected}\"")}.",
                $"The field's value when the screen opens is {(d.Expected.Length == 0 ? "empty" : $"\"{d.Expected}\"")}.", TestPriority.Medium,
                new[] { open(), Step(BrowserActionType.AssertFieldDefault, $"Read \"{d.Field}\" when {d.Path} opens", new { @base = root, path = d.Path, field = d.Field, expected = d.Expected }) });
        if (site.Cookies.Count > 0)
            yield return Test("site:cookie-policy", TestCategory.Security, "cookie-policy", "Only cookies the cookie policy lists are set",
                $"The business rules list the cookies the policy allows: {string.Join(", ", site.Cookies)}.",
                "No cookie outside the list is set while visiting the mapped pages.", TestPriority.Medium,
                new[] { open(), Step(BrowserActionType.AssertCookiesListed, $"Visit {sample.Count} pages and list the cookies set", new { pages = sample, allowed = site.Cookies }) });
        if (site.Services.Count > 0)
            yield return Test("site:third-party", TestCategory.Smoke, "third-party", "The third-party services answer",
                $"The business rules list {site.Services.Count} third-party service{(site.Services.Count == 1 ? "" : "s")} the application depends on.",
                "Each answers with the stated status.", TestPriority.High,
                new[] { open(), Step(BrowserActionType.AssertServicesAnswer, "Call each third-party service", new { services = site.Services.Select(x => new { url = x.Url, status = x.Status }) }) });
    }

    /// <summary>Checks every application gets on its mapped pages, because each reads a fact rather
    /// than a policy. Each one that finds nothing to look at (no table, no video) says so instead
    /// of passing.</summary>
    private static IEnumerable<DesignedTest> General(string root, IReadOnlyList<string> pages, TestingProfile profile,
        Func<DesignedStep> open, Func<object, string> value, SiteExpectations? site)
    {
        var sample = pages.Take(8).ToList();
        DesignedStep Step(BrowserActionType action, string description, object v) => new(action, description, Value: value(v));
        object Pages() => new { pages = sample };
        if (profile.Includes(TestCategory.Accessibility))
        {
            yield return Test("site:focus-not-hidden", TestCategory.Accessibility, "focus-not-obscured", "A focused control is never hidden under a fixed or sticky bar",
                "WCAG 2.4.11. The keyboard is tabbed through up to forty controls on each page that has a fixed or sticky element, and each focused control is checked to be on top.",
                "No focused control is covered by a fixed or sticky bar.", TestPriority.Medium,
                new[] { open(), Step(BrowserActionType.AssertFocusNotHidden, $"Tab through {sample.Count} pages", Pages()) });
            yield return Test("site:media", TestCategory.Accessibility, "media-controls", "Video and audio can be controlled and videos have captions",
                "Each video and audio element on the mapped pages is played muted and paused.", "Each has controls, advances when played, and each video has a captions track.", TestPriority.Low,
                new[] { open(), Step(BrowserActionType.AssertMediaControls, $"Play the media on {sample.Count} pages", Pages()) });
        }
        if (profile.Includes(TestCategory.Performance))
            yield return Test("site:repeated-requests", TestCategory.Performance, "repeated-requests", "No page asks for the same data twice while it loads",
                $"The data calls (fetch and XHR) each of {sample.Count} pages sends while loading are recorded with their timings. A GET sent more than once counts only if it repeats on a second load.",
                "No data call is sent twice; the slowest calls are listed with their timings.", TestPriority.Low,
                new[] { open(), Step(BrowserActionType.AssertNoRepeatedRequests, $"Watch the data calls of {sample.Count} pages", Pages()) });
        if (profile.Includes(TestCategory.Functional))
            yield return Test("site:autofill", TestCategory.Functional, "autofill", "A form filled by a password manager or autofill works as when typed",
                "The first mapped form is filled twice with the same values: typed key by key, then set as a password manager sets them (no keystrokes). Nothing is submitted.",
                "The autofilled form keeps every value, and its submit is enabled whenever typing enables it.", TestPriority.Medium,
                new[] { open(), Step(BrowserActionType.AssertAutofillAccepted, "Fill the first form by typing and as autofill", Pages()) });
        if (profile.Includes(TestCategory.Compatibility))
            yield return Test("site:feature-fallbacks", TestCategory.Compatibility, "feature-fallbacks", "Pages carry on in a browser that lacks a feature they use",
                "Up to four pages are loaded with IntersectionObserver, ResizeObserver, clipboard, share, notifications and service workers missing, and with storage refusing access as in a private window. Each is first loaded as it is, so an error it throws anyway is not counted.",
                "No new script error; one that appears names the missing feature that causes it.", TestPriority.Medium,
                new[] { open(), Step(BrowserActionType.AssertFeatureFallbacks, $"Load {Math.Min(sample.Count, 4)} pages without common browser features", Pages()) });
        if (profile.Includes(TestCategory.Usability))
            yield return Test("site:dead-clicks", TestCategory.Usability, "dead-clicks", "Nothing drawn as clickable does nothing when pressed",
                "On up to six pages, elements outside the real controls that have a pointer cursor, or are underlined in a link colour, are pressed. Anything whose words read as destructive is skipped.",
                "Each one changes the page, navigates, opens a dialog or sends a request. One that does nothing is reported as a possible confusion point.", TestPriority.Low,
                new[] { open(), Step(BrowserActionType.AssertNoDeadClicks, $"Press what looks clickable on {Math.Min(sample.Count, 6)} pages", Pages()) });
        if (profile.Includes(TestCategory.Accessibility))
        {
            var watch = site?.TimeLimitMinutes ?? 30;
            yield return Test("site:time-limit", TestCategory.Accessibility, "time-limit-adjustable", "A session time limit warns before it ends and can be extended",
                $"WCAG 2.2.1. The page's own clock is moved forward a minute at a time for up to {watch} minutes"
                + (site?.TimeLimitMinutes is null ? " (no time-limit was stated, so 30)" : " (the stated time-limit)") + ", watching for a warning and a sign-out.",
                "Before the session ends the page warns, offers a control that extends the time, and pressing it keeps the user signed in. Where nothing happens, there is no verdict.",
                TestPriority.Medium,
                new[] { open(), Step(BrowserActionType.AssertTimeLimitExtendable, $"Watch {sample.FirstOrDefault() ?? "the start page"} for {watch} minutes", new { page = sample.FirstOrDefault(), pages = sample, limitMinutes = watch }) });
        }
        if (profile.Includes(TestCategory.Responsive))
            yield return Test("site:wide-content", TestCategory.Responsive, "wide-content", "Wide tables and charts scroll in their own box on a phone",
                "Each table, chart, canvas and code block is measured in a 390px-wide window.", "Anything wider than the screen sits in a box that scrolls sideways on its own.", TestPriority.Medium,
                new[] { open(), Step(BrowserActionType.AssertWideContentScrolls, $"Measure {sample.Count} pages at 390px", Pages()) });
        if (profile.Includes(TestCategory.Visual))
        {
            yield return Test("site:tables", TestCategory.Visual, "tables", "Tables name every column, align numbers one way and keep cells inside",
                "Each data table on the mapped pages is read cell by cell.", "Every column has a header, each column of numbers is aligned one way, and no cell spills into the next.", TestPriority.Low,
                new[] { open(), Step(BrowserActionType.AssertTablesReadable, $"Read the tables on {sample.Count} pages", Pages()) });
            yield return Test("site:aligned", TestCategory.Visual, "alignment", "Repeated items line up",
                "Three or more repeated items under one parent (rows, cards, fields) are measured: a stacked list shares its left edge and width, items side by side keep one top and one gap.",
                "Every repeated item lines up with its siblings within 2px.", TestPriority.Low,
                new[] { open(), Step(BrowserActionType.AssertRepeatedItemsAligned, $"Measure the repeated items on {sample.Count} pages", Pages()) });
            yield return Test("site:charts", TestCategory.Visual, "charts", "Charts are named, carry a legend for several series and never show an empty frame",
                "Each svg or canvas chart on the mapped pages is read: its accessible name, the colours its series are drawn in, a legend beside it, and whether it draws anything.",
                "Every chart has a name, a chart with two or more series has a legend, and a chart with nothing to draw says why.", TestPriority.Low,
                new[] { open(), Step(BrowserActionType.AssertChartsReadable, $"Read the charts on {sample.Count} pages", Pages()) });
            yield return Test("site:disabled-look", TestCategory.Visual, "state-disabled", "A disabled control looks disabled",
                "Each disabled control is compared with an enabled control of the same kind and class on its page.", "Colour, background, opacity, border or cursor differ.", TestPriority.Low,
                new[] { open(), Step(BrowserActionType.AssertDisabledLooksDisabled, $"Compare disabled and enabled controls on {sample.Count} pages", Pages()) });
        }
        if (profile.Includes(TestCategory.Usability))
            yield return Test("site:spelling", TestCategory.Usability, "spelling", "No word is spelled differently from the way the application spells it elsewhere",
                "The words of headings, labels, buttons, links, messages and placeholders on up to twelve pages are counted. A word seen once or twice that is one letter from a word seen three times as often, and not its plural or tense, is reported. Words stated with spelling allow are accepted.",
                "No such word.", TestPriority.Low,
                new[] { open(), Step(BrowserActionType.AssertSpellingConsistent, $"Read the words on {Math.Min(pages.Count, 12)} pages", new { pages = pages.Take(12).ToList(), approved = site?.ApprovedWords ?? new List<string>() }) });
        if (profile.Includes(TestCategory.Usability))
            yield return Test("site:consistency", TestCategory.Usability, "consistency", "Help, a form's buttons and the shared header stay the same from page to page",
                "WCAG 3.2.6 for help. The mapped pages are compared: where help is, which way round a form's confirm and cancel buttons are, and how each control in the header, navigation and footer is drawn.",
                "Every compared page agrees.", TestPriority.Low,
                new[] { open(), Step(BrowserActionType.AssertConsistentAcrossPages, $"Compare {sample.Count} pages", Pages()) });
        if (profile.Includes(TestCategory.Compatibility))
            yield return Test("site:browser-features", TestCategory.Compatibility, "browser-features", "Downloads, new windows and copy buttons work",
                "Up to three download links, three same-site links opening a new window and two copy buttons per page are used.", "A download delivers a file with content, a new window loads, and a copy button puts text on the clipboard.", TestPriority.Low,
                new[] { open(), Step(BrowserActionType.AssertBrowserFeatures, $"Use the browser features on {sample.Count} pages", Pages()) });
        if (profile.Includes(TestCategory.Exploratory))
        {
            var seed = Seed(root);
            yield return Test("site:seeded-walk", TestCategory.Exploratory, "random-walk", $"A seeded walk over visible links (seed {seed}) meets no error",
                $"Fifteen steps, each following one of the visible same-site links chosen by seed {seed}. Sign-out, delete and file links are never followed, and nothing but links is pressed. The same seed repeats the same walk, so a failure can be reproduced.",
                "No script error and no server error on any page the walk reaches.", TestPriority.Low,
                new[] { open(), Step(BrowserActionType.AssertSeededWalk, $"Walk fifteen links with seed {seed}", new { @base = root + "/", seed, steps = 15 }) });
        }
    }

    /// <summary>A seed from the application's address that is the same in every process:
    /// string.GetHashCode is randomised per process, which would make every run a new walk.</summary>
    public static int Seed(string root)
    {
        unchecked
        {
            var hash = 2166136261u;
            foreach (var c in root.ToLowerInvariant()) hash = (hash ^ c) * 16777619u;
            return (int)(hash % 100000) + 1;
        }
    }

    private static string PathOf(string address) => Uri.TryCreate(address, UriKind.Absolute, out var u) ? u.PathAndQuery : address;

    private static DesignedTest Test(string key, TestCategory category, string technique, string name, string objective, string expected,
        TestPriority priority, IReadOnlyList<DesignedStep> steps) => new()
    {
        Key = key, Name = name, Category = category, Technique = technique, Priority = priority,
        Risk = priority == TestPriority.High ? RiskLevel.High : priority == TestPriority.Low ? RiskLevel.Low : RiskLevel.Medium,
        Objective = objective, Expected = expected, Preconditions = "The application is reachable.",
        Steps = steps, CoverageKeys = new[] { key, $"category:{TestingProfile.CategoryKey(category)}" },
        Tags = new[] { "site" }
    };
}
