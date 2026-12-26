using System.Text.RegularExpressions;
using FluentAssertions;
using QaNxt.Application.Forms;
using QaNxt.Application.Security;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Testing;

/// <summary>The testing-type tag shown beside every test case, defect and security finding.</summary>
public class TestingTypesTests
{
    [Fact]
    public void Every_test_category_has_a_tag_named_as_the_testing_taxonomy_names_it()
    {
        foreach (var category in Enum.GetValues<TestCategory>())
        {
            var entry = TestingTaxonomy.All.Single(e => e.Category == category);
            TestingTypes.For(category).Should().Be(new TestingType(entry.Name, entry.Group), category.ToString());
        }
    }

    [Fact]
    public void A_stored_category_decides_over_tags_kind_and_source()
        => TestingTypes.ForTestCase(TestCategory.Boundary, TestCaseKind.Api, TestCaseSource.RecordedJourney, "smoke,accessibility")
            !.Name.Should().Be("Boundary values");

    [Theory]
    [InlineData("validation,boundary,login", "Validation")]
    [InlineData("smoke,page-level,login,positive", "Smoke")]
    [InlineData("accessibility,page-level,login", "Accessibility")]
    [InlineData("ui,toggle,login,positive", "Functional")]
    [InlineData("validation,format,payments,negative", "Validation")]
    [InlineData("form,payments,positive", "Functional")]
    public void A_test_with_no_category_is_tagged_by_the_first_tag_word_that_names_a_kind(string tags, string expected)
        => TestingTypes.ForTestCase(null, TestCaseKind.Ui, TestCaseSource.RuleGenerated, tags)!.Name.Should().Be(expected);

    [Fact]
    public void An_api_test_with_no_telling_tags_is_an_api_test()
        => TestingTypes.ForTestCase(null, TestCaseKind.Api, TestCaseSource.Manual, "generated,accounts")!.Name.Should().Be("API");

    [Fact]
    public void A_recorded_journey_with_no_category_is_a_workflow()
        => TestingTypes.ForTestCase(null, TestCaseKind.Ui, TestCaseSource.RecordedJourney, "")!.Name.Should().Be("Workflows");

    [Fact]
    public void A_test_nothing_describes_gets_no_tag_rather_than_a_guess()
        => TestingTypes.ForTestCase(null, TestCaseKind.Ui, TestCaseSource.Manual, "checkout,sprint-12").Should().BeNull();

    [Theory]
    [InlineData("SqlInjection", "Input validation")]
    [InlineData("BOLA", "Access control")]
    [InlineData("NoAccountLockout", "Authentication")]
    [InlineData("MissingCsrfToken", "Session management")]
    [InlineData("MissingSecurityHeader", "Configuration")]
    [InlineData("VerboseErrorDisclosure", "Error handling")]
    [InlineData("PersonalDataExposure", "Data protection")]
    [InlineData("ClientDecidedPrice", "Business logic")]
    [InlineData("DomXSS", "Client-side")]
    public void A_security_finding_is_tagged_by_the_area_of_its_weakness(string category, string area)
        => TestingTypes.ForSecurityFinding(category).Should().Be(new TestingType(area, "Security"));

    [Fact]
    public void A_finding_category_with_no_area_still_reads_as_security()
        => TestingTypes.ForSecurityFinding("SomethingNew").Should().Be(new TestingType("Security", "Security"));

    /// <summary>A weakness the engine can report, or one the product has plain words for, with
    /// no area here would be tagged plain "Security" beside findings tagged precisely.</summary>
    [Fact]
    public void Every_category_the_security_engine_assigns_has_an_area()
    {
        var engine = Path.Combine(RepoRoot(), "packages", "security-engine", "src");
        var categories = Directory.EnumerateFiles(engine, "*.mjs", SearchOption.AllDirectories)
            .SelectMany(file => Regex.Matches(File.ReadAllText(file), @"category: ?'([A-Za-z]+)'").Select(m => m.Groups[1].Value))
            .Concat(SecurityPlainLanguage.Categories)
            .Distinct().ToList();

        categories.Should().HaveCountGreaterThan(100, "the engine source was read, not an empty folder");
        categories.Where(c => !TestingTypes.HasSecurityArea(c)).Should().BeEmpty();
    }

    private static string RepoRoot()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !Directory.Exists(Path.Combine(dir.FullName, "packages", "security-engine"))) dir = dir.Parent;
        return dir?.FullName ?? throw new InvalidOperationException("The repository root was not found.");
    }
}
