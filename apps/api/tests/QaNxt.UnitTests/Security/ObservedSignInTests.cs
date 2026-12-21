using FluentAssertions;
using QaNxt.Application.Security;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Security;

/// <summary>
/// Defect 236: where a client-rendered application signs in.
///
/// A form login's declared address is the page the form is on. On shift-roster that page is the
/// application shell, which answers every request 200, so the lockout check read six identical
/// shells as six failed sign-ins never throttled, and the default-password check read them as
/// no default working. Discovery had watched the application's own code send
/// <c>POST /api/session</c> with <c>{"username","password"}</c>. That observation is now the
/// declaration, unless the owner named a token endpoint.
/// </summary>
public sealed class ObservedSignInTests
{
    private const string Redacted = "***REDACTED***";

    private static ObservedRequest SignIn(string url = "http://roster.test/api/session",
        string body = $$"""{"username":"{{Redacted}}","password":"{{Redacted}}"}""",
        string contentType = "application/json")
        => new("POST", url, contentType, body);

    private static Domain.Applications.Application FormLogin(string? flow = null) => new()
    {
        BaseUrl = "http://roster.test/roster",
        LoginUrl = "http://roster.test/",
        AuthStrategy = AuthenticationStrategy.FormLogin,
        LoginFlowJson = flow
    };

    [Fact]
    public void The_sign_in_the_application_was_seen_making_is_used_over_the_page()
    {
        var declared = SecuritySurfaceService.DeclaredSignIn(FormLogin(), new[]
        {
            SignIn(),
            new ObservedRequest("POST", "http://roster.test/api/shifts/sh-1/approve", "application/json", """{"note":"ok"}""")
        });

        declared.Should().NotBeNull();
        declared!.Endpoint.Should().Be("http://roster.test/api/session");
        declared.ContentType.Should().Be("json");
        declared.UsernameField.Should().Be("username");
        declared.PasswordField.Should().Be("password");
    }

    [Fact]
    public void Without_an_observation_the_page_is_still_the_declaration()
    {
        // The paired case: a server-rendered form login, whose page posts to itself.
        var declared = SecuritySurfaceService.DeclaredSignIn(FormLogin(), Array.Empty<ObservedRequest>());

        declared!.Endpoint.Should().Be("http://roster.test/");
        declared.ContentType.Should().Be("form");
    }

    [Fact]
    public void A_token_endpoint_the_owner_named_wins_over_what_was_seen()
    {
        var declared = SecuritySurfaceService.DeclaredSignIn(
            FormLogin("""{"tokenEndpoint":"http://roster.test/api/auth/token"}"""), new[] { SignIn() });

        declared!.Endpoint.Should().Be("http://roster.test/api/auth/token");
    }

    [Fact]
    public void The_field_names_are_the_ones_the_application_sent()
    {
        var declared = SecuritySurfaceService.ObservedSignIn(new[]
        {
            SignIn(body: $$"""{"email":"{{Redacted}}","pwd":"{{Redacted}}","remember":true}""")
        });

        declared!.UsernameField.Should().Be("email");
        declared.PasswordField.Should().Be("pwd");
    }

    [Theory]
    // A change of password carries the two fields and more.
    [InlineData("""{"username":"a","password":"b","newPassword":"c","confirm":"c"}""")]
    // No identity beside the password: a re-authentication prompt, not a sign-in.
    [InlineData("""{"password":"b"}""")]
    // Not an object.
    [InlineData("""["username","password"]""")]
    [InlineData("not json")]
    public void A_body_that_is_not_a_sign_in_is_not_read_as_one(string body)
        => SecuritySurfaceService.ObservedSignIn(new[] { SignIn(body: body) }).Should().BeNull();

    [Fact]
    public void A_form_encoded_or_non_POST_request_is_not_read_as_one()
    {
        SecuritySurfaceService.ObservedSignIn(new[] { SignIn(contentType: "application/x-www-form-urlencoded") })
            .Should().BeNull();
        SecuritySurfaceService.ObservedSignIn(new[]
            {
                new ObservedRequest("PUT", "http://roster.test/api/session", "application/json",
                    """{"username":"a","password":"b"}""")
            })
            .Should().BeNull();
    }

    [Fact]
    public void Two_addresses_that_fit_are_a_guess_and_neither_is_chosen()
    {
        SecuritySurfaceService.ObservedSignIn(new[]
            {
                SignIn(), SignIn(url: "http://roster.test/api/admin/session")
            })
            .Should().BeNull();
    }

    [Fact]
    public void One_address_seen_twice_is_still_one()
        => SecuritySurfaceService.ObservedSignIn(new[] { SignIn(), SignIn() }).Should().NotBeNull();
}
