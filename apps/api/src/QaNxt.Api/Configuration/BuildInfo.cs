using System.Reflection;

namespace QaNxt.Api.Configuration;

/// <summary>The version and commit this build was made from, stamped in by the project file.</summary>
public static class BuildInfo
{
    private static readonly IReadOnlyDictionary<string, string?> Metadata = typeof(BuildInfo).Assembly
        .GetCustomAttributes<AssemblyMetadataAttribute>()
        .GroupBy(a => a.Key).ToDictionary(g => g.Key, g => g.Last().Value);

    /// <summary>major.minor from VERSION, then the number of commits, e.g. "0.1.965".</summary>
    public static string Version => Metadata.GetValueOrDefault("SourceVersion") is { Length: > 0 } v ? v : "unknown";

    /// <summary>The short commit id, or "unknown" when the build could not read it.</summary>
    public static string Commit => Metadata.GetValueOrDefault("SourceCommit") is { Length: > 0 } c ? c : "unknown";
}
