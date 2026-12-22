import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { EvidenceCollector } from '../src/execution/evidence-collector.js';
import { SecretMasker } from '../src/security/masker.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError, type Observations } from '../src/execution/form-oracles.js';
import {
  asksForMarketingConsent, assertInputKeyboards, assertLayoutSound, assertLoadingEnds, assertMotionCanStop,
  assertNoPreTickedConsent, assertNoTrackingWithoutConsent, personalDataToOtherSites, trackerRequests, wrongKeyboard
} from '../src/execution/page-sweeps.js';

const PAGES: Record<string, string> = {
  '/overlap': `<button style="position:absolute;left:10px;top:10px;width:120px;height:40px">Save</button>
               <button style="position:absolute;left:20px;top:15px;width:120px;height:40px">Delete</button>`,
  '/overlap-fixed': `<button style="position:absolute;left:10px;top:10px;width:120px;height:40px">Save</button>
               <button style="position:absolute;left:200px;top:10px;width:120px;height:40px">Delete</button>`,
  '/covered': `<button id="pay" style="position:absolute;left:10px;top:10px;width:120px;height:40px">Pay</button>
               <div style="position:absolute;left:0;top:0;width:200px;height:80px;background:#fff">Promo</div>`,
  '/clipped': `<div style="width:60px;overflow:hidden;white-space:nowrap">Transfer reference number</div>`,
  '/clipped-ellipsis': `<div style="width:60px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">Transfer reference number</div>
               <div style="width:60px;overflow:hidden;white-space:nowrap" title="Transfer reference number">Transfer reference number</div>
               <a href="#main" style="position:absolute;left:-9999px">Skip to content</a>
               <span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">Only for screen readers</span>
               <span style="position:absolute;top:200px;width:40px;height:20px;overflow:hidden;white-space:nowrap;clip-path:inset(50%)">Read aloud, longer than its box</span>`,
  '/cut-off': `<button style="position:absolute;left:-40px;top:10px;width:120px;height:40px">Menu</button>`,
  '/dialog': `<button>Pay</button><div style="position:fixed;inset:0;background:rgba(0,0,0,.5)">Sign in to continue</div>`,
  '/spinner': `<div class="spinner" style="width:40px;height:40px">…</div>`,
  '/spinner-ends': `<div class="spinner" id="s" style="width:40px;height:40px">…</div>
               <div role="progressbar" aria-valuenow="40" style="width:100px;height:10px"></div>
               <div class="loading-complete card" style="width:100px;height:40px">Done</div>
               <script>setTimeout(() => document.getElementById('s').remove(), 600)</script>`,
  '/pre-ticked': `<label><input type="checkbox" name="news" checked> Send me special offers and news from our partners</label>
               <label><input type="checkbox" name="remember" checked> Remember me</label>`,
  '/not-ticked': `<label><input type="checkbox" name="news"> Send me special offers and news from our partners</label>
               <label><input type="checkbox" name="terms" checked> I agree to the terms and conditions</label>`,
  '/keyboards': `<label>Email <input name="e"></label><label>Mobile number <input name="m" type="text"></label>
               <label>Amount <input name="a"></label><label>How much? <input name="transferAmount"></label>`,
  '/keyboards-fixed': `<label>Email <input name="e" type="email"></label><label>Mobile number <input name="m" inputmode="tel"></label>
               <label>Amount <input name="a" inputmode="decimal"></label><label>Email or username <input name="u"></label>`,
  '/motion': `<style>@keyframes slide{from{transform:translateX(0)}to{transform:translateX(50px)}}</style>
               <div style="width:200px;height:100px;animation:slide 2s infinite">Offer of the week</div>`,
  '/motion-pausable': `<style>@keyframes slide{from{transform:translateX(0)}to{transform:translateX(50px)}}</style>
               <div style="width:200px;height:100px;animation:slide 2s infinite">Offer of the week</div><button>Pause animation</button>`,
  '/motion-small': `<style>@keyframes spin{to{transform:rotate(360deg)}}</style><div style="width:20px;height:20px;animation:spin 1s infinite"></div>`,
  '/tracks': `<h1>Shop</h1><img src="https://www.google-analytics.com/collect?v=1" alt=""><script>document.cookie='_ga=GA1.1.1; path=/'</script>`,
  '/tracks-banner': `<h1>Shop</h1><p>We use cookies.</p><button>Accept all cookies</button><button>Reject</button>
               <img src="https://www.google-analytics.com/collect?v=1" alt="">`,
  '/leaks': `<h1>Shop</h1><img src="https://cdn.othersite.example/p.gif?u=ann%40example.com" alt="">`,
  '/clean': `<h1>Shop</h1><p>We use cookies.</p><button>Accept all cookies</button><button>Reject</button><img src="/logo.gif" alt="">`
};

