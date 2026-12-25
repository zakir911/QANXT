import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import {
  assertBrowserFeatures, assertConsistentAcrossPages, assertDisabledLooksDisabled, assertFocusNotHidden, assertLowEndLoad,
  assertMediaControls, assertSeededWalk, assertTablesReadable, assertWideContentScrolls, seeded
} from '../src/execution/page-consistency-audits.js';

const html = (body: string, style = '') => `<!doctype html><html lang="en"><head><title>T</title><style>body{margin:0;font:16px sans-serif}${style}</style></head><body>${body}</body></html>`;
const fields = Array.from({ length: 30 }, (_, i) => `<p><label>Field ${i} <input id="f${i}"></label></p>`).join('');
const HEADER = (help: string, colour = '#003366') => `<header><nav><a href="/one" style="background:${colour};color:#fff">Home</a> ${help}</nav></header>`;
const PAGES: Record<string, string> = {
  // A bar fixed over the bottom of the window hides the fields the keyboard reaches.
  '/sticky-covers': html(`${fields}<div id="cookie-bar" style="position:fixed;bottom:0;left:0;right:0;height:300px;background:#eee">Cookies</div>`),
  '/sticky-clear': html(`<div style="position:sticky;top:0;height:40px;background:#eee">Bar</div><div style="scroll-padding-top:40px">${fields}</div>`, 'html{scroll-padding-top:60px}'),
  // A link inside a fixed header, its text in a span, and a field under its own floating label:
  // neither is a control hidden under a bar.
  '/sticky-own': html(`<header style="position:fixed;top:0;left:0;right:0;height:50px;background:#eee"><a href="/one"><span>Home link</span></a></header><div style="padding-top:60px"><p style="position:relative"><input id="q" style="width:300px;height:40px"><span style="position:absolute;left:4px;top:4px;width:200px;height:30px">Search</span></p></div>`, 'html{scroll-padding-top:60px}'),
  '/video-good': html('<video id="v" controls muted src="/clip.webm"><track kind="captions" src="/c.vtt" srclang="en"></video>'),
  '/video-bad': html('<video id="bare" muted src="/clip.webm"></video>'),
  '/wide-bad': html('<table id="ledger" style="width:900px"><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>'),
  '/wide-good': html('<div style="overflow-x:auto"><table id="ledger" style="width:900px"><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table></div>'),
  '/wide-box-too-wide': html('<div style="overflow-x:auto;width:1000px"><table id="ledger" style="width:1200px"><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table></div>'),
  '/table-good': html('<table id="t"><thead><tr><th>Item</th><th>Amount</th></tr></thead><tbody><tr><td>Tea</td><td style="text-align:right">1.20</td></tr><tr><td>Cake</td><td style="text-align:right">3.50</td></tr></tbody></table>'),
  '/table-bad': html('<table id="t"><thead><tr><th>Item</th><th></th></tr></thead><tbody><tr><td>Tea</td><td style="text-align:right">1.20</td></tr><tr><td>Cake</td><td style="text-align:left">3.50</td></tr></tbody></table>'),
  '/one': html(`${HEADER('<a href="/help">Help</a>')}<main><a href="/x" style="background:#080">Details</a></main><form><button>Save</button> <button type="button">Cancel</button></form>`),
  '/two': html(`${HEADER('<a href="/help">Help</a>')}<main><a href="/x" style="background:#800">Details</a></main><form><button>Save</button> <button type="button">Cancel</button></form>`),
  '/three': html(`${HEADER('')}<footer><a href="/help">Help</a></footer><form><button type="button">Cancel</button> <button>Save</button></form>`),
  '/four': html(`${HEADER('<a href="/help">Help</a>', '#990000')}`),
  '/disabled-bad': html('<button class="btn">Send</button> <button class="btn" disabled>Send later</button>', '.btn{color:#fff;background:#06c;border:0}'),
  '/disabled-good': html('<button class="btn">Send</button> <button class="btn" disabled>Send later</button>', '.btn{color:#fff;background:#06c;border:0}.btn:disabled{opacity:.5}'),
  '/features-good': html('<a download href="/file.txt">Get the file</a> <a target="_blank" href="/one">Open in new window</a> <button onclick="navigator.clipboard.writeText(\'ABC-123\')">Copy code</button>'),
  '/features-bad': html('<a download href="/empty.txt">Get the empty file</a> <button onclick="void 0">Copy code</button>'),
  '/walk': html('<a href="/walk/a">A</a> <a href="/walk/b">B</a> <a href="/logout">Sign out</a>'),
  '/walk/a': html('<a href="/walk">Back</a> <a href="/walk/b">B</a>'),
  '/walk/b': html('<a href="/walk">Back</a> <a href="/walk/boom">Boom</a>'),
  '/walk/boom': html('<p>x</p><script>throw new Error("totals is undefined")</script>'),
  '/plain': html('<p>Nothing special here.</p>')
};

