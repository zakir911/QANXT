using QaNxt.Application.Text;
using Xunit;

namespace QaNxt.UnitTests.Text;

public class SayTests
{
    [Theory]
    [InlineData(0, "0 failures")]
    [InlineData(1, "1 failure")]
    [InlineData(2, "2 failures")]
    public void Count_agrees_with_its_number(int n, string expected)
        => Assert.Equal(expected, Say.Count(n, "failure"));

    [Fact]
    public void Count_separates_thousands_so_a_figure_reads_as_a_quantity()
        => Assert.Equal("7,774 tests", Say.Count(7774, "test"));

    [Theory]
    [InlineData(1, "1 category")]
    [InlineData(3, "3 categories")]
    public void Count_takes_an_irregular_plural_when_one_is_given(int n, string expected)
        => Assert.Equal(expected, Say.Count(n, "category", "categories"));

    [Fact]
    public void Word_gives_the_noun_without_the_number()
    {
        Assert.Equal("page", Say.Word(1, "page"));
        Assert.Equal("pages", Say.Word(0, "page"));
    }

    [Fact]
    public void OutOf_agrees_with_the_total_rather_than_the_selection()
    {
        // "1 of 4 categories", never "1 of 4 category": the noun belongs to the 4.
        Assert.Equal("1 of 4 categories", Say.OutOf(1, 4, "category", "categories"));
        Assert.Equal("1 of 1 category", Say.OutOf(1, 1, "category", "categories"));
    }

    [Fact]
    public void Number_is_culture_independent_so_a_pack_reads_the_same_everywhere()
        => Assert.Equal("1,234,567", Say.Number(1234567));
}
