import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { chromium, type Browser } from 'playwright';
import { assertWorksInEveryLocale, datesIn, introducedBy } from '../src/execution/locale-oracle.js';

const DAY = 'new Date(Date.UTC(2026, 5, 15, 12))';
const PAGES: Record<string, string> = {
  // Shows the date the reader's way: correct in every locale.
  '/shows': `<main><h1>Visit</h1><p id="d"></p></main><script>document.getElementById('d').textContent='Booked for '+${DAY}.toLocaleDateString();</script>`,
  // Writes the date in the reader's format, then parses it back as if it were US format.
  '/parses-back': `<main><h1>Visit</h1><p id="d"></p></main><script>const t=${DAY}.toLocaleDateString();document.getElementById('d').textContent='Booked for '+new Date(t).toDateString();</script>`,
  // Formats a number in the reader's locale, then does arithmetic on the text.
  '/decimal': `<main><h1>Bill</h1><p id="d"></p></main><script>const t=(12.5).toLocaleString();document.getElementById('d').textContent='Total £'+Number(t).toFixed(2);</script>`,
  // Throws only for a German browser.
  '/throws': `<main><h1>Visit</h1></main><script>if(navigator.language.startsWith('de'))throw new Error('no translations for de');</script>`,
  // Broken for everyone: the other check reports it, not this one.
  '/always': `<main><h1>Visit</h1><p>Booked for Invalid Date</p></main>`,
  // A session held in a cookie: carried to every context, so the page is read signed in.
  '/cookie-session': `<main id="m"></main><script>document.getElementById('m').innerHTML=document.cookie.includes('s=1')?'<h1>Visit</h1><p id=d></p>':'<label>Password <input type=password></label>';
    if(document.cookie.includes('s=1'))document.getElementById('d').textContent='On '+new Date(${DAY}.toLocaleDateString()).toDateString();</script>`,
  // A session held in the page: a fresh context gets the sign-in form.
  '/in-page-session': `<main id="m"></main><script>document.getElementById('m').innerHTML=sessionStorage.getItem('s')?'<h1>Visit</h1>':'<label>Password <input type=password></label>';</script>`
};

describe('a page in other locales (LOC-009)', () => {
  let browser: Browser; let server: http.Server; let base: string;
  beforeAll(async () => {
    browser = await chromium.launch();
    server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><html><body>${PAGES[req.url ?? ''] ?? '<h1>x</h1>'}</body></html>`); });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => { await browser.close(); server.close(); });

  async function judge(path: string, before?: (p: import('playwright').Page) => Promise<void>) {
    const context = await browser.newContext({ locale: 'en-US' });
    const page = await context.newPage();
    try {
      await page.goto(base + path);
      if (before) await before(page);
      return await assertWorksInEveryLocale(page, 8000).then(v => ({ ok: v }), (e: Error) => ({ error: e }));
    } finally { await context.close(); }
  }

  it('passes a page that shows dates the reader\'s way, and records them for review', async () => {
    const r = await judge('/shows');
    expect(r).toMatchObject({ ok: expect.stringMatching(/Read in 4 locales/) });
    expect('ok' in r && r.ok).toMatch(/de-DE: 15\.6\.2026/);
    expect('ok' in r && r.ok).toMatch(/en-US: 6\/15\/2026/);
  });

  it('fails a page that parses a date back from the reader\'s format', async () => {
    const r = await judge('/parses-back');
    expect('error' in r && r.error.name).toBe('OracleError');
    expect('error' in r && r.error.message).toMatch(/in de-DE \(Europe\/Berlin\), "Booked for Invalid Date" in p#d/);
    expect('error' in r && r.error.message).toMatch(/in hi-IN \(Asia\/Kolkata\), "Booked for Invalid Date"/, 'Indian order is day first too');
    expect('error' in r && r.error.message).not.toMatch(/in en-US/);
  });

  it('fails a page that does arithmetic on a number written with a decimal comma', async () => {
    const r = await judge('/decimal');
    expect('error' in r && r.error.message).toMatch(/in de-DE \(Europe\/Berlin\), "Total £NaN" in p#d \(an amount that is not a number\)/);
  });

  it('fails a page whose script throws in one locale only', async () => {
    const r = await judge('/throws');
    expect('error' in r && r.error.message).toMatch(/in de-DE \(Europe\/Berlin\), the page's script failed: no translations for de/);
  });

  it('does not report what the page shows in its default locale too', async () => {
    expect(await judge('/always')).toMatchObject({ ok: expect.stringMatching(/Read in 4 locales/) });
  });

  it('says nothing when the session cannot be carried to another context', async () => {
    const r = await judge('/in-page-session', async page => {
      await page.evaluate(() => { sessionStorage.setItem('s', '1'); location.reload(); });
      await page.waitForLoadState('load');
    });
    expect('error' in r && r.error.name).toBe('InconclusiveError');
    expect('error' in r && r.error.message).toMatch(/showed a sign-in form/);
  });

  it('reads every locale with the session the test holds', async () => {
    const r = await judge('/cookie-session', async page => {
      await page.context().addCookies([{ name: 's', value: '1', url: base }]);
      await page.reload();
    });
    expect('error' in r && r.error.name).toBe('OracleError');
    expect('error' in r && r.error.message).toMatch(/in de-DE \(Europe\/Berlin\), "On Invalid Date"/);
  });

  it('counts only what a locale added', () => {
    const b = { where: 'p', shown: 'Invalid Date', kind: 'k' };
    expect(introducedBy({ broken: [b], errors: ['x'] }, { broken: [b, { ...b, shown: '£NaN' }], errors: ['x', 'y'] }))
      .toEqual({ broken: [{ ...b, shown: '£NaN' }], errors: ['y'] });
  });

  it('finds dates written several ways', () => {
    expect(datesIn(['Booked for 15.6.2026', 'on 6/15/2026', 'or 15 June 2026', 'or June 15, 2026', '2026年6月15日'])).toEqual(
      ['15.6.2026', '6/15/2026', '15 June 2026', 'June 15, 2026', '2026年6月15日']);
  });
});
