using QaNxt.Api.Authorization;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Security;
using QaNxt.Application.Testing;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace QaNxt.Api.Controllers;

/// <summary>Test suites and cases: what exists, what it does, and where it came from.</summary>
[RequirePermission(Permissions.TestRead)]
public sealed class TestCasesController : ApiControllerBase
{
    private readonly IQaNxtDbContext _db;
    private readonly ITestGenerationService _generation;
    private readonly IApiTestService _apiTests;
    private readonly IClock _clock;
    private readonly ICurrentUser _currentUser;
    private readonly IAuditLogger _audit;
    private readonly ITestRepositoryService _repository;

    public TestCasesController(IQaNxtDbContext db, ITestGenerationService generation,
        IApiTestService apiTests, IClock clock, ICurrentUser currentUser, IAuditLogger audit,
        ITestRepositoryService repository)
    {
        _repository = repository;
        _db = db;
        _generation = generation;
        _apiTests = apiTests;
        _clock = clock;
        _currentUser = currentUser;
        _audit = audit;
    }

    [HttpGet]
    public async Task<IActionResult> List(
        [FromQuery] Guid? projectId, [FromQuery] Guid? testSuiteId,
        [FromQuery] TestPriority? priority, [FromQuery] string? tag,
        [FromQuery] TestCaseKind? kind, CancellationToken ct)
    {
        var query = _db.TestCases.AsQueryable();
        if (projectId is not null) query = query.Where(tc => tc.ProjectId == projectId);
        if (testSuiteId is not null) query = query.Where(tc => tc.TestSuiteId == testSuiteId);
        if (priority is not null) query = query.Where(tc => tc.Priority == priority);
        if (kind is not null) query = query.Where(tc => tc.Kind == kind);
        if (!string.IsNullOrWhiteSpace(tag)) query = query.Where(tc => tc.Tags.Contains(tag));

        var rows = await query
            .OrderBy(tc => tc.Reference)
            .Select(tc => new
            {
                id = tc.Id, tc.Reference, tc.Name, tc.Objective, kind = tc.Kind,
                priority = tc.Priority, risk = tc.Risk,
                tc.Tags, source = tc.Source, tc.IsEnabled, tc.Version, tc.TestSuiteId,
                suiteName = tc.TestSuite!.Name, tc.ExecutionCount, tc.PassCount, tc.FailCount,
                tc.HealCount, tc.FlakinessScore, tc.LastExecutedAt, lastStatus = tc.LastStatus,
                tc.AverageDurationMs, stepCount = _db.TestSteps.Count(s => s.TestCaseId == tc.Id),
                isAiGenerated = tc.Source == TestCaseSource.AiGenerated,
                tc.Technique, tc.RequirementReference, tc.Category
            })
            .ToListAsync(ct);
        // TSC-007: where each expected result comes from.
        return Ok(rows.Select(tc => new
            {
                tc.id, tc.Reference, tc.Name, tc.Objective, tc.kind, tc.priority, tc.risk, tc.Tags, tc.source, tc.IsEnabled, tc.Version,
                tc.TestSuiteId, tc.suiteName, tc.ExecutionCount, tc.PassCount, tc.FailCount, tc.HealCount, tc.FlakinessScore,
                tc.LastExecutedAt, tc.lastStatus, tc.AverageDurationMs, tc.stepCount, tc.isAiGenerated,
                expectationSource = QaNxt.Application.Testing.ExpectationSource.Of(tc.source, tc.Technique, tc.RequirementReference),
                testingType = QaNxt.Application.Testing.TestingTypes.ForTestCase(tc.Category, tc.kind, tc.source, tc.Tags)
            }));
    }

