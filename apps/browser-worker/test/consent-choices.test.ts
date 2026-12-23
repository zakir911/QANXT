import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import { chromium, type Browser } from 'playwright';
import { assertConsentHonoured, freshContext } from '../src/execution/consent-oracle.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';

/**
 * CMP-002 against a page whose banner can be honest or wrong each way. The "tracker" is a
 * Google Analytics address, answered by the oracle's own stub, so nothing leaves the machine.
 */
let mode = 'honest';
let server: Server; let base = ''; let browser: Browser;
const page = (m: string) => `<!doctype html><html><body><h1>Shop</h1>
<div id="banner" hidden><p>We use cookies.</p>
  ${m === 'accept-only' ? '' : '<button id="no">Reject all</button>'}<button id="yes">Accept all</button></div>
${m === 'no-settings' || m === 'terms' ? '' : '<footer><button id="settings">Cookie settings</button></footer>'}
<p>${m === 'none' || m === 'terms' ? 'Terms of service.' : 'Your privacy matters: see our cookie policy.'}</p>
<script>
const consent = (document.cookie.match(/consent=(\\w+)/) || [])[1];
const MODE = ${JSON.stringify(m)};
const track = () => {
  if (MODE === 'accept-loads-nothing') return;
  if (MODE !== 'reject-request-only' || !document.cookie.includes('consent=no')) document.cookie = '_ga=GA1.1.1; path=/';
  if (MODE !== 'reject-cookie-only' || !document.cookie.includes('consent=no')) new Image().src = 'https://www.google-analytics.com/collect?v=1&t=' + Date.now();
};
if (MODE === 'none') { /* asks nothing */ }
else if (MODE === 'terms') { document.getElementById('banner').hidden = false; document.querySelector('#banner p').textContent = 'Please read the terms.'; }
else if (consent === 'yes') track();
else if (consent === 'no') { if (MODE === 'broken-reject' || MODE.startsWith('reject-')) track(); if (MODE === 'broken-withdraw' && document.cookie.includes('was=yes')) track(); }
else document.getElementById('banner').hidden = false;
const no = document.getElementById('no'); if (no) no.onclick = () => {
  document.cookie = 'consent=no; path=/'; document.getElementById('banner').hidden = true;
  if (MODE !== 'broken-withdraw') document.cookie = '_ga=; path=/; max-age=0';
  if (MODE === 'broken-reject' || MODE.startsWith('reject-')) track();
};
document.getElementById('yes').onclick = () => { document.cookie = 'consent=yes; path=/'; document.cookie = 'was=yes; path=/'; document.getElementById('banner').hidden = true; track(); };
const s = document.getElementById('settings'); if (s) s.onclick = () => { document.getElementById('banner').hidden = false; };
</script></body></html>`;

beforeAll(async () => {
  server = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html' }).end(page(mode)); });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  browser = await chromium.launch();
}, 60_000);
afterAll(async () => { await browser?.close(); server?.close(); });

async function run(m: string) {
  mode = m;
  const context = await browser.newContext();
  const p = await context.newPage();
  await p.goto(base);
  try { await assertConsentHonoured(p); return null; } catch (e) { return e as Error; } finally { await context.close(); }
}

describe('consent choices are honoured', () => {
  test('an honest banner: reject tracks nothing, and withdrawing stops what accepting started', async () => {
    expect(await run('honest')).toBeNull();
  }, 60_000);

  test('a reject that still tracks fails, naming the tracker and the cookie', async () => {
    const e = await run('broken-reject');
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toMatch(/After pressing "Reject all", the page still tracks: requests to google-analytics\.com and cookies _ga/);
  }, 60_000);

  test('a withdrawal that does not stop tracking fails', async () => {
    const e = await run('broken-withdraw');
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toMatch(/After "Cookie settings" and "Reject all", the page still loads google-analytics\.com/);
  }, 60_000);

  test('no way back to the settings after accepting fails', async () => {
    const e = await run('no-settings');
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toMatch(/offers no way back to its cookie settings/);
  }, 60_000);

  test.each([['reject-cookie-only', /cookies _ga/], ['reject-request-only', /requests to google-analytics\.com/]])('a reject that leaves only %s fails', async (m, said) => {
    const e = await run(m as string);
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toMatch(said as RegExp);
  }, 60_000);

  test('an accept that loads nothing leaves no withdrawal to judge', async () => {
    const e = await run('accept-loads-nothing');
    expect(e).toBeInstanceOf(InconclusiveError);
    expect(e!.message).toMatch(/nothing for a withdrawal to stop/);
  }, 60_000);

  test('an Accept button on a page that says nothing about cookies is not a consent banner', async () => {
    expect((await run('terms'))?.message).toMatch(/Nothing on the page asks for consent/);
  }, 60_000);

  test('a tracker address is answered inside the browser and never leaves it', async () => {
    const { context, requests } = await freshContext(browser);
    const p = await context.newPage();
    await p.goto(base);
    const status = await p.evaluate(() => fetch('https://www.google-analytics.com/collect?v=1', { mode: 'cors' }).then(r => r.status).catch(() => -1));
    expect(status).toBe(204);
    expect(requests.some(u => u.includes('google-analytics.com'))).toBe(true);
    expect((await context.cookies()).length).toBe(0);
    await context.close();
  }, 60_000);

  test('a banner with no reject choice, and a page that asks nothing, are not judged', async () => {
    const acceptOnly = await run('accept-only');
    expect(acceptOnly).toBeInstanceOf(InconclusiveError);
    expect(acceptOnly!.message).toMatch(/no way to reject/);
    expect(await run('none')).toBeInstanceOf(InconclusiveError);
  }, 60_000);

  test('the session window is left alone: its cookies are not touched', async () => {
    mode = 'honest';
    const context = await browser.newContext();
    await context.addCookies([{ name: 'session', value: 's1', url: base }]);
    const p = await context.newPage();
    await p.goto(base);
    await assertConsentHonoured(p);
    expect((await context.cookies()).map(c => c.name)).toEqual(['session']);
    await context.close();
  }, 60_000);
});
