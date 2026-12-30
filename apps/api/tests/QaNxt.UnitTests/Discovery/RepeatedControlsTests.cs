using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Contracts;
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
/// One control per thing on the page, however many of them look alike.
///
/// Ingest keyed an element by its strongest signal — a test id, else its role and name — and a
/// listing's rows share both. The demo bank's overview carries two account links, each
/// data-testid="account-link"; the second overwrote the first, "Everyday Current" was never
/// recorded, the click discovery made on it had no control to name, and the page it led to was
/// published as "reached by its address, not by clicking". The same rule refused the overview's
/// "Make a payment", which appears in the header and again in the body with the same address.
/// </summary>
public class RepeatedControlsTests
{
    private static readonly Guid OrgId = Guid.Parse("44444444-4444-4444-4444-444444444444");
    private static readonly DateTimeOffset Noon = new(2026, 12, 15, 12, 0, 0, TimeSpan.Zero);
    private const string Overview = "http://127.0.0.1:4900/";

    [Fact]
    public async Task Rows_sharing_a_test_id_are_each_recorded()
    {
        var (service, db, runId) = Create();

        await service.CompleteAsync(runId, Crawl(OverviewWith(
            AccountLink("Everyday Current", "/accounts/acc-1001", 1),
            AccountLink("Reserve Saver", "/accounts/acc-1002", 2))));

        db.ApplicationElements.Where(e => e.TestId == "account-link").Select(e => e.AccessibleName)
            .Should().BeEquivalentTo(new[] { "Everyday Current", "Reserve Saver" });
    }

    [Fact]
    public async Task A_control_seen_again_is_the_same_record_whether_or_not_it_repeats()
    {
        // The paired case, and the reason the key exists at all: without it every crawl
        // duplicates the page. Two crawls of two rows and a unique link are still three records.
        var (service, db, runId) = Create();
        var crawl = Crawl(OverviewWith(
            AccountLink("Everyday Current", "/accounts/acc-1001", 1),
            AccountLink("Reserve Saver", "/accounts/acc-1002", 2),
            Link("Cards", "/cards", "nav-cards", "header > nav > a:nth-of-type(6)")));

        await service.CompleteAsync(runId, crawl);
        await service.CompleteAsync(runId, crawl);

        db.ApplicationElements.Count().Should().Be(3);
    }

    [Fact]
    public async Task A_record_merged_by_an_earlier_crawl_is_kept_and_the_lost_row_added_beside_it()
    {
        // What a database written before this fix holds: one record for both rows, carrying the
        // last one. The next crawl must reuse it — its history is what healing reads — and add
        // the row it swallowed, not start both rows afresh.
        var (service, db, runId) = Create();
        await service.CompleteAsync(runId, Crawl(OverviewWith(AccountLink("Reserve Saver", "/accounts/acc-1002", 2))));
        var merged = db.ApplicationElements.Single().Id;

        await service.CompleteAsync(runId, Crawl(OverviewWith(
            AccountLink("Everyday Current", "/accounts/acc-1001", 1),
            AccountLink("Reserve Saver", "/accounts/acc-1002", 2))));

        db.ApplicationElements.Count().Should().Be(2);
        db.ApplicationElements.Single(e => e.AccessibleName == "Reserve Saver").Id.Should().Be(merged);
    }

    [Fact]
    public async Task A_row_that_goes_away_does_not_hand_its_record_to_the_row_that_moved_up()
    {
        // Everyday Current is closed; Reserve Saver is now the first row. This crawl offers the
        // test id once, so on its own it looks unique — but two records are stored under it, and
        // taking the first of them would rename Everyday Current's record "Reserve Saver" and
        // carry the wrong history forward. Nothing is better than that: the stored rows are
        // marked gone and the row that moved is recorded where it now is.
        var (service, db, runId) = Create();
        await service.CompleteAsync(runId, Crawl(OverviewWith(
            AccountLink("Everyday Current", "/accounts/acc-1001", 1),
            AccountLink("Reserve Saver", "/accounts/acc-1002", 2))));
        var everyday = db.ApplicationElements.Single(e => e.AccessibleName == "Everyday Current").Id;

        await service.CompleteAsync(runId, Crawl(OverviewWith(AccountLink("Reserve Saver", "/accounts/acc-1002", 1))));

        var record = db.ApplicationElements.Single(e => e.Id == everyday);
        record.AccessibleName.Should().Be("Everyday Current", "a record keeps the control it was made for");
        record.IsVisible.Should().BeFalse();
    }

