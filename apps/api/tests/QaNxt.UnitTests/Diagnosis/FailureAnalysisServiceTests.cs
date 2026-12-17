using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using QaNxt.Application.Abstractions;
using QaNxt.Application.Ai;
using QaNxt.Application.Diagnosis;
using QaNxt.Application.Security;
using QaNxt.Application.Testing;
using QaNxt.Domain.Diagnosis;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Projects;
using QaNxt.Domain.Testing;
using QaNxt.Infrastructure.Persistence;
using QaNxt.Domain.Evidence;
using Xunit;

namespace QaNxt.UnitTests.Diagnosis;

/// <summary>
/// Recording a failure and explaining it.
/// </summary>
/// <remarks>
/// Two properties here decide whether the numbers the quality gate reads mean anything.
///
/// Failures cluster on a signature, so a test failing the same way in twenty runs is one problem
/// rather than twenty. Get that wrong in one direction and a single broken selector reads as
/// twenty defects; wrong in the other and twenty distinct defects collapse into one, nineteen of
/// them invisible.
///
/// And a regression is a test that used to pass and now does not, which is not the same as a
/// test that has never passed. The second is unfinished work. The gate has a
/// RegressionFailedCount rule precisely because teams block releases on the first and not the
/// second, and nothing else in the system can tell them apart.
///
/// Both are computed here, both were untested, and neither would announce itself if it broke —
/// the failure would still be recorded, just counted wrongly.
/// </remarks>
public class FailureAnalysisServiceTests
{
    private static readonly Guid OrgId = Guid.Parse("88888888-8888-8888-8888-888888888888");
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

    /// <summary>Records whether the model was consulted, and what for.</summary>
    private sealed class RecordingAi : IAiOrchestrator
    {
        public List<AiCallOptions> Calls { get; } = new();
        public GeneratedFailureAnalysis? Answer { get; set; }

        public Task<AiResult<T>> ExecuteAsync<T>(AiCallOptions options, CancellationToken ct = default)
            where T : class
        {
            Calls.Add(options);
            return Task.FromResult(new AiResult<T>
            {
                IsSuccess = Answer is not null,
                Value = Answer as T,
                Provider = LlmProviderKind.Anthropic,
                Model = "a-model",
                Status = Answer is not null ? AiRequestStatus.Succeeded : AiRequestStatus.Failed,
                Error = Answer is null ? "the provider refused" : null
            });
        }

        public IReadOnlyList<LlmProviderStatus> DescribeProviders() => Array.Empty<LlmProviderStatus>();
    }

    private sealed class Harness
    {
        public QaNxtDbContext Db { get; }
        public Project Project { get; }
        public TestCase TestCase { get; }
        public TestRun Run { get; }
        public RecordingAi Ai { get; } = new();
        public FailureAnalysisService Service { get; }
        private readonly TestTenantContext _tenant;

        public Harness(bool aiEnabled = false, string? secret = null)
        {
            _tenant = new TestTenantContext();
            var options = new DbContextOptionsBuilder<QaNxtDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString())
                .ConfigureWarnings(w => w.Ignore(
                    Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning))
                .Options;
            Db = new QaNxtDbContext(options, _tenant, new FixedClock());

            Project = new Project
            {
                OrganizationId = OrgId, Name = "Freight", Key = "FR",
                AiEnabled = aiEnabled, AiProvider = LlmProviderKind.Anthropic, AiModel = "a-model"
            };
            TestCase = new TestCase
            {
                OrganizationId = OrgId, ProjectId = Project.Id,
                Reference = "T-1", Name = "Raise an invoice", Tags = string.Empty
            };
            Run = new TestRun
            {
                OrganizationId = OrgId, ProjectId = Project.Id, Name = "nightly",
                Status = ExecutionStatus.Failed
            };

            using (_tenant.EnterSystemContext("seed"))
            {
                Db.Projects.Add(Project);
                Db.TestCases.Add(TestCase);
                Db.TestRuns.Add(Run);
                Db.SaveChanges();
            }

            var masker = new SecretMasker();
            if (secret is not null) masker = masker.WithLiteral(secret);

            Service = new FailureAnalysisService(Db, Ai, new FixedClock(), masker,
                NullLogger<FailureAnalysisService>.Instance);
        }

