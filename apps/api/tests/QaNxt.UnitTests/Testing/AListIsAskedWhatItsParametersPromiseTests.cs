using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Testing;
using QaNxt.Domain.Applications;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>
/// API-018: a list endpoint is asked what the paging, sorting and filtering parameters
/// discovery saw it take promise, and nothing about parameters it was not seen to take.
/// </summary>
public class AListIsAskedWhatItsParametersPromiseTests
{
    private const string Items = "{\"items\":[{\"id\":7,\"name\":\"Ada\",\"status\":\"open\"},{\"id\":8,\"name\":\"Bo\",\"status\":\"open\"}],\"total\":40}";

    private static ApiEndpoint List(string query, string? response = Items) => new()
    {
        Method = "GET", UrlTemplate = "/api/payees", SampleUrl = "https://app.test/api/payees?" + query,
        ResponseSampleJson = response, LastStatusCode = 200, RequiresAuthentication = true
    };

    private static ApiListChecks.Check Named(IEnumerable<ApiListChecks.Check> checks, string part) => checks.Single(c => c.Name.Contains(part));

    [Fact]
    public void Two_pages_of_two_are_read_and_the_second_must_not_start_where_the_first_did()
    {
        var check = Named(ApiListChecks.Plan(List("page=1&limit=10"), true).Checks, "does not repeat");
        var (one, two) = (check.Steps[0], check.Steps[1]);
        one.Request.Query.Should().Contain("page", "1").And.Contain("limit", "2");
        two.Request.Query.Should().Contain("page", "2").And.Contain("limit", "2");
        one.Request.Capture.Should().Contain("firstOnPageOne", "items[0].id");
        two.Assertions.Should().Contain(a => a.Type == AssertionType.ResponseJsonPathEquals && a.Negate && a.Subject == "items[0].id" && a.Expected == "${data:firstOnPageOne}");
        check.Steps.Should().OnlyContain(s => s.Assertions!.Any(a => a.Type == AssertionType.ResponseJsonArrayAtMost && a.Expected == "2" && a.Subject == "items"));
        check.Steps.Should().OnlyContain(s => s.Request.Path == "/api/payees" && s.Request.Auth!.Mode == ApiAuthMode.InheritSession);
    }

    [Fact]
    public void Pages_counted_from_zero_or_by_offset_are_read_the_way_the_application_counts()
    {
        var zero = Named(ApiListChecks.Plan(List("page=0&size=10"), true).Checks, "does not repeat");
        zero.Steps[0].Request.Query.Should().Contain("page", "0");
        zero.Steps[1].Request.Query.Should().Contain("page", "1");
        var offset = Named(ApiListChecks.Plan(List("offset=0&limit=10"), true).Checks, "does not repeat");
        offset.Steps[0].Request.Query.Should().Contain("offset", "0");
        offset.Steps[1].Request.Query.Should().Contain("offset", "2");
    }

    [Fact]
    public void Sizes_and_pages_out_of_range_need_only_a_clean_answer()
    {
        var check = Named(ApiListChecks.Plan(List("page=1&per_page=25"), true).Checks, "out of range");
        check.Steps.Select(s => s.Request.Query!.ContainsKey("page") && s.Request.Query["page"] == "abc" ? "abc" : s.Request.Query!["per_page"])
            .Should().Equal("100000", "0", "-1", "abc");
        check.Steps.Should().OnlyContain(s => s.Request.FailOnErrorStatus == false && s.Assertions!.Single().Expected == "200-499");
    }

    [Theory]
    [InlineData("sort=name&order=asc", "order", "asc", "desc")]
    [InlineData("sortBy=name&dir=desc&limit=10", "dir", "asc", "desc")]
    public void A_sort_with_a_direction_parameter_is_read_back_both_ways(string query, string dirKey, string asc, string desc)
    {
        var check = Named(ApiListChecks.Plan(List(query), true).Checks, "orders the items both ways");
        check.Steps[0].Request.Query.Should().Contain(dirKey, asc);
        check.Steps[1].Request.Query.Should().Contain(dirKey, desc);
        check.Steps[0].Assertions!.Single().Expected.Should().Be("name asc");
        check.Steps[1].Assertions!.Single().Expected.Should().Be("name desc");
        check.Steps[0].Assertions!.Single().Subject.Should().Be("items");
    }

