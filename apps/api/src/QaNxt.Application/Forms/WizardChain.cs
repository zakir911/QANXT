namespace QaNxt.Application.Forms;

/// <summary>One step of a wizard whose steps are separate addresses.</summary>
public sealed record WizardStep(Guid FormId, string PageUrl, string FormName, DiscoveredFormModel Form);

/// <summary>Why a form that looks like a wizard step was not given a chain.</summary>
public sealed record WizardChainRefusal(Guid FormId, string Reason);

public sealed record WizardChains(
    IReadOnlyDictionary<Guid, IReadOnlyList<WizardStep>> StepsLeadingTo,
    IReadOnlyList<WizardChainRefusal> Refusals,
    /// <summary>The steps to complete before arriving at a page, keyed by
    /// <see cref="WizardChain.VisitKey"/>: for a page whose form is a chained step, that form's
    /// chain; for a page with no form that a step was observed leading to — a review screen with
    /// only a submit, a "your application was received" page — the chain to that step and the
    /// step itself. What lets a page-level test (opens, accessibility, layout) arrive at a page
    /// that its own address would redirect away from.</summary>
    IReadOnlyDictionary<string, IReadOnlyList<WizardStep>>? StepsLeadingToPage = null);

/// <summary>
/// Joins the steps of a wizard spread across addresses, from what discovery observed.
///
/// There are two shapes of wizard and the engine used to handle one of them. A wizard held
/// in a single form with its fields in groups is driven by pressing Next inside that form,
/// and <c>DiscoveredFormModel.IsMultiStep</c> describes it. The other shape — the one banks
/// build payment flows out of — is one page per step: <c>?step=1</c>, <c>?step=2</c>,
/// <c>?step=3</c>, each with its own form, Back as a link rather than a button, and the
/// part-finished state held on the server. Every page of it is reachable only by completing
/// the page before it.
///
/// Nothing joined those pages, so each step's suite opened that step's address directly and
/// tested whatever the application renders for someone who arrived with no state. On the
/// banking lab that was seventeen of thirty-four planted defects behind one three-step
/// transfer wizard, with twenty-seven tests written against its first step and nothing at
/// all driven through it.
///
/// The join is an observation, not an inference. The crawl fills a GET form's required
/// controls and presses its submit, and records on the form the address it then arrived at
/// (<c>SubmittingLedTo</c>). A form's action and its hidden fields say where the request
/// goes; only the application says where the user ends up, and the difference is the whole
/// point of a server-held wizard. A POST form contributes no edge even where the crawl was
/// authorised to press it, so a step whose own submit moves money is never a way in, which is
/// correct: reaching what follows it is a test, not a crawl (defect 235).
///
/// Everything it will not do, it refuses by name rather than guessing:
/// <list type="bullet">
/// <item>Two forms observed leading to the same page: the page is left unchained. A prologue
/// built from whichever came first is a test that fills the wrong screen and reports a
/// defect with evidence attached, which is worse than no test.</item>
/// <item>A form that leads to its own page: a filter box, not a step.</item>
/// <item>A cycle: a chain is a path, and a Back control that happens to be a submit would
/// otherwise make one.</item>
/// <item>A chain longer than <see cref="MaxSteps"/>: past that the graph has more likely been
/// misread than the application has that many screens in one flow.</item>
/// <item>A form with nothing to press: a step is only a step if it can be completed.</item>
/// </list>
/// </summary>
public static class WizardChain
{
    /// <summary>How many steps a chain may hold before it is refused.
    ///
    /// It was six, on the reasoning that three is common and six already unusual. That is true
    /// of a payment and false of an application form, an insurance quote or a business
    /// onboarding, where ten to fifteen pages is ordinary — and on a twelve-step loan journey
    /// every step past the sixth was refused here, so its tests opened the step's address and
    /// were reported blocked. Twenty-five keeps the refusal for a graph that has been misread
    /// (a loop the cycle check missed, a listing paged to the end) while driving every real
    /// journey measured. The crawl's per-shape allowance (<c>STEPS_PER_FLOW</c>) is the same
    /// number, so a step the crawl maps is a step this will chain.</summary>
    public const int MaxSteps = 25;

