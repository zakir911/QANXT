using System.Net;
using System.Text;
using System.Text.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Applications;
using QaNxt.Application.Integrations;
using QaNxt.Domain.Diagnosis;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Projects;
using QaNxt.Infrastructure.Integrations;
using QaNxt.Infrastructure.Persistence;
using Xunit;

namespace QaNxt.UnitTests.Integrations;

/// <summary>
/// Jira and Azure DevOps had integration kinds and nothing that sent to either. These pin what goes
/// on the wire, as each tracker's documented API expects it, and the rules on when a defect may go
/// at all: never a proposed one, never twice.
/// </summary>
public class IssueTrackerTests
{
    private static readonly Guid OrgId = Guid.Parse("11111111-1111-1111-1111-111111111111");

    private sealed class Stub(HttpStatusCode status, string body) : HttpMessageHandler
    {
        public List<(HttpMethod Method, string Url, string? Auth, string? ContentType, string Body)> Seen { get; } = new();
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Seen.Add((request.Method, request.RequestUri!.AbsoluteUri, request.Headers.Authorization?.ToString(),
                request.Content?.Headers.ContentType?.MediaType, request.Content is null ? "" : await request.Content.ReadAsStringAsync(ct)));
            return new HttpResponseMessage(status) { Content = new StringContent(body, Encoding.UTF8, "application/json") };
        }
    }

    private sealed class Factory(HttpMessageHandler handler) : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new(handler, disposeHandler: false);
    }

    private sealed class Policy(bool allow) : ITargetPolicy
    {
        public bool AllowPrivateNetworks => allow;
        public bool IsAllowed(string url, IReadOnlyCollection<string> applicationAllowlist, out string reason)
        {
            reason = allow ? "" : "private network addresses are not allowed";
            return allow;
        }
    }

    private static readonly TrackerIssue Issue = new(
        "Checkout total ignores the <b>discount</b>", "The total shown at checkout is the full price.",
        "1. Add a £10 item\n2. Apply SAVE10", "Total £9.00", "Total £10.00 <script>x</script>", DefectSeverity.Critical, 92,
        Guid.Parse("33333333-3333-3333-3333-333333333333"));

    private static Dictionary<string, string> D(params (string, string)[] pairs)
        => pairs.ToDictionary(p => p.Item1, p => p.Item2, StringComparer.OrdinalIgnoreCase);

    [Fact]
    public async Task Jira_cloud_is_sent_a_v2_issue_with_basic_auth_and_answers_with_its_key_and_link()
    {
        var stub = new Stub(HttpStatusCode.Created, """{"id":"10021","key":"ACME-12","self":"https://acme.atlassian.net/rest/api/2/issue/10021"}""");
        var result = await new JiraIssueTracker(new Factory(stub), new Policy(true)).CreateAsync(Issue,
            D(("baseUrl", "https://acme.atlassian.net/"), ("projectKey", "ACME")), D(("email", "qa@acme.test"), ("apiToken", "tok-1")));

        result.Should().BeEquivalentTo(TrackerResult.Created("ACME-12", "https://acme.atlassian.net/browse/ACME-12"));
        var sent = stub.Seen.Should().ContainSingle().Subject;
        sent.Method.Should().Be(HttpMethod.Post);
        sent.Url.Should().Be("https://acme.atlassian.net/rest/api/2/issue");
        sent.ContentType.Should().Be("application/json");
        sent.Auth.Should().Be("Basic " + Convert.ToBase64String(Encoding.UTF8.GetBytes("qa@acme.test:tok-1")));
        var fields = JsonDocument.Parse(sent.Body).RootElement.GetProperty("fields");
        fields.GetProperty("project").GetProperty("key").GetString().Should().Be("ACME");
        fields.GetProperty("issuetype").GetProperty("name").GetString().Should().Be("Bug");
        fields.GetProperty("summary").GetString().Should().Be("Checkout total ignores the <b>discount</b>");
        fields.GetProperty("labels").EnumerateArray().Select(l => l.GetString()).Should().Equal("qanxt", "qanxt-severity-critical");
        var description = fields.GetProperty("description").GetString();
        description.Should().Contain("Steps to reproduce:\n1. Add a £10 item").And.Contain("Expected:\nTotal £9.00")
            .And.Contain("Actual:\nTotal £10.00").And.Contain("Confidence: 92%");
    }

    [Fact]
    public async Task A_data_center_token_is_sent_as_a_bearer_and_a_named_issue_type_is_used()
    {
        var stub = new Stub(HttpStatusCode.Created, """{"key":"OPS-3"}""");
        await new JiraIssueTracker(new Factory(stub), new Policy(true)).CreateAsync(Issue,
            D(("baseUrl", "https://jira.acme.test"), ("projectKey", "OPS"), ("issueType", "Defect")), D(("token", "pat-9")));
        stub.Seen[0].Auth.Should().Be("Bearer pat-9");
        JsonDocument.Parse(stub.Seen[0].Body).RootElement.GetProperty("fields").GetProperty("issuetype").GetProperty("name").GetString().Should().Be("Defect");
    }

    [Fact]
    public async Task A_refusal_says_what_the_tracker_said_and_what_to_check()
    {
        var bad = await new JiraIssueTracker(new Factory(new Stub(HttpStatusCode.BadRequest,
            """{"errorMessages":[],"errors":{"issuetype":"Specify a valid issue type"}}""")), new Policy(true))
            .CreateAsync(Issue, D(("baseUrl", "https://acme.atlassian.net"), ("projectKey", "ACME")), D(("token", "t")));
        bad.Succeeded.Should().BeFalse();
        bad.Error.Should().Contain("400").And.Contain("issuetype: Specify a valid issue type");

        var denied = await new AzureDevOpsIssueTracker(new Factory(new Stub(HttpStatusCode.Unauthorized, "")), new Policy(true))
            .CreateAsync(Issue, D(("organizationUrl", "https://dev.azure.com/acme"), ("project", "Shop")), D(("pat", "p")));
        denied.Error.Should().Contain("401").And.Contain("Check the credentials");
    }

    [Fact]
    public async Task Azure_devops_is_sent_a_json_patch_for_a_bug_with_encoded_repro_steps_and_a_severity()
    {
        var stub = new Stub(HttpStatusCode.OK, """{"id":42,"_links":{"html":{"href":"https://dev.azure.com/acme/Shop%20Front/_workitems/edit/42"}}}""");
        var result = await new AzureDevOpsIssueTracker(new Factory(stub), new Policy(true)).CreateAsync(Issue,
            D(("organizationUrl", "https://dev.azure.com/acme/"), ("project", "Shop Front")), D(("pat", "pat-7")));

        result.Should().BeEquivalentTo(TrackerResult.Created("42", "https://dev.azure.com/acme/Shop%20Front/_workitems/edit/42"));
        var sent = stub.Seen.Single();
        sent.Url.Should().Be("https://dev.azure.com/acme/Shop%20Front/_apis/wit/workitems/$Bug?api-version=7.0");
        sent.ContentType.Should().Be("application/json-patch+json");
        sent.Auth.Should().Be("Basic " + Convert.ToBase64String(Encoding.UTF8.GetBytes(":pat-7")));
        var ops = JsonDocument.Parse(sent.Body).RootElement.EnumerateArray()
            .ToDictionary(o => o.GetProperty("path").GetString()!, o => o.GetProperty("value").GetString()!);
        ops.Keys.Should().BeEquivalentTo("/fields/System.Title", "/fields/Microsoft.VSTS.TCM.ReproSteps", "/fields/System.Tags", "/fields/Microsoft.VSTS.Common.Severity");
        ops["/fields/Microsoft.VSTS.Common.Severity"].Should().Be("1 - Critical");
        ops["/fields/Microsoft.VSTS.TCM.ReproSteps"].Should().Contain("&lt;script&gt;").And.NotContain("<script>").And.Contain("<br>");
        JsonDocument.Parse(sent.Body).RootElement.EnumerateArray().Should().OnlyContain(o => o.GetProperty("op").GetString() == "add");
    }

    [Fact]
    public async Task Another_work_item_type_carries_the_text_as_its_description_and_no_bug_severity()
    {
        var stub = new Stub(HttpStatusCode.OK, """{"id":7}""");
        var result = await new AzureDevOpsIssueTracker(new Factory(stub), new Policy(true)).CreateAsync(Issue,
            D(("organizationUrl", "https://dev.azure.com/acme"), ("project", "Shop"), ("workItemType", "Issue"), ("areaPath", "Shop\\Checkout")), D(("pat", "p")));
        result.Url.Should().Be("https://dev.azure.com/acme/Shop/_workitems/edit/7");
        var paths = JsonDocument.Parse(stub.Seen[0].Body).RootElement.EnumerateArray().Select(o => o.GetProperty("path").GetString()).ToList();
        paths.Should().Contain("/fields/System.Description").And.Contain("/fields/System.AreaPath")
            .And.NotContain("/fields/Microsoft.VSTS.TCM.ReproSteps").And.NotContain("/fields/Microsoft.VSTS.Common.Severity");
        stub.Seen[0].Url.Should().Contain("/workitems/$Issue?");
    }

    [Fact]
    public async Task An_address_the_target_policy_refuses_is_never_sent_to()
    {
        var stub = new Stub(HttpStatusCode.Created, """{"key":"X-1"}""");
        var result = await new JiraIssueTracker(new Factory(stub), new Policy(false)).CreateAsync(Issue,
            D(("baseUrl", "http://10.0.0.5"), ("projectKey", "X")), D(("token", "t")));
        result.Succeeded.Should().BeFalse();
        result.Error.Should().Contain("refused");
        stub.Seen.Should().BeEmpty();
    }

    [Theory]
    [InlineData(DefectSeverity.Blocker, "1 - Critical")]
    [InlineData(DefectSeverity.Major, "2 - High")]
    [InlineData(DefectSeverity.Minor, "3 - Medium")]
    [InlineData(DefectSeverity.Trivial, "4 - Low")]
    public void Severity_maps_to_the_stock_azure_values(DefectSeverity severity, string expected)
        => IssueTrackerPayloads.AzureSeverity(severity).Should().Be(expected);

    // ---- The export service: when a defect may go, and that it goes once ----

    private sealed class Tenant : ITenantContext
    {
        private int _depth;
        public Guid? OrganizationId { get; private set; } = OrgId;
        public bool IsSystemContext => _depth > 0;
        public void SetOrganization(Guid organizationId) => OrganizationId = organizationId;
        public IDisposable EnterSystemContext(string reason) { _depth++; return new Scope(() => _depth--); }
        private sealed class Scope(Action onDispose) : IDisposable { public void Dispose() => onDispose(); }
    }
    private sealed class Clock : IClock { public DateTimeOffset UtcNow => new(2026, 12, 22, 9, 0, 0, TimeSpan.Zero); }
    private sealed class Audit : IAuditLogger
    {
        public List<(AuditAction Action, string Summary, bool Succeeded)> Lines { get; } = new();
        public Task LogAsync(AuditAction action, string entityType, Guid? entityId, string summary, object? changes = null,
            bool succeeded = true, Guid? organizationId = null, Guid? projectId = null, Guid? userId = null,
            string? userEmail = null, CancellationToken ct = default)
        { Lines.Add((action, summary, succeeded)); return Task.CompletedTask; }
    }
    private sealed class Protector : ISecretProtector
    {
        public string Protect(string plaintext) => "enc:" + plaintext;
        public string Unprotect(string ciphertext) => ciphertext[4..];
        public bool TryUnprotect(string ciphertext, out string plaintext)
        {
            plaintext = ciphertext.StartsWith("enc:", StringComparison.Ordinal) ? ciphertext[4..] : "";
            return ciphertext.StartsWith("enc:", StringComparison.Ordinal);
        }
    }

    private static (DefectExportService Service, QaNxtDbContext Db, Stub Stub, Audit Audit, Defect Defect, Integration Jira, Integration Slack, Integration Elsewhere)
        Arrange(DefectStatus status, HttpStatusCode trackerStatus = HttpStatusCode.Created, string trackerBody = """{"key":"ACME-12"}""")
    {
        var tenant = new Tenant();
        var db = new QaNxtDbContext(new DbContextOptionsBuilder<QaNxtDbContext>().UseInMemoryDatabase(Guid.NewGuid().ToString())
            .ConfigureWarnings(w => w.Ignore(Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning)).Options, tenant, new Clock());
        var project = new Project { OrganizationId = OrgId, Name = "Shop", Key = "SHOP" };
        var other = new Project { OrganizationId = OrgId, Name = "Other", Key = "OTH" };
        var defect = new Defect { OrganizationId = OrgId, ProjectId = project.Id, Title = Issue.Title, Status = status, Severity = DefectSeverity.Major, Confidence = 80 };
        Integration Make(Project p, IntegrationKind kind) => new()
        {
            OrganizationId = OrgId, ProjectId = p.Id, Kind = kind, Name = kind.ToString(),
            SettingsJson = """{"baseUrl":"https://acme.atlassian.net","projectKey":"ACME"}""",
            EncryptedCredentials = "enc:" + """{"email":"qa@acme.test","apiToken":"tok"}"""
        };
        var jira = Make(project, IntegrationKind.Jira);
        var slack = Make(project, IntegrationKind.Slack);
        var elsewhere = Make(other, IntegrationKind.Jira);
        db.AddRange(project, other, defect, jira, slack, elsewhere);
        db.SaveChanges();
        var stub = new Stub(trackerStatus, trackerBody);
        var audit = new Audit();
        var trackers = new IIssueTracker[] { new JiraIssueTracker(new Factory(stub), new Policy(true)), new AzureDevOpsIssueTracker(new Factory(stub), new Policy(true)) };
        return (new DefectExportService(db, new Protector(), trackers, audit, new Clock()), db, stub, audit, defect, jira, slack, elsewhere);
    }

    [Fact]
    public async Task A_confirmed_defect_is_sent_once_and_the_key_is_kept_on_it()
    {
        var a = Arrange(DefectStatus.Open);
        var first = await a.Service.ExportAsync(a.Defect.Id, new(a.Jira.Id));
        first.IsSuccess.Should().BeTrue(first.Error?.Message);
        first.Value!.Should().BeEquivalentTo(new DefectExportResult(a.Defect.Id, "ACME-12", "https://acme.atlassian.net/browse/ACME-12", false));
        a.Db.Defects.Single().ExternalKey.Should().Be("ACME-12");
        a.Db.Integrations.Single(i => i.Id == a.Jira.Id).LastUsedAt.Should().NotBeNull();
        a.Audit.Lines.Should().ContainSingle(l => l.Action == AuditAction.DefectExported && l.Succeeded && l.Summary.Contains("ACME-12"));

        var again = await a.Service.ExportAsync(a.Defect.Id, new(a.Jira.Id));
        again.Value!.AlreadyExported.Should().BeTrue();
        again.Value.Key.Should().Be("ACME-12");
        a.Stub.Seen.Should().ContainSingle("a defect already in the tracker is not filed a second time");
    }

    [Theory]
    [InlineData(DefectStatus.Proposed, "still proposed")]
    [InlineData(DefectStatus.Rejected, "marked rejected")]
    [InlineData(DefectStatus.Duplicate, "marked duplicate")]
    public async Task A_defect_no_person_has_confirmed_is_never_sent(DefectStatus status, string reason)
    {
        var a = Arrange(status);
        var result = await a.Service.ExportAsync(a.Defect.Id, new(a.Jira.Id));
        result.IsSuccess.Should().BeFalse();
        result.Error!.Message.Should().Contain(reason);
        a.Stub.Seen.Should().BeEmpty();
    }

    [Fact]
    public async Task A_notification_integration_or_another_projects_tracker_is_refused()
    {
        var a = Arrange(DefectStatus.Triaged);
        (await a.Service.ExportAsync(a.Defect.Id, new(a.Slack.Id))).Error!.Message.Should().Contain("receives notifications, not defects");
        (await a.Service.ExportAsync(a.Defect.Id, new(a.Elsewhere.Id))).Error!.Kind.Should().Be(QaNxt.Domain.Common.ErrorKind.NotFound);
        a.Stub.Seen.Should().BeEmpty();
    }

    [Fact]
    public async Task A_tracker_that_refuses_leaves_the_defect_unexported_and_says_why()
    {
        var a = Arrange(DefectStatus.Open, HttpStatusCode.Forbidden, """{"errorMessages":["You do not have permission to create issues in this project."]}""");
        var result = await a.Service.ExportAsync(a.Defect.Id, new(a.Jira.Id));
        result.IsSuccess.Should().BeFalse();
        result.Error!.Message.Should().Contain("403").And.Contain("permission to create issues");
        a.Db.Defects.Single().ExternalKey.Should().BeNull();
        a.Audit.Lines.Should().ContainSingle(l => l.Action == AuditAction.DefectExported && !l.Succeeded);
    }

    [Fact]
    public async Task TSC033_a_defect_seen_again_updates_its_issue_instead_of_filing_another()
    {
        var a = Arrange(DefectStatus.Open);
        (await a.Service.ExportAsync(a.Defect.Id, new(a.Jira.Id))).IsSuccess.Should().BeTrue();
        var defect = a.Db.Defects.Single();
        defect.Status = DefectStatus.Open; defect.OccurrenceCount = 3; defect.LastSeenAt = new DateTimeOffset(2026, 12, 21, 14, 5, 0, TimeSpan.Zero);
        defect.Description = "The total is wrong.\nReopened: the failure returned in run \"nightly\" on build 2.4.1, in TC-0007.";
        a.Db.SaveChanges();

        var update = await a.Service.ExportAsync(a.Defect.Id, new(a.Jira.Id, Update: true));
        update.IsSuccess.Should().BeTrue(update.Error?.Message);
        update.Value!.Should().BeEquivalentTo(new DefectExportResult(a.Defect.Id, "ACME-12", "https://acme.atlassian.net/browse/ACME-12", true, Updated: true));
        a.Stub.Seen.Should().HaveCount(2, "one issue filed, then one comment on it");
        var comment = a.Stub.Seen[1];
        comment.Url.Should().Be("https://acme.atlassian.net/rest/api/2/issue/ACME-12/comment");
        JsonDocument.Parse(comment.Body).RootElement.GetProperty("body").GetString().Should().Be(
            "QA NXT update, 22 Dec 2026: this defect is open, seen 3 times, last on 21 Dec 2026 14:05 UTC. Reopened: the failure returned in run \"nightly\" on build 2.4.1, in TC-0007.");
        a.Audit.Lines.Should().Contain(l => l.Summary == "ACME-12 in 'Jira' updated with the defect's current state.");
        a.Db.Defects.Single().ExternalKey.Should().Be("ACME-12");
    }

    [Fact]
    public async Task TSC033_without_update_nothing_is_sent_again_and_an_unfiled_defect_is_filed_not_commented()
    {
        var a = Arrange(DefectStatus.Open);
        var first = await a.Service.ExportAsync(a.Defect.Id, new(a.Jira.Id, Update: true));
        first.Value!.Updated.Should().BeFalse("there was nothing to update yet");
        a.Stub.Seen.Single().Url.Should().Be("https://acme.atlassian.net/rest/api/2/issue");
        (await a.Service.ExportAsync(a.Defect.Id, new(a.Jira.Id))).Value!.Updated.Should().BeFalse();
        a.Stub.Seen.Should().ContainSingle();
    }

    [Fact]
    public async Task TSC033_an_azure_devops_comment_is_escaped_html_on_the_work_item()
    {
        var stub = new Stub(HttpStatusCode.OK, """{"id":5}""");
        var result = await new AzureDevOpsIssueTracker(new Factory(stub), new Policy(true)).CommentAsync("42", "Seen <b>again</b>",
            D(("organizationUrl", "https://dev.azure.com/acme"), ("project", "Shop")), D(("pat", "p")));
        result.Succeeded.Should().BeTrue();
        stub.Seen.Single().Url.Should().Be("https://dev.azure.com/acme/Shop/_apis/wit/workItems/42/comments?api-version=7.0-preview.3");
        JsonDocument.Parse(stub.Seen.Single().Body).RootElement.GetProperty("text").GetString().Should().Be("Seen &lt;b&gt;again&lt;/b&gt;");
        var refused = await new JiraIssueTracker(new Factory(new Stub(HttpStatusCode.NotFound, """{"errorMessages":["Issue does not exist"]}""")), new Policy(true))
            .CommentAsync("ACME-99", "x", D(("baseUrl", "https://acme.atlassian.net")), D(("token", "t")));
        refused.Error.Should().Contain("Issue does not exist");
    }

    [Fact]
    public void TSC033_the_update_note_reads_the_same_for_one_occurrence_and_no_reopening()
        => IssueTrackerPayloads.UpdateNote(DefectStatus.Resolved, 1, null, "Plain.", new DateTimeOffset(2026, 12, 22, 0, 0, 0, TimeSpan.Zero))
            .Should().Be("QA NXT update, 22 Dec 2026: this defect is resolved, seen 1 time.");
}
