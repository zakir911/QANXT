import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import { chromium, type Browser } from 'playwright';
import { backendFailureHandled } from '../src/execution/form-oracles.js';

/**
 * NEG-031: the form's own request is failed by the test, and the page must not say it saved.
 * Three real pages: one that trusts any answer (the defect), its twin that checks the status,
 * and a form that submits by a page load, which this cannot speak about.
 */
const pages: Record<string, string> = {
  '/trusting': `<form id="f"><input name="n" value="x"><button id="go" type="button">Save</button></form>
    <p id="msg" role="status"></p>
    <script>go.onclick = async () => { try { await fetch('/api/save', { method: 'POST', body: 'n=x' }); } catch {}
      document.getElementById('msg').textContent = 'Saved successfully'; };</script>`,
  '/careful': `<form id="f"><input name="n" value="x"><button id="go" type="button">Save</button></form>
    <p id="msg" role="alert"></p>
    <script>go.onclick = async () => { let ok = false; try { ok = (await fetch('/api/save', { method: 'POST', body: 'n=x' })).ok; } catch {}
      if (ok) { document.getElementById('msg').textContent = 'Saved successfully'; }
      else { const m = document.getElementById('msg'); m.className = 'error'; m.textContent = 'Could not save, please try again'; } };</script>`,
  '/vanishing': `<form id="f"><input name="n" value="x"><button id="go" type="button">Save</button></form>
    <script>go.onclick = async () => { try { await fetch('/api/save', { method: 'POST', body: 'n=x' }); } catch {} f.style.display = 'none'; };</script>`,
  // Checks the status, and treats a dropped connection as saved: the two failures are different.
  '/optimistic': `<form id="f"><input name="n" value="x"><button id="go" type="button">Save</button></form>
    <p id="msg" role="status"></p>
    <script>go.onclick = async () => { const m = document.getElementById('msg');
      try { const r = await fetch('/api/save', { method: 'POST', body: 'n=x' });
            if (r.ok) m.textContent = 'Saved successfully'; else { m.setAttribute('role', 'alert'); m.className = 'error'; m.textContent = 'Could not save'; } }
      catch { m.textContent = 'Saved successfully'; } };</script>`,
  '/classic': `<form id="f" method="post" action="/classic"><input name="n" value="x"><button id="go">Save</button></form>`
};

let server: Server; let browser: Browser; let base = '';
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/api/save') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":true}'); }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><html><body>${pages[req.url ?? ''] ?? '<p>Saved successfully</p>'}</body></html>`);
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.launch();
}, 30_000);
afterAll(async () => { await browser?.close(); server?.close(); });

async function ask(path: string, mode: 'server-error' | 'network') {
  const page = await browser.newPage();
  try {
    await page.goto(base + path);
    return await backendFailureHandled(page, page.locator('#f'), page.locator('#go'), mode, 5000);
  } finally { await page.close(); }
}

describe('a failed save must not be reported as done', () => {
  test('a page that says "saved" whatever the server answered is reported, for a 500 and for a dropped connection', async () => {
    expect((await ask('/trusting', 'server-error')).failure).toMatch(/the server answered 500, the page still said "Saved successfully"/);
    expect((await ask('/trusting', 'network')).failure).toMatch(/the connection dropped/);
  });

  test('the twin that checks the answer and shows an error passes', async () => {
    expect(await ask('/careful', 'server-error')).toEqual({});
    expect(await ask('/careful', 'network')).toEqual({});
  });

  test('a dropped connection and a server error are faked separately', async () => {
    expect(await ask('/optimistic', 'server-error')).toEqual({});
    expect((await ask('/optimistic', 'network')).failure).toMatch(/the connection dropped, the page still said/);
  });

  test('a form that disappears with no error is reported', async () => {
    expect((await ask('/vanishing', 'server-error')).failure).toMatch(/form went away and no error was shown/);
  });

  test('a form that submits by a page load is not asked', async () => {
    expect((await ask('/classic', 'server-error')).notAsked).toMatch(/submits by a page load/);
  });
});
