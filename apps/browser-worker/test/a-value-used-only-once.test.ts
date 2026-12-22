import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { assertBusinessRule } from '../src/execution/business-rules-page.js';
import { OracleError } from '../src/execution/form-oracles.js';

/**
 * A value that may be used only once, stated by the owner as a rule. `{unique}` gives every
 * evaluation a value no earlier run used, so the first submission is accepted on every run and
 * the repeat is the only thing the verdict can be about. `{UNIQUE}` asks the same of a repeat
 * in capitals: an email registered twice under different case.
 */
describe('a value used only once', () => {
  let pool: BrowserPool; let context: BrowserContext; let page: Page; let server: Server; let base: string;
  let enforcesUnique = true; let foldsCase = true;
  const seen = new Set<string>(); const sent: string[] = [];
  const FORM = '<form method="post" action="/register"><input name="code"><input name="email"><button type="submit">Save</button></form>';

  beforeAll(async () => {
    server = createServer((request, response) => {
      if (request.method === 'POST') {
        let body = '';
        request.on('data', c => { body += c; });
        request.on('end', () => {
          const form = new URLSearchParams(body);
          const raw = `${form.get('code')}|${form.get('email')}`;
          sent.push(raw);
          const key = foldsCase ? raw.toLowerCase() : raw;
          if (enforcesUnique && seen.has(key)) { response.writeHead(409, { 'content-type': 'text/html' }); response.end('<h1>Already registered</h1>'); return; }
          seen.add(key);
          response.writeHead(302, { location: '/done' }); response.end();
        });
        return;
      }
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(`<!doctype html><body>${request.url === '/done' ? '<h1>Saved</h1>' : FORM}</body>`);
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const a = server.address(); base = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  beforeEach(async () => {
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 });
    page = await context.newPage(); enforcesUnique = true; foldsCase = true; sent.length = 0;
    await page.goto(`${base}/register`);
  });
  afterAll(async () => { await context?.close().catch(() => undefined); await pool?.close().catch(() => undefined); server.close(); });

  const rule = (second: string, expectation = 'refused') => `
rule CODE_USED_ONCE
  on      /register
  first   code = R-{unique}, email = qa+{unique}@example.test
  submit  ${second}
  expect  ${expectation}
`;
  const outcome = async (text: string) => { try { await assertBusinessRule(page, text); return undefined; } catch (e) { return e as Error; } };

  test('an application that refuses the repeat passes, and the value is new on every run', async () => {
    expect(await outcome(rule('code = R-{unique}, email = qa+{unique}@example.test'))).toBeUndefined();
    expect(sent).toHaveLength(2);
    expect(sent[0]).toBe(sent[1]);
    await page.goto(`${base}/register`);
    expect(await outcome(rule('code = R-{unique}, email = qa+{unique}@example.test'))).toBeUndefined();
    expect(sent[2]).not.toBe(sent[0]);
  }, 30_000);

  test('one that accepts the repeat is reported', async () => {
    enforcesUnique = false;
    expect(await outcome(rule('code = R-{unique}, email = qa+{unique}@example.test'))).toBeInstanceOf(OracleError);
  }, 30_000);

  test('{UNIQUE} sends the same value in capitals: a register that compares case-sensitively is reported', async () => {
    foldsCase = false;
    expect(await outcome(rule('code = R-{unique}, email = QA+{UNIQUE}@EXAMPLE.TEST'))).toBeInstanceOf(OracleError);
    expect(sent[1]).toBe(sent[0]!.replace(/qa\+(\w+)@example\.test/, (_, t) => `QA+${t.toUpperCase()}@EXAMPLE.TEST`));
  }, 30_000);

  test('and the paired control: a different value is accepted', async () => {
    expect(await outcome(rule('code = S-{unique}, email = other+{unique}@example.test', 'accepted'))).toBeUndefined();
  }, 30_000);
});
