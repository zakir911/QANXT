import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import {
  assertBreadcrumbsLead, assertCancelDiscards, assertCorrectionKeepsValues, assertDatePickerAgrees, assertDialogsCloseAndBlock, assertJourneyResumesElsewhere,
  assertLanguageSwitchKeepsValues, assertMultiValueControls, assertOptionListsClean, assertPrimaryActionVisible, assertRadioGroupsExclusive, assertReopensSafely,
  assertReorderWorks, assertRequiredErrorsTogether, assertSelectAllFollows, assertSurvivesBeingHidden
} from '../src/execution/widget-audits.js';

const checkboxRows = (n: number) => Array.from({ length: n }, (_, i) => `<tr><td><input type="checkbox" name="r${i}" aria-label="Row ${i}"></td><td>Row ${i}</td></tr>`).join('');
const selectAllScript = `<script>const h=document.querySelector('thead input');const rows=[...document.querySelectorAll('tbody input')];
h.onchange=()=>rows.forEach(r=>r.checked=h.checked);rows.forEach(r=>r.onchange=()=>{const n=rows.filter(x=>x.checked).length;h.checked=n===rows.length;h.indeterminate=n>0&&n<rows.length;});</script>`;
const dialog = (closeOnEsc: boolean, backdrop: boolean) => `<button aria-haspopup="dialog" id="open" onclick="d.hidden=false;${backdrop ? 'bd.hidden=false' : ''}">Edit order</button>
  <div id="bd" hidden style="position:fixed;inset:0;background:rgba(0,0,0,.3)"></div>
  <div id="d" role="dialog" aria-modal="true" hidden style="position:fixed;top:80px;left:200px;background:#fff;padding:10px;z-index:2">
    <p>Edit the order</p><button aria-label="Close" onclick="d.hidden=true;bd.hidden=true">×</button><button onclick="d.hidden=true;bd.hidden=true">Cancel</button></div>
  <script>document.addEventListener('keydown',e=>{if(e.key==='Escape'&&${closeOnEsc}){d.hidden=true;bd.hidden=true}})</script>`;
const pickerLeaky = `<label>Due <input id="due" name="due"></label><button aria-label="Choose date" onclick="cal.hidden=false">📅</button>
  <div id="cal" role="dialog" hidden><table role="grid"><tr><td><button onclick="due.value='2026-03-15';cal.hidden=true">15</button></td><td><button aria-disabled="true" onclick="due.value='2026-03-16';cal.hidden=true">16</button></td></tr></table></div>`;
const picker = (agrees: boolean) => `<label>Due <input id="due" name="due"></label><button aria-label="Choose date" onclick="cal.hidden=false">📅</button>
  <div id="cal" role="dialog" hidden><table role="grid"><tr>${[13, 14, 15, 16].map(d => `<td><button ${d === 16 ? 'disabled' : ''} onclick="due.value='2026-03-${agrees ? d : d - 1}';cal.hidden=true">${d}</button></td>`).join('')}</tr></table></div>`;
const savedOrders: Record<string, string> = {};

