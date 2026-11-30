using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Applications;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Projects;
using QaNxt.Infrastructure.Persistence;
using Xunit;

namespace QaNxt.UnitTests.Applications;

/// <summary>
/// Registering an application, and the settings that decide what a crawl may do to it.
/// </summary>
/// <remarks>
/// The allowlist and the exclusion list are not configuration, they are the boundary of what
/// this product is permitted to touch. A mistake in either sends a crawler at somebody else's
/// system, or opens a sign-out or a delete link on the system it was pointed at — and the only
/// record would be the damage.
///
/// One such mistake already shipped and is in the file's own remarks: clearing the exclusion
/// field in the console stored an empty list, because <c>""?.Trim()</c> is <c>""</c> and the
/// <c>??</c> that was meant to supply the default never fired. Nothing had tested it. This file
/// is where that class of thing gets caught.
/// </remarks>
public class ApplicationServiceTests
{
    private static readonly Guid OrgId = Guid.Parse("33333333-3333-3333-3333-333333333333");
    private static readonly Guid UserId = Guid.Parse("44444444-4444-4444-4444-444444444444");

    private sealed class TestTenantContext : ITenantContext
    {
        private int _depth;
        public Guid? OrganizationId { get; private set; } = OrgId;
        public bool IsSystemContext => _depth > 0;
        public void SetOrganization(Guid organizationId) => OrganizationId = organizationId;
        public IDisposable EnterSystemContext(string reason) { _depth++; return new Scope(() => _depth--); }
        private sealed class Scope(Action onDispose) : IDisposable { public void Dispose() => onDispose(); }
    }

    private sealed class FixedClock : IClock
    {
        public DateTimeOffset UtcNow => new(2026, 11, 30, 9, 0, 0, TimeSpan.Zero);
    }

    private sealed class TestCurrentUser : ICurrentUser
    {
        public Guid? UserId { get; init; } = ApplicationServiceTests.UserId;
        public Guid? OrganizationId { get; init; } = OrgId;
        public string? Email => "tester@qanxt.test";
        public bool IsAuthenticated => UserId is not null;
        public IReadOnlySet<string> Permissions => new HashSet<string>();
        public bool HasPermission(string permission) => true;
        public string? CorrelationId => null;
    }

    /// <summary>Reversible and obvious, so a test can see what was stored without decrypting.</summary>
    private sealed class PlainProtector : ISecretProtector
    {
        public string Protect(string plaintext) => "protected:" + plaintext;
        public string Unprotect(string ciphertext) => ciphertext["protected:".Length..];
        public bool TryUnprotect(string ciphertext, out string plaintext)
        {
            if (ciphertext.StartsWith("protected:", StringComparison.Ordinal))
            {
                plaintext = Unprotect(ciphertext);
                return true;
            }
            plaintext = string.Empty;
            return false;
        }
    }

    /// <summary>Records what was audited. "The crawler may now click controls on this system" is
    /// a decision somebody has to be able to find without reading a diff.</summary>
    private sealed class RecordingAudit : IAuditLogger
    {
        public List<(AuditAction Action, string Summary)> Entries { get; } = new();

        public Task LogAsync(AuditAction action, string entityType, Guid? entityId, string summary,
            object? changes = null, bool succeeded = true, Guid? organizationId = null,
            Guid? projectId = null, Guid? userId = null, string? userEmail = null,
            CancellationToken ct = default)
        {
            Entries.Add((action, summary));
            return Task.CompletedTask;
        }
    }

    /// <summary>Stands in for the deployment's global policy. Refuses whatever host it is told to.</summary>
    private sealed class TestTargetPolicy : ITargetPolicy
    {
        public HashSet<string> Forbidden { get; } = new(StringComparer.OrdinalIgnoreCase);
        public bool AllowPrivateNetworks => true;
        public List<(string Url, IReadOnlyCollection<string> Allowlist)> Asked { get; } = new();

        public bool IsAllowed(string url, IReadOnlyCollection<string> applicationAllowlist, out string reason)
        {
            Asked.Add((url, applicationAllowlist));
            var host = Uri.TryCreate(url, UriKind.Absolute, out var uri) ? uri.Host : url;
            if (Forbidden.Contains(host))
            {
                reason = $"{host} is not on the deployment's target list.";
                return false;
            }
            reason = string.Empty;
            return true;
        }
    }

