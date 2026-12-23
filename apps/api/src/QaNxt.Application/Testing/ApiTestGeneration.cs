using QaNxt.Application.Abstractions;
using QaNxt.Application.Contracts;
using QaNxt.Domain.Applications;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Text;

namespace QaNxt.Application.Testing;

/// <summary>Deterministic API test generation from the observed inventory.
///
/// No model is involved, and that is the design rather than a shortcut. Everything these
/// tests assert is something QA NXT watched the application do: the status it answered, the
/// fields its response carried, whether it refused an unauthenticated caller. A model
/// asked to write the same tests would produce plausible assertions about fields that do
/// not exist, and a suite of plausible assertions is exactly the thing this whole product
/// is trying to replace.
///
/// Three kinds are generated, and each earns its place by being able to fail:
///
///  - **Positive** — the endpoint still answers as it did, with the fields it had. Fails
///    when the endpoint breaks or its response loses a field.
///  - **Unauthenticated** — an endpoint that required credentials still refuses without
///    them. Fails when authorization is removed, which is the failure nobody notices
///    because every signed-in test still passes.
///  - **Not found** — a templated endpoint asked for an identifier that does not exist
///    answers 404 rather than 500 or somebody else's data. Fails on an unhandled lookup
///    and on a missing ownership check.
///
/// Mutating endpoints are skipped unless explicitly asked for. A generated POST changes
/// the application's data, and nobody should receive one by accident.</summary>
public sealed partial class ApiTestService
{
    /// <summary>How much slower than observed a response may be before the generated
    /// positive test complains. Generous on purpose: this is a functional check that the
    /// endpoint still answers, not a performance measurement, and a test that fails
    /// because a laptop was busy teaches a team to ignore it.</summary>
    private const int ResponseTimeMultiple = 10;
    private const int ResponseTimeFloorMs = 2000;

    /// <summary>At most this many field assertions per generated positive test. A test that
    /// asserts forty fields fails for forty reasons and explains none of them.</summary>
    private const int MaxFieldAssertions = 4;

