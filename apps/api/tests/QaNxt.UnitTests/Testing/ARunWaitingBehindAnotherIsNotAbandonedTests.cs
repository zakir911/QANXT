using FluentAssertions;
using QaNxt.Application.Testing;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>Two lab applications queued a minute apart: the worker drained the first while the
/// reaper ended every test of the second as "no worker picked this test up". Paired: the case
/// the reaper exists for, a stopped worker, must still end the waiting run.</summary>
public class ARunWaitingBehindAnotherIsNotAbandonedTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 25, 17, 42, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset Cutoff = Now.AddMinutes(-20);
    private static readonly Guid Waiting = Guid.NewGuid();
    private static readonly UnclaimedRuns.Candidate[] Quiet = { new(Waiting, Now.AddMinutes(-21)) };

    [Fact]
    public void A_quiet_run_behind_a_worker_busy_with_another_run_is_kept()
        => UnclaimedRuns.Abandoned(Quiet, Now.AddSeconds(-5), Cutoff).Should().BeEmpty(
            "a test finished five seconds ago, so a worker is draining the queue this run is waiting in");

    [Fact]
    public void Activity_exactly_at_the_cutoff_still_counts_as_the_queue_moving()
        => UnclaimedRuns.Abandoned(Quiet, Cutoff, Cutoff).Should().BeEmpty();

    [Fact]
    public void A_quiet_run_with_nothing_moving_anywhere_is_ended()
        => UnclaimedRuns.Abandoned(Quiet, Now.AddMinutes(-25), Cutoff).Should().Equal(Waiting);

    [Fact]
    public void A_quiet_run_on_a_platform_that_has_never_run_a_test_is_ended()
        => UnclaimedRuns.Abandoned(Quiet, null, Cutoff).Should().Equal(Waiting);

    [Fact]
    public void A_run_whose_own_tests_moved_recently_is_not_ended_even_when_everything_else_is_quiet()
        => UnclaimedRuns.Abandoned(new UnclaimedRuns.Candidate[] { new(Waiting, Now.AddMinutes(-3)) }, Now.AddMinutes(-25), Cutoff)
            .Should().BeEmpty();
}