function site(): Server {
  return createServer((req, res) => {
    const body = PAGES[req.url ?? '/'];
    if (body === undefined) { res.writeHead(200, { 'content-type': 'image/gif' }); return res.end(''); }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><html><head><title>t</title></head><body style="margin:0">${body}</body></html>`);
  });
}

describe('pure rules', () => {
  test('marketing consent is told apart from terms and remember-me', () => {
    expect(asksForMarketingConsent('Send me special offers and news from our partners')).toBe(true);
    expect(asksForMarketingConsent('Email me about new products')).toBe(true);
    expect(asksForMarketingConsent('Remember me')).toBe(false);
    expect(asksForMarketingConsent('I agree to the terms and conditions and the privacy policy of our partners')).toBe(false);
  });

  test('a keyboard is wanted only where the field says what it holds and the markup does not', () => {
    const f = (label: string, type = 'text', inputMode = '', autocomplete = '') => ({ label, type, inputMode, autocomplete });
    expect(wrongKeyboard(f('Email'))).toBe('an email keyboard');
    expect(wrongKeyboard(f('Email', 'email'))).toBeUndefined();
    expect(wrongKeyboard(f('Email', 'text', '', 'email'))).toBeUndefined();
    expect(wrongKeyboard(f('Email or username'))).toBeUndefined();
    expect(wrongKeyboard(f('Phone'))).toBe('a phone keypad');
    expect(wrongKeyboard(f('Phone model'))).toBeUndefined();
    expect(wrongKeyboard(f('One-time code'))).toBe('a number pad');
    expect(wrongKeyboard(f('Amount', 'text', 'decimal'))).toBeUndefined();
    expect(wrongKeyboard(f('Name'))).toBeUndefined();
    expect(wrongKeyboard(f('Amount', 'range'))).toBeUndefined();
  });

  test('trackers are known hosts, and a path narrows one where the host serves other things too', () => {
    expect(trackerRequests(['https://www.google-analytics.com/g/collect', 'https://www.facebook.com/tr?id=1', 'https://www.facebook.com/about'])).toEqual(['google-analytics.com', 'facebook.com/tr']);
    expect(trackerRequests(['https://cdn.example.com/app.js'])).toEqual([]);
  });

  test('personal data is an email in the address of a request to another site', () => {
    const page = 'https://shop.example.com/checkout';
    expect(personalDataToOtherSites(['https://pixel.other.net/p?e=ann%40example.com'], page)).toEqual(['pixel.other.net']);
    expect(personalDataToOtherSites(['https://api.example.com/p?e=ann%40example.com'], page)).toEqual([]);
    expect(personalDataToOtherSites(['https://pixel.other.net/p?id=12'], page)).toEqual([]);
  });
});

describe('in a real browser', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let page: Page;
  let collector: EvidenceCollector;
  let mark = 0;
  const logger = new Logger('error', {}, () => {});
  const obs = (): Observations => ({
    network: () => collector.getNetworkEvents(), console: () => collector.getConsoleEvents(),
    settle: () => collector.settle(), networkMarkAtLastNavigation: () => mark,
    resources: () => collector.getResourceLoads(), resourceMarkAtLastNavigation: () => 0,
    urlAtLastNavigation: () => undefined, urlBeforeLastAction: () => undefined,
    textDigestBeforeLastAction: () => undefined, networkMarkBeforeLastAction: () => 0, workDir: '.'
  });
  const open = async (route: string) => { mark = collector.getNetworkEvents().length; await page.goto(`${base}${route}`, { waitUntil: 'load' }); };
  const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as Error);

  beforeAll(async () => {
    server = site();
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, logger);
  }, 60_000);
  beforeEach(async () => {
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 });
    // Nothing leaves the machine: other sites are answered here.
    await context.route(/^https:\/\/(?!127\.0\.0\.1)/, route => route.fulfill({ status: 200, contentType: 'image/gif', body: '' }));
    page = await context.newPage();
    await page.setViewportSize({ width: 800, height: 600 });
    collector = new EvidenceCollector('.', new SecretMasker([]), logger);
    collector.attach(page);
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('two controls drawn over each other fail; side by side passes', async () => {
    await open('/overlap');
    const e = await failure(assertLayoutSound(page, 50));
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toMatch(/"Save" overlaps another control: drawn over button "Delete"/);
    await open('/overlap-fixed');
    await expect(assertLayoutSound(page, 50)).resolves.toBeUndefined();
  });

  test('a control under something else is covered, and says what a click lands on', async () => {
    await open('/covered');
    const e = await failure(assertLayoutSound(page, 50));
    expect(e!.message).toMatch(/button#pay "Pay" is covered: a click at its centre lands on div "Promo"/);
  });

  test('clipped text fails; an ellipsis, a title, a parked skip link and screen-reader text do not', async () => {
    await open('/clipped');
    expect((await failure(assertLayoutSound(page, 50)))!.message).toMatch(/has text cut off/);
    await open('/clipped-ellipsis');
    await expect(assertLayoutSound(page, 50)).resolves.toBeUndefined();
  });

  test('a control partly past the left edge is cut off', async () => {
    await open('/cut-off');
    expect((await failure(assertLayoutSound(page, 50)))!.message).toMatch(/"Menu" is cut off: starts 40px past the left edge/);
  });

  test('under a full-window layer, covering cannot be judged and the check says so', async () => {
    await open('/dialog');
    expect(await failure(assertLayoutSound(page, 50))).toBeInstanceOf(InconclusiveError);
  });

  test('a spinner that never goes away fails; one that ends and a determinate progress bar pass', async () => {
    await open('/spinner');
    const e = await failure(assertLoadingEnds(page, '1200'));
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toContain('div.spinner');
    await open('/spinner-ends');
    await expect(assertLoadingEnds(page, '3000')).resolves.toBeUndefined();
  });

  test('a marketing box ticked on arrival fails; terms and remember-me ticked do not', async () => {
    await open('/pre-ticked');
    const e = await failure(assertNoPreTickedConsent(page));
    expect(e!.message).toContain('special offers');
    expect(e!.message).not.toContain('Remember me');
    await open('/not-ticked');
    await expect(assertNoPreTickedConsent(page)).resolves.toBeUndefined();
  });

  test('fields that bring up the wrong keyboard are each named; the fixed form passes', async () => {
    await open('/keyboards');
    const e = await failure(assertInputKeyboards(page));
    expect(e!.message).toContain('4 fields');
    expect(e!.message).toContain('"How much?" (type="text", wants a number pad)');
    expect(e!.message).toContain('"Mobile number" (type="text", wants a phone keypad)');
    await open('/keyboards-fixed');
    await expect(assertInputKeyboards(page)).resolves.toBeUndefined();
  });

  test('large endless motion with no pause fails; with a pause button, or small, it passes', async () => {
    await open('/motion');
    expect((await failure(assertMotionCanStop(page, 100)))!.message).toMatch(/runs forever/);
    await open('/motion-pausable');
    await expect(assertMotionCanStop(page, 100)).resolves.toBeUndefined();
    await open('/motion-small');
    await expect(assertMotionCanStop(page, 100)).resolves.toBeUndefined();
  });

  test('tracking with no consent asked, and before an answer, both fail and say which', async () => {
    await open('/tracks');
    const e = await failure(assertNoTrackingWithoutConsent(page, obs()));
    expect(e!.message).toContain('tracks without asking');
    expect(e!.message).toContain('google-analytics.com');
    expect(e!.message).toContain('_ga');
    await context.clearCookies();
    await open('/tracks-banner');
    expect((await failure(assertNoTrackingWithoutConsent(page, obs())))!.message).toContain('asks about cookies but tracks before anyone answers');
  });

  test('an email sent to another site fails and names the site, not the address', async () => {
    await open('/leaks');
    const e = await failure(assertNoTrackingWithoutConsent(page, obs()));
    expect(e!.message).toContain('cdn.othersite.example');
    expect(e!.message).not.toContain('ann');
  });

  test('a page that asks and waits passes', async () => {
    await open('/clean');
    await expect(assertNoTrackingWithoutConsent(page, obs())).resolves.toBeUndefined();
  });
});