    public async Task<Result<GeneratedApiTests>> GenerateAsync(
        GenerateApiTestsRequest request, CancellationToken ct = default)
    {
        var application = await _db.Applications
            .FirstOrDefaultAsync(a => a.Id == request.ApplicationId, ct);
        if (application is null) return Error.NotFound("The application");

        var query = _db.ApiEndpoints.Where(e => e.ApplicationId == application.Id);
        if (request.ApiEndpointIds is { Length: > 0 })
            query = query.Where(e => request.ApiEndpointIds.Contains(e.Id));

        var endpoints = await query
            .OrderByDescending(e => e.TimesObserved)
            .ToListAsync(ct);

        if (endpoints.Count == 0)
        {
            return Error.Validation(
                "There are no discovered API endpoints for this application. Run discovery first — "
                + "generation writes tests about what the application was observed to do, so it has "
                + "nothing to write about until something has been observed.");
        }

        var notes = new List<string>();
        var created = new List<ApiTestSummary>();
        var skipped = 0;
        var budget = request.MaxTests ?? 200;

        // An endpoint that requires a session is tested through one. Which kind of session
        // depends on the application: a form login means the test needs a browser to sign
        // in, and saying so in the description keeps that visible to whoever reads the test.
        var inheritsSession = application.AuthStrategy is AuthenticationStrategy.FormLogin
            or AuthenticationStrategy.StorageState or AuthenticationStrategy.BearerToken
            or AuthenticationStrategy.BasicAuth or AuthenticationStrategy.TokenLogin;

        var suiteName = request.SuiteName ?? $"{application.Name} — API (generated)";

        foreach (var endpoint in endpoints)
        {
            if (created.Count >= budget)
            {
                notes.Add($"Stopped at {budget} tests. Raise maxTests, or generate for specific endpoints.");
                break;
            }

            if (ApiRequestValidator.MutatingMethods.Contains(endpoint.Method.ToUpperInvariant())
                && !request.IncludeMutating)
            {
                skipped++;
                notes.Add($"{endpoint.Method} {endpoint.UrlTemplate}: skipped because it changes data. "
                    + "Pass includeMutating to generate a test for it, and read it before running it.");
                continue;
            }

            var shape = ApiSchemaShape.Infer(endpoint.ResponseSampleJson);
            var status = endpoint.LastStatusCode ?? 200;

            if (request.IncludePositive)
            {
                var test = await GenerateOneAsync(
                    request, application, suiteName,
                    PositiveTest(endpoint, shape, status, inheritsSession), ct);
                if (test.IsSuccess) created.Add(test.Value!);
                else notes.Add($"{endpoint.Method} {endpoint.UrlTemplate} (positive): {test.Error!.Message}");
            }

            if (request.IncludeUnauthenticated && endpoint.RequiresAuthentication && created.Count < budget)
            {
                var test = await GenerateOneAsync(
                    request, application, suiteName, UnauthenticatedTest(endpoint), ct);
                if (test.IsSuccess) created.Add(test.Value!);
                else notes.Add($"{endpoint.Method} {endpoint.UrlTemplate} (unauthenticated): {test.Error!.Message}");
            }

            if (request.IncludeUnauthenticated && endpoint.RequiresAuthentication)
                foreach (var plan in TokenTests(endpoint, application.AuthStrategy, request.ExpiredTokenSecret, request.WrongScopeTokenSecret))
                {
                    if (created.Count >= budget) break;
                    var test = await GenerateOneAsync(request, application, suiteName, plan, ct);
                    if (test.IsSuccess) created.Add(test.Value!);
                    else notes.Add($"{endpoint.Method} {endpoint.UrlTemplate} ({plan.Item1}): {test.Error!.Message}");
                }

            if (request.IncludeNotFound && HasPathPlaceholder(endpoint.UrlTemplate) && created.Count < budget)
            {
                var test = await GenerateOneAsync(
                    request, application, suiteName,
                    NotFoundTest(endpoint, inheritsSession), ct);
                if (test.IsSuccess) created.Add(test.Value!);
                else notes.Add($"{endpoint.Method} {endpoint.UrlTemplate} (not found): {test.Error!.Message}");
            }

            // API-018: a list that takes paging, sorting or filtering parameters is asked what
            // those parameters promise. Reads only, so no authorisation is needed.
            {
                var (listChecks, listNotes) = ApiListChecks.Plan(endpoint, inheritsSession);
                notes.AddRange(listNotes);
                foreach (var check in listChecks)
                {
                    if (created.Count >= budget) break;
                    var test = await CreateAsync(new CreateApiTestRequest(
                        ProjectId: application.ProjectId, ApplicationId: application.Id, TestSuiteId: request.TestSuiteId,
                        SuiteName: suiteName, Name: check.Name, Objective: check.Objective, Priority: TestPriority.Medium,
                        Risk: RiskLevel.Medium, Tags: "api,generated,list", RequirementReference: null, Steps: check.Steps), ct);
                    if (test.IsSuccess) created.Add(test.Value!);
                    else notes.Add($"{check.Name}: {test.Error!.Message}");
                }
            }

            // Writes only reach here when the caller authorised them, so these send the body
            // discovery saw with one thing wrong, and ask the endpoint to answer cleanly.
            if (ApiRequestValidator.MutatingMethods.Contains(endpoint.Method.ToUpperInvariant()))
            {
                foreach (var plan in WriteRobustnessTests(endpoint, inheritsSession))
                {
                    if (created.Count >= budget) break;
                    var test = await CreateAsync(new CreateApiTestRequest(
                        ProjectId: application.ProjectId, ApplicationId: application.Id, TestSuiteId: request.TestSuiteId,
                        SuiteName: suiteName, Name: plan.Item1, Objective: plan.Item2, Priority: plan.Item3,
                        Risk: RiskLevel.Medium, Tags: plan.Item4, RequirementReference: null, Steps: plan.Item5), ct);
                    if (test.IsSuccess) created.Add(test.Value!);
                    else notes.Add($"{endpoint.Method} {endpoint.UrlTemplate} ({plan.Item1}): {test.Error!.Message}");
                }
            }
        }

        // API-021: with changes allowed, each resource whose pieces discovery saw is taken
        // through its whole life in one test.
        if (request.IncludeMutating)
        {
            var (chains, chainNotes) = ApiResourceChains.Plan(endpoints, inheritsSession);
            notes.AddRange(chainNotes);
            foreach (var chain in chains)
            {
                if (created.Count >= budget) break;
                var test = await CreateAsync(new CreateApiTestRequest(
                    ProjectId: application.ProjectId, ApplicationId: application.Id, TestSuiteId: request.TestSuiteId,
                    SuiteName: suiteName, Name: chain.Name, Objective: chain.Objective, Priority: TestPriority.High,
                    Risk: RiskLevel.High, Tags: "api,generated,workflow,crud", RequirementReference: null, Steps: chain.Steps), ct);
                if (test.IsSuccess) created.Add(test.Value!);
                else notes.Add($"{chain.Name}: {test.Error!.Message}");
            }
        }

        if (created.Count == 0)
        {
            return Error.Validation(
                "No API tests could be generated from these endpoints. "
                + string.Join(" ", notes.Take(5)));
        }

        var suiteId = created[0].TestSuiteId;

        await _audit.LogAsync(AuditAction.TestCaseCreated, "TestSuite", suiteId,
            $"{Say.Count(created.Count, "API test")} generated from {Say.Count(endpoints.Count, "observed endpoint")} "
            + $"for {application.Name}.",
            projectId: application.ProjectId, ct: ct);

        return Result<GeneratedApiTests>.Success(new GeneratedApiTests(
            suiteId, created[0].TestSuiteName, endpoints.Count, skipped, created.Count, created, notes));
    }