        public TestExecution NewExecution()
        {
            var execution = new TestExecution
            {
                OrganizationId = OrgId, TestRunId = Run.Id, TestCaseId = TestCase.Id,
                Status = ExecutionStatus.Failed, Browser = BrowserType.Chromium
            };
            using (_tenant.EnterSystemContext("seed"))
            {
                Db.TestExecutions.Add(execution);
                Db.SaveChanges();
            }
            return execution;
        }

        /// <summary>An execution that passed, which is what makes a later failure a regression.</summary>
        public Harness WithEarlierPass()
        {
            using (_tenant.EnterSystemContext("seed"))
            {
                Db.TestExecutions.Add(new TestExecution
                {
                    OrganizationId = OrgId, TestRunId = Run.Id, TestCaseId = TestCase.Id,
                    Status = ExecutionStatus.Passed, Browser = BrowserType.Chromium,
                    CompletedAt = Now.AddDays(-1)
                });
                Db.SaveChanges();
            }
            return this;
        }

        /// <summary>A stored console line, as the worker sends them with the evidence.</summary>
        public Harness WithConsoleLine(Guid executionId, string level, string message)
        {
            using (_tenant.EnterSystemContext("seed"))
            {
                Db.ConsoleEvents.Add(new ConsoleEvent
                {
                    OrganizationId = OrgId, TestExecutionId = executionId, Level = level,
                    Message = message, OccurredAt = Now
                });
                Db.SaveChanges();
            }
            return this;
        }

        /// <summary>A stored action row, as the worker streams them before the completion lands.</summary>
        public Harness WithStoredAction(Guid executionId, int order, ExecutionStatus status, string message)
        {
            using (_tenant.EnterSystemContext("seed"))
            {
                Db.TestActions.Add(new TestAction
                {
                    OrganizationId = OrgId, TestExecutionId = executionId, Order = order,
                    Action = BrowserActionType.Click, Description = $"step {order}",
                    Status = status, ErrorMessage = message
                });
                Db.SaveChanges();
            }
            return this;
        }

        /// <summary>A stored action row of a given kind, as the worker streams them.</summary>
        public Harness WithStoredStep(Guid executionId, int order, BrowserActionType action,
            ExecutionStatus status, string? message = null)
        {
            using (_tenant.EnterSystemContext("seed"))
            {
                Db.TestActions.Add(new TestAction
                {
                    OrganizationId = OrgId, TestExecutionId = executionId, Order = order,
                    Action = action, Description = $"step {order}",
                    Status = status, ErrorMessage = message
                });
                Db.SaveChanges();
            }
            return this;
        }

