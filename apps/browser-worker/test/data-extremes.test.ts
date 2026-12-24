import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser } from 'playwright';
import { assertLayoutWithDataExtremes, rewrite } from '../src/execution/data-extremes-oracle.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';

/** UIV-030: the layout with no data and with very long data, against the same page normally. */
describe('rewriting an answer', () => {
  test('empty blanks every string and empties every list', () => {
    expect(rewrite({ title: 'Orders', items: [{ n: 'A' }], count: 3 }, 'empty')).toEqual({ title: '', items: [], count: 3 });
  });
  test('long stretches strings of three or more and makes lists five times longer', () => {
    const out = rewrite({ items: [{ name: 'Ann', code: 'ab' }] }, 'long') as { items: Array<{ name: string; code: string }> };
    expect(out.items).toHaveLength(5);
    expect(out.items[0]!.name.length).toBeGreaterThan(80);
    expect(out.items[0]!.code).toBe('ab');
  });
  test('a long list stops growing at 200 rows', () => {
    expect((rewrite(Array.from({ length: 150 }, (_, i) => i), 'long') as unknown[]).length).toBe(200);
    expect((rewrite(Array.from({ length: 300 }, (_, i) => i), 'long') as unknown[]).length).toBe(300);
  });
});

const ORDERS = { title: 'Orders', items: [{ name: 'Ann Lee', status: 'Paid' }, { name: 'Bo Chan', status: 'Due' }] };
const RENDER = (style: string, empty: string) => `<!doctype html><html><head><style>body{margin:0;font:16px sans-serif;width:100%}h1{overflow-wrap:anywhere}${style}</style></head><body>
<h1 id="t"></h1><main id="list"></main>
<script>fetch('/api/orders').then(r => r.json()).then(d => {
  document.getElementById('t').textContent = d.title || 'Orders';
  document.getElementById('list').innerHTML = d.items.length
    ? d.items.map(i => '<div class="row"><button class="who">' + i.name + '</button><span class="st">' + i.status + '</span></div>').join('')
    : '${empty}';
});</script></body></html>`;

const PAGES: Record<string, string> = {
  sturdy: RENDER('.row{display:flex;gap:8px}.who{max-width:60vw;overflow-wrap:anywhere;white-space:normal}.st{overflow-wrap:anywhere}', '<p>No orders yet.</p>'),
  'clips-long': RENDER('.row{display:flex;gap:8px}.who{width:120px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}', '<p>No orders yet.</p>'),
  'scrolls-long': RENDER('.row{display:flex;gap:8px}.who{white-space:nowrap}', '<p>No orders yet.</p>'),
  'clips-empty': RENDER('.row{display:flex}.who{white-space:normal}', '<button style="width:90px;white-space:nowrap;overflow:hidden">There are no orders yet, create one</button>'),
  'server-rendered': `<!doctype html><h1>Orders</h1><button>Ann Lee</button>`,
  'already-broken': RENDER('.row{display:flex;gap:8px}.who{max-width:60vw;overflow-wrap:anywhere}nav button{width:40px;white-space:nowrap;overflow:hidden}.wide{width:1400px;height:4px}', '<p>No orders yet.</p>').replace('<h1 id="t">', '<nav><button>Account settings</button></nav><div class="wide"></div><h1 id="t">'),
  'frame-only': `<!doctype html><h1>Orders</h1><iframe src="/api/orders"></iframe>`,
  'number-feed': `<!doctype html><h1>Orders</h1><p id="p"></p><script>fetch('/api/count').then(r=>r.text()).then(t=>document.getElementById('p').textContent=t)</script>`,
  'other-origin': `<!doctype html><h1>Orders</h1><main id="list"></main><script>fetch(OTHER + '/api/orders').then(r=>r.json()).then(d=>{document.getElementById('list').innerHTML=d.items.map(i=>'<button style="width:60px;white-space:nowrap;overflow:hidden">'+i.name+'</button>').join('')})</script>`,
  'text-feed': `<!doctype html><h1>Orders</h1><p id="p"></p><script>fetch('/api/text').then(r=>r.text()).then(t=>document.getElementById('p').textContent=t)</script>`
};

let server: Server;
let otherServer: Server;
let other = '';
let base = '';
let browser: Browser;
beforeAll(async () => {
  otherServer = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    res.end(JSON.stringify(ORDERS));
  });
  await new Promise<void>(r => otherServer.listen(0, '127.0.0.1', r));
  other = `http://localhost:${(otherServer.address() as AddressInfo).port}`;
  server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]!;
    if (path === '/api/orders') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(ORDERS)); return; }
    if (path === '/api/count') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('42'); return; }
    if (path === '/api/text') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('Ann Lee'); return; }
    const page = PAGES[path.slice(1)]?.replace('OTHER + ', `'${other}' + `);
    if (!page) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(page);
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
}, 60_000);
afterAll(async () => { await browser?.close(); await new Promise(r => server?.close(r)); await new Promise(r => otherServer?.close(r)); });

async function check(name: string) {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  await page.goto(`${base}/${name}`);
  try { return { ok: await assertLayoutWithDataExtremes(page, 10_000), error: null as Error | null, url: page.url(), text: await page.locator('main').textContent().catch(() => '') }; }
  catch (e) { return { ok: null, error: e as Error, url: page.url(), text: await page.locator('main').textContent().catch(() => '') }; }
  finally { await page.close(); }
}

describe('the layout in each data state', () => {
  test('a page that wraps long values and says when it is empty passes', async () => {
    const r = await check('sturdy');
    expect(r.error).toBeNull();
    expect(r.ok).toMatch(/holds with no data and with very long data \(empty and long judged\)/);
  }, 60_000);

  test('a name cut off in a fixed-width button with long data fails', async () => {
    const r = await check('clips-long');
    expect(r.error).toBeInstanceOf(OracleError);
    expect(r.error!.message).toMatch(/With very long data \(long values, five times the rows\), .*cut off: button "Ann Lee"/);
    expect(r.error!.message).not.toMatch(/With no data/);
  }, 60_000);

  test('a row that pushes the page sideways with long data fails', async () => {
    const r = await check('scrolls-long');
    expect(r.error).toBeInstanceOf(OracleError);
    expect(r.error!.message).toMatch(/With very long data .*the page scrolls sideways by \d+px/);
  }, 60_000);

  test('an empty-state message cut off fails, named as the empty state', async () => {
    const r = await check('clips-empty');
    expect(r.error).toBeInstanceOf(OracleError);
    expect(r.error!.message).toMatch(/^With no data \(every list emptied\), a control or heading is cut off: button "There are no orders yet/);
  }, 60_000);

  test('the page is left with its real data afterwards', async () => {
    const r = await check('clips-long');
    expect(r.url).toBe(`${base}/clips-long`);
    expect(r.text).toContain('Ann Lee');
    expect(r.text).not.toContain('Wwwww');
  }, 60_000);

  test('what was already cut off or scrolling sideways with normal data is not blamed on the data', async () => {
    const r = await check('already-broken');
    expect(r.error).toBeNull();
    expect(r.ok).toMatch(/holds/);
  }, 60_000);

  test.each(['server-rendered', 'text-feed', 'number-feed', 'frame-only', 'other-origin'])('%s fetched no JSON of its own and reaches no verdict', async name => {
    expect((await check(name)).error).toBeInstanceOf(InconclusiveError);
  }, 60_000);
});
