using System.Text.Json;
using FluentAssertions;
using QaNxt.Application.Contracts;
using QaNxt.Application.Forms;
using QaNxt.Application.Testing;
using QaNxt.Domain.Enums;
using Xunit;

namespace QaNxt.UnitTests.Forms;

/// <summary>Which forms get the checks of what a saved record shows afterwards: FUN-079, NEG-003,
/// UIV-023, FUN-077/DAT-017, FUN-058, FUN-065 and MOB-014.</summary>
public class RecordShowsDesignTests
{
    private static FormFieldModel Field(string name, string type, bool required = true) => new()
    {
        Key = name, Name = name, Label = name, ControlType = type, HtmlType = type, HasAssociatedLabel = true, Required = required,
        Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Label, Value = name }
    };

    private static DiscoveredFormModel Form(params FormFieldModel[] fields) => new()
    {
        Key = "rec", Name = "rec", Action = "/rec", Method = "post", HasFormElement = true,
        Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Css, Value = "form#rec" }, Fields = fields.ToList(),
        Buttons = new() { new FormButtonModel { Label = "Save", Type = "submit", Role = "submit", Visible = true,
            Locator = new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "button", Name = "Save" } } }
    };

    private static Dictionary<string, DesignedTest> Design(DiscoveredFormModel form, string url = "https://app.test/orders/new")
        => FormTestDesigner.Design(new FormDesignContext(Guid.NewGuid(), form, url, new Uri(url).AbsolutePath, "Record", false,
            Array.Empty<CorrelatedEndpoint>(), new TestingProfile())).Tests.GroupBy(t => t.Technique).ToDictionary(g => g.Key, g => g.First());

    private static JsonElement Asked(DesignedTest t) => JsonDocument.Parse(t.Steps.Last().Value!).RootElement;

    [Fact]
    public void A_box_is_saved_the_other_way_from_how_it_starts_and_read_back()
    {
        var unticked = Design(Form(Field("title", "text"), Field("newsletter", "checkbox", required: false)))["checkbox-read-back"];
        unticked.Steps.Last().Action.Should().Be(BrowserActionType.AssertSavedFieldState);
        unticked.Steps.Should().Contain(s => s.Action == BrowserActionType.Check);
        Asked(unticked).GetProperty("checked").GetBoolean().Should().BeTrue();
        Asked(unticked).GetProperty("field").GetString().Should().Be("newsletter");

        var ticked = Design(Form(Field("title", "text"), Field("newsletter", "checkbox", required: false) with { Checked = true }))["checkbox-read-back"];
        ticked.Steps.Should().Contain(s => s.Action == BrowserActionType.Uncheck);
        Asked(ticked).GetProperty("checked").GetBoolean().Should().BeFalse();

        // A required box can only be saved ticked, so it says nothing about what was kept.
        Design(Form(Field("title", "text"), Field("terms", "checkbox"))).Should().NotContainKey("checkbox-read-back");
    }

    [Fact]
    public void Only_a_value_a_person_is_found_by_is_sent_with_spaces()
    {
        var test = Design(Form(Field("email", "text")))["spaces-trimmed"];
        Asked(test).GetProperty("sent").GetString().Should().StartWith("  ").And.EndWith(" ");
        Asked(test).GetProperty("email").GetBoolean().Should().BeTrue();
        test.Steps.Should().Contain(s => s.Action == BrowserActionType.Fill && s.Value!.StartsWith("  "));
        // A browser trims an email field's value itself; a plain note is not looked up by.
        Design(Form(Field("email", "email"))).Should().NotContainKey("spaces-trimmed");
        Design(Form(Field("note", "text"))).Should().NotContainKey("spaces-trimmed");
        // Free text that mentions signing in is still free text, not the name a person signs in with.
        Design(Form(Field("login_help", "textarea"))).Should().NotContainKey("spaces-trimmed");
    }

    [Fact]
    public void The_message_after_saving_is_watched_from_the_save_press()
    {
        var test = Design(Form(Field("title", "text")))["save-message"];
        test.Category.Should().Be(TestCategory.Usability);
        test.Steps.Last().Action.Should().Be(BrowserActionType.AssertToastBehaves);
        test.Steps.Last().Target!.Name.Should().Be("Save");
        test.Steps.Should().NotContain(s => s.Action == BrowserActionType.Click);
    }

    [Fact]
    public void History_is_asked_of_an_edit_and_a_name_on_the_home_page_of_a_profile()
    {
        var edit = Form(Field("name", "text") with { DefaultValue = "Ada Lovelace" });
        var history = Design(edit)["history-recorded"];
        Asked(history).GetProperty("previous").GetString().Should().Be("Ada Lovelace");
        Asked(history).GetProperty("marker").GetString().Should().StartWith("QANXT-");
        Design(Form(Field("name", "text"))).Should().NotContainKey("history-recorded");

        Design(edit).Should().NotContainKey("name-shown-elsewhere");
        var shown = Design(edit, "https://app.test/account/profile")["name-shown-elsewhere"];
        shown.Steps.Last().Action.Should().Be(BrowserActionType.AssertNameShownElsewhere);
        shown.Steps.Last().Target!.Name.Should().Be("Save");
        Asked(shown).GetProperty("old").GetString().Should().Be("Ada Lovelace");
        Asked(shown).GetProperty("path").GetString().Should().Be("/");
        Design(Form(Field("username", "text") with { DefaultValue = "ada" }), "https://app.test/account/profile").Should().NotContainKey("name-shown-elsewhere");
    }

    [Fact]
    public void A_file_is_read_back_by_name_and_a_photo_field_gets_a_sideways_photo()
    {
        var doc = Design(Form(Field("title", "text"), Field("attachment", "file") with { Constraints = new() { ["accept"] = ".pdf" } }));
        var read = doc["upload-read-back"];
        Asked(read).GetProperty("name").GetString().Should().Be("Ünïcode report 2026 (1).pdf");
        Asked(read).GetProperty("fixture").GetString().Should().StartWith("fixture:pdf:300:name=");
        read.Steps.Should().Contain(s => s.Action == BrowserActionType.Upload && s.Value == Asked(read).GetProperty("fixture").GetString());
        var longName = Asked(doc["upload-long-name"]).GetProperty("name").GetString()!;
        longName.Should().HaveLength(200).And.EndWith(".pdf");
        Asked(doc["upload-long-name"]).GetProperty("fixture").GetString().Should().EndWith(Uri.EscapeDataString(longName));
        var retry = doc["upload-retry"];
        retry.Category.Should().Be(TestCategory.Recovery);
        retry.Steps.Last().Action.Should().Be(BrowserActionType.AssertUploadRetryWorks);
        retry.Steps.Last().Target!.Value.Should().Be("form#rec");
        Asked(retry).GetProperty("fixture").GetString().Should().Be("fixture:pdf:2000");
        Asked(retry).GetProperty("submit").GetProperty("name").GetString().Should().Be("Save");
        retry.Steps.Should().Contain(s => s.Action == BrowserActionType.Upload && s.Value == "fixture:pdf:2000");
        doc.Should().NotContainKey("photo-upright");

        var photo = Design(Form(Field("title", "text"), Field("photo", "file") with { Constraints = new() { ["accept"] = "image/jpeg" } }))["photo-upright"];
        photo.Steps.Should().Contain(s => s.Action == BrowserActionType.Upload && s.Value == "fixture:jpg:0:sideways");
        photo.Steps.Last().Action.Should().Be(BrowserActionType.AssertPhotoShownUpright);
        Design(Form(Field("title", "text"), Field("avatar", "file"))).Should().ContainKey("photo-upright");
        Design(Form(Field("title", "text"), Field("contract", "file"))).Should().NotContainKey("photo-upright");
    }
}

