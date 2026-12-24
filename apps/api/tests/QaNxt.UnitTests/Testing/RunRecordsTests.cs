using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Testing;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Evidence;
using QaNxt.Domain.Projects;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>TSC-023: the records a run created, read from the writes it sent and the application
/// accepted, and a clean-up test made (never run) for the ones whose address the application gave.</summary>
public class RunRecordsTests
{
    private static readonly Guid OrgId = Guid.Parse("23232323-2323-2323-2323-232323232323");
    private static readonly DateTimeOffset Noon = new(2026, 12, 24, 12, 0, 0, TimeSpan.Zero);

    private sealed class Tenant : ITenantContext
    {
        private int _depth;
        public Guid? OrganizationId { get; private set; } = OrgId;
        public bool IsSystemContext => _depth > 0;
        public void SetOrganization(Guid organizationId) => OrganizationId = organizationId;
        public IDisposable EnterSystemContext(string reason) { _depth++; return new Scope(() => _depth--); }
        private sealed class Scope(Action onDispose) : IDisposable { public void Dispose() => onDispose(); }
    }
    private sealed class Clock : IClock { public DateTimeOffset UtcNow => Noon; }

    private sealed class ApiTests : IApiTestService
    {
        public CreateApiTestRequest? Made;
        public Task<Result<ApiTestSummary>> CreateAsync(CreateApiTestRequest request, CancellationToken ct = default)
        {
            Made = request;
            return Task.FromResult(Result<ApiTestSummary>.Success(new ApiTestSummary(Guid.NewGuid(), "TC-9", request.Name, Guid.NewGuid(), "Clean-up", request.Steps.Count, request.Steps.Count, Array.Empty<string>())));
        }
        public Task<Result<GeneratedApiTests>> GenerateAsync(GenerateApiTestsRequest request, CancellationToken ct = default) => throw new NotSupportedException();
        public Task<Result<ApiDocumentComparison>> CompareDocumentAsync(Guid applicationId, ApiDocumentRequest request, CancellationToken ct = default) => throw new NotSupportedException();
        public Task<Result<QaNxt.Application.Testing.ApiDocumentTests>> GenerateFromDocumentAsync(Guid applicationId, GenerateFromApiDocumentRequest request, CancellationToken ct = default) => throw new NotSupportedException();
        public Task<Result<QaNxt.Application.Testing.WebhookTests>> GenerateWebhookTestsAsync(Guid applicationId, GenerateWebhookTestsRequest request, CancellationToken ct = default) => throw new NotSupportedException();
    }

    [Theory]
    [InlineData("http://bank.test/api/payees", 201, "{\"Location\":\"/api/payees/p-77\"}", null, "http://bank.test/api/payees/p-77", "location")]
    [InlineData("http://bank.test/payees", 303, "{\"location\":\"/payees/p-77?saved=1\"}", null, "http://bank.test/payees/p-77?saved=1", "redirect")]
    [InlineData("http://bank.test/api/payees/", 200, null, "{\"id\":\"p 9\"}", "http://bank.test/api/payees/p%209", "response-id")]
    [InlineData("http://bank.test/api/orders", 200, null, "{\"data\":{\"id\":42}}", "http://bank.test/api/orders/42", "response-id")]
    [InlineData("http://bank.test/api/orders", 201, "{\"location\":\"https://elsewhere.test/orders/1\"}", "{\"id\":5}", "http://bank.test/api/orders/5", "response-id")]
    [InlineData("http://bank.test/api/orders", 201, "{\"location\":\"http://other.test/orders/1\"}", null, null, null)]
    [InlineData("http://bank.test/api/orders", 200, null, "{\"id\":\"****\"}", null, null)]
    [InlineData("http://bank.test/api/orders", 200, null, "{\"id\":true}", null, null)]
    [InlineData("http://bank.test/api/orders", 200, "not json", "[1,2]", null, null)]
    public void The_address_is_what_the_application_said(string url, int status, string? headers, string? body, string? address, string? from)
        => RunRecordsService.AddressOf(url, status, headers, body).Should().Be((address, from));

    private static (QaNxtDbContext Db, TestRun Run, TestCase Case) Seed(params (string Method, string Url, int? Status, bool Failed, string? Headers, string? Body)[] writes)
    {
        var db = new QaNxtDbContext(new DbContextOptionsBuilder<QaNxtDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .ConfigureWarnings(w => w.Ignore(Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning)).Options, new Tenant(), new Clock());
        var project = new Project { OrganizationId = OrgId, Name = "Bank", Key = "BK" };
        var applicationId = Guid.NewGuid();
        var test = new TestCase { OrganizationId = OrgId, ProjectId = project.Id, ApplicationId = applicationId, Name = "Add a payee", Category = TestCategory.Functional };
        var run = new TestRun { OrganizationId = OrgId, ProjectId = project.Id, Name = "Nightly" };
        var other = new TestRun { OrganizationId = OrgId, ProjectId = project.Id, Name = "Other" };
        var unattached = new TestCase { OrganizationId = OrgId, ProjectId = project.Id, Name = "Health check", Category = TestCategory.Functional };
        var first = new TestExecution { OrganizationId = OrgId, TestRunId = run.Id, TestCaseId = unattached.Id };
        db.TestCases.Add(unattached); db.TestExecutions.Add(first);
        var execution = new TestExecution { OrganizationId = OrgId, TestRunId = run.Id, TestCaseId = test.Id };
        var elsewhere = new TestExecution { OrganizationId = OrgId, TestRunId = other.Id, TestCaseId = test.Id };
        db.Projects.Add(project); db.TestCases.Add(test); db.TestRuns.AddRange(run, other); db.TestExecutions.AddRange(execution, elsewhere);
        var minute = 0;
        foreach (var w in writes)
            db.NetworkEvents.Add(new NetworkEvent
            {
                OrganizationId = OrgId, TestExecutionId = execution.Id, Method = w.Method, Url = w.Url, StatusCode = w.Status, IsFailed = w.Failed,
                ResponseHeadersJson = w.Headers, ResponseBodyExcerpt = w.Body, OccurredAt = Noon.AddMinutes(minute++)
            });
        db.NetworkEvents.Add(new NetworkEvent { OrganizationId = OrgId, TestExecutionId = elsewhere.Id, Method = "POST", Url = "http://bank.test/api/x", StatusCode = 201, ResponseHeadersJson = "{\"location\":\"/api/x/1\"}", OccurredAt = Noon });
        db.SaveChanges();
        return (db, run, test);
    }

