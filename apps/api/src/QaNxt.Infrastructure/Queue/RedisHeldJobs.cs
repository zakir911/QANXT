using QaNxt.Application.Abstractions;
using StackExchange.Redis;

namespace QaNxt.Infrastructure.Queue;

/// <summary>Held execution jobs (defect 273): one Redis list per run, and a set naming the runs
/// that hold any. Kept in Redis beside the queue they are bound for, so a restarted control
/// plane carries on topping up where it stopped.</summary>
public sealed class RedisHeldJobs : IHeldJobs
{
    private const string RunsKey = "qanxt:held:runs";
    private static string ListKey(Guid runId) => $"qanxt:held:{runId:N}";

    private readonly IConnectionMultiplexer _redis;

    public RedisHeldJobs(IConnectionMultiplexer redis) => _redis = redis;

    public async Task HoldAsync(Guid runId, IReadOnlyList<string> payloadsJson, CancellationToken ct = default)
    {
        if (payloadsJson.Count == 0) return;
        var db = _redis.GetDatabase();
        foreach (var chunk in payloadsJson.Chunk(500))
            await db.ListRightPushAsync(ListKey(runId), chunk.Select(p => (RedisValue)p).ToArray()).ConfigureAwait(false);
        await db.SetAddAsync(RunsKey, runId.ToString("N")).ConfigureAwait(false);
    }

    public async Task<IReadOnlyList<string>> TakeAsync(Guid runId, int count, CancellationToken ct = default)
    {
        if (count <= 0) return Array.Empty<string>();
        var values = await _redis.GetDatabase().ListLeftPopAsync(ListKey(runId), count).ConfigureAwait(false);
        return values is null ? Array.Empty<string>() : values.Where(v => v.HasValue).Select(v => v.ToString()).ToList();
    }

    public async Task<IReadOnlyList<Guid>> RunsAsync(CancellationToken ct = default)
    {
        var members = await _redis.GetDatabase().SetMembersAsync(RunsKey).ConfigureAwait(false);
        return members.Select(m => Guid.TryParseExact(m.ToString(), "N", out var id) ? id : (Guid?)null)
            .OfType<Guid>().OrderBy(id => id).ToList();
    }

    public async Task ForgetAsync(Guid runId, CancellationToken ct = default)
    {
        var db = _redis.GetDatabase();
        await db.KeyDeleteAsync(ListKey(runId)).ConfigureAwait(false);
        await db.SetRemoveAsync(RunsKey, runId.ToString("N")).ConfigureAwait(false);
    }
}
