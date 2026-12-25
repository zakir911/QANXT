using FluentAssertions;
using QaNxt.Application.Forms;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>SAN-011: the fields and defaults that changed between two discoveries of a form.</summary>
public class FormChangesTests
{
    private static DiscoveredFormModel Form(params FormFieldModel[] fields) => new() { Key = "f", Name = "F", Fields = fields.ToList() };
    private static FormFieldModel Field(string key, string? label = null, string? value = null, bool required = false, bool on = false, string? type = null)
        => new() { Key = key, Label = label, DefaultValue = value, Required = required, Checked = on, HtmlType = type };

    [Fact]
    public void Every_kind_of_change_is_named_in_words()
    {
        var before = Form(Field("fee", "Fee", "75"), Field("old", "Fax"), Field("terms", "Terms", on: false), Field("email", "Email"), Field("ref", "Reference", required: true));
        var after = Form(Field("fee", "Fee", "95"), Field("terms", "Terms", on: true), Field("email", "Email", required: true), Field("ref", "Reference"),
            Field("vat", "VAT number", "GB", required: true), Field("promo", null, on: true));

        FormChanges.Between(before, after).Should().BeEquivalentTo(new[]
        {
            "New field \"VAT number\" (vat) (default \"GB\", required).",
            "New field \"promo\" (checked by default).",
            "Field \"Fax\" (old) is no longer on the form.",
            "Field \"Fee\" (fee): default changed from \"75\" to \"95\".",
            "Field \"Terms\" (terms) is now checked by default.",
            "Field \"Email\" (email) is now required.",
            "Field \"Reference\" (ref) is no longer required.",
        });
    }

    [Fact]
    public void Values_that_change_on_every_load_are_not_changes()
    {
        var before = Form(Field("token", value: "a1b2", type: "hidden"), Field("date", "Date", "2026-12-24"), Field("note", "Note", ""));
        var after = Form(Field("token", value: "c3d4", type: "hidden"), Field("date", "Date", "2026-12-25"), Field("note", "Note", null),
            Field("csrf", value: "zz", type: "hidden"));

        FormChanges.Between(before, after).Should().Equal("New field \"csrf\".");
    }

    [Fact]
    public void A_date_default_replaced_by_text_or_emptied_is_still_a_change()
        => FormChanges.Between(Form(Field("d", "Due", "2026-12-24")), Form(Field("d", "Due", ""))).Should()
            .Equal("Field \"Due\" (d): default changed from \"2026-12-24\" to nothing.");
}
