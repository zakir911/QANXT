using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>SMK-006, PER-004, USA-001, UIV-015, UIV-008, UIV-010, FUN-023, DAT-003, CMP-003,
/// SMK-016: what the owner states about the whole application, and the test each designs.</summary>
public class SiteStatementTests
{
    private const string Rules = """
        version 2.4.1 at /api/version
        page-budget 1500KB 60 requests 40% unused
        clicks /payments/new 3
        glossary "Sign in" not "Log in", "Login"
        style fonts "Inter", "Arial"
        style colours 0A2540, fff
        logo img.site-logo
        default /customers/new "Country" "United Kingdom"
        default /customers/new "Middle name" ""
        cookies session, _ga*
        service https://maps.example.com/health 200
        """;

    private static OwnerExpectations.Statements Parse(string text) => OwnerExpectations.Parse(text);

    [Fact]
    public void Every_statement_is_read_with_its_values()
    {
        var parsed = Parse(Rules);
        parsed.Problems.Select(p => $"{p.Line}: {p.Reason}").Should().BeEmpty();
        var site = parsed.Site;
        site.Versions.Single().Should().Be(new SiteExpectations.Version("2.4.1", "/api/version", 1));
        site.Budgets.Single().Should().Be(new SiteExpectations.Budget(1500 * 1024, 60, 0.4, 2));
        site.ClickLimits.Single().Should().Be(new SiteExpectations.ClickLimit("/payments/new", 3, 3));
        site.Glossary.Single().Right.Should().Be("Sign in");
        site.Glossary.Single().Wrong.Should().Equal("Log in", "Login");
        site.Fonts.Should().Equal("Inter", "Arial");
        site.Colours.Should().Equal("#0a2540", "#fff");
        site.Logos.Should().Equal("img.site-logo");
        site.Defaults.Select(d => (d.Field, d.Expected)).Should().Equal(("Country", "United Kingdom"), ("Middle name", ""));
        site.Cookies.Should().Equal("session", "_ga*");
        site.Services.Single().Should().Be(new SiteExpectations.Service("https://maps.example.com/health", 200, 11));
        parsed.Any.Should().BeTrue();
    }

    [Theory]
    [InlineData("version 2.4.1", "Write it as: version 2.4.1 at /api/version")]
    [InlineData("page-budget lots", "Write it as: page-budget 1500KB 60 requests 40% unused (any of the three)")]
    [InlineData("page-budget 0KB", "A page budget has to be more than zero.")]
    [InlineData("page-budget 150% unused", "An unused share is a percentage from 0 to 100.")]
    [InlineData("clicks /pay 9", "State a click limit from 1 to 6; the search follows every link a person sees, and beyond six that is most of the application.")]
    [InlineData("glossary \"Sign in\" not \"sign in\"", "\"Sign in\" cannot be both the right name and a wrong one.")]
    [InlineData("style colours red", "Write it as: style fonts \"Inter\", \"Arial\" or style colours 0a2540, ffffff (hex, without #)")]
    [InlineData("default /x \"Country\"", "Write it as: default /customers/new \"Country\" \"United Kingdom\" (\"\" for empty)")]
    [InlineData("service maps.example.com 200", "Write it as: service https://maps.example.com/health 200")]
    public void A_statement_that_cannot_be_read_says_how_to_write_it(string line, string reason)
    {
        Parse(line).Problems.Single().Reason.Should().Be(reason);
    }

    [Fact]
    public void A_second_build_or_budget_is_refused_naming_the_first()
    {
        Parse("version 1.0 at /a\nversion 2.0 at /b").Problems.Single().Reason.Should().Be("The build meant to be deployed is already stated, on line 1.");
        Parse("page-budget 10 requests\npage-budget 20 requests").Problems.Single().Reason.Should().Be("The page budget is already stated, on line 1.");
        Parse("page-budget 2MB").Site.Budgets.Single().Should().Be(new SiteExpectations.Budget(2L * 1024 * 1024, null, null, 1));
    }

