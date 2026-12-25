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
        IReadOnlyList<string>? socketPaths = null, IReadOnlyList<string>? socketPages = null)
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
