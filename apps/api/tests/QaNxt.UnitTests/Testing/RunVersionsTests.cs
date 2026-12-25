using FluentAssertions;
using QaNxt.Application.Testing;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>TSC-038: a run states the browser, driver and QA NXT build behind it.</summary>
public class RunVersionsTests
{
    private static readonly DateTimeOffset Built = new(2026, 12, 24, 9, 5, 0, TimeSpan.Zero);

    [Fact]
    public void One_browser_version_and_the_build_are_stated()
        => RunVersions.Note(new[] { "141.0 · Playwright 1.56.0", "141.0 · Playwright 1.56.0", null }, Built)
            .Should().Be("Tested with 141.0 · Playwright 1.56.0, by QA NXT built 24 Dec 2026 09:05 UTC.");

    [Fact]
    public void A_run_split_across_differing_workers_names_every_version()
        => RunVersions.Note(new[] { "141.0 · Playwright 1.56.0", "140.0 · Playwright 1.55.0" }, Built)
            .Should().Be("Tested with 2 different browser versions (140.0 · Playwright 1.55.0; 141.0 · Playwright 1.56.0), by QA NXT built 24 Dec 2026 09:05 UTC.");

    [Fact]
    public void Missing_parts_are_said_rather_than_left_out()
    {
        RunVersions.Note(new string?[] { null, " " }, Built).Should().Be("Tested with no execution recorded its browser, by QA NXT built 24 Dec 2026 09:05 UTC.");
        RunVersions.Note(new[] { "141.0" }, null).Should().Be("Tested with 141.0, by a QA NXT build of unknown date.");
        RunVersions.Note(Array.Empty<string?>(), null).Should().BeNull();
    }
}
