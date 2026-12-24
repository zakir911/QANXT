import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { Redis } from 'ioredis';
import { RedisStreamConsumer } from '../src/queue/redis-consumer.js';

/**
 * TSC-036, against a real Redis: a worker that restarts under its own name takes back the job it
 * was running when it stopped, at once, rather than after the fifteen-minute visibility window.
 * Beside it: another worker's job is left alone, a finished job is not resumed, and a job that
 * has used its budget is dead-lettered instead of resumed.
 */
const url = process.env.REDIS_URL ?? 'redis://localhost:6379';
const reachable = await (async () => {
  const probe = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 0, connectTimeout: 1000 });
  try { await probe.connect(); await probe.ping(); return true; } catch { return false; } finally { probe.disconnect(); }
})();

describe.skipIf(!reachable)('resuming on restart', () => {
  const queue = `qanxt:test-resume:${process.pid}:${Date.now()}`;
  const group = 'qanxt-workers';
  let redis: Redis;
  const logger = () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() });
  const consumer = (name: string, log = logger()) => ({
    log,
    worker: new RedisStreamConsumer({ redisUrl: url, queue, group, consumer: name, visibilityMs: 15 * 60_000, blockMs: 50, maxAttempts: 3, logger: log as never })
  });
  const add = (jobId: string) => redis.xadd(queue, '*', 'type', 'execution', 'payload', JSON.stringify({ jobId }));
  const stop = async (w: RedisStreamConsumer) => { await (w as unknown as { close?: () => Promise<void> }).close?.(); (w as unknown as { redis: Redis }).redis.disconnect(); };

  beforeAll(async () => { redis = new Redis(url); });
  afterAll(async () => { await redis.del(queue, `${queue}:dead`); redis.disconnect(); });

  test('the job a worker held is resumed by its restart, and only by its restart', async () => {
    await add('held'); await add('finished'); await add('theirs');
    const before = consumer('worker-7');
    const taken = await before.worker.read(2);
    expect(taken.map(j => (j.payload as { jobId: string }).jobId)).toEqual(['held', 'finished']);
    await before.worker.acknowledge(taken[1]!.id);
    const other = consumer('worker-9');
    const theirs = await other.worker.read(1);
    expect(theirs.map(j => (j.payload as { jobId: string }).jobId)).toEqual(['theirs']);
    await stop(before.worker);

    // A fresh process under another name takes nothing: the job is not yet idle for the window.
    const stranger = consumer('worker-8');
    expect(await stranger.worker.read(5)).toEqual([]);
    await stop(stranger.worker);

    const after = consumer('worker-7');
    const resumed = await after.worker.read(5);
    expect(resumed.map(j => [(j.payload as { jobId: string }).jobId, j.deliveryCount])).toEqual([['held', 2]]);
    expect(after.log.warn).toHaveBeenCalledWith('Resuming jobs this worker held when it stopped', { queue, count: 1 });
    // Resumed once per start: the next read does not hand the same job out again.
    expect(await after.worker.read(5)).toEqual([]);
    await after.worker.acknowledge(resumed[0]!.id);
    await stop(after.worker);
    await other.worker.acknowledge(theirs[0]!.id);
    await stop(other.worker);
  }, 30_000);

  test('a job that keeps stopping its worker is dead-lettered instead of resumed', async () => {
    await add('doomed');
    let attempt: RedisStreamConsumer | undefined;
    for (let i = 0; i < 3; i++) {
      attempt = consumer('worker-3').worker;
      const jobs = await attempt.read(1);
      expect(jobs.map(j => j.deliveryCount)).toEqual([i + 1]);
      await stop(attempt);
    }
    const last = consumer('worker-3');
    expect(await last.worker.read(1)).toEqual([]);
    const dead = await redis.xrange(`${queue}:dead`, '-', '+');
    expect(dead).toHaveLength(1);
    expect(dead[0]![1]).toContain('The job was still running on 3 deliveries when its worker stopped, which is its limit of 3. It was not resumed again.');
    expect(await redis.xpending(queue, group)).toEqual([0, null, null, null]);
    await stop(last.worker);
  }, 30_000);

  /** Resumed a batch at a time; a held job finished by the time its batch comes is not handed out. */
  test('a held job acknowledged since the restart is not resumed', async () => {
    await add('first'); await add('second');
    const before = consumer('worker-5');
    const taken = await before.worker.read(2);
    await stop(before.worker);

    const after = consumer('worker-5');
    expect((await after.worker.read(1)).map(j => (j.payload as { jobId: string }).jobId)).toEqual(['first']);
    await redis.xack(queue, group, taken[1]!.id);
    expect(await after.worker.read(1)).toEqual([]);
    await after.worker.acknowledge(taken[0]!.id);
    await stop(after.worker);
  }, 30_000);
});
