import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { runVisualCheck, type BaselineStore } from '../src/execution/visual-runner.js';

/**
 * UIV-024: two shots of an unchanged page differ wherever it shows the time, a date, a random id
 * or a counter. Masked automatically, the second shot matches; a real change still differs.
 */
const viewport = { width: 480, height: 320 };
const PAGE = (o: { clock: string; date: string; id: string; heading?: string; amount?: string; ticking?: boolean }) => `
<body style="margin:0;font:20px sans-serif">
  <h1 style="margin:8px">${o.heading ?? 'Orders'}</h1>
  <p style="margin:8px">Updated: <span>${o.clock}</span></p>
  <p style="margin:8px"><span>${o.date}</span></p>
  <p style="margin:8px">Last updated: ${o.clock}</p>
  <p style="margin:8px">Ref: <code>${o.id}</code></p>
  <p style="margin:8px">Total <b>${o.amount ?? '£120.00'}</b></p>
  <p style="margin:8px">Visitors <b id="n">100</b></p>
  ${o.ticking === false ? '' : `<script>let n = ${Math.floor(Math.random() * 900)}; setInterval(() => { document.getElementById('n').textContent = String(++n); }, 300);</script>`}
</body>`;
const A = { clock: '09:14:03', date: '3 March 2026', id: '3f2a9c1e-7b44-4d0e-9a51-0c6e2b7d8f10' };
const B = { clock: '17:52:41', date: '28 November 2026', id: 'a81b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d' };

let pool: BrowserPool;
let context: BrowserContext;
let page: Page;
beforeAll(async () => {
  pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
  page = await context.newPage();
}, 60_000);
afterAll(async () => {
  await context?.close().catch(() => undefined);
  await pool?.close().catch(() => undefined);
});

async function compare(first: string, second: string, autoMask: boolean) {
  let saved: Buffer | null = null;
  const store: BaselineStore = {
    load: async () => saved,
    save: async (_k, image) => { saved = image; return 'b.png'; },
    attach: async (name, kind) => `${name}-${kind}.png`,
    approved: () => true
  };
  const descriptor = { viewport, autoMask, maxDifferencePercent: 0 };
  await page.setContent(first);
  await runVisualCheck(page, { descriptor, store, browser: 'chromium', defaultName: 'orders' });
  await page.setContent(second);
  return runVisualCheck(page, { descriptor, store, browser: 'chromium', defaultName: 'orders' });
}

describe('dynamic areas are masked automatically', () => {
  test('without masking, a new clock, date, id and counter differ', async () => {
    expect((await compare(PAGE(A), PAGE(B), false)).verdict).toBe('differs');
  }, 30_000);

  test('with automatic masking the unchanged page matches, and each masked region is named', async () => {
    const result = await compare(PAGE(A), PAGE(B), true);
    expect(result.verdict).toBe('match');
    const named = result.autoMasked!.join(' | ');
    expect(named).toContain('"17:52:41"');
    expect(named).toContain('p "Last updated: 17:52:41"');
    expect(named).toContain('"28 November 2026"');
    expect(named).toContain('"a81b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"');
    expect(named).toMatch(/b "\d+" \(changed while read\)/);
    expect(named).not.toContain('£120.00');
    expect(result.masked).toEqual(['[data-qanxt-dynamic]']);
  }, 30_000);

  test('the page is left as it was: real text back, no marks', async () => {
    await compare(PAGE(A), PAGE({ ...B, ticking: false }), true);
    expect(await page.locator('span').first().textContent()).toBe('17:52:41');
    expect(await page.locator('code').textContent()).toBe(B.id);
    expect(await page.locator('[data-qanxt-dynamic], [data-qanxt-dynamic-key]').count()).toBe(0);
    expect(await page.locator('code').getAttribute('style') ?? '', 'the box it was given for the shot is taken away').toBe('');
  }, 30_000);

  test('a value the page writes back at once (as a framework re-render does) is held to one box, however wide', async () => {
    const rerenders = (date: string) => `<body style="margin:0;font:20px sans-serif"><h1>Live</h1><p>Updated <span id="d">${date}</span> by the system</p>
      <script>const d = document.getElementById('d'); const v = d.textContent;
      new MutationObserver(() => { if (d.textContent !== v) d.textContent = v; }).observe(d, { childList: true, characterData: true, subtree: true });</script></body>`;
    const result = await compare(rerenders('1 May'), rerenders('28 November 2026'), true);
    expect(result.autoMasked!.join(' ')).toContain('"28 November 2026"');
    expect(result.verdict).toBe('match');
  }, 30_000);

  test('a real change is still a difference', async () => {
    expect((await compare(PAGE(A), PAGE({ ...B, heading: 'Invoices' }), true)).verdict).toBe('differs');
  }, 30_000);

  test('an amount is never masked: a changed total differs', async () => {
    expect((await compare(PAGE(A), PAGE({ ...B, amount: '£980.55' }), true)).verdict).toBe('differs');
  }, 30_000);

  test('a still page masks nothing and records that it masked nothing', async () => {
    const still = '<body style="margin:0"><h1>Orders</h1><p>Total <b>£12</b></p><p>See you at 10 Downing Street</p></body>';
    const result = await compare(still, still, true);
    expect(result.verdict).toBe('match');
    expect(result.autoMasked).toEqual([]);
    expect(result.masked).toEqual([]);
  }, 30_000);

  test('time, frames, video and canvas are masked by what they are', async () => {
    const page1 = '<body><time datetime="2026-01-01">New year</time><canvas width="40" height="20"></canvas><iframe srcdoc="<p>ad</p>"></iframe><video></video></body>';
    const result = await compare(page1, page1, true);
    expect(result.autoMasked!.map(s => s.split(' ')[0]).sort()).toEqual(['canvas', 'iframe', 'time', 'video']);
  }, 30_000);
});