    public static WizardChains Build(IReadOnlyList<WizardStep> forms)
    {
        var refusals = new List<WizardChainRefusal>();
        var leadingTo = new Dictionary<Guid, IReadOnlyList<WizardStep>>();

        // Where each page can be reached from. Keyed by visit key so that `?step=2` and
        // `?step=2#top` are one page while `?step=2` and `?step=3` stay two — the route
        // shape would collapse all three, which is the mistake that once hid every record
        // of a route but the first.
        var byPage = forms
            .GroupBy(step => VisitKey(step.PageUrl))
            .ToDictionary(group => group.Key, group => group.ToList());

        var edges = new Dictionary<Guid, Guid>();
        var formless = new Dictionary<string, List<WizardStep>>(StringComparer.Ordinal);
        var ambiguous = new HashSet<string>(StringComparer.Ordinal);
        var arrivals = new Dictionary<string, List<WizardStep>>(StringComparer.Ordinal);

        foreach (var step in forms)
        {
            var landed = step.Form.SubmittingLedTo;
            if (string.IsNullOrWhiteSpace(landed)) continue;
            // Only a GET submission says where its address goes. With state-changing clicks
            // authorised the crawl does press a POST, and its answer is rendered at whatever
            // address it posted to: the bank's "Confirm payment" posts to /payments/transfer and
            // was recorded as leading to step one, which closed the flow into a cycle and cost
            // every prologue in it (defect 235). A POST answer is not the page that address
            // serves.
            //
            // A POST the server answered with a redirect is the other shape, and the commonest one
            // for a journey that saves as it goes: the answer is not rendered at the address it
            // posted to, it is the page the server sent the browser on to. The crawl records that
            // only when it watched the redirect happen (`post-redirect`), never by inference.
            var byGet = string.Equals(step.Form.Method, "get", StringComparison.OrdinalIgnoreCase);
            var byRedirect = !byGet && string.Equals(step.Form.SubmittingLedToBy, "post-redirect", StringComparison.Ordinal);
            if (!byGet && !byRedirect) continue;
            if (!CanBeCompleted(step.Form))
            {
                refusals.Add(new WizardChainRefusal(step.FormId,
                    "it was observed leading somewhere, but it has no control to press, so a test cannot complete it"));
                continue;
            }

            var target = StoredAddressOf(VisitKey(landed), byPage.Keys);
            if (target == VisitKey(step.PageUrl)) continue; // a filter, not a step
            if (!byPage.TryGetValue(target, out var onTarget))
            {
                // A page with no form that a step leads to: the end of a journey, or a review
                // screen whose only control is a submit. Nothing is chained *from* it, but a
                // page test of it has to arrive the same way, so the arrival is kept — when the
                // flow declares itself, by the same reading as below.
                var declared = DeclaresAStep(step.Form, step.PageUrl, byGet ? StepEvidence.Get : StepEvidence.PostRedirect)
                    || NamesAStepInItsQuery(landed);
                if (declared)
                {
                    if (!formless.TryGetValue(target, out var into)) formless[target] = into = new List<WizardStep>();
                    into.Add(step);
                }
                continue;
            }

            // Submitting a form and arriving somewhere is not by itself a wizard. A search
            // box on /transactions submits to /transactions?q=... — a different address, a
            // page discovery maps separately, and an observed transition between the two.
            // Chaining those would give every listing in the application a prologue that
            // fills its own filters first, and would call a filter a flow in the report.
            //
            // So the flow has to say it is one, by the same reading the designer already
            // uses: a step named in the address or in the form's own hidden fields. `page=2`
            // is excluded there on purpose — a listing showing its second page is not a flow
            // on its second step.
            var how = byGet ? StepEvidence.Get : StepEvidence.PostRedirect;
            if (!DeclaresAStep(step.Form, step.PageUrl, how)
                && !onTarget.Any(reached => DeclaresAStep(reached.Form, reached.PageUrl, how))
                && !NamesAStepInItsQuery(landed))
            {
                continue;
            }

            if (!arrivals.TryGetValue(target, out var sources)) arrivals[target] = sources = new List<WizardStep>();
            sources.Add(step);

            // One form per page, or the page is not a step this can speak about: a page
            // holding a wizard step and a search box gives no way to tell which form the
            // next step belongs to.
            if (onTarget.Count != 1)
            {
                ambiguous.Add(target);
                continue;
            }
            edges[onTarget[0].FormId] = step.FormId;
        }

        foreach (var (target, sources) in arrivals)
        {
            if (sources.Count <= 1) continue;

            // One screen served at two addresses is not a fork.
            //
            // The banking lab serves its first step at both `/payments/transfer` and
            // `?step=1`, so two forms really were observed leading to step two — and they
            // are the same form, byte for byte, with the same key and the same fields. The
            // ambiguity worth refusing is two *different* screens leading here, because then
            // there is no saying what a prologue should fill. Two addresses of one screen
            // leave nothing in doubt, so they are collapsed, and the canonical address is
            // taken: the shortest, then ordinal, so the same run always produces the same
            // prologue.
            var distinct = sources
                .GroupBy(source => $"{source.Form.Key}|{FormShape.Hash(source.Form)}", StringComparer.Ordinal)
                .ToList();
            if (distinct.Count == 1)
            {
                var canonical = distinct[0]
                    .OrderBy(source => source.PageUrl.Length)
                    .ThenBy(source => source.PageUrl, StringComparer.Ordinal)
                    .First();
                foreach (var reached in byPage[target]) edges[reached.FormId] = canonical.FormId;
                continue;
            }

            ambiguous.Add(target);
            foreach (var reached in byPage[target])
                refusals.Add(new WizardChainRefusal(reached.FormId,
                    $"{distinct.Count} different forms were observed leading to this page, so which one precedes it is not established"));
        }

        foreach (var target in ambiguous)
            foreach (var reached in byPage[target])
                edges.Remove(reached.FormId);

        var byId = forms.ToDictionary(step => step.FormId);

        foreach (var step in forms)
        {
            var path = new List<WizardStep>();
            var seen = new HashSet<Guid> { step.FormId };
            var at = step.FormId;
            var tooLong = false;

            while (edges.TryGetValue(at, out var previous))
            {
                if (!seen.Add(previous))
                {
                    refusals.Add(new WizardChainRefusal(step.FormId,
                        "the steps leading to this page form a loop, so there is no order to drive them in"));
                    path.Clear();
                    break;
                }
                if (path.Count >= MaxSteps)
                {
                    tooLong = true;
                    break;
                }
                path.Add(byId[previous]);
                at = previous;
            }

            if (tooLong)
            {
                refusals.Add(new WizardChainRefusal(step.FormId,
                    $"more than {MaxSteps} steps were observed leading to this page, which is longer than a flow this is "
                    + "willing to drive before a test even begins"));
                continue;
            }

            if (path.Count == 0) continue;
            path.Reverse(); // first step first
            leadingTo[step.FormId] = path;
        }

        // Per page: a chained form's page takes its chain; a page with no form takes the chain to
        // the one step observed leading there and that step. Two different steps leading to one
        // formless page leave it without a prologue, for the reason two forms leading to a step do.
        var toPage = new Dictionary<string, IReadOnlyList<WizardStep>>(StringComparer.Ordinal);
        foreach (var (page, onPage) in byPage)
            if (onPage.Count == 1 && leadingTo.TryGetValue(onPage[0].FormId, out var chain)) toPage[page] = chain;
        var refused = refusals.Select(r => r.FormId).ToHashSet();
        foreach (var (page, sources) in formless)
        {
            var distinct = sources.GroupBy(source => $"{source.Form.Key}|{FormShape.Hash(source.Form)}", StringComparer.Ordinal).ToList();
            if (distinct.Count != 1) continue;
            var source = distinct[0].OrderBy(s => s.PageUrl.Length).ThenBy(s => s.PageUrl, StringComparer.Ordinal).First();
            if (refused.Contains(source.FormId)) continue;
            var before = leadingTo.TryGetValue(source.FormId, out var prior) ? prior : Array.Empty<WizardStep>();
            if (before.Count + 1 > MaxSteps) continue;
            toPage[page] = before.Append(source).ToList();
        }

        return new WizardChains(leadingTo, refusals, toPage);
    }

