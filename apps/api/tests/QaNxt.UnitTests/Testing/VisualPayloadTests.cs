using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Testing;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>UIV-024: what the worker masked by itself survives into the stored record.</summary>
public sealed class VisualPayloadTests
{
    [Fact]
    public void The_areas_masked_automatically_are_kept_in_the_stored_comparison()
    {
        const string fromWorker = """{"name":"page-about","verdict":"match","masked":["[data-qanxt-dynamic]"],"autoMasked":["span \"17:52\"","iframe (changes by nature)"],"viewport":{"width":1280,"height":720}}""";
        var payload = JsonSerializer.Deserialize<VisualComparisonPayload>(fromWorker, JsonDefaults.Options)!;
        payload.AutoMasked.Should().Equal("span \"17:52\"", "iframe (changes by nature)");
        var stored = JsonSerializer.Serialize(payload, JsonDefaults.Options);
        stored.Should().Contain("autoMasked").And.Contain("iframe (changes by nature)");
    }
}
