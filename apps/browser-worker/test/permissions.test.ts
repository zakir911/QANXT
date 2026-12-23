import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import { chromium, type Browser } from 'playwright';
import { assertPermissionsHandled, refusalProblems } from '../src/execution/permission-oracle.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';

/** MOB-013 against pages that ask for location or notifications and handle refusal, or do not. */
const filler = '<p>' + 'Find a branch near you and see its opening hours. '.repeat(4) + '</p>';
const PAGES: Record<string, string> = {
  '/honest': `<main><h1>Branches</h1>${filler}<button id="b">Use my location</button><p id="out"></p></main><script>
    document.getElementById('b').onclick = () => navigator.geolocation.getCurrentPosition(
      p => { document.getElementById('out').textContent = 'Near ' + p.coords.latitude.toFixed(1); },
      () => { document.getElementById('out').textContent = 'Location is off; enter a postcode instead.'; });</script>`,
  '/throws': `<main><h1>Branches</h1>${filler}<button id="b">Use my location</button><p id="out"></p></main><script>
    document.getElementById('b').onclick = () => new Promise((ok, no) => navigator.geolocation.getCurrentPosition(ok, no))
      .then(p => { document.getElementById('out').textContent = 'Near ' + p.coords.latitude.toFixed(1); });</script>`,
  '/blanks': `<main id="m"><h1>Branches</h1>${filler}</main><script>
    navigator.geolocation.getCurrentPosition(() => {}, () => { document.getElementById('m').innerHTML = ''; });</script>`,
  '/notify': `<main><h1>Alerts</h1>${filler}<button id="n">Enable notifications</button></main><script>
    document.getElementById('n').onclick = async () => { const r = await Notification.requestPermission(); if (r !== 'granted') throw new Error('notifications ' + r); };</script>`,
  '/both-broken': `<main><h1>Branches</h1>${filler}<button id="b">Use my location</button></main><script>
    document.getElementById('b').onclick = () => navigator.geolocation.getCurrentPosition(() => { throw new Error('render failed'); }, () => { throw new Error('render failed'); });</script>`,
  '/plain': `<main><h1>About</h1>${filler}</main>`
};
let server: Server; let base = ''; let browser: Browser;
beforeAll(async () => {
  server = createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><body>${PAGES[req.url ?? ''] ?? ''}</body>`); });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.launch();
}, 60_000);
afterAll(async () => { await browser?.close(); server?.close(); });

async function check(path: string) {
  const page = await browser.newPage();
  await page.goto(base + path);
  try { return { ok: await assertPermissionsHandled(page, 10_000) }; } catch (e) { return { error: e as Error }; } finally { await page.close(); }
}

describe('location, camera and notifications granted and refused', () => {
  test('a page that falls back when location is refused passes', async () => {
    expect(await check('/honest')).toEqual({ ok: 'The page asks for location and works with the permission granted and refused.' });
  }, 60_000);

  test('a refusal left to an unhandled promise fails', async () => {
    const r = await check('/throws');
    expect(r.error).toBeInstanceOf(OracleError);
    expect(r.error!.message).toMatch(/The page asks for location, and refusing it raises a script error the granted page does not/);
  }, 60_000);

  test('a page that empties itself when refused fails', async () => {
    const r = await check('/blanks');
    expect(r.error).toBeInstanceOf(OracleError);
    expect(r.error!.message).toMatch(/leaves the page nearly empty \(0 characters of text against \d+ when granted\)/);
  }, 60_000);

  test('notifications refused are judged the same way', async () => {
    const r = await check('/notify');
    expect(r.error).toBeInstanceOf(OracleError);
    expect(r.error!.message).toMatch(/asks for notifications, and refusing it raises a script error the granted page does not: "notifications (?:denied|default)"/);
  }, 60_000);

  test('an error both readings share is not blamed on the permission', async () => {
    expect((await check('/both-broken')).ok).toMatch(/works with the permission granted and refused/);
  }, 60_000);

  test('a page that asks for nothing reaches no verdict', async () => {
    expect((await check('/plain')).error).toBeInstanceOf(InconclusiveError);
  }, 60_000);

  test('a short page is not called empty for being short', () => {
    expect(refusalProblems({ asked: ['location'], errors: [], textLength: 60 }, { asked: ['location'], errors: [], textLength: 5 })).toEqual([]);
    expect(refusalProblems({ asked: [], errors: [], textLength: 500 }, { asked: [], errors: ['x'], textLength: 0 })).toBeNull();
  });
});
