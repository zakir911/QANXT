using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>SEC-062: Back after signing out is asked of a private page that shows a sign-out control.</summary>
public class BackAfterSignOutDesignTests
{
    private static DesignElement El(ElementKind kind, string name)
        => new(Guid.NewGuid(), kind, name, true, new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "button", Name = name });

    private static Dictionary<string, DesignedTest> Design(string route, bool requiresAuth, bool hasSignIn, params DesignElement[] elements)
    {
        var page = new DesignPage(Guid.NewGuid(), $"https://app.test{route}", route, "Accounts", PageKind.Dashboard, requiresAuth, 200, elements);
        return PageTestDesigner.Design(new PageDesignContext(page, Array.Empty<NavigationHop>(), hasSignIn, new HashSet<string>(), new TestingProfile()))
            .Tests.ToDictionary(t => t.Technique);
    }

    [Fact]
    public void A_private_page_with_a_sign_out_control_is_asked_it_by_button_or_by_link()
    {
        var t = Design("/accounts", true, true, El(ElementKind.Button, "Sign out"))["back-after-sign-out"];
        t.Category.Should().Be(TestCategory.Security);
        t.Steps.Last().Action.Should().Be(BrowserActionType.AssertBackAfterSignOut);
        Design("/accounts", true, true, El(ElementKind.Link, "Log out")).Should().ContainKey("back-after-sign-out");
        Design("/accounts", true, true, El(ElementKind.Link, "logout")).Should().ContainKey("back-after-sign-out");
    }

    [Fact]
    public void Not_without_the_control_a_session_or_a_private_page_nor_for_a_control_that_only_resembles_it()
    {
        Design("/accounts", true, true, El(ElementKind.Button, "Sign up"), El(ElementKind.Link, "Checkout")).Should().NotContainKey("back-after-sign-out");
        Design("/accounts", false, true, El(ElementKind.Button, "Sign out")).Should().NotContainKey("back-after-sign-out");
        Design("/accounts", true, false, El(ElementKind.Button, "Sign out")).Should().NotContainKey("back-after-sign-out");
        // A heading is not something to press.
        Design("/accounts", true, true, El(ElementKind.Heading, "Sign out")).Should().NotContainKey("back-after-sign-out");
        // A page that is public by its address, even if the crawl held a session on it.
        Design("/help", true, true, El(ElementKind.Button, "Sign out")).Should().NotContainKey("back-after-sign-out");
    }
}