    /// <summary>Stores one generated test through the ordinary authoring path, so a
    /// generated test is validated exactly as a hand-written one is. A generator that
    /// bypassed validation would be the one place tests that cannot fail could still get
    /// in.</summary>
    private Task<Result<ApiTestSummary>> GenerateOneAsync(
        GenerateApiTestsRequest request, Domain.Applications.Application application,
        string suiteName, (string Name, string Objective, TestPriority Priority, string Tags,
            ApiTestStepRequest Step) plan,
        CancellationToken ct)
        => CreateAsync(new CreateApiTestRequest(
            ProjectId: application.ProjectId,
            ApplicationId: application.Id,
            TestSuiteId: request.TestSuiteId,
            SuiteName: suiteName,
            Name: plan.Name,
            Objective: plan.Objective,
            Priority: plan.Priority,
            Risk: plan.Priority == TestPriority.Critical ? RiskLevel.Critical : RiskLevel.Medium,
            Tags: plan.Tags,
            RequirementReference: null,
            Steps: new[] { plan.Step }), ct);

    public static (string, string, TestPriority, string, ApiTestStepRequest) PositiveTest(
        ApiEndpoint endpoint, ApiSchemaShape? shape, int status, bool inheritsSession)
    {
        var assertions = new List<ApiAssertionRequest>
        {
            new(AssertionType.HttpStatusEquals, status.ToString(),
                Description: $"The endpoint still answers {status}, as it did when it was observed"),
            new(AssertionType.ResponseTimeUnderMs, ResponseTimeLimit(endpoint).ToString(),
                Description: $"The response arrives within {ResponseTimeLimit(endpoint)}ms "
                    + $"(ten times the {endpoint.AverageDurationMs}ms observed, floored at {ResponseTimeFloorMs}ms)")
        };

        // A failure answered as 200 passes every status check. Asked only where the response
        // discovery saw reported nothing of the kind, so an endpoint whose ordinary answer
        // carries an "error" field is not failed for doing what it always did.
        if (status is >= 200 and <= 299 && ResponseErrorMarker.IsCleanObject(endpoint.ResponseSampleJson))
            assertions.Add(new(AssertionType.ResponseCarriesNoError,
                Description: "A successful response does not report a failure in its body (a GraphQL errors list, success: false, an error field)"));

        foreach (var path in AssertablePaths(shape).Take(MaxFieldAssertions))
        {
            assertions.Add(new ApiAssertionRequest(
                AssertionType.ResponseJsonPathExists, Subject: path,
                Description: $"\"{path}\" is still present in the response"));
        }

        var mode = endpoint.RequiresAuthentication && inheritsSession
            ? ApiAuthMode.InheritSession
            : ApiAuthMode.None;

        return (
            $"{endpoint.Method} {endpoint.UrlTemplate} answers as observed",
            $"The endpoint answers {status} with the fields it carried when discovery saw it "
            + $"{Say.Count(endpoint.TimesObserved, "time")}."
            + (mode == ApiAuthMode.InheritSession
                ? " Runs through a signed-in session, so it needs a browser to sign in."
                : string.Empty),
            endpoint.RequiresAuthentication ? TestPriority.High : TestPriority.Medium,
            "api,generated,smoke",
            new ApiTestStepRequest(
                $"{endpoint.Method} {endpoint.UrlTemplate}",
                new ApiRequestDescriptor
                {
                    Method = endpoint.Method,
                    Path = PathOf(endpoint.SampleUrl, endpoint.UrlTemplate),
                    Auth = new ApiAuthDescriptor { Mode = mode }
                },
                assertions));
    }

