import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { ActionError, evaluateAssertion, runAction, urlShapePattern, type ActionContext } from '../src/execution/action-runner.js';
import { Logger } from '../src/util/logger.js';

/**
 * "Confirm the address is /verifications/{id}" accepts whichever record the journey opened.
 *
 * IdentitySense's navigation test pressed the first row's View on a live "Recent verifications"
 * list and demanded /verifications/554376799327, the record first at discovery. A newer record
 * had arrived above it, the test opened that one, and the application was reported wrong.
 */
describe('an address shape', () => {
  let pool: BrowserPool;
  let context: BrowserContext;
  let page: Page;

  beforeAll(async () => {
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
    context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 });
    page = await context.newPage();
  }, 120_000);

  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close();
  });

  const ctx = { defaultTimeoutMs: 1500, allowScriptExecution: false, allowedHosts: ['example.test'],
    allowPrivateNetworks: true, baseUrl: 'https://example.test', resolveValue: (v: string) => v, resolveTemplate: (v: string) => v } as unknown as ActionContext;
  const at = async (url: string) => {
    await page.route('**/*', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>x</title>' }));
    await page.goto(url);
  };
  const assertUrl = (expected: string) => runAction(page, { action: 'assertUrl', description: 'Confirm the address', expected } as never, ctx);

  test('any record of the right shape passes', async () => {
    await at('https://example.test/IDSenseAdmin/verifications/280314301107?sessionId=d03&filter=all');
    await expect(assertUrl('/IDSenseAdmin/verifications/{id}')).resolves.toBeUndefined();
  });

  test('a different screen still fails, and says it was a shape', async () => {
    // The paired case: the shape is not "anything".
    await at('https://example.test/IDSenseAdmin/verifications');
    await expect(assertUrl('/IDSenseAdmin/verifications/{id}')).rejects.toThrow(ActionError);
    await at('https://example.test/IDSenseAdmin/monitor/280314301107');
    await expect(assertUrl('/IDSenseAdmin/verifications/{id}')).rejects.toThrow(/have the shape "\/IDSenseAdmin\/verifications\/\{id\}"/);
  });

  test('a placeholder is one segment, not the rest of the address', () => {
    const pattern = new RegExp(urlShapePattern('/a/{id}/edit')!);
    expect(pattern.test('https://h/a/42/edit')).toBe(true);
    expect(pattern.test('https://h/a/42/x/edit')).toBe(false);
    expect(pattern.test('https://h/a/42/editor')).toBe(false);
  });

  test('an address with no placeholder is matched as text, as before', async () => {
    expect(urlShapePattern('/search?q=a.b')).toBeNull();
    await at('https://example.test/IDSenseAdmin/verifications/554376799327');
    await expect(assertUrl('/IDSenseAdmin/verifications/554376799327')).resolves.toBeUndefined();
    await expect(assertUrl('/IDSenseAdmin/verifications/1')).rejects.toThrow(/to contain/);
  });

  // The third IdentitySense report: the designer's "Confirm the address is …" step becomes a
  // urlContains assertion on its way to the worker, and that path compared the text literally,
  // so the shape the action path had learned was lost and BUG-04 came back on the new build.
  const urlContains = (expected: string) =>
    evaluateAssertion(page, { type: 'urlContains', expected, description: 'Confirm the address' } as never, ctx);

  test('the same shape holds when the check arrives as an assertion', async () => {
    await at('https://example.test/IDSenseAdmin/verifications/280314301107?sessionId=d03&filter=all');
    expect((await urlContains('/IDSenseAdmin/verifications/{id}')).failure).toBeNull();
  });

  test('as an assertion, a different screen still fails and says it was a shape', async () => {
    await at('https://example.test/IDSenseAdmin/monitor/280314301107');
    expect((await urlContains('/IDSenseAdmin/verifications/{id}')).failure).toMatch(/have the shape "\/IDSenseAdmin\/verifications\/\{id\}"/);
    await at('https://example.test/IDSenseAdmin/verifications');
    expect((await urlContains('/IDSenseAdmin/verifications/{id}')).failure).not.toBeNull();
  });

  test('an address with no shape in it is still compared as text', async () => {
    await at('https://example.test/IDSenseAdmin/logs');
    expect((await urlContains('/IDSenseAdmin/logs')).failure).toBeNull();
    expect((await urlContains('/IDSenseAdmin/settings')).failure).toMatch(/contain "\/IDSenseAdmin\/settings"/);
  });
});
