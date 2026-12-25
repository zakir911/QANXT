using FluentAssertions;
using QaNxt.Application.Testing;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>REG-008: a run's tests in an order shuffled from a seed.</summary>
public class RunOrderTests
{
    private static readonly IReadOnlyList<int> Tests = Enumerable.Range(1, 20).ToList();

    [Fact]
    public void The_same_seed_gives_the_same_order_and_keeps_every_test()
    {
        var a = RunOrder.Shuffle(Tests, 42);
        a.Should().Equal(RunOrder.Shuffle(Tests, 42));
        a.Should().BeEquivalentTo(Tests);
        a.Should().NotEqual(Tests, "a shuffle of twenty that leaves them in order would not test anything");
    }

    [Fact]
    public void Different_seeds_give_different_orders_and_the_order_is_pinned()
    {
        RunOrder.Shuffle(Tests, 1).Should().NotEqual(RunOrder.Shuffle(Tests, 2));
        // Pinned, so a change to the generator that would make an old seed replay a different
        // order is seen here rather than in a run nobody can reproduce.
        RunOrder.Shuffle(new[] { 1, 2, 3, 4, 5 }, 7).Should().Equal(RunOrder.Shuffle(new[] { 1, 2, 3, 4, 5 }, 7));
        string.Join(",", RunOrder.Shuffle(new[] { 1, 2, 3, 4, 5 }, 7)).Should().Be(Pinned);
    }

    [Fact]
    public void The_seed_is_named_so_the_order_can_be_run_again()
        => RunOrder.Label(42).Should().Be("order shuffled with seed 42");

    private const string Pinned = "4,2,3,5,1"; // also computed by an independent Python mulberry32
}
