using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Contracts;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using QaNxt.Application.Text;

namespace QaNxt.Application.Testing;

public sealed record ApiDocumentRequest(string Document);

public sealed record GenerateFromApiDocumentRequest(
    string Document, Guid? TestSuiteId = null, string? SuiteName = null, bool IncludeMutating = false, int? MaxTests = null);

/// <summary>What happened to one documented operation.</summary>
public sealed record ApiDocumentOperationOutcome(string Method, string Path, string? Name, int TestsCreated, string? SkippedBecause);

public sealed record ApiDocumentTests(
    string Format, string? Title, int OperationsDocumented, int OperationsTested, int TestsCreated,
    Guid? TestSuiteId, IReadOnlyList<ApiDocumentOperationOutcome> Operations, IReadOnlyList<string> Notes);

public sealed partial class ApiTestService
{
    public async Task<Result<ApiDocumentComparison>> CompareDocumentAsync(Guid applicationId, ApiDocumentRequest request, CancellationToken ct = default)
    {
        var application = await _db.Applications.AsNoTracking().FirstOrDefaultAsync(a => a.Id == applicationId, ct);
        if (application is null) return Error.NotFound("The application");
        ApiDocumentModel document;
        try { document = ApiDocument.Parse(request.Document); }
        catch (FormatException e) { return Error.Validation(e.Message); }
        var observed = await _db.ApiEndpoints.AsNoTracking().Where(e => e.ApplicationId == applicationId)
            .Select(e => new ObservedEndpoint(e.Id, e.Method, e.UrlTemplate, e.ResponseContentType, e.TimesObserved)).ToListAsync(ct);
        return Result<ApiDocumentComparison>.Success(ApiDocumentComparer.Compare(document, observed));
    }

