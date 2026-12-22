namespace QaNxt.Application.Testing;

public sealed record ObservedEndpoint(Guid Id, string Method, string UrlTemplate, string? ResponseContentType, int TimesObserved);

public sealed record DocumentedMatch(ApiDocumentOperation Operation, IReadOnlyList<ObservedEndpoint> Observed);

/// <summary>What an API document says against what the application was seen doing.</summary>
/// <param name="Undocumented">Endpoints discovery saw answering that the document does not list (API-002).</param>
/// <param name="NotExercised">Operations the document declares that nothing in discovery or any run reached.</param>
/// <param name="PagesLeftOut">Observed addresses that answered HTML: pages, not API endpoints, so not compared.</param>
public sealed record ApiDocumentComparison(
    string Format, string? Title, int OperationsDocumented,
    IReadOnlyList<DocumentedMatch> Matched,
    IReadOnlyList<ApiDocumentOperation> NotExercised,
    IReadOnlyList<ObservedEndpoint> Undocumented,
    int PagesLeftOut,
    IReadOnlyList<string> Notes);

/// <summary>
/// Matches documented operations to observed endpoints by method and path, segment by segment.
/// </summary>
/// <remarks>
/// A documented parameter segment (<c>{id}</c>) matches any one segment, so a documented
/// <c>/accounts/{id}</c> matches an observed <c>/accounts/acc-1003</c> as well as an observed
/// <c>/accounts/{id}</c>; an observed parameter segment matches a documented parameter only,
/// never a literal. Literal segments compare without regard to case. The host and the query are
/// not compared: the document names paths, and a query is not part of an operation's identity.
/// </remarks>
public static class ApiDocumentComparer
{
    public static ApiDocumentComparison Compare(ApiDocumentModel document, IReadOnlyList<ObservedEndpoint> observed)
    {
        var pages = observed.Where(e => e.ResponseContentType?.Contains("html", StringComparison.OrdinalIgnoreCase) == true).ToList();
        var endpoints = observed.Except(pages).ToList();
        var used = new HashSet<Guid>();
        var matched = new List<DocumentedMatch>();
        var notExercised = new List<ApiDocumentOperation>();
        foreach (var op in document.Operations)
        {
            var hits = endpoints.Where(e => e.Method.Equals(op.Method, StringComparison.OrdinalIgnoreCase) && Matches(op.Path, PathOf(e.UrlTemplate))).ToList();
            if (hits.Count == 0) { notExercised.Add(op); continue; }
            matched.Add(new DocumentedMatch(op, hits));
            foreach (var h in hits) used.Add(h.Id);
        }
        var undocumented = endpoints.Where(e => !used.Contains(e.Id)).OrderBy(e => PathOf(e.UrlTemplate), StringComparer.Ordinal).ThenBy(e => e.Method).ToList();
        return new ApiDocumentComparison(document.Format, document.Title, document.Operations.Count, matched, notExercised, undocumented, pages.Count, document.Notes);
    }

    public static string PathOf(string urlTemplate)
    {
        var path = Uri.TryCreate(urlTemplate, UriKind.Absolute, out var u) && u.Scheme is "http" or "https"
            ? Uri.UnescapeDataString(u.AbsolutePath)
            : urlTemplate.Split('?')[0];
        return "/" + path.Trim('/');
    }

    public static bool Matches(string documented, string observed)
    {
        var d = documented.Split('?')[0].Trim('/').Split('/', StringSplitOptions.RemoveEmptyEntries);
        var o = observed.Trim('/').Split('/', StringSplitOptions.RemoveEmptyEntries);
        if (d.Length != o.Length) return false;
        for (var i = 0; i < d.Length; i++)
        {
            var dParam = d[i].StartsWith('{') && d[i].EndsWith('}');
            var oParam = o[i].StartsWith('{') && o[i].EndsWith('}');
            if (dParam) continue;
            if (oParam || !d[i].Equals(o[i], StringComparison.OrdinalIgnoreCase)) return false;
        }
        return true;
    }
}