    [Fact]
    public async Task The_click_on_a_repeated_row_names_the_row_that_was_pressed()
    {
        var (service, db, runId) = Create();

        await service.CompleteAsync(runId, Crawl(
            new[]
            {
                OverviewWith(AccountLink("Everyday Current", "/accounts/acc-1001", 1),
                             AccountLink("Reserve Saver", "/accounts/acc-1002", 2)),
                Page("http://127.0.0.1:4900/accounts/acc-1001", "/accounts/acc-1001")
            },
            new DiscoveredTransitionPayload(Overview, "http://127.0.0.1:4900/accounts/acc-1001", "Click", "Everyday Current")));

        var transition = db.PageTransitions.Single();
        transition.TriggerElementId.Should().NotBeNull();
        db.ApplicationElements.Single(e => e.Id == transition.TriggerElementId).AccessibleName.Should().Be("Everyday Current");
    }

    [Fact]
    public async Task Same_named_links_to_one_address_are_one_path()
    {
        var (service, db, runId) = Create();

        await service.CompleteAsync(runId, Crawl(
            new[]
            {
                OverviewWith(
                    Link("Make a payment", "/payments/transfer", "nav-payment", "header > nav > a:nth-of-type(3)"),
                    Link("Make a payment", "/payments/transfer", "make-payment", "main > p:nth-of-type(2) > a")),
                Page("http://127.0.0.1:4900/payments/transfer", "/payments/transfer")
            },
            new DiscoveredTransitionPayload(Overview, "http://127.0.0.1:4900/payments/transfer", "Click", "Make a payment")));

        db.PageTransitions.Single().TriggerElementId.Should().NotBeNull(
            "pressing either link goes to the same address, so either is a true path");
    }

    [Fact]
    public async Task Same_named_controls_that_lead_to_different_places_are_still_no_path()
    {
        // The rule this relaxes, kept: two "Edit" links on two rows go to two records, and
        // naming either one for a click on the other is a wrong path, which is worse than none.
        var (service, db, runId) = Create();

        await service.CompleteAsync(runId, Crawl(
            new[]
            {
                OverviewWith(
                    Link("Edit", "/payees/pay-1/edit", "edit-payee", "tr:nth-of-type(1) > td > a"),
                    Link("Edit", "/payees/pay-2/edit", "edit-payee", "tr:nth-of-type(2) > td > a")),
                Page("http://127.0.0.1:4900/payees/pay-1/edit", "/payees/pay-1/edit")
            },
            new DiscoveredTransitionPayload(Overview, "http://127.0.0.1:4900/payees/pay-1/edit", "Click", "Edit")));

        db.PageTransitions.Single().TriggerElementId.Should().BeNull();
    }

    [Fact]
    public async Task A_search_form_that_submits_to_its_own_page_is_one_form_not_two()
    {
        // clinic-spa's "Find a patient" submits by GET to its own page, so discovery reaches
        // /patients and /patients?q= and finds the same form on both. Stored twice, the whole
        // Patients suite was designed twice and every bug it found was filed twice.
        var (service, db, runId) = Create();
        var search = SearchForm("q");

        await service.CompleteAsync(runId, Crawl(new[]
        {
            WithForms(Page("http://127.0.0.1:4900/patients?q=", "/patients"), search),
            WithForms(Page("http://127.0.0.1:4900/patients", "/patients"), search)
        }));

        db.ApplicationForms.Where(f => f.IsPresent).Select(f => f.PageUrl)
            .Should().Equal("http://127.0.0.1:4900/patients");
    }