    [Fact]
    public async Task Accepted_creations_are_listed_and_everything_else_is_not()
    {
        var (db, run, test) = Seed(
            ("POST", "http://bank.test/api/payees", 201, false, "{\"location\":\"/api/payees/p-1\"}", null),
            ("POST", "http://bank.test/payees", 302, false, "{\"location\":\"/payees\"}", null),
            ("POST", "http://bank.test/api/notes", 200, false, null, "{\"ok\":true}"),
            ("POST", "http://bank.test/api/payees", 422, true, null, "{\"id\":\"p-2\"}"),
            ("POST", "http://bank.test/api/payees", 199, false, null, "{\"id\":\"p-3\"}"),
            ("POST", "http://bank.test/api/payees", 400, false, null, "{\"id\":\"p-4\"}"),
            ("PUT", "http://bank.test/api/payees/p-1", 200, false, null, "{\"id\":\"p-1\"}"),
            ("GET", "http://bank.test/api/payees", 200, false, null, "{\"id\":\"p-1\"}"));
        var listed = (await new RunRecordsService(db, new ApiTests()).CreatedAsync(run.Id)).Value!;
        listed.Records.Select(r => (r.RequestUrl, r.StatusCode, r.Address, r.AddressFrom, r.CanDelete, r.TestName, r.TestCaseId)).Should().Equal(
            ("http://bank.test/api/payees", 201, "http://bank.test/api/payees/p-1", "location", true, "Add a payee", test.Id),
            ("http://bank.test/payees", 302, "http://bank.test/payees", "redirect", false, "Add a payee", test.Id),
            ("http://bank.test/api/notes", 200, (string?)null, (string?)null, false, "Add a payee", test.Id));
        listed.Summary.Should().Be("3 accepted writes in this run created records. 1 of them have an address the application gave, so a clean-up test can delete them. "
            + "1 did not say where the record went; those have to be removed by hand. 1 redirected the browser after the write, which is shown as where it went and is not offered for deletion, because a redirect can lead to a list as easily as to the record.");
        (await new RunRecordsService(db, new ApiTests()).CreatedAsync(Guid.NewGuid())).Error!.Code.Should().Be(Error.NotFound("x").Code);
    }

    [Fact]
    public async Task The_clean_up_test_deletes_each_given_address_once_and_tolerates_one_already_gone()
    {
        var (db, run, test) = Seed(
            ("POST", "http://bank.test/api/payees", 201, false, "{\"location\":\"/api/payees/p-1\"}", null),
            ("POST", "http://bank.test/api/payees", 201, false, "{\"location\":\"/api/payees/p-1\"}", null),
            ("POST", "http://bank.test/api/orders", 200, false, null, "{\"id\":7}"),
            ("POST", "http://bank.test/payees", 302, false, "{\"location\":\"/payees/p-9\"}", null));
        var tests = new ApiTests();
        (await new RunRecordsService(db, tests).CleanupTestAsync(run.Id)).IsSuccess.Should().BeTrue();
        var made = tests.Made!;
        made.Name.Should().Be("Delete the records run \"Nightly\" created");
        made.ApplicationId.Should().Be(test.ApplicationId);
        made.Tags.Should().Be("cleanup");
        made.Objective.Should().StartWith("Removes the 2 record(s)").And.EndWith("Created by the tool and not run: read it, then run it to delete them.");
        made.Steps.Select(s => (s.Request.Method, s.Request.Path, s.Request.FailOnErrorStatus, s.ContinueOnFailure)).Should().Equal(
            ("DELETE", "http://bank.test/api/payees/p-1", (bool?)false, true), ("DELETE", "http://bank.test/api/orders/7", (bool?)false, true));
        made.Steps.Should().OnlyContain(s => s.Assertions!.Single().Type == AssertionType.ResponseStatusIn && s.Assertions!.Single().Expected == "2xx,404,410");
    }

    [Fact]
    public async Task No_given_address_means_no_clean_up_test_and_a_reason()
    {
        var (db, run, _) = Seed(("POST", "http://bank.test/payees", 302, false, "{\"location\":\"/payees\"}", null));
        var tests = new ApiTests();
        var made = await new RunRecordsService(db, tests).CleanupTestAsync(run.Id);
        made.Error!.Message.Should().StartWith("No record this run created has an address the application gave");
        tests.Made.Should().BeNull();
        (await new RunRecordsService(db, tests).CleanupTestAsync(Guid.NewGuid())).Error!.Code.Should().Be(Error.NotFound("x").Code);
    }

    [Fact]
    public async Task A_run_that_wrote_nothing_says_so()
    {
        var (db, run, _) = Seed();
        (await new RunRecordsService(db, new ApiTests()).CreatedAsync(run.Id)).Value!.Summary
            .Should().Be("No test in this run sent a write the application accepted, so it created nothing.");
    }
}