    private static (string, string, TestPriority, string, ApiTestStepRequest) UnauthenticatedTest(
        ApiEndpoint endpoint)
    {
        return (
            $"{endpoint.Method} {endpoint.UrlTemplate} refuses an unauthenticated caller",
            "The endpoint was observed to require authentication. This asserts it still does. "
            + "Authorization being removed is the failure nobody notices, because every "
            + "signed-in test carries on passing.",
            TestPriority.Critical,
            "api,generated,security",
            new ApiTestStepRequest(
                $"{endpoint.Method} {endpoint.UrlTemplate} with no credentials",
                new ApiRequestDescriptor
                {
                    Method = endpoint.Method,
                    Path = PathOf(endpoint.SampleUrl, endpoint.UrlTemplate),
                    Auth = new ApiAuthDescriptor { Mode = ApiAuthMode.None },
                    // The refusal is the expected result, so it must not also be the failure.
                    FailOnErrorStatus = false
                },
                new[]
                {
                    new ApiAssertionRequest(
                        AssertionType.ResponseStatusIn, "401,403",
                        Description: "The endpoint refuses a caller with no credentials")
                }));
    }

    private static readonly System.Text.RegularExpressions.Regex SecretName = new(@"^[A-Za-z0-9_.-]{1,100}$");

