namespace QaNxt.Application.Forms;

/// <summary>One general relation the designers test where no exact expected value exists, and
/// how far it was tested on this application.</summary>
public sealed record RelationCoverage(string Technique, string Relation, int Tests, int Executed, int Failed);

/// <summary>TSC-010: the relations the tool tests when it cannot know the exact answer (adding a
/// filter never adds rows; the count shown matches the rows shown). Each is a test technique the
/// page and form designers already produce. Listing them makes the report say which relations
/// were asked of this application, which were not offered, and which failed.</summary>
public static class Relations
{
    public static readonly IReadOnlyList<(string Technique, string Relation)> All = new[]
    {
        ("filters-narrow", "Applying a filter keeps only rows that match it, and never adds a row."),
        ("count-matches-filtered", "After filtering, the count shown matches the rows shown."),
        ("filter-clears", "Clearing a filter brings back every row it hid."),
        ("count-matches", "The count a list shows matches the rows it shows."),
        ("totals-add-up", "A total equals the sum of the lines it totals."),
        ("export-matches-table", "An export holds the same rows as the table it was exported from."),
        ("page-size", "A larger page size holds through sorting and shows the same rows."),
        ("search-accents", "A word typed without its accents finds the same rows as with them."),
        ("round-trip", "A saved record shows what was saved when opened again."),
        ("edit-touches-only-its-field", "Editing one field leaves every other field unchanged."),
    };

    public static IReadOnlyList<RelationCoverage> Coverage(IEnumerable<(string? Technique, bool Executed, bool Passed)> tests)
    {
        var rows = tests.Where(t => t.Technique is not null).ToLookup(t => t.Technique!, StringComparer.Ordinal);
        return All.Select(r =>
        {
            var applied = rows[r.Technique].ToList();
            return new RelationCoverage(r.Technique, r.Relation, applied.Count,
                applied.Count(t => t.Executed), applied.Count(t => t.Executed && !t.Passed));
        }).ToList();
    }
}
