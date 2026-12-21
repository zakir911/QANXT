using FluentAssertions;
using QaNxt.Application.Discovery;
using QaNxt.Application.Security;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Security;

using PageInput = SecurityAttackSurfaceBuilder.PageInput;
using ElementInput = SecurityAttackSurfaceBuilder.ElementInput;
using EndpointInput = SecurityAttackSurfaceBuilder.EndpointInput;

/// <summary>
/// Defect 234: the sockets discovery saw the browser open reach the origin check, and nothing
/// else about them does.
/// </summary>
public sealed class ObservedSocketPathsTests
{
    private static readonly DateTimeOffset Seen = new(2026, 12, 21, 0, 0, 0, TimeSpan.Zero);

    [Fact]
    public void A_run_adds_its_sockets_to_the_ones_already_known()
    {
        // Joined: a crawl that did not reach the screen opening a socket does not make it stop existing.
        DiscoveryIngestService.MergeSocketPaths("/live", new[] { "/rt/feed-7", "/live" })
            .Should().Be("/live\n/rt/feed-7");
    }

    [Fact]
    public void Only_a_path_on_the_application_is_kept()
    {
        DiscoveryIngestService.MergeSocketPaths(null,
                new[] { "//elsewhere.test/ws", "ws://elsewhere.test/x", "/a?token=1", "/b#x", "", "relative", "/ok" })
            .Should().Be("/ok");
    }

    [Fact]
    public void Nothing_seen_stays_nothing()
    {
        DiscoveryIngestService.MergeSocketPaths(null, Array.Empty<string>()).Should().BeNull();
    }

    [Fact]
    public void The_number_kept_is_bounded()
    {
        var many = Enumerable.Range(1, 30).Select(i => $"/s{i}");
        DiscoveryIngestService.MergeSocketPaths(null, many)!.Split('\n')
            .Should().HaveCount(DiscoveryIngestService.MaxObservedSockets);
    }

    private static PageInput Page(string route)
        => new(Guid.NewGuid(), route, $"https://app.test{route}", PageKind.Detail, true, Seen,
               Array.Empty<ElementInput>(), $"https://app.test{route}");

    [Fact]
    public void The_sockets_ride_on_the_item_the_origin_check_is_asked_from_and_on_no_other()
    {
        var surface = SecurityAttackSurfaceBuilder.Build(Guid.NewGuid(),
            new List<PageInput> { Page("/"), Page("/accounts") }, new List<EndpointInput>(),
            observedSocketPaths: new[] { "/rt/feed-7" });

        var root = surface.Items.Single(i => i.Identifier == "/");
        root.RelevantChecks.Should().Contain(SecurityChecks.WebSocketOrigin);
        root.SocketPaths.Should().Equal("/rt/feed-7");
        surface.Items.Where(i => i.Identifier != "/").Should().OnlyContain(i => i.SocketPaths == null);
    }

    [Fact]
    public void No_socket_seen_means_none_carried()
    {
        var surface = SecurityAttackSurfaceBuilder.Build(Guid.NewGuid(),
            new List<PageInput> { Page("/") }, new List<EndpointInput>());
        surface.Items.Single().SocketPaths.Should().BeNull();
    }
}
