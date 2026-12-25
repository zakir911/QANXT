using System.Globalization;
using System.Text.RegularExpressions;
using QaNxt.Domain.Projects;

namespace QaNxt.Application.Forms;

/// <summary>A value a field must refuse because of the business the application is in, with the
/// reason a tester from that business would give.</summary>
public sealed record DomainRefusal(string Technique, string Value, string What, string Why);

/// <summary>
/// What a tester who knows the project's business domain checks without being told.
///
/// Only what is true of practically every application in that business is here. A payment of
/// minus fifty pounds, a date of birth next year, a parcel that weighs nothing: no bank, clinic or
/// carrier means to accept those. Anything that is one company's policy (an interest rate, a fee,
/// a limit) is not, because three such rules were once written from assumption and every one of
/// them failed against behaviour the application never claimed. Policy belongs in the owner's
/// business rules file.
///
/// Fields are recognised by the words of their label, name and id. A field whose words also say
/// it may legitimately go the other way (an adjustment, a refund, a balance) is left alone, and a
/// field that already declares the limit gets the browser-level boundary tests instead.
/// </summary>
public static class DomainKnowledge
{
    private static readonly HashSet<string> MoneyDomains = new(StringComparer.Ordinal)
        { "banking", "payments", "lending", "investments", "accounting", "insurance", "ecommerce", "food-delivery", "travel", "real-estate" };
    private static readonly HashSet<string> PaymentDomains = new(StringComparer.Ordinal)
        { "banking", "payments", "lending", "investments" };
    private static readonly HashSet<string> PeopleDomains = new(StringComparer.Ordinal)
        { "healthcare", "pharma", "insurance", "identity", "hr", "banking", "lending", "education", "government", "travel" };
    private static readonly HashSet<string> GoodsDomains = new(StringComparer.Ordinal)
        { "logistics", "transportation", "ecommerce", "manufacturing", "agriculture", "food-delivery" };
    private static readonly HashSet<string> QuantityDomains = new(StringComparer.Ordinal)
        { "logistics", "transportation", "ecommerce", "manufacturing", "agriculture", "food-delivery", "pharma", "healthcare" };
    private static readonly HashSet<string> ScoreDomains = new(StringComparer.Ordinal)
        { "identity", "cybersecurity" };

    private static readonly string[] MoneyWords = { "amount", "payment", "transfer", "deposit", "withdraw", "withdrawal", "price", "fee", "premium", "principal", "loan", "cost", "fare" };
    private static readonly string[] PaymentWords = { "transfer", "payment", "deposit", "withdraw", "withdrawal", "send", "pay", "topup" };
    // Words that say the figure may legitimately be negative or zero.
    private static readonly string[] SignedWords = { "adjust", "adjustment", "correction", "refund", "credit", "discount", "offset", "delta", "change", "balance", "difference", "variance", "rebate", "minimum", "min" };
    private static readonly string[] WeightWords = { "weight", "kg", "kgs", "kilograms", "lbs", "volume", "cbm", "length", "width", "height", "dimension", "dimensions" };
    private static readonly string[] QuantityWords = { "quantity", "qty", "units", "pieces", "pcs", "packages", "parcels", "cartons", "pallets", "dosage", "dose" };
    private static readonly string[] ScoreWords = { "threshold", "score", "confidence", "percent", "percentage" };

    /// <summary>Whether a project's domain asks anything of forms at all.</summary>
    /// <summary>UAT-005: a policy practically every application in a business has, the words a stated
    /// rule about it would use, and an example of one.</summary>
    public sealed record PolicyTopic(string Topic, string[] Words, string Example);

