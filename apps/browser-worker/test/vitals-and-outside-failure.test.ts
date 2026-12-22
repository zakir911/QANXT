import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertSurvivesThirdPartyFailure, assertWebVitals, clsFromShifts, poorVitals } from '../src/execution/page-sweeps.js';

const TEXT = '<p style="font-size:20px">' + 'Statement of account for the period. '.repeat(40) + '</p>';
const PAGES: Record<string, string> = {
  '/fast': `<h1>Accounts</h1>${TEXT}`,
  '/slow': `<h1 style="font-size:10px">.</h1><script src="/slow.js"></script>${TEXT}`,
  '/shifts': `<div id="top"></div>${TEXT}<script>
     setTimeout(() => { document.getElementById('top').style.height = '300px'; }, 200);
     setTimeout(() => { document.getElementById('top').style.height = '0px'; }, 500);</script>`,
  '/busy-keys': `<h1>Accounts</h1>${TEXT}<script>
     document.addEventListener('keydown', () => { const end = performance.now() + 700; while (performance.now() < end) {} });</script>`,
  '/rendered-elsewhere': `<div id="app"></div><script src="https://widgets.other.example/app.js"></script>`,
  '/own-content': `<h1>Accounts</h1>${TEXT}<script src="https://analytics.other.example/a.js"></script>`,
  '/alone': `<h1>Accounts</h1>${TEXT}`
};

describe('pure rules', () => {
  test('CLS is the worst window of shifts, not their sum', () => {
    expect(clsFromShifts([{ t: 0, value: 0.1 }, { t: 500, value: 0.1 }, { t: 3000, value: 0.15 }])).toBe(0.2);
    expect(clsFromShifts([{ t: 0, value: 0.1 }, { t: 900, value: 0.1 }, { t: 1800, value: 0.1 }, { t: 2700, value: 0.1 }, { t: 3600, value: 0.1 }, { t: 4500, value: 0.1 }, { t: 5400, value: 0.1 }])).toBe(0.6);
  });
  test('only figures past poor are reported', () => {
    expect(poorVitals({ lcpMs: 3900, cls: 0.2, inpMs: 450 })).toEqual([]);
    expect(poorVitals({ lcpMs: 4100, cls: 0.3, inpMs: 600 })).toHaveLength(3);
    expect(poorVitals({ lcpMs: null, cls: 0, inpMs: null })).toEqual([]);
  });
});

describe('in a real browser', () => {
  let server: Server; let base: string; let pool: BrowserPool; let context: BrowserContext; let page: Page;
  const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as Error);
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/slow.js') { setTimeout(() => { res.writeHead(200, { 'content-type': 'application/javascript' }); res.end('1'); }, 4600); return; }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!doctype html><html><head><title>t</title></head><body style="margin:0">${PAGES[req.url ?? '/'] ?? ''}</body></html>`);
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  beforeEach(async () => {
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 20_000 });
    await context.route(/^https:\/\/(?!127\.0\.0\.1)/, route => route.fulfill({ status: 200, contentType: 'application/javascript',
      body: route.request().url().includes('widgets') ? `document.getElementById('app').innerHTML = '<h1>Accounts</h1>' + ${JSON.stringify(TEXT)};` : 'window.__analytics = 1;' }));
    page = await context.newPage();
    await page.setViewportSize({ width: 800, height: 600 });
  });
  afterAll(async () => { await context?.close().catch(() => undefined); await pool?.close().catch(() => undefined); server.close(); });

  test('a fast, still page that answers keys passes and reports its figures', async () => {
    await page.goto(`${base}/fast`);
    expect(await assertWebVitals(page)).toMatch(/^LCP \d+ ms, CLS 0, INP \d+ ms$/);
  }, 30_000);

  test('content held behind a slow script is reported as a slow LCP', async () => {
    await page.goto(`${base}/slow`);
    const e = await failure(assertWebVitals(page));
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toContain('LCP;');
  }, 60_000);

  test('content that jumps while loading is reported as CLS', async () => {
    await page.goto(`${base}/shifts`);
    const e = await failure(assertWebVitals(page));
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toContain('CLS;');
  }, 30_000);

  test('a page that blocks for 700 ms on every key press is reported as INP', async () => {
    await page.goto(`${base}/busy-keys`);
    const e = await failure(assertWebVitals(page));
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toContain('INP;');
  }, 30_000);

  test('a page drawn entirely by another site\'s script goes blank when that site is down', async () => {
    await page.goto(`${base}/rendered-elsewhere`);
    await page.waitForSelector('h1');
    const e = await failure(assertSurvivesThirdPartyFailure(page));
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toContain('widgets.other.example');
  }, 30_000);

  test('a page whose content is its own keeps it when its analytics site is down', async () => {
    await page.goto(`${base}/own-content`);
    expect(await failure(assertSurvivesThirdPartyFailure(page))).toBeUndefined();
    // The block is lifted afterwards: other tests in the same page are not left offline.
    await page.reload();
    expect(await page.evaluate(() => (window as unknown as { __analytics?: number }).__analytics)).toBe(1);
  }, 30_000);

  test('a page that loads nothing from elsewhere cannot be judged', async () => {
    await page.goto(`${base}/alone`);
    expect(await failure(assertSurvivesThirdPartyFailure(page))).toBeInstanceOf(InconclusiveError);
  }, 30_000);
});
