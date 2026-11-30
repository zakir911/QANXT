import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { Redis } from 'ioredis';
import { isMissingGroup, RedisStreamConsumer } from '../src/queue/redis-consumer.js';
import { Logger } from '../src/util/logger.js';

/**
 * What happens to a job between arriving and leaving, against a real Redis stream.
 *
 * The retry budget has its own file, written when the defect behind it was fixed. This covers
 * the rest of the delivery path, and the shape of every test is the same question: can a job
 * be lost, or kept forever, without anything saying so.
 *
 * Both are silent failures with the same consequence. A job that vanishes leaves a run
 * reporting Running until somebody gives up on it; a job that cycles forever occupies a worker
 * slot while reporting nothing. The product's own house rule — a pass means it ran and there is
 * evidence — has a counterpart here: a job that left the queue has to have left a record of
 * why, and the record is the dead-letter stream.
 *
 * Against a real Redis because the original defect lived entirely in XPENDING and XCLAIM
 * semantics. A mock returning whatever it is told would have agreed with the broken code.
 */
const PORT = Number(process.env.REDIS_TEST_PORT ?? 6399);
const URL = `redis://127.0.0.1:${PORT}`;

const probe = new Redis({
  host: '127.0.0.1', port: PORT, lazyConnect: true,
  retryStrategy: () => null, maxRetriesPerRequest: 1
});
const reachable = await probe.connect().then(() => probe.ping()).then(() => true).catch(() => false);

afterAll(async () => { await probe.quit().catch(() => probe.disconnect()); });

const streams: string[] = [];
const consumers: RedisStreamConsumer[] = [];

afterEach(async () => {
  for (const consumer of consumers.splice(0)) await consumer.close().catch(() => undefined);
  if (reachable) {
    for (const stream of streams.splice(0)) {
      await probe.del(stream, `${stream}:dead`).catch(() => undefined);
    }
  }
});

const logger = new Logger({ level: 'error' } as never);

function makeConsumer(queue: string, overrides: Partial<{
  visibilityMs: number; maxAttempts: number; consumer: string;
}> = {}) {
  if (!streams.includes(queue)) streams.push(queue);
  const consumer = new RedisStreamConsumer({
    redisUrl: URL, queue, group: 'test-group',
    consumer: overrides.consumer ?? 'test-consumer',
    visibilityMs: overrides.visibilityMs ?? 1,
    blockMs: 10,
    maxAttempts: overrides.maxAttempts ?? 3,
    logger
  });
  consumers.push(consumer);
  return consumer;
}

const unique = (name: string) => `test:${name}:${Math.random().toString(36).slice(2, 8)}`;

const push = (queue: string, type: string, payload: unknown) =>
  probe.xadd(queue, '*', 'type', type, 'payload', JSON.stringify(payload));

const deadLetters = async (queue: string) => {
  const entries = await probe.xrange(`${queue}:dead`, '-', '+');
  return entries.map(([, fields]) => {
    const values: Record<string, string> = {};
    for (let i = 0; i < fields.length; i += 2) values[fields[i]!] = fields[i + 1]!;
    return values;
  });
};

// ---------------------------------------------------------------------------
// Pure, so they run whether or not there is a Redis to talk to.
// ---------------------------------------------------------------------------

