import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecutionJob } from '@qa-nxt/shared-types';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { TestExecutor } from '../src/execution/executor.js';
import { Logger } from '../src/util/logger.js';

/**
 * API-014 executed: the token tests ApiTestService.TokenTests writes, run through the real
 * executor against an endpoint that checks only that a token is present (the defect) and its
 * twin that checks the token is the one it issued and has not expired.
 */
const issued = 'tok-live', expired = 'tok-old', narrow = 'tok-auditor';
let strict = true; let server: Server; let base = ''; let pool: BrowserPool; let executor: TestExecutor; let root = '';
const seen: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    seen.push(token ?? '(none)');
    const ok = strict ? token === issued : token !== undefined;
    res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' }).end(ok ? '{"id":7}' : '{"error":"unauthorised"}');
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  root = await mkdtemp(join(tmpdir(), 'qanxt-tok-'));
  pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  executor = new TestExecutor(pool, new Logger('error', {}, () => {}));
}, 60_000);
afterAll(async () => { await pool?.close(); server?.close(); if (root) await rm(root, { recursive: true, force: true }); });

const job = (token: string): ExecutionJob => ({
  jobId: 'j', executionId: `e-${Math.random().toString(36).slice(2, 10)}`, organizationId: 'o', projectId: 'p', testRunId: 'r',
  testCaseId: 'c', testCaseName: 'token', testCaseVersion: 1, testCaseKind: 'api', attempt: 1, browser: 'chromium', headless: true,
  baseUrl: base, apiBaseUrl: base, auth: { strategy: 'none' },
  steps: [{ testStepId: 's', order: 1, continueOnFailure: false,
    action: { action: 'apiRequest', description: 'GET with a token', apiRequest: { method: 'GET', path: '/api/accounts/7', auth: { mode: 'bearer', token }, failOnErrorStatus: false } },
    assertions: [{ assertionId: 'a', type: 'responseStatusIn', expected: '401,403', negate: false, isSoft: false, description: 'refused' }] }],
  data: {}, secrets: { expiredToken: expired, auditorToken: narrow },
  capture: { video: false, trace: false, har: false, screenshotOnEveryAction: false, domSnapshotOnFailure: false },
  healing: { policy: 'never', confidenceThreshold: 90 }, allowScriptExecution: false, allowedHosts: ['127.0.0.1'], allowPrivateNetworks: true,
  defaultTimeoutMs: 8_000, callbackToken: 't', callbackBaseUrl: 'http://localhost:5080', correlationId: 'c'
} as ExecutionJob);

describe('tokens not good for an endpoint', () => {
  test.each(['${unique:notAToken}', '${secret:expiredToken}', '${secret:auditorToken}'])('%s is refused by an endpoint that checks the token', async token => {
    strict = true;
    const report = await executor.execute(job(token), { workerId: 'w', artifactRoot: root });
    expect(report.status, report.errorMessage).toBe('passed');
  }, 60_000);

  test.each(['${unique:notAToken}', '${secret:expiredToken}', '${secret:auditorToken}'])('%s fails against one that only checks a token is present', async token => {
    strict = false;
    const report = await executor.execute(job(token), { workerId: 'w', artifactRoot: root });
    expect(report.status).toBe('failed');
  }, 60_000);

  test('the made-up token is a fresh value of the run, not a literal', () => {
    expect(seen.some(t => /^qanxt-[0-9a-f]+/.test(t))).toBe(true);
    expect(seen).toContain(expired);
  });
});
