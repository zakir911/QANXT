/**
 * A job whose run is already over is dropped, acknowledged, and costs no browser.
 *
 * Defect 135 stopped a finished execution being restarted by the job that outlived it: the
 * control plane now refuses `started` with 409 for anything that is not still waiting to run.
 * The worker's side of that is this handler returning normally rather than throwing, because
 * the dispatcher acknowledges on a normal return and retries on a throw. The comment in the
 * handler states the stake exactly — "a queue full of jobs from killed runs is emptied at the
 * speed of one request each instead of one browser each" — and that is the difference between
 * a cancelled run's queue draining in seconds and the two hours 2,742 orphaned jobs once held.
 *
 * Nothing asserted it. The behaviour was a comment and a `return`.
 *
 * Driven through a real HTTP server rather than a stubbed client, because the thing under test
 * is how the handler reacts to a status the control plane sends, and a stub that returns a
 * chosen error object would be asserting my own idea of what a 409 looks like.
 */
import { describe, expect, it, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import { handleExecutionJob } from '../src/execution/execution-handler.js';
import type { BrowserPool } from '../src/browser/browser-pool.js';
import type { WorkerConfig } from '../src/config.js';
import { Logger } from '../src/util/logger.js';

/** Silent, so a dropped job's own log line does not become the test's output. */
const quietLogger = () => new Logger('error', {}, () => {});

const servers: Server[] = [];
afterEach(async () => {
  while (servers.length) {
    const server = servers.pop()!;
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

/** A control plane that answers `started` with `status`, and records every path it was asked. */
async function controlPlane(status: number): Promise<{ baseUrl: string; asked: string[] }> {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(`${request.method} ${request.url}`);
    request.resume();
    if (request.url?.endsWith('/started')) {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(status === 409
        ? { code: 'execution_already_finished',
            message: 'This execution is no longer waiting to run.' }
        : {}));
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{}');
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return { baseUrl: `http://127.0.0.1:${address.port}`, asked };
}

/** A pool that fails the test if anything asks it for a browser. */
const poolThatMustNotBeUsed = () => {
  let acquired = 0;
  const pool = {
    acquire: async () => { acquired += 1; throw new Error('a browser was acquired'); },
    release: async () => undefined,
    close: async () => undefined
  } as unknown as BrowserPool;
  return { pool, acquiredCount: () => acquired };
};

const config = {
  workerId: 'worker-under-test',
  workerToken: 'secret',
  jobVisibilityMs: 60_000
} as unknown as WorkerConfig;

const job = (baseUrl: string) => ({
  executionId: '11111111-1111-4111-8111-111111111111',
  testCaseId: '22222222-2222-4222-8222-222222222222',
  testCaseName: 'A test whose run was cancelled',
  organizationId: '33333333-3333-4333-8333-333333333333',
  projectId: '44444444-4444-4444-8444-444444444444',
  correlationId: 'corr-1',
  browser: 'chromium',
  attempt: 1,
  callbackBaseUrl: baseUrl,
  callbackToken: 'token',
  steps: []
}) as never;

describe('a job that outlived the run it was for', () => {
  it('is dropped without throwing, so the dispatcher acknowledges rather than retries', async () => {
    // The whole point. A throw here would be retried, and a queue of jobs from a killed run
    // would be worked repeatedly instead of drained.
    const plane = await controlPlane(409);
    const { pool } = poolThatMustNotBeUsed();

    await expect(handleExecutionJob(job(plane.baseUrl), pool, config, quietLogger()))
      .resolves.toBeUndefined();
  });

  it('costs no browser, which is what makes the drain fast', async () => {
    const plane = await controlPlane(409);
    const { pool, acquiredCount } = poolThatMustNotBeUsed();

    await handleExecutionJob(job(plane.baseUrl), pool, config, quietLogger());

    expect(acquiredCount()).toBe(0);
  });

  it('reports no verdict, so an honest record is not overwritten by a second one', async () => {
    // Defect 135's actual harm: a finished execution set back to Running and tested for real
    // hours later, overwriting the verdict a reaper had already recorded.
    const plane = await controlPlane(409);
    const { pool } = poolThatMustNotBeUsed();

    await handleExecutionJob(job(plane.baseUrl), pool, config, quietLogger());

    const reported = plane.asked.filter(path => !path.endsWith('/started'));
    expect(reported, `the worker also sent: ${reported.join(', ')}`).toEqual([]);
  });

  it('the quiet drop is specific to the 409, and nothing else', async () => {
    // The paired acceptance case, per defect 92. A handler that returned quietly whatever the
    // control plane said would pass all three tests above and establish nothing, so this one
    // shows the same handler does NOT return quietly when `started` succeeds.
    //
    // The job fixture here is deliberately minimal — enough to reach `started` and no more —
    // so "it proceeded" shows up as the executor throwing on what the fixture does not carry,
    // not as a test run. That is the evidence, and it is weaker than driving a real execution
    // on purpose: the claim is only that the drop is caused by the 409, which is exactly what
    // defect 135 turns on. A complete execution is covered by the suites that run one.
    const plane = await controlPlane(200);
    const { pool } = poolThatMustNotBeUsed();

    const outcome = await handleExecutionJob(
      job(plane.baseUrl), pool, config, quietLogger()
    ).then(() => 'returned quietly', () => 'went further');

    expect(outcome, 'a startable execution must not be dropped at `started`')
      .toBe('went further');
  });

  it('a control plane that is merely broken is NOT dropped — it is retried', async () => {
    // Mutation found this missing, and the mutation that found it is not academic: deleting
    // `&& error.status === 409` so that *every* ControlPlaneError drops quietly passed all five
    // tests that were here, because the acceptance case used a 200 and never reached that
    // branch at all.
    //
    // What that mutation would cause is the exact harm the handler's own doc comment warns
    // about one screen up: "a worker that quietly drops a run leaves an execution stuck in
    // Running forever, which reads to a user as a platform that lost their test rather than a
    // test that failed." A 500 from `started` is the control plane having a bad minute. The
    // job has to come back.
    const plane = await controlPlane(500);
    const { pool } = poolThatMustNotBeUsed();

    const outcome = await handleExecutionJob(
      job(plane.baseUrl), pool, config, quietLogger()
    ).then(() => 'dropped quietly', () => 'thrown, so the dispatcher retries');

    expect(outcome, 'only "this execution is finished" may be dropped; a broken plane must not be')
      .toBe('thrown, so the dispatcher retries');
  });

  it('a dropped job asks the control plane exactly once', async () => {
    // The cost of a stale job, stated as a number rather than as "fast": one HTTP round trip,
    // no browser, no artifact directory kept, no verdict. That is why a cancelled run's queue
    // drains in seconds, and it is the measurable half of defect 135's remainder — the entries
    // are not purged from the stream, so this is what each one costs on its way out.
    const plane = await controlPlane(409);
    const { pool } = poolThatMustNotBeUsed();

    await handleExecutionJob(job(plane.baseUrl), pool, config, quietLogger());

    expect(plane.asked).toEqual([
      'POST /api/v1/worker/executions/11111111-1111-4111-8111-111111111111/started'
    ]);
  });
});