    [Fact]
    public void A_sort_seen_with_a_minus_prefix_is_flipped_with_it_and_one_with_no_direction_is_named()
    {
        var check = Named(ApiListChecks.Plan(List("sort=-name"), true).Checks, "both ways");
        check.Steps[0].Request.Query.Should().Contain("sort", "name");
        check.Steps[1].Request.Query.Should().Contain("sort", "-name");
        var (checks, notes) = ApiListChecks.Plan(List("sort=name"), true);
        checks.Should().NotContain(c => c.Name.Contains("both ways"));
        notes.Should().Contain(n => n.Contains("which way it sorts could not be told"));
        ApiListChecks.Plan(List("sort=createdAt&order=asc"), true).Notes.Should().Contain(n => n.Contains("do not carry"));
    }

    [Fact]
    public void A_parameter_named_after_a_field_of_the_items_is_a_filter_and_every_item_must_match()
    {
        var check = Named(ApiListChecks.Plan(List("status=open&limit=10"), true).Checks, "filtering by status");
        var step = check.Steps.Single();
        step.Request.Query.Should().Contain("status", "open").And.Contain("limit", "20");
        step.Assertions.Should().Contain(a => a.Type == AssertionType.ResponseJsonArrayAllEqual && a.Expected == "status=open" && a.Subject == "items");
        ApiListChecks.Plan(List("q=ada"), true).Checks.Should().NotContain(c => c.Name.Contains("filtering"), "q is not a field of the items");
    }

    [Fact]
    public void A_top_level_array_is_read_from_the_root()
    {
        var check = Named(ApiListChecks.Plan(List("page=1&limit=5", "[{\"id\":1,\"name\":\"a\"}]"), true).Checks, "does not repeat");
        check.Steps[0].Request.Capture!["firstOnPageOne"].Should().Be("$[0].id");
        check.Steps[0].Assertions.Should().Contain(a => a.Subject == "$");
    }

    [Fact]
    public void Every_generated_step_passes_the_checks_a_hand_written_test_must_pass()
    {
        var policy = new BrowserActionPolicy(AllowScriptExecution: false, AllowXPathLocators: true, (string url, out string reason) => { reason = ""; return true; });
        foreach (var (query, response) in new[] { ("page=1&limit=10&sort=name&order=asc&status=open", Items), ("page=1&limit=5", "[{\"id\":1,\"name\":\"a\"}]") })
            foreach (var step in ApiListChecks.Plan(List(query, response), true).Checks.SelectMany(c => c.Steps))
            {
                ApiRequestValidator.Validate(step.Request, policy).IsValid.Should().BeTrue(step.Description);
                ApiTestService.AssertionProblems(step.Assertions!).Should().BeEmpty(step.Description);
            }
    }

    [Fact]
    public void A_list_with_no_parameters_or_no_list_in_its_answer_is_not_asked_and_the_second_says_why()
    {
        ApiListChecks.Plan(new ApiEndpoint { Method = "GET", UrlTemplate = "/api/payees", SampleUrl = "https://app.test/api/payees", ResponseSampleJson = Items }, true)
            .Checks.Should().BeEmpty();
        var (checks, notes) = ApiListChecks.Plan(List("page=1&limit=10", "{\"total\":40}"), true);
        checks.Should().BeEmpty();
        notes.Single().Should().Contain("holds no list of records");
        ApiListChecks.Plan(List("page=1"), true).Notes.Should().Contain(n => n.Contains("no page size was seen"));
        ApiListChecks.Plan(new ApiEndpoint { Method = "POST", UrlTemplate = "/api/payees", SampleUrl = "https://app.test/api/payees?page=1&limit=2", ResponseSampleJson = Items }, true)
            .Checks.Should().BeEmpty();
    }

    [Theory]
    [InlineData(AssertionType.ResponseJsonArrayOrdered, "name sideways")]
    [InlineData(AssertionType.ResponseJsonArrayAllEqual, "status")]
    [InlineData(AssertionType.ResponseJsonArrayAtMost, "-2")]
    public void A_malformed_list_expectation_is_refused_before_it_is_stored(AssertionType type, string expected)
        => ApiTestService.AssertionProblems(new[] { new ApiAssertionRequest(type, expected, "items") }).Should().NotBeEmpty();

    [Theory]
    [InlineData("$[0].id", true)]
    [InlineData("$[0]", true)]
    [InlineData("$[x].id", false)]
    [InlineData("$[0]..id", false)]
    public void The_path_grammar_takes_an_index_straight_after_the_root(string path, bool valid)
        => ApiRequestValidator.IsJsonPath(path).Should().Be(valid);
}
