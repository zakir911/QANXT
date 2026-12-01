using System.Text.Json;
using FluentAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using QaNxt.Application.Ai;
using QaNxt.Application.Contracts;
using QaNxt.Domain.Enums;
using QaNxt.Infrastructure.Ai.Providers;
using Xunit;

namespace QaNxt.UnitTests.Ai;

/// <summary>
/// The product works with no model provider configured, and that is asserted over the whole
/// schema set rather than one schema at a time.
///
/// QA NXT's built-in rules engine answers every schema the platform asks for, deterministically
/// and offline. That is the product, not a degraded mode: a buyer who never configures an API
/// key gets discovery, form-level test design, failure analysis, defect proposals, journey risk
/// and quality insight.
///
/// The promise was held by five separate tests and a `switch` whose default throws
/// `NotSupportedException("Configure a model provider to use this feature")`. Each of the five
/// schemas was covered, but nothing tied the set together, so a sixth schema added without a
/// local rule would leave one feature dead — and dead at the moment a user reached it, in a
/// product that does not require a provider. Nothing in the suite would have gone red.
///
/// These tests walk `AiSchemaCatalog.All`. Add a schema and they fail until the rules engine
/// can answer it.
/// </summary>
public class NoModelProviderNeededTests
{
    private static LocalProvider Engine() => new(NullLogger<LocalProvider>.Instance);

    /// <summary>A context with something real in it, so a rule has material to work from.</summary>
    private const string Context = """
    {
      "application": { "name": "Registry", "baseUrl": "https://app.test" },
      "pages": [
        { "route": "/sign-in", "kind": "form", "requiresAuthentication": false,
          "elements": [
            { "kind": "textInput", "accessibleName": "Username" },
            { "kind": "passwordInput", "accessibleName": "Password" },
            { "kind": "button", "accessibleName": "Sign in" }
          ] },
        { "route": "/students", "kind": "list", "requiresAuthentication": true,
          "elements": [ { "kind": "table", "accessibleName": "Students" } ] }
      ],
      "failure": {
        "message": "locator resolved to 0 elements",
        "testName": "sign in with valid credentials",
        "consoleErrors": []
      },
      "statistics": { "runs": 4, "passed": 3, "failed": 1 },
      "journeys": [ { "name": "Sign in and open a record", "stepCount": 3 } ]
    }
    """;

    private static LlmRequest RequestFor(string schema) => new()
    {
        Messages = new[]
        {
            LlmMessage.User(
                $"Answer this.\n{LocalProvider.ContextOpen}\n{Context}\n{LocalProvider.ContextClose}")
        },
        SchemaName = schema,
        JsonSchema = "{}"
    };

    [Fact]
    public void The_catalog_lists_every_schema_the_platform_asks_for()
    {
        // The guard on the guard: a schema constant that is not in All would make every test
        // below pass while leaving that schema unchecked.
        var constants = typeof(AiSchemaCatalog)
            .GetFields(System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static)
            .Where(f => f.IsLiteral && f.FieldType == typeof(string))
            .Select(f => (string)f.GetRawConstantValue()!)
            .ToArray();

        constants.Should().NotBeEmpty();
        AiSchemaCatalog.All.Should().BeEquivalentTo(constants,
            "a schema the platform asks for but does not list here is a schema nothing checks");
    }

    [Theory]
    [MemberData(nameof(EverySchema))]
    public void Every_schema_is_answered_without_a_model_provider(string schema)
    {
        var response = Engine().CompleteAsync(RequestFor(schema)).GetAwaiter().GetResult();

        response.Content.Should().NotBeNullOrWhiteSpace(
            $"'{schema}' must be answerable with no API key configured");

        // Valid JSON, not an apology string.
        var act = () => JsonDocument.Parse(response.Content);
        act.Should().NotThrow($"'{schema}' must come back as the structured answer the caller parses");
    }

    [Theory]
    [MemberData(nameof(EverySchema))]
    public void No_schema_reports_a_cost_or_a_token_count(string schema)
    {
        var response = Engine().CompleteAsync(RequestFor(schema)).GetAwaiter().GetResult();

        // Nothing was tokenised. An estimate here would make an offline run indistinguishable
        // from a paid one in the cost report.
        response.Usage.PromptTokens.Should().Be(0);
        response.Usage.CompletionTokens.Should().Be(0);
        Engine().EstimateCostUsd(response.Model, response.Usage).Should().Be(0m);
    }

    [Fact]
    public void The_engine_is_always_available_and_names_itself_honestly()
    {
        var engine = Engine();

        engine.IsConfigured.Should().BeTrue("the whole point of it is that it needs no configuration");
        engine.Kind.Should().Be(LlmProviderKind.Local);
        engine.DefaultModel.Should().NotContain("gpt").And.NotContain("claude").And.NotContain("gemini",
            "nobody may be led to believe a frontier model reviewed their application");
    }

    /// <summary>
    /// And the honest failure, for a schema that genuinely has no rule.
    ///
    /// Asserted so the message stays useful rather than becoming a null reference, and so the
    /// test above is known to be testing something: if the default branch silently returned
    /// empty JSON instead of throwing, every schema would look answered.
    /// </summary>
    [Fact]
    public void An_unknown_schema_says_what_is_missing_rather_than_returning_nothing()
    {
        var act = () => Engine().CompleteAsync(RequestFor("a_schema_with_no_rules")).GetAwaiter().GetResult();

        act.Should().Throw<NotSupportedException>()
            .WithMessage("*a_schema_with_no_rules*")
            .WithMessage("*model provider*");
    }

    public static TheoryData<string> EverySchema()
    {
        var data = new TheoryData<string>();
        foreach (var schema in AiSchemaCatalog.All) data.Add(schema);
        return data;
    }
}
