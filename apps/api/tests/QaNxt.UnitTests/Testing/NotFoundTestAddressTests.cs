using FluentAssertions;
using QaNxt.Application.Testing;
using QaNxt.Domain.Applications;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>
/// The not-found test asked for a record that exists. Its address was built by substituting an
/// absent identifier into the observed sample, which has no placeholders (it is the address of a
/// real record), so nothing was substituted. The test requested /api/accounts/acc-1001, got 200,
/// and would have filed "answers 200 for an identifier that does not exist" against an
/// application behaving correctly. A query placeholder (page={v}) also counted as an identifier.
/// </summary>
public class NotFoundTestAddressTests
{
    private static ApiEndpoint Endpoint(string template, string sample) => new() { Method = "GET", UrlTemplate = template, SampleUrl = sample };

    [Fact]
    public void The_identifier_in_the_path_is_replaced_even_though_the_sample_holds_a_real_one()
        => ApiTestService.NotFoundPath(Endpoint("http://h.test/api/accounts/{id}", "http://h.test/api/accounts/acc-1001"), "absent")
            .Should().Be("/api/accounts/absent");

    [Fact]
    public void The_samples_query_is_kept_so_only_the_identifier_differs()
        => ApiTestService.NotFoundPath(Endpoint("http://h.test/api/accounts/{id}/tx?page={v}", "http://h.test/api/accounts/acc-1/tx?page=1&pageSize=10"), "absent")
            .Should().Be("/api/accounts/absent/tx?page=1&pageSize=10");

    [Theory]
    [InlineData("http://h.test/api/accounts/{id}", true)]
    [InlineData("/api/v1/orders/{orderId}/lines", true)]
    [InlineData("http://h.test/api/transactions?page={v}&pageSize={v}", false)]
    [InlineData("http://h.test/api/accounts/acc-1002/transactions?page={v}", false)]
    [InlineData("http://h.test/api/me", false)]
    public void Only_a_placeholder_in_the_path_names_a_record(string template, bool names)
        => ApiTestService.HasPathPlaceholder(template).Should().Be(names);
}
