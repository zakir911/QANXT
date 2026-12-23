import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertConcurrentEdit, assertGesture, CONFLICT_WORDS } from '../src/execution/owner-behaviour-oracle.js';

/**
 * FUN-007 and MOB-006 once the owner has said what should happen: the same record saved from two
 * tabs, and a swipe or pinch, each against a server that does it right and twins that do not.
 */
type Mode = 'checked' | 'status-only' | 'words-only' | 'overwrites' | 'swallows' | 'noop';
const records = new Map<Mode, { name: string; version: number }>();
const reset = () => (['checked', 'status-only', 'words-only', 'overwrites', 'swallows', 'noop'] as Mode[]).forEach(m => records.set(m, { name: 'Ada Lovelace', version: 1 }));

const CAROUSEL = (listen: 'touch' | 'mouse', start = 0) => `<!doctype html><meta name=viewport content="width=device-width">
<style>#v{width:300px;height:120px;overflow:hidden;position:relative;margin:40px}#t{display:flex;width:600px;transition:none;transform:translateX(${-start}px)}.s{width:300px;height:120px;flex:none}</style>
<div id=v><div id=t><div class=s>Photo 1</div><div class=s>Photo 2</div></div></div>
<script>let x0=null,off=${-start};const t=document.getElementById('t');
${listen === 'touch'
    ? `v.addEventListener('touchstart',e=>{x0=e.touches[0].clientX});v.addEventListener('touchend',e=>{const dx=e.changedTouches[0].clientX-x0;if(dx<-40)off=-300;if(dx>40)off=0;t.style.transform='translateX('+off+'px)'});`
    : `v.addEventListener('mousedown',e=>{x0=e.clientX});v.addEventListener('mouseup',e=>{const dx=e.clientX-x0;if(dx<-40)off=-300;t.style.transform='translateX('+off+'px)'});`}
</script>`;

// touch-action:none is how a page keeps the browser from zooming over an element it handles itself.
const PINCH = (handled: boolean, browserMayZoom = false) => `<!doctype html><meta name=viewport content="width=device-width">
<nav><a href="#">Map</a></nav><h1>Map</h1>
<div id=m style="width:200px;height:200px;margin:60px;background:#ccc;transform-origin:center;${browserMayZoom ? '' : 'touch-action:none'}">Map</div>
<script>${handled ? `let d0=null,s=1;const m=document.getElementById('m');const dist=e=>Math.hypot(e.touches[0].clientX-e.touches[1].clientX,e.touches[0].clientY-e.touches[1].clientY);
m.addEventListener('touchstart',e=>{if(e.touches.length===2)d0=dist(e)});m.addEventListener('touchmove',e=>{if(e.touches.length===2&&d0){m.style.transform='scale('+(s*dist(e)/d0)+')'}});` : ''}</script>`;

function site(): Server {
  return createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const html = (status: number, body: string) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(body); };
    const edit = /^\/edit-(checked|status-only|words-only|overwrites|swallows|noop)$/.exec(url.pathname);
    if (edit) {
      const mode = edit[1] as Mode;
      const record = records.get(mode)!;
      if (req.method === 'GET')
        return html(200, `<!doctype html><h1>Customer</h1><form method=post><input type=hidden name=version value="${record.version}">`
          + `<label for=n>Name</label><input id=n name=name value="${record.name}"><button type=submit>Save</button></form>`
          // Conflict words that were on the page before the save are not the application answering it.
          + (mode === 'swallows' ? '<footer>Tip: a record edited in another tab shows a warning here.</footer>' : ''));
      let body = ''; req.on('data', c => body += c); req.on('end', () => {
        const form = new URLSearchParams(body);
        const stale = Number(form.get('version')) !== record.version;
        if (mode === 'noop') { res.writeHead(303, { location: url.pathname }); return res.end(); }
        if (stale && mode === 'checked')
          return html(409, '<!doctype html><h1>Customer</h1><p>This record was changed by someone else since you opened it. Reload and try again.</p>');
        if (stale && mode === 'status-only') return html(409, '<!doctype html><h1>Customer</h1><p>Not saved.</p>');
        if (stale && mode === 'words-only') return html(200, '<!doctype html><h1>Customer</h1><p>Someone saved this customer elsewhere. Reload and try again.</p>');
        if (stale && mode === 'swallows') { res.writeHead(303, { location: url.pathname }); return res.end(); }
        record.name = form.get('name') ?? ''; record.version++;
        res.writeHead(303, { location: url.pathname }); res.end();
      });
      return;
    }
    if (url.pathname === '/carousel') return html(200, CAROUSEL('touch'));
    if (url.pathname === '/carousel-mouse-only') return html(200, CAROUSEL('mouse'));
    if (url.pathname === '/carousel-already') return html(200, CAROUSEL('touch', 300));
    if (url.pathname === '/pinch') return html(200, PINCH(true));
    if (url.pathname === '/pinch-none') return html(200, PINCH(false));
    if (url.pathname === '/pinch-page-only') return html(200, PINCH(false, true));
    res.writeHead(404); res.end();
  });
}