const PAGES: Record<string, string> = {
  '/radio-good': '<fieldset><label><input type="radio" name="size" value="s">Small</label><label><input type="radio" name="size" value="m">Medium</label></fieldset>',
  '/radio-bad': '<fieldset><label><input type="radio" name="size1" value="s">Small</label><label><input type="radio" name="size2" value="m">Medium</label></fieldset><div role="radiogroup" aria-label="Plan"><span role="radio" aria-checked="false" onclick="this.setAttribute(\'aria-checked\',\'true\')">A</span><span role="radio" aria-checked="false" onclick="this.setAttribute(\'aria-checked\',\'true\')">B</span></div>',
  // One group whose script puts the first answer back whenever another is chosen.
  '/radio-sticky': '<fieldset><label><input type="radio" name="size" value="s" id="s1">Small</label><label><input type="radio" name="size" value="m" onchange="s1.checked=true">Medium</label></fieldset>',
  '/radio-none': '<p>No radios</p>',
  '/all-good': `<table><thead><tr><th><input type="checkbox" aria-label="Select all"></th><th>Name</th></tr></thead><tbody>${checkboxRows(3)}</tbody></table>${selectAllScript}`,
  '/all-bad': `<table><thead><tr><th><input type="checkbox" aria-label="Select all"></th><th>Name</th></tr></thead><tbody>${checkboxRows(3)}</tbody></table><script>const h=document.querySelector('thead input');const rows=[...document.querySelectorAll('tbody input')];h.onchange=()=>rows.slice(0,2).forEach(r=>r.checked=h.checked);</script>`,
  '/all-sticky': `<table><thead><tr><th><input type="checkbox" aria-label="Select all"></th><th>Name</th></tr></thead><tbody>${checkboxRows(3)}</tbody></table><script>const h=document.querySelector('thead input');const rows=[...document.querySelectorAll('tbody input')];h.onchange=()=>{if(h.checked)rows.forEach(r=>r.checked=true)};rows.forEach(r=>r.onchange=()=>{const n=rows.filter(x=>x.checked).length;h.checked=n===rows.length;h.indeterminate=n>0&&n<rows.length;});</script>`,
  '/options-good': '<label>Country <select name="c"><option value=""></option><option>France</option><option>Spain</option></select></label>',
  '/options-bad': '<label>Country <select name="c"><option value="">Choose one</option><option>France</option><option>Spain</option><option>france</option><option value="x"></option></select></label>',
  '/multi-good': `<label>Tags <select multiple name="t"><option value="a">A</option><option value="b">B</option><option value="c">C</option></select></label>
    <label>City <input role="combobox" aria-controls="lb" id="city" oninput="lb.innerHTML=['Paris','Rome'].filter(c=>c.toLowerCase().includes(this.value.toLowerCase())).map(c=>'<li role=option>'+c+'</li>').join('')||'<li role=option>No results</li>'"></label><ul id="lb" role="listbox"></ul>`,
  '/multi-bad': `<label>Tags <select multiple name="t" onchange="const o=[...this.selectedOptions];o.slice(0,-1).forEach(x=>x.selected=false)"><option value="a">A</option><option value="b">B</option><option value="c">C</option></select></label><label>City <input role="combobox" aria-controls="lb" id="city" oninput="lb.innerHTML=['Paris','Rome'].map(c=>'<li role=option>'+c+'</li>').join('')"></label><ul id="lb" role="listbox"></ul>`,
  '/date-good': picker(true),
  '/date-bad': picker(false),
  '/date-leaky': pickerLeaky,
  '/drag-good': `<ul id="l">${['One', 'Two', 'Three'].map(t => `<li draggable="true">${t}</li>`).join('')}</ul><script>let src;l.addEventListener('dragstart',e=>src=e.target);l.addEventListener('dragover',e=>e.preventDefault());l.addEventListener('drop',e=>{e.preventDefault();e.target.after(src);});</script>`,
  '/drag-bad': `<ul>${['One', 'Two', 'Three'].map(t => `<li draggable="true">${t}</li>`).join('')}</ul>`,
  '/dialog-good': `<p>x</p>${dialog(true, true)}`,
  '/dialog-bad': `<p>x</p>${dialog(false, false)}`,
  '/above-good': '<form><label>Name <input name="n"></label><button type="submit">Save</button></form>',
  '/above-bad': '<div style="height:1400px">Intro</div><form><label>Name <input name="n"></label><button type="submit">Save</button></form>',
  '/required-good': `<form novalidate onsubmit="event.preventDefault();for(const i of this.querySelectorAll('[required]')){if(!i.value){i.setAttribute('aria-invalid','true');i.nextElementSibling.textContent='Required'}}">
    <label>Name <input name="name" required aria-describedby="e1"><span id="e1"></span></label><label>Email <input name="email" required aria-describedby="e2"><span id="e2"></span></label><button>Save</button></form>`,
  '/required-bad': `<form novalidate onsubmit="event.preventDefault();const i=this.querySelector('[required]');i.setAttribute('aria-invalid','true');i.nextElementSibling.textContent='Required'">
    <label>Name <input name="name" required aria-describedby="e1"><span id="e1"></span></label><label>Email <input name="email" required aria-describedby="e2"><span id="e2"></span></label><button>Save</button></form>`,
  '/required-native': '<form><label>Name <input name="name" required></label><label>Email <input name="email" required></label><button>Save</button></form>',
  '/correct-good': `<form novalidate onsubmit="if(!this.email.value.includes('@')){event.preventDefault();this.email.setAttribute('aria-invalid','true')}"><input name="name"><input name="email"><button>Save</button></form>`,
  '/correct-bad': `<form novalidate onsubmit="event.preventDefault();this.name.value='';this.email.setAttribute('aria-invalid','true')"><input name="name"><input name="email"><button>Save</button></form>`,
  '/lang-good': `<select name="lang" aria-label="Language" onchange="document.documentElement.lang=this.value"><option value="en">English</option><option value="fr">Français</option></select><form><input name="name"></form>`,
  '/lang-bad': `<select name="lang" aria-label="Language" onchange="document.documentElement.lang=this.value;document.forms[0].reset()"><option value="en">English</option><option value="fr">Français</option></select><form><input name="name"></form>`,
  '/hidden-good': '<form><input name="name"><input name="city"></form>',
  '/hidden-bad': `<form><input name="name"><input name="city"></form><script>document.addEventListener('visibilitychange',()=>{if(document.hidden)document.forms[0].reset()})</script>`,
  '/crumbs-good': '<nav aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li><a href="/orders">Orders</a></li><li aria-current="page">Order 7</li></ol></nav>',
  '/crumbs-bad': '<nav aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li><a href="/gone">Orders</a></li></ol></nav>',
  '/desktop-only': '<h1>Orders</h1><script>if(screen.width<500)document.body.innerHTML="<h2>Get our app</h2>"</script>',
  '/': '<h1>Home</h1><a href="/orders">Orders</a>',
  '/orders': '<h1>Orders</h1><p>Your orders</p><a href="/">Home</a>'
};

