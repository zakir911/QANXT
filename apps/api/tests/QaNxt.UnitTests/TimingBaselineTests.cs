using FluentAssertions;
using QaNxt.Application.Quality;
using Xunit;

namespace QaNxt.UnitTests;

/// <summary>PER-023: a test's time is judged against its own earlier passing runs.</summary>
public class TimingBaselineTests
{
    [Fact]
    public void Fewer_than_three_earlier_runs_claim_nothing()
        => TimingBaselineService.Judge(9000, [400, 410]).Should().Be((TimingVerdict.NotEnoughHistory, (int?)null));

    [Fact]
    public void Half_again_as_slow_and_half_a_second_more_is_slower()
        => TimingBaselineService.Judge(1400, [400, 420, 390]).Should().Be((TimingVerdict.Slower, (int?)400));

    [Fact]
    public void A_small_test_doubling_by_a_few_milliseconds_is_steady()
        => TimingBaselineService.Judge(90, [40, 42, 38]).Verdict.Should().Be(TimingVerdict.Steady, "30ms more is noise, however large a ratio it is");

    [Fact]
    public void A_long_test_a_second_slower_but_not_half_again_is_steady()
        => TimingBaselineService.Judge(11000, [10000, 10000, 10000]).Verdict.Should().Be(TimingVerdict.Steady);

    [Fact]
    public void The_boundaries_are_inclusive()
    {
        TimingBaselineService.Judge(1500, [1000, 1000, 1000]).Verdict.Should().Be(TimingVerdict.Slower, "exactly 1.5 times and exactly 500ms more");
        TimingBaselineService.Judge(1499, [1000, 1000, 1000]).Verdict.Should().Be(TimingVerdict.Steady);
        TimingBaselineService.Judge(1000, [1500, 1500, 1500]).Verdict.Should().Be(TimingVerdict.Faster);
    }

    [Fact]
    public void One_slow_earlier_run_does_not_move_the_baseline()
        => TimingBaselineService.Judge(1400, [400, 5000, 410]).Should().Be((TimingVerdict.Slower, (int?)410), "the median, not the mean");

    [Fact]
    public void An_even_number_of_samples_takes_the_middle_two()
        => TimingBaselineService.Judge(2000, [400, 600, 800, 1000]).BaselineMs.Should().Be(700);
}