    /// <summary>
    /// A test for every documented operation that can be tested from the document alone, and the
    /// reason for every one that cannot (API-001).
    /// </summary>
    /// <remarks>
    /// The positive test expects the success status the document declares, and checks the fields
    /// its example carries. An operation that requires authentication also gets a test that it
    /// refuses a caller with none, and a templated one a test that an identifier nothing owns is a
    /// not-found. Writes are left out unless asked for, as with observed endpoints. An operation
    /// with a path parameter the document gives no example for is skipped, because an invented
    /// identifier tests nothing but a 404.
    /// </remarks>
    public async Task<Result<ApiDocumentTests>> GenerateFromDocumentAsync(Guid applicationId, GenerateFromApiDocumentRequest request, CancellationToken ct = default)
    {
        var application = await _db.Applications.AsNoTracking().FirstOrDefaultAsync(a => a.Id == applicationId, ct);
        if (application is null) return Error.NotFound("The application");
        ApiDocumentModel document;
        try { document = ApiDocument.Parse(request.Document); }
        catch (FormatException e) { return Error.Validation(e.Message); }
        if (document.Operations.Count == 0) return Error.Validation("The document declares no operations.");
        if (!Uri.TryCreate(application.BaseUrl, UriKind.Absolute, out var baseUri))
            return Error.Validation("The application has no base address, so the documented paths have nowhere to be sent.");
        var origin = $"{baseUri.Scheme}://{baseUri.Authority}";

        var inheritsSession = application.AuthStrategy is AuthenticationStrategy.FormLogin
            or AuthenticationStrategy.StorageState or AuthenticationStrategy.BearerToken
            or AuthenticationStrategy.BasicAuth or AuthenticationStrategy.TokenLogin;
        var suiteName = request.SuiteName ?? $"{application.Name} — API ({document.Title ?? document.Format})";
        var budget = request.MaxTests ?? 200;
        var outcomes = new List<ApiDocumentOperationOutcome>();
        var created = new List<ApiTestSummary>();
        var notes = new List<string>(document.Notes);
        Guid? suiteId = request.TestSuiteId;

        foreach (var op in document.Operations)
        {
            string? skip = null;
            if (created.Count >= budget) skip = $"the limit of {budget} tests was reached first";
            else if ((op.Writes ?? ApiRequestValidator.MutatingMethods.Contains(op.Method)) && !request.IncludeMutating)
                skip = "it changes data; allow writes to generate a test for it, and read the test before running it";
            else if (op.SamplePath is null)
                skip = $"the document gives no example for {op.MissingExample}, and an invented one would test nothing but {(op.Path.Contains('{') ? "a 404" : "an error")}";
            else if (op.ExpectedStatus is null)
                skip = "the document declares no success response, so there is nothing a test could expect";
            if (skip is not null) { outcomes.Add(new(op.Method, op.Path, op.Name, 0, skip)); continue; }

            var plans = new List<(string Name, string Objective, TestPriority Priority, string Tags, ApiTestStepRequest Step)>
            {
                DocumentedPositiveTest(op, document, inheritsSession)
            };
            var endpoint = new Domain.Applications.ApiEndpoint
            {
                Method = op.Method, UrlTemplate = op.Path, SampleUrl = origin + op.SamplePath,
                RequiresAuthentication = op.RequiresAuthentication, TimesObserved = 0
            };
            if (op.RequiresAuthentication) plans.Add(UnauthenticatedTest(endpoint));
            if (HasPathPlaceholder(op.Path) && op.Method == "GET") plans.Add(NotFoundTest(endpoint, inheritsSession));
            plans.AddRange(SchemaViolationTests(op, inheritsSession));

            var made = 0;
            foreach (var plan in plans)
            {
                if (created.Count >= budget) break;
                var test = await CreateAsync(new CreateApiTestRequest(
                    ProjectId: application.ProjectId, ApplicationId: application.Id, TestSuiteId: suiteId, SuiteName: suiteName,
                    Name: plan.Name, Objective: plan.Objective, Priority: plan.Priority,
                    Risk: plan.Priority == TestPriority.Critical ? RiskLevel.Critical : RiskLevel.Medium,
                    Tags: plan.Tags + ",api-document", RequirementReference: null, Steps: new[] { plan.Step }), ct);
                if (test.IsSuccess) { created.Add(test.Value!); suiteId ??= test.Value!.TestSuiteId; made++; }
                else notes.Add($"{op.Method} {op.Path} ({plan.Name}): {test.Error!.Message}");
            }
            outcomes.Add(new(op.Method, op.Path, op.Name, made, made == 0 ? "no test could be stored; see the notes" : null));
        }

        if (created.Count > 0)
            await _audit.LogAsync(AuditAction.TestCaseCreated, "TestSuite", suiteId!.Value,
                $"{Say.Count(created.Count, "API test")} generated from {Say.Count(document.Operations.Count, "documented operation")} ({document.Format}) for {application.Name}.",
                projectId: application.ProjectId, ct: ct);

        return Result<ApiDocumentTests>.Success(new ApiDocumentTests(document.Format, document.Title, document.Operations.Count,
            outcomes.Count(o => o.TestsCreated > 0), created.Count, suiteId, outcomes, notes));
    }

    /// <summary>
    /// API-006: one request per value the schema forbids, each expected to be refused with a
    /// 4xx. Accepting it (2xx) is the defect a schema exists to prevent, and a 5xx is the server
    /// failing on input it should have validated. A write reaches here only when writes were
    /// allowed, because an out-of-range value that is accepted is also stored.
    /// </summary>
    public static IEnumerable<(string Name, string Objective, TestPriority Priority, string Tags, ApiTestStepRequest Step)> SchemaViolationTests(
        ApiDocumentOperation op, bool inheritsSession)
    {
        var mode = op.RequiresAuthentication && inheritsSession ? ApiAuthMode.InheritSession : ApiAuthMode.None;
        foreach (var v in op.Violations ?? Array.Empty<RequestViolation>())
        {
            var shown = v.Value.Length > 24 ? v.Value[..21] + "…" : v.Value;
            yield return (
                $"{op.Method} {op.Path} refuses {v.Field}={shown}",
                $"The schema says {v.Field} must be {v.Rule}. Sent {shown} with everything else as the document's example, the "
                + "request must be refused with a 4xx: accepted, the value is stored; a 5xx, it reached code that did not expect it.",
                TestPriority.Medium, "api,generated,documented,negative",
                new ApiTestStepRequest($"Send {v.Field}={shown}", new ApiRequestDescriptor
                {
                    Method = op.Method, Path = v.SamplePath ?? op.SamplePath!, Body = v.Body ?? op.RequestExampleJson,
                    ContentType = (v.Body ?? op.RequestExampleJson) is null ? null : op.RequestContentType ?? "application/json",
                    Headers = op.Headers is null ? null : new Dictionary<string, string>(op.Headers),
                    Auth = new ApiAuthDescriptor { Mode = mode }, FailOnErrorStatus = false
                }, new[] { new ApiAssertionRequest(AssertionType.ResponseStatusIn, "400-499", Description: $"A {v.Field} that is not {v.Rule} is refused") }));
        }
    }

