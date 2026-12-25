import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import {
  assertCookiesListed, assertFieldDefault, assertGlossary, assertLogoUndistorted, assertPageBudget, assertReachableWithin,
  assertServicesAnswer, assertStyleGuide, assertVersionShown, normaliseColour
} from '../src/execution/owner-site-audits.js';

/** A 40×20 PNG (solid), so the logo has real pixels. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAIAAABwJOjsAAAAHklEQVR4nO3BAQ0AAADCoPdPbQ8HFAAAAAAAAAAAfgYUBAABbK0ZjgAAAABJRU5ErkJggg==', 'base64');
const page = (body: string, head = '') => `<!doctype html><html lang="en"><head><title>T</title>${head}</head><body>${body}</body></html>`;
const PAGES: Record<string, string> = {
  '/': page('<nav><a href="/a">A</a> <a href="/b">B</a> <a href="/logout">Sign out</a></nav><p>Welcome. Please <b>Log in</b> to continue.</p><img id="logo" src="/logo.png" width="40" height="20"><img id="squashed" src="/logo.png" width="80" height="20"><img id="big" src="/logo.png" width="120" height="60"><img id="slightly" src="/logo.png" width="50" height="25">'),
  '/a': page('<a href="/a/deep">Deeper</a><p style="font-family: Comic Sans MS; color: #ff0000">Sign in here</p>'),
  '/a/deep': page('<a href="/a/deep/goal">Goal</a>'),
  '/a/deep/goal': page('<h1>Goal</h1>'),
  '/b': page('<p style="font-family: Arial; color: rgb(17, 17, 17)">Plain</p><a href="/hidden-link" style="color: rgb(17, 17, 17)">More</a>'),
  '/hidden-link': page('<a href="/secret" style="display:none">Secret</a>'),
  '/secret': page('<h1>Only behind a hidden link</h1>'),
  '/about': page('<footer>Version 2.4.1 (build 77)</footer>'),
  '/about-old': page('<footer>Version 2.4.0</footer><script>var lib = "9.9.9";</script>'),
  '/form': page('<form><label>Country <select><option>France</option><option selected>United Kingdom</option></select></label><label>Middle name <input value=""></label><label>Phone <input value="0000"></label><label>Agree <input type="checkbox" checked></label></form>'),
  '/twice': page('<label>Name <input></label><label>Name <input></label>'),
  '/heavy': page('<script src="/big.js"></script><p>Heavy</p>'),
  '/cookies': page('<p>c</p>'),
  '/lean': page('<script src="/lean.js"></script><p>Lean</p>'),
  '/api/version': '{"version":"2.4.1","commit":"abc"}'
};

let server: Server; let base = ''; let pool: BrowserPool; let context: BrowserContext; let p: Page;
beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/logo.png') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG); }
    if (url.pathname === '/big.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(`function used(){return 1} used();\nfunction never(){ /*${'x'.repeat(200 * 1024)}*/ return 2 }\n`); }
    if (url.pathname === '/lean.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(`function used(){ /*${'x'.repeat(20 * 1024)}*/ return 1 } used();\nfunction never(){return 2}\n`); }
    if (url.pathname === '/svc/ok') { res.writeHead(200); return res.end('ok'); }
    if (url.pathname === '/svc/down') { res.writeHead(503); return res.end('down'); }
    if (url.pathname === '/cookies') res.setHeader('set-cookie', ['session=1; Path=/', '_ga_X1=2; Path=/', 'tracker=3; Path=/']);
    const body = PAGES[url.pathname];
    res.writeHead(body ? 200 : 404, { 'content-type': url.pathname.startsWith('/api/') ? 'application/json' : 'text/html' });
    res.end(body ?? 'missing');
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15000 });
  p = await context.newPage();
}, 60000);
afterAll(async () => { await context?.close(); await pool?.close(); server?.close(); });

const v = (o: object) => JSON.stringify({ base, ...o });
const fails = async (promise: Promise<string>) => { const e = await promise.then(() => null, (x: Error) => x); expect(e).toBeInstanceOf(OracleError); return e!.message; };
const abstains = async (promise: Promise<string>) => { const e = await promise.then(() => null, (x: Error) => x); expect(e).toBeInstanceOf(InconclusiveError); return e!.message; };

describe('SMK-006: the build shown', () => {
  test('a page or an endpoint showing the stated build passes', async () => {
    await expect(assertVersionShown(p, v({ path: '/about', version: '2.4.1' }))).resolves.toBe('/about shows 2.4.1, the build meant to be deployed.');
    await expect(assertVersionShown(p, v({ path: '/api/version', version: '2.4.1' }))).resolves.toMatch(/shows 2\.4\.1/);
  });
  test('another build is named, a version inside a script is not, and a longer number is not a match', async () => {
    expect(await fails(assertVersionShown(p, v({ path: '/about-old', version: '2.4.1' }))))
      .toBe('/about-old does not show 2.4.1, the build meant to be deployed; it shows 2.4.0. A different build may have been deployed.');
    expect(await fails(assertVersionShown(p, v({ path: '/about', version: '2.4' })))).toMatch(/it shows 2\.4\.1/);
    expect(await fails(assertVersionShown(p, v({ path: '/a', version: '2.4.1' })))).toMatch(/shows no version number at all\.$/);
    await abstains(assertVersionShown(p, v({ path: '/nowhere', version: '2.4.1' })));
  });
});

describe('PER-004: a page budget', () => {
  test('a page within it passes and one over it is named with its figures', async () => {
    await expect(assertPageBudget(p, v({ pages: [`${base}/b`], maxBytes: 100 * 1024, maxRequests: 5 }))).resolves.toMatch(/^Within the stated budget on all 1 pages: \/b: \d+ KB, 1 requests\.$/);
    expect(await fails(assertPageBudget(p, v({ pages: [`${base}/b`, `${base}/heavy`], maxBytes: 100 * 1024 }))))
      .toMatch(/^Over the stated page budget on 1 of 2 pages: \/heavy: 2\d\d KB against 100 KB\.$/);
    expect(await fails(assertPageBudget(p, v({ pages: [`${base}/`], maxRequests: 1 })))).toMatch(/\/: 2 requests against 1/);
  });
  test('unused script is measured when a share is stated', async () => {
    expect(await fails(assertPageBudget(p, v({ pages: [`${base}/heavy`], maxUnusedShare: 0.5 })))).toMatch(/: (99|100)% of its script never ran, against 50%\.$/);
    // A script whose large function did run is mostly used, even though only one of its two functions was called.
    await expect(assertPageBudget(p, v({ pages: [`${base}/lean`], maxUnusedShare: 0.5 }))).resolves.toMatch(/, [0-9]% of script unused\.$/);
  });
  test('no page that opens reaches no verdict', async () => {
    await abstains(assertPageBudget(p, v({ pages: [`${base}/nowhere`], maxBytes: 1 })));
  });
});

describe('USA-001: clicks to reach a screen', () => {
  test('reached within the limit passes, saying in how many', async () => {
    await expect(assertReachableWithin(p, v({ target: '/a/deep/goal', clicks: 3 }))).resolves.toBe('/a/deep/goal is reached in 3 clicks from the start page, within the stated 3.');
    await expect(assertReachableWithin(p, v({ target: '/b', clicks: 1 }))).resolves.toMatch(/in 1 click from/);
  });
  test('beyond the limit fails, and a hidden link does not count', async () => {
    expect(await fails(assertReachableWithin(p, v({ target: '/a/deep/goal', clicks: 2 }))))
      .toMatch(/^\/a\/deep\/goal cannot be reached from the start page in 2 clicks or fewer by following the links a person sees \(\d+ pages followed\)\. The stated limit for this task is 2\.$/);
    await expect(assertReachableWithin(p, v({ target: '/hidden-link', clicks: 2 }))).resolves.toMatch(/in 2 clicks/);
    await fails(assertReachableWithin(p, v({ target: '/secret', clicks: 3 })));
    await fails(assertReachableWithin(p, v({ target: '/logout', clicks: 1 })));
  });
});

describe('UIV-015: the glossary', () => {
  test('a ruled-out name is reported with where it is, matched as a whole word in any case', async () => {
    const message = await fails(assertGlossary(p, v({ pages: [`${base}/`, `${base}/a`], terms: [{ right: 'Sign in', wrong: ['Log in', 'Login'] }] })));
    expect(message).toMatch(/^1 use of a name the glossary rules out: "Log in" on \/ where the glossary says "Sign in" \(…/);
    await expect(assertGlossary(p, v({ pages: [`${base}/a`], terms: [{ right: 'Sign in', wrong: ['log in'] }] }))).resolves.toBe('None of the 1 names the glossary rules out appears on the 1 pages read.');
    await expect(assertGlossary(p, v({ pages: [`${base}/`], terms: [{ right: 'Welcomes', wrong: ['Welcom'] }] }))).resolves.toMatch(/^None/);
  });
});

describe('UIV-008: the style guide', () => {
  test('a font and a colour outside the guide are named with where they were seen', async () => {
    const message = await fails(assertStyleGuide(p, v({ pages: [`${base}/a`], fonts: ['Arial'], colours: ['#111', '#000000', '#0000ee'] })));
    expect(message).toContain('font "comic sans ms" (first seen on p on /a)');
    expect(message).toContain('colour #ff0000 (first seen on p on /a)');
  });
  test('a page using only approved values passes, transparent backgrounds aside', async () => {
    await expect(assertStyleGuide(p, v({ pages: [`${base}/b`], fonts: ['Arial', 'Times New Roman'], colours: ['rgb(17,17,17)', '#000'] })))
      .resolves.toBe('Every font and colour on the 1 pages read is one the style guide approves.');
  });
  test('colours are compared as #rrggbb, and transparent is not a colour', () => {
    expect(normaliseColour('#ABC')).toBe('#aabbcc');
    expect(normaliseColour('rgb(17, 17, 17)')).toBe('#111111');
    expect(normaliseColour('rgba(1, 2, 3, 0.5)')).toBe('#010203');
    expect(normaliseColour('rgba(0, 0, 0, 0)')).toBeNull();
    expect(normaliseColour('transparent')).toBeNull();
  });
});

describe('UIV-010: the logo', () => {
  test('drawn at its own shape and size passes', async () => {
    await expect(assertLogoUndistorted(p, v({ selector: '#logo' }))).resolves.toMatch(/^The logo #logo keeps its shape/);
  });
  test('stretched, or enlarged past its pixels, is reported; a missing one is too', async () => {
    expect(await fails(assertLogoUndistorted(p, v({ selector: '#squashed' })))).toMatch(/so it is stretched/);
    expect(await fails(assertLogoUndistorted(p, v({ selector: '#big' })))).toMatch(/so it is enlarged and looks soft/);
    expect(await fails(assertLogoUndistorted(p, v({ selector: '#slightly' })))).toMatch(/^The logo #slightly: its image is 40 pixels wide and is drawn 50 wide at a pixel ratio of 1, so it is enlarged and looks soft\.$/);
    expect(await fails(assertLogoUndistorted(p, v({ selector: '#nope' })))).toBe('The logo #nope is not on the start page.');
  });
});

describe('FUN-023, DAT-003: a field default', () => {
  test('the stated value, empty, a choice and a tick pass', async () => {
    await expect(assertFieldDefault(p, v({ path: '/form', field: 'Country', expected: 'United Kingdom' }))).resolves.toBe('"Country" on /form opens as "United Kingdom", as stated.');
    await expect(assertFieldDefault(p, v({ path: '/form', field: 'Middle name', expected: '' }))).resolves.toMatch(/opens as empty, as stated/);
    await expect(assertFieldDefault(p, v({ path: '/form', field: 'Agree', expected: 'checked' }))).resolves.toMatch(/as stated/);
  });
  test('another value fails naming both; an unknown or ambiguous field reaches no verdict', async () => {
    expect(await fails(assertFieldDefault(p, v({ path: '/form', field: 'Phone', expected: '' })))).toBe('"Phone" on /form opens as "0000"; the stated default is empty.');
    await abstains(assertFieldDefault(p, v({ path: '/form', field: 'Fax', expected: '' })));
    expect(await abstains(assertFieldDefault(p, v({ path: '/twice', field: 'Name', expected: '' })))).toMatch(/2 fields on \/twice/);
  });
});

describe('CMP-003: the cookie policy', () => {
  test('a cookie the policy does not list is named; a wildcard covers a family', async () => {
    await context.clearCookies();
    expect(await fails(assertCookiesListed(p, v({ pages: [`${base}/cookies`], allowed: ['session', '_ga*'] })))).toMatch(/^1 cookie is set that the cookie policy does not list: tracker \(from 127\.0\.0\.1\)\.$/);
    await expect(assertCookiesListed(p, v({ pages: [`${base}/cookies`], allowed: ['session', '_ga*', 'tracker'] }))).resolves.toMatch(/^All 3 cookies/);
  });
});

describe('SMK-016: third-party services', () => {
  test('each answering as stated passes; one that does not is named', async () => {
    await expect(assertServicesAnswer(p, v({ services: [{ url: `${base}/svc/ok`, status: 200 }] }))).resolves.toBe('All 1 third-party services answered as stated: ' + new URL(base).host + '.');
    expect(await fails(assertServicesAnswer(p, v({ services: [{ url: `${base}/svc/ok`, status: 200 }, { url: `${base}/svc/down`, status: 200 }] }))))
      .toMatch(/^1 of 2 third-party services did not answer as stated: .*\/svc\/down answered 503, not 200\./);
    expect(await fails(assertServicesAnswer(p, v({ services: [{ url: 'http://127.0.0.1:9/x', status: 200 }] })))).toMatch(/did not answer \(/);
  });
});

describe('used bytes from block coverage', () => {
  test('the innermost range decides, whatever order the ranges arrive in', async () => {
    const { usedBytes } = await import('../src/execution/owner-site-audits.js');
    expect(usedBytes(100, [{ startOffset: 0, endOffset: 100, count: 1 }, { startOffset: 20, endOffset: 60, count: 0 }, { startOffset: 30, endOffset: 40, count: 2 }])).toBe(70);
    expect(usedBytes(100, [{ startOffset: 30, endOffset: 40, count: 2 }, { startOffset: 20, endOffset: 60, count: 0 }, { startOffset: 0, endOffset: 100, count: 1 }])).toBe(70);
    expect(usedBytes(100, [{ startOffset: 0, endOffset: 100, count: 1 }, { startOffset: 0, endOffset: 50, count: 0 }])).toBe(50);
    expect(usedBytes(10, [{ startOffset: 0, endOffset: 999, count: 1 }])).toBe(10);
    expect(usedBytes(100, [{ startOffset: 0, endOffset: 50, count: 0 }, { startOffset: 0, endOffset: 100, count: 1 }])).toBe(50, 'same start: the shorter range is the inner one');
  });
});