    /// <summary>One test case with its steps and assertions — the reviewable form.</summary>
    [HttpGet("{id:guid}")]
    public async Task<IActionResult> Get(Guid id, CancellationToken ct)
    {
        var testCase = await _db.TestCases.FirstOrDefaultAsync(tc => tc.Id == id, ct);
        if (testCase is null) return Problem(Error.NotFound("The test case"));

        var steps = await _db.TestSteps
            .Where(s => s.TestCaseId == id)
            .OrderBy(s => s.Order)
            .Include(s => s.Assertions)
            .ToListAsync(ct);

        var data = testCase.TestDataSetId is null
            ? null
            : await _db.TestDataFields
                .Where(f => f.TestDataSetId == testCase.TestDataSetId)
                .Select(f => new { f.Key, kind = f.Kind, f.IsSensitive, value = f.IsSensitive ? null : f.Value })
                .ToListAsync(ct);

        return Ok(new
        {
            testCase.Id, testCase.Reference, testCase.Name, testCase.Objective, testCase.Preconditions,
            testCase.ExpectedResults, kind = testCase.Kind,
            priority = testCase.Priority, risk = testCase.Risk, testCase.Tags,
            source = testCase.Source, testCase.IsEnabled, testCase.Version, testCase.RequirementReference,
            testCase.GeneratedByAiRequestId, testCase.TestSuiteId, testCase.ApplicationId,
            expectationSource = QaNxt.Application.Testing.ExpectationSource.Of(testCase.Source, testCase.Technique, testCase.RequirementReference),
            testingType = QaNxt.Application.Testing.TestingTypes.ForTestCase(testCase.Category, testCase.Kind, testCase.Source, testCase.Tags),
            statistics = new
            {
                testCase.ExecutionCount, testCase.PassCount, testCase.FailCount, testCase.HealCount,
                testCase.FlakinessScore, testCase.AverageDurationMs, testCase.LastExecutedAt,
                lastStatus = testCase.LastStatus
            },
            testData = data,
            steps = steps.Select(s => new
            {
                s.Id, s.Order, s.Description, action = s.Action,
                target = LocatorDescriptor.FromJson(s.TargetJson),
                targetDescription = LocatorDescriptor.FromJson(s.TargetJson)?.Describe(),
                s.Value, s.Url, s.TimeoutMs, s.IsCritical, s.ContinueOnFailure, s.HealCount,
                // The stored request, parsed back into its shape rather than handed over
                // as a JSON string, so a reader of an API test sees the same structure its
                // author wrote.
                apiRequest = ApiRequestValidator.Deserialize(s.ApiRequestJson),
                assertions = s.Assertions.Select(a => new
                {
                    a.Id, type = a.Type, target = LocatorDescriptor.FromJson(a.TargetJson),
                    a.ExpectedValue, a.AttributeName, a.Negate, a.IsSoft, a.Description
                })
            })
        });
    }

    /// <summary>Generates test cases from the discovered application model.</summary>
    [HttpPost("generate")]
    [RequirePermission(Permissions.TestGenerate)]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> Generate([FromBody] GenerateTestsRequest request, CancellationToken ct)
        => FromResult(await _generation.GenerateAsync(request, ct));

    /// <summary>Authors an API test: one or more HTTP requests with assertions over their
    /// responses. It is stored as an ordinary test case, so it runs in the same runs, under
    /// the same quality gates, with the same evidence as a UI test.</summary>
    [HttpPost("api-tests")]
    [RequirePermission(Permissions.TestWrite)]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> CreateApiTest([FromBody] CreateApiTestRequest request, CancellationToken ct)
        => FromResult(await _apiTests.CreateAsync(request, ct));

    /// <summary>Generates API tests from the endpoints discovery observed: one that the
    /// endpoint still answers as it did, one that it still refuses an unauthenticated
    /// caller, and one that an identifier nothing owns produces a not-found.
    ///
    /// Deterministic — no model is involved. Everything a generated test asserts is
    /// something QA NXT watched the application do.</summary>
    [HttpPost("api-tests/generate")]
    [RequirePermission(Permissions.TestGenerate)]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> GenerateApiTests(
        [FromBody] GenerateApiTestsRequest request, CancellationToken ct)
        => FromResult(await _apiTests.GenerateAsync(request, ct));