describe('owner-stated concurrency and gestures, in a browser', () => {
  let server: Server; let base: string; let pool: BrowserPool; let context: BrowserContext; let page: Page;
  const logger = new Logger('error', {}, () => {});
  const concurrent = async (mode: Mode, expect: string) => {
    await page.goto(`${base}/edit-${mode}`);
    return assertConcurrentEdit(page, JSON.stringify({ path: `/edit-${mode}`, field: 'Name', expect }), 5000).then(() => 'passed', (e: Error) => e);
  };
  const gesture = async (route: string, descriptor: object) => {
    await page.goto(base + route);
    return assertGesture(page, JSON.stringify(descriptor), 5000).then(() => 'passed', (e: Error) => e);
  };

  beforeAll(async () => {
    server = site();
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, logger);
  }, 60_000);
  beforeEach(async () => {
    reset();
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 });
    page = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('a stale save refused with a conflict passes "refused" and keeps the first value', async () => {
    expect(await concurrent('checked', 'refused')).toBe('passed');
    expect(records.get('checked')!.name).toMatch(/^QA NXT first /);
  });

  test('a conflict said only by its status, or only in words, is still a refusal', async () => {
    expect(await concurrent('status-only', 'refused')).toBe('passed');
    expect(await concurrent('words-only', 'refused')).toBe('passed');
  });

  test('a stale save that silently replaces the first fails "refused", naming the lost value', async () => {
    const result = await concurrent('overwrites', 'refused');
    expect(result).toBeInstanceOf(OracleError);
    expect((result as Error).message).toMatch(/replaced it without a word: "Name" now reads "QA NXT second \w+", and "QA NXT first \w+" is lost/);
  });

  test('a stale save dropped without telling anyone fails "refused" too', async () => {
    const result = await concurrent('swallows', 'refused');
    expect(result).toBeInstanceOf(OracleError);
    expect((result as Error).message).toMatch(/dropped without telling the person who made it/);
  });

  test('"last-wins" passes where the second save is kept and fails where it is refused', async () => {
    expect(await concurrent('overwrites', 'last-wins')).toBe('passed');
    reset();
    const refused = await concurrent('checked', 'last-wins');
    expect(refused).toBeInstanceOf(OracleError);
    expect((refused as Error).message).toMatch(/still reads the first value .* and the second save answered HTTP 409/);
  });

  test('a field that never saves decides nothing', async () => {
    const result = await concurrent('noop', 'refused');
    expect(result).toBeInstanceOf(InconclusiveError);
    expect((result as Error).message).toMatch(/neither value sent/);
  });

  test('a swipe that moves the carousel brings the next slide into view', async () => {
    expect(await gesture('/carousel', { gesture: 'swipe', direction: 'left', target: 'Photo 1', shows: 'Photo 2' })).toBe('passed');
  });

  test('a carousel that answers only the mouse fails the swipe', async () => {
    const result = await gesture('/carousel-mouse-only', { gesture: 'swipe', direction: 'left', target: 'Photo 1', shows: 'Photo 2' });
    expect(result).toBeInstanceOf(OracleError);
    expect((result as Error).message).toBe('Swiping left on "Photo 1" did not bring "Photo 2" into view.');
  });

  test('a slide already in view before the swipe proves nothing', async () => {
    expect(await gesture('/carousel-already', { gesture: 'swipe', direction: 'left', target: 'Photo 2', shows: 'Photo 2' })).toBeInstanceOf(InconclusiveError);
  });

  test('a pinch the page handles enlarges the target; one it ignores fails and says by how much', async () => {
    expect(await gesture('/pinch', { gesture: 'pinch', direction: 'out', target: 'Map' })).toBe('passed');
    const ignored = await gesture('/pinch-none', { gesture: 'pinch', direction: 'out', target: 'Map' });
    expect(ignored).toBeInstanceOf(OracleError);
    expect((ignored as Error).message).toMatch(/did not enlarge it: its width went 200px to 200px/);
  });

  test('the browser zooming the whole page is not the application zooming the target', async () => {
    const result = await gesture('/pinch-page-only', { gesture: 'pinch', direction: 'out', target: 'Map' });
    expect(result).toBeInstanceOf(InconclusiveError);
    expect((result as Error).message).toMatch(/zoomed the whole page .* which the browser does by itself/);
  });
});

describe('reading a conflict', () => {
  test('the words applications use for a stale save, and not ordinary words', () => {
    for (const said of ['This record was changed by someone else.', 'Conflict: reload and try again', 'Your copy is out of date', 'modified since you opened it'])
      expect(CONFLICT_WORDS.test(said), said).toBe(true);
    for (const said of ['Changes saved.', 'Customer updated', 'Last edited by Ada'])
      expect(CONFLICT_WORDS.test(said), said).toBe(false);
  });
});
