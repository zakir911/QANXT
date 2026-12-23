import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import { chromium, type Browser } from 'playwright';
import { assertTextExpands } from '../src/execution/text-expansion-oracle.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';

/** LOC-003: pages that grow with their text, and pages that clip it. */
const PAGES: Record<string, string> = {
  '/grows': `<main><h1>Account settings</h1><button>Save changes</button><a href="/x">Cancel</a><label>Display name <input></label></main>`,
  '/fixed-button': `<style>button{width:110px;overflow:hidden;white-space:nowrap}</style><main><h1>Settings</h1><button>Save changes</button></main>`,
  '/ellipsis-tab': `<style>[role=tab]{display:inline-block;width:90px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}</style><main><div role="tablist"><span role="tab">Overview</span><span role="tab">Statements</span></div></main>`,
  '/wide-nav': `<style>nav{display:flex;white-space:nowrap}nav a{padding:0 4px}</style><nav>${Array.from({ length: 9 }, (_, i) => `<a href="/${i}">Section${i}</a>`).join('')}</nav><main><h1>Home</h1></main>`,
  '/already-clipped': `<style>button{width:40px;overflow:hidden;white-space:nowrap}</style><main><h1>Settings</h1><button>Save changes</button></main>`,
  '/spills': `<style>button{width:110px;white-space:nowrap}</style><main><h1>Settings</h1><button>Save changes</button></main>`,
  '/bare': `<main><p>Just text.</p></main>`
};
let server: Server; let base = ''; let browser: Browser;
beforeAll(async () => {
  server = createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><body>${PAGES[req.url ?? ''] ?? ''}</body>`); });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.launch();
}, 60_000);
afterAll(async () => { await browser?.close(); server?.close(); });

async function check(path: string, width = 1024) {
  const page = await browser.newPage({ viewport: { width, height: 700 } });
  await page.goto(base + path);
  try { return { ok: await assertTextExpands(page, 10_000), text: '' }; }
  catch (e) { return { error: e as Error, text: '' }; }
  finally { (check as { last?: string }).last = await page.evaluate(() => document.body.innerText); await page.close(); }
}

describe('text 40% longer', () => {
  test('a page whose controls grow with their text passes, and is put back as it was', async () => {
    expect((await check('/grows')).ok).toMatch(/^\d+ controls and headings keep their text whole/);
    expect((check as { last?: string }).last).not.toContain('ä');
  }, 60_000);

  test('a fixed-width button that hides its overflow fails, named by its original text', async () => {
    const r = await check('/fixed-button');
    expect(r.error).toBeInstanceOf(OracleError);
    expect(r.error!.message).toMatch(/1 control or heading is cut off: button "Save changes"\. Each was whole/);
  }, 60_000);

  test('a tab that ellipsises is cut off too', async () => {
    expect((await check('/ellipsis-tab')).error!.message).toMatch(/span "Statements"/);
  }, 60_000);

  test('a navigation bar that no longer fits makes the page scroll sideways', async () => {
    const r = await check('/wide-nav', 700);
    expect(r.error).toBeInstanceOf(OracleError);
    expect(r.error!.message).toMatch(/the page now scrolls sideways by \d+px/);
  }, 60_000);

  test('what was cut off before the text grew is not blamed on it', async () => {
    expect((await check('/already-clipped')).ok).toBeDefined();
  }, 60_000);

  test('text that spills visibly past its box is still whole, so it is not called cut off', async () => {
    expect((await check('/spills')).ok).toBeDefined();
  }, 60_000);

  test('a page with no controls or headings reaches no verdict', async () => {
    expect((await check('/bare')).error).toBeInstanceOf(InconclusiveError);
  }, 60_000);
});
