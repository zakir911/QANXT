import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApiRequestDescriptor, ExecutionJob, ExecutionStepPlan, PlannedAssertion } from '@qa-nxt/shared-types';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { TestExecutor } from '../src/execution/executor.js';
import { Logger } from '../src/util/logger.js';

/**
 * API-021 executed: the chain the designer writes (ApiResourceChains.Plan, pinned step by step
 * in AResourceIsTakenThroughItsLifeTests) run through the real executor against a payee API
 * that can lie in each of the three ways only a chain catches.
 *   honest        every answer true                                pass
 *   lost-create   201 with an id, and nothing stored                fail at the first read
 *   lost-update   200 to the PATCH, and nothing changed             fail at the second read
 *   lost-delete   204 to the DELETE, and the record still readable  fail at the last read
 */
let mode = 'honest';
const payees = new Map<string, Record<string, unknown>>();
let server: Server; let base = ''; let pool: BrowserPool; let executor: TestExecutor; let artifactRoot = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = ''; req.on('data', c => { raw += c; }); req.on('end', () => {
      const send = (status: number, body?: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(body === undefined ? '' : JSON.stringify(body)); };
      const url = new URL(req.url ?? '/', 'http://x');
      const item = /^\/api\/payees\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'POST' && url.pathname === '/api/payees') {
        const id = `p-${payees.size + 100}`; const record = { id, ...JSON.parse(raw || '{}') };
        if (mode !== 'lost-create') payees.set(id, record);
        return send(201, record);
      }
      if (item) {
        const record = payees.get(item[1]!);
        if (req.method === 'GET') return record ? send(200, record) : send(404, { error: 'not found' });
        if (req.method === 'PATCH') { if (!record) return send(404); if (mode !== 'lost-update') Object.assign(record, JSON.parse(raw || '{}')); return send(200, record); }
        if (req.method === 'DELETE') { if (mode !== 'lost-delete') payees.delete(item[1]!); return send(204); }
      }
      send(404, { error: 'no route' });
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  artifactRoot = await mkdtemp(join(tmpdir(), 'qanxt-chain-'));
  pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  executor = new TestExecutor(pool, new Logger('error', {}, () => {}));
}, 60_000);

afterAll(async () => { await pool?.close(); server?.close(); if (artifactRoot) await rm(artifactRoot, { recursive: true, force: true }); });

let n = 0;
const step = (description: string, request: ApiRequestDescriptor, assertions: Array<Partial<PlannedAssertion> & { type: string }>): ExecutionStepPlan => {
  n++;
  return { testStepId: `s-${n}`, order: n, continueOnFailure: false, action: { action: 'apiRequest', description, apiRequest: request },
    assertions: assertions.map((a, i) => ({ assertionId: `a-${n}-${i}`, negate: false, isSoft: false, description: a.type, ...a })) as PlannedAssertion[] };
};
const item = '/api/payees/${data:chainId}';
const none = { mode: 'none' } as const;
const chain = () => [
  step('Create', { method: 'POST', path: '/api/payees', body: '{"nickname":"${unique:chain}","sortCode":"12-34-56"}', contentType: 'application/json', auth: none, capture: { chainId: 'id' } },
    [{ type: 'responseStatusIn', expected: '200-299' }]),
  step('Read it back', { method: 'GET', path: item, auth: none },
    [{ type: 'httpStatusEquals', expected: '200' }, { type: 'responseJsonPathEquals', attribute: 'nickname', expected: '${unique:chain}' }]),
  step('Change it', { method: 'PATCH', path: item, body: '{"nickname":"${unique:chainEdit}"}', contentType: 'application/json', auth: none },
    [{ type: 'responseStatusIn', expected: '200-299' }]),
  step('Read the change', { method: 'GET', path: item, auth: none }, [{ type: 'responseJsonPathEquals', attribute: 'nickname', expected: '${unique:chainEdit}' }]),
  step('Delete it', { method: 'DELETE', path: item, auth: none }, [{ type: 'responseStatusIn', expected: '200-299' }]),
  step('Ask again', { method: 'GET', path: item, auth: none, failOnErrorStatus: false }, [{ type: 'responseStatusIn', expected: '404,410' }])
];
const job = (steps: ExecutionStepPlan[]): ExecutionJob => ({
  jobId: 'job-chain', executionId: `exec-${Math.random().toString(36).slice(2, 10)}`, organizationId: 'o', projectId: 'p', testRunId: 'r',
  testCaseId: 'c', testCaseName: 'chain', testCaseVersion: 1, testCaseKind: 'api', attempt: 1, browser: 'chromium', headless: true,
  baseUrl: base, apiBaseUrl: base, auth: { strategy: 'none' }, steps, data: {}, secrets: {},
  capture: { video: false, trace: false, har: false, screenshotOnEveryAction: false, domSnapshotOnFailure: false },
  healing: { policy: 'never', confidenceThreshold: 90 }, allowScriptExecution: false, allowedHosts: ['127.0.0.1'], allowPrivateNetworks: true,
  defaultTimeoutMs: 8_000, callbackToken: 't', callbackBaseUrl: 'http://localhost:5080', correlationId: 'c'
});

describe('a resource taken through its life', () => {
  test('an honest API passes all six steps, carrying the new identifier and the run\'s marker between them', async () => {
    mode = 'honest'; payees.clear();
    const report = await executor.execute(job(chain()), { workerId: 'w', artifactRoot });
    expect(report.status, report.errorMessage).toBe('passed');
    expect(report.stepsPassed).toBe(6);
    expect(payees.size).toBe(0);
  }, 60_000);

  test.each([
    ['lost-create', 2],
    ['lost-update', 4],
    ['lost-delete', 6]
  ])('%s is caught at step %i, which a single call cannot catch', async (lie, failingStep) => {
    mode = lie as string; payees.clear();
    const report = await executor.execute(job(chain()), { workerId: 'w', artifactRoot });
    expect(report.status).toBe('failed');
    expect(report.stepsPassed).toBe((failingStep as number) - 1);
  }, 60_000);
});
