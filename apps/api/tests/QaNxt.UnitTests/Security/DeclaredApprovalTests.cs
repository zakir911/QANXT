using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Application.Security;
using Xunit;

namespace QaNxt.UnitTests.Security;

/// <summary>
/// An approval step the owner declares with the request that raises what it approves, so the
/// scan can ask whether one account may do both. Nothing a crawl observes says which request
/// approves what another one raised, and neither is a control a crawl may press.
/// </summary>
public class DeclaredApprovalTests
{
    [Fact]
    public void An_approval_line_is_read_into_its_two_requests()
    {
        var known = ApplicationKnowledge.Parse("approval: post /api/refunds/{refundId}/approve AFTER POST /api/refunds");
        known.Problems.Should().BeEmpty();
        known.Approvals.Should().Equal(new DeclaredApproval("/api/refunds/{id}/approve", "/api/refunds"));
        known.IsEmpty.Should().BeFalse();
    }

    [Fact]
    public void The_raise_can_carry_the_json_body_to_send_and_it_travels_as_the_request_sample()
    {
        var known = ApplicationKnowledge.Parse("approval: POST /api/refunds/{id}/approve after POST /api/refunds {\"amount\": \"10.00\"}");
        known.Problems.Should().BeEmpty();
        known.Approvals.Single().RaiseBodyJson.Should().Be("{\"amount\": \"10.00\"}");

        var item = SecurityAttackSurfaceBuilder.Build(Guid.NewGuid(),
            Array.Empty<SecurityAttackSurfaceBuilder.PageInput>(), Array.Empty<SecurityAttackSurfaceBuilder.EndpointInput>(),
            declaredApprovals: new[] { new SecurityAttackSurfaceBuilder.DeclaredApprovalInput(Guid.NewGuid(),
                "http://x.test/api/refunds/{id}/approve", "http://x.test/api/refunds", known.Approvals.Single().RaiseBodyJson) })
            .Items.Single();
        item.RequestSampleJson.Should().Be("{\"amount\": \"10.00\"}");
        item.RequestContentType.Should().Be("application/json");
    }

    [Theory]
    [InlineData("approval: POST /api/refunds/{id}/approve after POST /api/refunds {not json}")]
    [InlineData("approval: POST /api/refunds/{id}/approve after POST /api/refunds [1, 2]")]
    [InlineData("approval: POST /api/refunds/{id}/approve")]                          // nothing raises it
    [InlineData("approval: POST /api/refunds/approve after POST /api/refunds")]       // nowhere for the reference
    [InlineData("approval: GET /api/refunds/{id}/approve after POST /api/refunds")]   // a read
    [InlineData("approval: POST /api/refunds/{id}/approve after GET /api/refunds")]   // raised by a read
    [InlineData("approval: POST /api/refunds/{id}/approve after POST /api/{x}/refunds")] // the raise needs a reference
    [InlineData("approval: POST https://elsewhere.test/a/{id} after POST /api/refunds")] // another host
    public void An_approval_line_that_cannot_be_used_is_refused_with_its_line_number(string line)
    {
        var known = ApplicationKnowledge.Parse("# note\n" + line);
        known.Approvals.Should().BeEmpty();
        known.Problems.Should().ContainSingle().Which.Should().StartWith("Line 2:");
    }

    [Fact]
    public void A_declared_approval_reaches_the_surface_on_the_applications_host_with_a_stable_id()
    {
        var application = new Domain.Applications.Application
        {
            BaseUrl = "http://bank.test/app/",
            TestingConfigJson = new TestingProfile { Knowledge = "approval: POST /api/refunds/{id}/approve after POST /api/refunds" }.ToJson()
        };

        var declared = SecuritySurfaceService.DeclaredApprovals(application);
        declared.Should().ContainSingle();
        declared[0].ApproveUrl.Should().Be("http://bank.test/api/refunds/{id}/approve");
        declared[0].RaiseUrl.Should().Be("http://bank.test/api/refunds");
        declared[0].Id.Should().Be(SecuritySurfaceService.DeclaredApprovals(application)[0].Id);
    }
}