    [Fact]
    public async Task Where_a_wizard_step_leads_survives_the_step_being_kept_at_its_shorter_address()
    {
        // The bank's payment wizard: filling step one arrives at ?step=2&payeeId=pay-1, which is
        // where step two was filled and pressed; a Back link reaches it again at ?step=2. The
        // shorter address is kept, and it had dropped the only record of where step two leads,
        // so no test past step one could arrive (defect 269).
        var (service, db, runId) = Create();
        var step = SearchForm("amount") with { Key = "amount-form", Name = "How much?" };

        await service.CompleteAsync(runId, Crawl(new[]
        {
            WithForms(Page("http://127.0.0.1:4900/payments/transfer?step=2&payeeId=pay-1", "/payments/transfer"),
                step with { SubmittingLedTo = "http://127.0.0.1:4900/payments/transfer?step=3&amount=1", SubmittingLedToBy = "get" }),
            WithForms(Page("http://127.0.0.1:4900/payments/transfer?step=2", "/payments/transfer"), step)
        }));

        var kept = db.ApplicationForms.Where(f => f.IsPresent).ToList();
        kept.Select(f => f.PageUrl).Should().Equal("http://127.0.0.1:4900/payments/transfer?step=2");
        var model = System.Text.Json.JsonSerializer.Deserialize<QaNxt.Application.Forms.DiscoveredFormModel>(kept[0].ModelJson)!;
        model.SubmittingLedTo.Should().Be("http://127.0.0.1:4900/payments/transfer?step=3&amount=1");
        model.SubmittingLedToBy.Should().Be("get");
    }

    [Fact]
    public async Task The_kept_copy_keeps_its_own_observation_over_another_copys()
    {
        // Paired: where the kept copy was itself pressed, what it saw stands.
        var (service, db, runId) = Create();
        var step = SearchForm("amount") with { Key = "amount-form", Name = "How much?" };

        await service.CompleteAsync(runId, Crawl(new[]
        {
            WithForms(Page("http://127.0.0.1:4900/payments/transfer?step=2&payeeId=pay-1", "/payments/transfer"),
                step with { SubmittingLedTo = "http://127.0.0.1:4900/elsewhere", SubmittingLedToBy = "get" }),
            WithForms(Page("http://127.0.0.1:4900/payments/transfer?step=2", "/payments/transfer"),
                step with { SubmittingLedTo = "http://127.0.0.1:4900/payments/transfer?step=3", SubmittingLedToBy = "get" })
        }));

        var model = System.Text.Json.JsonSerializer.Deserialize<QaNxt.Application.Forms.DiscoveredFormModel>(
            db.ApplicationForms.Single(f => f.IsPresent).ModelJson)!;
        model.SubmittingLedTo.Should().Be("http://127.0.0.1:4900/payments/transfer?step=3");
    }

    [Fact]
    public async Task A_step_the_primary_account_reached_is_not_another_accounts_alone()
    {
        // Defect 271: the customer reached the bank's step two at ?step=2&payeeId=pay-1 and the
        // teller at ?step=2. Recorded as the teller's alone, the step's tests signed in as the
        // teller, who has no payees.
        var (service, db, runId) = Create();

        await service.CompleteAsync(runId, Crawl(new[]
        {
            Page("http://127.0.0.1:4900/payments/transfer?step=2&payeeId=pay-1", "/payments/transfer"),
            Page("http://127.0.0.1:4900/payments/transfer?step=2", "/payments/transfer") with { ReachedAs = "teller duarte" }
        }));

        db.ApplicationPages.Single(p => p.NormalizedUrl == "http://127.0.0.1:4900/payments/transfer?step=2")
            .ReachedAsAccount.Should().BeNull();
    }