    /// <summary>An OpenAPI 3, Swagger 2 or Postman v2 document (JSON or YAML) against the endpoints
    /// discovery observed: which documented operations were exercised, which were not, and which
    /// observed endpoints the document does not list.</summary>
    [HttpPost("api-document/{applicationId:guid}/compare")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [RequestSizeLimit(10_000_000)]
    public async Task<IActionResult> CompareApiDocument(Guid applicationId, [FromBody] ApiDocumentRequest request, CancellationToken ct)
        => FromResult(await _apiTests.CompareDocumentAsync(applicationId, request, ct));

    /// <summary>Tests for every operation the document alone can test, and the reason for each one it cannot.</summary>
    [HttpPost("api-document/{applicationId:guid}/generate")]
    [RequirePermission(Permissions.TestGenerate)]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [RequestSizeLimit(10_000_000)]
    public async Task<IActionResult> GenerateFromApiDocument(Guid applicationId, [FromBody] GenerateFromApiDocumentRequest request, CancellationToken ct)
        => FromResult(await _apiTests.GenerateFromDocumentAsync(applicationId, request, ct));

    /// <summary>Tests for a webhook the application receives, described by its owner: the same
    /// event twice, a wrong signature, and events out of order (INT-013 to INT-015).</summary>
    [HttpPost("webhooks/{applicationId:guid}/generate")]
    [RequirePermission(Permissions.TestGenerate)]
    public async Task<IActionResult> GenerateWebhookTests(Guid applicationId, [FromBody] GenerateWebhookTestsRequest request, CancellationToken ct)
        => FromResult(await _apiTests.GenerateWebhookTestsAsync(applicationId, request, ct));

    public sealed record UpdateTestCaseBody(
        string? Name, string? Objective, string? Preconditions, string? ExpectedResults,
        TestPriority? Priority, RiskLevel? Risk, string? Tags, bool? IsEnabled,
        /// <summary>The named data this test uses. An empty guid detaches it.</summary>
        /// <remarks>
        /// Without this, a data set could be created and never used: AI generation was the
        /// only thing that ever set it, so a hand-authored or imported test had no way to
        /// reach one (BUG-0033).
        /// </remarks>
        Guid? TestDataSetId = null);

    [HttpPatch("{id:guid}")]
    [RequirePermission(Permissions.TestWrite)]
    public async Task<IActionResult> Update(Guid id, [FromBody] UpdateTestCaseBody body, CancellationToken ct)
    {
        var testCase = await _db.TestCases.FirstOrDefaultAsync(tc => tc.Id == id, ct);
        if (testCase is null) return Problem(Error.NotFound("The test case"));

        // The version as it was, kept so the two can be compared.
        await _repository.SnapshotBeforeEditAsync(testCase, "Edited.", ct);
        testCase.Version++;

        if (body.Name is not null) testCase.Name = body.Name.Trim();
        if (body.Objective is not null) testCase.Objective = body.Objective.Trim();
        if (body.Preconditions is not null) testCase.Preconditions = body.Preconditions.Trim();
        if (body.ExpectedResults is not null) testCase.ExpectedResults = body.ExpectedResults.Trim();
        if (body.Priority is not null) testCase.Priority = body.Priority.Value;
        if (body.Risk is not null) testCase.Risk = body.Risk.Value;
        if (body.Tags is not null) testCase.Tags = body.Tags.Trim();
        // Enabling and disabling move the test through its lifecycle, which is what run
        // selection reads; a flag that disagreed with the lifecycle would be ignored.
        if (body.IsEnabled is not null)
            testCase.SetLifecycle(body.IsEnabled.Value ? TestCaseLifecycle.Active : TestCaseLifecycle.Disabled);

        if (body.TestDataSetId is { } setId)
        {
            if (setId == Guid.Empty)
            {
                testCase.TestDataSetId = null;
            }
            else
            {
                // Scoped to the project: a data set from elsewhere would resolve to values
                // nobody here has seen, and the resulting failure would look like a defect
                // in the application rather than a misconfigured test.
                var exists = await _db.TestDataSets
                    .AnyAsync(s => s.Id == setId && s.ProjectId == testCase.ProjectId, ct);
                if (!exists) return Problem(Error.NotFound("The test data set"));
                testCase.TestDataSetId = setId;
            }
        }

        testCase.UpdatedByUserId = _currentUser.UserId;
        await _db.SaveChangesAsync(ct);

        await _audit.LogAsync(AuditAction.TestCaseUpdated, "TestCase", testCase.Id,
            $"Test case {testCase.Reference} updated.", projectId: testCase.ProjectId, ct: ct);

        return NoContent();
    }

    public sealed record UpdateStepBody(string? Description, LocatorDescriptor? Target, string? Value, int? TimeoutMs);

    /// <summary>Edits one step's locator or value. Changing a step bumps the case version,
    /// so a past execution always describes the test that actually ran.</summary>
    [HttpPatch("{id:guid}/steps/{stepId:guid}")]
    [RequirePermission(Permissions.TestWrite)]
    public async Task<IActionResult> UpdateStep(Guid id, Guid stepId, [FromBody] UpdateStepBody body, CancellationToken ct)
    {
        var step = await _db.TestSteps.FirstOrDefaultAsync(s => s.Id == stepId && s.TestCaseId == id, ct);
        if (step is null) return Problem(Error.NotFound("The test step"));

        var testCase = await _db.TestCases.FirstOrDefaultAsync(tc => tc.Id == id, ct);
        if (testCase is null) return Problem(Error.NotFound("The test case"));

        await _repository.SnapshotBeforeEditAsync(testCase, $"Step {step.Order} edited.", ct);

        if (body.Description is not null) step.Description = body.Description.Trim();
        if (body.Target is not null) step.TargetJson = body.Target.ToJson();
        if (body.Value is not null)
        {
            if (LooksLikeCredential(body.Value))
                return Problem(Error.Validation("Credential-like literals are not permitted in a step value; use a ${secret:name} reference."));
            step.Value = body.Value;
        }
        if (body.TimeoutMs is not null) step.TimeoutMs = body.TimeoutMs;

        testCase.Version++;
        testCase.UpdatedByUserId = _currentUser.UserId;
        await _db.SaveChangesAsync(ct);

        await _audit.LogAsync(AuditAction.TestCaseUpdated, "TestStep", step.Id,
            $"Step {step.Order} of {testCase.Reference} updated.", projectId: testCase.ProjectId, ct: ct);

        return NoContent();
    }

    /// <summary>Disables a test rather than deleting it, so its execution history and any
    /// defects raised from it stay interpretable.</summary>
    [HttpDelete("{id:guid}")]
    [RequirePermission(Permissions.TestDelete)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        var testCase = await _db.TestCases.FirstOrDefaultAsync(tc => tc.Id == id, ct);
        if (testCase is null) return Problem(Error.NotFound("The test case"));

        testCase.DeletedAt = _clock.UtcNow;
        testCase.SetLifecycle(TestCaseLifecycle.Archived);
        testCase.UpdatedByUserId = _currentUser.UserId;
        await _db.SaveChangesAsync(ct);

        await _audit.LogAsync(AuditAction.TestCaseDeleted, "TestCase", testCase.Id,
            $"Test case {testCase.Reference} deleted.", projectId: testCase.ProjectId, ct: ct);

        return NoContent();
    }

    /// <summary>REG-011: tests worth a person's review: never run, asserting nothing, or the same
    /// steps as an older test. Listing changes nothing.</summary>
    [HttpGet("upkeep")]
    public async Task<IActionResult> Upkeep([FromQuery] Guid projectId, CancellationToken ct)
        => FromResult(await _repository.UpkeepAsync(projectId, ct));

    /// <summary>DAT-011, REG-014: what a snapshot test recorded, so a person can see the reference
    /// a later run is held to.</summary>
    [HttpGet("{id:guid}/recorded-figures")]
    public async Task<IActionResult> RecordedFigures(Guid id, CancellationToken ct)
    {
        if (!await _db.TestCases.AnyAsync(tc => tc.Id == id, ct)) return Problem(Error.NotFound("The test case"));
        var recorded = await _db.RecordedFigures.Where(r => r.TestCaseId == id).OrderBy(r => r.Name)
            .Select(r => new { r.Name, r.ValuesJson, r.CreatedAt, r.RecordedInExecutionId }).ToListAsync(ct);
        return Ok(recorded.Select(r => new { r.Name, values = System.Text.Json.JsonDocument.Parse(r.ValuesJson).RootElement, recordedAt = r.CreatedAt, r.RecordedInExecutionId }));
    }

    /// <summary>Clears a snapshot test's recorded figures, so its next run records new ones. A
    /// decision a person makes, after a change that was meant to move the figures, so it is audited.</summary>
    [HttpDelete("{id:guid}/recorded-figures")]
    [RequirePermission(Permissions.TestWrite)]
    public async Task<IActionResult> ClearRecordedFigures(Guid id, CancellationToken ct)
    {
        var testCase = await _db.TestCases.FirstOrDefaultAsync(tc => tc.Id == id, ct);
        if (testCase is null) return Problem(Error.NotFound("The test case"));
        var recorded = await _db.RecordedFigures.Where(r => r.TestCaseId == id).ToListAsync(ct);
        _db.RecordedFigures.RemoveRange(recorded);
        await _db.SaveChangesAsync(ct);
        await _audit.LogAsync(AuditAction.TestCaseUpdated, "TestCase", testCase.Id,
            $"Recorded figures of {testCase.Reference} cleared ({recorded.Count}); its next run records new ones.", projectId: testCase.ProjectId, ct: ct);
        return NoContent();
    }

    private static bool LooksLikeCredential(string value)
    {
        if (value.StartsWith("${secret:", StringComparison.Ordinal)) return false;
        var lowered = value.ToLowerInvariant();
        return lowered.Contains("password=") || lowered.Contains("apikey=") || lowered.Contains("bearer ");
    }
}

/// <summary>Suites, for grouping cases and running them together.</summary>
[Route("api/v1/test-suites")]
[RequirePermission(Permissions.TestRead)]
public sealed class TestSuitesController : ApiControllerBase
{
    private readonly IQaNxtDbContext _db;
    private readonly IClock _clock;
    private readonly ICurrentUser _currentUser;