    /// <summary>Whether this form, or the address it sits at, says it is one step of a
    /// flow. The same reading the form designer uses, kept in one place so the chain and
    /// the designer cannot disagree about what a step is.</summary>
    public static bool DeclaresAStep(DiscoveredFormModel form, string pageUrl)
        => DeclaresAStep(form, pageUrl, StepEvidence.Get);

    /// <summary>How a transition between two pages was observed, which decides how much of the
    /// application's wording is enough to call it a step.</summary>
    public enum StepEvidence { Get, PostRedirect }

    /// <summary>
    /// Whether a form says it is one step of a flow: a numbered step in its address, a hidden
    /// field carrying one, or a progress line the page draws ("Step 3 of 12").
    ///
    /// The progress line is the application's own declaration and is how most journeys that are
    /// not driven by a query parameter announce themselves; without it a save-and-continue
    /// onboarding of named pages had no declaration this could read. "Page 3 of 12" counts only
    /// for a POST answered with a redirect, because under a listing those words are pagination
    /// and a listing's search is a GET. The browser worker reads the same rule
    /// (<c>declaresStep</c>) so the crawl and this agree on what a step is.
    /// </summary>
    public static bool DeclaresAStep(DiscoveredFormModel form, string pageUrl, StepEvidence how)
        => NamesAStepInItsQuery(pageUrl)
           || form.HiddenFieldNames.Any(NamesAStep)
           || IndicatorDeclaresAStep(form.StepIndicatorText, how);

