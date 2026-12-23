import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import { chromium, type Browser } from 'playwright';
import { assertUsableOnSlowNetwork, slowProblems } from '../src/execution/slow-network-oracle.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';

/** MOB-009: a page that waits for its data, and one whose own timer gives up on a slow link. */
const rows = Array.from({ length: 12 }, (_, i) => `Account ${i + 1}: balance £${(i + 1) * 100}.00`).join('\n');
const page = (timeoutMs: number | null) => `<main><h1>Accounts</h1><pre id="list">Loading…</pre></main><script>
  const c = new AbortController(); ${timeoutMs === null ? '' : `setTimeout(() => c.abort(), ${timeoutMs});`}
  fetch('/data', { signal: c.signal }).then(r => r.text()).then(t => { document.getElementById('list').textContent = t; })
    ${timeoutMs === null ? '' : `.catch(() => { document.getElementById('list').textContent = 'Error'; throw new Error('accounts request timed out'); })`};</script>`;
const PAGES: Record<string, string> = {
  '/waits': page(null),
  '/gives-up': page(1500),
  '/never': '<main><h1>x</h1></main>'
};
let server: Server; let base = ''; let browser: Browser;
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/data') { res.writeHead(200, { 'content-type': 'text/plain' }).end(rows); return; }
    if (req.url === '/hangs') return;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><body>${PAGES[req.url ?? ''] ?? ''}</body>`);
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.launch();
}, 60_000);
afterAll(async () => { await browser?.close(); server?.close(true as never); });

async function check(path: string, limit = 30_000) {
  const p = await browser.newPage();
  await p.goto(base + (path === '/hangs' ? '/waits' : path));
  if (path === '/hangs') await p.evaluate(u => history.replaceState(null, '', u), '/hangs');
  try { return { ok: await assertUsableOnSlowNetwork(p, limit) }; } catch (e) { return { error: e as Error }; } finally { await p.close(); }
}

describe('a page on a slow mobile connection', () => {
  test('a page that waits for its data passes, with both load times recorded', async () => {
    expect((await check('/waits')).ok).toMatch(/^Loaded in \d+ ms normally and \d+ ms on Slow 3G\.$/);
  }, 90_000);

  test('a page whose own timer gives up on the slow link fails', async () => {
    const r = await check('/gives-up');
    expect(r.error).toBeInstanceOf(OracleError);
    expect(r.error!.message).toMatch(/raises a script error the normal connection does not: "accounts request timed out"/);
    expect(r.error!.message).toMatch(/shows \d+ characters of text against \d+ on the normal connection/);
  }, 90_000);

  test('a page that does not load normally either reaches no verdict', async () => {
    expect((await check('/hangs', 3000)).error).toBeInstanceOf(InconclusiveError);
  }, 90_000);

  test('a page still loading at the limit is said to be', () => {
    expect(slowProblems({ loadMs: 100, errors: [], text: '' }, { loadMs: null, errors: [], text: '' }, 45_000))
      .toEqual(['it had not finished loading after 45 s']);
    expect(slowProblems({ loadMs: 100, errors: ['a'], text: 'x'.repeat(50) }, { loadMs: 9000, errors: ['a'], text: '' }, 45_000)).toEqual([]);
  });
});
