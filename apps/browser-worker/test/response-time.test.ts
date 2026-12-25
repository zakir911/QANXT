import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertResponseTimeWithin, percentile } from '../src/execution/site-audits.js';

/** A clock that reports each call taking the next of the scripted durations, warm-up first. */
function scripted(durations: number[]) {
  let now = 0; let starting = true; let i = 0;
  return () => { if (!starting) now += durations[i++] ?? 0; starting = !starting; return now; };
}

let server: Server; let base = ''; let pool: BrowserPool; let context: BrowserContext; let page: Page;
let calls = 0;
beforeAll(async () => {
  server = createServer((req, res) => {
    calls++;
    if (req.url === '/api/orders') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('[{"id":1}]'); }
    if (req.url === '/api/flaky') { res.writeHead(calls % 5 === 0 ? 503 : 200); return res.end('{}'); }
    if (req.url === '/api/slow') { setTimeout(() => { res.writeHead(200); res.end('{}'); }, 120); return; }
    res.writeHead(403); res.end('no');
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  const browser = await pool.acquire('chromium');
  context = await browser.newContext(); page = await context.newPage();
}, 60000);
afterAll(async () => { await context?.close(); await pool?.close(); server?.close(); });

const value = (path: string, limitMs: number, samples = 20) => JSON.stringify({ base, method: 'GET', path, limitMs, samples });

describe('API-028: a read against the time the owner stated', () => {
  test('the 95th percentile is the 19th of twenty, so one slow call passes and two fail', async () => {
    const fast = Array(20).fill(100);
    const one = [...fast]; one[7] = 900;
    const two = [...fast]; two[3] = 900; two[11] = 800;
    calls = 0;
    await expect(assertResponseTimeWithin(page, value('/api/orders', 500), scripted([50, ...one])))
      .resolves.toBe('20 calls to GET /api/orders: median 100 ms, 95th percentile 100 ms, slowest 900 ms, within the stated 500 ms; 1 of 20 calls took longer, which the 95th percentile allows.');
    expect(calls).toBe(21);
    const failed = await assertResponseTimeWithin(page, value('/api/orders', 500), scripted([50, ...two])).catch(e => e);
    expect(failed).toBeInstanceOf(OracleError);
    expect(failed.message).toBe('20 calls to GET /api/orders: median 100 ms, 95th percentile 800 ms, slowest 900 ms. The stated limit is 500 ms, and 2 of 20 calls took longer.');
  });

  test('a call taking exactly the limit is within it', async () => {
    const atLimit = Array(20).fill(100); atLimit[19] = 500;
    await expect(assertResponseTimeWithin(page, value('/api/orders', 500), scripted([50, ...atLimit]))).resolves.toMatch(/slowest 500 ms, within the stated 500 ms\.$/);
  });

  test('the warm-up is not counted', async () => {
    await expect(assertResponseTimeWithin(page, value('/api/orders', 500), scripted([5000, ...Array(20).fill(100)]))).resolves.toMatch(/slowest 100 ms, within the stated 500 ms\.$/);
  });

  test('timed on a real clock, a read slower than its limit fails', async () => {
    await expect(assertResponseTimeWithin(page, value('/api/slow', 40, 5))).rejects.toThrow(OracleError);
  });

  test('an error answer is not timed: refused at once, or partway through', async () => {
    const refused = await assertResponseTimeWithin(page, value('/api/secret', 500)).catch(e => e);
    expect(refused).toBeInstanceOf(InconclusiveError);
    expect(refused.message).toBe('Not evaluated: GET /api/secret answered 403, and the time an error takes says nothing about how fast the read is.');
    calls = 1;
    const flaky = await assertResponseTimeWithin(page, value('/api/flaky', 500)).catch(e => e);
    expect(flaky).toBeInstanceOf(InconclusiveError);
    expect(flaky.message).toMatch(/^Not evaluated: call \d+ of 20 to GET \/api\/flaky answered 503, so the timings are not of the read\.$/);
  });

  test('nearest-rank percentile', () => {
    expect(percentile([5, 1, 4, 2, 3], 0.5)).toBe(3);
    expect(percentile(Array.from({ length: 20 }, (_, i) => i + 1), 0.95)).toBe(19);
    expect(percentile([7], 0.95)).toBe(7);
  });
});
