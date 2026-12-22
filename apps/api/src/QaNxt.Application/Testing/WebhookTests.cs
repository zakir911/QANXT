using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Contracts;
using QaNxt.Application.Text;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;

namespace QaNxt.Application.Testing;

/// <summary>How the provider signs a delivery. The key lives in the environment's secrets under
/// <paramref name="SecretName"/>; only the name is stored.</summary>
public sealed record WebhookSignatureSpec(string Header, string SecretName, string Algorithm = "hmacSha256", string? Prefix = null, string? Encoding = null);

/// <summary>Where a delivery's effect can be read: a GET path and the JSON path of a value each
/// delivery changes (a total paid, a count), so a repeat would show. <paramref name="FinalStateJsonPath"/>
/// is the value two events in sequence leave behind (a status), for the out-of-order test; it
/// defaults to <paramref name="JsonPath"/>.</summary>
public sealed record WebhookEffectSpec(string ReadPath, string JsonPath, string? FinalStateJsonPath = null);

/// <summary>
/// A webhook the application receives, described by its owner. <c>{{event}}</c> in a payload
/// marks where the event id goes and <c>{{resource}}</c> where the record it is about goes;
/// both are filled with values made for each run.
/// </summary>
public sealed record GenerateWebhookTestsRequest(
    string Name, string Path, string Payload, WebhookEffectSpec Effect,
    WebhookSignatureSpec? Signature = null, string? LaterPayload = null,
    Dictionary<string, string>? Headers = null, Guid? TestSuiteId = null, string? SuiteName = null);

public sealed record WebhookTestOutcome(string Question, string? TestName, string? SkippedBecause);

public sealed record WebhookTests(Guid? TestSuiteId, int TestsCreated, IReadOnlyList<WebhookTestOutcome> Outcomes);