    public TestSuitesController(IQaNxtDbContext db, IClock clock, ICurrentUser currentUser)
    {
        _db = db;
        _clock = clock;
        _currentUser = currentUser;
    }

    [HttpGet]
    public async Task<IActionResult> List([FromQuery] Guid? projectId, CancellationToken ct)
    {
        var query = _db.TestSuites.AsQueryable();
        if (projectId is not null) query = query.Where(s => s.ProjectId == projectId);

        return Ok(await query
            .OrderBy(s => s.Name)
            .Select(s => new
            {
                s.Id, s.Name, s.Description, s.Tags, s.IsRegressionSuite, s.ProjectId, s.CreatedAt,
                caseCount = _db.TestCases.Count(tc => tc.TestSuiteId == s.Id),
                enabledCaseCount = _db.TestCases.Count(tc => tc.TestSuiteId == s.Id && tc.IsEnabled)
            })
            .ToListAsync(ct));
    }

    public sealed record CreateSuiteBody(Guid ProjectId, string Name, string? Description, string? Tags, bool? IsRegressionSuite);

    [HttpPost]
    [RequirePermission(Permissions.TestWrite)]
    public async Task<IActionResult> Create([FromBody] CreateSuiteBody body, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(body.Name)) return Problem(Error.Validation("A suite name is required."));
        if (!await _db.Projects.AnyAsync(p => p.Id == body.ProjectId, ct))
            return Problem(Error.NotFound("The project"));

        var suite = new QaNxt.Domain.Testing.TestSuite
        {
            OrganizationId = _currentUser.OrganizationId!.Value,
            ProjectId = body.ProjectId,
            Name = body.Name.Trim(),
            Description = body.Description?.Trim() ?? string.Empty,
            Tags = body.Tags?.Trim() ?? string.Empty,
            IsRegressionSuite = body.IsRegressionSuite ?? false,
            CreatedByUserId = _currentUser.UserId,
            CreatedAt = _clock.UtcNow
        };

        _db.TestSuites.Add(suite);
        await _db.SaveChangesAsync(ct);
        return Ok(new { suite.Id, suite.Name });
    }
}
