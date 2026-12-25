import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertChartsReadable, assertRepeatedItemsAligned, assertSpellingConsistent, likelyMisspellings, oneEditApart } from '../src/execution/page-detail-audits.js';

const html = (body: string, style = '') => `<!doctype html><html lang="en"><head><title>T</title><style>body{margin:0;font:16px sans-serif}${style}</style></head><body>${body}</body></html>`;
const cards = (style = '') => html(`<div class="grid">${[1, 2, 3, 4].map(i => `<div class="card" ${i === 3 ? `style="${style}"` : ''}>Card ${i}</div>`).join('')}</div>`,
  '.grid{display:flex;gap:16px;padding:16px}.card{width:120px;height:80px;background:#eee}');
const rows = (style = '') => html(`<ul class="list">${[1, 2, 3, 4].map(i => `<li class="row" ${i === 2 ? `style="${style}"` : ''}>Row ${i}</li>`).join('')}</ul>`,
  '.list{list-style:none;padding:0;margin:20px}.row{height:30px;margin:4px 0;background:#eee}');
const prose = (extra: string) => html(`<h1>Receive payments</h1>${Array.from({ length: 12 }, (_, i) => `<p>You can receive a payment from any account. Receive money on time, every time, with item ${i}.</p>`).join('')}<button>${extra}</button>`);
const bars = (colours: string[], legend: boolean, label = 'aria-label="Monthly sales"') =>
  html(`<figure><svg class="chart" ${label} width="300" height="150">${colours.map((c, i) => `<rect x="${10 + i * 40}" y="20" width="30" height="100" fill="${c}"></rect>`).join('')}</svg>${legend ? '<ul class="legend"><li>2025</li><li>2026</li></ul>' : ''}</figure>`);
const PAGES: Record<string, string> = {
  '/cards-good': cards(), '/cards-bad': cards('margin-left:10px'),
  '/rows-good': rows(), '/rows-bad': rows('margin-left:9px'),
  '/spell-good': prose('Receive now'), '/spell-bad': prose('Recieve now'),
  '/spell-plural': prose('Receives now'),
  '/chart-good': bars(['#036', '#c60'], true), '/chart-no-legend': bars(['#036', '#c60'], false), '/chart-no-name': bars(['#036'], false, ''),
  '/chart-empty': html('<figure><svg class="chart" aria-label="Sales" width="300" height="150"></svg></figure>'),
  '/chart-empty-said': html('<figure><svg class="chart" aria-label="Sales" width="300" height="150"></svg><p>No data for this month.</p></figure>'),
  '/pair': html('<div class="two"><div class="c" style="width:100px;height:40px">A</div><div class="c" style="width:100px;height:40px;margin-left:30px">B</div></div>', '.two{display:flex;gap:8px}'),
  '/chart-caption': html('<figure><svg class="chart" width="300" height="150"><rect x="10" y="20" width="30" height="100" fill="#036"></rect></svg><figcaption>Sales by month</figcaption></figure>'),
  '/plain': html('<p>Nothing here.</p>')
};

let server: Server; let base = ''; let pool: BrowserPool; let context: BrowserContext; let p: Page;
beforeAll(async () => {
  server = createServer((req, res) => { const body = PAGES[new URL(req.url ?? '/', 'http://x').pathname]; res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }); res.end(body ?? ''); });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15000 } as never);
  p = await context.newPage();
}, 60000);
afterAll(async () => { await context?.close(); await pool?.close(); server?.close(); });

const at = (...paths: string[]) => JSON.stringify({ pages: paths.map(x => base + x) });
const fails = async (promise: Promise<string>) => { const e = await promise.then(() => null, (x: Error) => x); expect(e).toBeInstanceOf(OracleError); return e!.message; };
const abstains = async (promise: Promise<string>) => { const e = await promise.then(() => null, (x: Error) => x); expect(e).toBeInstanceOf(InconclusiveError); return e!.message; };

