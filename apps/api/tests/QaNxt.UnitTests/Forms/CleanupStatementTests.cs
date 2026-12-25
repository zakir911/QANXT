using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>SEC-104: `cleanup /list?q={value} press "Delete"` is attached to every test that creates records.</summary>
public class CleanupStatementTests
{
    private static readonly IReadOnlySet<string> Accounts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private static OwnerExpectations.Design Plan(string text)
        => OwnerExpectations.Plan(OwnerExpectations.Parse(text), "http://shop.test/", true, Accounts, "c.okafor");

    private const string Creating = "follow /orders/new \"Customer\" press \"Save\" shows on /orders\nlifecycle /orders/new \"Customer\" press \"Save\" then \"Approve\" shows \"Approved\"";

    [Fact]
    public void Every_creating_test_carries_the_cleanup_and_others_do_not()
    {
        var design = Plan(Creating + "\nsearch /s \"a\" finds \"b\"\ncleanup /orders?q={value} press \"Delete\"");
        var creators = design.Tests.Where(t => t.Technique is "owner-follow" or "owner-lifecycle").ToList();
        creators.Should().HaveCount(2);
        foreach (var t in creators)
        {
            t.Tags.Should().Contain("cleans-up");
            var v = JsonDocument.Parse(t.Steps.Single(s => s.Value is not null && s.Value.Contains("cleanup")).Value!).RootElement.GetProperty("cleanup");
            v.GetProperty("list").GetString().Should().Be("http://shop.test/orders?q={value}");
            v.GetProperty("press").GetString().Should().Be("Delete");
        }
        design.Tests.Where(t => !creators.Contains(t)).Should().OnlyContain(t => !t.Tags.Contains("cleans-up") && t.Steps.All(s => s.Value == null || !s.Value.Contains("\"cleanup\"")));
        design.Gaps.Should().NotContain(g => g.Missing == "removing the records tests create");
    }

    [Fact]
    public void Creating_tests_without_a_cleanup_are_a_gap_that_counts_them()
    {
        var gap = Plan(Creating).Gaps.Single(g => g.Missing == "removing the records tests create");
        gap.Reason.Should().StartWith("Needs review: 2 test(s) create records");
        Plan("search /s \"a\" finds \"b\"").Gaps.Should().NotContain(g => g.Missing == "removing the records tests create");
    }

    [Theory]
    [InlineData("cleanup /orders press \"Delete\"", "Put {value} where the record's marker goes")]
    [InlineData("cleanup /orders?q={value}", "Write it as: cleanup")]
    [InlineData("cleanup /a?q={value} press \"Delete\"\ncleanup /b?q={value} press \"Remove\"", "Cleanup is already stated on line 1")]
    public void A_cleanup_that_cannot_be_used_is_a_problem(string text, string why)
        => OwnerExpectations.Parse(text).Problems.Should().ContainSingle(p => p.Reason.StartsWith(why));

    [Fact]
    public void A_listing_named_by_its_shape_is_a_gap()
        => Plan(Creating + "\ncleanup /orders/{id}?q={value} press \"Delete\"").Gaps.Should().ContainSingle(g => g.Missing == "removing the records tests create" && g.Reason.Contains("{placeholder}"));
}
