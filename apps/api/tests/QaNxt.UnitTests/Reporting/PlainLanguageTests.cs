using FluentAssertions;
using QaNxt.Application.Reporting;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Reporting;

/// <summary>
/// What a failure means, said the way a developer or tester would say it.
///
/// The messages here are verbatim from a run against IdentitySense Admin, whose team read
/// "breaks the accessibility rule color-contrast on 20 elements" and a wall of CSS selectors
/// and could not tell what was wrong or how bad it was.
/// </summary>
public class PlainLanguageTests
{
    private const string Contrast =
        "1 violation(s) against wcag2a, wcag2aa, wcag21aa: 1 serious. 1 at serious or worse: color-contrast (serious) Elements must meet minimum color contrast ratio thresholds at .hover\\:text-foreground.py-1\\.5[role=\"tab\"]:nth-child(1) and 19 other elements — https://dequeuniversity.com/rules/axe/4.13/color-contrast?application=axeAPI.";

    private const string Settings =
        "3 violation(s) against wcag2a, wcag2aa, wcag21aa: 2 critical, 1 serious. 3 at serious or worse: button-name (critical) Buttons must have discernible text at .peer.w-11.border-2 and 4 other elements — https://dequeuniversity.com/rules/axe/4.13/button-name?application=axeAPI; label (critical) Form elements must have labels at input[value=\"70%\"] and 2 other elements — https://dequeuniversity.com/rules/axe/4.13/label?application=axeAPI; color-contrast (serious) Elements must meet minimum color contrast ratio thresholds at .p-3\\.5 and 3 other elements — https://dequeuniversity.com/rules/axe/4.13/color-contrast?application=axeAPI";

    [Fact]
    public void A_contrast_finding_reads_as_what_a_person_sees_with_the_count()
    {
        var findings = PlainLanguage.AccessibilityFindings(Contrast);

        findings.Should().ContainSingle();
        findings[0].Elements.Should().Be(20);
        PlainLanguage.Actual(BrowserActionType.CheckAccessibility, Contrast)
            .Should().Be("The page has 1 accessibility problem: 20 elements: text is too faint to read against its background.");
    }

    [Fact]
    public void Every_rule_in_a_message_is_read_with_its_own_count()
    {
        var findings = PlainLanguage.AccessibilityFindings(Settings);

        findings.Select(f => (f.Rule, f.Elements)).Should().Equal(("button-name", 5), ("label", 3), ("color-contrast", 4));
        PlainLanguage.AccessibilityTitle(findings).Should()
            .StartWith("buttons or switches have no name a screen reader can announce (5 elements)")
            .And.Contain("and 1 more accessibility problem");
    }

    [Fact]
    public void Severity_follows_the_scanners_impact_not_the_tests_priority()
    {
        // Every accessibility finding in the report was "Major".
        PlainLanguage.AccessibilitySeverity(PlainLanguage.AccessibilityFindings(Settings)).Should().Be(DefectSeverity.Major);
        PlainLanguage.AccessibilitySeverity(PlainLanguage.AccessibilityFindings(Contrast)).Should().Be(DefectSeverity.Minor);
    }

    [Fact]
    public void A_locator_the_test_could_not_resolve_says_so_in_words()
    {
        PlainLanguage.Actual(BrowserActionType.AssertVisible,
                "css=div > input could not be used: css=div > input matched 2 elements. Narrow the locator, or set \"nth\" to choose one deliberately.")
            .Should().Contain("could not tell which of 2 matching elements").And.Contain("not the application");
        PlainLanguage.Actual(BrowserActionType.AssertVisible,
                "role=heading name=\"Live MonitorLive\" could not be used: No element matched role=heading name=\"Live MonitorLive\" (or 2 declared fallbacks).")
            .Should().Be("\"Live MonitorLive\" was not on the page when the test looked for it.");
    }

    [Fact]
    public void A_message_already_written_for_people_is_left_alone()
    {
        const string message = "Expected the submission to be refused, but it was accepted: the form is gone.";

        PlainLanguage.Actual(BrowserActionType.AssertFormRejected, message).Should().Be(message);
    }
}
