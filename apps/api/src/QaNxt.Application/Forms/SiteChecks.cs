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
