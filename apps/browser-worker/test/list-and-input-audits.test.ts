import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertCellsHoldText, assertFilterClears, assertListStateKept, assertPageSizeHolds, assertSearchIgnoresAccents, narrowingWord } from '../src/execution/list-audits.js';
import { assertDraftRestored, assertHugePasteResponsive, assertOtherScriptsKept, assertPastedMarkupClean, assertWizardTabsSeparate } from '../src/execution/input-audits.js';

const PEOPLE = ['Zoë Martin, Paris', 'Ana Pérez, Madrid', 'Bob Stone, Leeds', 'Chen Wei, Taipei', 'Dara Kim, Seoul'];
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** A list rendered on the server from the query: q filters, size pages, sort orders. */
function list(url: URL, opts: { accentBlind: boolean; clearKeeps?: boolean; sizeBreaks?: boolean; sortDropsSize?: boolean; deaf?: boolean; phantom?: boolean }): string {
  const q = url.searchParams.get('q') ?? '';
  const size = Number(url.searchParams.get('size') ?? '2');
  const sort = url.searchParams.get('sort');
  let rows = PEOPLE.filter(p => !q || opts.deaf || (opts.accentBlind ? fold(p).includes(fold(q)) : p.toLowerCase().includes(q.toLowerCase())));
  if (opts.clearKeeps && !q) rows = rows.slice(0, 2);
  if (sort) rows = [...rows].sort();
  const shown = opts.sizeBreaks && size > 2 ? [] : rows.slice(0, size);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const link = (p: Record<string, string>) => '?' + new URLSearchParams({ ...(q ? { q } : {}), size: String(opts.sortDropsSize && p.sort ? 2 : size), ...(sort ? { sort } : {}), ...p }).toString();
  return `<form><input type="search" name="q" aria-label="Search" value="${q}"><select name="size" aria-label="Rows per page" onchange="this.form.submit()">${[2, 5].map(n => `<option ${n === size ? 'selected' : ''}>${n}</option>`).join('')}</select>${sort ? `<input type="hidden" name="sort" value="${sort}">` : ''}</form>
    <table><thead><tr><th aria-sort="${sort ? 'ascending' : 'none'}"><a href="${link({ sort: 'name' })}">Name</a></th></tr></thead>
    <tbody>${shown.map((p, i) => `<tr><td><a href="/person/${i}">${p}</a></td></tr>`).join('')}</tbody></table><p>Page ${opts.phantom && size > 2 ? 3 : 1} of ${pages}</p>`;
}

const PAGES: Record<string, string> = {
  '/cells-good': '<table style="width:300px;table-layout:fixed"><tr><td style="overflow-wrap:anywhere">Averyveryverylongunbrokencustomername</td><td style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">Another very long name cut short on purpose</td></tr></table>',
  '/cells-bad': '<table style="width:300px;table-layout:fixed"><tr><td>Averyveryverylongunbrokencustomernamethatspills</td><td>2</td></tr></table>',
  '/cells-none': '<p>No table</p>',
  '/form-good': '<form><input name="name" aria-label="Name"><textarea name="notes" aria-label="Notes"></textarea><div contenteditable="true" aria-label="Body"></div></form>',
  '/form-ascii': `<form><input name="name" aria-label="Name" oninput="this.value=this.value.replace(/[^\\x20-\\x7e]/g,'')"></form>`,
  '/form-blur': `<form><input name="name" aria-label="Name" onchange="this.value=this.value.replace(/[^\\x20-\\x7e]/g,'')"></form>`,
  '/form-slow-render': `<form><textarea name="notes" aria-label="Notes" oninput="requestAnimationFrame(()=>{const t=performance.now();while(performance.now()-t<2600){}})"></textarea></form>`,
  '/form-slow': `<form><textarea name="notes" aria-label="Notes" oninput="const t=performance.now();while(performance.now()-t<2600){}"></textarea></form>`,
  '/form-rich-raw': `<form><div contenteditable="true" aria-label="Body" onpaste="event.preventDefault();this.innerHTML+=event.clipboardData.getData('text/html')"></div></form>`,
  '/form-plain-raw': `<form><input name="name" aria-label="Name" onpaste="event.preventDefault();this.value=event.clipboardData.getData('text/html')"></form>`,
  '/draft-good': `<form><input name="title" aria-label="Title"></form><script>const f=document.forms[0];f.title.value=localStorage.getItem('d')||'';f.title.oninput=()=>localStorage.setItem('d',f.title.value)</script>`,
  '/draft-bad': `<form><input name="title" aria-label="Title"></form><script>const f=document.forms[0];f.title.oninput=()=>localStorage.setItem('d2',f.title.value)</script>`,
  '/draft-debounced': `<form><input name="title" aria-label="Title"></form><script>const f=document.forms[0];f.title.value=localStorage.getItem('d3')||'';let t;f.title.oninput=()=>{clearTimeout(t);t=setTimeout(()=>localStorage.setItem('d3',f.title.value),1500)}</script>`,
  '/draft-none': '<form><input name="title" aria-label="Title"></form>'
};

