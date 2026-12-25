import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { assertAutofillAccepted, assertFeatureFallbacks, assertNoDeadClicks, assertNoRepeatedRequests } from '../src/execution/page-behaviour-audits.js';

const doc = (body: string, script = '') => `<!doctype html><html lang="en"><head><title>T</title></head><body>${body}<script>${script}</script></body></html>`;
let flaky = 0;
const PAGES: Record<string, () => string> = {
  '/once': () => doc('<h1>Orders</h1>', `fetch('/api/orders'); fetch('/api/me');`),
  '/twice': () => doc('<h1>Orders</h1>', `fetch('/api/orders'); fetch('/api/orders'); fetch('/api/me');`),
  '/twice-once': () => doc('<h1>Orders</h1>', flaky++ === 0 ? `fetch('/api/orders'); fetch('/api/orders');` : `fetch('/api/orders');`),
  '/post-twice': () => doc('<h1>Log</h1>', `fetch('/api/log', { method: 'POST' }); fetch('/api/log', { method: 'POST' });`),
  '/quiet': () => doc('<h1>Static</h1>'),
  // A form whose submit is enabled by keystrokes only, and one that listens for the value.
  '/keys-only': () => doc(`<form aria-label="Sign in"><input type="email" aria-label="Email"><input type="password" aria-label="Password"><button type="submit" disabled>Sign in</button></form>`,
    `const f = document.forms[0], b = f.querySelector('button'); let typed = 0;
     f.addEventListener('keydown', () => { typed++; b.disabled = typed < 2; });`),
  '/value': () => doc(`<form aria-label="Sign in"><input type="email" aria-label="Email"><input type="password" aria-label="Password"><button type="submit" disabled>Sign in</button></form>`,
    `const f = document.forms[0], b = f.querySelector('button');
     f.addEventListener('input', () => { b.disabled = !Array.from(f.querySelectorAll('input')).every(i => i.value); });`),
  // State kept from keystrokes and written back on blur: autofilled values are wiped.
  '/wipes': () => doc(`<form aria-label="Address"><input type="text" aria-label="Street"><button type="submit">Save</button></form>`,
    `const i = document.querySelector('input'); let state = '';
     i.addEventListener('keyup', () => { state = i.value; });
     setInterval(() => { if (document.activeElement !== i) i.value = state; }, 100);`),
  '/never-enabled': () => doc(`<form aria-label="Locked"><input type="text" aria-label="Name"><button type="submit" disabled>Go</button></form>`),
  '/no-form': () => doc('<h1>No form</h1>'),
  '/dead': () => doc(`<h1>Plans</h1><div class="card" style="cursor:pointer;padding:8px">Premium plan</div><p>Read the <span style="text-decoration:underline;color:rgb(0,0,238)">terms</span>.</p>`),
  '/alive': () => doc(`<h1>Plans</h1><div id="card" style="cursor:pointer;padding:8px">Premium plan</div><p id="out"></p>`,
    `document.getElementById('card').addEventListener('click', () => { document.getElementById('out').textContent = 'Chosen'; });`),
  '/navigates': () => doc(`<h1>Plans</h1><div id="card" style="cursor:pointer">Premium plan</div>`, `document.getElementById('card').addEventListener('click', () => { location.href = '/quiet'; });`),
  '/hash': () => doc(`<h1>Plans</h1><div id="card" style="cursor:pointer">Jump to prices</div>`, `document.getElementById('card').onclick = () => { location.hash = 'prices'; };`),
  '/guarded': () => doc('<h1>Feed</h1>', `if ('IntersectionObserver' in window) new IntersectionObserver(() => {}); let saved = null; try { saved = localStorage.getItem('x'); } catch (e) {} if (navigator.clipboard) navigator.clipboard.writeText;`),
  '/needs-observer': () => doc('<h1>Feed</h1>', `new IntersectionObserver(() => {}).observe(document.body);`),
  '/needs-storage': () => doc('<h1>Feed</h1>', `document.title = localStorage.getItem('theme') ?? 'light';`),
  '/broken-anyway': () => doc('<h1>Feed</h1>', `undefinedFunction();`),
  '/signed-in': () => doc('<h1>Feed</h1>', `if (!document.cookie.includes('session=yes')) throw new Error('signed out: ' + document.cookie);`),
  '/risky': () => doc(`<h1>Plans</h1><div style="cursor:pointer">Delete plan</div><a href="/quiet">A real link</a><button>Real</button>`),
  '/inherited': () => doc(`<h1>Plans</h1><div id="card" style="cursor:pointer"><span>Premium</span> <b>plan</b></div>`, `document.getElementById('card').onclick = () => { document.title = 'x'; document.body.append('chosen'); };`),
};

let server: Server; let base = ''; let pool: BrowserPool; let page: Page; let closeContext: () => Promise<void>;
beforeAll(async () => {
  server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path === '/basic') {
      // HTTP Basic, as permits-legacy signs in: no cookie, a header the browser context sends.
      if (req.headers.authorization !== 'Basic ' + Buffer.from('clerk:pw').toString('base64')) { res.writeHead(401, { 'www-authenticate': 'Basic realm="lab"' }); res.end(); return; }
      res.writeHead(200, { 'content-type': 'text/html' }); res.end(doc('<h1>Permits</h1>')); return;
    }
    if (path.startsWith('/api/')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); return; }
    const body = PAGES[path]; res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }); res.end(body ? body() : '');
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  const context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15000 } as never);
  page = await context.newPage(); closeContext = () => context.close();
}, 60000);
afterAll(async () => { await closeContext?.(); await pool?.close(); server?.close(); });
const pages = (...paths: string[]) => JSON.stringify({ pages: paths.map(p => base + p) });

