using QaNxt.Application.Abstractions;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using StackExchange.Redis;

namespace QaNxt.IntegrationTests;

/// <summary>Taking jobs that will never run off the real Redis stream (task 27, after defect 146).
///
/// Against Redis rather than a stub, because the half worth testing is Redis's own: an entry a
/// worker has read and not acknowledged stays in the group's pending list after XDEL, and only
/// a real server shows whether it does.</summary>
[Collection(ApiCollection.Name)]
public class QueueRemoveTests(ApiFactory factory)
{
    [Fact]
    public async Task Removed_jobs_leave_the_stream_and_the_pending_list_and_their_neighbours_stay()
    {
        var queue = factory.Services.GetRequiredService<IJobQueue>();
        var redis = factory.Services.GetRequiredService<IConnectionMultiplexer>().GetDatabase();
        var stream = $"qanxt:test-remove:{Guid.NewGuid():N}";
        try
        {
            var unread = await queue.EnqueueAsync(stream, "execution", new { n = 1 });
            var read = await queue.EnqueueAsync(stream, "execution", new { n = 2 });
            var kept = await queue.EnqueueAsync(stream, "execution", new { n = 3 });

            // A worker reads the second one and has not acknowledged it.
            await redis.StreamCreateConsumerGroupAsync(stream, QueueNames.WorkerGroup, "0-0");
            var delivered = await redis.StreamReadGroupAsync(stream, QueueNames.WorkerGroup, "w1", "0-0", 1);
            delivered.Should().BeEmpty("'0-0' reads this consumer's own pending entries, of which there are none yet");
            var claimed = await redis.StreamReadGroupAsync(stream, QueueNames.WorkerGroup, "w1", ">", 2);
            claimed.Select(e => e.Id.ToString()).Should().Equal(unread, read);

            var removed = await queue.RemoveAsync(stream, new[] { unread, read });

            removed.Should().Be(2);
            (await queue.GetDepthAsync(stream)).Should().Be(1, "the job nobody cancelled is still waiting");
            (await redis.StreamRangeAsync(stream)).Single().Id.ToString().Should().Be(kept);
            var pending = await redis.StreamPendingAsync(stream, QueueNames.WorkerGroup);
            pending.PendingMessageCount.Should().Be(0, "an id whose job is gone must not be left for the reclaim loop");
        }
        finally { await redis.KeyDeleteAsync(stream); }
    }

    [Fact]
    public async Task Removing_from_a_stream_no_worker_has_read_needs_no_group()
    {
        var queue = factory.Services.GetRequiredService<IJobQueue>();
        var redis = factory.Services.GetRequiredService<IConnectionMultiplexer>().GetDatabase();
        var stream = $"qanxt:test-remove:{Guid.NewGuid():N}";
        try
        {
            var id = await queue.EnqueueAsync(stream, "execution", new { n = 1 });
            (await queue.RemoveAsync(stream, new[] { id, id, "" })).Should().Be(1);
            (await queue.GetDepthAsync(stream)).Should().Be(0);
            (await queue.RemoveAsync($"{stream}:absent", new[] { id })).Should().Be(0);
        }
        finally { await redis.KeyDeleteAsync(stream); }
    }
}