    /// <summary>
    /// API-014: an endpoint that requires authentication refuses a token that is not good for it.
    /// <list type="bullet">
    /// <item>A token the run makes up, for an application that signs in with tokens. Sent in a
    /// request context of its own, with no cookies, so a session cannot carry it.</item>
    /// <item>An expired token and a wrong-scope token, each only when the owner names the secret
    /// holding one: only the application can issue them, and a forged one would test the
    /// forgery, not the application.</item>
    /// </list>
    /// A token that answers 200 is the defect; 401 or 403 is the refusal.
    /// </summary>
    public static IEnumerable<(string, string, TestPriority, string, ApiTestStepRequest)> TokenTests(
        ApiEndpoint endpoint, AuthenticationStrategy strategy, string? expiredSecret, string? wrongScopeSecret)
    {
        var kinds = new List<(string Kind, string Token, string Why)>();
        if (strategy is AuthenticationStrategy.BearerToken or AuthenticationStrategy.TokenLogin)
            kinds.Add(("a made-up token", "${unique:notAToken}", "A token that was never issued must be refused like no token at all; one that is accepted means the endpoint checks that a token is present, not that it is real."));
        if (expiredSecret is { } e && SecretName.IsMatch(e))
            kinds.Add(("an expired token", "${secret:" + e + "}", "A token past its expiry must be refused. One that still works lets a leaked or old token act for its owner indefinitely."));
        if (wrongScopeSecret is { } w && SecretName.IsMatch(w))
            kinds.Add(("a token without the scope", "${secret:" + w + "}", "A real token for an account or scope that should not reach this endpoint must be refused. One that is accepted means the token is checked and its permissions are not."));
        foreach (var (kind, token, why) in kinds)
            yield return (
                $"{endpoint.Method} {endpoint.UrlTemplate} refuses {kind}",
                why, TestPriority.Critical, "api,generated,security,token",
                new ApiTestStepRequest($"{endpoint.Method} {endpoint.UrlTemplate} with {kind}", new ApiRequestDescriptor
                {
                    Method = endpoint.Method,
                    Path = PathOf(endpoint.SampleUrl, endpoint.UrlTemplate),
                    Body = endpoint.RequestSampleJson,
                    ContentType = endpoint.RequestSampleJson is null ? null : "application/json",
                    Auth = new ApiAuthDescriptor { Mode = ApiAuthMode.Bearer, Token = token },
                    FailOnErrorStatus = false
                }, new[] { new ApiAssertionRequest(AssertionType.ResponseStatusIn, "401,403", Description: $"The endpoint refuses {kind}") }));
    }

    private static (string, string, TestPriority, string, ApiTestStepRequest) NotFoundTest(
        ApiEndpoint endpoint, bool inheritsSession)
    {
        // A deliberately absent identifier. Not a random one: a test has to be reproducible,
        // and a value that could conceivably exist would make the test's own meaning depend
        // on the application's data.
        const string Absent = "qanxt-nonexistent-0000";
        var path = NotFoundPath(endpoint, Absent);

        var mode = endpoint.RequiresAuthentication && inheritsSession
            ? ApiAuthMode.InheritSession
            : ApiAuthMode.None;

        return (
            $"{endpoint.Method} {endpoint.UrlTemplate} answers 404 for an identifier that does not exist",
            "An identifier nothing owns should produce a not-found, not a server error and not "
            + "another customer's data. This fails on an unhandled lookup and on a missing "
            + "ownership check.",
            TestPriority.High,
            "api,generated,negative",
            new ApiTestStepRequest(
                $"{endpoint.Method} {path}",
                new ApiRequestDescriptor
                {
                    Method = endpoint.Method,
                    Path = path,
                    Auth = new ApiAuthDescriptor { Mode = mode },
                    FailOnErrorStatus = false
                },
                new[]
                {
                    new ApiAssertionRequest(
                        AssertionType.ResponseStatusIn, "400,404",
                        Description: "An identifier that does not exist produces a not-found, "
                            + "not a server error")
                }));
    }

    /// <summary>Most fields left out of one request, so a wide body does not crowd out every
    /// other endpoint's tests.</summary>
    private const int MaxMissingFieldTests = 6;

