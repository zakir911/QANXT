using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Contracts;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using QaNxt.Application.Text;

namespace QaNxt.Application.Testing;

/// <summary>TSC-023: one record a run's tests created in the application.</summary>
/// <param name="Address">Where the record lives, when the application said: a Location header
/// on the answer, or an id in a JSON answer posted to a collection. Null when it did not say.</param>
/// <param name="AddressFrom">How the address was learned: "location", "response-id" or
/// "redirect". A redirect is where the application sent the browser after the write, which is
/// often the record and sometimes a list, so it is shown and never offered for deletion.</param>
public sealed record CreatedRecord(
    Guid TestExecutionId, Guid TestCaseId, string TestName, string Method, string RequestUrl, int StatusCode,
    string? Address, string? AddressFrom, bool CanDelete, DateTimeOffset OccurredAt);

public sealed record RunCreatedRecords(Guid RunId, IReadOnlyList<CreatedRecord> Records, string Summary);

public interface IRunRecordsService
{
    /// <summary>Every record the run's tests created, from the writes its executions sent and the application accepted.</summary>
    Task<Result<RunCreatedRecords>> CreatedAsync(Guid runId, CancellationToken ct = default);

    /// <summary>An API test that deletes each record whose address the application gave. It is
    /// created, never run: deleting is the user's decision, made by running it.</summary>
    Task<Result<ApiTestSummary>> CleanupTestAsync(Guid runId, CancellationToken ct = default);
}

/// <summary>TSC-023: lists the records a run created, and makes a test that removes them.
///
/// Read from the network events each execution already stored, so nothing new is recorded and
/// nothing is guessed: a POST the application accepted (2xx, or a 3xx after a form post) is a
/// record the run created. Writes the application refused (4xx, 5xx) or that never got an answer
/// created nothing and are not listed.
/// PUT, PATCH and DELETE change records that already existed and are not creations.
///
/// Deletion is offered only for an address the application itself gave, and only as a test the
/// user can read, edit and run: a 404 or 410 on it counts as already gone. No record is deleted
/// by listing it, and an application that offers no DELETE answers 405, which the test reports
/// rather than hides.</summary>
public sealed class RunRecordsService : IRunRecordsService
{
    private readonly IQaNxtDbContext _db;
    private readonly IApiTestService _apiTests;

    public RunRecordsService(IQaNxtDbContext db, IApiTestService apiTests)
    {
        _db = db;
        _apiTests = apiTests;
    }

    public async Task<Result<RunCreatedRecords>> CreatedAsync(Guid runId, CancellationToken ct = default)
    {
        var run = await _db.TestRuns.Where(r => r.Id == runId).Select(r => new { r.Id }).FirstOrDefaultAsync(ct);
        if (run is null) return Error.NotFound("The run");
        var executions = await _db.TestExecutions.Where(e => e.TestRunId == runId)
            .Select(e => new { e.Id, e.TestCaseId, Name = e.TestCase!.Name }).ToListAsync(ct);
        var ids = executions.Select(e => e.Id).ToList();
        var writes = await _db.NetworkEvents
            .Where(n => n.TestExecutionId != null && ids.Contains(n.TestExecutionId.Value) && n.Method == "POST"
                        && n.StatusCode >= 200 && n.StatusCode < 400)
            .OrderBy(n => n.OccurredAt)
            .Select(n => new { n.TestExecutionId, n.Url, n.StatusCode, n.ResponseHeadersJson, n.ResponseBodyExcerpt, n.OccurredAt })
            .ToListAsync(ct);
        var byId = executions.ToDictionary(e => e.Id);
        var records = writes.Select(w =>
        {
            var execution = byId[w.TestExecutionId!.Value];
            var (address, from) = AddressOf(w.Url, w.StatusCode!.Value, w.ResponseHeadersJson, w.ResponseBodyExcerpt);
            return new CreatedRecord(execution.Id, execution.TestCaseId, execution.Name, "POST", w.Url, w.StatusCode.Value,
                address, from, address is not null && from is "location" or "response-id", w.OccurredAt);
        }).ToList();
        return Result<RunCreatedRecords>.Success(new RunCreatedRecords(runId, records, Summarise(records)));
    }

