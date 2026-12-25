using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>FUN-006, SMK-005, DEP-012, MOB-015 asked once of the application, and the page checks
/// of the second P2/P3 batch: which screens each is asked of.</summary>
public class SiteChecksTests
{
    private static JsonElement ValueOf(DesignedTest t) => JsonDocument.Parse(t.Steps.Last().Value!).RootElement;

    [Fact]
    public void Each_site_check_is_designed_once_with_the_base_address()
    {
        var tests = SiteChecks.Tests("https://app.test/", EnvironmentKind.Staging, null, new TestingProfile());
        tests.Select(t => t.Technique).Should().Equal("missing-address", "health-address", "not-indexable", "works-offline");
        tests.Select(t => t.Steps.Last().Action).Should().Equal(BrowserActionType.AssertMissingAddressHandled, BrowserActionType.AssertHealthAddressHealthy,
            BrowserActionType.AssertNotIndexable, BrowserActionType.AssertWorksOffline);
        tests.Should().OnlyContain(t => ValueOf(t).GetProperty("base").GetString() == "https://app.test");
        tests.Select(t => t.Key).Should().OnlyHaveUniqueItems();
    }

    [Fact]
    public void The_environment_and_the_health_address_reach_the_worker()
    {
        var tests = SiteChecks.Tests("https://app.test", EnvironmentKind.Uat, "/healthz", new TestingProfile());
        ValueOf(tests.Single(t => t.Technique == "not-indexable")).GetProperty("environment").GetString().Should().Be("Uat");
        ValueOf(tests.Single(t => t.Technique == "health-address")).GetProperty("path").GetString().Should().Be("/healthz");
        tests.Single(t => t.Technique == "health-address").Objective.Should().Contain("/healthz");
    }

    [Fact]
    public void An_unknown_environment_is_sent_as_unknown_so_the_worker_reaches_no_verdict()
    {
        var test = SiteChecks.Tests("https://app.test", null, null, new TestingProfile()).Single(t => t.Technique == "not-indexable");
        // Nulls are left out of the JSON; the worker reads a missing environment as unknown.
        (ValueOf(test).TryGetProperty("environment", out var e) ? e.ValueKind : JsonValueKind.Null).Should().Be(JsonValueKind.Null);
        test.Objective.Should().Contain("not known");
    }

    [Fact]
    public void A_profile_without_their_categories_gets_none()
        => SiteChecks.Tests("https://app.test", EnvironmentKind.Qa, null, new TestingProfile { Mode = TestingMode.Custom, Categories = new() { TestCategory.Visual } })
            .Should().BeEmpty();

    [Fact]
    public void The_health_statement_is_read_once()
    {
        var statements = OwnerExpectations.Parse("health /healthz\nhealth /status");
        statements.Healths.Should().ContainSingle().Which.Path.Should().Be("/healthz");
        statements.Problems.Should().ContainSingle().Which.Reason.Should().Contain("already stated as /healthz");
        OwnerExpectations.Parse("health").Problems.Single().Reason.Should().Contain("Write it as: health /healthz");
    }

    private static PageDesign Design(PageKind kind, string route, params ElementKind[] kinds)
    {
        var elements = kinds.Select(k => new DesignElement(Guid.NewGuid(), k, "x", true, new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "x", Name = "x" })).ToList();
        var page = new DesignPage(Guid.NewGuid(), $"https://app.test{route}", route, "T", kind, true, 200, elements);
        return PageTestDesigner.Design(new PageDesignContext(page, Array.Empty<NavigationHop>(), true, new HashSet<string>(), new TestingProfile()));
    }

    [Fact]
    public void Every_page_is_asked_about_script_language_breakpoints_and_safe_area()
    {
        var d = Design(PageKind.Detail, "/orders/1", ElementKind.Heading);
        var actions = d.Tests.ToDictionary(t => t.Technique, t => t.Steps.Last().Action);
        actions["without-script"].Should().Be(BrowserActionType.AssertWorksWithoutScript);
        actions["unsupported-language"].Should().Be(BrowserActionType.AssertUnsupportedLanguageHandled);
        actions["breakpoints"].Should().Be(BrowserActionType.AssertBreakpointsHold);
        actions["safe-area"].Should().Be(BrowserActionType.AssertSafeAreaRespected);
        // A detail page is not where server and front-end settings are read, and has no dialog or long list.
        actions.Keys.Should().NotContain(new[] { "pixel-ratios", "content-blocker", "static-cached", "text-compressed", "scrolls-smoothly", "memory-stable" });
    }

    [Fact]
    public void The_entry_page_is_asked_about_ratios_blockers_caching_and_compression()
    {
        var actions = Design(PageKind.Unknown, "/", ElementKind.Heading).Tests.ToDictionary(t => t.Technique, t => t.Steps.Last().Action);
        actions["pixel-ratios"].Should().Be(BrowserActionType.AssertHoldsAtPixelRatios);
        actions["content-blocker"].Should().Be(BrowserActionType.AssertWorksWithContentBlocker);
        actions["static-cached"].Should().Be(BrowserActionType.AssertStaticFilesCached);
        actions["text-compressed"].Should().Be(BrowserActionType.AssertTextCompressed);
        actions.Keys.Should().NotContain("scrolls-smoothly");
    }

    [Fact]
    public void A_list_with_a_button_is_asked_about_scrolling_and_memory()
    {
        var actions = Design(PageKind.List, "/orders", ElementKind.Button).Tests.ToDictionary(t => t.Technique, t => t.Steps.Last().Action);
        actions["scrolls-smoothly"].Should().Be(BrowserActionType.AssertScrollsSmoothly);
        actions["memory-stable"].Should().Be(BrowserActionType.AssertNoMemoryGrowth);
        actions["static-cached"].Should().Be(BrowserActionType.AssertStaticFilesCached);
    }
}
