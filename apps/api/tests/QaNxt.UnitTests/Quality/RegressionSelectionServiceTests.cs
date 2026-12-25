using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Quality;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Projects;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;
using Xunit;

namespace QaNxt.UnitTests.Quality;

/// <summary>
/// Choosing which tests a change needs.
/// </summary>
/// <remarks>
/// The safety property matters more than the optimisation, and it only ever fails in one
/// direction. A selector that narrows wrongly produces a green pipeline that did not run the
/// test which would have caught the defect, and nobody finds out until production. There is no
/// symmetric failure: narrowing too little costs minutes of machine time.
///
/// So almost every test here asks the same question in a different shape — can this service be
/// made to return nothing, or to leave out a test the change reaches? The service is built to
/// fail towards running more, and the three fallbacks that implement that (unknown impact runs
/// everything, nothing above the bar runs the smoke set, no smoke set runs everything) are the
/// ones worth holding down, because each is the code path nobody exercises by hand.
/// </remarks>
public class RegressionSelectionServiceTests
{
    private static readonly Guid OrgId = Guid.Parse("77777777-7777-7777-7777-777777777777");
    private static readonly DateTimeOffset Now = new(2026, 11, 30, 12, 0, 0, TimeSpan.Zero);

    private sealed class TestTenantContext : ITenantContext
    {
        private int _depth;
        public Guid? OrganizationId { get; private set; } = OrgId;
        public bool IsSystemContext => _depth > 0;
        public void SetOrganization(Guid organizationId) => OrganizationId = organizationId;
        public IDisposable EnterSystemContext(string reason) { _depth++; return new Scope(() => _depth--); }
        private sealed class Scope(Action onDispose) : IDisposable { public void Dispose() => onDispose(); }
    }

    private sealed class FixedClock : IClock { public DateTimeOffset UtcNow => Now; }

    private sealed class Harness
    {
        public QaNxtDbContext Db { get; }
        public Project Project { get; }
        public RegressionSelectionService Service { get; }
        private readonly TestTenantContext _tenant;

        public Harness()
        {
            _tenant = new TestTenantContext();
            var options = new DbContextOptionsBuilder<QaNxtDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString())
                .ConfigureWarnings(w => w.Ignore(
                    Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning))
                .Options;
            Db = new QaNxtDbContext(options, _tenant, new FixedClock());

            Project = new Project { OrganizationId = OrgId, Name = "Freight", Key = "FR" };
            using (_tenant.EnterSystemContext("seed"))
            {
                Db.Projects.Add(Project);
                Db.SaveChanges();
            }

            Service = new RegressionSelectionService(Db, new FixedClock(),
                NullLogger<RegressionSelectionService>.Instance);
        }

        /// <summary>A test case, with the routes its steps drive — which is what the selector
        /// reads, rather than a tag claiming what the test covers.</summary>
        public Harness WithTest(string reference, string? route = null, string? tags = null,
            TestPriority priority = TestPriority.Medium, RiskLevel risk = RiskLevel.Medium,
            string? apiPath = null, bool enabled = true, DateTimeOffset? lastExecutedAt = null,
            int executionCount = 10, int failCount = 0)
        {
            var testCase = new TestCase
            {
                OrganizationId = OrgId, ProjectId = Project.Id,
                Reference = reference, Name = reference, Tags = tags ?? string.Empty,
                Priority = priority, Risk = risk, IsEnabled = enabled,
                ExecutionCount = executionCount, FailCount = failCount,
                LastExecutedAt = lastExecutedAt ?? Now.AddHours(-1)
            };
            using (_tenant.EnterSystemContext("seed"))
            {
                Db.TestCases.Add(testCase);
                if (route is not null)
                {
                    Db.TestSteps.Add(new TestStep
                    {
                        OrganizationId = OrgId, TestCaseId = testCase.Id, Order = 1,
                        Description = $"Open {route}", Action = BrowserActionType.Navigate, Url = route
                    });
                }
                if (apiPath is not null)
                {
                    Db.TestSteps.Add(new TestStep
                    {
                        OrganizationId = OrgId, TestCaseId = testCase.Id, Order = 2,
                        Description = $"Call {apiPath}", Action = BrowserActionType.ApiRequest,
                        ApiRequestJson = $"{{\"method\":\"GET\",\"path\":\"{apiPath}\"}}"
                    });
                }
                Db.SaveChanges();
            }
            return this;
        }

