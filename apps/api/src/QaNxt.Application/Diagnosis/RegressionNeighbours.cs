using System.Globalization;
using QaNxt.Application.Forms;

namespace QaNxt.Application.Diagnosis;

/// <summary>SAN-005: values near the one a confirmed defect was found with, that a fix has to hold
/// for as well.
///
/// A neighbour is only offered where it is certainly in the same class as the failing value, so
/// that the regression test's expectation still applies to it. A value 1 above a declared maximum
/// that failed has neighbours further above it, never the maximum itself, which the application
/// is right to accept. Where the field states no limit, the class is known only for a negative
/// number. Anywhere else no neighbour is offered, and the reason is given instead.</summary>
public static class RegressionNeighbours
{
    private static readonly CultureInfo Invariant = CultureInfo.InvariantCulture;

    public sealed record Neighbour(string Value, string Why);

    public static (IReadOnlyList<Neighbour> Values, string? Reason) For(FormFieldModel? field, string failing)
    {
        var found = new List<Neighbour>();
        void Add(string value, string why)
        {
            if (value != failing && found.All(n => n.Value != value)) found.Add(new Neighbour(value, why));
        }

        if (decimal.TryParse(failing, NumberStyles.Number, Invariant, out var v))
        {
            decimal? Limit(string name) => decimal.TryParse(field?.Constraint(name), NumberStyles.Number, Invariant, out var l) ? l : null;
            var step = failing.Contains('.') ? 0.01m : 1m;
            string Show(decimal d) => step == 1m ? d.ToString("0", Invariant) : d.ToString("0.00", Invariant);
            if (Limit("max") is { } max && v > max)
            {
                Add(Show(max + step), $"the first value above the maximum of {Show(max)}");
                Add(Show(v + step), "one step further above the maximum");
            }
            else if (Limit("min") is { } min && v < min)
            {
                Add(Show(min - step), $"the first value below the minimum of {Show(min)}");
                Add(Show(v - step), "one step further below the minimum");
            }
            else if (v < 0)
            {
                Add(Show(-step), "the negative value nearest zero");
                Add(Show(v - step), "one step more negative");
            }
            return found.Count > 0 ? (found, null)
                : (found, $"No neighbour of {failing} is certainly in its class: the field states no limit it breaks.");
        }

        if (field is not null && failing.Length > 0)
        {
            var (minLength, maxLength) = ValueSynthesizer.LengthLimits(field);
            if (maxLength is { } most && failing.Length > most)
            {
                if (ValueSynthesizer.OfLength(field, most + 1) is { } first) Add(first, $"{most + 1} characters, the first length over the limit of {most}");
                if (ValueSynthesizer.OfLength(field, failing.Length + 1) is { } longer) Add(longer, $"{failing.Length + 1} characters, one longer");
            }
            else if (minLength is { } least && failing.Length < least)
            {
                if (ValueSynthesizer.OfLength(field, least - 1) is { } last) Add(last, $"{least - 1} characters, the last length under the minimum of {least}");
                if (ValueSynthesizer.OfLength(field, failing.Length - 1) is { } shorter) Add(shorter, $"{failing.Length - 1} characters, one shorter");
            }
        }
        return found.Count > 0 ? (found, null)
            : (found, "No neighbour is certainly in the failing value's class: it is not a number, and it breaks no length the field states.");
    }
}
