using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>API-028 and API-009: a response time and a request size the owner states, read from the
/// business rules and carried to what checks them. Without a statement neither is judged.</summary>
public class StatedLimitsTests
{
    [Fact]
    public void A_response_time_is_read_in_ms_or_s_and_defaults_to_GET()
    {
        var s = OwnerExpectations.Parse("response-time GET /api/orders 500ms\nresponse-time /api/health 2s\nresponse-time HEAD /files 80ms");
        s.Problems.Should().BeEmpty();
        s.ResponseTimes.Select(r => (r.Method, r.Path, r.Milliseconds, r.Line)).Should().Equal(("GET", "/api/orders", 500, 1), ("GET", "/api/health", 2000, 2), ("HEAD", "/files", 80, 3));
        s.Any.Should().BeTrue();
    }

    [Theory]
    [InlineData("response-time POST /api/orders 500ms", "Only a read is timed")]
    [InlineData("response-time GET /api/orders 0ms", "more than zero")]
    [InlineData("response-time /api/orders fast", "Write it as: response-time GET /api/orders 500ms")]
    [InlineData("request-limit 1GB", "Write it as: request-limit 1MB")]
    [InlineData("request-limit 65MB", "at most 64MB")]
    [InlineData("request-limit 1MB\nrequest-limit 2MB", "already stated, on line 1")]
    public void A_statement_that_cannot_be_used_says_why(string text, string expected)
    {
        var s = OwnerExpectations.Parse(text);
        s.Problems.Should().ContainSingle().Which.Reason.Should().Contain(expected);
        s.ResponseTimes.Should().BeEmpty();
    }

    [Theory]
    [InlineData("request-limit 1MB", 1024L * 1024)]
    [InlineData("request-limit 256kb", 256L * 1024)]
    [InlineData("request-limit 5000b", 5000L)]
    public void A_request_limit_is_read_in_bytes(string text, long bytes)
        => OwnerExpectations.Parse(text).RequestLimitBytes.Should().Be(bytes);

    [Fact]
    public void Nothing_stated_means_nothing_judged()
    {
        var s = OwnerExpectations.Parse("health /healthz");
        s.RequestLimitBytes.Should().BeNull();
        SiteChecks.Tests("https://app.test", null, null, new TestingProfile(), s.ResponseTimes).Should().NotContain(t => t.Technique == "response-time");
    }

    [Fact]
    public void Each_stated_time_becomes_one_performance_test_carrying_the_address_and_the_limit()
    {
        var s = OwnerExpectations.Parse("response-time GET /api/orders 500ms\nresponse-time /api/customers 1s");
        var timed = SiteChecks.Tests("https://app.test/", null, null, new TestingProfile(), s.ResponseTimes).Where(t => t.Technique == "response-time").ToList();
        timed.Select(t => t.Name).Should().Equal("GET /api/orders answers within 500 ms at the 95th percentile", "GET /api/customers answers within 1000 ms at the 95th percentile");
        timed.Should().OnlyContain(t => t.Category == TestCategory.Performance && t.Steps.Last().Action == BrowserActionType.AssertResponseTimeWithin);
        var value = JsonDocument.Parse(timed[0].Steps.Last().Value!).RootElement;
        (value.GetProperty("base").GetString(), value.GetProperty("method").GetString(), value.GetProperty("path").GetString(), value.GetProperty("limitMs").GetInt32(), value.GetProperty("samples").GetInt32())
            .Should().Be(("https://app.test", "GET", "/api/orders", 500, 20));
        timed.Select(t => t.Key).Should().OnlyHaveUniqueItems();
        timed[1].Objective.Should().StartWith("The owner stated, on line 2 of the business rules,");
    }
}

/// <summary>API-026: a live connection discovery saw is dropped once by one site-level test.</summary>
public class SocketReconnectDesignTests
{
    [Fact]
    public void A_recorded_socket_becomes_one_test_carrying_the_paths_and_at_most_eight_pages()
    {
        var pages = Enumerable.Range(1, 10).Select(i => $"https://app.test/p{i}").ToList();
        var tests = SiteChecks.Tests("https://app.test", null, null, new TestingProfile(), null, new[] { "/live" }, pages);
        var t = tests.Single(x => x.Technique == "socket-reconnect");
        t.Steps.Last().Action.Should().Be(BrowserActionType.AssertSocketReconnects);
        var v = System.Text.Json.JsonDocument.Parse(t.Steps.Last().Value!).RootElement;
        v.GetProperty("pages").GetArrayLength().Should().Be(8);
        v.GetProperty("paths")[0].GetString().Should().Be("/live");
    }

    [Fact]
    public void No_recorded_socket_or_no_page_means_no_test()
    {
        SiteChecks.Tests("https://app.test", null, null, new TestingProfile(), null, Array.Empty<string>(), new[] { "https://app.test/a" })
            .Should().NotContain(t => t.Technique == "socket-reconnect");
        SiteChecks.Tests("https://app.test", null, null, new TestingProfile(), null, new[] { "/live" }, Array.Empty<string>())
            .Should().NotContain(t => t.Technique == "socket-reconnect");
    }
}
