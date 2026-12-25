namespace QaNxt.Application.Testing;

/// <summary>Which runs with tests still waiting in the queue have actually been abandoned.
///
/// A run whose own tests have not moved for the quiet period looks abandoned. It is not when
/// something else in the platform has moved in that time: tests from every run share one
/// queue, taken first in, first out, so a run started a minute after a large one waits its
/// turn behind all of it. Ending that run's tests as "no worker picked this up" was false in
/// two ways: a worker was running, and the tests never had their turn. Measured live on
/// 2026-12-25, two lab applications queued a minute apart: the worker finished about 1,200 of
/// the first run's tests while all 2,404 of the second run's were ended at twenty minutes, so
/// the second application's whole run said nothing.
///
/// Recent activity anywhere is the evidence a worker is alive and draining the queue. With
/// none anywhere for the quiet period, the worker is stopped or its queue is lost, and the
/// waiting runs are ended as before. What this gives up: with several queues, one lost while
/// another drains, the lost one's runs wait until everything is quiet. They are ended then;
/// they are never left running for ever.</summary>
public static class UnclaimedRuns
{
    public sealed record Candidate(Guid RunId, DateTimeOffset LastActivity);

    public static IReadOnlyList<Guid> Abandoned(
        IEnumerable<Candidate> candidates, DateTimeOffset? lastActivityAnywhere, DateTimeOffset cutoff)
    {
        if (lastActivityAnywhere is { } last && last >= cutoff) return Array.Empty<Guid>();
        return candidates.Where(c => c.LastActivity < cutoff).Select(c => c.RunId).ToList();
    }
}