    [Fact]
    public async Task A_screen_only_another_account_reached_stays_theirs()
    {
        // Paired: a different step, and a page that names no step, stay the other account's.
        var (service, db, runId) = Create();

        await service.CompleteAsync(runId, Crawl(new[]
        {
            Page("http://127.0.0.1:4900/payments/transfer?step=2&payeeId=pay-1", "/payments/transfer"),
            Page("http://127.0.0.1:4900/payments/transfer?step=3", "/payments/transfer") with { ReachedAs = "teller duarte" },
            Page("http://127.0.0.1:4900/accounts/1001", "/accounts/{id}"),
            Page("http://127.0.0.1:4900/accounts/2001", "/accounts/{id}") with { ReachedAs = "teller duarte" }
        }));

        db.ApplicationPages.Single(p => p.NormalizedUrl.EndsWith("step=3")).ReachedAsAccount.Should().Be("teller duarte");
        db.ApplicationPages.Single(p => p.NormalizedUrl.EndsWith("/2001")).ReachedAsAccount.Should().Be("teller duarte");
    }

    [Fact]
    public async Task Different_forms_on_two_addresses_of_one_route_are_both_kept()
    {
        // Paired: the same route offering two differently shaped forms is two forms.
        var (service, db, runId) = Create();

        await service.CompleteAsync(runId, Crawl(new[]
        {
            WithForms(Page("http://127.0.0.1:4900/patients?q=", "/patients"), SearchForm("name")),
            WithForms(Page("http://127.0.0.1:4900/patients", "/patients"), SearchForm("q"))
        }));

        db.ApplicationForms.Count(f => f.IsPresent).Should().Be(2);
    }

    // ---- harness ----------------------------------------------------------------

    private static DiscoveredElementPayload Link(string name, string href, string testId, string css)
        => new()
        {
            Kind = ElementKind.Link, TagName = "a", AriaRole = "link", AccessibleName = name, Text = name,
            TestId = testId, CssSelector = css, DomPath = "html/body/main/a", IsVisible = true, IsEnabled = true,
            Attributes = new() { ["href"] = href, ["data-testid"] = testId },
            PreferredLocator = new LocatorDescriptor { Strategy = LocatorStrategy.Role, Value = "link", Name = name },
            StabilityScore = 90
        };

    private static DiscoveredElementPayload AccountLink(string name, string href, int row)
        => Link(name, href, "account-link", $"main > table > tbody > tr:nth-of-type({row}) > td:nth-of-type(1) > a");

    private static DiscoveredPagePayload Page(string url, string route, params DiscoveredElementPayload[] elements)
        => new()
        {
            Url = url, NormalizedUrl = url, Route = route, Title = route, Kind = PageKind.Unknown,
            HttpStatus = 200, Elements = elements.ToList()
        };

    private static QaNxt.Application.Forms.DiscoveredFormModel SearchForm(string field)
        => new()
        {
            Key = "search", Name = "Find a patient", Method = "get",
            Fields = new() { new QaNxt.Application.Forms.FormFieldModel { Key = field, Name = field, Label = "Find a patient" } }
        };

    private static DiscoveredPagePayload WithForms(DiscoveredPagePayload page, params QaNxt.Application.Forms.DiscoveredFormModel[] forms)
        => page with { Forms = forms.ToList() };

    private static DiscoveredPagePayload OverviewWith(params DiscoveredElementPayload[] elements)
        => Page(Overview, "/", elements);

    private static DiscoveryCompletionPayload Crawl(DiscoveredPagePayload page) => Crawl(new[] { page });

    private static DiscoveryCompletionPayload Crawl(DiscoveredPagePayload[] pages, params DiscoveredTransitionPayload[] transitions)
        => new()
        {
            Status = "completed", StartedAt = Noon, CompletedAt = Noon.AddMinutes(4),
            WorkerId = "worker-test", Pages = pages.ToList(), Transitions = transitions.ToList()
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
            OrganizationId = OrgId, Name = "Northwind Retail Bank", Key = "NWB"
        };
        var application = new QaNxt.Domain.Applications.Application
        {
            OrganizationId = OrgId, Name = "Northwind Retail Bank",
            BaseUrl = "http://127.0.0.1:4900/", AllowedDomains = "127.0.0.1"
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