describe('PER-017: a page does not ask for the same data twice while it loads', () => {
  test('one call each passes and lists the slowest with timings', async () => {
    expect(await assertNoRepeatedRequests(page, pages('/once'), 600)).toMatch(/^On 1 page\(s\), no data call was sent twice while the page loaded \(2 call\(s\) in all\)\. Slowest data calls: GET \/api\/(orders|me) \d+ ms \(\/once\)/);
  });
  test('the same GET twice on two loads fails, naming it', async () => {
    await expect(assertNoRepeatedRequests(page, pages('/once', '/twice'), 600))
      .rejects.toThrow(/GET \/api\/orders was sent 2 times while \/twice loaded, and 2 times on a second load/);
  });
  test('a duplicate that does not reproduce on a second load is not reported', async () => {
    flaky = 0;
    expect(await assertNoRepeatedRequests(page, pages('/twice-once'), 600)).toMatch(/no data call was sent twice/);
  });
  test('a repeated POST is a write, not a repeated query, and is left to the write checks', async () => {
    expect(await assertNoRepeatedRequests(page, pages('/post-twice'), 600)).toMatch(/no data call was sent twice/);
  });
  test('a page with no data calls says so, and no page opening gives no verdict', async () => {
    expect(await assertNoRepeatedRequests(page, pages('/quiet'), 300)).toBe('None of the 1 page(s) sent a data call while loading, so there was nothing to repeat.');
    await expect(assertNoRepeatedRequests(page, pages('/missing'), 300)).rejects.toThrow('Not evaluated: no mapped page could be opened.');
  });
});

describe('CBR-010: a form filled as a password manager fills it works as when typed', () => {
  test('a form that reads the value passes', async () => {
    expect(await assertAutofillAccepted(page, pages('/no-form', '/value'))).toBe('Filled as a password manager fills it (values set, no keystrokes), "Sign in" on /value kept all 2 value(s) and its submit was enabled, as when typed.');
  });
  test('a submit enabled only by keystrokes fails', async () => {
    await expect(assertAutofillAccepted(page, pages('/keys-only'))).rejects.toThrow('Filled as a password manager fills it, "Sign in" on /keys-only kept its submit disabled, though the same values typed key by key enabled it. The form listens for keystrokes rather than for the value.');
  });
  test('values the form wipes once the user moves on fail', async () => {
    await expect(assertAutofillAccepted(page, pages('/wipes'))).rejects.toThrow(/"Address" on \/wipes emptied field 1 again once the user moved on, though typed values stayed/);
  });
  test('a submit that typing never enables, and no form at all, give no verdict', async () => {
    await expect(assertAutofillAccepted(page, pages('/never-enabled'))).rejects.toThrow('Not evaluated: "Locked" on /never-enabled kept its submit disabled even with values typed');
    await expect(assertAutofillAccepted(page, pages('/no-form'))).rejects.toThrow('Not evaluated: no mapped page had a form with a field that can be filled.');
  });
});

describe('USA-011: something drawn as clickable does something', () => {
  test('a pointer card and link-styled text that do nothing are reported as possible confusion', async () => {
    await expect(assertNoDeadClicks(page, pages('/dead'))).rejects.toThrow(/Possible confusion point.*\/dead: div "Premium plan"; \/dead: span "terms"/);
  });
  test('a card that changes the page or navigates passes, and its children are one target', async () => {
    expect(await assertNoDeadClicks(page, pages('/alive', '/navigates', '/inherited', '/hash'))).toBe('On 4 page(s), each of the 4 thing(s) drawn as clickable outside the real controls did something when pressed.');
  });
  test('real controls and anything that reads as destructive are not pressed', async () => {
    expect(await assertNoDeadClicks(page, pages('/risky'))).toBe('On 1 page(s), nothing was drawn as clickable outside the real controls.');
  });
});

describe('CBR-008: a page carries on without a feature it may use', () => {
  test('a page that checks for each feature passes', async () => {
    expect(await assertFeatureFallbacks(page, pages('/guarded'), 200)).toBe('On 1 page(s), no script error was thrown with IntersectionObserver, ResizeObserver, clipboard, share, Notification, serviceWorker, localStorage, sessionStorage missing.');
  });
  test('a page that needs IntersectionObserver or storage fails, naming the feature and the error', async () => {
    await expect(assertFeatureFallbacks(page, pages('/needs-observer', '/needs-storage'), 200)).rejects
      .toThrow(/\/needs-observer without IntersectionObserver \("IntersectionObserver is not defined"\); \/needs-storage without localStorage \("The operation is insecure\."\)/);
  });
  test('a page that throws anyway is left out, and is the only page gives no verdict', async () => {
    expect(await assertFeatureFallbacks(page, pages('/guarded', '/broken-anyway'), 200)).toMatch(/Not checked: \/broken-anyway, which throw an error anyway\.$/);
    await expect(assertFeatureFallbacks(page, pages('/broken-anyway'), 200)).rejects.toThrow('Not evaluated: /broken-anyway already throw a script error with every feature present');
  });
  test('HTTP Basic credentials are carried too, so a page behind them is opened rather than skipped', async () => {
    const context = await page.context().browser()!.newContext({ httpCredentials: { username: 'clerk', password: 'pw' } });
    try { expect(await assertFeatureFallbacks(await context.newPage(), pages('/basic'), 200)).toMatch(/^On 1 page\(s\), no script error/); }
    finally { await context.close(); }
  });
  test('the session is carried into the stripped browser, so a signed-in page is read signed in', async () => {
    await page.context().addCookies([{ name: 'session', value: 'yes', url: base }]);
    try { expect(await assertFeatureFallbacks(page, pages('/signed-in'), 200)).toMatch(/^On 1 page\(s\), no script error/); }
    finally { await page.context().clearCookies(); }
  });
});
