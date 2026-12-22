namespace QaNxt.Domain.Projects;

/// <summary>A business domain an application belongs to: what the project is asked when it is
/// created, so a reader of a run (and later the knowledge base) knows whether a figure on a
/// screen is a balance, a freight rate or a dosage.</summary>
public sealed record BusinessDomain(string Key, string Label);

/// <summary>The domains a project can be placed in. Stored by key, so a label can be reworded
/// without touching any project. "other" is always offered: a list cannot name every business.</summary>
public static class BusinessDomains
{
    public const string Other = "other";

    public static readonly IReadOnlyList<BusinessDomain> All = new BusinessDomain[]
    {
        new("banking", "Banking"),
        new("payments", "Payments and fintech"),
        new("insurance", "Insurance"),
        new("investments", "Investments and trading"),
        new("lending", "Lending and credit"),
        new("accounting", "Accounting and finance"),
        new("logistics", "Logistics and supply chain"),
        new("transportation", "Transportation and fleet"),
        new("ecommerce", "E-commerce and retail"),
        new("food-delivery", "Food and delivery"),
        new("healthcare", "Healthcare"),
        new("pharma", "Pharma and life sciences"),
        new("education", "Education"),
        new("government", "Government and public sector"),
        new("identity", "Identity and verification"),
        new("cybersecurity", "Cybersecurity"),
        new("telecom", "Telecommunications"),
        new("media", "Media and entertainment"),
        new("gaming", "Gaming"),
        new("travel", "Travel and hospitality"),
        new("real-estate", "Real estate and property"),
        new("manufacturing", "Manufacturing"),
        new("automotive", "Automotive"),
        new("energy", "Energy and utilities"),
        new("agriculture", "Agriculture"),
        new("hr", "HR and payroll"),
        new("crm", "CRM and sales"),
        new("marketing", "Marketing and advertising"),
        new("saas", "SaaS and productivity"),
        new("legal", "Legal"),
        new("nonprofit", "Non-profit"),
        new("social", "Social and community"),
        new(Other, "Other"),
    };

    public static bool IsKnown(string? key) => key is not null && All.Any(d => d.Key == key);

    public static string? LabelOf(string? key) => All.FirstOrDefault(d => d.Key == key)?.Label;
}
