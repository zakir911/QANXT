using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Testing;
using QaNxt.Domain.Applications;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>
/// API-021: where discovery saw a create, a read, and an identifier to join them, one test takes
/// a record through create, read, update, read, delete, read, each answer checked against the
/// next. Where a piece was not seen, the note says which.
/// </summary>
public class AResourceIsTakenThroughItsLifeTests
{
    private static ApiEndpoint E(string method, string template, string? request = null, string? response = null) => new()
    {
        Method = method, UrlTemplate = template, SampleUrl = "https://app.test" + template.Replace("{id}", "p-1"),
        RequestSampleJson = request, ResponseSampleJson = response, LastStatusCode = 200, RequiresAuthentication = true
    };

    private static readonly ApiEndpoint Create = E("POST", "/api/payees", "{\"nickname\":\"Mum\",\"sortCode\":\"12-34-56\"}", "{\"id\":\"p-9\",\"nickname\":\"Mum\"}");
    private static readonly ApiEndpoint Read = E("GET", "/api/payees/{id}", response: "{\"id\":\"p-1\",\"nickname\":\"Mum\",\"sortCode\":\"12-34-56\"}");
    private static readonly ApiEndpoint Patch = E("PATCH", "/api/payees/{id}", "{\"nickname\":\"Dad\"}");
    private static readonly ApiEndpoint Delete = E("DELETE", "/api/payees/{id}");

    [Fact]
    public void A_full_set_makes_one_chain_of_six_steps_carrying_the_new_identifier()
    {
        var (chains, notes) = ApiResourceChains.Plan(new[] { Create, Read, Patch, Delete }, inheritsSession: true);
        notes.Should().BeEmpty();
        var chain = chains.Should().ContainSingle().Subject;
        chain.Name.Should().Be("/api/payees: create, read, update, read, delete, read");
        var s = chain.Steps;
        s.Select(x => x.Request.Method).Should().Equal("POST", "GET", "PATCH", "GET", "DELETE", "GET");
        s[0].Request.Capture.Should().ContainKey("chainId").WhoseValue.Should().Be("id");
        s[0].Request.Body.Should().Contain("\"nickname\":\"${unique:chain}\"").And.Contain("\"sortCode\":\"12-34-56\"");
        s.Skip(1).Should().OnlyContain(x => x.Request.Path == "/api/payees/${data:chainId}");
        s[1].Assertions.Should().Contain(a => a.Type == AssertionType.ResponseJsonPathEquals && a.Subject == "nickname" && a.Expected == "${unique:chain}");
        s[2].Request.Body.Should().Be("{\"nickname\":\"${unique:chainEdit}\"}");
        s[3].Assertions.Should().Contain(a => a.Subject == "nickname" && a.Expected == "${unique:chainEdit}");
        s[5].Assertions!.Single().Expected.Should().Be("404,410");
        s[5].Request.FailOnErrorStatus.Should().BeFalse();
        s.Should().OnlyContain(x => x.Request.Auth!.Mode == ApiAuthMode.InheritSession);
    }

    [Fact]
    public void Every_step_passes_the_validator_a_hand_written_test_must_pass()
    {
        var policy = new BrowserActionPolicy(AllowScriptExecution: false, AllowXPathLocators: true, (string url, out string reason) => { reason = ""; return true; });
        var (chains, _) = ApiResourceChains.Plan(new[] { Create, Read, Patch, Delete }, true);
        chains.Single().Steps.Should().OnlyContain(x => ApiRequestValidator.Validate(x.Request, policy).IsValid);
    }

    [Fact]
    public void A_put_is_sent_the_whole_body_and_a_wrapped_response_is_read_where_it_is()
    {
        var create = E("POST", "/api/notes", "{\"title\":\"a\",\"body\":\"b\"}", "{\"data\":{\"id\":5}}");
        var read = E("GET", "/api/notes/{id}", response: "{\"data\":{\"id\":5,\"title\":\"a\"}}");
        var put = E("PUT", "/api/notes/{id}", "{\"title\":\"a\",\"body\":\"b\"}");
        var chain = ApiResourceChains.Plan(new[] { create, read, put }, false).Chains.Single();
        chain.Steps[0].Request.Capture!["chainId"].Should().Be("data.id");
        chain.Steps[1].Assertions.Should().Contain(a => a.Subject == "data.title");
        chain.Steps[2].Request.Body.Should().Contain("\"title\":\"${unique:chainEdit}\"").And.Contain("\"body\":\"b\"");
        chain.Steps.Should().OnlyContain(x => x.Request.Auth!.Mode == ApiAuthMode.None);
    }