    private static readonly PolicyTopic Limits = new("transaction limits", new[] { "limit", "maximum", "max", "cap" }, "a payment above the daily limit is refused");
    private static readonly PolicyTopic Fees = new("fees and charges", new[] { "fee", "charge", "commission" }, "the fee is 1% of the amount, at least 0.50");
    private static readonly PolicyTopic Rates = new("rates: interest, tax or exchange", new[] { "rate", "interest", "apr", "tax", "vat", "gst", "exchange" }, "interest = balance * rate / 365 per day");
    private static readonly PolicyTopic Rounding = new("rounding of money", new[] { "round", "rounding", "decimal", "pence", "cents" }, "every amount is rounded half up to 2 decimals");
    private static readonly PolicyTopic Refunds = new("refunds and cancellations", new[] { "refund", "cancel", "return", "reversal" }, "a cancelled order is refunded in full within 14 days");
    private static readonly PolicyTopic Approvals = new("approvals: who must approve what", new[] { "approve", "approval", "authoris", "authoriz", "maker", "checker" }, "a payment over 10,000 needs a second approver");
    private static readonly PolicyTopic Eligibility = new("eligibility: age, residency or status", new[] { "eligib", "age", "resident", "minimum age", "qualif" }, "an applicant must be 18 or over");
    private static readonly PolicyTopic Retention = new("retention and deletion of personal data", new[] { "retain", "retention", "delete", "erase", "gdpr", "keep" }, "records are erased 6 years after an account closes");
    private static readonly PolicyTopic Stock = new("stock and availability", new[] { "stock", "inventory", "available", "availability", "backorder" }, "an order for more than is in stock is refused");
    private static readonly PolicyTopic Deadlines = new("cut-off times and deadlines", new[] { "cut-off", "cutoff", "deadline", "due", "before", "after" }, "orders after 15:00 ship the next working day");

    /// <summary>The policies a business in this domain has, whether or not anyone wrote them down. A
    /// topic its stated rules never mention is a rule nobody checks, and is listed for a person.</summary>
    public static IReadOnlyList<PolicyTopic> PolicyTopicsFor(string? domain)
    {
        // An unknown domain, or none, is in no set below and gets no topics.
        if (domain is null) return Array.Empty<PolicyTopic>();
        var topics = new List<PolicyTopic>();
        if (PaymentDomains.Contains(domain!)) topics.AddRange(new[] { Limits, Approvals });
        if (MoneyDomains.Contains(domain!)) topics.AddRange(new[] { Fees, Rates, Rounding, Refunds });
        if (PeopleDomains.Contains(domain!)) topics.AddRange(new[] { Eligibility, Retention });
        if (GoodsDomains.Contains(domain!)) topics.AddRange(new[] { Stock, Deadlines });
        return topics.Distinct().ToList();
    }

    /// <summary>The topics no stated rule mentions, by any of the topic's words (case ignored).</summary>
    public static IReadOnlyList<PolicyTopic> UnstatedPolicies(string? domain, string? statedRules)
    {
        var text = (statedRules ?? string.Empty).ToLowerInvariant();
        return PolicyTopicsFor(domain).Where(t => !t.Words.Any(w => Regex.IsMatch(text, $@"\b{Regex.Escape(w)}"))).ToList();
    }

    public static bool Knows(string? domain) => domain is not null && BusinessDomains.IsKnown(domain) && domain != BusinessDomains.Other;

    /// <summary>A valid value for a field that a person in this business would recognise, where
    /// the generic one ("QA NXT test") would be refused as the wrong shape. Null otherwise.</summary>
    public static string? ValidValueFor(string? domain, FormFieldModel field)
    {
        if (!Knows(domain) || !ValueSynthesizer.IsTextLike(field) || field.ControlType is "email" or "url" or "password") return null;
        var words = Words(field);
        string? value = null;
        if (PaymentDomains.Contains(domain!) || domain == "accounting")
        {
            if (words.Contains("iban")) value = "GB82WEST12345698765432";
            else if (words.Contains("swift") || words.Contains("bic")) value = "NWBKGB2L";
            else if (words.Contains("sort") && words.Contains("code")) value = "40-47-84";
            else if (words.Contains("account") && words.Contains("number")) value = "31926819";
            else if (words.Contains("routing")) value = "021000021";
        }
        value ??= CheckDigitSchemeFor(domain!, words)?.Valid;
        return value is not null && ValueSynthesizer.Satisfies(field, value) ? value : null;
    }