    private sealed class Harness
    {
        public QaNxtDbContext Db { get; }
        public Project Project { get; }
        public ApplicationService Service { get; }
        public RecordingAudit Audit { get; } = new();
        public TestTargetPolicy Policy { get; } = new();

        public Harness(ICurrentUser? user = null)
        {
            var tenant = new TestTenantContext();
            var options = new DbContextOptionsBuilder<QaNxtDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString())
                .ConfigureWarnings(w => w.Ignore(
                    Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning))
                .Options;
            Db = new QaNxtDbContext(options, tenant, new FixedClock());

            Project = new Project { OrganizationId = OrgId, Name = "Freight", Key = "FR" };
            using (tenant.EnterSystemContext("seed"))
            {
                Db.Projects.Add(Project);
                Db.SaveChanges();
            }

            Service = new ApplicationService(Db, user ?? new TestCurrentUser(), new PlainProtector(),
                new FixedClock(), Audit, Policy, NullLogger<ApplicationService>.Instance);
        }

        public CreateApplicationRequest Request(
            string baseUrl = "https://freight.test",
            string? allowedDomains = null, string? excludedPaths = null, string? loginUrl = null,
            int? depth = null, int? pages = null, int? actions = null, int? timeout = null,
            string? interactionMode = null, bool? allowStateChanging = null,
            string? seedUrls = null, ApplicationCredentials? credentials = null,
            string name = "Meridian Freight", string? businessRules = null)
            => new(Project.Id, name, baseUrl, null, allowedDomains, excludedPaths,
                depth, pages, actions, timeout, AuthenticationStrategy.FormLogin, loginUrl, null,
                credentials, null, interactionMode, allowStateChanging, seedUrls, null, businessRules);
    }

    // ---- the allowlist: what the crawler may reach ------------------------------------

    [Fact]
    public async Task The_base_urls_own_host_is_always_allowed()
    {
        // Otherwise a caller could lock the platform out of the application it was just asked
        // to test, and the failure would look like the application being unreachable.
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request(allowedDomains: null));

        created.IsSuccess.Should().BeTrue();
        created.Value!.AllowedDomains.Should().Be("freight.test");
    }

    [Fact]
    public async Task Hosts_the_owner_asks_for_are_added_to_the_base_urls_own()
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(
            harness.Request(allowedDomains: "api.freight.test, cdn.freight.test"));

        created.Value!.AllowedDomains.Should().Be("freight.test,api.freight.test,cdn.freight.test");
    }

    [Fact]
    public async Task A_host_listed_twice_in_any_case_is_stored_once()
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(
            harness.Request(allowedDomains: "API.Freight.test,api.freight.test,freight.test"));

        created.Value!.AllowedDomains.Should().Be("freight.test,api.freight.test");
    }

    [Fact]
    public async Task Blank_entries_and_stray_spaces_in_the_list_are_dropped()
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(
            harness.Request(allowedDomains: " api.freight.test , , ,  cdn.freight.test "));

        created.Value!.AllowedDomains.Should().Be("freight.test,api.freight.test,cdn.freight.test");
    }

    [Fact]
    public async Task ParseAllowlist_widens_by_exactly_the_origins_it_is_given_and_no_wildcard()
    {
        var list = ApplicationService.ParseAllowlist(
            "cdn.freight.test", "https://freight.test", "https://api.freight.test/v1");

        list.Should().Equal("freight.test", "api.freight.test", "cdn.freight.test");
    }

    [Fact]
    public async Task ParseAllowlist_ignores_an_extra_url_that_is_not_a_url()
    {
        var list = ApplicationService.ParseAllowlist(null, "https://freight.test", "", "not a url");

        list.Should().Equal("freight.test");
    }

    [Fact]
    public async Task A_base_url_the_deployment_forbids_is_refused_before_anything_is_stored()
    {
        var harness = new Harness();
        harness.Policy.Forbidden.Add("freight.test");

        var created = await harness.Service.CreateAsync(harness.Request());

        created.IsSuccess.Should().BeFalse();
        created.Error!.Message.Should().Contain("The base URL is not permitted");
        created.Error.Message.Should().Contain("not on the deployment's target list");
        (await harness.Db.Applications.CountAsync()).Should().Be(0);
    }

    [Fact]
    public async Task A_login_url_the_deployment_forbids_is_refused_even_when_the_base_url_is_fine()
    {
        // A sign-in page on another origin is the ordinary shape of a federated login, so it is
        // checked in its own right rather than assumed to be covered by the base URL.
        var harness = new Harness();
        harness.Policy.Forbidden.Add("sso.elsewhere.test");

        var created = await harness.Service.CreateAsync(
            harness.Request(loginUrl: "https://sso.elsewhere.test/login"));

        created.IsSuccess.Should().BeFalse();
        created.Error!.Message.Should().Contain("The login URL is not permitted");
    }

    [Fact]
    public async Task The_policy_is_asked_with_the_applications_own_allowlist_in_hand()
    {
        var harness = new Harness();
        await harness.Service.CreateAsync(harness.Request(allowedDomains: "api.freight.test"));

        harness.Policy.Asked.Should().NotBeEmpty();
        harness.Policy.Asked[0].Allowlist.Should().Contain("freight.test").And.Contain("api.freight.test");
    }

    // ---- the exclusion list: what the crawler must never open -------------------------

    [Fact]
    public async Task With_nothing_chosen_the_default_exclusions_are_stored()
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request(excludedPaths: null));

        created.Value!.ExcludedPaths.Should().Be(ApplicationService.DefaultExcludedPaths);
        created.Value.ExcludedPaths.Should().Contain("/logout");
    }

    [Fact]
    public async Task An_empty_exclusion_list_means_nothing_was_chosen_and_not_exclude_nothing()
    {
        // The shipped bug: clearing the field in the console stored an empty list and silently
        // dropped the only thing stopping a crawl from opening sign-out or a delete link.
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request(excludedPaths: ""));

        created.Value!.ExcludedPaths.Should().Be(ApplicationService.DefaultExcludedPaths);
    }

    [Fact]
    public async Task A_whitespace_only_exclusion_list_also_means_nothing_was_chosen()
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request(excludedPaths: "   "));

        created.Value!.ExcludedPaths.Should().Be(ApplicationService.DefaultExcludedPaths);
    }

    [Fact]
    public async Task Clearing_the_exclusion_list_on_an_edit_restores_the_default_rather_than_emptying_it()
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request(excludedPaths: "/danger"));
        created.Value!.ExcludedPaths.Should().Be("/danger");

        var updated = await harness.Service.UpdateAsync(created.Value.Id, new UpdateApplicationRequest(
            null, null, null, null, ExcludedPaths: "", null, null, null, null,
            null, null, null, null));

        updated.Value!.ExcludedPaths.Should().Be(ApplicationService.DefaultExcludedPaths);
    }

    [Fact]
    public async Task The_owners_own_exclusions_are_kept_as_written()
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(
            harness.Request(excludedPaths: "/logout,/admin/purge,/cancel"));

        created.Value!.ExcludedPaths.Should().Be("/logout,/admin/purge,/cancel");
    }

    // ---- the budget: what a crawl is allowed to spend --------------------------------

    [Theory]
    [InlineData(0, null, null, null, "crawl depth")]
    [InlineData(11, null, null, null, "crawl depth")]
    [InlineData(null, 0, null, null, "page budget")]
    [InlineData(null, 1001, null, null, "page budget")]
    [InlineData(null, null, 0, null, "action budget")]
    [InlineData(null, null, 10001, null, "action budget")]
    [InlineData(null, null, null, 29, "exploration timeout")]
    [InlineData(null, null, null, 7201, "exploration timeout")]
    public async Task A_budget_outside_its_range_is_refused_and_says_which(
        int? depth, int? pages, int? actions, int? timeout, string expected)
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(
            harness.Request(depth: depth, pages: pages, actions: actions, timeout: timeout));

        created.IsSuccess.Should().BeFalse();
        created.Error!.Message.Should().Contain(expected);
    }

    [Theory]
    [InlineData(1, 1, 1, 30)]
    [InlineData(10, 1000, 10_000, 7200)]
    public async Task Each_budget_is_accepted_at_both_ends_of_its_range(
        int depth, int pages, int actions, int timeout)
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(
            harness.Request(depth: depth, pages: pages, actions: actions, timeout: timeout));

        created.IsSuccess.Should().BeTrue();
        created.Value!.MaxCrawlDepth.Should().Be(depth);
        created.Value.MaxPages.Should().Be(pages);
        created.Value.MaxActions.Should().Be(actions);
        created.Value.ExplorationTimeoutSeconds.Should().Be(timeout);
    }

    [Fact]
    public async Task With_no_budget_given_the_defaults_are_stored()
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request());

        created.Value!.MaxCrawlDepth.Should().Be(3);
        created.Value.MaxPages.Should().Be(50);
        created.Value.MaxActions.Should().Be(400);
    }

    // ---- how much a crawl may interact ----------------------------------------------

    [Theory]
    [InlineData("links")]
    [InlineData("navigation")]
    [InlineData("interactive")]
    [InlineData("INTERACTIVE")]
    [InlineData(" navigation ")]
    public async Task Every_real_interaction_mode_is_accepted_however_it_is_typed(string mode)
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request(interactionMode: mode));

        created.IsSuccess.Should().BeTrue();
        created.Value!.InteractionMode.Should().Be(mode.Trim().ToLowerInvariant());
    }

    [Fact]
    public async Task An_unknown_interaction_mode_is_refused_rather_than_quietly_downgraded()
    {
        // Silently treating "aggressive" as "links" would look exactly like the setting working.
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request(interactionMode: "aggressive"));

        created.IsSuccess.Should().BeFalse();
        created.Error!.Message.Should().Contain("not a crawl interaction mode");
        created.Error.Message.Should().Contain("links, navigation or interactive");
    }

    [Fact]
    public async Task With_no_mode_given_a_crawl_follows_links_only()
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request());

        created.Value!.InteractionMode.Should().Be("links");
        created.Value.AllowStateChangingClicks.Should().BeFalse();
    }

    [Fact]
    public async Task Permitting_a_crawl_to_click_leaves_a_trail_naming_what_it_may_do()
    {
        var harness = new Harness();
        await harness.Service.CreateAsync(
            harness.Request(interactionMode: "interactive", allowStateChanging: true));

        var entry = harness.Audit.Entries.Should()
            .Contain(e => e.Action == AuditAction.ConfigurationChanged
                       && e.Summary.Contains("may click any control")).And.Subject;
        harness.Audit.Entries.Should().Contain(e => e.Summary.Contains("including form submits"));
    }

    [Fact]
    public async Task A_links_only_crawl_writes_no_interaction_entry_because_it_is_the_default()
    {
        var harness = new Harness();
        await harness.Service.CreateAsync(harness.Request());

        harness.Audit.Entries.Should().NotContain(e => e.Summary.Contains("may follow links only"));
    }

    // ---- seed urls ------------------------------------------------------------------

    [Fact]
    public async Task Seed_urls_pasted_across_lines_are_tidied_into_one_line()
    {
        // People paste these from a browser, a spreadsheet or a sitemap.
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request(
            seedUrls: "https://freight.test/a\nhttps://freight.test/b\r\n\n  https://freight.test/c  "));

        created.Value!.SeedUrls.Should()
            .Be("https://freight.test/a,https://freight.test/b,https://freight.test/c");
    }

    [Fact]
    public async Task A_seed_url_listed_twice_is_stored_once_because_it_is_not_two_routes()
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request(
            seedUrls: "https://freight.test/a,https://FREIGHT.test/a,https://freight.test/b"));

        created.Value!.SeedUrls.Should().Be("https://freight.test/a,https://freight.test/b");
    }

    [Fact]
    public async Task No_seed_urls_stores_an_empty_list()
    {
        var harness = new Harness();
        (await harness.Service.CreateAsync(harness.Request())).Value!.SeedUrls.Should().BeEmpty();
    }

    // ---- who may register one, and against what ------------------------------------

    [Fact]
    public async Task An_unauthenticated_caller_registers_nothing()
    {
        var harness = new Harness(new TestCurrentUser { UserId = null, OrganizationId = null });

        var created = await harness.Service.CreateAsync(harness.Request());

        created.IsSuccess.Should().BeFalse();
        (await harness.Db.Applications.CountAsync()).Should().Be(0);
    }

    [Fact]
    public async Task A_project_that_does_not_exist_is_reported_as_not_found()
    {
        var harness = new Harness();
        var request = harness.Request() with { ProjectId = Guid.NewGuid() };

        var created = await harness.Service.CreateAsync(request);

        created.IsSuccess.Should().BeFalse();
        created.Error!.Message.Should().Contain("project");
    }

    [Fact]
    public async Task An_application_with_no_name_is_refused()
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request(name: "   "));

        created.IsSuccess.Should().BeFalse();
        created.Error!.Message.Should().Contain("name is required");
    }

    [Fact]
    public async Task Getting_an_application_that_does_not_exist_is_not_found()
    {
        var harness = new Harness();
        (await harness.Service.GetAsync(Guid.NewGuid())).IsSuccess.Should().BeFalse();
    }

    // ---- one-time codes -------------------------------------------------------------
    //
    // Checked through CreateAsync rather than against the validator directly: what matters is
    // that a setting which cannot work is refused before it is stored, not that a private
    // method returns a string. Stored and then failing at the first sign-in is the bad outcome,
    // because there it reads as the application rejecting the credentials.

    [Theory]
    [InlineData("12", "4 to 10 letters or digits")]
    [InlineData("12345678901", "4 to 10 letters or digits")]
    [InlineData("12-456", "4 to 10 letters or digits")]
    public async Task A_fixed_code_that_cannot_work_is_refused_before_it_is_stored(
        string value, string expected)
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request(
            credentials: new ApplicationCredentials("tester", "secret", null, null, "fixed", value)));

        created.IsSuccess.Should().BeFalse();
        created.Error!.Message.Should().Contain(expected);
        (await harness.Db.Applications.CountAsync()).Should().Be(0);
    }

    [Fact]
    public async Task A_fixed_code_of_the_right_shape_is_accepted()
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request(
            credentials: new ApplicationCredentials("tester", "secret", null, null, "fixed", "123456")));

        created.IsSuccess.Should().BeTrue();
        created.Value!.HasCredentials.Should().BeTrue();
    }

    [Theory]
    [InlineData("123456")]
    [InlineData("JBSWY3DPEHPK3PX")]
    public async Task An_authenticator_secret_that_is_not_base32_and_long_enough_is_refused(string value)
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request(
            credentials: new ApplicationCredentials("tester", "secret", null, null, "totp", value)));

        created.IsSuccess.Should().BeFalse();
        created.Error!.Message.Should().Contain("base32 key");
        created.Error.Message.Should().Contain("not a code from the app");
    }

    [Theory]
    [InlineData("JBSWY3DPEHPK3PXP")]
    [InlineData("JBSW Y3DP EHPK 3PXP")]
    [InlineData("JBSWY3DPEHPK3PXP====")]
    public async Task An_authenticator_secret_is_accepted_however_it_was_copied(string value)
    {
        // Authenticator setup screens show these spaced, and some are base32-padded.
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request(
            credentials: new ApplicationCredentials("tester", "secret", null, null, "totp", value)));

        created.IsSuccess.Should().BeTrue();
    }

    [Theory]
    [InlineData(null)]
    [InlineData("none")]
    [InlineData("  NONE  ")]
    public async Task A_mode_of_none_or_nothing_at_all_needs_no_value(string? mode)
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request(
            credentials: new ApplicationCredentials("tester", "secret", null, null, mode, null)));

        created.IsSuccess.Should().BeTrue();
    }

    [Fact]
    public async Task A_mode_that_is_not_one_of_the_three_is_refused()
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request(
            credentials: new ApplicationCredentials("tester", "secret", null, null, "sms", "123456")));

        created.IsSuccess.Should().BeFalse();
        created.Error!.Message.Should().Contain("must be none, fixed or totp");
    }

    [Theory]
    [InlineData("fixed", "Enter the fixed one-time code")]
    [InlineData("totp", "Enter the authenticator secret")]
    public async Task A_new_application_must_supply_the_code_its_mode_needs(string mode, string expected)
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request(
            credentials: new ApplicationCredentials("tester", "secret", null, null, mode, null)));

        created.IsSuccess.Should().BeFalse();
        created.Error!.Message.Should().Contain(expected);
    }

    [Theory]
    [InlineData("fixed")]
    [InlineData("totp")]
    public async Task On_an_edit_a_blank_code_means_leave_the_stored_one_alone(string mode)
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request(
            credentials: new ApplicationCredentials("tester", "secret", null, null,
                mode, mode == "fixed" ? "123456" : "JBSWY3DPEHPK3PXP")));
        created.IsSuccess.Should().BeTrue();

        var updated = await harness.Service.UpdateAsync(created.Value!.Id, new UpdateApplicationRequest(
            null, null, null, null, null, null, null, null, null, null, null, null,
            Credentials: new ApplicationCredentials(null, null, null, null, mode, "")));

        updated.IsSuccess.Should().BeTrue();
        updated.Value!.HasCredentials.Should().BeTrue();
    }

    // ---- business rules the owner states -------------------------------------------

    [Fact]
    public async Task A_rules_file_is_stored_and_its_rules_counted()
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request(businessRules: """
            rule SURCHARGE_ON_NET
              on     /billing/invoices/{id}
              expect fuelSurcharge == invoiceNet * 0.115
            rule DUTY
              on     /customs/declarations/{id}
              expect valueForDuty == goodsValue + freightCost
            """));

        created.Value!.BusinessRuleCount.Should().Be(2);
        created.Value.BusinessRulesUnreadable.Should().Be(0);
    }

    [Fact]
    public async Task A_rule_the_reader_cannot_complete_is_counted_separately_rather_than_ignored()
    {
        // A rules file whose every block is incomplete is the one state in which the whole
        // capability silently does nothing, so the count travels with the configuration.
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request(businessRules: """
            rule GOOD
              on     /a
              expect a == b
            rule NO_SCREEN
              expect c == d
            """));

        created.Value!.BusinessRuleCount.Should().Be(1);
        created.Value.BusinessRulesUnreadable.Should().Be(1);
    }

    [Fact]
    public async Task With_no_rules_file_the_counts_are_zero_rather_than_absent()
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request());

        created.Value!.BusinessRuleCount.Should().Be(0);
        created.Value.BusinessRulesUnreadable.Should().Be(0);
    }

    [Fact]
    public async Task Setting_rules_on_an_edit_leaves_a_trail_saying_how_many
        ()
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(harness.Request());

        await harness.Service.UpdateAsync(created.Value!.Id, new UpdateApplicationRequest(
            null, null, null, null, null, null, null, null, null, null, null, null, null,
            BusinessRules: "rule R\n on /a\n expect a == b"));

        harness.Audit.Entries.Should().Contain(e => e.Summary.Contains("Business rules set")
                                                 && e.Summary.Contains("1 rule(s)"));
    }

    [Fact]
    public async Task Clearing_the_rules_leaves_a_trail_too_because_checks_stop_running()
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(
            harness.Request(businessRules: "rule R\n on /a\n expect a == b"));

        var updated = await harness.Service.UpdateAsync(created.Value!.Id, new UpdateApplicationRequest(
            null, null, null, null, null, null, null, null, null, null, null, null, null,
            BusinessRules: "  "));

        updated.Value!.BusinessRuleCount.Should().Be(0);
        harness.Audit.Entries.Should().Contain(e => e.Summary.Contains("Business rules cleared"));
    }

    [Fact]
    public async Task Leaving_the_rules_out_of_an_edit_keeps_what_was_there()
    {
        var harness = new Harness();
        var created = await harness.Service.CreateAsync(
            harness.Request(businessRules: "rule R\n on /a\n expect a == b"));

        var updated = await harness.Service.UpdateAsync(created.Value!.Id, new UpdateApplicationRequest(
            Name: "Renamed", null, null, null, null, null, null, null, null,
            null, null, null, null));

        updated.Value!.Name.Should().Be("Renamed");
        updated.Value.BusinessRuleCount.Should().Be(1);
    }
}
