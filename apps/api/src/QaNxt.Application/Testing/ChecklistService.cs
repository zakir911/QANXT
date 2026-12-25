using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Testing;

namespace QaNxt.Application.Testing;

public sealed record ChecklistTemplateView(string Id, string Label, string EntryPrompt, string EntryExample, int ItemsPerEntry);

public sealed record CreateChecklistRequest(Guid ProjectId, Guid? ApplicationId, string Template, string Name, IReadOnlyList<string> Entries);

public sealed record ChecklistItemView(Guid TaskId, string Title, HumanTaskStatus Status, string? Comments);

/// <summary>One checklist and how far it got. <paramref name="PassShare"/> is passed over passed
/// and failed: blocked and not-applicable items are not a verdict, and pending ones are not yet.
/// Null until at least one item has passed or failed.</summary>
public sealed record ChecklistView(
    string Id, string Template, string TemplateLabel, string Name, DateTimeOffset CreatedAt,
    int Total, int Passed, int Failed, int Blocked, int NotApplicable, int Pending, double? PassShare,
    IReadOnlyList<ChecklistItemView> Items, string Summary);

public interface IChecklistService
{
    IReadOnlyList<ChecklistTemplateView> Templates();
    Task<Result<ChecklistView>> CreateAsync(CreateChecklistRequest request, CancellationToken ct = default);
    Task<Result<IReadOnlyList<ChecklistView>>> ListAsync(Guid projectId, CancellationToken ct = default);
    /// <summary>EXP-007: charters suggested from an application's least-covered and most-changed forms.</summary>
    Task<Result<IReadOnlyList<CharterSuggestion>>> ChartersAsync(Guid applicationId, CancellationToken ct = default);
}

/// <summary>USA-012, UAT-004 and UAT-006: guided checks a person makes, from a template, with a
/// pass share.
///
/// Some things only a person can judge: whether someone new to the application finishes a task
/// without help, whether a letter's wording is the approved wording, whether a business scenario
/// plays out the way the business expects. The tool does not pretend to answer those. It writes
/// the check down precisely, one verification task per item, with steps and an expected result,
/// and counts the verdicts. Each item is an ordinary human verification task, so the verdict,
/// comment and evidence rules are the ones every other person check follows: a failure must say
/// what was wrong.</summary>
public sealed class ChecklistService : IChecklistService
{
    public const string Origin = "checklist";
    private const int MaxEntries = 50;

    private sealed record Item(string Title, TestCategory Category, string Reason, string Steps, string Expected);
    private sealed record Template(string Id, string Label, string EntryPrompt, string EntryExample, Func<string, IReadOnlyList<Item>> Expand);

