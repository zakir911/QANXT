using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using QaNxt.Application.Abstractions;
using QaNxt.Domain.Common;
using QaNxt.Domain.Enums;
using QaNxt.Domain.Testing;

namespace QaNxt.Application.Testing;

public sealed record AcceptBehaviourRequest(string Reason);

public sealed record AcceptedBehaviour(Guid TestCaseId, string Reference, int StepOrder, string Previous, string Accepted, int Version, string Summary);

public interface IBehaviourChangeService
{
    /// <summary>A person accepts what a failing assertion read as the intended new behaviour.</summary>
    Task<Result<AcceptedBehaviour>> AcceptAsync(Guid testActionId, AcceptBehaviourRequest request, CancellationToken ct = default);
}

/// <summary>
/// REG-010: an intended change of behaviour, approved, rather than a person editing the test.
/// </summary>
/// <remarks>
/// <para>
/// A test failing because the application changed on purpose (a label reworded, a total now
/// including tax) is not a defect and is not fixed by editing the test by hand: the edit loses
/// who decided the old answer was wrong and why. Here a person accepts the value the failing
/// assertion read, with a reason. The test is versioned first, so the old expectation is kept and
/// can be compared. The new version is recorded against the person who accepted it. The test is
/// marked as edited by a person, so regeneration leaves it alone.
/// </para>
/// <para>
/// Only an assertion that reads one value it can be told to expect (text and field values) can be
/// accepted. The value is taken from the failure the worker recorded, never typed in, so what is
/// accepted is exactly what was observed. An empty reading is refused: a screen that lost its
/// content also reads empty, and accepting that would make a lost value the expected one. The
/// test must also still expect what it expected in that run; if it has changed since, the
/// failure is about an older test.
/// </para>
/// </remarks>
public sealed partial class BehaviourChangeService : IBehaviourChangeService
{
    private readonly IQaNxtDbContext _db;
    private readonly ICurrentUser _currentUser;
    private readonly IClock _clock;
    private readonly IAuditLogger _audit;

    public BehaviourChangeService(IQaNxtDbContext db, ICurrentUser currentUser, IClock clock, IAuditLogger audit)
    {
        _db = db;
        _currentUser = currentUser;
        _clock = clock;
        _audit = audit;
    }

    [GeneratedRegex("^Expected the element to contain \"(?<expected>.*)\" but it read \"(?<actual>.*)\" \\(waited \\d+ms\\)\\.$", RegexOptions.Singleline)]
    private static partial Regex TextFailure();

    [GeneratedRegex("^Expected the value \"(?<expected>.*)\" but found \"(?<actual>.*)\" \\(waited \\d+ms\\)\\.$", RegexOptions.Singleline)]
    private static partial Regex ValueFailure();

    /// <summary>What the worker's failure message says was expected and what was read, for the two assertions that can be accepted.</summary>
    public static (string Expected, string Actual)? Observed(BrowserActionType action, string? message)
    {
        if (message is null) return null;
        var match = action switch
        {
            BrowserActionType.AssertText => TextFailure().Match(message.Trim()),
            BrowserActionType.AssertValue => ValueFailure().Match(message.Trim()),
            _ => null
        };
        return match is { Success: true } ? (match.Groups["expected"].Value, match.Groups["actual"].Value) : null;
    }

    public async Task<Result<AcceptedBehaviour>> AcceptAsync(Guid testActionId, AcceptBehaviourRequest request, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(request.Reason))
            return Error.Validation("Say why the new behaviour is intended. It is what tells the next person this was a decision and not a defect.");
        var action = await _db.TestActions.FirstOrDefaultAsync(a => a.Id == testActionId, ct);
        if (action is null) return Error.NotFound("The step result");
        if (action.Status != ExecutionStatus.Failed) return Error.Validation("Only a failed assertion can be accepted as new behaviour.");
        if (action.TestStepId is null) return Error.Validation("This result is not tied to a step of the test, so there is nothing to change.");

        var step = await _db.TestSteps.Include(s => s.Assertions).FirstOrDefaultAsync(s => s.Id == action.TestStepId, ct);
        if (step is null) return Error.NotFound("The step");
        var observed = Observed(action.Action, action.ErrorMessage);
        if (observed is null)
            return Error.Validation("Only a text or field-value assertion that read a different value can be accepted. This failure did not read a value to accept.");
        var (expected, actual) = observed.Value;
        if (string.IsNullOrWhiteSpace(actual))
            return Error.Validation("The assertion read nothing. A screen that lost its content also reads empty, so an empty reading cannot be accepted as the new behaviour.");
        if (!string.Equals(step.Value, expected, StringComparison.Ordinal))
            return Error.Validation($"The test has changed since this run: the step now expects \"{step.Value}\", not \"{expected}\". Run it again and accept from that run.");

        var testCase = await _db.TestCases.Include(tc => tc.Steps).ThenInclude(s => s.Assertions).FirstAsync(tc => tc.Id == step.TestCaseId, ct);
        var who = _currentUser.UserId;
        var reason = request.Reason.Trim();
        _db.TestCaseVersions.Add(TestCaseHistory.SnapshotOf(testCase, $"Before accepting new behaviour at step {step.Order}.", who, _clock.UtcNow));
        step.Value = actual;
        testCase.Version++;
        testCase.UpdatedByUserId = who;
        var summary = $"Accepted new behaviour at step {step.Order}: \"{expected}\" is now \"{actual}\". Reason: {reason}";
        _db.TestCaseVersions.Add(TestCaseHistory.SnapshotOf(testCase, summary, who, _clock.UtcNow));
        await _db.SaveChangesAsync(ct);
        await _audit.LogAsync(AuditAction.TestCaseUpdated, nameof(TestCase), testCase.Id,
            $"{testCase.Reference}: {summary}", projectId: testCase.ProjectId, ct: ct);
        return Result<AcceptedBehaviour>.Success(new AcceptedBehaviour(testCase.Id, testCase.Reference, step.Order, expected, actual, testCase.Version, summary));
    }
}
