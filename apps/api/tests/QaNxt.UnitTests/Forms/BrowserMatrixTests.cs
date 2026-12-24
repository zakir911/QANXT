using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>CBR-015: every configured cell is either filled from what ran there or named untested.</summary>
public class BrowserMatrixTests
{
    private static readonly TestingProfile Profile = new()
    {
        Browsers = [BrowserType.Chromium, BrowserType.Firefox],
        Viewports = [new("desktop", 1440, 900), new("mobile", 390, 844)]
    };
    private static readonly DateTimeOffset T = DateTimeOffset.UtcNow;
    private static (Guid, BrowserType, ExecutionStatus, DateTimeOffset, string?) Exec(Guid test, BrowserType browser, ExecutionStatus status, int minute = 0, string? keys = null)
        => (test, browser, status, T.AddMinutes(minute), keys);
    private static MatrixCell Cell(BrowserMatrix m, string browser, string size) => m.Cells.Single(c => c.Browser == browser && c.Size == size);

    [Fact]
    public void A_test_with_no_size_counts_at_the_worker_default_and_a_sized_test_at_its_size()
    {
        BrowserMatrixService.SizesOf(null).Should().Equal("1440x900");
        BrowserMatrixService.SizesOf("[\"field:x\"]").Should().Equal("1440x900");
        BrowserMatrixService.SizesOf("[\"viewport:390x844\",\"viewport:844x390\",\"viewport:mobile\"]").Should().Equal("390x844", "844x390");
    }

    [Fact]
    public void Untested_configured_cells_are_named_and_ran_cells_carry_their_latest_result()
    {
        var a = Guid.NewGuid(); var b = Guid.NewGuid();
        var matrix = BrowserMatrixService.Build(Guid.NewGuid(), Profile,
        [
            Exec(a, BrowserType.Chromium, ExecutionStatus.Failed, 0),
            Exec(a, BrowserType.Chromium, ExecutionStatus.Passed, 5),
            Exec(b, BrowserType.Chromium, ExecutionStatus.Failed, 0, "[\"viewport:390x844\"]")
        ]);
        Cell(matrix, "chromium", "1440x900").Should().Match<MatrixCell>(c => c.Status == "passing" && c.Tests == 1 && c.Passed == 1, "the latest result decides");
        Cell(matrix, "chromium", "390x844").Should().Match<MatrixCell>(c => c.Status == "failing" && c.Failed == 1);
        Cell(matrix, "firefox", "1440x900").Status.Should().Be("untested");
        Cell(matrix, "firefox", "390x844").Status.Should().Be("untested");
        matrix.Summary.Should().Be("2 of 4 configured browser and screen-size combinations have run; 2 untested: firefox at desktop 1440x900, firefox at mobile 390x844.");
    }

    [Fact]
    public void A_combination_that_ran_outside_the_matrix_is_shown_not_hidden()
    {
        var matrix = BrowserMatrixService.Build(Guid.NewGuid(), Profile,
            [Exec(Guid.NewGuid(), BrowserType.Webkit, ExecutionStatus.Passed), Exec(Guid.NewGuid(), BrowserType.Chromium, ExecutionStatus.Passed, 0, "[\"viewport:768x1024\"]")]);
        matrix.Browsers.Should().Equal("chromium", "firefox", "webkit");
        matrix.Viewports.Should().Equal("desktop 1440x900", "mobile 390x844", "768x1024 768x1024");
        Cell(matrix, "webkit", "1440x900").Should().Match<MatrixCell>(c => c.Status == "ran-outside" && !c.Configured);
        Cell(matrix, "chromium", "768x1024").Status.Should().Be("ran-outside");
        Cell(matrix, "webkit", "390x844").Status.Should().Be("outside");
        matrix.Summary.Should().StartWith("0 of 4 configured", "only configured cells count, and nothing ran in one");
    }

    [Fact]
    public void Each_browser_keeps_its_own_latest_result()
    {
        var a = Guid.NewGuid();
        var matrix = BrowserMatrixService.Build(Guid.NewGuid(), Profile,
            [Exec(a, BrowserType.Chromium, ExecutionStatus.Passed, 9), Exec(a, BrowserType.Firefox, ExecutionStatus.Failed, 1)]);
        Cell(matrix, "firefox", "1440x900").Status.Should().Be("failing", "a later Chromium pass says nothing about Firefox");
    }
}

/// <summary>E2E-014: only a new inferred journey, and only when asked, is filed as a draft.</summary>
public class InferredJourneyDraftRuleTests
{
    private static DesignedTest Designed(TestCategory category, string technique)
        => new() { Key = "k", Name = "n", Category = category, Technique = technique, Objective = "o", Expected = "e", Preconditions = "p", Steps = [] };

    [Fact]
    public void Only_an_inferred_journey_with_the_option_on_is_a_draft()
    {
        var on = new TestingProfile { ConfirmInferredJourneys = true };
        FormTestingService.FiledAsDraft(on, Designed(TestCategory.Workflow, PageTestDesigner.InferredJourneyTechnique)).Should().BeTrue();
        FormTestingService.FiledAsDraft(new TestingProfile(), Designed(TestCategory.Workflow, PageTestDesigner.InferredJourneyTechnique)).Should().BeFalse("off by default");
        FormTestingService.FiledAsDraft(on, Designed(TestCategory.Workflow, "recorded")).Should().BeFalse("only inferred journeys");
        FormTestingService.FiledAsDraft(on, Designed(TestCategory.Smoke, PageTestDesigner.InferredJourneyTechnique)).Should().BeFalse();
    }
}