/// <summary>FUN-037, FUN-035: duplicate and delete-then-restore are asked of a record's own page when it offers them.</summary>
public class RecordActionsDesignTests
{
    private static DesignElement El(ElementKind kind, string name)
        => new(Guid.NewGuid(), kind, name, true, new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "button", Name = name });

    private static Dictionary<string, DesignedTest> Page(PageKind kind, params DesignElement[] elements)
    {
        var page = new DesignPage(Guid.NewGuid(), "https://app.test/orders/7", "/orders/{id}", "Order 7", kind, true, 200, elements);
        return PageTestDesigner.Design(new PageDesignContext(page, Array.Empty<NavigationHop>(), true, new HashSet<string>(), new TestingProfile()))
            .Tests.ToDictionary(t => t.Technique);
    }

    [Fact]
    public void A_record_page_offering_duplicate_and_delete_gets_both_checks()
    {
        var tests = Page(PageKind.Detail, El(ElementKind.Button, "Duplicate order"), El(ElementKind.Link, "Delete"));
        tests["duplicate-record"].Steps.Last().Action.Should().Be(BrowserActionType.AssertDuplicateMakesCopy);
        tests["delete-restore"].Steps.Last().Action.Should().Be(BrowserActionType.AssertDeleteRestores);
        Page(PageKind.Detail, El(ElementKind.Button, "Move to trash")).Should().ContainKey("delete-restore");
        Page(PageKind.Detail, El(ElementKind.Button, "Make a copy")).Should().ContainKey("duplicate-record");
    }

    [Fact]
    public void Neither_is_asked_without_its_control_on_another_kind_of_page_or_of_a_control_that_only_mentions_the_word()
    {
        Page(PageKind.Detail, El(ElementKind.Button, "Edit")).Keys.Should().NotContain(new[] { "duplicate-record", "delete-restore" });
        Page(PageKind.List, El(ElementKind.Button, "Duplicate"), El(ElementKind.Button, "Delete")).Keys.Should().NotContain(new[] { "duplicate-record", "delete-restore" });
        Page(PageKind.Detail, El(ElementKind.Button, "Copyright notice"), El(ElementKind.Button, "Undelete")).Keys.Should().NotContain(new[] { "duplicate-record", "delete-restore" });
        Page(PageKind.Detail, El(ElementKind.TextInput, "Delete")).Keys.Should().NotContain("delete-restore");
    }
}
