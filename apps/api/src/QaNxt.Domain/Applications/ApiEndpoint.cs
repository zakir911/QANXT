using QaNxt.Domain.Common;

namespace QaNxt.Domain.Applications;

/// <summary>An API call observed while driving the UI, linked back to the UI action that
/// caused it. This is the seed for API test generation.</summary>
public class ApiEndpoint : BaseEntity, ITenantOwned
{
    public Guid OrganizationId { get; set; }
    public Guid ApplicationId { get; set; }
    public Application? Application { get; set; }

    public string Method { get; set; } = "GET";
    public string UrlTemplate { get; set; } = string.Empty;   // /api/accounts/{id}
    public string SampleUrl { get; set; } = string.Empty;
    public int TimesObserved { get; set; } = 1;
    public int? LastStatusCode { get; set; }
    public int AverageDurationMs { get; set; }
    /// <summary>Masked request body sample (secrets and PII removed at capture).</summary>
    public string? RequestSampleJson { get; set; }
    /// <summary>Masked response body sample.</summary>
    public string? ResponseSampleJson { get; set; }
    public string? RequestContentType { get; set; }
    public string? ResponseContentType { get; set; }
    public bool RequiresAuthentication { get; set; }
    public Guid? TriggeredByPageId { get; set; }
    /// <summary>
    /// The accessible name of the control whose press this address was first seen after, where
    /// a crawl pressed one.
    ///
    /// An observation rather than a certainty: it says this address appeared in the window
    /// after that control was pressed, not that the control is the only way to reach it. An
    /// address the application fetched on its own, or one already seen, carries nothing here.
    ///
    /// It exists because a control and the request behind it are the two halves of one
    /// authorization fact and nothing joined them. A client-rendered application draws a
    /// Cancel button with a JavaScript handler: the endpoint it calls appears nowhere in the
    /// markup, so a check reading the screen cannot tell which address the control is for, and
    /// a check reading the endpoint cannot tell who is shown the control.
    /// </summary>
    public string? TriggeredByControlName { get; set; }
    /// <summary>The page that control was pressed on, so a comparison knows which screen's
    /// per-account reading to consult. Normalized, as <see cref="ApplicationPage"/> records
    /// it.</summary>
    public string? TriggeredByControlPage { get; set; }
    public DateTimeOffset LastSeenAt { get; set; }
}