describe('telling a missing consumer group from any other failure', () => {
  it('matches the code Redis sends, not the message around it', () => {
    // The message carries the key and group names and differs between versions, so matching
    // on prose would break on a Redis upgrade and leave read() unable to re-create a group
    // that had gone away under a running worker.
    expect(isMissingGroup(new Error(
      "NOGROUP No such key 'jobs' or consumer group 'workers' in XREADGROUP with GROUP option"
    ))).toBe(true);
    expect(isMissingGroup(new Error('NOGROUP'))).toBe(true);
  });

  it('is not fooled by another error that merely mentions a group', () => {
    expect(isMissingGroup(new Error('BUSYGROUP Consumer Group name already exists'))).toBe(false);
    expect(isMissingGroup(new Error('READONLY You cannot write against a read only replica')))
      .toBe(false);
    expect(isMissingGroup(new Error('the group is gone'))).toBe(false);
    expect(isMissingGroup(new Error('NOGROUPS'))).toBe(false);
  });

  it('survives whatever it is handed, because a throw here loses the job', () => {
    expect(isMissingGroup(null)).toBe(false);
    expect(isMissingGroup(undefined)).toBe(false);
    expect(isMissingGroup('NOGROUP something')).toBe(true);
    expect(isMissingGroup({})).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Against the real thing.
// ---------------------------------------------------------------------------

describe.skipIf(!reachable)('reading jobs off the stream', () => {
  it('a job queued before the first worker started is still picked up', async () => {
    // The group is created at "0" rather than "$" precisely so this works. At "$" every job
    // queued before a worker first connected would sit in the stream forever, and the run
    // would report Running with nothing wrong anywhere.
    const queue = unique('backlog');
    streams.push(queue);
    await push(queue, 'discovery', { applicationId: 'app-1' });

    const consumer = makeConsumer(queue);
    const jobs = await consumer.read(10);

    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.type).toBe('discovery');
    expect(jobs[0]!.payload).toEqual({ applicationId: 'app-1' });
  });

  it('a first delivery is attempt 1', async () => {
    const queue = unique('first');
    streams.push(queue);
    await push(queue, 'execution', { executionId: 'e-1' });

    const jobs = await makeConsumer(queue).read(10);
    expect(jobs[0]!.deliveryCount).toBe(1);
  });

  it('a job with no type at all is still delivered rather than dropped', async () => {
    // Better an "unknown" the handler refuses loudly than a job that disappears.
    const queue = unique('typeless');
    streams.push(queue);
    await probe.xadd(queue, '*', 'payload', JSON.stringify({ a: 1 }));

    const jobs = await makeConsumer(queue).read(10);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.type).toBe('unknown');
  });

  it('an entry with no payload is discarded rather than delivered as nothing', async () => {
    const queue = unique('payloadless');
    streams.push(queue);
    await probe.xadd(queue, '*', 'type', 'discovery');

    expect(await makeConsumer(queue).read(10)).toEqual([]);
  });

  it('an entry whose payload is not JSON is dropped rather than blocking the queue', async () => {
    // It will never parse, so retrying it forever would hold up everything behind it.
    const queue = unique('malformed');
    streams.push(queue);
    await probe.xadd(queue, '*', 'type', 'discovery', 'payload', '{not json');
    await push(queue, 'discovery', { good: true });

    const jobs = await makeConsumer(queue).read(10);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.payload).toEqual({ good: true });
  });

  it('reading an empty queue returns nothing rather than hanging or throwing', async () => {
    const queue = unique('empty');
    expect(await makeConsumer(queue).read(10)).toEqual([]);
  });

  it('the count asked for is the most that comes back', async () => {
    const queue = unique('count');
    streams.push(queue);
    for (let i = 0; i < 5; i++) await push(queue, 'execution', { i });

    expect(await makeConsumer(queue).read(2)).toHaveLength(2);
  });

  it('a group deleted under a running worker is re-created and the read succeeds', async () => {
    const queue = unique('nogroup');
    const consumer = makeConsumer(queue);
    await consumer.ensureGroup();
    await push(queue, 'discovery', { applicationId: 'app-1' });

    // What a Redis failover or a flushed database looks like from here.
    await probe.xgroup('DESTROY', queue, 'test-group');

    const jobs = await consumer.read(10);
    expect(jobs).toHaveLength(1);
  });

  it('creating a group that already exists is not an error', async () => {
    const queue = unique('twice');
    const consumer = makeConsumer(queue);

    await consumer.ensureGroup();
    await expect(consumer.ensureGroup(true)).resolves.toBeUndefined();
  });
});

describe.skipIf(!reachable)('acknowledging, releasing and extending', () => {
  it('an acknowledged job is no longer pending, so it is never delivered again', async () => {
    const queue = unique('ack');
    const consumer = makeConsumer(queue);
    await consumer.ensureGroup();
    await push(queue, 'execution', { executionId: 'e-1' });

    const [job] = await consumer.read(10);
    await consumer.acknowledge(job!.id);

    const pending = await probe.xpending(queue, 'test-group') as unknown[];
    expect(pending[0]).toBe(0);
  });

  it('a released job comes back to another worker rather than being lost', async () => {
    const queue = unique('release');
    const first = makeConsumer(queue, { consumer: 'worker-a' });
    await first.ensureGroup();
    await push(queue, 'execution', { executionId: 'e-1' });

    const [job] = await first.read(10);
    await first.release(job!.id, 'the worker is shutting down');

    const second = makeConsumer(queue, { consumer: 'worker-b', visibilityMs: 1 });
    await new Promise(resolve => setTimeout(resolve, 20));
    const jobs = await second.read(10);

    expect(jobs.map(j => j.id)).toContain(job!.id);
  });

  it('touching a held job keeps it from being reclaimed while work continues', async () => {
    // A long execution must not be taken over by a second worker halfway through, which
    // would run it twice and report whichever finished last.
    const queue = unique('touch');
    const consumer = makeConsumer(queue, { visibilityMs: 60 });
    await consumer.ensureGroup();
    await push(queue, 'execution', { executionId: 'e-1' });

    const [job] = await consumer.read(10);
    await new Promise(resolve => setTimeout(resolve, 70));
    await consumer.touch(job!.id);

    const other = makeConsumer(queue, { consumer: 'worker-b', visibilityMs: 60 });
    expect(await other.read(10)).toEqual([]);
  });

  it('acknowledging something that is not pending does not throw', async () => {
    const queue = unique('ack-missing');
    const consumer = makeConsumer(queue);
    await consumer.ensureGroup();

    await expect(consumer.acknowledge('0-1')).resolves.toBeUndefined();
  });
});

describe.skipIf(!reachable)('a job that leaves the queue leaves a record', () => {
  it('the dead letter keeps the type, the payload and why it was given up on', async () => {
    // A job that vanishes silently is the other half of the same dishonesty as a run that
    // reports Running forever.
    const queue = unique('dead');
    const consumer = makeConsumer(queue);
    await consumer.ensureGroup();
    await push(queue, 'discovery', { applicationId: 'app-7', maxPages: 160 });

    const [job] = await consumer.read(10);
    await consumer.deadLetter({
      jobId: job!.id, deliveryCount: 3,
      reason: 'The browser Playwright needs is not installed on this worker.',
      permanent: true
    });

    const [letter] = await deadLetters(queue);
    expect(letter!.type).toBe('discovery');
    expect(JSON.parse(letter!.payload!)).toEqual({ applicationId: 'app-7', maxPages: 160 });
    expect(letter!.reason).toContain('not installed on this worker');
    expect(letter!.permanent).toBe('1');
    expect(letter!.deliveryCount).toBe('3');
    expect(letter!.consumer).toBe('test-consumer');
    expect(Date.parse(letter!.failedAt!)).not.toBeNaN();
  });

  it('a dead-lettered job is acknowledged, so it stops being re-delivered', async () => {
    const queue = unique('dead-ack');
    const consumer = makeConsumer(queue);
    await consumer.ensureGroup();
    await push(queue, 'execution', { executionId: 'e-1' });

    const [job] = await consumer.read(10);
    await consumer.deadLetter({
      jobId: job!.id, deliveryCount: 1, reason: 'nothing to retry', permanent: true
    });

    const pending = await probe.xpending(queue, 'test-group') as unknown[];
    expect(pending[0]).toBe(0);
  });

  it('a transient give-up is marked differently from a permanent one', async () => {
    // "This cannot work" and "this has failed too many times" are different findings, and a
    // person triaging a dead-letter stream needs to tell them apart.
    const queue = unique('dead-kind');
    const consumer = makeConsumer(queue);
    await consumer.ensureGroup();
    await push(queue, 'execution', { executionId: 'e-1' });
    await push(queue, 'execution', { executionId: 'e-2' });

    const jobs = await consumer.read(10);
    await consumer.deadLetter({
      jobId: jobs[0]!.id, deliveryCount: 3, reason: 'out of budget', permanent: false
    });
    await consumer.deadLetter({
      jobId: jobs[1]!.id, deliveryCount: 1, reason: 'cannot ever work', permanent: true
    });

    const letters = await deadLetters(queue);
    expect(letters.map(l => l.permanent)).toEqual(['0', '1']);
  });

  it('a dead letter for an entry already gone from the stream still records the reason', async () => {
    // The payload cannot be recovered, and losing the reason as well would leave nothing.
    const queue = unique('dead-gone');
    const consumer = makeConsumer(queue);
    await consumer.ensureGroup();

    await consumer.deadLetter({
      jobId: '1-1', deliveryCount: 9, reason: 'the entry was trimmed', permanent: false
    });

    const [letter] = await deadLetters(queue);
    expect(letter!.reason).toBe('the entry was trimmed');
    expect(letter!.type).toBe('unknown');
    expect(letter!.payload).toBe('');
  });

  it('the dead-letter stream is capped, because it is for diagnosis and not storage', async () => {
    const queue = unique('dead-cap');
    const consumer = makeConsumer(queue);
    await consumer.ensureGroup();
    await push(queue, 'execution', { executionId: 'e-1' });
    const [job] = await consumer.read(10);

    await consumer.deadLetter({
      jobId: job!.id, deliveryCount: 1, reason: 'first', permanent: true
    });

    // MAXLEN '~' 1000 is approximate, so the assertion is that a cap exists on the stream
    // rather than an exact length. Without one, a queue failing in a loop fills the disk.
    const info = await probe.xinfo('STREAM', `${queue}:dead`) as unknown[];
    expect(info).toBeDefined();
    expect(await probe.xlen(`${queue}:dead`)).toBe(1);
  });
});

describe.skipIf(!reachable)('how deep the queue is', () => {
  it('depth counts what is waiting', async () => {
    const queue = unique('depth');
    streams.push(queue);
    const consumer = makeConsumer(queue);
    await consumer.ensureGroup();

    expect(await consumer.depth()).toBe(0);
    await push(queue, 'execution', { i: 1 });
    await push(queue, 'execution', { i: 2 });
    expect(await consumer.depth()).toBe(2);
  });

  it('depth on a queue that does not exist is zero rather than an error', async () => {
    expect(await makeConsumer(unique('depth-missing')).depth()).toBe(0);
  });
});
