import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type Page } from 'playwright';
import { watchSettling } from '../src/browser/settle.js';

/**
 * TSC-015: after an action, the page is given at least the old delay and then as long as it is
 * still working — a request it started, or a document still changing — never past the ceiling.
 */
describe('waiting for the page to settle', () => {
  let server: Server;
  let browser: Browser;
  let base: string;

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/slow') { setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); }, 900); return; }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!doctype html><html><body><button id="fetch">Load</button><button id="grow">Grow</button><button id="forever">Forever</button><button id="debounce">Later</button><button id="ticks">Ticks</button><div id="out"></div>
        <script>
          const out = document.getElementById('out');
          document.getElementById('fetch').onclick = async () => { await fetch('/slow'); out.textContent = 'answer arrived'; };
          document.getElementById('grow').onclick = () => { let n = 0; const t = setInterval(() => { out.append('x'); if (++n === 12) clearInterval(t); }, 50); };
          document.getElementById('forever').onclick = () => setInterval(() => out.append('y'), 40);
          document.getElementById('ticks').onclick = () => { let n = 0; out.append('t'); const t = setInterval(() => { out.append('t'); if (++n === 10) clearInterval(t); }, 120); };
          document.getElementById('debounce').onclick = () => setTimeout(() => { out.textContent = 'debounced'; }, 250);
        </script></body></html>`);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await chromium.launch();
  }, 60_000);
  afterAll(async () => { await browser?.close(); await new Promise<void>(r => server?.close(() => r())); });

  const open = async (): Promise<Page> => { const page = await browser.newPage(); await page.goto(base); return page; };

  test('a page with nothing to do is done at the minimum', async () => {
    const page = await open();
    const settling = await watchSettling(page);
    const result = await settling.wait({ atLeastMs: 200 });
    expect(result.quiet).toBe(true);
    expect(result.waitedMs).toBeLessThan(700);
    await page.close();
  });

  test('a request the action sent is waited for, where the old 400ms read the screen too early', async () => {
    const page = await open();
    const settling = await watchSettling(page);
    await page.click('#fetch');
    const result = await settling.wait({ atLeastMs: 400 });
    expect(result.quiet).toBe(true);
    expect(await page.textContent('#out')).toBe('answer arrived');
    expect(result.waitedMs).toBeGreaterThanOrEqual(850);
    await page.close();
  });

  test('a document still changing is waited for until it stops', async () => {
    const page = await open();
    const settling = await watchSettling(page);
    await page.click('#grow');
    const result = await settling.wait({ atLeastMs: 100 });
    expect(result.quiet).toBe(true);
    expect((await page.textContent('#out'))!.length).toBe(12);
    await page.close();
  });

  test('a reaction that comes after the minimum but within it is still caught', async () => {
    const page = await open();
    const settling = await watchSettling(page);
    await page.click('#debounce');
    await settling.wait({ atLeastMs: 300 });
    expect(await page.textContent('#out')).toBe('debounced');
    await page.close();
  });

  /** The focus sweep presses Tab dozens of times: a page that changed before the watch began,
   * and nothing since, must not be held for a quiet window after every press. */
  test('a page that changed just before the watch and not since is done at the minimum', async () => {
    const page = await open();
    await page.evaluate(() => { document.getElementById('out')!.textContent = 'just now'; });
    const settling = await watchSettling(page);
    const result = await settling.wait({ atLeastMs: 40, quietMs: 400 });
    expect(result.quiet).toBe(true);
    expect(result.waitedMs).toBeLessThan(300);
    await page.close();
  });

  /** A quick check's quiet window is its own minimum: a 40ms check counts 40ms without change as
   * settled, rather than holding each of its dozens of presses for 150ms of silence. */
  test('the quiet window of a quick check is no longer than its minimum', async () => {
    const page = await open();
    const settling = await watchSettling(page);
    // Changes every 120ms for 1.2s: a 100ms check is settled in the first gap; a 150ms window
    // would wait out all ten.
    await page.click('#ticks');
    const result = await settling.wait({ atLeastMs: 100 });
    expect(result.quiet).toBe(true);
    expect(result.waitedMs).toBeLessThan(700);
    await page.close();
  });

  test('a page that never stops changing is left at the ceiling, and says so', async () => {
    const page = await open();
    const settling = await watchSettling(page);
    await page.click('#forever');
    const result = await settling.wait({ atLeastMs: 100, atMostMs: 900 });
    expect(result.quiet).toBe(false);
    expect(result.waitedMs).toBeGreaterThanOrEqual(900);
    expect(result.waitedMs).toBeLessThan(1500);
    await page.close();
  });
});