    /// <summary>
    /// The body discovery saw, sent with one thing wrong: a field left out, the wrong content
    /// type, or the same write twice. Which fields are required, and whether text/plain is
    /// accepted, are the application's decisions, so these ask only that it answers cleanly —
    /// refused or accepted, never a server error. A repeated PUT or DELETE is asked what HTTP
    /// promises: that doing it again changes nothing, so the second answer is a success or
    /// "already gone", not a crash or a conflict the first did not have.
    /// </summary>
    public static IEnumerable<(string, string, TestPriority, string, IReadOnlyList<ApiTestStepRequest>)> WriteRobustnessTests(
        ApiEndpoint endpoint, bool inheritsSession)
    {
        var mode = endpoint.RequiresAuthentication && inheritsSession ? ApiAuthMode.InheritSession : ApiAuthMode.None;
        var path = PathOf(endpoint.SampleUrl, endpoint.UrlTemplate);
        var method = endpoint.Method.ToUpperInvariant();
        ApiRequestDescriptor Request(string? body, string? contentType) => new()
        {
            Method = endpoint.Method, Path = path, Body = body, ContentType = contentType,
            Auth = new ApiAuthDescriptor { Mode = mode }, FailOnErrorStatus = false
        };
        var cleanly = new ApiAssertionRequest(AssertionType.ResponseStatusIn, "200-499",
            Description: "The endpoint refuses or accepts it cleanly, never with a server error");

        System.Text.Json.Nodes.JsonObject? sample = null;
        try { sample = System.Text.Json.Nodes.JsonNode.Parse(endpoint.RequestSampleJson ?? string.Empty) as System.Text.Json.Nodes.JsonObject; }
        catch (System.Text.Json.JsonException) { sample = null; }

        if (sample is not null && sample.Count > 0)
        {
            foreach (var name in sample.Select(p => p.Key).Take(MaxMissingFieldTests).ToList())
            {
                var without = (System.Text.Json.Nodes.JsonObject)sample.DeepClone();
                without.Remove(name);
                yield return ($"{endpoint.Method} {endpoint.UrlTemplate} without \"{name}\" answers cleanly",
                    $"The body discovery saw, with \"{name}\" left out. Whether it is required is the application's decision; "
                    + "a server error for a missing field is not.",
                    TestPriority.Medium, "api,generated,negative",
                    new[] { new ApiTestStepRequest($"{endpoint.Method} {endpoint.UrlTemplate} without {name}",
                        Request(without.ToJsonString(), "application/json"), new[] { cleanly }) });
            }

            yield return ($"{endpoint.Method} {endpoint.UrlTemplate} sent as plain text answers cleanly",
                "The same JSON body labelled text/plain. The expected answer is 415 or 400; accepting it is the application's "
                + "choice, and a server error is a defect.",
                TestPriority.Low, "api,generated,negative",
                new[] { new ApiTestStepRequest($"{endpoint.Method} {endpoint.UrlTemplate} as text/plain",
                    Request(sample.ToJsonString(), "text/plain"), new[] { cleanly }) });
        }

        if (method is "PUT" or "DELETE")
        {
            var body = method == "PUT" ? sample?.ToJsonString() : null;
            if (method == "PUT" && body is null) yield break;
            var again = new ApiAssertionRequest(AssertionType.ResponseStatusIn, method == "DELETE" ? "2xx,404,410" : "2xx",
                Description: method == "DELETE"
                    ? "Deleting it again is a success or \"already gone\", not a server error"
                    : "Putting the same thing again succeeds, as the first did");
            yield return ($"{endpoint.Method} {endpoint.UrlTemplate} twice is the same as once",
                $"{method} is idempotent by definition: the same request twice must leave the same state and answer as it did. "
                + "A crash or a conflict on the second is an endpoint that is not.",
                TestPriority.Medium, "api,generated,reliability",
                new[]
                {
                    new ApiTestStepRequest($"{endpoint.Method} {endpoint.UrlTemplate} the first time",
                        Request(body, body is null ? null : "application/json"), new[] { cleanly }),
                    new ApiTestStepRequest($"{endpoint.Method} {endpoint.UrlTemplate} again",
                        Request(body, body is null ? null : "application/json"), new[] { again })
                });
        }
    }

    private static int ResponseTimeLimit(ApiEndpoint endpoint) =>
        Math.Max(ResponseTimeFloorMs, endpoint.AverageDurationMs * ResponseTimeMultiple);

