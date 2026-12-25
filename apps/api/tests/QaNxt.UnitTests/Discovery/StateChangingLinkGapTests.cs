using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Discovery;
using QaNxt.Application.Security;
using QaNxt.Domain.Common;
using QaNxt.Domain.Applications;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;
using Xunit;

namespace QaNxt.UnitTests.Discovery;

/// <summary>
/// What becomes of a link the crawl refused to follow.
///
/// A crawl of a permit register approved all three permits in it by following
/// `&lt;a href="/approve.asp?id=1"&gt;Approve&lt;/a&gt;`. Refusing to follow such links was the fix,
/// and refusing silently would have been half of one: a GET that approves a permit is a
/// cross-site request forgery waiting for somebody to send the URL, and it is one of the
/// commonest real findings on an application built before anti-forgery tokens were normal.
///
/// It is recorded as a gap and not a finding, which is the distinction these tests are
/// about. Discovery saw the link; it did not see what the link does, because establishing
/// that means following it. Claiming the defect would be asserting what was not observed.
/// </summary>
public class StateChangingLinkGapTests
{
    private static readonly Guid OrgId = Guid.Parse("33333333-3333-3333-3333-333333333333");
    private static readonly DateTimeOffset Noon = new(2026, 11, 21, 12, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task A_refused_link_becomes_a_gap_that_says_what_was_seen_and_what_was_not()
    {
        var (service, db, runId) = Create();

        await service.CompleteAsync(runId, Completion(
            Link("http://127.0.0.1:4700/approve.asp?id=1", "Approve", "http://127.0.0.1:4700/list.asp")));

        var gap = db.CoverageGaps.Should().ContainSingle().Subject;
        gap.Category.Should().Be(TestCategory.Security);
        gap.Status.Should().Be(CoverageGapStatus.HumanRequired);
        gap.ApplicationFormId.Should().BeNull("this is about a link, not a form");
        gap.Missing.Should().Contain("/approve.asp?id=1");
        gap.Reason.Should().Contain("Approve").And.Contain("/list.asp");
        gap.Reason.Should().Contain("did not follow");
        gap.RecommendedAction.Should().Contain("anti-forgery");
    }

    /// <summary>
    /// A register of a thousand rows offers a thousand approve links. The crawler already
    /// reports one per route shape; this checks the ingest does not multiply them back out
    /// across runs either.
    /// </summary>
    [Fact]
    public async Task The_same_link_is_not_recorded_twice_when_discovery_runs_again()
    {
        var (service, db, runId) = Create();
        var completion = Completion(
            Link("http://127.0.0.1:4700/approve.asp?id=1", "Approve", "http://127.0.0.1:4700/list.asp"));

        await service.CompleteAsync(runId, completion);
        await service.CompleteAsync(runId, completion);

        db.CoverageGaps.Count().Should().Be(1);
    }

    [Fact]
    public async Task Two_different_links_are_two_gaps()
    {
        var (service, db, runId) = Create();

        await service.CompleteAsync(runId, Completion(
            Link("http://127.0.0.1:4700/approve.asp?id=1", "Approve", "http://127.0.0.1:4700/list.asp"),
            Link("http://127.0.0.1:4700/revoke.asp?id=3", "Revoke", "http://127.0.0.1:4700/list.asp")));

        db.CoverageGaps.Count().Should().Be(2);
    }

    [Fact]
    public async Task An_unnamed_link_is_still_recorded_and_reads_sensibly()
    {
        var (service, db, runId) = Create();

        await service.CompleteAsync(runId, Completion(
            Link("http://127.0.0.1:4700/delete.asp?id=9", null, "http://127.0.0.1:4700/list.asp")));

        var gap = db.CoverageGaps.Should().ContainSingle().Subject;
        gap.Reason.Should().StartWith("An unnamed link at /delete.asp?id=9");
    }

    /// <summary>
    /// The form engine clears and rewrites its own gaps on every generation, and the clause
    /// doing it took every gap on the application with no form attached — safe while that
    /// engine was the only thing producing one. A link has no form either, so a design run
    /// deleted every gap recorded here, silently, between the crawl that found them and the
    /// report that should have shown them. Each gap now says what produced it.
    /// </summary>
    [Fact]
    public async Task A_gap_from_discovery_says_so_and_is_not_the_form_engine_s_to_rebuild()
    {
        var (service, db, runId) = Create();

        await service.CompleteAsync(runId, Completion(
            Link("http://127.0.0.1:4700/approve.asp?id=1", "Approve", "http://127.0.0.1:4700/list.asp")));

        var gap = db.CoverageGaps.Should().ContainSingle().Subject;
        gap.Source.Should().Be(CoverageGapSources.Discovery);

        // What the form engine's rebuild selects, with the clause it now uses.
        var formEngineOwns = db.CoverageGaps
            .Where(g => g.Source == CoverageGapSources.FormEngine && g.ApplicationFormId == null)
            .ToList();
        formEngineOwns.Should().BeEmpty("a design run must not sweep this up");
    }

    [Fact]
    public async Task A_crawl_that_refused_nothing_records_no_gap()
    {
        var (service, db, runId) = Create();

        await service.CompleteAsync(runId, Completion());

        db.CoverageGaps.Should().BeEmpty();
    }

    // ---- harness ----------------------------------------------------------------

    private static StateChangingLinkPayload Link(string url, string? name, string foundOn)
        => new() { Url = url, AccessibleName = name, FoundOnUrl = foundOn };

    /// <summary>Defect 234: the sockets a run saw are kept on the application, joined with earlier ones.</summary>
    [Fact]
    public async Task The_sockets_a_run_saw_are_kept_on_the_application_and_joined_with_earlier_ones()
    {
        var (service, db, runId) = Create();

        await service.CompleteAsync(runId, Completion() with
        {
            WebSockets = new() { new WebSocketPayload { Path = "/live", FoundOnUrl = "http://127.0.0.1:4700/list.asp" } }
        });
        await service.CompleteAsync(runId, Completion() with
        {
            WebSockets = new() { new WebSocketPayload { Path = "/rt/feed-7", FoundOnUrl = "http://127.0.0.1:4700/x.asp" } }
        });

        db.Applications.Single().ObservedSocketPaths.Should().Be("/live\n/rt/feed-7");
    }

    // ---- SAN-011: what changed in a form since the last discovery --------------------------

    private static DiscoveryCompletionPayload WithForm(params QaNxt.Application.Forms.FormFieldModel[] fields) => Completion() with
    {
        Pages = new()
        {
            new DiscoveredPagePayload
            {
                Url = "http://127.0.0.1:4700/apply.asp", NormalizedUrl = "http://127.0.0.1:4700/apply.asp", Route = "/apply.asp", Title = "Apply",
                Forms = new() { new QaNxt.Application.Forms.DiscoveredFormModel { Key = "apply", Name = "Application", Fields = fields.ToList() } }
            }
        }
    };

    [Fact]
    public async Task A_changed_default_and_a_new_field_become_a_task_and_returning_to_a_state_already_asked_about_adds_none()
    {
        var (service, db, runId) = Create();
        var fee = new QaNxt.Application.Forms.FormFieldModel { Key = "fee", Label = "Fee", DefaultValue = "75" };
        await service.CompleteAsync(runId, WithForm(fee));
        db.HumanVerificationTasks.Should().BeEmpty("a first discovery has nothing to compare with");

        var changed = WithForm(fee with { DefaultValue = "95" }, new QaNxt.Application.Forms.FormFieldModel { Key = "vat", Label = "VAT number", Required = true });
        await service.CompleteAsync(runId, changed);
        await service.CompleteAsync(runId, changed);
        db.HumanVerificationTasks.Should().ContainSingle("an unchanged form is not compared at all");
        // Back to the first shape (a second change, asked about), then to the changed one again,
        // which was already asked about: that one is not asked twice.
        await service.CompleteAsync(runId, WithForm(fee));
        await service.CompleteAsync(runId, changed);
        db.HumanVerificationTasks.Should().HaveCount(2);

        var task = db.HumanVerificationTasks.AsEnumerable().First(t => t.Reason.Contains("VAT"));
        task.Origin.Should().Be("form-change");
        task.Title.Should().Be("Confirm what changed on Application");
        task.Reason.Should().Contain("New field \"VAT number\" (vat) (required).").And.Contain("Field \"Fee\" (fee): default changed from \"75\" to \"95\".");
        task.ApplicationFormId.Should().Be(db.ApplicationForms.Single().Id);
    }

    // ---- TSC-004, TSC-056: the limits a crawl reached ------------------------------------

    private static DiscoveryLimitPayload Limit(string kind, string subject, int count, string reason, params string[] examples)
        => new() { Kind = kind, Subject = subject, Count = count, Reason = reason, Examples = examples.ToList() };

    [Fact]
    public async Task Each_limit_the_crawl_reached_becomes_a_gap_naming_what_was_not_opened()
    {
        var (service, db, runId) = Create();
        await service.CompleteAsync(runId, Completion() with
        {
            LimitsReached = new()
            {
                Limit("route-cap", "/records/*", 12, "3 pages matching this route had already been mapped, which is the per-route cap", "/records/4", "/records/5"),
                Limit("budget", "crawl budget", 7, "the budget stopped the crawl with these addresses still waiting to be opened", "/reports/q1"),
                Limit("unreached-route", "/admin/panel", 1, "listed in route list and not mapped: the application's exploration rules exclude it"),
                Limit("something-new", "/x", 1, "a kind this version does not know")
            }
        });

        var gaps = db.CoverageGaps.ToList();
        gaps.Should().HaveCount(3, "a limit of a kind this version does not know is not turned into a gap it cannot word");
        var cap = gaps.Single(g => g.Missing.Contains("/records/*"));
        cap.Missing.Should().Be("Discovery limit: 12 pages matching /records/* not opened");
        cap.Reason.Should().Contain("Not opened: /records/4, /records/5 and 10 more.");
        cap.Status.Should().Be(CoverageGapStatus.PartiallyCovered);
        cap.Source.Should().Be(CoverageGapSources.Discovery);
        var budget = gaps.Single(g => g.Missing.Contains("budget"));
        budget.Missing.Should().Be("Discovery limit: 7 addresses still waiting when the budget ran out");
        budget.Reason.Should().Contain("/reports/q1 and 6 more");
        var unreached = gaps.Single(g => g.Missing.StartsWith("Listed route not reached: "));
        unreached.Missing.Should().Be("Listed route not reached: /admin/panel");
        unreached.Status.Should().Be(CoverageGapStatus.HumanRequired, "a person says whether it still exists");
        unreached.Reason.Should().Be("/admin/panel is listed in route list and not mapped: the application's exploration rules exclude it.");
    }

    /// <summary>TSC-005: a later crawl keeps a person's corrections: the name they gave a page and
    /// their removing it. Discovery updates the page's own title underneath.</summary>
    [Fact]
    public async Task A_later_crawl_keeps_the_name_a_person_gave_a_page_and_their_removing_it()
    {
        var (service, db, runId) = Create();
        DiscoveredPagePayload Page(string route, string title) => new()
        {
            Url = $"http://127.0.0.1:4700{route}", NormalizedUrl = $"http://127.0.0.1:4700{route}", Route = route, Title = title, HttpStatus = 200
        };
        await service.CompleteAsync(runId, Completion() with { Pages = new() { Page("/a", "A"), Page("/old", "Old") } });
        var a = db.ApplicationPages.Single(p => p.Route == "/a");
        a.DisplayName = "Account summary";
        var old = db.ApplicationPages.Single(p => p.Route == "/old");
        old.RemovedAt = Noon; old.RemovedReason = "retired";
        db.SaveChanges();

        await service.CompleteAsync(runId, Completion() with { Pages = new() { Page("/a", "A (new title)"), Page("/old", "Old") } });

        a = db.ApplicationPages.AsNoTracking().Single(p => p.Route == "/a");
        a.Title.Should().Be("A (new title)");
        a.DisplayName.Should().Be("Account summary");
        old = db.ApplicationPages.AsNoTracking().Single(p => p.Route == "/old");
        old.RemovedAt.Should().Be(Noon, "a crawl finding the page again does not overrule the person who removed it");
        old.RemovedReason.Should().Be("retired");
    }

    /// <summary>TSC-001: content discovery could not read is an unsupported gap per kind, with its
    /// pages and a way to cover it, and the next crawl replaces it like any other limit.</summary>
    [Fact]
    public async Task Content_discovery_cannot_read_is_an_unsupported_gap_per_kind()
    {
        var (service, db, runId) = Create();
        await service.CompleteAsync(runId, Completion() with
        {
            LimitsReached = new()
            {
                Limit("unsupported-surface", "shadow DOM", 1, "2 controls inside shadow roots, which discovery does not read, so they are not mapped or tested", "/widget"),
                Limit("unsupported-surface", "canvas", 12, "12 canvases drawn on the page", "/chart/1", "/chart/2"),
                Limit("unsupported-surface", "frames", 1, "1 frame", "/embed"),
                Limit("unsupported-surface", "infinite scroll", 1, "a list that loads more as it is scrolled", "/feed")
            }
        });

        var gaps = db.CoverageGaps.ToList();
        gaps.Should().HaveCount(4);
        gaps.Should().OnlyContain(g => g.Status == CoverageGapStatus.Unsupported && g.Source == CoverageGapSources.Discovery);
        var shadow = gaps.Single(g => g.Missing.Contains("shadow DOM"));
        shadow.Missing.Should().Be("Discovery limit: shadow DOM not read on 1 page");
        shadow.Reason.Should().Be("2 controls inside shadow roots, which discovery does not read, so they are not mapped or tested. Found on: /widget.");
        shadow.RecommendedAction.Should().StartWith("Test these controls by hand");
        var canvas = gaps.Single(g => g.Missing.Contains("canvas"));
        canvas.Missing.Should().Be("Discovery limit: canvas not read on 12 pages");
        canvas.Reason.Should().EndWith("Found on: /chart/1, /chart/2 and 10 more.");
        canvas.RecommendedAction.Should().StartWith("Check what the canvas shows by hand");
        gaps.Single(g => g.Missing.Contains("frames")).RecommendedAction.Should().StartWith("Add the frame's own address");
        gaps.Single(g => g.Missing.Contains("infinite scroll")).RecommendedAction.Should().StartWith("List a filtered or paged address");

        await service.CompleteAsync(runId, Completion() with { LimitsReached = new() });
        db.CoverageGaps.Should().BeEmpty("a surface no longer found is no longer a gap");
    }

    [Fact]
    public async Task The_next_crawl_replaces_the_limits_and_leaves_other_gaps_alone()
    {
        var (service, db, runId) = Create();
        await service.CompleteAsync(runId, Completion(
            Link("http://127.0.0.1:4700/approve.asp?id=1", "Approve", "http://127.0.0.1:4700/list.asp")) with
        {
            LimitsReached = new() { Limit("route-cap", "/records/*", 12, "cap", "/records/4"), Limit("unreached-route", "/old", 1, "not mapped") }
        });
        await service.CompleteAsync(runId, Completion(
            Link("http://127.0.0.1:4700/approve.asp?id=1", "Approve", "http://127.0.0.1:4700/list.asp")) with
        {
            LimitsReached = new() { Limit("route-cap", "/orders/*", 2, "cap", "/orders/9") }
        });

        db.CoverageGaps.Select(g => g.Missing).ToList().Should().BeEquivalentTo(new[]
        {
            "Discovery limit: 2 pages matching /orders/* not opened",
            db.CoverageGaps.Single(g => g.Category == TestCategory.Security).Missing
        }, "the old limits are gone, the new one is there, and the refused link's gap is untouched");
    }

    /// <summary>TSC-055, end to end: the second discovery's log compares its pages with the first's.</summary>
    [Fact]
    public async Task The_second_discovery_logs_how_its_page_list_differs_from_the_first()
    {
        var (service, db, runId) = Create();
        DiscoveredPagePayload Page(string route, string title) => new()
        {
            Url = $"http://127.0.0.1:4700{route}", NormalizedUrl = $"http://127.0.0.1:4700{route}", Route = route, Title = title, HttpStatus = 200
        };
        await service.CompleteAsync(runId, Completion() with { Pages = new() { Page("/a", "A"), Page("/b", "Orders") } });
        db.DiscoveryRuns.Single().ProgressLog.Should().NotContain("Compared with the previous discovery", "the first discovery has nothing to compare with");

        var first = db.DiscoveryRuns.Single();
        var second = new DiscoveryRun
        {
            OrganizationId = first.OrganizationId, ProjectId = first.ProjectId, ApplicationId = first.ApplicationId,
            Status = DiscoveryStatus.Running, MaxDepth = 6, MaxPages = 40, TimeoutSeconds = 240, StartedAt = Noon.AddHours(1)
        };
        db.DiscoveryRuns.Add(second);
        db.SaveChanges();
        await service.CompleteAsync(second.Id, Completion() with
        {
            StartedAt = Noon.AddHours(1), CompletedAt = Noon.AddHours(1).AddMinutes(3),
            Pages = new() { Page("/b", "Your orders"), Page("/c", "C") }
        });

        db.DiscoveryRuns.Single(r => r.Id == second.Id).ProgressLog.Should()
            .Contain("Compared with the previous discovery: 1 new: /c; 1 no longer found: /a; 1 changed: /b (title \"Orders\" → \"Your orders\").");

        // The same completion delivered again still compares with the first run, never with itself.
        await service.CompleteAsync(second.Id, Completion() with
        {
            StartedAt = Noon.AddHours(1), CompletedAt = Noon.AddHours(1).AddMinutes(3),
            Pages = new() { Page("/b", "Your orders"), Page("/c", "C") }
        });
        db.DiscoveryRuns.Single(r => r.Id == second.Id).ProgressLog.Should().NotContain("the same 2 pages");
    }

    /// <summary>TSC-048, end to end: each page keeps the sources that found it, and a page only the
    /// sitemap names is flagged in the run's log.</summary>
    [Fact]
    public async Task Each_page_keeps_the_sources_that_found_it_and_an_orphan_is_flagged()
    {
        var (service, db, runId) = Create();
        DiscoveredPagePayload Page(string route, params string[] foundBy) => new()
        {
            Url = $"http://127.0.0.1:4700{route}", NormalizedUrl = $"http://127.0.0.1:4700{route}", Route = route, Title = route, HttpStatus = 200,
            FoundBy = foundBy.ToList()
        };
        await service.CompleteAsync(runId, Completion() with
        {
            Pages = new() { Page("/", "start address", "links"), Page("/offer", "sitemap", "made-up source"), Page("/about", "links", "sitemap") }
        });

        db.ApplicationPages.Single(p => p.Route == "/offer").FoundBy.Should().Be("sitemap", "a source the worker may not name is dropped");
        db.ApplicationPages.Single(p => p.Route == "/").FoundBy.Should().Be("start address, links");
        db.DiscoveryRuns.Single().ProgressLog.Should()
            .Contain("1 page found only in the sitemap or the route list, with no mapped page linking to it, so a user cannot navigate there: /offer.");
    }

    /// <summary>TSC-050: each page keeps the loading, empty and error states it was seen in, masked,
    /// one per line; an unknown kind or an empty reading is dropped, and none leaves the column null.</summary>
    [Fact]
    public async Task Each_page_keeps_the_states_it_was_seen_in()
    {
        var (service, db, _) = Create();
        var runId = db.DiscoveryRuns.Single().Id;
        DiscoveredPagePayload Page(string route, params (string Kind, string Evidence)[] states) => new()
        {
            Url = $"http://127.0.0.1:4700{route}", NormalizedUrl = $"http://127.0.0.1:4700{route}", Route = route, Title = route, HttpStatus = 200,
            States = states.Select(s => new DiscoveredPageState { Kind = s.Kind, Evidence = s.Evidence }).ToList()
        };
        await service.CompleteAsync(runId, Completion() with
        {
            Pages = new()
            {
                Page("/payees", ("empty", "\"No payees yet\""), ("loading", "div.spinner showed\nwhile the page loaded"), ("hover", "x"), ("error", "")),
                Page("/plain"),
                Page("/odd", ("hover", "x"), ("error", ""))
            }
        });

        var payees = db.ApplicationPages.Single(p => p.Route == "/payees");
        payees.ObservedStates.Should().Be("empty: \"No payees yet\"\nloading: div.spinner showed while the page loaded");
        QaNxt.Domain.Applications.ApplicationPage.ReadStates(payees.ObservedStates).Should().Equal(("empty", "\"No payees yet\""), ("loading", "div.spinner showed while the page loaded"));
        db.ApplicationPages.Single(p => p.Route == "/plain").ObservedStates.Should().BeNull();
        db.ApplicationPages.Single(p => p.Route == "/odd").ObservedStates.Should().BeNull("every reading it sent was dropped");
    }

    private static DiscoveryCompletionPayload Completion(params StateChangingLinkPayload[] links)
        => new()
        {
            Status = "completed", StartedAt = Noon, CompletedAt = Noon.AddMinutes(4),
            WorkerId = "worker-test", StateChangingLinks = links.ToList()
        };

    private static (DiscoveryIngestService Service, QaNxtDbContext Db, Guid RunId) Create()
    {
        var tenant = new TestTenantContext();
        var options = new DbContextOptionsBuilder<QaNxtDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .ConfigureWarnings(w => w.Ignore(
                Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning))
            .Options;
        var db = new QaNxtDbContext(options, tenant, new FixedClock());

        var project = new QaNxt.Domain.Projects.Project
        {
            OrganizationId = OrgId, Name = "Ashfield Building Control", Key = "ASHF"
        };
        var application = new QaNxt.Domain.Applications.Application
        {
            OrganizationId = OrgId, Name = "Ashfield Building Control",
            BaseUrl = "http://127.0.0.1:4700/default.asp", AllowedDomains = "127.0.0.1"
        };
        var run = new DiscoveryRun
        {
            OrganizationId = OrgId, Status = DiscoveryStatus.Running,
            MaxDepth = 6, MaxPages = 40, TimeoutSeconds = 240, StartedAt = Noon
        };

        using (tenant.EnterSystemContext("seed"))
        {
            db.Projects.Add(project);
            db.SaveChanges();
            application.ProjectId = project.Id;
            db.Applications.Add(application);
            db.SaveChanges();
            run.ProjectId = project.Id;
            run.ApplicationId = application.Id;
            db.DiscoveryRuns.Add(run);
            db.SaveChanges();
        }
        tenant.SetOrganization(OrgId);

        var service = new DiscoveryIngestService(db, new FixedClock(), tenant,
            new SecretMasker(), new SilentEvents(),
            NullLogger<DiscoveryIngestService>.Instance);
        return (service, db, run.Id);
    }

    private sealed class TestTenantContext : ITenantContext
    {
        private int _depth;
        public Guid? OrganizationId { get; private set; }
        public bool IsSystemContext => _depth > 0;
        public void SetOrganization(Guid organizationId) => OrganizationId = organizationId;
        public IDisposable EnterSystemContext(string reason) { _depth++; return new Scope(() => _depth--); }
        private sealed class Scope(Action onDispose) : IDisposable { public void Dispose() => onDispose(); }
    }

    private sealed class FixedClock : IClock { public DateTimeOffset UtcNow => Noon; }

    private sealed class SilentEvents : IExecutionEventPublisher
    {
        public Task PublishAsync(Guid organizationId, ExecutionEvent e, CancellationToken ct = default)
            => Task.CompletedTask;
    }
}