    public static bool IndicatorDeclaresAStep(string? text, StepEvidence how)
    {
        if (string.IsNullOrWhiteSpace(text)) return false;
        var match = System.Text.RegularExpressions.Regex.Match(text,
            @"\b(step|stage|phase|part|page)\s+(\d{1,2})\s*(?:of|/)\s*(\d{1,2})\b",
            System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        if (!match.Success) return false;
        var at = int.Parse(match.Groups[2].Value);
        var of = int.Parse(match.Groups[3].Value);
        if (at < 1 || at > of) return false;
        var word = match.Groups[1].Value.ToLowerInvariant();
        if (how == StepEvidence.Get && word is "page" or "part") return false;
        return true;
    }

    /// <summary>
    /// Whether an address says it is one step of a wizard.
    ///
    /// A numeric step in the query is the convention server-rendered wizards use, and it is
    /// read rather than guessed at: a parameter named for a step, holding a number.
    /// <c>page=2</c> is excluded deliberately — that is pagination, a listing showing its
    /// second page, not a flow on its second step.
    /// </summary>
    public static bool NamesAStepInItsQuery(string? pageUrl)
    {
        if (string.IsNullOrWhiteSpace(pageUrl)) return false;
        if (!Uri.TryCreate(pageUrl, UriKind.Absolute, out var parsed)) return false;

        foreach (var pair in parsed.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var parts = pair.Split('=', 2);
            if (parts.Length != 2) continue;
            if (!NamesAStep(parts[0])) continue;
            if (int.TryParse(parts[1], out var number) && number >= 1) return true;
        }
        return false;
    }

    /// <summary>
    /// The mapped page a submission landed on, where it was stored at a shorter address.
    ///
    /// Submitting the bank's step one lands on <c>?step=2&amp;payeeId=pay-1</c>, because the
    /// choice travels in the address; a Back link reaches the same step at <c>?step=2</c>, and
    /// one form is kept once, at its shortest address. Looked up exactly, the landing matched
    /// no page, so the chain began at step two and every test past it skipped choosing a payee
    /// (defect 270). A stored page counts as the landing only on the same path, with a subset of
    /// the landing's parameters that includes every one naming a step — so step 2 is never taken
    /// for step 3, and a listing's filtered address is never taken for a step at all. The
    /// longest such subset wins; there is no match without a step named.
    /// </summary>
    public static string StoredAddressOf(string landed, IEnumerable<string> stored)
    {
        var pages = stored as ICollection<string> ?? stored.ToList();
        if (!NamesAStepInItsQuery(landed)) return landed;
        if (!Uri.TryCreate(landed, UriKind.Absolute, out var url)) return landed;
        var stem = landed.Split('?')[0];
        var pairs = url.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries).ToHashSet(StringComparer.Ordinal);
        var steps = pairs.Where(pair => NamesAStep(pair.Split('=')[0])).ToList();

        string? best = null;
        var bestCount = -1;
        foreach (var page in pages)
        {
            if (!page.StartsWith(stem + "?", StringComparison.Ordinal)) continue;
            var own = page[(stem.Length + 1)..].Split('&', StringSplitOptions.RemoveEmptyEntries);
            if (!own.All(pairs.Contains) || !steps.All(own.Contains)) continue;
            if (own.Length > bestCount) { best = page; bestCount = own.Length; }
        }
        return best ?? landed;
    }

    /// <summary>The parameter and field names a step is spelled with.</summary>
    public static bool NamesAStep(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return false;
        var name = new string(raw.Where(char.IsLetterOrDigit).ToArray()).ToLowerInvariant();
        return name is "step" or "stage" or "phase" or "wizardstep" or "currentstep";
    }

    /// <summary>A step has to be completable: something to press that submits it.</summary>
    private static bool CanBeCompleted(DiscoveredFormModel form)
        => form.Buttons.Any(button => button.Role is "submit" or "next" || button.Type == "submit");

    /// <summary>
    /// The key that says whether two addresses are the same page.
    ///
    /// Query values are kept, because a wizard's steps are frequently told apart by nothing
    /// else. <see cref="Security.TargetUrlGuard.Normalize"/> answers the other question —
    /// what route shape is this — and collapses <c>?step=1</c>, <c>?step=2</c> and
    /// <c>?step=3</c> into one string, which is right for a shape and would make every step
    /// of every wizard look like the same page.
    /// </summary>
    public static string VisitKey(string raw)
    {
        if (!Uri.TryCreate(raw, UriKind.Absolute, out var url)) return raw.Trim();

        var path = url.AbsolutePath;
        if (path.Length > 1 && path.EndsWith('/')) path = path[..^1];

        var pairs = (url.Query.StartsWith('?') ? url.Query[1..] : url.Query)
            .Split('&', StringSplitOptions.RemoveEmptyEntries)
            .OrderBy(pair => pair.Split('=')[0], StringComparer.OrdinalIgnoreCase)
            .ThenBy(pair => pair, StringComparer.Ordinal)
            .ToList();
        var query = pairs.Count == 0 ? string.Empty : "?" + string.Join('&', pairs);

        var port = url.IsDefaultPort ? string.Empty : $":{url.Port}";
        return $"{url.Scheme}://{url.Host.ToLowerInvariant()}{port}{path}{query}";
    }
}