    /// <summary>Response paths worth asserting on, in the assertion grammar.
    ///
    /// Shallow scalars first: <c>accounts[0].id</c> tells someone more when it fails than
    /// <c>data.meta.pagination.links.next.href</c>, and a shallow path is also the one most
    /// likely to be part of the endpoint's actual contract rather than an incidental
    /// detail. Structural paths are skipped — asserting that an object is an object is not
    /// a test.</summary>
    private static IEnumerable<string> AssertablePaths(ApiSchemaShape? shape)
    {
        if (shape is null) return Array.Empty<string>();

        return shape.Fields
            .Where(field => field.Value is not ("object" or "array" or "null" or "unknown"))
            .Where(field => field.Key != "$" && !field.Key.Contains("['", StringComparison.Ordinal))
            .Select(field => ToAssertionPath(field.Key))
            .Where(path => path.Length > 0)
            .OrderBy(path => path.Count(c => c == '.'))
            .ThenBy(path => path.Length)
            .ToList();
    }

    /// <summary>Converts a shape path to an assertion path: <c>$.accounts[].id</c> becomes
    /// <c>accounts[0].id</c>. The shape folds every array element into one entry; an
    /// assertion has to name a specific one, and the first is the only one a response is
    /// guaranteed to have if it has any.</summary>
    private static string ToAssertionPath(string shapePath)
    {
        var path = shapePath.StartsWith("$.", StringComparison.Ordinal) ? shapePath[2..] : shapePath;
        return path.Replace("[]", "[0]", StringComparison.Ordinal);
    }

    /// <summary>
    /// The address with every identifier in its path replaced by one nothing owns. Built from the
    /// template, never from the observed sample: the sample is the address of a record that
    /// exists, so substituting into it changed nothing, the test asked for a real record, got
    /// 200 and filed "answers 200 for an identifier that does not exist" against an application
    /// behaving correctly. The sample's query is kept, so the request differs only in the
    /// identifier.
    /// </summary>
    public static string NotFoundPath(ApiEndpoint endpoint, string absent)
    {
        var templatePath = TemplatePath(endpoint.UrlTemplate);
        var sample = PathOf(endpoint.SampleUrl, endpoint.UrlTemplate);
        var query = sample.Contains('?') ? sample[sample.IndexOf('?')..] : "";
        return SubstitutePlaceholders(templatePath, absent) + query;
    }

    /// <summary>A placeholder in the path names a record; one in the query (<c>page={v}</c>) is a
    /// parameter value, and replacing it with an absent identifier tests nothing about lookup.</summary>
    public static bool HasPathPlaceholder(string template) =>
        System.Text.RegularExpressions.Regex.IsMatch(TemplatePath(template), @"\{[^}]+\}");

    private static string TemplatePath(string template)
    {
        var path = template;
        var scheme = path.IndexOf("://", StringComparison.Ordinal);
        if (scheme >= 0) { var slash = path.IndexOf('/', scheme + 3); path = slash < 0 ? "/" : path[slash..]; }
        var q = path.IndexOf('?');
        if (q >= 0) path = path[..q];
        return path.StartsWith('/') ? path : "/" + path;
    }

    private static string SubstitutePlaceholders(string path, string value) =>
        System.Text.RegularExpressions.Regex.Replace(path, @"\{[^}]+\}", value);

    /// <summary>The request path to use: the observed sample URL's path when there is one,
    /// because it has real identifiers in it and will therefore actually resolve. The
    /// template is the fallback, and a template with placeholders left in is what the
    /// not-found test wants anyway.</summary>
    private static string PathOf(string sampleUrl, string template)
    {
        if (!string.IsNullOrWhiteSpace(sampleUrl) && Uri.TryCreate(sampleUrl, UriKind.Absolute, out var uri))
        {
            return uri.PathAndQuery;
        }
        return template.StartsWith('/') ? template : $"/{template}";
    }
}
