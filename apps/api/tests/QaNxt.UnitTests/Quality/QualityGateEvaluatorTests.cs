using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Quality;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Projects;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;
using Xunit;

namespace QaNxt.UnitTests.Quality;

/// <summary>
/// The gate that decides whether a run blocks a release.
/// </summary>
/// <remarks>
/// This is the one piece of the control plane whose mistakes are invisible in the direction
/// that matters. A gate that wrongly fails gets noticed in minutes, argued about and fixed. A
/// gate that wrongly passes ships the defect, and the only evidence it ever existed is the
/// release that went out green.
///
/// So most of these tests are about the ways a rule can look satisfied without having been
/// checked: a metric this run never measured, a rule written for another environment, an
/// accessibility threshold on a run where nothing looked at accessibility. The evaluator's own
/// comments say a threshold compared against a value nobody measured reads as a guarantee and
/// is not one; these are the tests that hold it to that.
/// </remarks>
public class QualityGateEvaluatorTests
{
    private static readonly Guid OrgId = Guid.Parse("22222222-2222-2222-2222-222222222222");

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

    /// <summary>A project, a run and whatever rules a test needs, in one in-memory database.</summary>
    private sealed class Harness
    {
        public QaNxtDbContext Db { get; }
        public TestRun Run { get; }
        public Project Project { get; }
        public QualityGateEvaluator Evaluator { get; }

        public Harness(Action<Project>? configureProject = null, string? environmentKey = null)
        {
            var tenant = new TestTenantContext();
            var options = new DbContextOptionsBuilder<QaNxtDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString())
                .ConfigureWarnings(w => w.Ignore(
                    Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning))
                .Options;
            Db = new QaNxtDbContext(options, tenant, new FixedClock());

            Project = new Project { OrganizationId = OrgId, Name = "Freight", Key = "FR" };
            configureProject?.Invoke(Project);

            Guid? environmentId = null;
            using (tenant.EnterSystemContext("seed"))
            {
                Db.Projects.Add(Project);
                if (environmentKey is not null)
                {
                    var environment = new Domain.Projects.Environment
                    {
                        OrganizationId = OrgId, ProjectId = Project.Id,
                        Name = environmentKey, Key = environmentKey, BaseUrl = "https://freight.test"
                    };
                    Db.Environments.Add(environment);
                    environmentId = environment.Id;
                }
                Db.SaveChanges();
            }

            Run = new TestRun
            {
                OrganizationId = OrgId, ProjectId = Project.Id, EnvironmentId = environmentId,
                Name = "nightly", Status = ExecutionStatus.Passed,
                TotalCount = 10, PassedCount = 9, FailedCount = 1
            };
            using (tenant.EnterSystemContext("seed"))
            {
                Db.TestRuns.Add(Run);
                Db.SaveChanges();
            }

            Evaluator = new QualityGateEvaluator(Db, NullLogger<QualityGateEvaluator>.Instance);
        }

        public Harness WithRule(QualityGateMetric metric, QualityGateOperator op, decimal threshold,
            QualityGateAction action = QualityGateAction.Fail, bool blocking = true,
            string? environment = null, string name = "rule", string? message = null)
        {
            Db.QualityGateRules.Add(new QualityGateRule
            {
                OrganizationId = OrgId, ProjectId = Project.Id, Name = name,
                Metric = metric, Operator = op, Threshold = threshold,
                Action = action, IsBlocking = blocking, IsEnabled = true,
                Environment = environment, Message = message
            });
            Db.SaveChanges();
            return this;
        }

        public Harness WithDisabledRule(QualityGateMetric metric, QualityGateOperator op, decimal threshold)
        {
            Db.QualityGateRules.Add(new QualityGateRule
            {
                OrganizationId = OrgId, ProjectId = Project.Id, Name = "disabled",
                Metric = metric, Operator = op, Threshold = threshold, IsEnabled = false
            });
            Db.SaveChanges();
            return this;
        }