describe('UIV-005: repeated items line up', () => {
  test('cards side by side with one gap and rows with one left edge pass', async () => {
    await expect(assertRepeatedItemsAligned(p, at('/cards-good', '/rows-good'))).resolves.toMatch(/^\d+ groups? of repeated items line up within 2px\.$/);
  });
  test('a card pushed 10px names the gap; a row pushed 9px names its left edge', async () => {
    expect(await fails(assertRepeatedItemsAligned(p, at('/cards-bad')))).toContain('div.card ×4 in div.grid: the gap before item 3 is 26px where the others are 16px');
    expect(await fails(assertRepeatedItemsAligned(p, at('/rows-bad')))).toContain('li.row ×4 in ul.list: item 2 starts at 29px where the others start at 20px');
  });
  test('a page with nothing repeated, or only a pair, is not evaluated', async () => {
    await abstains(assertRepeatedItemsAligned(p, at('/plain')));
    await abstains(assertRepeatedItemsAligned(p, at('/pair')));
  });
});

describe('UIV-012: spelling against the application itself', () => {
  test('one edit, swaps included, and nothing else', () => {
    expect(oneEditApart('receive', 'recieve')).toBe(true);
    expect(oneEditApart('receive', 'receve')).toBe(true);
    expect(oneEditApart('receive', 'receivee')).toBe(true);
    expect(oneEditApart('receive', 'deceive')).toBe(true);
    expect(oneEditApart('receive', 'recover')).toBe(false);
  });
  test('a rare variant of a frequent word is named; plurals, other first letters and approved words are not', () => {
    const counts = new Map([['receive', 30], ['recieve', 1], ['receives', 1], ['deceive', 1], ['payment', 12], ['paymnet', 2], ['acount', 1]]);
    expect(likelyMisspellings(counts).map(s => `${s.word}>${s.like}`)).toEqual(['paymnet>payment', 'recieve>receive']);
    expect(likelyMisspellings(counts, ['Recieve']).map(s => s.word)).toEqual(['paymnet']);
    // Seen as often as a third of the common word: not rare enough to call a slip.
    expect(likelyMisspellings(new Map([['receive', 5], ['recieve', 2]]))).toEqual([]);
  });
  test('in a page, a slip fails naming where; the plural and the clean page pass; too few words abstain', async () => {
    expect(await fails(assertSpellingConsistent(p, at('/spell-bad')))).toMatch(/^Words spelled differently .*"recieve" on \/spell-bad \(1×\) beside "receive" \(\d+×\)/);
    await expect(assertSpellingConsistent(p, at('/spell-good'))).resolves.toMatch(/^\d+ distinct words read/);
    await expect(assertSpellingConsistent(p, at('/spell-plural'))).resolves.toMatch(/^\d+ distinct words read/);
    await expect(assertSpellingConsistent(p, JSON.stringify({ pages: [base + '/spell-bad'], approved: ['recieve'] }))).resolves.toMatch(/^\d+ distinct/);
    await abstains(assertSpellingConsistent(p, at('/plain')));
  });
});

describe('UIV-033: charts', () => {
  test('a named chart with a legend passes, and an empty one that says so passes', async () => {
    await expect(assertChartsReadable(p, at('/chart-good', '/chart-empty-said', '/chart-caption'))).resolves.toBe('3 charts: each is named, each with several series has a legend, and none is an empty frame.');
  });
  test('no legend, no name and an empty frame are each named', async () => {
    expect(await fails(assertChartsReadable(p, at('/chart-no-legend')))).toBe('Charts that cannot be read as they should: /chart-no-legend svg.chart draws 2 series in different colours and has no legend.');
    expect(await fails(assertChartsReadable(p, at('/chart-no-name')))).toBe('Charts that cannot be read as they should: /chart-no-name svg.chart has no name for a screen reader (aria-label, a title, or a figure caption).');
    expect(await fails(assertChartsReadable(p, at('/chart-empty')))).toBe('Charts that cannot be read as they should: /chart-empty svg.chart draws nothing and says nothing about why.');
    await abstains(assertChartsReadable(p, at('/plain')));
  });
});