describe('list and input checks for the audit\'s P2 and P3 items', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  // The wizard keeps one answer per session, or one per tab, keyed by a field the page carries.
  const wizard: Record<string, string> = {};
  const open = async (path: string) => { await pg.goto(`${base}${path}`, { waitUntil: 'load' }); return pg; };
  const outcome = (p: Promise<unknown>) => p.then(v => (typeof v === 'string' ? v : 'passed'), (e: Error) => e);
  const fails = async (p: Promise<unknown>, message: RegExp) => { const e = await outcome(p); expect(e).toBeInstanceOf(OracleError); expect((e as Error).message).toMatch(message); };
  const form = () => pg.locator('form').first();

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      const page = (body: string) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>T</title></head><body>${body}</body></html>`); };
      if (url.pathname.startsWith('/person/')) return page('<h1>Person</h1><a href="javascript:history.back()">Back</a>');
      if (url.pathname === '/list-good') return page(list(url, { accentBlind: true }));
      if (url.pathname === '/list-strict') return page(list(url, { accentBlind: false }));
      if (url.pathname === '/list-sticky') return page(list(url, { accentBlind: true, clearKeeps: true }));
      if (url.pathname === '/list-sizebreaks') return page(list(url, { accentBlind: true, sizeBreaks: true }));
      if (url.pathname === '/list-deaf') return page(list(url, { accentBlind: true, deaf: true }));
      if (url.pathname === '/list-phantom') return page(list(url, { accentBlind: true, phantom: true }));
      if (url.pathname === '/list-sortdrops') return page(list(url, { accentBlind: true, sortDropsSize: true }));
      // A list whose filter lives only in the page, so Back after opening a record forgets it.
      // A single-page list: opening a record is pushState in the same document, and Back draws the list again from nothing.
      if (url.pathname === '/list-forgets') return page(`<div id="app"></div><script>
        const people=${JSON.stringify(PEOPLE)};
        function list(){app.innerHTML='<input type="search" aria-label="Search"><table><thead><tr><th>Name</th></tr></thead><tbody>'+people.map((p,i)=>'<tr><td><a href="/person/'+i+'">'+p+'</a></td></tr>').join('')+'</tbody></table>';
          app.querySelector('input').oninput=e=>{for(const r of app.querySelectorAll('tbody tr'))r.hidden=!r.innerText.toLowerCase().includes(e.target.value.toLowerCase())};
          for(const a of app.querySelectorAll('a'))a.onclick=e=>{e.preventDefault();history.pushState({},'',a.getAttribute('href'));app.innerHTML='<h1>Person</h1>'}}
        addEventListener('popstate',list);list();</script>`);
      if (url.pathname === '/list-halfback') return page(`<div id="app"></div><script>
        const people=${JSON.stringify(PEOPLE)};let typed='';
        function list(){app.innerHTML='<input type="search" aria-label="Search"><table><thead><tr><th aria-sort="none"><button>Name</button></th></tr></thead><tbody>'+people.map((p,i)=>'<tr><td><a href="/person/'+i+'">'+p+'</a></td></tr>').join('')+'</tbody></table>';
          const box=app.querySelector('input');box.value=typed;
          box.oninput=e=>{typed=e.target.value;for(const r of app.querySelectorAll('tbody tr'))r.hidden=!r.innerText.toLowerCase().includes(typed.toLowerCase())};
          app.querySelector('th button').onclick=()=>{app.querySelector('th').setAttribute('aria-sort','ascending');const tb=app.querySelector('tbody');[...tb.rows].sort((a,b)=>a.innerText.localeCompare(b.innerText)).forEach(r=>tb.append(r))};
          for(const a of app.querySelectorAll('a'))a.onclick=e=>{e.preventDefault();history.pushState({},'',a.getAttribute('href'));app.innerHTML='<h1>Person</h1>'}}
        addEventListener('popstate',list);list();</script>`);
      if (url.pathname.startsWith('/wizard-')) {
        const perTab = url.pathname === '/wizard-good';
        const cookie = /sid=(\w+)/.exec(req.headers.cookie ?? '')?.[1] ?? Math.random().toString(36).slice(2);
        const tab = url.searchParams.get('tab') ?? '';
        const key = perTab ? `${cookie}:${tab}` : cookie;
        if (req.method === 'POST') {
          let body = ''; req.on('data', c => { body += c; }); req.on('end', () => {
            const p = new URLSearchParams(body);
            wizard[perTab ? `${cookie}:${p.get('tab')}` : cookie] = p.get('who') ?? '';
            res.writeHead(303, { location: `${url.pathname}?step=2${perTab ? `&tab=${p.get('tab')}` : ''}`, 'set-cookie': `sid=${cookie}` }); res.end();
          });
          return;
        }
        res.setHeader('set-cookie', `sid=${cookie}`);
        if (url.searchParams.get('step') === '2') return page(`<h1>Check your answers</h1><p>Name: ${wizard[key] ?? ''}</p>`);
        return page(`<form method="post"><input type="hidden" name="tab" value="${Math.random().toString(36).slice(2, 8)}"><input name="who" aria-label="Who"><button type="submit">Next</button></form>`);
      }
      const body = PAGES[url.pathname];
      if (!body) { res.writeHead(404); return res.end(); }
      page(body);
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  }, 60_000);
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('clearing a filter brings every row back (FUN-043)', async () => {
    expect(await outcome(assertFilterClears(await open('/list-good?size=5')))).toMatch(/^Filtering by "\w+" showed 1 of 5 rows, and clearing it brought all 5 back\.$/);
    await fails(assertFilterClears(await open('/list-sticky?size=5&q=a')), /Clearing the filter "\w+" left 2 rows where the list showed 4 before it was filtered: rows stay hidden after the filter is gone\.$/);
    expect(await outcome(assertFilterClears(await open('/cells-none')))).toBeInstanceOf(InconclusiveError);
    // A search the list ignores narrows nothing, so clearing it proves nothing.
    expect(await outcome(assertFilterClears(await open('/list-deaf?size=5')))).toBeInstanceOf(InconclusiveError);
    // The narrowing word is one some rows lack, never a word every row holds.
    expect(narrowingWord(['Account Zoe Paris', 'Account Bob Leeds', 'Account Ana Madrid'])).toBe('paris');
    expect(narrowingWord(['Account one', 'Account two'])).toBeNull();
  }, 30_000);

  test('a search finds a word typed without its accents (LOC-013)', async () => {
    expect(await outcome(assertSearchIgnoresAccents(await open('/list-good?size=5')))).toBe('"Perez" found 1 row(s), as "Pérez" found 1.');
    await fails(assertSearchIgnoresAccents(await open('/list-strict?size=5')), /^Searching for "Perez" found nothing, though "Pérez" finds 1 row\(s\)/);
  }, 30_000);

  test('a larger page size holds and sorting keeps it (FUN-046)', async () => {
    expect(await outcome(assertPageSizeHolds(await open('/list-good')))).toBe('At 5 rows a page the list showed 5 rows and page 1 of 1.');
    await fails(assertPageSizeHolds(await open('/list-sizebreaks')), /choosing 5 rows a page left the list empty/);
    await fails(assertPageSizeHolds(await open('/list-sortdrops')), /sorting put the page size back to 2 \(2 rows\)/);
    await fails(assertPageSizeHolds(await open('/list-phantom')), /the list says page 3 of 1, a page that does not exist/);
  }, 30_000);

  test('a list keeps its filter and sort after a record is opened and left (FUN-047)', async () => {
    expect(await outcome(assertListStateKept(await open('/list-good?size=5'), 5000))).toMatch(/^After opening a record and pressing Back, the list kept the filter "\w+" and the sort by Name ascending\.$/);
    await fails(assertListStateKept(await open('/list-halfback'), 5000), /lost the filter "martin" \(the box now holds "martin", and the list shows 5 rows where it showed 1\) and the sort by Name ascending \(now unsorted\)/);
    await fails(assertListStateKept(await open('/list-forgets'), 5000), /^After opening a record and pressing Back, the list lost the filter "\w+" \(the box now holds "\w*", and the list shows 5 rows where it showed 1\)/);
  }, 30_000);

  test('a table cell holds its text (UIV-022)', async () => {
    expect(await outcome(assertCellsHoldText(await open('/cells-good')))).toBe('All 2 cells hold their text.');
    await fails(assertCellsHoldText(await open('/cells-bad')), /^1 table cell\(s\) draw their text over the next: "Averyveryverylong/);
    expect(await outcome(assertCellsHoldText(await open('/cells-none')))).toBeInstanceOf(InconclusiveError);
  }, 30_000);

  test('text in other scripts is kept as typed (LOC-005)', async () => {
    expect(await outcome(assertOtherScriptsKept(await open('/form-good'), form()))).toMatch(/^2 field\(s\) kept Japanese/);
    await fails(assertOtherScriptsKept(await open('/form-ascii'), form()), /Name: "東京都渋谷区 山田" became " "/);
    await fails(assertOtherScriptsKept(await open('/form-blur'), form()), /Name: "東京都渋谷区 山田" became " "/);
  }, 30_000);

  test('a 100,000-character paste does not freeze the page (NEG-007)', async () => {
    expect(await outcome(assertHugePasteResponsive(await open('/form-good'), form()))).toMatch(/^Pasting 100,000 characters into Notes took \d+ ms to draw/);
    await fails(assertHugePasteResponsive(await open('/form-slow-render'), form()), /the page did not answer for [2-9]\.\d s after the paste/);
    await fails(assertHugePasteResponsive(await open('/form-slow'), form()), /^Pasting 100,000 characters into Notes: the page did not answer for [2-9]\.\d s after the paste\.$/);
  }, 30_000);

  test('pasted markup does not survive as markup (NEG-008)', async () => {
    expect(await outcome(assertPastedMarkupClean(await open('/form-good'), form()))).toBe('Pasted markup arrived as plain text in plain fields and without active content in editors.');
    await fails(assertPastedMarkupClean(await open('/form-rich-raw'), form()), /the editor keeps active content from the paste/);
    await fails(assertPastedMarkupClean(await open('/form-plain-raw'), form()), /Name holds the markup as text: "<b>Bold<\/b>/);
  }, 30_000);

  test('a draft saved while typing is restored after a reload (FUN-028)', async () => {
    expect(await outcome(assertDraftRestored(await open('/draft-good'), form(), 5000))).toBe('The form wrote a draft to local storage, and a reload restored all 1 values.');
    await fails(assertDraftRestored(await open('/draft-bad'), form(), 5000), /^While typing, the form wrote a draft to local storage, but after a reload 1 of 1 field\(s\) came back without it: Title/);
    expect(await outcome(assertDraftRestored(await open('/draft-none'), form(), 5000))).toBeInstanceOf(InconclusiveError);
    expect(await outcome(assertDraftRestored(await open('/draft-debounced'), form(), 5000))).toBe('The form wrote a draft to local storage, and a reload restored all 1 values.');
  }, 40_000);

  test('a wizard open in two tabs keeps each tab\'s answers (NEG-028)', async () => {
    expect(await outcome(assertWizardTabsSeparate(await open('/wizard-good'), form(), JSON.stringify({ next: 'Next' }), 5000))).toBe('With the wizard open in two tabs, the first tab kept its own answers.');
    await fails(assertWizardTabsSeparate(await open('/wizard-shared'), form(), JSON.stringify({ next: 'Next' }), 5000), /the first tab now shows the second tab's answers \("bravo …"\) in place of its own/);
  }, 30_000);
});