    [Fact]
    public void Each_statement_designs_one_site_test_with_its_value_whatever_the_profile()
    {
        var site = Parse(Rules).Site;
        var pages = Enumerable.Range(1, 10).Select(i => $"https://app.test/p{i}").ToList();
        var tests = SiteChecks.Tests("https://app.test/", null, null, new TestingProfile { Categories = new List<TestCategory> { TestCategory.Accessibility } }, null, null, pages, site);
        var byAction = tests.Where(t => t.Key.StartsWith("site:", StringComparison.Ordinal)).ToDictionary(t => t.Key, t => t.Steps.Last());
        byAction.Keys.Should().Contain(new[] { "site:version", "site:page-budget", "site:clicks:/payments/new", "site:glossary", "site:style-guide",
            "site:logo:img.site-logo", "site:default:/customers/new:Country", "site:default:/customers/new:Middle name", "site:cookie-policy", "site:third-party" });
        byAction["site:version"].Action.Should().Be(BrowserActionType.AssertVersionShown);
        Json(byAction["site:version"]).GetProperty("version").GetString().Should().Be("2.4.1");
        var budget = Json(byAction["site:page-budget"]);
        (budget.GetProperty("maxBytes").GetInt64(), budget.GetProperty("maxRequests").GetInt32(), budget.GetProperty("maxUnusedShare").GetDouble()).Should().Be((1536000L, 60, 0.4));
        budget.GetProperty("pages").GetArrayLength().Should().Be(8);
        Json(byAction["site:clicks:/payments/new"]).GetProperty("clicks").GetInt32().Should().Be(3);
        Json(byAction["site:glossary"]).GetProperty("terms")[0].GetProperty("wrong")[1].GetString().Should().Be("Login");
        Json(byAction["site:style-guide"]).GetProperty("colours")[0].GetString().Should().Be("#0a2540");
        Json(byAction["site:default:/customers/new:Middle name"]).GetProperty("expected").GetString().Should().Be("");
        Json(byAction["site:cookie-policy"]).GetProperty("allowed")[1].GetString().Should().Be("_ga*");
        Json(byAction["site:third-party"]).GetProperty("services")[0].GetProperty("status").GetInt32().Should().Be(200);
        byAction["site:logo:img.site-logo"].Action.Should().Be(BrowserActionType.AssertLogoUndistorted);
    }

    [Fact]
    public void With_nothing_stated_no_such_test_is_designed_and_with_no_page_the_start_page_is_used()
    {
        SiteChecks.Tests("https://app.test", null, null, new TestingProfile(), null, null, null, new SiteExpectations())
            .Should().NotContain(t => t.Technique == "glossary" || t.Technique == "build-version");
        var tests = SiteChecks.Tests("https://app.test", null, null, new TestingProfile(), null, null, null, Parse("cookies session").Site);
        Json(tests.Single(t => t.Technique == "cookie-policy").Steps.Last()).GetProperty("pages")[0].GetString().Should().Be("https://app.test/");
    }

    private static JsonElement Json(DesignedStep step) => JsonDocument.Parse(step.Value!).RootElement;

    [Fact]
    public void Reading_level_units_minified_scripts_and_production_are_read_and_each_designs_its_test()
    {
        var parsed = Parse("reading-level 8\nunits metric\nminified-scripts\nproduction https://app.example.com/");
        parsed.Problems.Should().BeEmpty();
        var site = parsed.Site;
        (site.ReadingGrade, site.Units, site.MinifiedScripts, site.Production).Should().Be((8, "metric", true, "https://app.example.com"));
        var pages = new List<string> { "https://test.app/orders?page=2", "https://test.app/" };
        var tests = SiteChecks.Tests("https://test.app", null, null, new TestingProfile(), null, null, pages, site).ToDictionary(t => t.Key, t => t.Steps.Last());
        Json(tests["site:reading-level"]).GetProperty("maxGrade").GetInt32().Should().Be(8);
        tests["site:reading-level"].Action.Should().Be(BrowserActionType.AssertReadingLevel);
        Json(tests["site:units"]).GetProperty("system").GetString().Should().Be("metric");
        tests["site:minified-scripts"].Action.Should().Be(BrowserActionType.AssertScriptsMinified);
        var production = Json(tests["site:matches-production"]);
        production.GetProperty("production").GetString().Should().Be("https://app.example.com");
        production.GetProperty("paths").EnumerateArray().Select(x => x.GetString()).Should().Equal("/", "/orders?page=2");
        Parse("units").Site.Any.Should().BeFalse();
        Parse("units metric").Site.Any.Should().BeTrue("one statement alone is enough to design its test");
    }

