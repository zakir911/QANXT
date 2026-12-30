namespace QaNxt.Application.Abstractions;

/// <summary>
/// Execution jobs a large run has built but not yet put on the queue (defect 273).
///
/// The execution queue is one stream read in arrival order. A run that queued all 2,612 of its
/// tests at once put every other project behind all of them, so a ten-test smoke run started
/// after it waited for the whole of it. A large run now queues a window of its tests and holds
/// the rest here; <see cref="Testing.HeldJobDispatcher"/> keeps each run topped up to that
/// window, every run in turn, so another project waits behind at most one window.
///
/// Payloads are held exactly as they would have been queued. Nothing in one expires: it
/// carries the test and the application's configuration, not a token with a lifetime.
/// </summary>
public interface IHeldJobs
{
    /// <summary>Adds payloads, in order, to what the run is holding.</summary>
    Task HoldAsync(Guid runId, IReadOnlyList<string> payloadsJson, CancellationToken ct = default);

    /// <summary>Removes and returns up to <paramref name="count"/> payloads, oldest first.</summary>
    Task<IReadOnlyList<string>> TakeAsync(Guid runId, int count, CancellationToken ct = default);

    /// <summary>Runs that are holding payloads, or were and have not been forgotten.</summary>
    Task<IReadOnlyList<Guid>> RunsAsync(CancellationToken ct = default);

    /// <summary>Drops whatever the run still holds.</summary>
    Task ForgetAsync(Guid runId, CancellationToken ct = default);
}

/// <summary>How many of one run's tests may wait on the queue at once.</summary>
public sealed record DispatchWindow(int PerRun)
{
    /// <summary>
    /// Thirty: with six browsers taking a test every few seconds each, that is about half a
    /// minute of work queued ahead of each run, which keeps a lone run's workers busy between
    /// top-ups every two seconds and bounds what another project waits behind to the same half
    /// minute. A deployment with more browsers than this raises it
    /// (<c>Execution:DispatchWindowPerRun</c>); below the browsers it has, a lone run would
    /// leave some idle.
    /// </summary>
    public const int Default = 30;

    public static DispatchWindow From(int? configured) => new(Math.Clamp(configured ?? Default, 6, 100_000));
}