    /// <summary>The values this field must refuse in this domain. Empty for most fields.</summary>
    public static IReadOnlyList<DomainRefusal> RefusalsFor(string? domain, FormFieldModel field, DateOnly today)
    {
        if (!Knows(domain) || field.ControlType is "range" or "select" or "multiselect" or "radio" or "checkbox" or "switch" or "file" or "password" or "hidden")
            return Array.Empty<DomainRefusal>();
        var label = BusinessDomains.LabelOf(domain)!.ToLowerInvariant();
        var words = Words(field);
        var refusals = new List<DomainRefusal>();
        // A plain text box counts: banks draw their amount as one more often than not, and the
        // field's own words are what say it holds a figure. The percentage check below still
        // needs the box to hold a number before it calls it one.
        var numeric = field.ControlType is "number" or "decimal" or "numericText" or "text";
        var limits = ValueSynthesizer.NumericLimitsOf(field);
        bool NoMinOfAtLeast(decimal floor) => limits.Min is null || limits.Min < floor;
        var signed = words.Overlaps(SignedWords);

        if (numeric && !signed && MoneyDomains.Contains(domain!) && words.Overlaps(MoneyWords))
        {
            if (NoMinOfAtLeast(0))
                refusals.Add(new("domain-negative-amount", "-50", "a negative amount",
                    $"In {label}, an amount entered here is never negative: a negative payment or price would move money the wrong way."));
            if (PaymentDomains.Contains(domain!) && words.Overlaps(PaymentWords) && NoMinOfAtLeast(0.01m))
                refusals.Add(new("domain-zero-amount", "0", "a payment of zero",
                    $"In {label}, a payment, transfer or deposit of nothing is not a transaction and is refused."));
        }

        if (PeopleDomains.Contains(domain!))
        {
            if (field.ControlType == "date" && (words.Contains("birth") || words.Contains("dob")) && field.Constraint("max") is null)
            {
                var future = new DateOnly(today.Year + 2, 1, 15).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
                refusals.Add(new("domain-future-birth", future, "a date of birth in the future",
                    $"In {label}, a person's date of birth cannot be after today."));
            }
            if (numeric && words.Contains("age") && !signed)
            {
                if (NoMinOfAtLeast(0))
                    refusals.Add(new("domain-negative-age", "-1", "a negative age", $"In {label}, a person's age is never negative."));
                if (limits.Max is null || limits.Max > 150)
                    refusals.Add(new("domain-impossible-age", "200", "an age of 200", $"In {label}, nobody is 200 years old."));
            }
        }

        if (numeric && !signed && GoodsDomains.Contains(domain!) && words.Overlaps(WeightWords))
        {
            if (NoMinOfAtLeast(0))
                refusals.Add(new("domain-negative-measure", "-5", "a negative weight or size",
                    $"In {label}, a weight or dimension is never negative."));
            if (NoMinOfAtLeast(0.001m))
                refusals.Add(new("domain-zero-measure", "0", "a weight or size of zero",
                    $"In {label}, something that is shipped, stored or made has a weight and a size."));
        }

        if (numeric && !signed && QuantityDomains.Contains(domain!) && words.Overlaps(QuantityWords) && NoMinOfAtLeast(0))
            refusals.Add(new("domain-negative-quantity", "-3", "a negative quantity",
                $"In {label}, a quantity ordered, shipped or given is never negative."));

        // A score or threshold is only known to be a percentage when the field already holds a
        // number above one; on a 0-to-1 scale, 101 would be the wrong test.
        if (numeric && LooksNumeric(field) && ScoreDomains.Contains(domain!) && words.Overlaps(ScoreWords) && (limits.Max is null || limits.Max > 100)
            && decimal.TryParse(field.DefaultValue, NumberStyles.Float, CultureInfo.InvariantCulture, out var current) && current is > 1 and <= 100)
            refusals.Add(new("domain-over-percent", "101", "a value above 100%",
                $"In {label}, a score or threshold shown as {current.ToString(CultureInfo.InvariantCulture)} is a percentage, and cannot be more than 100."));

        // A number that carries a check digit, entered with one digit wrong. The scheme exists so
        // the typo is caught where it is typed; accepting it sends the money, the container or
        // the parcel somewhere else and is found days later. Both values are proved by
        // CheckDigits in the tests, so a bad sample cannot make a correct application look broken.
        if (CheckDigitSchemeFor(domain!, words) is { } scheme && ValueSynthesizer.IsTextLike(field)
            && ValueSynthesizer.Satisfies(field, scheme.Valid) && ValueSynthesizer.Satisfies(field, scheme.Mistyped))
            refusals.Add(new("domain-check-digit", scheme.Mistyped, $"{scheme.What} with a wrong check digit",
                $"In {label}, {scheme.Why} The value entered is {scheme.Valid} with one digit changed."));

        return refusals;
    }

