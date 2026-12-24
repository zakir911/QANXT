using QaNxt.Domain.Common;

namespace QaNxt.Domain.Testing;

/// <summary>
/// DAT-011, REG-014: figures one test read off the application and kept, so a later run (after a
/// migration or an upgrade) can be held to them: a list's count, a column's total, a figure a
/// screen shows, and whether a record's own page still opens with the same heading.
/// </summary>
/// <remarks>
/// Recorded once, by the first run that has none, and never by a run that compared: a run that
/// replaced its own reference whenever it ran would agree with itself every time and could not
/// catch a migration losing rows. A person clears the recording to take a new one.
/// </remarks>
public class RecordedFigures : BaseEntity, ITenantOwned
{
    public Guid OrganizationId { get; set; }
    public Guid TestCaseId { get; set; }

    /// <summary>The snapshot's name, from the owner's `snapshot NAME` line.</summary>
    public string Name { get; set; } = string.Empty;

    /// <summary>What was read, as the worker sent it: each figure's name, value and text.</summary>
    public string ValuesJson { get; set; } = "{}";

    /// <summary>The execution whose reading this is.</summary>
    public Guid? RecordedInExecutionId { get; set; }
}
