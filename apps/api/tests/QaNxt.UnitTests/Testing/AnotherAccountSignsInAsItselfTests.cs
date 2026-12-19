using FluentAssertions;
using QaNxt.Application.Applications;
using QaNxt.Application.Testing;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>Which credentials a test signs in with when it belongs to a screen only another
/// configured account reached.</summary>
public class AnotherAccountSignsInAsItselfTests
{
    private static readonly ApplicationCredentials Credentials = new(
        "customer.okafor", "customer-pass", "primary-token", "{\"cookies\":[]}", "static", "123456",
        new[]
        {
            new ApplicationIdentity("supervisor vance", "s.vance", "supervisor-pass", "supervisor"),
            new ApplicationIdentity("", "t.duarte", "teller-pass", "teller"),
            new ApplicationIdentity("auditor", "a.sima", "", "auditor")
        });

    [Fact]
    public void A_test_with_no_account_runs_as_the_primary_one_unchanged()
        => ExecutionIdentity.For(Credentials, null).Should().BeSameAs(Credentials);

    [Fact]
    public void A_test_for_another_account_signs_in_as_that_account_and_carries_nothing_of_the_primary()
    {
        var signIn = ExecutionIdentity.For(Credentials, " Supervisor Vance ")!;

        signIn.Username.Should().Be("s.vance");
        signIn.Password.Should().Be("supervisor-pass");
        // The primary's token and browser state would sign the test in as the customer however
        // the form was filled.
        signIn.BearerToken.Should().BeNull();
        signIn.StorageStateJson.Should().BeNull();
        signIn.OtpValue.Should().BeNull();
    }

    [Fact]
    public void An_account_with_no_label_is_known_by_its_username()
        => ExecutionIdentity.For(Credentials, "t.duarte")!.Password.Should().Be("teller-pass");

    [Fact]
    public void An_account_that_is_gone_or_has_no_password_cannot_be_signed_in_as()
    {
        ExecutionIdentity.For(Credentials, "manager reyes").Should().BeNull();
        ExecutionIdentity.For(Credentials, "auditor").Should().BeNull();
        ExecutionIdentity.ConfiguredAccounts(Credentials).Should().BeEquivalentTo(new[] { "supervisor vance", "t.duarte" });
    }
}