public sealed partial class ApiTestService
{
    /// <summary>
    /// Three questions a provider's retries and mistakes put to a receiver (INT-013 to INT-015),
    /// each answered by its effect rather than by the status code alone.
    /// </summary>
    /// <remarks>
    /// Delivered twice, the same event takes effect once: the read after the second delivery
    /// must equal the read after the first, and the first must have changed something, or the
    /// test would pass on a receiver that ignores everything. A wrongly signed delivery is
    /// refused and changes nothing, and the same delivery signed correctly is then accepted, so
    /// the refusal was about the signature. Two events about one record delivered in reverse
    /// leave it as the same two delivered in order leave another record.
    /// </remarks>
    public async Task<Result<WebhookTests>> GenerateWebhookTestsAsync(Guid applicationId, GenerateWebhookTestsRequest request, CancellationToken ct = default)
    {
        var application = await _db.Applications.AsNoTracking().FirstOrDefaultAsync(a => a.Id == applicationId, ct);
        if (application is null) return Error.NotFound("The application");
        if (string.IsNullOrWhiteSpace(request.Name)) return Error.Validation("Name the webhook, such as \"payment succeeded\".");
        if (string.IsNullOrWhiteSpace(request.Path) || !request.Path.StartsWith('/')) return Error.Validation("The webhook's path is the address on the application it is delivered to, starting with '/'.");
        if (!request.Payload.Contains("{{event}}"))
            return Error.Validation("The payload must carry {{event}} where its event id goes. A fixed id is a duplicate from the second run on, and every test would be asking a different question than it says.");
        if (request.LaterPayload is { } laterText && !laterText.Contains("{{event}}"))
            return Error.Validation("The later payload must carry {{event}} too.");
        if (string.IsNullOrWhiteSpace(request.Effect?.ReadPath) || !request.Effect.ReadPath.StartsWith('/') || string.IsNullOrWhiteSpace(request.Effect.JsonPath))
            return Error.Validation("Say where a delivery's effect can be read: a GET path on the application and the JSON path of the value it changes.");

        var perRecord = request.Effect.ReadPath.Contains("{{resource}}");
        var readAuth = application.AuthStrategy is AuthenticationStrategy.None ? ApiAuthMode.None : ApiAuthMode.InheritSession;
        var suiteName = request.SuiteName ?? $"{application.Name} — webhooks";
        var outcomes = new List<WebhookTestOutcome>();
        var notes = new List<string>();
        Guid? suiteId = request.TestSuiteId;
        var made = 0;

        string Fill(string template, string eventName, string resourceName) => template
            .Replace("{{event}}", $"${{unique:{eventName}}}").Replace("{{resource}}", $"${{unique:{resourceName}}}");
        ApiTestStepRequest Deliver(string what, string payload, string eventName, string resourceName, bool tamper, IReadOnlyList<ApiAssertionRequest> checks) =>
            new(what, new ApiRequestDescriptor
            {
                Method = "POST", Path = request.Path, Body = Fill(payload, eventName, resourceName), ContentType = "application/json",
                Headers = request.Headers, FailOnErrorStatus = false, Auth = new ApiAuthDescriptor { Mode = ApiAuthMode.None },
                Sign = request.Signature is { } s ? new ApiSignatureDescriptor
                {
                    Algorithm = s.Algorithm, Header = s.Header, Secret = $"${{secret:{s.SecretName}}}",
                    Prefix = s.Prefix, Encoding = s.Encoding, Tamper = tamper ? true : null
                } : null
            }, checks);
        ApiRequestDescriptor ReadRequest(string resourceName) => new()
        {
            Method = "GET", Path = Fill(request.Effect.ReadPath, "unused", resourceName), FailOnErrorStatus = false,
            Auth = new ApiAuthDescriptor { Mode = readAuth }
        };
        ApiTestStepRequest Read(string what, string resourceName, string? capture, IReadOnlyList<ApiAssertionRequest> checks) =>
            new(what, ReadRequest(resourceName) with
            {
                Capture = capture is null ? null : new Dictionary<string, string> { [capture] = request.Effect.JsonPath }
            }, checks);
        var jp = request.Effect.JsonPath;
        var finalPath = string.IsNullOrWhiteSpace(request.Effect.FinalStateJsonPath) ? jp : request.Effect.FinalStateJsonPath!;
        ApiAssertionRequest Accepted(string what) => new(AssertionType.ResponseStatusIn, "2xx", Description: what);
        ApiAssertionRequest Present(string what) => new(AssertionType.ResponseJsonPathExists, Subject: jp, Description: what);
        ApiAssertionRequest Same(string data, string what) => new(AssertionType.ResponseJsonPathEquals, $"${{data:{data}}}", jp, Description: what);
        ApiAssertionRequest Changed(string data, string what) => new(AssertionType.ResponseJsonPathEquals, $"${{data:{data}}}", jp, Negate: true, Description: what);

        async Task Store(string question, string name, string objective, TestPriority priority, IReadOnlyList<ApiTestStepRequest> steps)
        {
            var test = await CreateAsync(new CreateApiTestRequest(application.ProjectId, application.Id, suiteId, suiteName,
                name, objective, priority, RiskLevel.High, "api,generated,webhook", null, steps), ct);
            if (test.IsSuccess) { suiteId ??= test.Value!.TestSuiteId; made++; outcomes.Add(new(question, name, null)); }
            else outcomes.Add(new(question, null, test.Error!.Message));
        }

        // INT-013. Delivered twice, takes effect once.
        {
            var steps = new List<ApiTestStepRequest>();
            if (!perRecord) steps.Add(Read("Read the value before any delivery", "r1", "before", new[] { Present($"\"{jp}\" can be read") }));
            steps.Add(Deliver("Deliver the event", request.Payload, "e1", "r1", false, new[] { Accepted("The delivery is accepted") }));
            steps.Add(Read("Read the value after the first delivery", "r1", "afterFirst", perRecord
                ? new[] { Present($"The delivery took effect: \"{jp}\" can be read") }
                : new[] { Present($"\"{jp}\" can be read"), Changed("before", "The delivery took effect, so a second one would be noticed") }));
            steps.Add(Deliver("Deliver the same event again, as a provider retrying does", request.Payload, "e1", "r1", false,
                new[] { new ApiAssertionRequest(AssertionType.ResponseStatusIn, "2xx,409", Description: "The repeat is acknowledged or refused as a duplicate, never an error") }));
            steps.Add(Read("Read the value after the repeat", "r1", null, new[] { Same("afterFirst", "The repeat changed nothing: the event took effect once") }));
            await Store("INT-013 the same event delivered twice", $"Webhook {request.Name}: the same event delivered twice takes effect once",
                $"A provider retries a delivery it did not see acknowledged. {request.Path} receives the same event twice and must apply it once.",
                TestPriority.High, steps);
        }

        // INT-015. A wrong signature is refused and changes nothing; the right one is then accepted.
        if (request.Signature is null)
            outcomes.Add(new("INT-015 a delivery with a bad signature", null, "the webhook has no signature described, so there is nothing a wrong one could be told apart from"));
        else
        {
            var steps = new List<ApiTestStepRequest>();
            if (!perRecord) steps.Add(Read("Read the value before any delivery", "r2", "before", new[] { Present($"\"{jp}\" can be read") }));
            steps.Add(Deliver("Deliver the event with a well-formed, wrong signature", request.Payload, "e2", "r2", true,
                new[] { new ApiAssertionRequest(AssertionType.ResponseStatusIn, "400,401,403", Description: "A delivery whose signature does not match is refused") }));
            steps.Add(Read("Read the value after the refused delivery", "r2", null, perRecord
                ? new[] { new ApiAssertionRequest(AssertionType.ResponseJsonPathExists, Subject: jp, Negate: true, Description: "The refused delivery created nothing") }
                : new[] { Same("before", "The refused delivery changed nothing") }));
            steps.Add(Deliver("Deliver the same event signed correctly", request.Payload, "e2", "r2", false,
                new[] { Accepted("The same delivery with the right signature is accepted, so the refusal was about the signature") }));
            steps.Add(Read("Read the value after the signed delivery", "r2", null, perRecord
                ? new[] { Present("The signed delivery took effect") }
                : new[] { Changed("before", "The signed delivery took effect") }));
            await Store("INT-015 a delivery with a bad signature", $"Webhook {request.Name}: a delivery with a wrong signature is refused",
                $"Anyone can post to {request.Path}. Only a delivery signed with the shared key in {request.Signature.Header} may take effect.",
                TestPriority.Critical, steps);
        }

        // INT-014. Out of order, the same final state.
        if (request.LaterPayload is null)
            outcomes.Add(new("INT-014 events delivered out of order", null, "no later event is described, so there is no order to reverse"));
        else if (!perRecord)
            outcomes.Add(new("INT-014 events delivered out of order", null, "the effect is not read per record (its path has no {{resource}}), so the two orders cannot be compared on two records"));
        else
        {
            var later = request.LaterPayload;
            var steps = new List<ApiTestStepRequest>
            {
                Deliver("Deliver the earlier event about one record", request.Payload, "a1", "ra", false, new[] { Accepted("Accepted") }),
                Deliver("Deliver the later event about it", later, "a2", "ra", false, new[] { Accepted("Accepted") }),
                Read("Read the record the two left, in order", "ra", null, new[] { new ApiAssertionRequest(AssertionType.ResponseJsonPathExists, Subject: finalPath, Description: $"\"{finalPath}\" can be read") })
                    with { Request = ReadRequest("ra") with { Capture = new Dictionary<string, string> { ["inOrder"] = finalPath } } },
                Deliver("Deliver the later event about a second record first", later, "b2", "rb", false, new[] { Accepted("Accepted") }),
                Deliver("Then the earlier one", request.Payload, "b1", "rb", false, new[] { Accepted("Accepted") }),
                Read("Read the second record", "rb", null, new[] { new ApiAssertionRequest(AssertionType.ResponseJsonPathEquals, "${data:inOrder}", finalPath, Description: "Delivered out of order, the record ends as it does in order") })
            };
            await Store("INT-014 events delivered out of order", $"Webhook {request.Name}: events delivered out of order leave the same result",
                $"A provider does not promise order. Two events about one record delivered to {request.Path} in reverse must leave it as they leave another record delivered in order.",
                TestPriority.High, steps);
        }

        if (made > 0)
            await _audit.LogAsync(AuditAction.TestCaseCreated, "TestSuite", suiteId!.Value,
                $"{Say.Count(made, "webhook test")} generated for {request.Path} on {application.Name}.", projectId: application.ProjectId, ct: ct);
        return Result<WebhookTests>.Success(new WebhookTests(suiteId, made, outcomes));
    }
}