    /// <summary>A number scheme with a check digit, a valid sample, the same sample mistyped, and
    /// why it matters.</summary>
    public sealed record CheckDigitScheme(string Name, string Valid, string Mistyped, string What, string Why);

    private static readonly HashSet<string> CardDomains = new(StringComparer.Ordinal)
        { "banking", "payments", "ecommerce", "travel", "food-delivery", "insurance" };

    private static readonly CheckDigitScheme Iban = new("IBAN", "GB82WEST12345698765432", "GB83WEST12345698765432", "an IBAN",
        "an IBAN carries two check digits (ISO 13616, mod 97) so a mistyped account is refused before money is sent to it.");
    private static readonly CheckDigitScheme Card = new("Luhn", "4111111111111111", "4111111111111112", "a card number",
        "every card number ends in a Luhn check digit, and a number that fails it is not a card.");
    private static readonly CheckDigitScheme Container = new("ISO 6346", "CSQU3054383", "CSQU3054384", "a container number",
        "a container number ends in an ISO 6346 check digit, so a mistyped one is caught before the box is booked or released.");
    private static readonly CheckDigitScheme Awb = new("AWB mod 7", "176-12345675", "176-12345676", "an air waybill number",
        "an air waybill's last digit is its serial number modulo 7, so a mistyped one is refused before the shipment is tracked under someone else's.");
    private static readonly CheckDigitScheme Gtin = new("GS1", "4006381333931", "4006381333932", "a barcode number",
        "a GTIN, EAN or UPC ends in a GS1 check digit, so a mistyped one is refused before the wrong product is listed or picked.");
    private static readonly CheckDigitScheme GbVat = new("UK VAT", "GB123456782", "GB123456783", "a UK VAT number",
        "a UK VAT number's last two digits check the first seven (mod 97), so a mistyped one is refused before an invoice carries it.");

    /// <summary>NEG-021: the schemes an owner can name on a `format for` line, by the words they
    /// would write.</summary>
    public static readonly IReadOnlyDictionary<string, CheckDigitScheme> SchemesByName = new Dictionary<string, CheckDigitScheme>(StringComparer.OrdinalIgnoreCase)
    {
        ["card"] = Card, ["luhn"] = Card, ["iban"] = Iban, ["container"] = Container, ["iso6346"] = Container,
        ["awb"] = Awb, ["gtin"] = Gtin, ["ean"] = Gtin, ["upc"] = Gtin, ["gb-vat"] = GbVat, ["uk-vat"] = GbVat
    };

