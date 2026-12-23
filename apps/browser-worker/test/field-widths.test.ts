import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import { chromium, type Browser } from 'playwright';
import { assertFieldsInView } from '../src/execution/field-widths-oracle.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';

/** MOB-017 at a phone's width: a form that reflows, and forms whose fields cannot be used. */
const fields = `<label for="n">Name</label><input id="n"><label for="e">Email</label><input id="e" type="email"><label for="c">Country</label><select id="c"><option>UK</option></select>`;
const PAGES: Record<string, string> = {
  '/reflows': `<style>form{max-width:600px}input,select{width:100%;box-sizing:border-box}</style><form id="f">${fields}<input type="hidden" name="t"><button>Save</button></form>`,
  '/fixed-width': `<style>input,select{width:300px}#e{width:700px}</style><form id="f">${fields}</form>`,
  '/clipped': `<style>.row{overflow:hidden;width:200px}input{width:150px}#e{display:block;margin-left:120px}</style><form id="f"><div class="row">${fields}</div></form>`,
  '/covered': `<style>.bar{position:fixed;left:0;right:0;top:0;bottom:0;background:#fff;z-index:9}</style><form id="f">${fields}</form><div class="bar"></div>`,
  '/long': `<style>input{display:block;margin:400px 0}</style><form id="f">${fields}</form>`,
  '/scrolls': `<style>.wrap{overflow-x:auto}table{width:900px}</style><form id="f"><div class="wrap"><table><tr><td style="width:700px">x</td><td><input id="q" aria-label="Quantity"></td></tr></table></div></form>`,
  '/spills-visibly': `<form id="f"><div style="width:100px"><input id="w" aria-label="Wide" style="width:200px"></div></form>`,
  '/designed-hidden': `<form id="f">${fields}<input id="x" aria-label="Extra" style="display:none"></form>`,
  '/floating-label': `<style>.fl{position:relative;width:200px}.fl label{position:absolute;left:0;top:0;width:100%;height:100%;line-height:40px;text-align:center}.fl input{width:200px;height:40px}</style><form id="f"><div class="fl"><label for="p">Postcode</label><input id="p"></div></form>`,
  '/no-fields': `<form id="f"><button>Go</button></form>`
};
let server: Server; let base = ''; let browser: Browser;
beforeAll(async () => {
  server = createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><meta name="viewport" content="width=device-width"><body>${PAGES[req.url ?? ''] ?? ''}</body>`); });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.launch();
}, 60_000);
afterAll(async () => { await browser?.close(); server?.close(); });

async function check(path: string) {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 } });
  await page.goto(base + path);
  try { return { ok: await assertFieldsInView(page, page.locator('#f')) }; } catch (e) { return { error: e as Error }; } finally { await page.close(); }
}

describe('every field the form shows, at a phone width', () => {
  test.each(['/reflows', '/long', '/scrolls', '/spills-visibly', '/designed-hidden', '/floating-label'])('%s passes', async path => {
    expect((await check(path)).ok).toMatch(/^All \d fields the form shows at 360 px are inside the window, uncut and uncovered\.$/);
  }, 60_000);

  test('only the fields drawn are counted', async () => {
    expect((await check('/designed-hidden')).ok).toMatch(/^All 3 fields/);
    expect((await check('/reflows')).ok).toMatch(/^All 3 fields/);
  }, 60_000);

  test.each([
    ['/fixed-width', /At 360 px a field the form shows cannot be used: "Email" runs outside the window \(\d+ to \d+ of 360 px\)/],
    ['/clipped', /"Email" is cut off by its container/],
    ['/covered', /3 fields the form shows cannot be used: "Name" is covered by div/]
  ])('%s fails, naming the field', async (path, said) => {
    const r = await check(path as string);
    expect(r.error).toBeInstanceOf(OracleError);
    expect(r.error!.message).toMatch(said as RegExp);
  }, 60_000);

  test('a form with no fields reaches no verdict', async () => {
    expect((await check('/no-fields')).error).toBeInstanceOf(InconclusiveError);
  }, 60_000);
});
