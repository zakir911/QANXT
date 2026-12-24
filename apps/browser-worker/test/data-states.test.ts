import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import { chromium, type Browser } from 'playwright';
import { assertDataStatesDesigned } from '../src/execution/data-states-oracle.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';

/** UIV-020: a list page that loads its rows from /api/items, in each way it can handle failure. */
// Every page carries a footer with an error-like word and a sidebar with an empty-like line: words
// that were there before the request failed say nothing about how the failure was handled.
const page = (mode: string) => `<!doctype html><meta charset="utf-8"><body><h1>Orders</h1><aside>No messages</aside><footer>Report a problem</footer><div id="area">${
  mode === 'empty-while-loading' ? '<p>No orders yet</p>' : '<div class="spinner" style="width:20px;height:20px">…</div>'}</div>
<script>
const area = document.getElementById('area');
const control = new AbortController();
${mode === 'gives-up' ? "setTimeout(() => control.abort(), 2000);" : ''}
fetch('/api/items', { signal: control.signal }).then(r => { if (!r.ok) throw new Error('bad'); return r.json(); }).then(d => {
  area.innerHTML = '<ul>' + d.items.map(i => '<li>' + i + '</li>').join('') + '</ul><p>Total: ' + d.total + '</p>';
}).catch(() => {
  ${{
    good: "area.innerHTML = '<p role=\"alert\">We couldn\\'t load your orders. Try again.</p>';",
    'empty-while-loading': "area.innerHTML = '<p role=\"alert\">Could not load orders.</p>';",
    'spinner-forever': '',
    'slow-error': "setTimeout(() => { area.innerHTML = '<p role=\"alert\">Orders are unavailable right now.</p>'; }, 2500);",
    'gives-up': "area.innerHTML = '';",
    'empty-on-error': "area.innerHTML = '<p>No orders yet</p>';",
    'blank-on-error': "area.innerHTML = '';",
    'undefined-on-error': "area.innerHTML = '<ul></ul><p>Total: £' + undefined + '</p>';"
  }[mode] ?? ''}
});
</script></body>`;

let server: Server; let base = ''; let browser: Browser;
beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    if (u.pathname === '/api/items') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ items: ['Order A-1001', 'Order A-1002', 'Order A-1003', 'Order A-1004'], total: 4 })); return; }
    if (u.pathname === '/third-party-only') {
      const other = base.replace('127.0.0.1', 'localhost');
      res.writeHead(200, { 'content-type': 'text/html' }).end(`<h1>Orders</h1><ul><li>Order A-1001</li></ul><script>fetch("${other}/api/ping").catch(() => {})</script>`); return;
    }
    if (u.pathname === '/server') { res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>Orders</h1><ul><li>Order A-1001</li></ul>'); return; }
    if (u.pathname === '/unaffected') {
      res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>Orders</h1><ul><li>Order A-1001</li></ul><script>fetch("/api/ping").catch(() => {})</script>'); return;
    }
    res.writeHead(200, { 'content-type': 'text/html' }).end(page(u.pathname.slice(1)));
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.launch();
}, 60_000);
afterAll(async () => { await browser?.close(); server?.close(); });

async function check(mode: string) {
  const p = await browser.newPage();
  await p.goto(`${base}/${mode}`);
  try { return { ok: await assertDataStatesDesigned(p, 15_000), error: null as Error | null }; }
  catch (e) { return { ok: null, error: e as Error }; }
  finally { await p.close(); }
}

describe('a data area when its requests fail or are slow', () => {
  test('an area that says it could not load, and shows its rows once they arrive, passes', async () => {
    expect((await check('good')).ok).toMatch(/With its 1 data request failing, the page said so/);
  }, 60_000);

  test('a spinner left showing when the request failed fails', async () => {
    const r = await check('spinner-forever');
    expect(r.error).toBeInstanceOf(OracleError);
    expect(r.error!.message).toMatch(/When its data requests failed, its loading indicator never ended \(div\.spinner\)/);
  }, 60_000);

  test('saying there is nothing when the request failed fails', async () => {
    expect((await check('empty-on-error')).error!.message).toMatch(/it said "No orders yet", telling the user there is nothing when it could not ask/);
  }, 60_000);

  test('an area that goes blank without a word fails', async () => {
    expect((await check('blank-on-error')).error!.message).toMatch(/lines? of its content went away \(such as "Order A-1001"\) and nothing said why/);
  }, 60_000);

  test('a broken value printed where the data should be fails', async () => {
    expect((await check('undefined-on-error')).error!.message).toMatch(/it printed .*£undefined/);
  }, 60_000);

  test('saying there is nothing while the answer is still coming fails, though the failure itself is handled', async () => {
    const r = await check('empty-while-loading');
    expect(r.error).toBeInstanceOf(OracleError);
    expect(r.error!.message).toMatch(/^While its data was still on its way, it said "No orders yet"/);
  }, 60_000);

  test('an error shown once the spinner has had a moment passes', async () => {
    expect((await check('slow-error')).ok).toBeTruthy();
  }, 60_000);

  test('a page that gives up on a slow answer and never shows the content fails', async () => {
    expect((await check('gives-up')).error!.message).toMatch(/When its data took 3 seconds, the content never appeared \(such as "Order A-1001"\)/);
  }, 60_000);

  test('a request to another site is not the page\'s own data: no verdict', async () => {
    expect((await check('third-party-only')).error).toBeInstanceOf(InconclusiveError);
  }, 60_000);

  test('a page rendered on the server has no data request to fail: no verdict', async () => {
    expect((await check('server')).error).toBeInstanceOf(InconclusiveError);
  }, 60_000);

  test('a page that does not depend on the request it makes passes', async () => {
    expect((await check('unaffected')).ok).toBeTruthy();
  }, 60_000);
});