        public Harness WithRule(string pattern, ImpactKind kind, string value = "")
        {
            using (_tenant.EnterSystemContext("seed"))
            {
                Db.ChangeImpactRules.Add(new ChangeImpactRule
                {
                    OrganizationId = OrgId, ProjectId = Project.Id,
                    PathPattern = pattern, Kind = kind, Value = value, IsEnabled = true
                });
                Db.SaveChanges();
            }
            return this;
        }

        private Domain.Applications.Application? _app;
        private readonly Dictionary<string, Guid> _pages = new();

        /// <summary>SAN-006: a navigation discovery recorded, from one page to another.</summary>
        public Harness WithHop(string from, string to)
        {
            using (_tenant.EnterSystemContext("seed"))
            {
                if (_app is null)
                {
                    _app = new Domain.Applications.Application { OrganizationId = OrgId, ProjectId = Project.Id, Name = "Freight", BaseUrl = "http://freight.test" };
                    Db.Applications.Add(_app);
                }
                Guid Page(string route)
                {
                    if (_pages.TryGetValue(route, out var id)) return id;
                    var page = new Domain.Applications.ApplicationPage { OrganizationId = OrgId, ApplicationId = _app.Id, Route = route, Url = "http://freight.test" + route };
                    Db.ApplicationPages.Add(page);
                    return _pages[route] = page.Id;
                }
                Db.PageTransitions.Add(new Domain.Applications.PageTransition
                    { OrganizationId = OrgId, ApplicationId = _app.Id, FromPageId = Page(from), ToPageId = Page(to) });
                Db.SaveChanges();
            }
            return this;
        }

        /// <summary>SAN-007: the owner's business rules for the application, with its mapped pages.</summary>
        public Harness WithRules(string businessRules, params string[] mappedRoutes)
        {
            using (_tenant.EnterSystemContext("seed"))
            {
                if (_app is null)
                {
                    _app = new Domain.Applications.Application { OrganizationId = OrgId, ProjectId = Project.Id, Name = "Freight", BaseUrl = "http://freight.test" };
                    Db.Applications.Add(_app);
                }
                _app.BusinessRules = businessRules;
                foreach (var route in mappedRoutes.Where(r => !_pages.ContainsKey(r)))
                {
                    var page = new Domain.Applications.ApplicationPage { OrganizationId = OrgId, ApplicationId = _app.Id, Route = route, Url = "http://freight.test" + route };
                    Db.ApplicationPages.Add(page);
                    _pages[route] = page.Id;
                }
                Db.SaveChanges();
            }
            return this;
        }

