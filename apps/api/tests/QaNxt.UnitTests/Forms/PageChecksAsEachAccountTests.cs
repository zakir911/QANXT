using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>
/// UIV-029: a screen's whole-screen UI checks run once per configured account that discovery saw
/// the screen as. Checks built from the primary account's own controls stay with the primary.
/// </summary>
public class PageChecksAsEachAccountTests
{
    private static DesignElement Element(string name, ElementKind kind)
        => new(Guid.NewGuid(), kind, name, true, new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = kind == ElementKind.Heading ? "heading" : "link", Name = name });

    private static DesignPage Page(string? reachedAs = null, IReadOnlyList<string>? shown = null)
        => new(Guid.Parse("11111111-2222-3333-4444-555555555555"), "https://bank.test/accounts", "/accounts", "Accounts", PageKind.Unknown, true, 200,
            new[] { Element("My accounts", ElementKind.Heading), Element("Statements", ElementKind.Link), Element("Payees", ElementKind.Link) }, reachedAs, shown);

    private static PageDesign Design(DesignPage page)
        => PageTestDesigner.Design(new PageDesignContext(page, Array.Empty<NavigationHop>(), true, new HashSet<string>(), new TestingProfile()));

    private static readonly Func<string, bool> TellerAndSupervisor = a => a is "teller duarte" or "supervisor vance";

    [Fact]
    public void Each_whole_screen_check_is_copied_once_per_account_that_was_shown_the_screen_and_can_sign_in()
    {
        var page = Page(shown: new[] { "the primary account (okafor)", "teller duarte", "supervisor vance", "auditor gone" });
        var design = Design(page);
        var copies = PageTestDesigner.AsEachAccount(design, page, TellerAndSupervisor);

        var whole = design.Tests.Where(t => PageTestDesigner.WholeScreenChecks.Contains(t.Technique) || t.Technique.StartsWith("viewport:")).ToList();
        whole.Select(t => t.Technique).Should().Contain(new[] { "axe-page", "every-width", "resources-load" });
        copies.Should().HaveCount(whole.Count * 2, "the primary is already tested and an account that cannot sign in is not copied");
        copies.Select(c => c.RunAsAccount).Distinct().Should().BeEquivalentTo("teller duarte", "supervisor vance");
        copies.Should().OnlyContain(c => c.Name.EndsWith($"(as {c.RunAsAccount})") && c.Tags.Contains("as-each-account") && c.Key.StartsWith("page:"));
        copies.Select(c => c.Key).Concat(design.Tests.Select(t => t.Key)).Should().OnlyHaveUniqueItems("each copy keeps a result and history of its own");
        copies.Single(c => c.Technique == "axe-page" && c.RunAsAccount == "teller duarte").Steps
            .Should().BeEquivalentTo(design.Tests.Single(t => t.Technique == "axe-page").Steps, "the copy asks the same question");
    }

    [Fact]
    public void A_check_built_from_the_primarys_own_controls_is_not_copied()
    {
        var page = Page(shown: new[] { "teller duarte" });
        var design = Design(page);
        design.Tests.Select(t => t.Technique).Should().Contain(new[] { "page-opens", "links-resolve" });
        PageTestDesigner.AsEachAccount(design, page, TellerAndSupervisor).Select(c => c.Technique)
            .Should().NotContain(new[] { "page-opens", "links-resolve", "focus-order" });
    }

    [Fact]
    public void Nothing_is_copied_for_a_screen_only_another_account_reached_or_one_read_as_one_account()
    {
        var onlyTeller = Page(reachedAs: "teller duarte", shown: new[] { "teller duarte", "supervisor vance" });
        var asTeller = PageTestDesigner.Design(new PageDesignContext(onlyTeller, Array.Empty<NavigationHop>(), true, new HashSet<string>(), new TestingProfile(), RunAsReachedAccount: true));
        asTeller.Tests.Should().Contain(t => t.Technique == "axe-page" && t.RunAsAccount == "teller duarte");
        PageTestDesigner.AsEachAccount(asTeller, onlyTeller, TellerAndSupervisor).Should().BeEmpty();
        var unread = Page();
        PageTestDesigner.AsEachAccount(Design(unread), unread, TellerAndSupervisor).Should().BeEmpty();
        var noneRunnable = Page(shown: new[] { "the primary account (okafor)", "auditor gone" });
        PageTestDesigner.AsEachAccount(Design(noneRunnable), noneRunnable, TellerAndSupervisor).Should().BeEmpty();
    }

    [Fact]
    public void The_accounts_come_from_the_per_account_reading_and_a_bad_reading_is_none()
    {
        FormTestingService.AccountsIn("""{"the primary account (okafor)":["Pay"],"teller duarte":[]}""")
            .Should().Equal("the primary account (okafor)", "teller duarte");
        FormTestingService.AccountsIn(null).Should().BeEmpty();
        FormTestingService.AccountsIn("not json").Should().BeEmpty();
    }

    [Fact]
    public void The_setting_is_off_unless_the_owner_turns_it_on()
    {
        new TestingProfile().PageChecksAsEachAccount.Should().BeFalse();
        System.Text.Json.JsonSerializer.Deserialize<TestingProfile>("""{"pageChecksAsEachAccount":true}""")!.PageChecksAsEachAccount.Should().BeTrue();
    }
}
