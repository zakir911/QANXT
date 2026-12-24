using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>DAT-006: listings and reports are asked whether the records the suite made are each
/// listed once and still open; other screens are not.</summary>
public class TestRecordsOnceDesignTests
{
    private static PageDesign Design(PageKind kind, TestingProfile? profile = null)
    {
        var page = new DesignPage(Guid.NewGuid(), "https://app.test/suppliers", "/suppliers", "Suppliers", kind, true, 200,
            new[] { new DesignElement(Guid.NewGuid(), ElementKind.Heading, "Suppliers", true, new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "heading", Name = "Suppliers" }) });
        return PageTestDesigner.Design(new PageDesignContext(page, Array.Empty<NavigationHop>(), true, new HashSet<string>(), profile ?? new TestingProfile()));
    }

    [Theory]
    [InlineData(PageKind.List)]
    [InlineData(PageKind.Report)]
    public void A_listing_or_report_is_asked_for_its_test_records(PageKind kind)
    {
        var test = Design(kind).Tests.Single(t => t.Technique == "test-records-once");
        test.Category.Should().Be(TestCategory.DataIntegrity);
        test.Steps.Select(s => s.Action).Should().Contain(BrowserActionType.AssertTestRecordsOnce);
        test.Preconditions.Should().Contain("Run after the form tests that submit records here.");
    }

    [Theory]
    [InlineData(PageKind.Detail)]
    [InlineData(PageKind.Form)]
    [InlineData(PageKind.Dashboard)]
    public void Other_screens_are_not(PageKind kind)
        => Design(kind).Tests.Should().NotContain(t => t.Technique == "test-records-once");
}
