import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { assertBusinessRule } from '../src/execution/business-rules-page.js';
import { OracleError } from '../src/execution/form-oracles.js';

/** CMP-013: an age limit stated as a refusal and acceptance pair with dates relative to today. */
describe('an age limit, stated with relative dates', () => {
  let pool: BrowserPool; let context: BrowserContext; let page: Page; let server: Server; let base: string;
  let minimumAge = 18; const received: string[] = [];
  const FORM = '<form method="post" action="/register"><label>Date of birth <input name="dob"></label><button type="submit">Open account</button></form>';
  const ageOn = (dob: string) => {
    const [y, m, d] = dob.split('-').map(Number); const now = new Date();
    let age = now.getUTCFullYear() - y!;
    if (now.getUTCMonth() + 1 < m! || (now.getUTCMonth() + 1 === m! && now.getUTCDate() < d!)) age--;
    return age;
  };

  beforeAll(async () => {
    server = createServer((request, response) => {
      if (request.method === 'POST') {
        let body = ''; request.on('data', c => { body += c; });
        request.on('end', () => {
          const dob = new URLSearchParams(body).get('dob') ?? ''; received.push(dob);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(dob) || ageOn(dob) < minimumAge) { response.writeHead(422, { 'content-type': 'text/html' }); response.end('<h1>You must be 18 or over</h1>'); return; }
          response.writeHead(302, { location: '/done' }); response.end();
        });
        return;
      }
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(`<!doctype html><body>${request.url === '/done' ? '<h1>Account opened</h1>' : FORM}</body>`);
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const a = server.address(); base = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  beforeEach(async () => {
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 });
    page = await context.newPage(); minimumAge = 18; received.length = 0;
    await page.goto(`${base}/register`);
  });
  afterAll(async () => { await context?.close().catch(() => undefined); await pool?.close().catch(() => undefined); server.close(); });

  const rule = (dob: string, expectation: string) => `
rule AGE
  on      /register
  submit  dob = ${dob}
  expect  ${expectation}
`;
  const outcome = async (text: string) => { try { await assertBusinessRule(page, text); return undefined; } catch (e) { return e as Error; } };

  test('the application enforcing 18: one day short is refused and eighteen today is accepted, with the dates of this run', async () => {
    expect(await outcome(rule('{today - 18y + 1d}', 'refused'))).toBeUndefined();
    await page.goto(`${base}/register`);
    expect(await outcome(rule('{today - 18y}', 'accepted'))).toBeUndefined();
    expect(received.every(v => /^\d{4}-\d{2}-\d{2}$/.test(v))).toBe(true);
    expect(ageOn(received[0]!)).toBe(17);
    expect(ageOn(received[1]!)).toBe(18);
  }, 30_000);

  test('an application enforcing 16 instead is reported by the refusal rule', async () => {
    minimumAge = 16;
    expect(await outcome(rule('{today - 18y + 1d}', 'refused'))).toBeInstanceOf(OracleError);
  }, 30_000);
});