    public async Task<Result<ApiTestSummary>> CleanupTestAsync(Guid runId, CancellationToken ct = default)
    {
        var listed = await CreatedAsync(runId, ct);
        if (!listed.IsSuccess) return listed.Error!;
        var deletable = listed.Value!.Records.Where(r => r.CanDelete).Select(r => r.Address!).Distinct(StringComparer.Ordinal).ToList();
        if (deletable.Count == 0)
            return Error.Validation("No record this run created has an address the application gave, so there is nothing a clean-up test could delete. "
                                    + "The list says what each write created; remove those by hand or with the application's own tools.");
        var run = await _db.TestRuns.Where(r => r.Id == runId).Select(r => new { r.ProjectId, r.Name }).FirstAsync(ct);
        var applicationId = await _db.TestExecutions.Where(e => e.TestRunId == runId && e.TestCase!.ApplicationId != null)
            .Select(e => e.TestCase!.ApplicationId).FirstOrDefaultAsync(ct);
        var steps = deletable.Select(address => new ApiTestStepRequest(
            $"Delete {address}",
            new ApiRequestDescriptor { Method = "DELETE", Path = address, FailOnErrorStatus = false },
            new[] { new ApiAssertionRequest(AssertionType.ResponseStatusIn, "2xx,404,410", Description: "Deleted, or already gone") },
            ContinueOnFailure: true)).ToList();
        return await _apiTests.CreateAsync(new CreateApiTestRequest(
            run.ProjectId, applicationId, null, "Clean-up", $"Delete the records run \"{run.Name}\" created",
            $"Removes the {deletable.Count} record(s) run \"{run.Name}\" created whose address the application gave. "
            + "Created by the tool and not run: read it, then run it to delete them.",
            TestPriority.Low, RiskLevel.Low, "cleanup", null, steps), ct);
    }

    /// <summary>Where the record lives, as the application said. A Location header wins; then an
    /// id in a JSON answer to a POST on a collection; a redirect after a form post is shown as
    /// where the browser was sent.</summary>
    public static (string? Address, string? From) AddressOf(string requestUrl, int status, string? headersJson, string? body)
    {
        if (!Uri.TryCreate(requestUrl, UriKind.Absolute, out var request)) return (null, null);
        var location = Header(headersJson, "location");
        if (location is not null && Uri.TryCreate(request, location, out var target) && SameOrigin(request, target))
            return (target.GetLeftPart(UriPartial.Query), status is >= 300 and < 400 ? "redirect" : "location");
        var id = JsonId(body);
        if (id is not null)
        {
            var collection = request.GetLeftPart(UriPartial.Path).TrimEnd('/');
            return ($"{collection}/{Uri.EscapeDataString(id)}", "response-id");
        }
        return (null, null);
    }

    private static bool SameOrigin(Uri a, Uri b)
        => string.Equals(a.Scheme, b.Scheme, StringComparison.OrdinalIgnoreCase) && string.Equals(a.Host, b.Host, StringComparison.OrdinalIgnoreCase) && a.Port == b.Port;

    private static string? Header(string? json, string name)
    {
        if (string.IsNullOrWhiteSpace(json)) return null;
        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.ValueKind != JsonValueKind.Object) return null;
            foreach (var property in doc.RootElement.EnumerateObject())
                if (string.Equals(property.Name, name, StringComparison.OrdinalIgnoreCase) && property.Value.ValueKind == JsonValueKind.String)
                    return property.Value.GetString();
        }
        catch (JsonException) { }
        return null;
    }

    /// <summary>The top-level <c>id</c>, or <c>data.id</c>, of a JSON answer. A masked value is not an id.</summary>
    private static string? JsonId(string? body)
    {
        if (string.IsNullOrWhiteSpace(body)) return null;
        try
        {
            using var doc = JsonDocument.Parse(body);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return null;
            var holder = root.TryGetProperty("id", out _) ? root
                : root.TryGetProperty("data", out var data) && data.ValueKind == JsonValueKind.Object ? data : default;
            if (holder.ValueKind != JsonValueKind.Object || !holder.TryGetProperty("id", out var id)) return null;
            var text = id.ValueKind switch
            {
                JsonValueKind.String => id.GetString(),
                JsonValueKind.Number => id.GetRawText(),
                _ => null
            };
            return string.IsNullOrWhiteSpace(text) || text.Contains('*') || text.Contains("[REDACTED]", StringComparison.Ordinal) ? null : text;
        }
        catch (JsonException) { return null; }
    }

    private static string Summarise(IReadOnlyList<CreatedRecord> records)
    {
        if (records.Count == 0) return "No test in this run sent a write the application accepted, so it created nothing.";
        var deletable = records.Count(r => r.CanDelete);
        var unknown = records.Count(r => r.Address is null);
        var text = $"{Say.Count(records.Count, "accepted write")} in this run created records. {deletable} of them have an address the application gave, so a clean-up test can delete them.";
        if (unknown > 0) text += $" {unknown} did not say where the record went; those have to be removed by hand.";
        var redirects = records.Count(r => r.AddressFrom == "redirect");
        if (redirects > 0) text += $" {redirects} redirected the browser after the write, which is shown as where it went and is not offered for deletion, because a redirect can lead to a list as easily as to the record.";
        return text;
    }
}