        public Task<Result<RegressionSelection>> Select(
            RegressionMode mode = RegressionMode.Impacted,
            string[]? changed = null, int? maxTests = null, int? minScore = null,
            string[]? includeTags = null, string[]? excludeTags = null)
            => Service.SelectAsync(new RegressionSelectionRequest(
                Project.Id, null, changed, mode, maxTests, minScore, includeTags, excludeTags));
    }

    // ---- it must never return nothing -----------------------------------------------

    [Fact]
    public async Task A_change_it_cannot_map_to_anything_runs_the_whole_suite_and_says_why()
    {
        // An empty impact set is not "no tests needed". It is "nobody knows what this change
        // reaches", and a narrowed run returning no tests reads to a pipeline as a pass.
        var result = await new Harness()
            .WithTest("T-1", route: "/accounts")
            .WithTest("T-2", route: "/invoices")
            .Select(changed: new[] { "README.md" });

        result.IsSuccess.Should().BeTrue();
        result.Value!.Mode.Should().Be(RegressionMode.Full);
        result.Value.FellBackToFull.Should().BeTrue();
        result.Value.SelectedCount.Should().Be(2);
        result.Value.Notes.Should().Contain(n => n.Contains("a guess that returns no tests reads as a pass"));
    }

    [Fact]
    public async Task A_rule_marking_a_change_as_touching_everything_runs_the_whole_suite()
    {
        var result = await new Harness()
            .WithTest("T-1", route: "/accounts")
            .WithTest("T-2", route: "/invoices")
            .WithRule("src/shared/**", ImpactKind.Everything)
            .Select(changed: new[] { "src/shared/http.ts" });

        result.Value!.Mode.Should().Be(RegressionMode.Full);
        result.Value.SelectedCount.Should().Be(2);
        // Not a fallback: a rule said so, which is a decision rather than an absence of one.
        result.Value.FellBackToFull.Should().BeFalse();
        result.Value.Notes.Should().Contain(n => n.Contains("affecting everything"));
    }

    [Fact]
    public async Task When_nothing_scores_above_the_bar_the_smoke_set_runs_instead_of_nothing()
    {
        var result = await new Harness()
            .WithTest("T-1", route: "/accounts", tags: "smoke")
            .WithTest("T-2", route: "/invoices")
            .WithRule("src/pages/orders/**", ImpactKind.Route, "/orders")
            .Select(changed: new[] { "src/pages/orders/list.tsx" }, minScore: 100);

        result.IsSuccess.Should().BeTrue();
        result.Value!.Mode.Should().Be(RegressionMode.Smoke);
        result.Value.Selected.Select(t => t.Reference).Should().Equal("T-1");
        result.Value.Notes.Should().Contain(n => n.Contains("smoke set was selected instead of nothing"));
    }

    [Fact]
    public async Task With_no_smoke_set_either_the_whole_suite_runs_and_the_gap_is_named()
    {
        // The last fallback. Nobody exercises this path by hand, and it is the one standing
        // between a misconfigured project and a pipeline that tests nothing.
        var result = await new Harness()
            .WithTest("T-1", route: "/accounts")
            .WithTest("T-2", route: "/invoices")
            .WithRule("src/pages/orders/**", ImpactKind.Route, "/orders")
            .Select(changed: new[] { "src/pages/orders/list.tsx" }, minScore: 100);

        result.Value!.Mode.Should().Be(RegressionMode.Full);
        result.Value.FellBackToFull.Should().BeTrue();
        result.Value.SelectedCount.Should().Be(2);
        result.Value.Notes.Should().Contain(n => n.Contains("has no smoke tests"));
        result.Value.Notes.Should().Contain(n => n.Contains("Tag the tests that must always run"));
    }

    [Fact]
    public async Task A_project_with_no_enabled_tests_is_an_error_rather_than_an_empty_success()
    {
        // "There were no tests" and "the tests passed" are different answers.
        var result = await new Harness()
            .WithTest("T-1", route: "/accounts", enabled: false)
            .Select(mode: RegressionMode.Full);

        result.IsSuccess.Should().BeFalse();
        result.Error!.Message.Should().Contain("would report success without testing anything");
    }

    [Fact]
    public async Task A_smoke_run_on_a_project_with_no_smoke_tests_is_an_error_naming_the_tags()
    {
        var result = await new Harness()
            .WithTest("T-1", route: "/accounts")
            .Select(mode: RegressionMode.Smoke);

        result.IsSuccess.Should().BeFalse();
        result.Error!.Message.Should().Contain("no smoke tests");
        result.Error.Message.Should().Contain("smoke");
        result.Error.Message.Should().Contain("critical");
        result.Error.Message.Should().Contain("always");
    }

    [Fact]
    public async Task A_tag_filter_that_matches_nothing_is_an_error_rather_than_an_empty_run()
    {
        var result = await new Harness()
            .WithTest("T-1", route: "/accounts", tags: "billing")
            .Select(mode: RegressionMode.Full, includeTags: new[] { "nonexistent" });

        result.IsSuccess.Should().BeFalse();
        result.Error!.Message.Should().Contain("No enabled tests matched");
    }

    [Fact]
    public async Task A_project_that_does_not_exist_is_not_found()
    {
        var harness = new Harness();
        var result = await harness.Service.SelectAsync(
            new RegressionSelectionRequest(Guid.NewGuid()));

        result.IsSuccess.Should().BeFalse();
    }

    // ---- a test the change reaches is always selected -------------------------------

    [Fact]
    public async Task A_test_whose_route_the_change_reaches_is_selected_and_the_others_are_not()
    {
        var result = await new Harness()
            .WithTest("T-ORDERS", route: "/orders")
            .WithTest("T-ACCOUNTS", route: "/accounts")
            .WithRule("src/pages/orders/**", ImpactKind.Route, "/orders")
            .Select(changed: new[] { "src/pages/orders/list.tsx" });

        result.Value!.Mode.Should().Be(RegressionMode.Impacted);
        result.Value.Selected.Select(t => t.Reference).Should().Contain("T-ORDERS");
        result.Value.Selected.Should().OnlyContain(t => t.Reference == "T-ORDERS");
    }

    [Fact]
    public async Task A_test_calling_an_endpoint_the_change_reaches_is_selected()
    {
        var result = await new Harness()
            .WithTest("T-API", apiPath: "/api/orders/42")
            .WithTest("T-OTHER", route: "/accounts")
            .WithRule("src/api/orders/**", ImpactKind.ApiEndpoint, "/api/orders/{id}")
            .Select(changed: new[] { "src/api/orders/handler.ts" });

        result.Value!.Selected.Select(t => t.Reference).Should().Contain("T-API");
    }

    [Fact]
    public async Task A_rule_naming_a_test_outright_selects_that_test()
    {
        var result = await new Harness()
            .WithTest("T-1", route: "/accounts")
            .WithTest("T-2", route: "/invoices")
            .WithRule("db/migrations/**", ImpactKind.TestCase, "T-2")
            .Select(changed: new[] { "db/migrations/0042.sql" });

        result.Value!.Selected.Select(t => t.Reference).Should().Equal("T-2");
    }

    [Fact]
    public async Task A_rule_naming_a_tag_selects_the_tests_carrying_it()
    {
        var result = await new Harness()
            .WithTest("T-1", route: "/accounts", tags: "billing")
            .WithTest("T-2", route: "/invoices", tags: "fleet")
            .WithRule("src/billing/**", ImpactKind.Tag, "billing")
            .Select(changed: new[] { "src/billing/invoice.ts" });

        result.Value!.Selected.Select(t => t.Reference).Should().Equal("T-1");
    }

    [Fact]
    public async Task A_test_the_project_always_runs_is_selected_whatever_the_change_touched()
    {
        var result = await new Harness()
            .WithTest("T-ORDERS", route: "/orders")
            .WithTest("T-SMOKE", route: "/health", tags: "smoke")
            .WithRule("src/pages/orders/**", ImpactKind.Route, "/orders")
            .Select(changed: new[] { "src/pages/orders/list.tsx" });

        result.Value!.Selected.Select(t => t.Reference)
            .Should().BeEquivalentTo("T-ORDERS", "T-SMOKE");
    }

    [Theory]
    [InlineData("smoke")]
    [InlineData("critical")]
    [InlineData("always")]
    [InlineData("SMOKE")]
    public async Task Every_always_run_tag_is_honoured_however_it_is_cased(string tag)
    {
        var result = await new Harness()
            .WithTest("T-ORDERS", route: "/orders")
            .WithTest("T-ALWAYS", route: "/health", tags: tag)
            .WithRule("src/pages/orders/**", ImpactKind.Route, "/orders")
            .Select(changed: new[] { "src/pages/orders/list.tsx" });

        result.Value!.Selected.Select(t => t.Reference).Should().Contain("T-ALWAYS");
    }

    // ---- the cap, which is the one place tests are deliberately dropped -------------

    [Fact]
    public async Task A_cap_leaves_out_the_lowest_scoring_tests_and_reports_the_boundary()
    {
        // The only path that knowingly drops a test the change reaches, so it has to say
        // exactly where it cut and what the scores either side were.
        var harness = new Harness();
        for (var i = 0; i < 5; i++) harness.WithTest($"T-{i}", route: "/orders");
        harness.WithRule("src/pages/orders/**", ImpactKind.Route, "/orders");

        var result = await harness.Select(changed: new[] { "src/pages/orders/list.tsx" }, maxTests: 2);

        result.Value!.SelectedCount.Should().Be(2);
        result.Value.Excluded.Should().HaveCount(3);
        result.Value.Notes.Should().Contain(n => n.Contains("Capped at 2 tests")
                                             && n.Contains("3 that scored above the bar were left out"));
        result.Value.Notes.Should().Contain(n => n.Contains("lowest score included"));
    }

    [Fact]
    public async Task A_cap_of_zero_or_less_is_ignored_rather_than_selecting_nothing()
    {
        var result = await new Harness()
            .WithTest("T-1", route: "/orders", tags: "smoke")
            .Select(mode: RegressionMode.Full, maxTests: 0);

        result.Value!.SelectedCount.Should().Be(1);
    }

    [Fact]
    public async Task A_cap_above_the_suite_size_drops_nothing()
    {
        var result = await new Harness()
            .WithTest("T-1", route: "/orders", tags: "smoke")
            .Select(mode: RegressionMode.Full, maxTests: 500);

        result.Value!.SelectedCount.Should().Be(1);
        result.Value.Excluded.Should().BeEmpty();
    }

    // ---- showing its working --------------------------------------------------------

    [Fact]
    public async Task Every_selected_test_carries_the_sentence_that_earned_it_its_score()
    {
        // A team that cannot see why a test was skipped has no way to tell a good selection
        // from a broken one.
        var result = await new Harness()
            .WithTest("T-ORDERS", route: "/orders")
            .WithRule("src/pages/orders/**", ImpactKind.Route, "/orders")
            .Select(changed: new[] { "src/pages/orders/list.tsx" });

        var test = result.Value!.Selected.Single();
        test.IsImpacted.Should().BeTrue();
        test.Components.Should().NotBeEmpty();
        test.Components.Should().Contain(c => c.Name == "impact" && !string.IsNullOrWhiteSpace(c.Reason));
    }

    [Fact]
    public async Task The_selection_counts_how_many_tests_the_change_itself_reached()
    {
        var result = await new Harness()
            .WithTest("T-ORDERS", route: "/orders")
            .WithTest("T-SMOKE", route: "/health", tags: "smoke")
            .WithRule("src/pages/orders/**", ImpactKind.Route, "/orders")
            .Select(changed: new[] { "src/pages/orders/list.tsx" });

        result.Value!.Notes.Should().Contain(n => n.Contains("1 because the change reaches them"));
    }

    [Fact]
    public async Task The_requested_mode_is_reported_alongside_the_one_that_actually_ran()
    {
        var result = await new Harness()
            .WithTest("T-1", route: "/accounts")
            .Select(changed: new[] { "unmappable.txt" });

        result.Value!.RequestedMode.Should().Be(RegressionMode.Impacted);
        result.Value.Mode.Should().Be(RegressionMode.Full);
    }

    // ---- what the impact analysis says about a change -------------------------------

    [Fact]
    public async Task A_path_no_rule_covers_is_reported_by_name_rather_than_absorbed()
    {
        var harness = new Harness().WithRule("src/pages/orders/**", ImpactKind.Route, "/orders");

        var impact = await harness.Service.AnalyseImpactAsync(new ChangeImpactRequest(
            harness.Project.Id, null, new[] { "src/pages/orders/list.tsx", "infra/terraform/main.tf" }));

        impact.IsSuccess.Should().BeTrue();
        impact.Value!.ChangedPathCount.Should().Be(2);
        impact.Value.AffectedRoutes.Should().Contain("/orders");
    }

    [Fact]
    public async Task A_declared_impact_is_marked_as_declared_and_an_inferred_one_as_inferred()
    {
        // "Probably" is exactly the word a team needs to see next to a decision about which
        // tests to skip.
        var harness = new Harness().WithRule("src/pages/orders/**", ImpactKind.Route, "/orders");
        harness.WithTest("T-ACCOUNTS", route: "/accounts");

        var impact = await harness.Service.AnalyseImpactAsync(new ChangeImpactRequest(
            harness.Project.Id, null, new[] { "src/pages/orders/list.tsx" }));

        impact.Value!.Impacts.Where(i => i.Value == "/orders").Should().OnlyContain(i => i.IsDeclared);
    }

    [Fact]
    public async Task The_pages_either_side_of_a_recorded_hop_to_or_from_a_changed_page_are_affected_and_say_why()
    {
        var harness = new Harness().WithRule("src/pages/orders/**", ImpactKind.Route, "/orders")
            .WithHop("/dashboard", "/orders")      // links to the changed page
            .WithHop("/orders", "/orders/{id}")    // the changed page links to it
            .WithHop("/orders", "/dashboard")      // the same neighbour twice is one impact
            .WithHop("/settings", "/profile");     // nowhere near the change

        var impact = (await harness.Service.AnalyseImpactAsync(new ChangeImpactRequest(
            harness.Project.Id, null, new[] { "src/pages/orders/list.tsx" }))).Value!;

        impact.AffectedRoutes.Should().BeEquivalentTo(new[] { "/orders", "/dashboard", "/orders/{id}" });
        impact.Impacts.Single(i => i.Value == "/dashboard").Reason.Should().Contain("/dashboard links to /orders");
        impact.Impacts.Single(i => i.Value == "/orders/{id}").Reason.Should().Contain("/orders links to /orders/{id}");
        impact.Impacts.Where(i => i.Value is "/dashboard" or "/orders/{id}").Should().OnlyContain(i => !i.IsDeclared && i.Path == "src/pages/orders/list.tsx");
        impact.Notes.Should().Contain(n => n.StartsWith("2 routes added because discovery recorded a navigation"));
        impact.Notes.Should().NotContain(n => n.Contains("inferred from file and directory names"), "a recorded hop is not a guess from a file name");
    }

    [Fact]
    public async Task A_neighbour_of_a_page_reached_only_by_a_file_name_says_the_change_reaching_it_is_inferred()
    {
        // No rule: /orders is affected only because the file shares its name. The hop to
        // /dashboard is recorded, but selecting /dashboard still rests on that guess, and a team
        // deciding what to skip has to see it on the neighbour as well (REG-008).
        var harness = new Harness().WithHop("/dashboard", "/orders");

        var impact = (await harness.Service.AnalyseImpactAsync(new ChangeImpactRequest(
            harness.Project.Id, null, new[] { "app/screens/orders/OrdersScreen.tsx" }))).Value!;

        impact.Impacts.Single(i => i.Value == "/orders").Reason.Should().Contain("Inferred, not declared");
        var neighbour = impact.Impacts.Single(i => i.Value == "/dashboard");
        neighbour.Reason.Should().Contain("/dashboard links to /orders");
        neighbour.Reason.Should().Contain("Inferred, not declared");
    }

    [Fact]
    public async Task A_neighbour_of_a_page_a_rule_declares_does_not_call_itself_inferred()
    {
        var harness = new Harness().WithRule("src/pages/orders/**", ImpactKind.Route, "/orders")
            .WithHop("/dashboard", "/orders");

        var impact = (await harness.Service.AnalyseImpactAsync(new ChangeImpactRequest(
            harness.Project.Id, null, new[] { "src/pages/orders/list.tsx" }))).Value!;

        impact.Impacts.Single(i => i.Value == "/dashboard").Reason.Should().NotContain("Inferred");
    }

    private const string SharedData = "affects /orders/o-1 press \"Cancel order\" then /invoices/inv-1 shows \"Void\" and /shipments/s-1 shows \"Cancelled\"";

    [Fact]
    public async Task Screens_the_owner_states_share_data_with_a_changed_screen_are_affected_and_say_which_line()
    {
        var harness = new Harness().WithRule("src/pages/orders/**", ImpactKind.Route, "/orders/{id}")
            .WithRules("search /x \"a\" finds \"b\"\n" + SharedData + "\naffects /settings press \"Save\" then /profile shows \"Saved\"",
                "/orders/{id}", "/invoices/{id}");

        var impact = (await harness.Service.AnalyseImpactAsync(new ChangeImpactRequest(
            harness.Project.Id, null, new[] { "src/pages/orders/detail.tsx" }))).Value!;

        // The invoice is a mapped page, so its route template is used; the shipment is not mapped,
        // so the owner's own address is. The settings line touches nothing that changed.
        impact.AffectedRoutes.Should().BeEquivalentTo(new[] { "/orders/{id}", "/invoices/{id}", "/shipments/s-1" });
        impact.Impacts.Where(i => i.Value is "/invoices/{id}" or "/shipments/s-1").Should()
            .OnlyContain(i => i.IsDeclared && i.Path == "src/pages/orders/detail.tsx" && i.Reason.StartsWith("line 2 of the business rules states"));
        impact.Notes.Should().Contain(n => n.StartsWith("2 routes added because the owner stated they share data"));
    }

    [Fact]
    public async Task A_change_to_a_dependent_screen_reaches_the_record_and_the_other_dependents()
    {
        var harness = new Harness().WithRule("src/pages/shipments/**", ImpactKind.Route, "/shipments/s-1").WithRules(SharedData);

        var impact = (await harness.Service.AnalyseImpactAsync(new ChangeImpactRequest(
            harness.Project.Id, null, new[] { "src/pages/shipments/view.tsx" }))).Value!;

        impact.AffectedRoutes.Should().BeEquivalentTo(new[] { "/shipments/s-1", "/orders/o-1", "/invoices/inv-1" });
    }

    [Fact]
    public async Task The_changed_screen_itself_is_not_added_again_under_the_owner_s_address()
    {
        // The rule names the route; the owner wrote a real address of it and no page is mapped,
        // so the two spellings differ while naming one screen.
        var harness = new Harness().WithRule("src/pages/orders/**", ImpactKind.Route, "/orders/{id}").WithRules(SharedData);

        var impact = (await harness.Service.AnalyseImpactAsync(new ChangeImpactRequest(
            harness.Project.Id, null, new[] { "src/pages/orders/detail.tsx" }))).Value!;

        impact.AffectedRoutes.Should().BeEquivalentTo(new[] { "/orders/{id}", "/invoices/inv-1", "/shipments/s-1" });
    }

    [Fact]
    public async Task With_no_shared_data_stated_nothing_is_added()
    {
        var harness = new Harness().WithRule("src/pages/orders/**", ImpactKind.Route, "/orders/o-1").WithRules("search /x \"a\" finds \"b\"");

        var impact = (await harness.Service.AnalyseImpactAsync(new ChangeImpactRequest(
            harness.Project.Id, null, new[] { "src/pages/orders/detail.tsx" }))).Value!;

        impact.AffectedRoutes.Should().BeEquivalentTo(new[] { "/orders/o-1" });
        impact.Notes.Should().NotContain(n => n.Contains("share data"));
    }

    [Fact]
    public async Task The_tests_of_a_screen_that_shares_data_are_selected()
    {
        var result = await new Harness()
            .WithTest("T-ORDER", route: "http://freight.test/orders/o-1")
            .WithTest("T-INVOICE", route: "http://freight.test/invoices/inv-7")
            .WithTest("T-SETTINGS", route: "/settings")
            .WithRule("src/pages/orders/**", ImpactKind.Route, "/orders/{id}")
            .WithRules(SharedData, "/orders/{id}", "/invoices/{id}")
            .Select(changed: new[] { "src/pages/orders/detail.tsx" });

        result.Value!.Selected.Select(t => t.Reference).Should().Contain(new[] { "T-ORDER", "T-INVOICE" }).And.NotContain("T-SETTINGS");
    }

    [Fact]
    public async Task A_rule_naming_a_route_template_selects_the_tests_that_drive_a_real_address_of_it()
    {
        // Steps carry the address they open, and a rule or a mapped page names the route. Matched
        // by exact text, /orders/{id} selected nothing that opens /orders/o-1.
        var result = await new Harness()
            .WithTest("T-ORDER", route: "http://freight.test/orders/o-1")
            .WithTest("T-ORDERS", route: "http://freight.test/orders")
            .WithTest("T-LINES", route: "http://freight.test/orders/o-1/lines")
            .WithRule("src/pages/orders/detail.tsx", ImpactKind.Route, "/orders/{id}")
            .Select(changed: new[] { "src/pages/orders/detail.tsx" });

        result.Value!.Selected.Select(t => t.Reference).Should().Equal("T-ORDER");
        result.Value.Selected.Single().IsImpacted.Should().BeTrue();
    }

    [Theory]
    [InlineData("/invoices/{id}", "/invoices/inv-1", true)]
    [InlineData("/Invoices/INV-1", "/invoices/inv-1?tab=lines", true)]
    [InlineData("/invoices/{id}", "/invoices", false)]
    [InlineData("/invoices/{id}", "/invoices/inv-1/lines", false)]
    [InlineData("/invoices/inv-2", "/invoices/inv-1", false)]
    [InlineData("/invoices/{id}/lines", "/invoices//lines", false)]
    public void A_mapped_route_and_an_owner_address_are_the_same_screen_only_part_for_part(string route, string address, bool same)
        => RegressionSelectionService.SameScreen(route, address).Should().Be(same);

    [Fact]
    public async Task A_neighbour_s_tests_are_selected_with_the_changed_page_s()
    {
        var result = await new Harness()
            .WithTest("T-ORDERS", route: "/orders")
            .WithTest("T-DASH", route: "/dashboard")
            .WithTest("T-SETTINGS", route: "/settings")
            .WithRule("src/pages/orders/**", ImpactKind.Route, "/orders")
            .WithHop("/dashboard", "/orders")
            .WithHop("/settings", "/profile")
            .Select(changed: new[] { "src/pages/orders/list.tsx" });

        result.Value!.Selected.Select(t => t.Reference).Should().Contain(new[] { "T-ORDERS", "T-DASH" }).And.NotContain("T-SETTINGS");
    }

    [Fact]
    public async Task An_impact_analysis_for_a_project_that_does_not_exist_is_not_found()
    {
        var harness = new Harness();
        var impact = await harness.Service.AnalyseImpactAsync(
            new ChangeImpactRequest(Guid.NewGuid(), null, new[] { "a.ts" }));

        impact.IsSuccess.Should().BeFalse();
    }

    [Fact]
    public async Task A_change_touching_no_files_at_all_is_handled_rather_than_throwing()
    {
        var harness = new Harness();
        var impact = await harness.Service.AnalyseImpactAsync(
            new ChangeImpactRequest(harness.Project.Id, null, Array.Empty<string>()));

        impact.IsSuccess.Should().BeTrue();
        impact.Value!.ChangedPathCount.Should().Be(0);
        impact.Value.AffectsEverything.Should().BeFalse();
    }

    [Fact]
    public async Task A_disabled_rule_does_not_decide_what_a_change_reaches()
    {
        var harness = new Harness().WithTest("T-1", route: "/orders");
        using (new TestTenantContext().EnterSystemContext("seed"))
        {
            harness.Db.ChangeImpactRules.Add(new ChangeImpactRule
            {
                OrganizationId = OrgId, ProjectId = harness.Project.Id,
                PathPattern = "src/**", Kind = ImpactKind.Everything, IsEnabled = false
            });
            harness.Db.SaveChanges();
        }

        var impact = await harness.Service.AnalyseImpactAsync(new ChangeImpactRequest(
            harness.Project.Id, null, new[] { "src/anything.ts" }));

        impact.Value!.AffectsEverything.Should().BeFalse();
    }

    // ---- the bar --------------------------------------------------------------------

    [Fact]
    public async Task The_default_bar_selects_a_test_the_change_reaches_on_that_alone()
    {
        var result = await new Harness()
            .WithTest("T-ORDERS", route: "/orders", priority: TestPriority.Low, risk: RiskLevel.Low)
            .WithRule("src/pages/orders/**", ImpactKind.Route, "/orders")
            .Select(changed: new[] { "src/pages/orders/list.tsx" });

        result.Value!.MinScore.Should().Be(RegressionSelectionService.DefaultMinScore);
        result.Value.Selected.Select(t => t.Reference).Should().Contain("T-ORDERS");
    }

    [Theory]
    [InlineData(-10, 0)]
    [InlineData(500, 100)]
    public async Task A_bar_outside_nought_to_a_hundred_is_clamped(int requested, int expected)
    {
        var result = await new Harness()
            .WithTest("T-1", route: "/orders", tags: "smoke")
            .Select(mode: RegressionMode.Full, minScore: requested);

        result.Value!.MinScore.Should().Be(expected);
    }

    // ---- filters --------------------------------------------------------------------

    [Fact]
    public async Task An_excluded_tag_keeps_a_test_out_even_when_the_change_reaches_it()
    {
        var result = await new Harness()
            .WithTest("T-ORDERS", route: "/orders", tags: "slow")
            .WithTest("T-ORDERS-2", route: "/orders")
            .WithRule("src/pages/orders/**", ImpactKind.Route, "/orders")
            .Select(changed: new[] { "src/pages/orders/list.tsx" }, excludeTags: new[] { "slow" });

        result.Value!.Selected.Select(t => t.Reference).Should().Equal("T-ORDERS-2");
    }

    [Fact]
    public async Task An_included_tag_narrows_the_candidates_before_anything_is_scored()
    {
        var result = await new Harness()
            .WithTest("T-A", route: "/orders", tags: "billing")
            .WithTest("T-B", route: "/orders", tags: "fleet")
            .WithRule("src/pages/orders/**", ImpactKind.Route, "/orders")
            .Select(changed: new[] { "src/pages/orders/list.tsx" }, includeTags: new[] { "billing" });

        result.Value!.TotalCandidates.Should().Be(1);
        result.Value.Selected.Select(t => t.Reference).Should().Equal("T-A");
    }

    [Fact]
    public async Task A_deleted_test_is_never_a_candidate()
    {
        var harness = new Harness().WithTest("T-1", route: "/orders", tags: "smoke")
                                   .WithTest("T-GONE", route: "/orders", tags: "smoke");
        var gone = harness.Db.TestCases.First(tc => tc.Reference == "T-GONE");
        gone.DeletedAt = Now.AddDays(-1);
        harness.Db.SaveChanges();

        var result = await harness.Select(mode: RegressionMode.Full);

        result.Value!.Selected.Select(t => t.Reference).Should().Equal("T-1");
    }
}