let server: Server; let base = ''; let pool: BrowserPool; let context: BrowserContext; let p: Page;
beforeAll(async () => {
  server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path === '/file.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('contents'); }
    if (path === '/empty.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end(''); }
    if (path === '/slow') { setTimeout(() => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(html('<p>slow</p>')); }, 1500); return; }
    if (path === '/shuffle' || path.startsWith('/shuffle/')) {
      const links = Array.from({ length: 12 }, (_, i) => `<a href="/shuffle/${i}">${i}</a>`).sort(() => Math.random() - 0.5).join(' ');
      res.writeHead(200, { 'content-type': 'text/html' }); return res.end(html(links));
    }
    if (path === '/heavy') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(html(`<p>${'x'.repeat(600 * 1024)}</p>`)); }
    const body = PAGES[path];
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }); res.end(body ?? html('<p>missing</p>'));
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15000, acceptDownloads: true } as never);
  p = await context.newPage();
  await p.setViewportSize({ width: 1280, height: 600 });
}, 60000);
afterAll(async () => { await context?.close(); await pool?.close(); server?.close(); });

const at = (...paths: string[]) => JSON.stringify({ pages: paths.map(x => base + x) });
const fails = async (promise: Promise<string>) => { const e = await promise.then(() => null, (x: Error) => x); expect(e).toBeInstanceOf(OracleError); return e!.message; };
const abstains = async (promise: Promise<string>) => { const e = await promise.then(() => null, (x: Error) => x); expect(e).toBeInstanceOf(InconclusiveError); return e!.message; };

