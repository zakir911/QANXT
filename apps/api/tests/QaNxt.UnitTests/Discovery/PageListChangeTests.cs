using FluentAssertions;
using QaNxt.Application.Discovery;
using QaNxt.Domain.Enums;
using Xunit;
using Snap = QaNxt.Application.Discovery.DiscoveryIngestService.PageSnapshot;

namespace QaNxt.UnitTests.Discovery;

/// <summary>TSC-055: the page list against the previous discovery — new, missing, changed.</summary>
public sealed class PageListChangeTests
{
    private static Snap P(string route, string title = "T", PageKind kind = PageKind.Detail, int? status = 200)
        => new($"http://app{route}", route, title, kind, status);

    private static string Describe(Snap[] previous, Snap[] current, params string[] alsoKnownBefore)
        => DiscoveryIngestService.DescribePageChanges(previous, current,
            previous.Select(p => p.NormalizedUrl).Concat(alsoKnownBefore.Select(r => $"http://app{r}")).ToHashSet());

    [Fact]
    public void New_missing_and_changed_pages_are_each_named()
    {
        var text = Describe(
            new[] { P("/a"), P("/b", "Orders"), P("/c", kind: PageKind.List), P("/d", status: 200) },
            new[] { P("/b", "Your orders"), P("/c", kind: PageKind.Dashboard), P("/d", status: 500), P("/e") });
        text.Should().Be("Compared with the previous discovery: 1 new: /e; 1 no longer found: /a; 3 changed: "
            + "/b (title \"Orders\" → \"Your orders\"); /c (kind List → Dashboard); /d (answer 200 → 500).");
    }

    [Fact]
    public void An_unchanged_list_says_so()
        => Describe(new[] { P("/a"), P("/b") }, new[] { P("/b"), P("/a") })
            .Should().Be("Compared with the previous discovery: the same 2 pages, none new, none missing and none changed.");

    [Fact]
    public void A_page_an_older_discovery_saw_is_back_rather_than_new()
        => Describe(new[] { P("/a") }, new[] { P("/a"), P("/old") }, "/old")
            .Should().Be("Compared with the previous discovery: 0 new; 1 seen in an older discovery and back: /old; 0 no longer found; 0 changed.");

    [Fact]
    public void Long_lists_are_cut_at_fifteen_and_say_how_many_more()
    {
        var current = Enumerable.Range(1, 20).Select(i => P($"/p{i:00}")).ToArray();
        var text = Describe(Array.Empty<Snap>(), current);
        text.Should().StartWith("Compared with the previous discovery: 20 new: /p01, /p02");
        text.Should().Contain("/p15 and 5 more;").And.NotContain("/p16");
    }

    [Fact]
    public void An_answer_that_was_missing_and_now_is_not_counts_as_a_change()
        => Describe(new[] { P("/a", status: null) }, new[] { P("/a", status: 404) })
            .Should().Contain("/a (answer none → 404)");
}

/// <summary>TSC-048: pages one source found and another should have.</summary>
public sealed class SingleSourcePageTests
{
    private static string? Describe(params (string Route, string[] FoundBy)[] pages)
        => DiscoveryIngestService.DescribeSingleSourcePages(pages.Select(p => (p.Route, (IReadOnlyList<string>)p.FoundBy)));

    [Fact]
    public void A_page_only_a_list_names_is_flagged_as_one_nobody_can_navigate_to()
        => Describe(("/", new[] { "start address" }), ("/orphan", new[] { "sitemap" }), ("/listed", new[] { "route list" }), ("/about", new[] { "links", "sitemap" }))
            .Should().Be("2 pages found only in the sitemap or the route list, with no mapped page linking to them, so a user cannot navigate there: /listed, /orphan.");

    [Fact]
    public void A_page_links_reach_and_the_sitemap_leaves_out_is_flagged_only_when_a_sitemap_was_read()
    {
        Describe(("/", new[] { "start address", "links" }), ("/about", new[] { "links", "sitemap" }), ("/contact", new[] { "links" }))
            .Should().Be("1 page reached by links and missing from the sitemap: /contact.");
        Describe(("/", new[] { "start address" }), ("/contact", new[] { "links" }))
            .Should().BeNull("with no sitemap read, nothing can be missing from it");
    }

    [Fact]
    public void A_page_another_account_reached_or_the_start_address_is_not_an_orphan()
        => Describe(("/", new[] { "start address", "route list" }), ("/admin", new[] { "another account", "route list" }), ("/old", Array.Empty<string>()))
            .Should().BeNull();
}
