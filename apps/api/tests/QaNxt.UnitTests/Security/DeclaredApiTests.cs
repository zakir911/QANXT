using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Application.Security;
using Xunit;

namespace QaNxt.UnitTests.Security;

/// <summary>
/// An API address no screen calls, declared by the owner so the security scan asks of it what
/// it asks of an observed call. On the demo bank `/api/customers/{id}/payees` serves any
/// customer's payees to any signed-in caller and was on no surface, so the object-level check
/// that finds exactly that never ran against it.
/// </summary>
public class DeclaredApiTests
{
    private static readonly DateTimeOffset Seen = new(2026, 12, 20, 0, 0, 0, TimeSpan.Zero);

    [Fact]
    public void An_api_line_is_read_with_its_placeholder_written_as_id()
    {
        var known = ApplicationKnowledge.Parse("api: get /api/customers/{customerId}/payees\napi: POST /api/transfers");
        known.Problems.Should().BeEmpty();
        known.Apis.Should().Equal(new DeclaredApi("GET", "/api/customers/{id}/payees"), new DeclaredApi("POST", "/api/transfers"));
        known.IsEmpty.Should().BeFalse();
    }

    [Theory]
    [InlineData("api: /api/customers/{id}/payees")]            // no method
    [InlineData("api: FETCH /api/customers")]                  // not a method
    [InlineData("api: GET https://elsewhere.test/api/x")]      // another host
    [InlineData("api: GET //elsewhere.test/api/x")]            // another host, scheme-relative
    [InlineData("api: GET /api/{a}/payees/{b}")]               // two references
    [InlineData("api: GET /api/{broken/payees")]               // an unclosed brace
    public void An_api_line_that_cannot_be_used_is_refused_with_its_line_number(string line)
    {
        var known = ApplicationKnowledge.Parse("# note\n" + line);
        known.Apis.Should().BeEmpty();
        known.Problems.Should().ContainSingle().Which.Should().StartWith("Line 2:");
    }

    [Fact]
    public void The_same_api_declared_twice_is_one_address()
        => ApplicationKnowledge.Parse("api: GET /api/a/{id}\napi: GET /api/a/{x}").Apis.Should().HaveCount(1);

    [Fact]
    public void A_declared_api_is_on_the_surface_with_the_object_level_check_and_says_who_declared_it()
    {
        var application = new Domain.Applications.Application
        {
            BaseUrl = "http://bank.test/app/",
            TestingConfigJson = new TestingProfile { Knowledge = "api: GET /api/customers/{id}/payees" }.ToJson()
        };

        var declared = SecuritySurfaceService.DeclaredApis(application);
        declared.Should().ContainSingle();
        declared[0].UrlTemplate.Should().Be("http://bank.test/api/customers/{id}/payees");
        declared[0].Id.Should().Be(SecuritySurfaceService.DeclaredApis(application)[0].Id, "the same declaration is the same target every run");

        var surface = SecurityAttackSurfaceBuilder.Build(Guid.NewGuid(),
            Array.Empty<SecurityAttackSurfaceBuilder.PageInput>(), Array.Empty<SecurityAttackSurfaceBuilder.EndpointInput>(),
            declaredApis: declared);

        var item = surface.Items.Should().ContainSingle().Subject;
        item.RelevantChecks.Should().Contain(SecurityChecks.Bola);
        item.Why.Should().Contain("the application's owner declared").And.NotContain("discovery observed");
    }

    [Fact]
    public void An_api_discovery_already_observed_stays_as_observed()
    {
        var observed = new SecurityAttackSurfaceBuilder.EndpointInput(Guid.NewGuid(), "GET",
            "http://bank.test/api/customers/{id}/payees", "http://bank.test/api/customers/cus-1/payees",
            true, "application/json", null, Seen);
        var declared = new SecurityAttackSurfaceBuilder.EndpointInput(Guid.NewGuid(), "GET",
            "http://bank.test/api/customers/{id}/payees", "http://bank.test/api/customers/{id}/payees", true, null, null, Seen);

        var surface = SecurityAttackSurfaceBuilder.Build(Guid.NewGuid(),
            Array.Empty<SecurityAttackSurfaceBuilder.PageInput>(), new[] { observed }, declaredApis: new[] { declared });

        surface.Items.Should().ContainSingle().Which.Id.Should().Be(observed.Id);
    }

    [Fact]
    public void A_declared_write_with_its_body_is_probed_in_each_field_with_wrong_types_and_extra_fields()
    {
        // NEG-033: a declared API used to reach the surface with no parameters, so the input
        // probes answered "no parameter was discovered" and the extra-field check had no body.
        var application = new Domain.Applications.Application
        {
            BaseUrl = "http://bank.test/",
            TestingConfigJson = new TestingProfile { Knowledge = "api: POST /api/transfers {\"amount\": \"10.00\", \"payeeId\": \"pay-1\"}" }.ToJson()
        };
        var declared = SecuritySurfaceService.DeclaredApis(application).Should().ContainSingle().Subject;
        declared.RequestContentType.Should().Be("application/json");
        declared.RequestSampleJson.Should().Contain("payeeId");

        var item = SecurityAttackSurfaceBuilder.Build(Guid.NewGuid(),
            Array.Empty<SecurityAttackSurfaceBuilder.PageInput>(), Array.Empty<SecurityAttackSurfaceBuilder.EndpointInput>(),
            declaredApis: new[] { declared }).Items.Should().ContainSingle().Subject;
        item.RelevantChecks.Should().Contain(new[] { SecurityChecks.InputValidation, SecurityChecks.MassAssignment });
        item.Parameters.Should().BeEquivalentTo(new[] { "amount", "payeeId" });
        item.RequestSampleJson.Should().Contain("10.00");
    }

    [Theory]
    [InlineData("api: POST /api/transfers {\"amount\": 1}", "POST", "/api/transfers", "{\"amount\": 1}")]
    [InlineData("api: PATCH /api/customers/{customerId} {\"name\": \"x\"}", "PATCH", "/api/customers/{id}", "{\"name\": \"x\"}")]
    [InlineData("api: POST /api/transfers", "POST", "/api/transfers", null)]
    public void An_api_line_may_carry_a_body_after_its_path(string line, string method, string path, string? body)
        => ApplicationKnowledge.Parse(line).Apis.Should().Equal(new DeclaredApi(method, path, body));

    [Theory]
    [InlineData("api: GET /api/a {\"x\": 1}")]          // a GET carries no body a server reads
    [InlineData("api: POST /api/a {not json}")]
    [InlineData("api: POST /api/a [1, 2]")]
    [InlineData("api: POST /api/a {}")]                  // nothing to put a probe beside
    public void A_body_that_cannot_be_used_is_a_problem(string line)
    {
        var known = ApplicationKnowledge.Parse(line);
        known.Apis.Should().BeEmpty();
        known.Problems.Should().ContainSingle(p => p.Contains("JSON object"));
    }

    [Fact]
    public void An_application_with_nothing_declared_has_no_declared_apis()
        => SecuritySurfaceService.DeclaredApis(new Domain.Applications.Application { BaseUrl = "http://bank.test" })
            .Should().BeEmpty();
}
