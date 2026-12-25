using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>CMP-009: `private /screen "Field", ... press "Submit" [then /next]` names a form carrying
/// personal data; server logs always remain a person's check.</summary>
public class PrivateStatementTests
{
    private static readonly IReadOnlySet<string> Accounts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static OwnerExpectations.Design Plan(string text)
        => OwnerExpectations.Plan(OwnerExpectations.Parse(text), "http://shop.test/", true, Accounts, "c.okafor");

    private const string Line = "private /signup \"Email\", \"Full name\" press \"Sign up\" then /welcome";

    [Fact]
    public void The_test_carries_the_fields_the_control_and_the_next_screen()
    {
        var test = Plan(Line).Tests.Single();
        test.Technique.Should().Be("owner-private");
        test.Category.Should().Be(TestCategory.Security);
        var v = JsonDocument.Parse(test.Steps.Single(s => s.Action == BrowserActionType.AssertNoPersonalDataLeaks).Value!).RootElement;
        v.GetProperty("screen").GetString().Should().Be("http://shop.test/signup");
        v.GetProperty("fields").EnumerateArray().Select(f => f.GetString()).Should().Equal("Email", "Full name");
        v.GetProperty("press").GetString().Should().Be("Sign up");
        v.GetProperty("then").GetString().Should().Be("http://shop.test/welcome");
        var plain = JsonDocument.Parse(Plan("private /s \"Email\" press \"Go\"").Tests.Single().Steps.Single().Value!).RootElement;
        plain.TryGetProperty("then", out _).Should().BeFalse();
    }

    [Fact]
    public void Server_logs_always_need_a_person_and_no_line_says_nothing_is_checked()
    {
        var none = Plan("search /x \"a\" finds \"b\"").Gaps.Single(g => g.Missing == "personal data in server logs");
        none.Status.Should().Be(CoverageGapStatus.NotCovered);
        none.Reason.Should().StartWith("Needs review: no line names a form");
        var with = Plan(Line).Gaps.Single(g => g.Missing == "personal data in server logs");
        with.Status.Should().Be(CoverageGapStatus.HumanRequired);
        with.Reason.Should().StartWith("Needs review: what the browser sends elsewhere is checked");
    }

    [Theory]
    [InlineData("private /s Email press \"Go\"", "Write the fields that carry personal data in quotes")]
    [InlineData("private /s \"Email\" press \"Go\" then welcome", "Name the screen opened afterwards")]
    [InlineData("private /s \"Email\"", "Write it as: private")]
    public void A_line_that_cannot_be_tested_is_a_problem(string line, string why)
        => OwnerExpectations.Parse(line).Problems.Should().ContainSingle(p => p.Reason.StartsWith(why));

    [Fact]
    public void A_screen_named_by_its_shape_is_a_gap()
    {
        Plan("private /users/{id}/edit \"Email\" press \"Save\"").Gaps.Should().ContainSingle(g => g.Missing.StartsWith("personal data typed on /users/{id}/edit") && g.Reason.Contains("{placeholder}"));
        Plan("private /s \"Email\" press \"Save\" then /users/{id}").Tests.Should().BeEmpty();
    }
}