    [Theory]
    [InlineData("reading-level 30", "State a reading grade from 1 to 18: the school year a reader needs (8 is plain English).")]
    [InlineData("units furlongs", "Write it as: units metric (or units imperial)")]
    [InlineData("production https://app.example.com/login", "Write it as: production https://app.example.com (the address only, no path)")]
    public void Each_new_statement_says_how_to_write_it(string line, string reason)
        => Parse(line).Problems.Single().Reason.Should().Be(reason);

    [Fact]
    public void Mapped_pages_get_the_general_checks_by_profile_and_the_walk_seed_is_stable()
    {
        var pages = Enumerable.Range(1, 10).Select(i => $"https://app.test/p{i}").ToList();
        var all = SiteChecks.Tests("https://app.test", null, null, new TestingProfile { Categories = TestingProfile.AllCategories.ToList() }, null, null, pages)
            .Where(t => t.Key.StartsWith("site:", StringComparison.Ordinal)).ToDictionary(t => t.Key);
        all.Keys.Should().Contain(new[] { "site:aligned", "site:charts", "site:spelling" });
        Json(all["site:spelling"].Steps.Last()).GetProperty("pages").GetArrayLength().Should().Be(10, "spelling reads up to twelve pages, and ten were mapped");
        all.Keys.Should().Contain(new[] { "site:focus-not-hidden", "site:media", "site:wide-content", "site:tables", "site:disabled-look", "site:consistency", "site:browser-features", "site:seeded-walk" });
        all["site:wide-content"].Steps.Last().Action.Should().Be(BrowserActionType.AssertWideContentScrolls);
        Json(all["site:tables"].Steps.Last()).GetProperty("pages").GetArrayLength().Should().Be(8);
        var walk = Json(all["site:seeded-walk"].Steps.Last());
        walk.GetProperty("seed").GetInt32().Should().Be(SiteChecks.Seed("https://app.test")).And.BeInRange(1, 100000);
        walk.GetProperty("steps").GetInt32().Should().Be(15);
        SiteChecks.Seed("https://app.test").Should().Be(SiteChecks.Seed("HTTPS://APP.TEST")).And.NotBe(SiteChecks.Seed("https://other.test"));

        var onlyVisual = SiteChecks.Tests("https://app.test", null, null, new TestingProfile { Mode = TestingMode.Custom, Categories = new List<TestCategory> { TestCategory.Visual } }, null, null, pages)
            .Select(t => t.Key).Where(k => k.StartsWith("site:", StringComparison.Ordinal)).ToList();
        onlyVisual.Should().Contain("site:tables").And.Contain("site:disabled-look").And.NotContain("site:media").And.NotContain("site:seeded-walk").And.NotContain("site:wide-content");
        SiteChecks.Tests("https://app.test", null, null, new TestingProfile { Categories = TestingProfile.AllCategories.ToList() }).Should().NotContain(t => t.Key == "site:tables");
    }

    [Fact]
    public void A_slow_phone_limit_designs_its_test()
    {
        var site = Parse("low-end 4.5s").Site;
        site.LowEndLimit.Should().Be(TimeSpan.FromSeconds(4.5));
        var test = SiteChecks.Tests("https://app.test", null, null, new TestingProfile(), null, null, null, site).Single(t => t.Key == "site:low-end");
        Json(test.Steps.Last()).GetProperty("limitMs").GetInt32().Should().Be(4500);
        Parse("low-end 0s").Problems.Single().Reason.Should().Be("A slow-phone time limit has to be more than zero.");
        Parse("low-end soon").Problems.Single().Reason.Should().Be("Write it as: low-end 5s (the start page on a slow phone)");
    }

