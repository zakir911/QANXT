using System.Numerics;

namespace QaNxt.Application.Forms;

/// <summary>
/// The check digits a tester in each business knows a number must carry.
///
/// Each scheme exists so that one mistyped digit is caught where the number is entered: an IBAN
/// by mod 97, a card number by Luhn, a container number by ISO 6346, an air waybill by its serial
/// mod 7, a barcode by GS1 mod 10. An application that accepts the mistyped number sends the
/// money, the container or the parcel to the wrong place and finds out days later. These
/// validators are what the tests use to prove their own sample values right and their wrong
/// values wrong, so a sample with a bad check digit cannot slip in and make a correct
/// application look broken.
/// </summary>
public static class CheckDigits
{
    /// <summary>ISO 13616: move the first four characters to the end, letters to numbers, mod 97 is 1.</summary>
    public static bool IsValidIban(string value)
    {
        var iban = new string(value.Where(c => !char.IsWhiteSpace(c)).ToArray()).ToUpperInvariant();
        if (iban.Length is < 15 or > 34 || !iban.All(char.IsLetterOrDigit) || !char.IsLetter(iban[0]) || !char.IsLetter(iban[1])) return false;
        var rearranged = iban[4..] + iban[..4];
        var digits = string.Concat(rearranged.Select(c => char.IsLetter(c) ? (c - 'A' + 10).ToString() : c.ToString()));
        return BigInteger.Parse(digits) % 97 == 1;
    }

    /// <summary>A UK VAT registration number: nine digits, the first seven weighted 8 down to 2 and
    /// added to the last two, which must come to a multiple of 97 (or, in the newer series, to one
    /// once 55 is added).</summary>
    public static bool IsValidGbVat(string value)
    {
        var s = new string(value.Where(char.IsLetterOrDigit).ToArray()).ToUpperInvariant();
        if (s.StartsWith("GB", StringComparison.Ordinal)) s = s[2..];
        if (s.Length != 9 || !s.All(char.IsDigit)) return false;
        var sum = 0;
        for (var i = 0; i < 7; i++) sum += (s[i] - '0') * (8 - i);
        sum += int.Parse(s[7..]);
        return sum % 97 == 0 || (sum + 55) % 97 == 0;
    }

    /// <summary>Luhn, as card numbers use it: double every second digit from the right.</summary>
    public static bool IsValidLuhn(string value)
    {
        var digits = value.Where(c => c is not (' ' or '-')).ToArray();
        if (digits.Length is < 12 or > 19 || !digits.All(char.IsDigit)) return false;
        var sum = 0;
        for (var i = 0; i < digits.Length; i++)
        {
            var d = digits[digits.Length - 1 - i] - '0';
            if (i % 2 == 1) { d *= 2; if (d > 9) d -= 9; }
            sum += d;
        }
        return sum % 10 == 0;
    }

    /// <summary>ISO 6346 container number: owner code, category, serial, check digit.</summary>
    public static bool IsValidContainerNumber(string value)
    {
        var s = new string(value.Where(char.IsLetterOrDigit).ToArray()).ToUpperInvariant();
        if (s.Length != 11 || !s[..4].All(char.IsLetter) || !s[4..].All(char.IsDigit)) return false;
        // Letters take the values 10 upwards, skipping multiples of 11.
        static int ValueOf(char c)
        {
            if (char.IsDigit(c)) return c - '0';
            var v = 10;
            for (var l = 'A'; l < c; l++) { v++; if (v % 11 == 0) v++; }
            return v;
        }
        var sum = 0;
        for (var i = 0; i < 10; i++) sum += ValueOf(s[i]) * (1 << i);
        return sum % 11 % 10 == s[10] - '0';
    }

    /// <summary>IATA air waybill: a three-digit airline prefix and an eight-digit number whose
    /// last digit is the first seven mod 7.</summary>
    public static bool IsValidAirWaybill(string value)
    {
        var s = new string(value.Where(char.IsDigit).ToArray());
        if (s.Length != 11) return false;
        return long.Parse(s[3..10]) % 7 == s[10] - '0';
    }

    /// <summary>GS1 mod 10, as GTIN-8, UPC-A, EAN-13 and GTIN-14 use it.</summary>
    public static bool IsValidGtin(string value)
    {
        var s = new string(value.Where(char.IsDigit).ToArray());
        if (s.Length is not (8 or 12 or 13 or 14) || s.Length != value.Count(c => !char.IsWhiteSpace(c))) return false;
        var sum = 0;
        for (var i = 0; i < s.Length - 1; i++)
        {
            var d = s[s.Length - 2 - i] - '0';
            sum += i % 2 == 0 ? d * 3 : d;
        }
        return (10 - sum % 10) % 10 == s[^1] - '0';
    }
}
