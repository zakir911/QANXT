using System.Diagnostics;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;

namespace QaNxt.IntegrationTests;

/// <summary>The version the console shows beside the signed-in user comes from here, and it has
/// to be the code that was built: VERSION's major.minor, the number of commits, and the commit.</summary>
[Collection(ApiCollection.Name)]
public class VersionEndpointTests(ApiFactory factory)
{
    [Fact]
    public async Task The_version_is_stamped_from_the_commit_the_api_was_built_from()
    {
        var meta = await factory.NewClient().GetFromJsonAsync<JsonElement>("/api/v1/meta");

        var count = Git("rev-list", "--count", "HEAD");
        var commit = Git("rev-parse", "--short=7", "HEAD");
        var root = Git("rev-parse", "--show-toplevel");
        var major = File.ReadAllText(Path.Combine(root, "VERSION")).Trim();

        meta.GetProperty("version").GetString().Should().Be($"{major}.{count}");
        meta.GetProperty("commit").GetString().Should().Be(commit);
    }

    private static string Git(params string[] args)
    {
        var start = new ProcessStartInfo("git") { RedirectStandardOutput = true, WorkingDirectory = AppContext.BaseDirectory };
        foreach (var arg in args) start.ArgumentList.Add(arg);
        using var git = Process.Start(start)!;
        var output = git.StandardOutput.ReadToEnd().Trim();
        git.WaitForExit();
        return output;
    }
}