describe('UIV-006: focus under a sticky bar', () => {
  test('a fixed bar covering a focused field fails; a sticky bar the page pads for passes', async () => {
    expect(await fails(assertFocusNotHidden(p, at('/sticky-covers')))).toMatch(/^A control that has keyboard focus is hidden under a fixed or sticky bar.*\/sticky-covers: input#f\d+ is under div#cookie-bar "Cookies"/);
    await expect(assertFocusNotHidden(p, at('/sticky-clear', '/plain'))).resolves.toBe('On 2 pages, no focused control was hidden under a fixed or sticky bar.');
    await expect(assertFocusNotHidden(p, at('/sticky-own'))).resolves.toMatch(/^On 1 page,/);
  });
});

describe('UIV-019: media', () => {
  test('a video with no controls and no captions fails; one with both passes; no media abstains', async () => {
    expect(await fails(assertMediaControls(p, at('/video-bad')))).toBe('Media that cannot be used as expected: /video-bad video #bare has no controls to play or pause it; /video-bad video #bare has no captions track.');
    await expect(assertMediaControls(p, at('/video-good'))).resolves.toBe('1 media element can be played and paused, and every video has captions.');
    await abstains(assertMediaControls(p, at('/plain')));
  });
});

describe('MOB-005: wide content on a phone', () => {
  test('a wide table loose on the page fails; inside a scrolling box it passes; the window is put back', async () => {
    expect(await fails(assertWideContentScrolls(p, at('/wide-bad')))).toBe('In a 390px-wide window these are wider than the screen and do not scroll in a box of their own, so the whole page scrolls sideways: /wide-bad table#ledger (900px).');
    await expect(assertWideContentScrolls(p, at('/wide-good'))).resolves.toBe('1 wide table or chart scrolls inside its own box on a 390px screen.');
    expect(p.viewportSize()).toEqual({ width: 1280, height: 600 });
    // A scrolling box that is itself wider than the screen still makes the page scroll.
    expect(await fails(assertWideContentScrolls(p, at('/wide-box-too-wide')))).toMatch(/table#ledger \(1200px\)\.$/);
  });
});

describe('UIV-032: tables', () => {
  test('an unnamed column and numbers aligned two ways fail; a tidy table passes', async () => {
    expect(await fails(assertTablesReadable(p, at('/table-bad')))).toBe('Tables that are hard to read: /table-bad table #t: column 2 has no header; /table-bad table #t: numbers in column 2 are not aligned one way.');
    await expect(assertTablesReadable(p, at('/table-good'))).resolves.toBe('1 table names every column, line up numbers one way and keep cells inside.');
    await abstains(assertTablesReadable(p, at('/plain')));
  });
});

describe('ACC-026, USA-010, UIV-036: the same across pages', () => {
  test('pages that agree pass', async () => {
    await expect(assertConsistentAcrossPages(p, at('/one', '/two'))).resolves.toMatch(/^2 pages agree/);
  });
  test('help that moves and buttons that swap are named', async () => {
    const message = await fails(assertConsistentAcrossPages(p, at('/one', '/three')));
    expect(message).toContain('help is Help in the header on /one but Help in the footer on /three');
    expect(message).toContain("a form's buttons are confirm before dismiss on /one but dismiss before confirm on /three");
  });
  test('the shared navigation drawn in another colour is named', async () => {
    expect(await fails(assertConsistentAcrossPages(p, at('/one', '/four')))).toMatch(/header "Home" is drawn as .*rgb\(0, 51, 102\).* on \/one but .*rgb\(153, 0, 0\).* on \/four/);
    await abstains(assertConsistentAcrossPages(p, at('/one')));
  });
});

describe('UIV-009: disabled looks disabled', () => {
  test('a disabled button styled like the enabled one fails; a dimmed one passes', async () => {
    expect(await fails(assertDisabledLooksDisabled(p, at('/disabled-bad')))).toBe('A disabled control that looks enabled invites a click that does nothing: "Send later" on /disabled-bad looks the same as the enabled "Send".');
    await expect(assertDisabledLooksDisabled(p, at('/disabled-good'))).resolves.toBe('1 disabled control looks different from its enabled twin.');
    await abstains(assertDisabledLooksDisabled(p, at('/plain')));
  });
});

describe('CBR-009: downloads, new windows, copying', () => {
  test('working features pass; an empty download and a copy button that copies nothing fail', async () => {
    await expect(assertBrowserFeatures(p, at('/features-good'))).resolves.toBe('Each worked: download "Get the file"; new window /one; "Copy code" copied.');
    expect(await fails(assertBrowserFeatures(p, at('/features-bad')))).toBe('Browser features that did not work: "Get the empty file" on /features-bad delivered an empty file; "Copy code" on /features-bad put nothing on the clipboard.');
    await abstains(assertBrowserFeatures(p, at('/plain')));
  });
});

describe('EXP-001: a seeded walk', () => {
  test('the generator repeats for a seed and differs between seeds', () => {
    const a = seeded(7), b = seeded(7), c = seeded(8);
    const run = (g: () => number) => Array.from({ length: 5 }, g);
    expect(run(a)).toEqual(run(b));
    expect(run(seeded(7))).not.toEqual(run(c));
  });
  test('the same seed walks the same path; a walk reaching a script error fails naming the path; sign-out is never followed', async () => {
    const walk = (seed: number, steps: number) => assertSeededWalk(p, JSON.stringify({ base: base + '/walk', seed, steps }));
    // One page, so one walk at a time.
    const outcomes: Array<{ first: string; again: string }> = [];
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const first = await walk(seed, 6).then(m => m, (e: Error) => e.message);
      const again = await walk(seed, 6).then(m => m, (e: Error) => e.message);
      outcomes.push({ first, again });
    }
    for (const o of outcomes) { expect(o.again).toBe(o.first); expect(o.first).not.toContain('/logout'); }
    const failed = outcomes.map(o => o.first).find(m => m.includes('met script error'));
    expect(failed).toMatch(/^The walk with seed \d+ \(\/walk → .*\/walk\/boom.*\) met script error "totals is undefined" on \/walk\/boom\. The same seed repeats the same walk\.$/);
    expect(await walk(1, 0)).toBe('The walk with seed 1 visited /walk with no script or server error.');
    // Links served in a different order each time: the walk is still the same for the seed.
    const shuffled = (seed: number) => assertSeededWalk(p, JSON.stringify({ base: base + '/shuffle', seed, steps: 8 }));
    expect(await shuffled(3)).toBe(await shuffled(3));
  });
});

describe('MOB-012: a slow phone', () => {
  test('a light page passes the limit; a heavy one fails it', async () => {
    await expect(assertLowEndLoad(p, JSON.stringify({ base, path: '/plain', limitMs: 5000 }))).resolves.toMatch(/^On a slow phone \/plain loaded in \d+\.\ds, within the stated 5\.0s\.$/);
    expect(await fails(assertLowEndLoad(p, JSON.stringify({ base, path: '/heavy', limitMs: 1500 })))).toMatch(/^On a slow phone \(CPU four times slower, 1\.6 Mbps, 150 ms latency\) \/heavy took \d+\.\ds to load, over the stated 1\.5s\.$/);
    // Without the slowing, the same heavy page loads well inside the limit: the slowing is what failed it.
    const started = Date.now(); await p.goto(base + '/heavy'); expect(Date.now() - started).toBeLessThan(1500);
  }, 60000);
});
