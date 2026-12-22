import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { BrowserContext, Page } from 'playwright';
import type { BrowserAction } from '@qa-nxt/shared-types';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { runAction, type ActionContext } from '../src/execution/action-runner.js';
import { Logger } from '../src/util/logger.js';

/**
 * An IdentitySense report: "refuses zero in Liveliness Threshold" failed as Unknown at 30% with
 * "locator.fill: Error: Malformed value". The field is a slider whose minimum is above zero; the
 * browser snapped the value back and Playwright reported the mismatch in its own words. The step
 * now says what happened, which is what the classifier files as a test problem.
 */
describe('a control that will not hold the value it is given', () => {
  let pool: BrowserPool;
  let context: BrowserContext;
  let page: Page;
  let server: Server;
  let base: string;
  const logger = new Logger('error', {}, () => {});

  beforeAll(async () => {
    server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(`<!doctype html><html><body>
        <label for="t">Liveliness Threshold</label><input id="t" type="range" min="50" max="100" step="5" value="70">
        <label for="n">Count</label><input id="n" type="number" min="50" max="100">
      </body></html>`);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    pool = new BrowserPool(true, logger);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 });
    page = await context.newPage();
    await page.goto(base);
  }, 60_000);

  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  const actionContext = (): ActionContext => ({
    defaultTimeoutMs: 3000, allowScriptExecution: false, allowedHosts: ['127.0.0.1'],
    allowPrivateNetworks: true, baseUrl: base,
    resolveValue: raw => raw, resolveTemplate: raw => raw
  });
  const fill = (id: string, value: string) => runAction(page, {
    action: 'fill', description: `Enter ${value}`, value,
    target: { strategy: 'css', value: `#${id}` }
  } as BrowserAction, actionContext());

  test('a slider refusing zero is said as that, with what it kept and its range', async () => {
    const failure = await fill('t', '0').then(() => null, (error: unknown) => String(error));
    expect(failure).toContain('The control will not hold "0"');
    expect(failure).toContain('it is a slider');
    expect(failure).toContain('kept "50"');
    expect(failure).toContain('allows 50 to 100 in steps of 5');
    expect(failure).not.toContain('Malformed value');
  }, 30_000);

  test('a value the slider can hold is set as before', async () => {
    await fill('t', '85');
    expect(await page.locator('#t').inputValue()).toBe('85');
  }, 30_000);

  test('a number box takes an out-of-range value, because a person can type it', async () => {
    await fill('n', '0');
    expect(await page.locator('#n').inputValue()).toBe('0');
  }, 30_000);
});
