using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;

namespace QaNxt.Domain.Applications;

/// <summary>A node in the application knowledge graph. Identity is the normalized URL,
/// so re-running discovery updates a page rather than duplicating it.</summary>
public class ApplicationPage : BaseEntity, ITenantOwned
{
    public Guid OrganizationId { get; set; }
    public Guid ApplicationId { get; set; }
    public Application? Application { get; set; }
    public Guid? DiscoveryRunId { get; set; }

    public string Url { get; set; } = string.Empty;
    /// <summary>Query values and numeric path ids replaced by placeholders so that
    /// /accounts/1 and /accounts/2 collapse to one page node.</summary>
    public string NormalizedUrl { get; set; } = string.Empty;
    public string Route { get; set; } = string.Empty;
    public string Title { get; set; } = string.Empty;
    public PageKind Kind { get; set; } = PageKind.Unknown;

    public int Depth { get; set; }
    public Guid? ParentPageId { get; set; }
    public ApplicationPage? ParentPage { get; set; }

    public bool RequiresAuthentication { get; set; }

    /// <summary>
    /// The account this screen was reached as, where only one account reached it.
    /// </summary>
    /// <remarks>
    /// Discovery maps the application as more than one account, and a screen one role is shown
    /// and another is refused is the point of doing so. The crawler had been setting this on
    /// the page it emitted and the exploration log had been printing "each is recorded with
    /// that account against it" — while it reached no contract, no column and no consumer. The
    /// same false log line as defect 98.
    ///
    /// Null means the primary crawl reached it, which is every screen on an application with
    /// one account configured.
    /// </remarks>
    public string? ReachedAsAccount { get; set; }
    /// <summary>TSC-048: which sources found the page, comma-separated: start address, links,
    /// sitemap, route list, another account.</summary>
    public string? FoundBy { get; set; }
    /// <summary>TSC-050: the loading, empty and error states discovery saw the page in, one per
    /// line as "kind: what showed it". Null when none was seen, which is not the same as the page
    /// having none.</summary>
    public string? ObservedStates { get; set; }

    /// <summary>The states in <see cref="ObservedStates"/>, read back.</summary>
    public static IReadOnlyList<(string Kind, string Evidence)> ReadStates(string? stored)
        => string.IsNullOrEmpty(stored) ? Array.Empty<(string, string)>()
            : stored.Split('\n', StringSplitOptions.RemoveEmptyEntries)
                .Select(line => line.Split(": ", 2))
                .Where(parts => parts.Length == 2)
                .Select(parts => (parts[0], parts[1])).ToList();

    /// <summary>TSC-005: the name a person gave this page. Discovery never writes it, so a
    /// later crawl keeps the correction; null shows the page's own title.</summary>
    public string? DisplayName { get; set; }
    /// <summary>TSC-005: set when a person took this page off the map. A removed page gets no
    /// tests and no scan, stays listed so it can be restored, and is kept when discovery finds it
    /// again: a crawl does not overrule a person.</summary>
    public DateTimeOffset? RemovedAt { get; set; }
    public string? RemovedReason { get; set; }
    public Guid? RemovedByUserId { get; set; }

    public int? HttpStatus { get; set; }
    public int LoadTimeMs { get; set; }
    public int ElementCount { get; set; }
    public int ConsoleErrorCount { get; set; }

    /// <summary>Storage key of the page screenshot in the artifact store.</summary>
    public string? ScreenshotArtifactKey { get; set; }
    /// <summary>Storage key of the captured DOM snapshot (masked).</summary>
    public string? DomArtifactKey { get; set; }
    /// <summary>Storage key of the captured accessibility tree.</summary>
    public string? AccessibilityArtifactKey { get; set; }
    /// <summary>Condensed visible text used for semantic matching and AI context (masked, truncated).</summary>
    public string? VisibleTextExcerpt { get; set; }

    /// <summary>
    /// Which named controls each account was shown on this page: `{"label":["Cancel",…]}`.
    ///
    /// The other half of <see cref="ApiEndpoint.TriggeredByControlName"/>. An endpoint knows
    /// which control's press revealed it; this says who that control was offered to. Together
    /// they are the whole of the claim a screen can make about authorization — *a control the
    /// privileged account is shown and the lesser one is not is the application declaring the
    /// route restricted* — which `authz.vertical` wrote down long before anything supplied it.
    ///
    /// Read in a real browser for every account, including the primary one, so a comparison is
    /// between two readings taken the same way. Reading one account's screen in a browser and
    /// the other's over HTTP is what reduced the authorization checks to "neither copy names
    /// this endpoint" on every client-rendered application.
    ///
    /// Hidden and disabled controls are not counted as offered: an application that draws every
    /// action and hides the ones you may not use is declaring the restriction just as clearly.
    /// An account absent from the object was not asked, which is different from being shown
    /// nothing — so a comparison needs at least two accounts present before it means anything.
    /// </summary>
    public string? ControlsOfferedByAccountJson { get; set; }

    public DateTimeOffset LastSeenAt { get; set; }

    public ICollection<ApplicationElement> Elements { get; set; } = new List<ApplicationElement>();
    public ICollection<PageTransition> OutgoingTransitions { get; set; } = new List<PageTransition>();
}

/// <summary>A directed edge in the knowledge graph: performing an action on one page
/// leads to another page.</summary>
public class PageTransition : BaseEntity, ITenantOwned
{
    public Guid OrganizationId { get; set; }
    public Guid ApplicationId { get; set; }
    public Guid FromPageId { get; set; }
    public ApplicationPage? FromPage { get; set; }
    public Guid ToPageId { get; set; }
    public ApplicationPage? ToPage { get; set; }
    public Guid? TriggerElementId { get; set; }
    public BrowserActionType Action { get; set; } = BrowserActionType.Click;
    public int TimesObserved { get; set; } = 1;
}