    /// <summary>Words on a field that suggest a number with a check digit. A field carrying them,
    /// with no scheme stated and none recognised, is said to need review rather than guessed.</summary>
    public static bool MayCarryCheckDigit(FormFieldModel field)
        => Words(field).Overlaps(new[] { "iban", "card", "vat", "container", "awb", "waybill", "gtin", "ean", "upc", "barcode" })
           && ValueSynthesizer.IsTextLike(field) && field.ControlType is not ("email" or "url" or "password");

    /// <summary>The check-digit scheme a field holds in this domain, recognised by its words. Null
    /// for almost every field.</summary>
    public static CheckDigitScheme? CheckDigitSchemeFor(string domain, HashSet<string> words)
    {
        bool NumberWord() => words.Overlaps(new[] { "number", "no", "num", "id", "code" });
        if ((PaymentDomains.Contains(domain) || domain == "accounting") && words.Contains("iban")) return Iban;
        if (CardDomains.Contains(domain) && words.Contains("card") && (NumberWord() || words.Contains("pan"))) return Card;
        if (GoodsDomains.Contains(domain) && words.Contains("container") && NumberWord()) return Container;
        if (GoodsDomains.Contains(domain) && (words.Contains("awb") || words.Contains("waybill") && words.Contains("air"))) return Awb;
        if ((GoodsDomains.Contains(domain) || domain == "pharma") && words.Overlaps(new[] { "gtin", "ean", "upc", "barcode" })) return Gtin;
        return null;
    }

    private static readonly Regex TwoDecimalCurrency = new(@"[£$€₹]|\b(GBP|USD|EUR|INR|AUD|CAD|CHF)\b", RegexOptions.Compiled);
    private static readonly Regex NoDecimalCurrency = new(@"[¥₩]|\b(JPY|KRW)\b", RegexOptions.Compiled);

    /// <summary>NEG-011: an amount in a currency with two decimals that declares no step of its
    /// own, so nothing else asks what a third decimal does. Known by a currency symbol beside it,
    /// or by a money word on a field that takes numbers. A number field with a step is asked by
    /// the step's own precision test.</summary>
    public static bool IsTwoDecimalAmount(FormFieldModel field)
    {
        // "decimal" and "numericText" are text boxes whose input mode discovery read; a bank's
        // amount is usually one of them, which is where NB_D11 sits.
        if (field.ControlType is not ("text" or "number" or "decimal" or "numericText")) return false;
        if (field.ControlType == "number" && !string.IsNullOrEmpty(field.Constraint("step"))) return false;
        var shown = string.Join(' ', new[] { field.Label, field.AccessibleName, field.Placeholder, field.DescribedByText }.Where(s => !string.IsNullOrEmpty(s)));
        if (NoDecimalCurrency.IsMatch(shown)) return false;
        if (TwoDecimalCurrency.IsMatch(shown)) return true;
        return Words(field).Overlaps(MoneyWords) && (field.ControlType is "number" or "decimal" or "numericText" || LooksNumeric(field));
    }

    private static bool LooksNumeric(FormFieldModel field)
        => field.InputMode is "numeric" or "decimal"
           || decimal.TryParse(field.DefaultValue, NumberStyles.Float, CultureInfo.InvariantCulture, out _);

    /// <summary>The words a field is known by: its label, accessible name, name, key and id, split
    /// on camel case and punctuation and lower-cased.</summary>
    public static HashSet<string> Words(FormFieldModel field)
    {
        var text = string.Join(' ', new[] { field.Label, field.AccessibleName, field.Name, field.Key, field.ElementId }.Where(s => !string.IsNullOrEmpty(s)));
        text = Regex.Replace(text, "([a-z])([A-Z])", "$1 $2");
        return Regex.Split(text, @"[^A-Za-z]+").Where(w => w.Length > 0).Select(w => w.ToLowerInvariant()).ToHashSet(StringComparer.Ordinal);
    }
}
