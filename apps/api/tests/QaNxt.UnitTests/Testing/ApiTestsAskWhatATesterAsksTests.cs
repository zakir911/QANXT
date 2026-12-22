using FluentAssertions;
using QaNxt.Application.Testing;
using QaNxt.Domain.Applications;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>
/// Generated API tests ask four things a tester asks of an endpoint: whether a 200 hides a
/// failure in its body, whether a field left out crashes it, whether the wrong content type
/// does, and whether a PUT or DELETE done twice is the same as once.
/// </summary>
public class ApiTestsAskWhatATesterAsksTests
{
    private static ApiEndpoint Endpoint(string method, string? request = null, string? response = "{\"id\":1,\"name\":\"a\"}") => new()
    {
        Method = method, UrlTemplate = "/api/orders/{id}", SampleUrl = "https://app.test/api/orders/7",
        RequestSampleJson = request, ResponseSampleJson = response, LastStatusCode = 200, AverageDurationMs = 20, TimesObserved = 3
    };

    [Theory]
    [InlineData("{\"errors\":[{\"message\":\"x\"}],\"data\":null}", false)]
    [InlineData("{\"success\":false}", false)]
    [InlineData("{\"ok\":false}", false)]
    [InlineData("{\"status\":\"error\"}", false)]
    [InlineData("{\"error\":\"declined\"}", false)]
    [InlineData("{\"error\":{\"code\":1}}", false)]
    [InlineData("{\"error\":null,\"errors\":[],\"status\":\"open\",\"success\":true}", true)]
    [InlineData("[1,2]", false)]
    [InlineData("not json", false)]
    public void A_sample_is_clean_only_when_it_is_an_object_reporting_no_failure(string json, bool clean)
        => ResponseErrorMarker.IsCleanObject(json).Should().Be(clean);

    [Fact]
    public void The_positive_test_asks_that_a_200_carries_no_error_only_where_the_observed_one_did_not()
    {
        PositiveTest(Endpoint("GET")).Should().Contain(a => a.Type == AssertionType.ResponseCarriesNoError);
        PositiveTest(Endpoint("GET", response: "{\"error\":\"none today\"}")).Should().NotContain(a => a.Type == AssertionType.ResponseCarriesNoError,
            "an endpoint whose ordinary answer carries an error field would fail for doing what it always did");
    }

    [Fact]
    public void Each_field_is_left_out_in_turn_and_the_answer_need_only_be_clean()
    {
        var plans = ApiTestService.WriteRobustnessTests(Endpoint("POST", "{\"amount\":10,\"payee\":\"p1\"}"), false).ToList();
        var missing = plans.Where(p => p.Item1.Contains("without")).ToList();
        missing.Should().HaveCount(2);
        var withoutAmount = missing.Single(p => p.Item1.Contains("\"amount\"")).Item5.Single();
        withoutAmount.Request.Body.Should().Be("{\"payee\":\"p1\"}");
        withoutAmount.Assertions!.Single().Expected.Should().Be("200-499");
        withoutAmount.Request.FailOnErrorStatus.Should().BeFalse();
    }

    [Fact]
    public void The_same_body_labelled_plain_text_is_sent_once()
    {
        var plain = ApiTestService.WriteRobustnessTests(Endpoint("POST", "{\"amount\":10}"), false).Single(p => p.Item1.Contains("plain text"));
        plain.Item5.Single().Request.ContentType.Should().Be("text/plain");
        plain.Item5.Single().Request.Body.Should().Be("{\"amount\":10}");
    }

    [Fact]
    public void A_delete_is_sent_twice_and_the_second_may_say_already_gone()
    {
        var twice = ApiTestService.WriteRobustnessTests(Endpoint("DELETE"), false).Single();
        twice.Item5.Should().HaveCount(2);
        twice.Item5[1].Assertions!.Single().Expected.Should().Be("2xx,404,410");
    }

    [Fact]
    public void A_put_is_sent_twice_with_its_body_and_must_succeed_both_times()
    {
        var twice = ApiTestService.WriteRobustnessTests(Endpoint("PUT", "{\"name\":\"b\"}"), false).Single(p => p.Item1.Contains("twice"));
        twice.Item5.Should().HaveCount(2).And.OnlyContain(s => s.Request.Body == "{\"name\":\"b\"}");
        twice.Item5[1].Assertions!.Single().Expected.Should().Be("2xx");
    }

    [Fact]
    public void A_post_without_an_observed_body_gets_none_of_these()
        => ApiTestService.WriteRobustnessTests(Endpoint("POST"), false).Should().BeEmpty();

    private static IReadOnlyList<QaNxt.Application.Testing.ApiAssertionRequest> PositiveTest(ApiEndpoint endpoint)
        => ApiTestService.PositiveTest(endpoint, null, 200, false).Item5.Assertions!;
}
