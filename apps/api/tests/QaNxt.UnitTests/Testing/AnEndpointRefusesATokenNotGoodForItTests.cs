using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Testing;
using QaNxt.Domain.Applications;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>API-014: a made-up token for a token application, and expired and wrong-scope
/// tokens only when the owner supplies them, each sent with nothing else and refused.</summary>
public class AnEndpointRefusesATokenNotGoodForItTests
{
    private static readonly ApiEndpoint Endpoint = new()
    {
        Method = "GET", UrlTemplate = "/api/accounts/{id}", SampleUrl = "https://app.test/api/accounts/7", RequiresAuthentication = true
    };

    private static readonly BrowserActionPolicy Policy = new(AllowScriptExecution: false, AllowXPathLocators: true, (string url, out string reason) => { reason = ""; return true; });

    [Theory]
    [InlineData(AuthenticationStrategy.BearerToken, 1)]
    [InlineData(AuthenticationStrategy.TokenLogin, 1)]
    [InlineData(AuthenticationStrategy.FormLogin, 0)]
    [InlineData(AuthenticationStrategy.None, 0)]
    public void A_made_up_token_is_sent_only_to_an_application_that_signs_in_with_tokens(AuthenticationStrategy strategy, int expected)
        => ApiTestService.TokenTests(Endpoint, strategy, null, null).Should().HaveCount(expected);

    [Fact]
    public void Each_token_travels_as_a_bearer_in_a_request_of_its_own_and_must_be_refused()
    {
        var tests = ApiTestService.TokenTests(Endpoint, AuthenticationStrategy.BearerToken, "expiredToken", "auditorToken").ToList();
        tests.Select(t => t.Item5.Request.Auth!.Token).Should().Equal("${unique:notAToken}", "${secret:expiredToken}", "${secret:auditorToken}");
        tests.Select(t => t.Item1).Should().Equal(
            "GET /api/accounts/{id} refuses a made-up token", "GET /api/accounts/{id} refuses an expired token",
            "GET /api/accounts/{id} refuses a token without the scope");
        foreach (var t in tests)
        {
            t.Item5.Request.Auth!.Mode.Should().Be(ApiAuthMode.Bearer, "a bearer request runs in a context of its own, with no session cookies");
            t.Item5.Request.Path.Should().Be("/api/accounts/7");
            t.Item5.Request.FailOnErrorStatus.Should().BeFalse();
            t.Item5.Assertions!.Single().Expected.Should().Be("401,403");
            ApiRequestValidator.Validate(t.Item5.Request, Policy).IsValid.Should().BeTrue(t.Item1);
        }
    }

    [Fact]
    public void A_secret_name_that_could_not_be_a_secret_is_not_written_into_a_test()
        => ApiTestService.TokenTests(Endpoint, AuthenticationStrategy.FormLogin, "bad name}", "${secret:x}").Should().BeEmpty();

    [Fact]
    public void A_made_up_value_may_stand_for_a_token_but_a_literal_still_may_not()
    {
        ApiRequestValidator.Validate(new ApiRequestDescriptor { Method = "GET", Path = "/a", Auth = new ApiAuthDescriptor { Mode = ApiAuthMode.Bearer, Token = "${unique:x}" } }, Policy).IsValid.Should().BeTrue();
        ApiRequestValidator.Validate(new ApiRequestDescriptor { Method = "GET", Path = "/a", Auth = new ApiAuthDescriptor { Mode = ApiAuthMode.Bearer, Token = "abc123" } }, Policy).IsValid.Should().BeFalse();
        ApiRequestValidator.Validate(new ApiRequestDescriptor { Method = "GET", Path = "/a", Auth = new ApiAuthDescriptor { Mode = ApiAuthMode.Bearer, Token = "${unique:x}abc" } }, Policy).IsValid.Should().BeFalse();
    }
}