    /// <summary>PER-017, CBR-010, USA-011: three page-behaviour checks, each under its own category.</summary>
    [Fact]
    public void Repeated_requests_autofill_and_dead_clicks_are_designed_by_category()
    {
        var pages = new[] { "https://app.test/a", "https://app.test/b" };
        var all = SiteChecks.Tests("https://app.test", null, null, new TestingProfile { Categories = TestingProfile.AllCategories.ToList() }, null, null, pages).ToDictionary(t => t.Key);
        all["site:repeated-requests"].Steps.Last().Action.Should().Be(BrowserActionType.AssertNoRepeatedRequests);
        all["site:repeated-requests"].Category.Should().Be(TestCategory.Performance);
        all["site:autofill"].Steps.Last().Action.Should().Be(BrowserActionType.AssertAutofillAccepted);
        all["site:autofill"].Category.Should().Be(TestCategory.Functional);
        all["site:dead-clicks"].Steps.Last().Action.Should().Be(BrowserActionType.AssertNoDeadClicks);
        all["site:dead-clicks"].Category.Should().Be(TestCategory.Usability);
        Json(all["site:dead-clicks"].Steps.Last()).GetProperty("pages").GetArrayLength().Should().Be(2);

        var only = (TestCategory c) => SiteChecks.Tests("https://app.test", null, null, new TestingProfile { Mode = TestingMode.Custom, Categories = new List<TestCategory> { c } }, null, null, pages).Select(t => t.Key).ToList();
        only(TestCategory.Performance).Should().Contain("site:repeated-requests").And.NotContain("site:autofill").And.NotContain("site:dead-clicks");
        only(TestCategory.Usability).Should().Contain("site:dead-clicks").And.NotContain("site:repeated-requests");
        only(TestCategory.Functional).Should().Contain("site:autofill").And.NotContain("site:dead-clicks");
        all["site:feature-fallbacks"].Steps.Last().Action.Should().Be(BrowserActionType.AssertFeatureFallbacks);
        only(TestCategory.Compatibility).Should().Contain("site:feature-fallbacks").And.NotContain("site:autofill");
        only(TestCategory.Usability).Should().NotContain("site:feature-fallbacks");
    }

    /// <summary>ACC-018: the time-limit check watches the stated length, or 30 minutes, on the first mapped page.</summary>
    [Fact]
    public void A_stated_time_limit_sets_how_long_the_check_watches_and_without_one_it_watches_thirty_minutes()
    {
        var pages = new[] { "https://app.test/home", "https://app.test/b" };
        var stated = SiteChecks.Tests("https://app.test", null, null, new TestingProfile(), null, null, pages, Parse("time-limit 20m").Site).Single(t => t.Key == "site:time-limit");
        stated.Steps.Last().Action.Should().Be(BrowserActionType.AssertTimeLimitExtendable);
        Json(stated.Steps.Last()).GetProperty("limitMinutes").GetInt32().Should().Be(20);
        Json(stated.Steps.Last()).GetProperty("page").GetString().Should().Be("https://app.test/home");
        Json(stated.Steps.Last()).GetProperty("pages").GetArrayLength().Should().Be(2, "a first page this account is refused is passed over for the next");
        stated.Category.Should().Be(TestCategory.Accessibility);

        var unstated = SiteChecks.Tests("https://app.test", null, null, new TestingProfile(), null, null, pages).Single(t => t.Key == "site:time-limit");
        Json(unstated.Steps.Last()).GetProperty("limitMinutes").GetInt32().Should().Be(30);
        unstated.Objective.Should().Contain("no time-limit was stated, so 30");

        Parse("time-limit 0m").Problems.Single().Reason.Should().Be("A session time limit is between 1 and 120 minutes.");
        Parse("time-limit soon").Problems.Single().Reason.Should().Be("Write it as: time-limit 20m (how long a session lasts without activity)");
        SiteChecks.Tests("https://app.test", null, null, new TestingProfile { Mode = TestingMode.Custom, Categories = new List<TestCategory> { TestCategory.Visual } }, null, null, pages)
            .Should().NotContain(t => t.Key == "site:time-limit");
    }

    [Fact]
    public void Words_the_owner_approves_reach_the_spelling_check()
    {
        var site = Parse("spelling allow \"Qanxt\", \"Payee\"").Site;
        site.ApprovedWords.Should().Equal("Qanxt", "Payee");
        var test = SiteChecks.Tests("https://app.test", null, null, new TestingProfile(), null, null, new[] { "https://app.test/a" }, site).Single(t => t.Key == "site:spelling");
        Json(test.Steps.Last()).GetProperty("approved").EnumerateArray().Select(e => e.GetString()).Should().Equal("Qanxt", "Payee");
        Parse("spelling allow Qanxt").Problems.Single().Reason.Should().StartWith("Write it as: spelling allow");
    }
}
