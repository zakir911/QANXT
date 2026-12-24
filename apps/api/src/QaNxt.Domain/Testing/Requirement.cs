using QaNxt.Domain.Common;

namespace QaNxt.Domain.Testing;

/// <summary>UAT-003: one requirement the business stated, with the person who owns it.
///
/// Tests already name the requirement they come from (<c>TestCase.RequirementReference</c>), but a
/// free-text reference with nothing to check it against cannot say which requirements no test
/// covers, or which references name a requirement nobody stated. The list is what makes an orphan
/// visible in both directions. The owner is kept because a requirement without one has nobody to
/// ask whether a failing test is the application's fault or the requirement's.</summary>
public class Requirement : BaseEntity, ITenantOwned
{
    public Guid OrganizationId { get; set; }
    public Guid ProjectId { get; set; }

    /// <summary>The id the business uses, e.g. <c>REQ-12</c> or <c>PAY-3.1</c>. Unique per project.</summary>
    public string Key { get; set; } = string.Empty;
    public string Title { get; set; } = string.Empty;
    /// <summary>The business owner: a name, a role or an address, as the list gave it.</summary>
    public string Owner { get; set; } = string.Empty;
}