    private static readonly Template[] All =
    {
        new("first-time-user", "First-time user tasks",
            "One main task per line, as you would say it to someone new, e.g. \"Pay a bill to a new payee\".",
            "Pay a bill to a new payee",
            task => new[]
            {
                new Item($"First-time user: {task}", TestCategory.Usability,
                    "Whether someone new to the application can finish a main task unaided is a question only a person can answer.",
                    "1. Find someone who has not used this application.\n"
                    + $"2. Give them only the goal: \"{task}\". Do not show them where to start, and do not answer questions about the screen.\n"
                    + "3. Watch without helping. Note where they hesitate, what they misread, and how long it takes.\n"
                    + "4. Stop when they finish, ask for help, or give up.",
                    "They finish the task without help. Record it as failed if they needed help or gave up, and say at which step.")
            }),
        new("outgoing-document", "Documents that leave the business",
            "One document type per line, e.g. \"Invoice\", \"Arrears letter\", \"Monthly statement\".",
            "Monthly statement",
            document => new[]
            {
                Doc(document, "figures", "Every figure agrees with the screen it came from and with the others on the page: totals, tax, balances, carried-forward amounts."),
                Doc(document, "recipient", "The name, address and account details are the recipient's own, and nothing belonging to another customer appears."),
                Doc(document, "formats", "Dates, currency and numbers are written the way the recipient's country writes them."),
                Doc(document, "wording", "The wording is the approved template's wording, and any legal or regulatory text it must carry is present and current."),
                Doc(document, "leftovers", "There is no test data, internal note, record id, or placeholder (such as {{name}} or lorem ipsum)."),
                Doc(document, "approval", "It carries the sign-off the business requires: signatory, reference or template version.")
            }),
        new("business-scenario", "Business scenarios",
            "One scenario per line: its name, then its steps in business language after a colon, separated by semicolons. Data after a vertical bar.",
            "Month-end close: post the last invoices; run the close; check the ledger balances | Period: March, two invoices of 1,200.00",
            line =>
            {
                var (name, steps, data) = Scenario(line);
                return new[]
                {
                    new Item($"Business scenario: {name}", TestCategory.Workflow,
                        "A business scenario is judged by the people who own the process, in their own words.",
                        string.Join("\n", steps.Select((s, i) => $"{i + 1}. {s}")) + (data.Length > 0 ? $"\nData: {data}" : ""),
                        "Each step behaves the way the business expects. Record any step that did not, and what happened instead.")
                };
            }),
        // ACC-004, ACC-021, ACC-024, ACC-025: the WCAG checks a tool can point at but not decide.
        new("accessibility-judgement", "Accessibility checks a person decides",
            "One screen or flow per line, e.g. \"Checkout\". Mark an item not applicable where the screen has nothing it asks about.",
            "Checkout",
            screen => new[]
            {
                new Item($"{screen}: reading order (WCAG 1.3.2)", TestCategory.Accessibility,
                    "Whether the order content is read in makes sense depends on what the content means.",
                    $"1. Open {screen}.\n2. Read it with a screen reader from the top, or with styles turned off.\n3. Note anything read out of the order a person needs it: a label after its field, a price before its product, a sidebar in the middle of a sentence.",
                    "Read in code order, the content still makes sense."),
                new Item($"{screen}: dragging has a single-pointer alternative (WCAG 2.5.7)", TestCategory.Accessibility,
                    "Whether an alternative to dragging does the same job is a judgement about the task.",
                    $"1. On {screen}, find everything moved by dragging: sliders, reorderable lists, maps, upload areas, splitters.\n2. For each, do the same thing with single clicks or taps only (buttons, menus, a typed value).",
                    "Every drag has an alternative that needs no dragging."),
                new Item($"{screen}: nothing asked twice (WCAG 3.3.7)", TestCategory.Accessibility,
                    "Whether two questions ask for the same information depends on what they mean, not on their names.",
                    $"1. Go through {screen} from start to end, as one person.\n2. Note every piece of information given more than once in the same process (an address, an email, a reference).",
                    "Anything already given is filled in or offered for selection, unless entering it again is essential (a password confirmation, security)."),
                new Item($"{screen}: sign-in needs no memory test or puzzle (WCAG 3.3.8)", TestCategory.Accessibility,
                    "Whether a password manager fills a sign-in depends on the person's own tools.",
                    "1. Sign in with a password manager filling the fields.\n2. Sign in again by pasting the password and any one-time code.\n3. Note any step that asks the person to remember, transcribe or solve something (a puzzle, characters from an image, a code that cannot be pasted).",
                    "Pasting and a password manager both work, or another method needs no memory test.")
            }),
        // CMP-006: data minimisation.
        new("personal-data", "Personal data each form collects",
            "One form per line: its name, a colon, and the purpose the business gives for it, e.g. \"Registration: open an account\".",
            "Registration: open an account",
            line =>
            {
                var colon = line.IndexOf(':');
                var form = colon > 0 ? line[..colon].Trim() : line.Trim();
                var purpose = colon > 0 ? line[(colon + 1)..].Trim() : "";
                return new[]
                {
                    new Item($"{form}: only the personal data its purpose needs", TestCategory.Functional,
                        "Whether a field is necessary is decided against the purpose, which only the business can state.",
                        $"1. Open {form}.\n2. List every field asking for personal data, required or not.\n3. For each, ask whether {(purpose.Length > 0 ? $"\"{purpose}\"" : "the form's purpose")} can be done without it.\n4. Name in the comment every field that is not needed.",
                        "No field collects personal data the purpose does not need.")
                };
            }),
        // CMP-012: terms, privacy notice and company details.
        new("legal-content", "Legal content",
            "One legal text per line, e.g. \"Terms of service\", \"Privacy notice\", \"Company details\".",
            "Privacy notice",
            text => new[]
            {
                new Item($"{text}: shown where it must be", TestCategory.Functional,
                    "Where a legal text must appear is a legal requirement, not a property of the page.",
                    $"1. Find {text} from the home page, the sign-up form and the checkout, signed in and signed out.\n2. Open it and check it loads in full.",
                    $"{text} can be reached from every place it is required."),
                new Item($"{text}: the current approved version", TestCategory.Functional,
                    "Whether a text is the current approved one is known only to whoever approves it.",
                    $"1. Compare {text} with the version legal or compliance approved: date, version number, company name, registration number, address.\n2. Name the approved version in the comment.",
                    "The text, its date and the company details match the approved version."),
                new Item($"{text}: the accepted version is recorded", TestCategory.DataIntegrity,
                    "What the application stores when a person accepts a text is visible only in its records.",
                    $"1. Create an account, or place an order, accepting {text}.\n2. Look up what was recorded: which version, by whom, when.\n3. Mark not applicable for a text nobody accepts, such as company details.",
                    "The version accepted is stored with the account or order, with the time.")
            }),
        // LOC-006, LOC-007.
        new("language-review", "Language review",
            "One language per line, e.g. \"French (fr-FR)\". Give it to someone who speaks it natively.",
            "French (fr-FR)",
            language => new[]
            {
                new Item($"{language}: plurals", TestCategory.Usability,
                    "Plural forms differ by language and are judged by a speaker.",
                    $"1. In {language}, find counts shown in text: items in a basket, results, days left.\n2. See each with 0, 1, 2, 5 and 21 where you can.",
                    "Each count uses the right plural form for the language."),
                new Item($"{language}: gender and agreement", TestCategory.Usability,
                    "Agreement depends on the grammar of the language.",
                    $"1. In {language}, read messages that include a name, a role or an item (\"{{name}} was added\").\n2. Check adjectives, articles and verbs agree with what is inserted.",
                    "Inserted words agree in gender and number."),
                new Item($"{language}: word order in built sentences", TestCategory.Usability,
                    "Sentences put together from parts read naturally only if the translation controls the order.",
                    $"1. In {language}, read sentences that combine values: dates, amounts, names, places.\n2. Note any that keep English word order.",
                    "Every built sentence reads naturally."),
                new Item($"{language}: meaning in context, approved by a native speaker", TestCategory.Usability,
                    "Whether a translation means the right thing on the screen it is used on needs a native speaker.",
                    $"1. Walk the main screens in {language} with a native speaker.\n2. Note any label, button or message that is wrong for where it appears, too long for its space, or not translated.\n3. Put the reviewer's name in the comment.",
                    "The native speaker approves the text as it appears.")
            }),
        // UAT-010.
        new("own-device", "The user's own device, network and data",
            "One setup per line: device, browser and network, e.g. \"Pixel 7, Chrome, 4G\".",
            "Pixel 7, Chrome, 4G",
            setup => new[]
            {
                new Item($"Own device: {setup}", TestCategory.Compatibility,
                    "A person's own device, network and data differ from any test environment in ways nobody can list in advance.",
                    $"1. On {setup}, use your own account and realistic data of your own.\n2. Do the tasks you would do in a normal week.\n3. Note anything that stopped you, was slow enough to give up on, or looked broken.",
                    "No problem blocks a task.")
            }),
        // USA-013.
        new("usability-measure", "Task time, errors and satisfaction",
            "One task per line, then a vertical bar and its time limit, e.g. \"Pay a bill | 3m\". Make one checklist per participant and name it after them.",
            "Pay a bill | 3m",
            line =>
            {
                var bar = line.IndexOf('|');
                var task = bar > 0 ? line[..bar].Trim() : line.Trim();
                var limit = bar > 0 ? line[(bar + 1)..].Trim() : "";
                return new[]
                {
                    new Item($"Measured task: {task}", TestCategory.Usability,
                        "Time, errors and satisfaction are measured with a real participant.",
                        $"1. Give the participant the goal \"{task}\" without showing where to start.\n2. Time it from the first action to the end, and count errors (wrong turns, wrong entries, undo).\n"
                        + "3. Afterwards ask the ten System Usability Scale statements, each answered 1 (strongly disagree) to 5 (strongly agree):\n"
                        + string.Join("\n", SusStatements.Select((x, i) => $"   {i + 1}. {x}"))
                        + "\n4. In the comment write the time, the errors and the answers, e.g. \"time 2m40s, errors 1, SUS 4 2 5 1 4 2 5 1 4 2\".",
                        limit.Length > 0 ? $"Finished within {limit}." : "Finished without help.")
                };
            }),
        // USA-014 (first-click; a card sort is not offered).
        new("findability", "Finding things on the first try",
            "One thing to find per line, as a person would ask for it, e.g. \"Change my delivery address\".",
            "Change my delivery address",
            target => new[]
            {
                new Item($"First click: {target}", TestCategory.Usability,
                    "Whether menu names and grouping make sense is shown by what people click, not by the labels.",
                    $"1. Start the participant on the home screen.\n2. Ask: \"Where would you go to {target.ToLowerInvariant()}?\"\n3. Write down their first click, and where they ended up.",
                    "The first click is on the way to the right place.")
            }),
        // USA-015, USA-016.
        new("content-review", "Text, help and onboarding",
            "One screen per line, e.g. \"Dashboard\".",
            "Dashboard",
            screen => new[]
            {
                new Item($"{screen}: tone and clarity, approved by the content owner", TestCategory.Usability,
                    "Whether text has the right tone is decided by whoever owns the content.",
                    $"1. Read every heading, label, button, message and error on {screen} with the content owner.\n2. Note anything unclear, inconsistent in terms, or off in tone.\n3. Put the content owner's name in the comment.",
                    "The content owner approves the text."),
                new Item($"{screen}: help, tooltips and onboarding are useful and current", TestCategory.Usability,
                    "Whether help is useful and still true needs someone who knows the current behaviour.",
                    $"1. On {screen}, open every help link, tooltip and onboarding step.\n2. Check each describes what the screen does now, and helps with the step it is next to.",
                    "Every piece of help is current and useful.")
            }),
        // USA-017: Nielsen's ten heuristics, each rated.
        new("heuristic-review", "Expert review against the ten usability heuristics",
            "One screen or flow per line. Write \"severity 0\" to \"severity 4\" in each comment (0 none, 4 must fix before release).",
            "Checkout",
            screen => Heuristics.Select(h => new Item($"{screen}: {h.Name}", TestCategory.Usability,
                "An expert review is a reviewer's judgement against a named principle.",
                $"1. Review {screen} against: {h.Name}. {h.Means}\n2. Note each problem, and rate the worst as \"severity 0\" (not a problem) to \"severity 4\" (must fix before release).",
                $"No problem with {h.Name.ToLowerInvariant()} rated 3 or 4.")).ToArray()),
        // FUN-069 (the person's part).
        new("print", "Print and print preview",
            "One screen per line that people print, e.g. \"Invoice\".",
            "Invoice",
            screen => new[]
            {
                new Item($"{screen}: prints complete and clean", TestCategory.Visual,
                    "Whether a printout is complete and readable is judged on the page itself.",
                    $"1. Open {screen} with realistic data, including a long record.\n2. Open print preview, then print or save it as PDF.\n3. Check every page.",
                    "All content is there, menus and buttons are hidden, and nothing is cut off at the edges or between pages.")
            }),
        // UAT-009.
        new("feedback", "Feedback from internal and real users",
            "One piece of feedback per line: the page, a vertical bar, the build, a vertical bar, what happened, e.g. \"/checkout | 2.4.1 | The total jumped after I chose delivery\".",
            "/checkout | 2.4.1 | The total jumped after I chose delivery",
            line =>
            {
                var (page, build, said) = Feedback(line);
                return new[]
                {
                    new Item($"Feedback on {page} ({build}): {Clip(said, 120)}", TestCategory.Exploratory,
                        "Feedback is triaged by a person who can reproduce it.",
                        $"Page: {page}\nBuild: {build}\nReported: {said}\n1. Try to reproduce it on that build.\n2. Mark it failed if it is a problem, with what you saw; passed if the application is behaving as intended; blocked if it cannot be reproduced.",
                        "Triaged against the page and build it was reported on.")
                };
            }),
        // EXP-009.
        new("trouble-spots", "Trouble spots for each kind of page",
            "One kind of page per line: form, list, wizard, detail, search, sign-in, upload, payment, dashboard. Any other kind gets the general prompts.",
            "form",
            kind => TroubleSpotsFor(kind).Select(t => new Item($"{kind}: {t.Move}", TestCategory.Exploratory,
                "Trouble spots are prompts for a person exploring, not checks with one right answer.",
                $"On a {kind}: {t.Try}", "Nothing breaks, nothing is lost, and nothing is done twice.")).ToArray()),
        // SEC-095, REC-013: an alert fires and reaches the right person in the agreed time. Whether
        // anyone was told is only visible to the person on the receiving end.
        new("alerting", "Alerts reach the right person in time",
            "One alert per line: what should raise it, a vertical bar, who should be told, a vertical bar, the agreed time, e.g. \"Repeated failed sign-ins | security on-call | 15m\".",
            "Repeated failed sign-ins | security on-call | 15m",
            line =>
            {
                var parts = line.Split('|').Select(x => x.Trim()).ToArray();
                var cause = parts[0]; var who = parts.Length > 1 && parts[1].Length > 0 ? parts[1] : "the person on call"; var within = parts.Length > 2 && Duration(parts[2]) is not null ? parts[2] : "15m";
                return new[]
                {
                    new Item($"Alert: {cause} reaches {who} (within {within})", TestCategory.Reliability,
                        "Whether an alert reached a person is seen by that person, not by the application.",
                        $"1. Note the time, then cause it: {cause}. A security scan's attack probes cause most security alerts; a stopped service or a failing run causes most others.\n2. Ask {who} when the alert arrived and what it said.\n3. Write \"alerted after 6m\" in the comment (or \"not alerted\"), and mark it passed only if it arrived within {within} and said what happened.",
                        $"{who} is told within {within}, and the alert says what happened.")
                };
            }),
        // EXP-008 (and the charters EXP-007 suggests).
        new("exploratory-session", "Person-led exploratory sessions",
            "One charter per line: area, a vertical bar, the risk to look for, a vertical bar, the time limit, e.g. \"Checkout | totals wrong after changing delivery | 45m\".",
            "Checkout | totals wrong after changing delivery | 45m",
            line =>
            {
                var parts = line.Split('|').Select(x => x.Trim()).ToArray();
                var area = parts[0]; var risk = parts.Length > 1 ? parts[1] : "anything that looks wrong"; var limit = parts.Length > 2 ? parts[2] : "60m";
                return new[]
                {
                    new Item($"Session: {area} ({limit})", TestCategory.Exploratory,
                        "An exploratory session is a person following their own judgement inside a charter.",
                        $"Charter: explore {area} looking for {risk}, for {limit}.\nWrite each step you take as a numbered line in the comment (\"1. Open the basket\"), with what you saw.\nAttach a screenshot of anything wrong.\nWhen finished, mark it failed if you found a problem.",
                        "The session ran for its time limit and its steps and notes are recorded.")
                };
            })
    };

    private static readonly string[] SusStatements =
    {
        "I think that I would like to use this system frequently.",
        "I found the system unnecessarily complex.",
        "I thought the system was easy to use.",
        "I think that I would need the support of a technical person to be able to use this system.",
        "I found the various functions in this system were well integrated.",
        "I thought there was too much inconsistency in this system.",
        "I would imagine that most people would learn to use this system very quickly.",
        "I found the system very cumbersome to use.",
        "I felt very confident using the system.",
        "I needed to learn a lot of things before I could get going with this system."
    };

    private static readonly (string Name, string Means)[] Heuristics =
    {
        ("Visibility of system status", "The screen always says what is happening, in good time."),
        ("Match between system and the real world", "Words, order and conventions are the user's, not the system's."),
        ("User control and freedom", "A clear way out of an unwanted state: cancel, undo, back."),
        ("Consistency and standards", "The same thing is called and done the same way everywhere, and platform conventions are followed."),
        ("Error prevention", "Error-prone conditions are removed or confirmed before they happen."),
        ("Recognition rather than recall", "Options and information are visible when needed, not remembered."),
        ("Flexibility and efficiency of use", "Shortcuts for experienced users that do not get in a beginner's way."),
        ("Aesthetic and minimalist design", "Nothing irrelevant competes with what matters."),
        ("Help users recognize, diagnose, and recover from errors", "Errors say in plain words what went wrong and what to do."),
        ("Help and documentation", "Help is easy to find, focused on the task, and short.")
    };

    private static readonly Dictionary<string, (string Move, string Try)[]> TroubleSpots = new(StringComparer.OrdinalIgnoreCase)
    {
        ["form"] = new[] { ("interrupt", "fill half of it, leave for another page or let the session expire, then come back."), ("repeat", "press submit twice quickly, and submit again after Back."), ("reverse", "submit, then go Back and change one answer and submit again."), ("overload", "paste a very long text into every field, and use characters from other alphabets and emoji.") },
        ["list"] = new[] { ("interrupt", "start a search or filter and change page before it answers."), ("repeat", "apply the same filter twice and sort the same column twice."), ("reverse", "open a row, change it, go Back: does the list show the change, and keep its page and filter?"), ("overload", "make the list very long, or empty, and use the last page.") },
        ["wizard"] = new[] { ("interrupt", "close the browser at step two and reopen it."), ("repeat", "open the same step in two tabs and finish both."), ("reverse", "go back from the last step to the first, change something, and go forward again."), ("overload", "choose the largest quantity and every option on every step.") },
        ["detail"] = new[] { ("interrupt", "edit the record in two tabs and save both."), ("repeat", "save without changing anything, twice."), ("reverse", "delete it and use Back to see it again; try to act on it."), ("overload", "a record with very long names, many attachments, or many related items.") },
        ["search"] = new[] { ("interrupt", "type, and press Enter before suggestions arrive."), ("repeat", "search the same words twice, and with spaces around them."), ("reverse", "clear the search: does everything come back?"), ("overload", "very long terms, quotes, wildcards, other alphabets, and a term with no results.") },
        ["sign-in"] = new[] { ("interrupt", "sign in on another device and carry on here."), ("repeat", "sign in twice in two tabs; sign out of one."), ("reverse", "sign out and press Back."), ("overload", "a very long password, a password with spaces at the ends, a pasted one.") },
        ["upload"] = new[] { ("interrupt", "drop the network half way through an upload."), ("repeat", "upload the same file twice."), ("reverse", "remove a file after uploading it, and before the form is saved."), ("overload", "the largest allowed file, one just over it, and many files at once.") },
        ["payment"] = new[] { ("interrupt", "close the payment page half way, and come back."), ("repeat", "press pay twice, and refresh the confirmation page."), ("reverse", "go back from the confirmation and change the amount."), ("overload", "the largest amount allowed, many items, and a discount on every one.") },
        ["dashboard"] = new[] { ("interrupt", "leave it open for an hour, then use it."), ("repeat", "refresh several times quickly."), ("reverse", "change a filter or date range and change it back: are the figures the same?"), ("overload", "an account with years of data, and one with none.") }
    };

    private static readonly (string Move, string Try)[] GeneralTroubleSpots =
    {
        ("interrupt", "leave half way: change page, lose the network, let the session expire, then come back."),
        ("repeat", "do the same thing twice quickly, and again after Back."),
        ("reverse", "undo what you did with Back, cancel or delete, then look at what is left."),
        ("overload", "the most data, the longest text, and the emptiest case you can make.")
    };

    public static IReadOnlyList<(string Move, string Try)> TroubleSpotsFor(string kind)
        => TroubleSpots.TryGetValue(kind.Trim(), out var spots) ? spots : GeneralTroubleSpots;

    /// <summary>A feedback line: "page | build | what happened". Missing parts are named as missing.</summary>
    public static (string Page, string Build, string Said) Feedback(string line)
    {
        var parts = line.Split('|', 3).Select(x => x.Trim()).ToArray();
        return parts.Length == 3 ? (parts[0], parts[1], parts[2]) : ("", "", line.Trim());
    }

    /// <summary>EXP-008: a recorded session as a manual test, in the JSON the manual-test import
    /// reads, so importing it makes the test (automated where its lines follow the step grammar,
    /// a person's check otherwise). The steps are the numbered lines of the session's comment;
    /// "Expected:" lines are what the test will hold the application to. A session with no
    /// numbered line has nothing to repeat and is refused.</summary>
    public static Result<string> SessionAsManualTest(string title, string charter, string? comments)
    {
        var lines = (comments ?? string.Empty).Split('\n').Select(l => l.Trim()).ToList();
        var steps = lines.Where(l => System.Text.RegularExpressions.Regex.IsMatch(l, @"^\d+[.)]\s+\S")).ToList();
        if (steps.Count == 0) return Error.Validation("The session's comment has no numbered steps (\"1. Open the basket\"), so there is nothing to turn into a test.");
        var expected = lines.Where(l => l.StartsWith("Expected:", StringComparison.OrdinalIgnoreCase)).Select(l => l["Expected:".Length..].Trim()).Where(l => l.Length > 0).ToList();
        var test = new { title = title.StartsWith("Session: ", StringComparison.Ordinal) ? title["Session: ".Length..] : title, preconditions = charter,
            steps = string.Join("\n", steps), expected = string.Join("\n", expected) };
        return Result<string>.Success(System.Text.Json.JsonSerializer.Serialize(new { tests = new[] { test } }, new System.Text.Json.JsonSerializerOptions { WriteIndented = true }));
    }

    /// <summary>USA-013: the System Usability Scale score from ten answers of 1 to 5, read from
    /// "SUS 4 2 5 1 4 2 5 1 4 2" in a comment. Odd statements are positive (answer − 1), even
    /// ones negative (5 − answer); the sum times 2.5 gives 0 to 100. Null when the comment does
    /// not carry exactly ten answers in range.</summary>
    public static double? SusScore(string? comment)
    {
        if (comment is null) return null;
        var m = System.Text.RegularExpressions.Regex.Match(comment, @"\bSUS\b[:\s]*((?:\d+[\s,]+)*\d+)", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        if (!m.Success) return null;
        var answers = m.Groups[1].Value.Split(new[] { ' ', ',', '\t' }, StringSplitOptions.RemoveEmptyEntries).Select(int.Parse).ToList();
        if (answers.Count != 10 || answers.Any(a => a is < 1 or > 5)) return null;
        return answers.Select((a, i) => i % 2 == 0 ? a - 1 : 5 - a).Sum() * 2.5;
    }

    /// <summary>"15m", "90s", "2h" as a time; null for anything else.</summary>
    public static TimeSpan? Duration(string? text)
    {
        var m = System.Text.RegularExpressions.Regex.Match(text ?? "", @"^\s*(\d+)\s*(s|m|h)\s*$", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        if (!m.Success) return null;
        var n = int.Parse(m.Groups[1].Value, System.Globalization.CultureInfo.InvariantCulture);
        return char.ToLowerInvariant(m.Groups[2].Value[0]) switch { 's' => TimeSpan.FromSeconds(n), 'm' => TimeSpan.FromMinutes(n), _ => TimeSpan.FromHours(n) };
    }

    /// <summary>SEC-095, REC-013: "alerted after 6m" read from a comment; TimeSpan.MaxValue for
    /// "not alerted"; null when the comment says neither.</summary>
    public static TimeSpan? AlertDelay(string? comment)
    {
        if (comment is null) return null;
        if (System.Text.RegularExpressions.Regex.IsMatch(comment, @"\bnot alerted\b", System.Text.RegularExpressions.RegexOptions.IgnoreCase)) return TimeSpan.MaxValue;
        var m = System.Text.RegularExpressions.Regex.Match(comment, @"\balerted after\s*(\d+\s*(?:s|m|h))\b", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        return m.Success ? Duration(m.Groups[1].Value) : null;
    }

    /// <summary>USA-017: "severity N", 0 to 4, read from a comment.</summary>
    public static int? Severity(string? comment)
    {
        if (comment is null) return null;
        var m = System.Text.RegularExpressions.Regex.Match(comment, @"\bseverity\s*[:=]?\s*([0-4])\b", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        return m.Success ? m.Groups[1].Value[0] - '0' : null;
    }

    private static Item Doc(string document, string aspect, string expected) => new(
        $"{document}: {aspect}", TestCategory.Functional,
        "Whether a document is fit to send is decided by a person who knows what it must say.",
        $"1. Produce a {document} from the application for a realistic record.\n2. Open it as the recipient would receive it.\n3. Check: {expected}",
        expected);

    private readonly IQaNxtDbContext _db;
    private readonly IClock _clock;

    public ChecklistService(IQaNxtDbContext db, IClock clock)
    {
        _db = db;
        _clock = clock;
    }

    /// <summary>The titles a template makes from one entry, for tests and previews.</summary>
    public static IReadOnlyList<string> ItemTitles(string template, string entry)
        => All.Single(t => t.Id == template).Expand(entry).Select(i => i.Title).ToList();

    public IReadOnlyList<ChecklistTemplateView> Templates()
        => All.Select(t => new ChecklistTemplateView(t.Id, t.Label, t.EntryPrompt, t.EntryExample, t.Expand(t.EntryExample).Count)).ToList();

    public async Task<Result<ChecklistView>> CreateAsync(CreateChecklistRequest request, CancellationToken ct = default)
    {
        var template = All.FirstOrDefault(t => t.Id == request.Template);
        if (template is null) return Error.Validation($"There is no checklist template \"{request.Template}\". The templates are: {string.Join(", ", All.Select(t => t.Id))}.");
        var entries = (request.Entries ?? Array.Empty<string>()).Select(e => e?.Trim() ?? "").Where(e => e.Length > 0).Distinct().ToList();
        if (entries.Count == 0) return Error.Validation($"A checklist needs at least one entry. {template.EntryPrompt}");
        if (entries.Count > MaxEntries) return Error.Validation($"A checklist is limited to {MaxEntries} entries.");
        if (template.Id == "feedback")
        {
            var partial = entries.FirstOrDefault(e => Feedback(e).Page.Length == 0 || Feedback(e).Build.Length == 0 || Feedback(e).Said.Length == 0);
            if (partial is not null) return Error.Validation($"\"{partial}\" needs the page, the build and what happened, separated by vertical bars, so it can be traced to where it was seen.");
        }
        if (template.Id == "business-scenario")
        {
            var stepless = entries.FirstOrDefault(e => Scenario(e).Steps.Count == 0);
            if (stepless is not null) return Error.Validation($"\"{stepless}\" has no steps. Write the steps after a colon, separated by semicolons.");
        }
        if (!await _db.Projects.AnyAsync(p => p.Id == request.ProjectId, ct)) return Error.NotFound("The project");

        var name = string.IsNullOrWhiteSpace(request.Name) ? template.Label : request.Name.Trim().Replace("|", "/");
        if (name.Length > 200) name = name[..200];
        var batch = Guid.NewGuid().ToString("N");
        var index = 0;
        foreach (var entry in entries)
            foreach (var item in template.Expand(entry))
                _db.HumanVerificationTasks.Add(new HumanVerificationTask
                {
                    ProjectId = request.ProjectId, ApplicationId = request.ApplicationId,
                    Title = Clip(item.Title, 300), Category = item.Category, Reason = Clip(item.Reason, 2000),
                    Steps = Clip(item.Steps, 4000), ExpectedResult = Clip(item.Expected, 2000),
                    Origin = Origin, GenerationKey = Key(template.Id, batch, index++, name), CreatedAt = _clock.UtcNow
                });
        await _db.SaveChangesAsync(ct);
        var made = await ListAsync(request.ProjectId, ct);
        return Result<ChecklistView>.Success(made.Value!.First(c => c.Id == batch));
    }

    public async Task<Result<IReadOnlyList<CharterSuggestion>>> ChartersAsync(Guid applicationId, CancellationToken ct = default)
    {
        if (!await _db.Applications.AnyAsync(a => a.Id == applicationId, ct)) return Error.NotFound("The application");
        var forms = await _db.ApplicationForms.Where(f => f.ApplicationId == applicationId && f.IsPresent)
            .Select(f => new { f.Id, f.Name, f.Route, f.CreatedAt }).ToListAsync(ct);
        var tests = await _db.TestCases.Where(t => t.ApplicationId == applicationId && t.Lifecycle == TestCaseLifecycle.Active && t.ApplicationFormId != null)
            .GroupBy(t => t.ApplicationFormId!.Value)
            .Select(g => new { Form = g.Key, Count = g.Count(), Failing = g.Count(t => t.LastStatus == ExecutionStatus.Failed), Healed = g.Count(t => t.HealCount > 0) })
            .ToDictionaryAsync(x => x.Form, ct);
        var gaps = await _db.CoverageGaps.Where(g => g.ApplicationId == applicationId && g.ApplicationFormId != null
                && (g.Status == CoverageGapStatus.NotCovered || g.Status == CoverageGapStatus.PartiallyCovered))
            .GroupBy(g => g.ApplicationFormId!.Value).Select(g => new { Form = g.Key, Count = g.Count() }).ToDictionaryAsync(x => x.Form, x => x.Count, ct);
        var areas = forms.Select(f =>
        {
            tests.TryGetValue(f.Id, out var t);
            return new CharterArea(f.Name, f.Route, f.CreatedAt, t?.Count ?? 0, gaps.GetValueOrDefault(f.Id), t?.Failing ?? 0, t?.Healed ?? 0);
        });
        return Result<IReadOnlyList<CharterSuggestion>>.Success(CharterSuggestions.Suggest(areas, _clock.UtcNow));
    }

    public async Task<Result<IReadOnlyList<ChecklistView>>> ListAsync(Guid projectId, CancellationToken ct = default)
    {
        if (!await _db.Projects.AnyAsync(p => p.Id == projectId, ct)) return Error.NotFound("The project");
        var tasks = await _db.HumanVerificationTasks.Where(t => t.ProjectId == projectId && t.Origin == Origin && t.GenerationKey != null)
            .Select(t => new { t.Id, t.Title, t.Status, t.Comments, t.GenerationKey, t.CreatedAt }).ToListAsync(ct);
        var views = tasks
            .Select(t => (Task: t, Key: Parse(t.GenerationKey!)))
            .Where(x => x.Key is not null)
            .GroupBy(x => x.Key!.Value.Batch)
            .Select(g =>
            {
                var first = g.First().Key!.Value;
                var items = g.OrderBy(x => x.Key!.Value.Index).Select(x => new ChecklistItemView(x.Task.Id, x.Task.Title, x.Task.Status, x.Task.Comments)).ToList();
                return View(g.Key, first.Template, first.Name, g.Min(x => x.Task.CreatedAt), items);
            })
            .OrderByDescending(v => v.CreatedAt).ToList();
        return Result<IReadOnlyList<ChecklistView>>.Success(views);
    }

    public static ChecklistView View(string batch, string template, string name, DateTimeOffset createdAt, IReadOnlyList<ChecklistItemView> items)
    {
        int Count(HumanTaskStatus s) => items.Count(i => i.Status == s);
        int passed = Count(HumanTaskStatus.Passed), failed = Count(HumanTaskStatus.Failed), blocked = Count(HumanTaskStatus.Blocked),
            notApplicable = Count(HumanTaskStatus.NotApplicable), pending = Count(HumanTaskStatus.Pending);
        double? share = passed + failed == 0 ? null : (double)passed / (passed + failed);
        var label = All.FirstOrDefault(t => t.Id == template)?.Label ?? template;
        var summary = share is null
            ? $"No item has a verdict yet; {pending} of {items.Count} waiting."
            : $"{passed} of {passed + failed} decided items passed ({Math.Round(share.Value * 100, MidpointRounding.AwayFromZero).ToString(System.Globalization.CultureInfo.InvariantCulture)}%)"
              + (pending > 0 ? $"; {pending} still waiting" : "")
              + (blocked > 0 ? $"; {blocked} blocked" : "")
              + (notApplicable > 0 ? $"; {notApplicable} not applicable" : "") + ".";
        var inv = System.Globalization.CultureInfo.InvariantCulture;
        if (template == "usability-measure")
        {
            var scores = items.Select(i => SusScore(i.Comments)).OfType<double>().ToList();
            if (scores.Count > 0)
                summary += $" Mean SUS {scores.Average().ToString("0.#", inv)} from {scores.Count} answer set{(scores.Count == 1 ? "" : "s")}; {scores.Count(x => x >= 68)} at or above 68, the published average.";
        }
        if (template == "heuristic-review")
        {
            var rated = items.Select(i => Severity(i.Comments)).OfType<int>().Where(x => x > 0).GroupBy(x => x).OrderByDescending(g => g.Key).ToList();
            if (rated.Count > 0)
                summary += " Problems by severity: " + string.Join(", ", rated.Select(g => $"{g.Count()} at {g.Key}")) + ".";
        }
        if (template == "alerting")
        {
            var timed = items.Select(i => (Delay: AlertDelay(i.Comments), Within: Duration(System.Text.RegularExpressions.Regex.Match(i.Title, @"\(within ([^)]+)\)$").Groups[1].Value)))
                .Where(x => x.Delay is not null && x.Within is not null).ToList();
            if (timed.Count > 0)
                summary += $" {timed.Count(x => x.Delay <= x.Within)} of {timed.Count} timed alert{(timed.Count == 1 ? "" : "s")} arrived within the agreed time"
                           + (timed.Count(x => x.Delay == TimeSpan.MaxValue) is var never and > 0 ? $"; {never} never arrived" : "") + ".";
        }
        return new ChecklistView(batch, template, label, name, createdAt, items.Count, passed, failed, blocked, notApplicable, pending, share, items, summary);
    }

    /// <summary>A business scenario line: "name: step; step | data". Without a colon the whole
    /// line is the name and there are no steps.</summary>
    public static (string Name, IReadOnlyList<string> Steps, string Data) Scenario(string line)
    {
        var bar = line.IndexOf('|');
        var data = bar >= 0 ? line[(bar + 1)..].Trim() : "";
        var head = bar >= 0 ? line[..bar] : line;
        var colon = head.IndexOf(':');
        if (colon < 0) return (head.Trim(), Array.Empty<string>(), data);
        var steps = head[(colon + 1)..].Split(';').Select(s => s.Trim()).Where(s => s.Length > 0).ToList();
        return (head[..colon].Trim(), steps, data);
    }

    public static string Key(string template, string batch, int index, string name) => $"checklist|{template}|{batch}|{index:D4}|{name}";

    public static (string Template, string Batch, int Index, string Name)? Parse(string key)
    {
        var parts = key.Split('|', 5);
        if (parts.Length != 5 || parts[0] != "checklist" || !int.TryParse(parts[3], out var index)) return null;
        return (parts[1], parts[2], index, parts[4]);
    }

    private static string Clip(string value, int max) => value.Length > max ? value[..max] : value;
}
