using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>The audit's P2/P3 page checks: which screens each is asked of, and what it is given.</summary>
public class PageAuditsDesignTests
{
    private static DesignElement El(ElementKind kind, string name)
        => new(Guid.NewGuid(), kind, name, true, new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "x", Name = name });

    private static PageDesign Design(IEnumerable<DesignElement> elements, TestingProfile? profile = null, IReadOnlyList<(string, string)>? others = null)
    {
        var page = new DesignPage(Guid.NewGuid(), "https://app.test/orders", "/orders", "Orders", PageKind.List, true, 200, elements.ToList());
        return PageTestDesigner.Design(new PageDesignContext(page, Array.Empty<NavigationHop>(), true, new HashSet<string>(),
            profile ?? new TestingProfile(), OtherPages: others));
    }

    private static readonly DesignElement[] Plain = { El(ElementKind.Heading, "Orders") };
    private static readonly DesignElement[] Rich = { El(ElementKind.Heading, "Orders"), El(ElementKind.Link, "Home"), El(ElementKind.TextInput, "Email"), El(ElementKind.Image, "Logo") };

    private static BrowserActionType ActionOf(PageDesign d, string technique)
        => d.Tests.Single(t => t.Technique == technique).Steps.Last().Action;

    [Fact]
    public void A_page_with_controls_fields_and_images_gets_every_check()
    {
        var d = Design(Rich);
        ActionOf(d, "personal-autocomplete").Should().Be(BrowserActionType.AssertPersonalAutocomplete);
        ActionOf(d, "text-spacing").Should().Be(BrowserActionType.AssertTextSpacingHolds);
        ActionOf(d, "skip-link").Should().Be(BrowserActionType.AssertSkipLinkWorks);
        ActionOf(d, "target-size").Should().Be(BrowserActionType.AssertTargetSize);
        ActionOf(d, "specific-control-names").Should().Be(BrowserActionType.AssertSpecificControlNames);
        ActionOf(d, "dark-mode").Should().Be(BrowserActionType.AssertDarkModeReadable);
        ActionOf(d, "one-format-per-kind").Should().Be(BrowserActionType.AssertOneFormatPerKind);
        ActionOf(d, "images-sound").Should().Be(BrowserActionType.AssertImagesSound);
        ActionOf(d, "own-title").Should().Be(BrowserActionType.AssertOwnTitle);
        ActionOf(d, "leads-somewhere").Should().Be(BrowserActionType.AssertLeadsSomewhere);
        d.Tests.Single(t => t.Technique == "specific-control-names").Category.Should().Be(TestCategory.Usability);
        d.Tests.Single(t => t.Technique == "dark-mode").Category.Should().Be(TestCategory.Visual);
    }

    [Fact]
    public void A_page_with_nothing_to_press_fill_or_show_is_not_asked_about_them()
    {
        var techniques = Design(Plain).Tests.Select(t => t.Technique).ToList();
        techniques.Should().NotContain(new[] { "personal-autocomplete", "skip-link", "target-size", "specific-control-names", "images-sound" });
        // The page-wide ones still are: a page with nothing on it is exactly the dead end.
        techniques.Should().Contain(new[] { "text-spacing", "dark-mode", "one-format-per-kind", "own-title", "leads-somewhere" });
    }

    [Fact]
    public void The_title_check_is_given_the_other_screens_but_not_this_one()
    {
        var d = Design(Plain, others: new[] { ("/orders", "Orders"), ("/invoices", "Invoices"), ("/blank", " ") });
        var value = d.Tests.Single(t => t.Technique == "own-title").Steps.Last().Value!;
        var others = JsonDocument.Parse(value).RootElement.GetProperty("others").EnumerateArray()
            .Select(o => (o.GetProperty("route").GetString(), o.GetProperty("title").GetString())).ToList();
        others.Should().Equal(("/invoices", "Invoices"));
    }

    [Fact]
    public void Without_other_screens_the_title_is_only_asked_to_exist()
        => JsonDocument.Parse(Design(Plain).Tests.Single(t => t.Technique == "own-title").Steps.Last().Value!)
            .RootElement.GetProperty("others").GetArrayLength().Should().Be(0);

    [Fact]
    public void A_profile_without_the_category_gets_none_of_its_checks()
    {
        var profile = new TestingProfile { Mode = TestingMode.Custom, Categories = new() { TestCategory.Functional } };
        Design(Rich, profile).Tests.Select(t => t.Technique).Should().NotContain(new[]
            { "personal-autocomplete", "text-spacing", "skip-link", "target-size", "specific-control-names", "dark-mode", "one-format-per-kind", "images-sound", "own-title", "leads-somewhere" });
    }
}