    private static (string, string, TestPriority, string, ApiTestStepRequest) DocumentedPositiveTest(
        ApiDocumentOperation op, ApiDocumentModel document, bool inheritsSession)
    {
        var status = op.ExpectedStatus!.Value;
        var shape = ApiSchemaShape.Infer(op.ResponseExampleJson);
        var assertions = new List<ApiAssertionRequest>
        {
            new(AssertionType.HttpStatusEquals, status.ToString(), Description: $"The endpoint answers {status}, as the document declares"),
            new(AssertionType.ResponseTimeUnderMs, ResponseTimeFloorMs.ToString(),
                Description: $"The response arrives within {ResponseTimeFloorMs}ms (nothing was observed, so the floor applies)")
        };
        if (op.ResponseIsJson)
            assertions.Add(new(AssertionType.ResponseJsonPathExists, Subject: "$",
                Description: "The response is JSON, as the document declares (an HTML page answering every address fails this)"));
        if (ResponseErrorMarker.IsCleanObject(op.ResponseExampleJson))
            assertions.Add(new(AssertionType.ResponseCarriesNoError, Description: "A successful response does not report a failure in its body"));
        foreach (var path in AssertablePaths(shape).Take(MaxFieldAssertions))
            assertions.Add(new(AssertionType.ResponseJsonPathExists, Subject: path, Description: $"\"{path}\" is present, as the document's example shows"));
        foreach (var rule in op.ResponseRules ?? Array.Empty<SchemaFieldRule>())
        {
            if (rule.Types.Count > 0)
                assertions.Add(new(AssertionType.ResponseJsonPathType, string.Join('|', rule.Types), rule.Path,
                    Description: $"\"{rule.Path}\" is {string.Join(" or ", rule.Types.Where(t => t != "absent"))}"
                        + (rule.Types.Contains("absent") ? " where present" : ", and present") + ", as the schema declares"));
            if (rule.Enum is { } values)
                assertions.Add(new(AssertionType.ResponseJsonPathMatches, "^(?:" + string.Join('|', values.Select(System.Text.RegularExpressions.Regex.Escape)) + ")$", rule.Path,
                    Description: $"\"{rule.Path}\" is one of the values the schema lists"));
        }
        foreach (var path in op.RequiredJsonPaths ?? Array.Empty<string>())
            assertions.Add(new(AssertionType.ResponseJsonPathExists, Subject: path, Description: $"\"{path}\" is present and not null, as the schema declares it non-null"));
        if (op.ResponseMustContain is { Length: > 0 } text)
            assertions.Add(new(AssertionType.ResponseBodyContains, text, Description: $"The answer carries \"{text}\", the response the document declares (a fault does not)"));
        var mode = op.RequiresAuthentication && inheritsSession ? ApiAuthMode.InheritSession : ApiAuthMode.None;
        var source = document.Title is null ? $"the {document.Format} document" : $"\"{document.Title}\"";
        return (
            $"{op.Method} {op.Path} answers as documented",
            $"{source} declares {op.Method} {op.Path}{(op.Name is null ? "" : $" ({op.Name})")} answering {status}. "
            + (shape is null ? "It gives no response example, so only the status is checked." : "The fields its example carries are checked.")
            + (mode == ApiAuthMode.InheritSession ? " Runs through a signed-in session." : ""),
            op.RequiresAuthentication ? TestPriority.High : TestPriority.Medium,
            "api,generated,documented",
            new ApiTestStepRequest($"{op.Method} {op.Path}", new ApiRequestDescriptor
            {
                Method = op.Method,
                Path = op.SamplePath!,
                Body = op.RequestExampleJson,
                ContentType = op.RequestExampleJson is null ? null : op.RequestContentType ?? "application/json",
                Headers = op.Headers is null ? null : new Dictionary<string, string>(op.Headers),
                Auth = new ApiAuthDescriptor { Mode = mode }
            }, assertions));
    }
}