        public Task<Failure> Record(TestExecution execution, ExecutionCompletionPayload completion)
            => Service.RecordFailureAsync(execution, Run, completion, CancellationToken.None);
    }

    private static ExecutionCompletionPayload Completion(
        string? message = "Timed out waiting for the Raise button.",
        string? stack = null,
        ExecutionStatus status = ExecutionStatus.Failed,
        List<ActionResultPayload>? actions = null,
        List<NetworkEventPayload>? network = null,
        int consoleErrors = 0)
        => new()
        {
            Status = status,
            ErrorMessage = message,
            ErrorStack = stack,
            ConsoleErrorCount = consoleErrors,
            Actions = actions ?? new(),
            NetworkEvents = network ?? new()
        };

    private static ActionResultPayload Action(int order, ExecutionStatus status, string? message = null)
        => new()
        {
            Order = order, Action = "click", Description = $"step {order}",
            Status = status, ErrorMessage = message
        };

    // ---- clustering: one problem, not twenty ----------------------------------------

    [Fact]
    public async Task The_same_failure_twice_is_one_problem_counted_twice()
    {
        var harness = new Harness();

        var first = await harness.Record(harness.NewExecution(), Completion());
        var second = await harness.Record(harness.NewExecution(), Completion());

        first.Signature.Should().Be(second.Signature);
        second.OccurrenceCount.Should().Be(2);
        second.IsNewFailure.Should().BeFalse();
        second.FirstSeenAt.Should().Be(first.FirstSeenAt);
    }

    [Fact]
    public async Task A_different_message_on_the_same_test_is_a_different_problem()
    {
        var harness = new Harness();

        var first = await harness.Record(harness.NewExecution(), Completion("Timed out waiting."));
        var second = await harness.Record(harness.NewExecution(), Completion("The server answered 500."));

        second.Signature.Should().NotBe(first.Signature);
        second.IsNewFailure.Should().BeTrue();
        second.OccurrenceCount.Should().Be(1);
    }

    [Fact]
    public async Task The_same_message_at_a_different_step_is_a_different_problem()
    {
        // Which step failed is part of the signature, because the same message at step 2 and
        // step 9 of a journey are different defects.
        var harness = new Harness();

        var first = await harness.Record(harness.NewExecution(),
            Completion(actions: new() { Action(2, ExecutionStatus.Failed) }));
        var second = await harness.Record(harness.NewExecution(),
            Completion(actions: new() { Action(9, ExecutionStatus.Failed) }));

        second.Signature.Should().NotBe(first.Signature);
    }

    [Fact]
    public async Task A_failure_with_no_message_at_all_still_gets_a_signature_and_clusters()
    {
        var harness = new Harness();

        var first = await harness.Record(harness.NewExecution(), Completion(message: null));
        var second = await harness.Record(harness.NewExecution(), Completion(message: null));

        first.RawMessage.Should().Contain("failed without an error message");
        second.OccurrenceCount.Should().Be(2);
    }

    // ---- a regression is not the same as a test that never passed -------------------

    [Fact]
    public async Task A_test_that_used_to_pass_and_now_fails_is_a_regression()
    {
        var harness = new Harness().WithEarlierPass();

        var failure = await harness.Record(harness.NewExecution(), Completion());

        failure.IsRegression.Should().BeTrue();
        failure.IsNewFailure.Should().BeTrue();
    }

    [Fact]
    public async Task A_test_that_has_never_passed_is_unfinished_work_and_not_a_regression()
    {
        // The distinction the gate's RegressionFailedCount rule exists for. Counting these as
        // regressions would block every release that adds a test before the feature lands.
        var harness = new Harness();

        var failure = await harness.Record(harness.NewExecution(), Completion());

        failure.IsRegression.Should().BeFalse();
    }

    [Fact]
    public async Task A_failure_already_seen_is_not_reported_as_a_fresh_regression_each_run()
    {
        // Otherwise one long-standing break reads as a new regression in every nightly run.
        var harness = new Harness().WithEarlierPass();

        await harness.Record(harness.NewExecution(), Completion());
        var second = await harness.Record(harness.NewExecution(), Completion());

        second.IsRegression.Should().BeFalse();
        second.IsNewFailure.Should().BeFalse();
    }

    // ---- secrets do not leak into a failure report ---------------------------------

    [Fact]
    public async Task A_secret_in_the_error_message_is_masked_before_it_is_stored()
    {
        // A failure message is shown in the console, put in a bug report and sent to a model.
        var harness = new Harness(secret: "Freight!2026");

        var failure = await harness.Record(harness.NewExecution(),
            Completion("Sign-in failed for ops.lead with password Freight!2026"));

        failure.RawMessage.Should().NotContain("Freight!2026");
        failure.RawMessage.Should().Contain(SecretMasker.Redacted);
    }

    [Fact]
    public async Task A_secret_in_the_stack_trace_is_masked_too()
    {
        var harness = new Harness(secret: "Freight!2026");

        var failure = await harness.Record(harness.NewExecution(),
            Completion(stack: "at fill('#password', 'Freight!2026')"));

        failure.RawStack.Should().NotContain("Freight!2026");
    }

    [Fact]
    public async Task A_bearer_token_in_a_message_is_masked_without_anyone_declaring_it()
    {
        var harness = new Harness();

        var failure = await harness.Record(harness.NewExecution(),
            Completion("Request failed: authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc.def"));

        failure.RawMessage.Should().NotContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
    }

    // ---- which step failed ----------------------------------------------------------

    [Fact]
    public async Task The_failing_step_is_taken_from_the_completion_when_it_carries_one()
    {
        var harness = new Harness();
        var execution = harness.NewExecution();

        var failure = await harness.Record(execution, Completion(actions: new()
        {
            Action(1, ExecutionStatus.Passed),
            Action(2, ExecutionStatus.Failed, "The button was not there.")
        }));

        // Step 2 in the signature: a different step would produce a different one.
        var atStepNine = await harness.Record(harness.NewExecution(),
            Completion(actions: new() { Action(9, ExecutionStatus.Failed, "The button was not there.") }));
        failure.Signature.Should().NotBe(atStepNine.Signature);
    }

    [Fact]
    public async Task The_failing_step_is_found_in_the_stored_rows_when_the_completion_has_none()
    {
        // The worker streams actions as they finish, so by the time a completion arrives its
        // own list is usually empty. Reading only the payload left the failing step
        // unidentified, the signature computed without it and TestActionId always null.
        var harness = new Harness();
        var execution = harness.NewExecution();
        harness.WithStoredAction(execution.Id, 1, ExecutionStatus.Passed, string.Empty)
               .WithStoredAction(execution.Id, 4, ExecutionStatus.Failed, "The button was not there.");

        var failure = await harness.Record(execution, Completion(message: null, actions: new()));

        failure.TestActionId.Should().NotBeNull();
        harness.Db.TestActions.AsNoTracking().First(a => a.Id == failure.TestActionId).Order.Should().Be(4);
    }

    [Fact]
    public async Task An_errored_step_counts_as_the_failing_one_when_nothing_is_marked_failed()
    {
        var harness = new Harness();

        var failure = await harness.Record(harness.NewExecution(), Completion(actions: new()
        {
            Action(1, ExecutionStatus.Passed),
            Action(3, ExecutionStatus.TimedOut, "Timed out.")
        }));

        failure.RawMessage.Should().NotBeEmpty();
        failure.Signature.Should().NotBeEmpty();
    }

    // ---- when the model is asked, and when it is not -------------------------------

    [Fact]
    public async Task With_ai_switched_off_no_model_is_ever_consulted()
    {
        var harness = new Harness(aiEnabled: false);

        await harness.Record(harness.NewExecution(),
            Completion("Something nobody has a rule for", consoleErrors: 3));

        harness.Ai.Calls.Should().BeEmpty();
    }

    [Fact]
    public async Task The_model_is_consulted_exactly_when_the_rules_were_not_confident()
    {
        // The contract, stated as a relationship rather than against one message whose
        // classification could change: a model call happens if and only if the project enabled
        // AI and the deterministic confidence fell below the floor. Spending a call to restate
        // a confident rule is spend without benefit; skipping one where the rules shrugged is
        // the judgement the feature exists for.
        foreach (var message in new[]
                 {
                     "locator.click: Timeout 30000ms exceeded waiting for locator('#raise')",
                     "The server answered 500.",
                     "something nobody has a rule for at all",
                     "net::ERR_CONNECTION_REFUSED"
                 })
        {
            var harness = new Harness(aiEnabled: true);
            var failure = await harness.Record(harness.NewExecution(), Completion(message));
            var analysis = harness.Db.FailureAnalyses.AsNoTracking().First(a => a.FailureId == failure.Id);

            if (analysis.Confidence >= 75)
            {
                harness.Ai.Calls.Should().BeEmpty($"the rules were confident about '{message}'");
            }
            else
            {
                harness.Ai.Calls.Should().ContainSingle($"the rules were unsure about '{message}'");
                harness.Ai.Calls[0].Kind.Should().Be(AiRequestKind.FailureAnalysis);
                harness.Ai.Calls[0].ProjectId.Should().Be(harness.Project.Id);
            }
        }
    }

    [Fact]
    public async Task A_model_that_fails_leaves_the_deterministic_analysis_rather_than_none()
    {
        // The provider being down must not cost the explanation the rules already produced. An
        // execution with no analysis at all reads in the console as a failure nobody looked at.
        var harness = new Harness(aiEnabled: true);
        harness.Ai.Answer = null;   // the provider refuses

        var failure = await harness.Record(harness.NewExecution(),
            Completion("something nobody has a rule for at all"));

        var analysis = harness.Db.FailureAnalyses.AsNoTracking().First(a => a.FailureId == failure.Id);
        analysis.ProducedByAi.Should().BeFalse();
        analysis.Summary.Should().NotBeNullOrWhiteSpace();
        analysis.Provider.Should().Be(LlmProviderKind.Local);
        analysis.Model.Should().Be("qanxt-rules-v1");
    }

    [Fact]
    public async Task A_model_that_answers_produces_the_analysis_and_is_recorded_as_its_author()
    {
        // A reader has to be able to tell a model's opinion from a rule's.
        var harness = new Harness(aiEnabled: true);
        harness.Ai.Answer = new GeneratedFailureAnalysis
        {
            Summary = "The invoice endpoint rejected the surcharge line.",
            LikelyCause = "The surcharge is computed on the gross amount.",
            Evidence = "The response body names the field.",
            SuggestedAction = "Check the surcharge basis.",
            Category = FailureCategory.ApplicationDefect,
            Confidence = 90,
            IsLikelyApplicationDefect = true,
            IsHealable = false
        };

        var failure = await harness.Record(harness.NewExecution(),
            Completion("something nobody has a rule for at all"));

        var analysis = harness.Db.FailureAnalyses.AsNoTracking().First(a => a.FailureId == failure.Id);
        analysis.ProducedByAi.Should().BeTrue();
        analysis.Summary.Should().Be("The invoice endpoint rejected the surcharge line.");
        analysis.Provider.Should().Be(LlmProviderKind.Anthropic);
        analysis.Model.Should().Be("a-model");
    }

    [Fact]
    public async Task A_deterministic_analysis_names_what_produced_it_so_it_can_be_audited()
    {
        // An analysis that says neither who wrote it nor which rules produced it cannot be
        // audited, and a reader cannot tell a rule's verdict from a model's.
        var harness = new Harness(aiEnabled: false);

        var failure = await harness.Record(harness.NewExecution(), Completion());

        var analysis = harness.Db.FailureAnalyses.AsNoTracking().First(a => a.FailureId == failure.Id);
        analysis.ProducedByAi.Should().BeFalse();
        analysis.Provider.Should().Be(LlmProviderKind.Local);
        analysis.Model.Should().Be("qanxt-rules-v1");
        analysis.Summary.Should().NotBeNullOrWhiteSpace();
    }

    [Fact]
    public async Task Every_failure_gets_an_analysis_even_when_the_rules_had_little_to_say()
    {
        var harness = new Harness(aiEnabled: false);

        var failure = await harness.Record(harness.NewExecution(), Completion("something odd"));

        harness.Db.FailureAnalyses.AsNoTracking().Should().Contain(a => a.FailureId == failure.Id);
    }

    [Fact]
    public async Task A_category_and_a_confidence_are_recorded_on_the_failure_itself()
    {
        var harness = new Harness();

        var failure = await harness.Record(harness.NewExecution(),
            Completion("The server answered 500.", network: new()
            {
                new NetworkEventPayload { StatusCode = 500, Url = "https://freight.test/api/orders" }
            }));

        failure.CategoryConfidence.Should().BeGreaterThan(0);
    }

    // ---- re-analysing on demand -----------------------------------------------------

    [Fact]
    public async Task Re_analysing_a_failure_that_does_not_exist_is_not_found()
    {
        var harness = new Harness();
        (await harness.Service.ReanalyseAsync(Guid.NewGuid())).IsSuccess.Should().BeFalse();
    }

    [Fact]
    public async Task Re_analysing_keeps_the_raw_failure_and_replaces_only_the_analysis()
    {
        // The raw failure is the evidence. An analysis is an opinion about it and may be
        // revised; the evidence may not.
        var harness = new Harness();
        var failure = await harness.Record(harness.NewExecution(), Completion("Timed out."));
        var rawBefore = failure.RawMessage;
        var signatureBefore = failure.Signature;

        var reanalysed = await harness.Service.ReanalyseAsync(failure.Id);

        reanalysed.IsSuccess.Should().BeTrue();
        var after = harness.Db.Failures.AsNoTracking().First(f => f.Id == failure.Id);
        after.RawMessage.Should().Be(rawBefore);
        after.Signature.Should().Be(signatureBefore);
        harness.Db.FailureAnalyses.AsNoTracking().Count(a => a.FailureId == failure.Id).Should().Be(1);
    }

    /// <summary>
    /// The browser reporting a response is not the page's script failing.
    ///
    /// The demo bank's supervisor screen, refused to a customer, logged one console line —
    /// Chromium's "Failed to load resource: the server responded with a status of 403" — and
    /// the screenshot step's timeout was then filed as an application defect: "the page did not
    /// finish rendering, and JavaScript errors were logged". No script ran. The stored count
    /// carries that line for every execution recorded before the fix, so re-analysis recounts
    /// from the stored lines rather than trusting it.
    /// </summary>
    [Fact]
    public async Task A_timeout_beside_only_a_failed_resource_line_is_a_timing_issue_on_reanalysis()
    {
        var harness = new Harness();
        var execution = harness.NewExecution();
        execution.ConsoleErrorCount = 1;   // as stored before the fix
        harness.WithConsoleLine(execution.Id, "error",
            "Failed to load resource: the server responded with a status of 403 (Forbidden)");
        var failure = await harness.Record(execution,
            Completion("locator.screenshot: Timeout 15000ms exceeded.", consoleErrors: 1));

        await harness.Service.ReanalyseAsync(failure.Id);

        harness.Db.Failures.AsNoTracking().First(f => f.Id == failure.Id).Category
            .Should().Be(FailureCategory.TimingIssue);
    }

    [Fact]
    public async Task A_timeout_beside_an_uncaught_exception_is_still_the_application_s_on_reanalysis()
    {
        // The paired case: the rule being narrowed is right when a script really did fail.
        var harness = new Harness();
        var execution = harness.NewExecution();
        execution.ConsoleErrorCount = 1;
        harness.WithConsoleLine(execution.Id, "pageerror", "TypeError: Cannot read properties of undefined (reading 'total')");
        var failure = await harness.Record(execution,
            Completion("locator.screenshot: Timeout 15000ms exceeded.", consoleErrors: 1));

        await harness.Service.ReanalyseAsync(failure.Id);

        harness.Db.Failures.AsNoTracking().First(f => f.Id == failure.Id).Category
            .Should().Be(FailureCategory.ApplicationDefect);
    }

    [Theory]
    [InlineData("error", "Failed to load resource: the server responded with a status of 404 (Not Found)", false)]
    [InlineData("error", "  failed to load resource: net::ERR_CONNECTION_REFUSED", false)]
    [InlineData("error", "Uncaught (in promise) Error: payment failed", true)]
    [InlineData("pageerror", "Failed to load resource: thrown by the application itself", true)]
    [InlineData("warn", "Something deprecated", false)]
    public void Which_console_lines_are_script_errors(string level, string message, bool expected)
        => ConsoleLines.IsScriptError(level, message).Should().Be(expected);

    [Fact]
    public async Task A_test_that_disconnected_the_network_itself_is_not_blamed_on_the_environment()
    {
        // IdentitySense's "tells the user when the network is down" was filed under "whoever runs
        // the test environment: it was unavailable" — for a network the test switched off.
        var harness = new Harness();
        var offline = new ActionResultPayload { Order = 3, Action = "setOffline", Description = "Disconnect the network", Status = ExecutionStatus.Passed };
        var assertion = new ActionResultPayload { Order = 5, Action = "assertRejected", Description = "Confirm the failure was reported", Status = ExecutionStatus.Failed,
            ErrorMessage = "Expected the submission to be refused with a reason, but nothing told the user what was wrong." };
        var dropped = new NetworkEventPayload { Method = "POST", Url = "http://app/api/settings", IsFailed = true, ActionOrder = 4 };

        var failure = await harness.Record(harness.NewExecution(), Completion(assertion.ErrorMessage,
            actions: new() { offline, assertion }, network: new() { dropped }));

        failure.Category.Should().Be(FailureCategory.ApplicationDefect);

        // Paired: the same failure with no disconnect step is still the network.
        var unexplained = await harness.Record(harness.NewExecution(), Completion(assertion.ErrorMessage,
            actions: new() { assertion }, network: new() { dropped }));
        unexplained.Category.Should().Be(FailureCategory.NetworkIssue);
    }

    [Fact]
    public async Task A_network_the_test_cut_is_seen_in_the_stored_steps_when_the_completion_carries_none()
    {
        // Live, the worker streams its steps and the completion's list arrives empty, so a check
        // that read only the completion never saw the disconnect: "tells the user when the
        // network is down" was still filed as the environment's network on clinic-spa.
        var harness = new Harness();
        const string message = "Expected the submission to be refused with a reason, but nothing told the user what was wrong.";
        var dropped = new NetworkEventPayload { Method = "GET", Url = "http://app/api/patients", IsFailed = true, ActionOrder = 4 };

        var cut = harness.NewExecution();
        harness.WithStoredStep(cut.Id, 1, BrowserActionType.Navigate, ExecutionStatus.Passed)
            .WithStoredStep(cut.Id, 3, BrowserActionType.SetOffline, ExecutionStatus.Passed)
            .WithStoredStep(cut.Id, 4, BrowserActionType.Click, ExecutionStatus.Passed)
            .WithStoredStep(cut.Id, 5, BrowserActionType.AssertFormRejected, ExecutionStatus.Failed, message);
        var failure = await harness.Record(cut, Completion(message, network: new() { dropped }));
        failure.Category.Should().Be(FailureCategory.ApplicationDefect);

        // Paired: the same stored steps with no disconnect are still the network.
        var uncut = harness.NewExecution();
        harness.WithStoredStep(uncut.Id, 1, BrowserActionType.Navigate, ExecutionStatus.Passed)
            .WithStoredStep(uncut.Id, 4, BrowserActionType.Click, ExecutionStatus.Passed)
            .WithStoredStep(uncut.Id, 5, BrowserActionType.AssertFormRejected, ExecutionStatus.Failed, message);
        var unexplained = await harness.Record(uncut, Completion(message, network: new() { dropped }));
        unexplained.Category.Should().Be(FailureCategory.NetworkIssue);
    }

    [Fact]
    public async Task A_session_the_test_ended_itself_does_not_explain_the_application_crashing()
    {
        // clinic-spa's "copes with the session disappearing" cleared the session, searched, and
        // the page threw "found.body.map is not a function". Filed as an authentication issue,
        // not the application's problem, on the strength of the 401 the test asked for.
        var harness = new Harness();
        const string message = "Expected the application to handle this without an error, but uncaught script error: found.body.map is not a function.";
        var refused = new NetworkEventPayload { Method = "GET", Url = "http://app/api/patients?q=x", StatusCode = 401, ActionOrder = 5 };

        var ended = harness.NewExecution();
        harness.WithStoredStep(ended.Id, 1, BrowserActionType.Navigate, ExecutionStatus.Passed)
            .WithStoredStep(ended.Id, 3, BrowserActionType.ClearCookies, ExecutionStatus.Passed)
            .WithStoredStep(ended.Id, 4, BrowserActionType.Click, ExecutionStatus.Passed)
            .WithStoredStep(ended.Id, 5, BrowserActionType.AssertNoServerError, ExecutionStatus.Failed, message);
        var failure = await harness.Record(ended, Completion(message, network: new() { refused }, consoleErrors: 1));
        failure.Category.Should().Be(FailureCategory.ApplicationDefect);

        // Paired: the same 401 with no step ending the session is still the session.
        var kept = harness.NewExecution();
        harness.WithStoredStep(kept.Id, 1, BrowserActionType.Navigate, ExecutionStatus.Passed)
            .WithStoredStep(kept.Id, 4, BrowserActionType.Click, ExecutionStatus.Passed)
            .WithStoredStep(kept.Id, 5, BrowserActionType.AssertNoServerError, ExecutionStatus.Failed, message);
        var unexplained = await harness.Record(kept, Completion(message, network: new() { refused }, consoleErrors: 1));
        unexplained.Category.Should().Be(FailureCategory.AuthenticationIssue);
    }

    // ---- limits ---------------------------------------------------------------------

    [Fact]
    public async Task A_message_longer_than_the_column_is_cut_rather_than_losing_the_failure()
    {
        var harness = new Harness();

        var failure = await harness.Record(harness.NewExecution(),
            Completion(new string('x', 20_000), stack: new string('y', 50_000)));

        failure.RawMessage!.Length.Should().Be(8000);
        failure.RawStack!.Length.Should().Be(20_000);
    }

    [Fact]
    public async Task A_failure_is_stamped_with_when_it_was_seen()
    {
        var harness = new Harness();
        var failure = await harness.Record(harness.NewExecution(), Completion());

        failure.FirstSeenAt.Should().Be(Now);
        failure.LastSeenAt.Should().Be(Now);
        failure.CreatedAt.Should().Be(Now);
    }
}