describe('widget and form checks for the audit\'s P2 and P3 items', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  const open = async (path: string) => { await pg.goto(`${base}${path}`, { waitUntil: 'load' }); return pg; };
  const outcome = (p: Promise<unknown>) => p.then(v => (typeof v === 'string' ? v : 'passed'), (e: Error) => e);
  const fails = async (p: Promise<unknown>, message: RegExp) => { const e = await outcome(p); expect(e).toBeInstanceOf(OracleError); expect((e as Error).message).toMatch(message); };
  const form = () => pg.locator('form').first();

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      // A form whose Cancel discards and one whose Cancel saves, both read back on reopening.
      if (url.pathname.startsWith('/cancel-')) {
        const keeps = url.pathname === '/cancel-bad';
        if (req.method === 'POST') {
          let body = ''; req.on('data', c => { body += c; }); req.on('end', () => {
            const note = new URLSearchParams(body).get('note') ?? '';
            if (keeps || new URLSearchParams(body).get('go') !== 'cancel') savedOrders[url.pathname] = note;
            res.writeHead(303, { location: '/orders' }); res.end();
          });
          return;
        }
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end(`<!doctype html><title>c</title><form method="post"><input name="note" value="${savedOrders[url.pathname] ?? ''}"><button name="go" value="save">Save</button><button name="go" value="cancel">Cancel</button></form>`);
      }
      const body = PAGES[url.pathname];
      if (!body) { res.writeHead(404); return res.end('gone'); }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>T</title></head><body style="margin:8px">${body}</body></html>`);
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

  test('a radio group holds one answer (FUN-011)', async () => {
    expect(await outcome(assertRadioGroupsExclusive(await open('/radio-good')))).toBe('1 radio group(s) each held one answer.');
    await fails(assertRadioGroupsExclusive(await open('/radio-bad')), /in the group "Plan", choosing the second option left 2 marked aria-checked/);
    expect(await outcome(assertRadioGroupsExclusive(await open('/radio-none')))).toBeInstanceOf(InconclusiveError);
    await fails(assertRadioGroupsExclusive(await open('/radio-sticky')), /^A radio group does not hold one answer: in the group "size" \(first option "Small"\), choosing the second option left 1 chosen\.$/);
  }, 30_000);

  test('select all follows the rows and shows a partial selection (FUN-012)', async () => {
    expect(await outcome(assertSelectAllFollows(await open('/all-good')))).toMatch(/ticked and cleared all 3 rows/);
    await fails(assertSelectAllFollows(await open('/all-bad')), /over 3 rows does not follow them: ticking it left 1 of 3 rows unticked; with one row then unticked, it still says every row is selected \(neither unticked nor shown as partly selected\)\.$/);
    await fails(assertSelectAllFollows(await open('/all-sticky')), /over 3 rows does not follow them: unticking it left 3 row\(s\) ticked\.$/);
    expect(await outcome(assertSelectAllFollows(await open('/radio-none')))).toBeInstanceOf(InconclusiveError);
  }, 30_000);

  test('a drop-down list offers each choice once and none blank (FUN-013)', async () => {
    expect(await outcome(assertOptionListsClean(await open('/options-good')))).toBe('1 drop-down list(s) offer each choice once.');
    await fails(assertOptionListsClean(await open('/options-bad')), /^A drop-down list offers repeated or empty choices: "Country" offers "France" 2 times; "Country" has 1 choice\(s\) with no text\.$/);
  }, 30_000);

  test('multi-selects take and drop values, and a combobox says when nothing matches (FUN-015)', async () => {
    expect(await outcome(assertMultiValueControls(await open('/multi-good')))).toMatch(/^2 multi-value control/);
    await fails(assertMultiValueControls(await open('/multi-bad')), /"Tags" kept 1 of the 2 values chosen; "City" still offers 2 suggestion\(s\) for "zqxjv"/);
    expect(await outcome(assertMultiValueControls(await open('/radio-none')))).toBeInstanceOf(InconclusiveError);
  }, 30_000);

  test('a picked date agrees with its field and a disabled day cannot be picked (FUN-016)', async () => {
    expect(await outcome(assertDatePickerAgrees(await open('/date-good')))).toBe('Picking the 15th filled "2026-03-15", and the disabled day 16 could not be picked.');
    await fails(assertDatePickerAgrees(await open('/date-bad')), /picking the 15th left the field holding "2026-03-14"/);
    await fails(assertDatePickerAgrees(await open('/date-leaky')), /^The calendar and its field disagree: pressing the disabled day 16 changed the field to "2026-03-16"\.$/);
  }, 30_000);

  test('dragging reorders a list, and is kept only where saving is allowed to be asked (FUN-017)', async () => {
    expect(await outcome(assertReorderWorks(await open('/drag-good'), false, 5000))).toMatch(/^Dragging moved "One": the order became Two, Three, One/);
    await fails(assertReorderWorks(await open('/drag-bad'), false, 5000), /left the list in the same order/);
    // The fixture keeps nothing, so a reload restores the order: with writes allowed that is the defect.
    await fails(assertReorderWorks(await open('/drag-good'), true, 5000), /after a reload it was back to One, Two, Three: the new order was not saved/);
  }, 30_000);

  test('a dialog closes by Escape, ×, and Cancel, and blocks the page behind (FUN-018)', async () => {
    expect(await outcome(assertDialogsCloseAndBlock(await open('/dialog-good')))).toMatch(/closed 3 way\(s\)/);
    await fails(assertDialogsCloseAndBlock(await open('/dialog-bad')), /^The dialog "Edit order" opens: while it is open, "Edit order" behind it can still be clicked; it does not close with Escape\.$/);
  }, 30_000);

  test('the main action is on the first screen at each size (USA-002)', async () => {
    const width = pg.viewportSize()?.width;
    expect(await outcome(assertPrimaryActionVisible(await open('/above-good'), undefined))).toBe('passed');
    await fails(assertPrimaryActionVisible(await open('/above-bad'), JSON.stringify({ viewports: [{ width: 390, height: 844, name: 'phone' }] })), /"Save" is not on the first screen: at 390x844 \(phone\) it starts \d+px below/);
    expect(pg.viewportSize()?.width).toBe(width);
  }, 30_000);

  test('an empty submission marks every required field at once (FUN-022)', async () => {
    expect(await outcome(assertRequiredErrorsTogether(await open('/required-good'), form(), 5000))).toBe('Submitted empty, all 2 required fields were marked at once.');
    await fails(assertRequiredErrorsTogether(await open('/required-bad'), form(), 5000), /marked 1 of its 2 required fields \(name\) and said nothing about email/);
    expect(await outcome(assertRequiredErrorsTogether(await open('/above-good'), form(), 5000))).toBeInstanceOf(InconclusiveError);
    const native = await outcome(assertRequiredErrorsTogether(await open('/required-native'), form(), 5000));
    expect(native).toBeInstanceOf(InconclusiveError);
    expect((native as Error).message).toMatch(/leaves validation to the browser/);
  }, 30_000);

  test('a refused value leaves the other fields as typed (FUN-027)', async () => {
    const spec = JSON.stringify({ field: 'email', invalid: 'not-an-email', fill: { name: 'Ada', email: 'ada@example.test' } });
    expect(await outcome(assertCorrectionKeepsValues(await open('/correct-good'), form(), spec, 5000))).toMatch(/every other field kept its value/);
    await fails(assertCorrectionKeepsValues(await open('/correct-bad'), form(), spec, 5000), /1 other field\(s\) lost what was typed: name \("Ada" became ""\)/);
  }, 30_000);

  test('Cancel throws away what was typed (FUN-026)', async () => {
    expect(await outcome(assertCancelDiscards(await open('/cancel-good'), form(), 5000))).toMatch(/^Cancel discarded what was typed/);
    await fails(assertCancelDiscards(await open('/cancel-bad'), form(), 5000), /typed into note and then cancelled is still there/);
    expect(await outcome(assertCancelDiscards(await open('/above-good'), form(), 5000))).toBeInstanceOf(InconclusiveError);
  }, 30_000);

  test('a form survives being hidden and shown, as on a phone (MOB-011)', async () => {
    expect(await outcome(assertSurvivesBeingHidden(await open('/hidden-good'), form()))).toMatch(/kept what was typed/);
    await fails(assertSurvivesBeingHidden(await open('/hidden-bad'), form()), /2 field\(s\) lost what was typed/);
  }, 30_000);

  test('reopened after the browser closes, a form is in a safe state (REC-009) and a journey continues elsewhere (E2E-005)', async () => {
    expect(await outcome(assertReopensSafely(await open('/hidden-good'), form(), 5000))).toBe('Reopened, the form opened empty and without error, which is a safe state.');
    await fails(assertReopensSafely(await open('/orders'), pg.locator('form'), 5000), /the form is not there/);
    expect(await outcome(assertJourneyResumesElsewhere(await open('/orders'), 5000))).toBe('Continued on a phone with the same session, the page showed 1 of its headings.');
    await fails(assertJourneyResumesElsewhere(await open('/desktop-only'), 5000), /it shows none of the headings it showed \("Orders"\)/);
  }, 30_000);

  test('switching language keeps what was typed (LOC-002)', async () => {
    expect(await outcome(assertLanguageSwitchKeepsValues(await open('/lang-good'), form(), 5000))).toBe('Switching the language from en to fr kept all 1 values.');
    await fails(assertLanguageSwitchKeepsValues(await open('/lang-bad'), form(), 5000), /from en to fr part-way through the form lost what was typed in 1 field\(s\): name \("qanxt kept 0" became ""\)/);
  }, 30_000);

  test('a breadcrumb leads to each level above (FUN-005)', async () => {
    expect(await outcome(assertBreadcrumbsLead(await open('/crumbs-good'), 5000))).toBe('Each of the 2 breadcrumb levels opens.');
    await fails(assertBreadcrumbsLead(await open('/crumbs-bad'), 5000), /"Orders" \(\/gone\) answers 404/);
    expect(await outcome(assertBreadcrumbsLead(await open('/orders'), 5000))).toBeInstanceOf(InconclusiveError);
  }, 30_000);
});