        public Harness WithRunCounts(int passed, int failed, int healed = 0, int flaky = 0)
        {
            Run.PassedCount = passed;
            Run.FailedCount = failed;
            Run.HealedCount = healed;
            Run.FlakyCount = flaky;
            Db.SaveChanges();
            return this;
        }

        public Task<QualityGateResult> Evaluate() => Evaluator.EvaluateAsync(Run.Id);
    }

    // ---- a metric nobody measured is never a pass ------------------------------------

    [Fact]
    public async Task A_rule_whose_metric_this_run_never_measured_is_not_reported_as_satisfied()
    {
        // Nothing in this run looked at accessibility, so the metric is absent. Compared as
        // zero it would satisfy "at most 0 serious violations" and the gate would pass on a
        // guarantee nobody checked.
        var result = await new Harness()
            .WithRule(QualityGateMetric.AccessibilitySeriousCount, QualityGateOperator.LessThanOrEqual, 0)
            .Evaluate();

        var rule = result.Rules.Single();
        rule.Measured.Should().BeFalse();
        rule.Passed.Should().BeFalse();
        rule.Action.Should().Be(QualityGateAction.Review);
        rule.Explanation.Should().Contain("was not measured");
        rule.Explanation.Should().Contain("rather than treated as satisfied");
    }

    [Fact]
    public async Task An_unmeasured_rule_makes_the_outcome_review_and_not_pass()
    {
        var result = await new Harness()
            .WithRule(QualityGateMetric.VisualDifferenceCount, QualityGateOperator.Equal, 0)
            .Evaluate();

        result.Outcome.Should().Be(QualityGateOutcome.Review);
        result.Summary.Should().Contain("needs review");
        // Review is not a failure: the run has not been shown to be bad, only unproven.
        result.Passed.Should().BeTrue();
        result.Blocked.Should().BeFalse();
    }

    [Fact]
    public async Task A_contract_rule_is_unmeasured_until_a_contract_check_has_actually_run()
    {
        // "No breaking changes" and "nobody looked" are different statements.
        var unchecked_ = new Harness()
            .WithRule(QualityGateMetric.ContractBreakingChangeCount, QualityGateOperator.Equal, 0);
        (await unchecked_.Evaluate()).Rules.Single().Measured.Should().BeFalse();

        var checked_ = new Harness()
            .WithRule(QualityGateMetric.ContractBreakingChangeCount, QualityGateOperator.Equal, 0);
        checked_.Run.ContractCheckedAt = new DateTimeOffset(2026, 11, 30, 8, 0, 0, TimeSpan.Zero);
        checked_.Run.ContractBreakingChangeCount = 0;
        checked_.Db.SaveChanges();

        var result = await checked_.Evaluate();
        result.Rules.Single().Measured.Should().BeTrue();
        result.Rules.Single().Passed.Should().BeTrue();
        result.Outcome.Should().Be(QualityGateOutcome.Pass);
    }

    [Fact]
    public async Task A_metric_the_run_does_report_is_compared_normally()
    {
        var result = await new Harness()
            .WithRunCounts(passed: 9, failed: 1)
            .WithRule(QualityGateMetric.FailedCount, QualityGateOperator.LessThanOrEqual, 0)
            .Evaluate();

        var rule = result.Rules.Single();
        rule.Measured.Should().BeTrue();
        rule.ActualValue.Should().Be(1);
        rule.Passed.Should().BeFalse();
        result.Outcome.Should().Be(QualityGateOutcome.Fail);
    }

    // ---- fail beats review beats pass -------------------------------------------------

    [Fact]
    public async Task A_failing_blocking_rule_fails_the_gate()
    {
        var result = await new Harness()
            .WithRunCounts(passed: 5, failed: 5)
            .WithRule(QualityGateMetric.PassRatePercent, QualityGateOperator.GreaterThanOrEqual, 90,
                name: "pass rate at least 90%")
            .Evaluate();

        result.Outcome.Should().Be(QualityGateOutcome.Fail);
        result.Passed.Should().BeFalse();
        result.Blocked.Should().BeTrue();
        result.Summary.Should().Contain("pass rate at least 90%");
    }

    [Fact]
    public async Task A_failure_outranks_a_review_because_there_is_nothing_to_deliberate_about()
    {
        var result = await new Harness()
            .WithRunCounts(passed: 5, failed: 5)
            .WithRule(QualityGateMetric.FailedCount, QualityGateOperator.LessThanOrEqual, 0, name: "no failures")
            .WithRule(QualityGateMetric.VisualDifferenceCount, QualityGateOperator.Equal, 0, name: "visual")
            .Evaluate();

        result.Outcome.Should().Be(QualityGateOutcome.Fail);
        result.Summary.Should().Contain("failed on 1 rule");
    }

    [Fact]
    public async Task A_failing_rule_marked_review_asks_for_a_person_rather_than_blocking()
    {
        var result = await new Harness()
            .WithRunCounts(passed: 5, failed: 5)
            .WithRule(QualityGateMetric.FailedCount, QualityGateOperator.LessThanOrEqual, 0,
                action: QualityGateAction.Review, name: "failures need a look")
            .Evaluate();

        result.Outcome.Should().Be(QualityGateOutcome.Review);
        result.ReviewReasons.Should().ContainSingle();
        result.Blocked.Should().BeFalse();
    }

    [Fact]
    public async Task A_failing_rule_marked_warn_passes_the_gate_and_says_so()
    {
        var result = await new Harness()
            .WithRunCounts(passed: 5, failed: 5)
            .WithRule(QualityGateMetric.FailedCount, QualityGateOperator.LessThanOrEqual, 0,
                action: QualityGateAction.Warn)
            .Evaluate();

        result.Outcome.Should().Be(QualityGateOutcome.Pass);
        result.Summary.Should().Contain("1 rule reported a warning");
    }

    [Fact]
    public async Task A_non_blocking_rule_warns_however_its_action_reads()
    {
        // IsBlocking is the older field and still has to hold: a rule somebody marked
        // non-blocking must not start failing releases because Action defaults to Fail.
        var result = await new Harness()
            .WithRunCounts(passed: 5, failed: 5)
            .WithRule(QualityGateMetric.FailedCount, QualityGateOperator.LessThanOrEqual, 0,
                action: QualityGateAction.Fail, blocking: false)
            .Evaluate();

        result.Outcome.Should().Be(QualityGateOutcome.Pass);
        result.Summary.Should().Contain("warning");
    }

    [Fact]
    public async Task All_rules_satisfied_passes_and_counts_them()
    {
        var result = await new Harness()
            .WithRunCounts(passed: 10, failed: 0)
            .WithRule(QualityGateMetric.FailedCount, QualityGateOperator.LessThanOrEqual, 0)
            .WithRule(QualityGateMetric.PassRatePercent, QualityGateOperator.GreaterThanOrEqual, 90)
            .Evaluate();

        result.Outcome.Should().Be(QualityGateOutcome.Pass);
        result.Summary.Should().Contain("all 2 rules were satisfied");
    }

    // ---- which rules apply at all ----------------------------------------------------

    [Fact]
    public async Task A_rule_scoped_to_another_environment_does_not_apply()
    {
        var result = await new Harness(environmentKey: "staging")
            .WithRunCounts(passed: 5, failed: 5)
            .WithRule(QualityGateMetric.FailedCount, QualityGateOperator.LessThanOrEqual, 0,
                environment: "production")
            .Evaluate();

        result.Rules.Should().BeEmpty();
        result.Outcome.Should().Be(QualityGateOutcome.Pass);
        result.Summary.Should().Contain("No quality gates are configured");
    }

    [Fact]
    public async Task A_rule_scoped_to_this_environment_applies_whatever_its_case()
    {
        var result = await new Harness(environmentKey: "Staging")
            .WithRunCounts(passed: 5, failed: 5)
            .WithRule(QualityGateMetric.FailedCount, QualityGateOperator.LessThanOrEqual, 0,
                environment: "staging")
            .Evaluate();

        result.Rules.Should().ContainSingle();
        result.Outcome.Should().Be(QualityGateOutcome.Fail);
    }

    [Fact]
    public async Task A_rule_with_no_environment_applies_everywhere()
    {
        var result = await new Harness(environmentKey: "staging")
            .WithRunCounts(passed: 5, failed: 5)
            .WithRule(QualityGateMetric.FailedCount, QualityGateOperator.LessThanOrEqual, 0)
            .Evaluate();

        result.Rules.Should().ContainSingle();
    }

    [Fact]
    public async Task A_disabled_rule_is_not_evaluated()
    {
        var result = await new Harness()
            .WithRunCounts(passed: 5, failed: 5)
            .WithDisabledRule(QualityGateMetric.FailedCount, QualityGateOperator.LessThanOrEqual, 0)
            .Evaluate();

        result.Rules.Should().BeEmpty();
        result.Outcome.Should().Be(QualityGateOutcome.Pass);
    }

    [Fact]
    public async Task A_run_that_does_not_exist_does_not_block_anything()
    {
        var harness = new Harness();
        var result = await harness.Evaluator.EvaluateAsync(Guid.NewGuid());

        result.Passed.Should().BeTrue();
        result.Blocked.Should().BeFalse();
        result.Summary.Should().Be("The run was not found.");
    }

    [Fact]
    public async Task With_no_rules_at_all_the_run_does_not_block()
    {
        var result = await new Harness().WithRunCounts(passed: 0, failed: 10).Evaluate();

        result.Outcome.Should().Be(QualityGateOutcome.Pass);
        result.Rules.Should().BeEmpty();
    }

    // ---- what a repaired test counts as --------------------------------------------

    [Fact]
    public async Task A_healed_run_never_passes_silently_whatever_the_policy()
    {
        var result = await new Harness(p => p.SelfHealingGatePolicy = SelfHealingGatePolicy.PassWithWarning)
            .WithRunCounts(passed: 8, failed: 0, healed: 2)
            .Evaluate();

        result.Outcome.Should().Be(QualityGateOutcome.Pass);
        result.ReviewReasons.Should().ContainSingle()
            .Which.Should().Contain("2 tests passed only after a locator was repaired");
    }

    [Fact]
    public async Task A_project_requiring_review_of_a_repair_gets_review()
    {
        var result = await new Harness(p => p.SelfHealingGatePolicy = SelfHealingGatePolicy.RequireReview)
            .WithRunCounts(passed: 9, failed: 0, healed: 1)
            .Evaluate();

        result.Outcome.Should().Be(QualityGateOutcome.Review);
        result.Blocked.Should().BeFalse();
        result.ReviewReasons.Should().ContainSingle()
            .Which.Should().Contain("1 test passed only after a locator was repaired");
    }

    [Fact]
    public async Task A_project_treating_a_repair_as_a_failure_fails_even_with_no_rules()
    {
        var result = await new Harness(p => p.SelfHealingGatePolicy = SelfHealingGatePolicy.Fail)
            .WithRunCounts(passed: 9, failed: 0, healed: 1)
            .Evaluate();

        result.Outcome.Should().Be(QualityGateOutcome.Fail);
        result.Passed.Should().BeFalse();
        result.Summary.Should().Contain("treats any repair as a failure");
    }

    [Fact]
    public async Task A_project_that_accepts_repairs_outright_says_nothing_about_them()
    {
        var result = await new Harness(p => p.SelfHealingGatePolicy = SelfHealingGatePolicy.Pass)
            .WithRunCounts(passed: 9, failed: 0, healed: 1)
            .Evaluate();

        result.Outcome.Should().Be(QualityGateOutcome.Pass);
        result.ReviewReasons.Should().BeEmpty();
    }

    [Fact]
    public async Task A_run_with_no_repairs_says_nothing_about_them_under_the_strictest_policy()
    {
        var result = await new Harness(p => p.SelfHealingGatePolicy = SelfHealingGatePolicy.Fail)
            .WithRunCounts(passed: 10, failed: 0, healed: 0)
            .Evaluate();

        result.Outcome.Should().Be(QualityGateOutcome.Pass);
        result.ReviewReasons.Should().BeEmpty();
    }

    // ---- the numbers in the result --------------------------------------------------

    [Fact]
    public async Task The_measured_numbers_travel_with_the_result_even_where_no_rule_covered_them()
    {
        // A report shows what the run produced, not only what somebody wrote a rule about.
        var result = await new Harness()
            .WithRunCounts(passed: 7, failed: 2, healed: 1, flaky: 1)
            .WithRule(QualityGateMetric.FailedCount, QualityGateOperator.LessThanOrEqual, 5)
            .Evaluate();

        result.Metrics.Should().NotBeNull();
        result.Metrics!.Should().ContainKey(nameof(QualityGateMetric.PassRatePercent));
        result.Metrics.Should().ContainKey(nameof(QualityGateMetric.FlakyRatePercent));
        result.Metrics[nameof(QualityGateMetric.FailedCount)].Should().Be(2);
        result.Metrics[nameof(QualityGateMetric.HealedCount)].Should().Be(1);
        // Nothing looked at accessibility, so it is absent rather than zero.
        result.Metrics.Should().NotContainKey(nameof(QualityGateMetric.AccessibilitySeriousCount));
    }

    [Fact]
    public async Task A_healed_test_counts_towards_the_pass_rate_because_the_journey_completed()
    {
        var result = await new Harness()
            .WithRunCounts(passed: 8, failed: 0, healed: 2)
            .WithRule(QualityGateMetric.PassRatePercent, QualityGateOperator.GreaterThanOrEqual, 100)
            .Evaluate();

        result.Rules.Single().ActualValue.Should().Be(100m);
    }

    [Fact]
    public async Task A_run_that_finished_nothing_reports_a_pass_rate_of_zero_rather_than_dividing_by_it()
    {
        var result = await new Harness()
            .WithRunCounts(passed: 0, failed: 0)
            .WithRule(QualityGateMetric.PassRatePercent, QualityGateOperator.GreaterThanOrEqual, 1)
            .Evaluate();

        result.Rules.Single().ActualValue.Should().Be(0m);
        result.Outcome.Should().Be(QualityGateOutcome.Fail);
    }

    // ---- what a rule says when it fires --------------------------------------------

    [Fact]
    public async Task A_failing_rule_quotes_the_number_it_saw_and_the_threshold_it_was_given()
    {
        // A gate that fails without explaining itself just gets disabled.
        var result = await new Harness()
            .WithRunCounts(passed: 5, failed: 5)
            .WithRule(QualityGateMetric.PassRatePercent, QualityGateOperator.GreaterThanOrEqual, 90)
            .Evaluate();

        result.Rules.Single().Explanation.Should()
            .Be("The pass rate was 50, which fails being at least 90.");
    }

    [Fact]
    public async Task The_owners_own_message_leads_the_explanation_when_they_wrote_one()
    {
        var result = await new Harness()
            .WithRunCounts(passed: 5, failed: 5)
            .WithRule(QualityGateMetric.PassRatePercent, QualityGateOperator.GreaterThanOrEqual, 90,
                message: "Release manager: this blocks the Friday deploy.")
            .Evaluate();

        result.Rules.Single().Explanation.Should()
            .StartWith("Release manager: this blocks the Friday deploy.");
        result.Rules.Single().Explanation.Should().Contain("The pass rate was 50");
    }

    [Fact]
    public async Task A_satisfied_rule_still_reports_the_number_it_saw()
    {
        var result = await new Harness()
            .WithRunCounts(passed: 10, failed: 0)
            .WithRule(QualityGateMetric.PassRatePercent, QualityGateOperator.GreaterThanOrEqual, 90)
            .Evaluate();

        result.Rules.Single().Explanation.Should()
            .Be("The pass rate was 100, which satisfies being at least 90.");
    }

    [Theory]
    [InlineData(QualityGateOperator.LessThan, 2, true)]
    [InlineData(QualityGateOperator.LessThan, 1, false)]
    [InlineData(QualityGateOperator.LessThanOrEqual, 1, true)]
    [InlineData(QualityGateOperator.GreaterThan, 0, true)]
    [InlineData(QualityGateOperator.GreaterThan, 1, false)]
    [InlineData(QualityGateOperator.GreaterThanOrEqual, 1, true)]
    [InlineData(QualityGateOperator.Equal, 1, true)]
    [InlineData(QualityGateOperator.Equal, 2, false)]
    [InlineData(QualityGateOperator.NotEqual, 2, true)]
    [InlineData(QualityGateOperator.NotEqual, 1, false)]
    public async Task Every_operator_compares_the_way_its_name_reads(
        QualityGateOperator op, decimal threshold, bool expected)
    {
        // One failed test, compared against each operator in turn. A boundary wrong here
        // either blocks a good release or ships a bad one, and nothing else would show it.
        var result = await new Harness()
            .WithRunCounts(passed: 9, failed: 1)
            .WithRule(QualityGateMetric.FailedCount, op, threshold)
            .Evaluate();

        result.Rules.Single().Passed.Should().Be(expected);
    }

    [Fact]
    public async Task USA019_failed_usability_tests_are_advice_and_do_not_fail_the_run_by_themselves()
    {
        var h = new Harness().WithRunCounts(passed: 8, failed: 2);
        foreach (var (category, status) in new[] { (TestCategory.Usability, ExecutionStatus.Failed), (TestCategory.Usability, ExecutionStatus.Failed), (TestCategory.Functional, ExecutionStatus.Passed) })
        {
            var test = new TestCase { OrganizationId = OrgId, ProjectId = h.Project.Id, Reference = $"TC-{Guid.NewGuid():N}"[..10], Name = "t", Category = category };
            h.Db.TestCases.Add(test);
            h.Db.TestExecutions.Add(new TestExecution { OrganizationId = OrgId, TestRunId = h.Run.Id, TestCaseId = test.Id, Status = status, Attempt = 1 });
        }
        h.Db.SaveChanges();
        var result = await h.WithRule(QualityGateMetric.FailedCount, QualityGateOperator.LessThanOrEqual, 0, name: "no failures")
            .WithRule(QualityGateMetric.PassRatePercent, QualityGateOperator.GreaterThanOrEqual, 100, name: "all pass")
            .WithRule(QualityGateMetric.UsabilityAdviceCount, QualityGateOperator.LessThanOrEqual, 0, action: QualityGateAction.Warn, name: "advice")
            .Evaluate();
        result.Outcome.Should().Be(QualityGateOutcome.Pass);
        result.Summary.Should().Contain("1 rule reported a warning");
        result.Rules.Single(r => r.Name == "advice").ActualValue.Should().Be(2);

        // A functional failure beside a usability one is still a failure.
        var mixed = new Harness().WithRunCounts(passed: 8, failed: 2);
        foreach (var category in new[] { TestCategory.Usability, TestCategory.Functional })
        {
            var test = new TestCase { OrganizationId = OrgId, ProjectId = mixed.Project.Id, Reference = $"TC-{Guid.NewGuid():N}"[..10], Name = "t", Category = category };
            mixed.Db.TestCases.Add(test);
            mixed.Db.TestExecutions.Add(new TestExecution { OrganizationId = OrgId, TestRunId = mixed.Run.Id, TestCaseId = test.Id, Status = ExecutionStatus.Failed, Attempt = 1 });
        }
        mixed.Db.SaveChanges();
        var both = await mixed.WithRule(QualityGateMetric.FailedCount, QualityGateOperator.LessThanOrEqual, 0, name: "no failures")
            .WithRule(QualityGateMetric.UsabilityAdviceCount, QualityGateOperator.LessThanOrEqual, 0, action: QualityGateAction.Warn, name: "advice").Evaluate();
        both.Outcome.Should().Be(QualityGateOutcome.Fail);
        both.Rules.Single(r => r.Name == "no failures").ActualValue.Should().Be(1);
        both.Rules.Single(r => r.Name == "advice").ActualValue.Should().Be(1);
    }
}