    [Fact]
    public void Missing_update_and_delete_shorten_the_chain_and_say_so()
    {
        var (chains, notes) = ApiResourceChains.Plan(new[] { Create, Read }, true);
        chains.Single().Steps.Should().HaveCount(2);
        notes.Should().Contain(n => n.Contains("no PUT or PATCH")).And.Contain(n => n.Contains("leaves its record behind"));
    }

    [Fact]
    public void A_read_whose_sample_lacks_the_field_still_asks_for_the_marker_in_the_body()
    {
        var read = E("GET", "/api/payees/{id}", response: "{\"id\":\"p-1\"}");
        var chain = ApiResourceChains.Plan(new[] { Create, read }, true).Chains.Single();
        chain.Steps[1].Assertions.Should().Contain(a => a.Type == AssertionType.ResponseBodyContains && a.Expected == "${unique:chain}");
    }

    [Theory]
    [InlineData("no-read")]
    [InlineData("no-body")]
    [InlineData("no-free-text")]
    [InlineData("no-id")]
    public void Each_missing_piece_writes_no_chain_and_names_the_piece(string missing)
    {
        var create = missing switch
        {
            "no-body" => E("POST", "/api/payees", null, "{\"id\":1}"),
            "no-free-text" => E("POST", "/api/payees", "{\"sortCode\":\"12-34-56\",\"amount\":5}", "{\"id\":1}"),
            "no-id" => E("POST", "/api/payees", "{\"nickname\":\"Mum\"}", "{\"ok\":true}"),
            _ => Create
        };
        var endpoints = missing == "no-read" ? new[] { create, Patch } : new[] { create, Read };
        var (chains, notes) = ApiResourceChains.Plan(endpoints, true);
        chains.Should().BeEmpty();
        notes.Single().Should().Contain(missing switch
        {
            "no-read" => "no GET /api/payees/{id}",
            "no-body" => "no JSON body",
            "no-free-text" => "no free-text field",
            _ => "carries no identifier"
        });
    }

    [Fact]
    public void A_post_to_an_item_or_a_read_of_another_collection_is_not_joined()
    {
        var other = E("GET", "/api/payments/{id}", response: "{\"id\":1,\"nickname\":\"x\"}");
        var nested = E("GET", "/api/payees/{id}/history/{h}", response: "{\"id\":1}");
        ApiResourceChains.Plan(new[] { Create, other, nested }, true).Chains.Should().BeEmpty();
        ApiResourceChains.Plan(new[] { E("POST", "/api/payees/{id}/approve", "{\"note\":\"x\"}", "{\"id\":1}"), Read }, true).Chains.Should().BeEmpty();
    }

    [Fact]
    public void A_collection_under_a_parent_is_not_chained_with_a_placeholder_left_in_and_says_why()
    {
        var create = E("POST", "/api/accounts/{id}/payees", "{\"nickname\":\"Mum\"}", "{\"id\":\"p-9\"}");
        var read = E("GET", "/api/accounts/{id}/payees/{pid}", response: "{\"id\":\"p-9\",\"nickname\":\"Mum\"}");
        var (chains, notes) = ApiResourceChains.Plan(new[] { create, read }, true);
        chains.Should().BeEmpty();
        notes.Single().Should().Contain("creates under a parent record");
    }

    [Fact]
    public void Every_plain_field_the_record_was_created_with_is_read_back_as_sent_but_never_a_secret()
    {
        var create = E("POST", "/api/users", "{\"name\":\"a\",\"age\":30,\"active\":true,\"password\":\"x\",\"tags\":[1],\"city\":\"Leeds\"}", "{\"id\":1}");
        var read = E("GET", "/api/users/{id}", response: "{\"id\":1,\"name\":\"a\",\"age\":30,\"active\":true,\"password\":\"x\",\"tags\":[1]}");
        var step = ApiResourceChains.Plan(new[] { create, read }, true).Chains.Single().Steps[1];
        var equals = step.Assertions!.Where(a => a.Type == AssertionType.ResponseJsonPathEquals).ToDictionary(a => a.Subject!, a => a.Expected);
        equals.Should().Contain("name", "${unique:chain}").And.Contain("age", "30").And.Contain("active", "true");
        equals.Should().NotContainKey("password").And.NotContainKey("tags", "an array is compared by the marker only")
            .And.NotContainKey("city", "the read does not show the field, so its absence says nothing");
    }
}
