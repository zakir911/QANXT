import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import { chromium, type Browser } from 'playwright';
import { assertCreatedRecordDeletes, setUndoWindow } from '../src/execution/delete-oracle.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecutionJob } from '@qa-nxt/shared-types';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { TestExecutor } from '../src/execution/executor.js';
import { Logger } from '../src/util/logger.js';

/**
 * FUN-033 against a records application whose delete can be honest three ways (a browser
 * confirmation, a dialog, a confirmation page) or wrong five ways.
 */
let mode = 'native';
let pendingDelete: NodeJS.Timeout | undefined;
const records = new Map<string, { marker: string; deleted: boolean }>();
let server: Server; let base = ''; let browser: Browser;
const html = (body: string) => `<!doctype html><html><body>${body}</body></html>`;
const remove = (id: string) => `fetch('/records/${id}/delete', { method: 'POST' }).then(() => location.href = '${mode.startsWith('undo') ? `/records?undo=${id}` : '/records'}')`;

function recordPage(id: string, r: { marker: string }): string {
  const head = `<h1>Record ${r.marker}</h1><a href="/records">All records</a>`;
  switch (mode) {
    case 'native': case 'echo-search': case 'gone-names-it': case 'still-listed': case 'search-finds': case 'soft-delete':
      return html(`${head}<button onclick="if (confirm('Delete this record?')) ${remove(id)}">Delete</button>`);
    case 'cancel-deletes':
      return html(`${head}<button onclick="confirm('Delete?'); ${remove(id)}">Delete</button>`);
    case 'no-confirm':
      return html(`${head}<button onclick="${remove(id)}">Delete</button>`);
    case 'modal':
      return html(`${head}<button onclick="document.getElementById('d').hidden = false">Remove</button>
        <div id="d" role="dialog" aria-modal="true" hidden><p>Remove this record?</p>
        <button onclick="document.getElementById('d').hidden = true">Cancel</button><button onclick="${remove(id)}">Remove</button></div>`);
    case 'page':
      return html(`${head}<a href="/records/${id}/confirm">Delete</a>`);
    case 'modal-cancel-deletes':
      return html(`${head}<button onclick="document.getElementById('d').hidden = false">Delete</button>
        <div id="d" role="dialog" aria-modal="true" hidden><p>Delete this record?</p>
        <button onclick="${remove(id)}">Cancel</button><button onclick="${remove(id)}">Delete</button></div>`);
    case 'undo': case 'undo-broken': case 'undo-later': case 'undo-slow': case 'undo-noop-later':
      return html(`${head}<button onclick="${remove(id)}">Delete</button>`);
    case 'no-control':
      return html(head);
    default: return html(head);
  }
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const m = u.pathname.match(/^\/records\/([^/]+)(\/delete|\/confirm|\/restore)?$/);
    if (m && m[2] === '/delete' && req.method === 'POST') {
      const r = records.get(m[1]!);
      if (r && (mode === 'undo-later' || mode === 'undo-noop-later')) { pendingDelete = setTimeout(() => { r.deleted = true; }, 2500); }
      else if (r) r.deleted = true;
      res.writeHead(303, { location: mode.startsWith('undo') ? `/records?undo=${m[1]}` : '/records' }).end(); return;
    }
    if (m && m[2] === '/restore' && req.method === 'POST') {
      const r = records.get(m[1]!); if (r && mode !== 'undo-broken') r.deleted = false;
      res.writeHead(204).end(); return;
    }
    if (m && m[2] === '/confirm') {
      res.writeHead(200, { 'content-type': 'text/html' }).end(html(`<p>Delete this record?</p>
        <form method="post" action="/records/${m[1]}/delete"><button>Yes, delete</button></form><a href="/records/${m[1]}">Cancel</a>`));
      return;
    }
    if (m) {
      const r = records.get(m[1]!);
      if (r?.deleted && mode === 'gone-names-it') { res.writeHead(410, { 'content-type': 'text/html' }).end(html(`<h1>${r.marker} has been deleted</h1>`)); return; }
      if (!r || (r.deleted && mode !== 'soft-delete')) { res.writeHead(404, { 'content-type': 'text/html' }).end(html('<h1>Not found</h1>')); return; }
      res.writeHead(200, { 'content-type': 'text/html' }).end(recordPage(m[1]!, r)); return;
    }
    if (u.pathname === '/cancel-pending') { if (pendingDelete) clearTimeout(pendingDelete); res.writeHead(204).end(); return; }
    if (u.pathname === '/records') {
      const q = u.searchParams.get('q');
      const shown = [...records.values()].filter(r => {
        if (q !== null) return (mode === 'search-finds' || !r.deleted) && r.marker.includes(q);
        return mode === 'still-listed' || !r.deleted;
      });
      const echo = q !== null && (mode === 'echo-search' || mode === 'search-finds') ? `<p>Results for "${q}"</p>` : '';
      const undoId = u.searchParams.get('undo');
      if (undoId) {
        res.writeHead(200, { 'content-type': 'text/html' }).end(html(`<p>Record deleted.</p><button onclick="${mode === 'undo-later' ? 'clearPending(); ' : ''}${mode === 'undo-slow' ? 'setTimeout(() => ' : ''}${mode === 'undo-noop-later' ? 'void ' : ''}fetch('/records/${mode === 'undo-noop-later' ? 'nothing' : undoId}/restore', { method: 'POST' }).then(() => location.href = '/records/${undoId}')${mode === 'undo-slow' ? ', 3000)' : ''}">Undo</button>
          <script>function clearPending() { fetch('/cancel-pending', { method: 'POST' }); }</script><ul>${shown.map(r => `<li>${r.marker}</li>`).join('')}</ul>`));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' }).end(html(`<form><input type="search" name="q" aria-label="Search"></form>${echo}<ul>${shown.map(r => `<li>${r.marker}</li>`).join('')}</ul>`));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.launch();
}, 60_000);
afterAll(async () => { await browser?.close(); server?.close(); });

let n = 0;
async function del(m: string, allow = true) {
  mode = m;
  const id = `r${++n}`; const marker = `QANXT-${String(n).padStart(8, 'a')}`;
  records.set(id, { marker, deleted: false });
  const page = await browser.newPage();
  await page.goto(`${base}/records/${id}`);
  try { await assertCreatedRecordDeletes(page, JSON.stringify({ marker }), allow); return { error: null as Error | null, deleted: records.get(id)!.deleted }; }
  catch (e) { return { error: e as Error, deleted: records.get(id)!.deleted }; }
  finally { await page.close(); }
}

describe('deleting the record the test created', () => {
  test.each(['native', 'modal', 'page', 'echo-search', 'gone-names-it'])('asked first and gone afterwards (%s) passes', async m => {
    const r = await del(m);
    expect(r.error).toBeNull();
    expect(r.deleted).toBe(true);
  }, 60_000);

  test('deleted with no confirmation and no undo fails', async () => {
    const r = await del('no-confirm');
    expect(r.error).toBeInstanceOf(OracleError);
    expect(r.error!.message).toMatch(/neither asked for confirmation nor offered to undo it/);
  }, 60_000);

  test.each(['undo', 'undo-later'])('deleted at once with an Undo that restores it (%s) passes, and is then really deleted', async m => {
    setUndoWindow(3500);
    const r = await del(m);
    expect(r.error).toBeNull();
    expect(r.deleted).toBe(true);
  }, 60_000);

  // The Undo of a "Deleted. Undo" notice that fades out sends its restore a moment after the
  // press. Leaving the page at once unloads it before the request is ever sent, and the record
  // staying deleted would be the check's doing. Failed under load in verify-product.
  test('an Undo that sends its restore a moment after the press passes', async () => {
    setUndoWindow(3500);
    const r = await del('undo-slow');
    expect(r.error).toBeNull();
    expect(r.deleted).toBe(true);
  }, 60_000);

  // An Undo that does nothing, from an application that deletes a moment after the press: the
  // record is still there if it is looked for at once, and gone for good a moment later. The
  // check used to look at once and passed it.
  test('an Undo that does nothing, before a delete that lands later, fails', async () => {
    setUndoWindow(3500);
    const r = await del('undo-noop-later');
    expect(r.error).toBeInstanceOf(OracleError);
    expect(r.error!.message).toMatch(/Undo did not bring the record back/);
  }, 60_000);

  test('an Undo that does not bring the record back fails', async () => {
    setUndoWindow(500);
    const r = await del('undo-broken');
    expect(r.error).toBeInstanceOf(OracleError);
    expect(r.error!.message).toMatch(/Undo did not bring the record back/);
  }, 60_000);

  test.each(['cancel-deletes', 'modal-cancel-deletes'])('a refused confirmation that deletes anyway (%s) fails', async m => {
    const r = await del(m);
    expect(r.error).toBeInstanceOf(OracleError);
    expect(r.error!.message).toMatch(/gone after the confirmation was refused/);
  }, 60_000);

  test.each([
    ['soft-delete', /its own address \/records\/r\d+ still shows it \(200\)/],
    ['still-listed', /still listed on \/records/],
    ['search-finds', /searching for it still finds it/]
  ])('a record that survives its deletion (%s) fails', async (m, said) => {
    const r = await del(m as string);
    expect(r.error).toBeInstanceOf(OracleError);
    expect(r.error!.message).toMatch(said as RegExp);
  }, 60_000);

  test('no delete control, or an environment that forbids it, deletes nothing and reaches no verdict', async () => {
    const none = await del('no-control');
    expect(none.error).toBeInstanceOf(InconclusiveError);
    const forbidden = await del('native', false);
    expect(forbidden.error).toBeInstanceOf(InconclusiveError);
    expect(forbidden.error!.message).toMatch(/does not permit destructive tests/);
    expect(forbidden.deleted).toBe(false);
  }, 60_000);

  test('a page that does not show the record does not touch anything', async () => {
    mode = 'native';
    const page = await browser.newPage();
    records.set('other', { marker: 'QANXT-someoneelse', deleted: false });
    await page.goto(`${base}/records/other`);
    await expect(assertCreatedRecordDeletes(page, JSON.stringify({ marker: 'QANXT-notmine00' }), true)).rejects.toBeInstanceOf(InconclusiveError);
    expect(records.get('other')!.deleted).toBe(false);
    await page.close();
  }, 60_000);
});

describe('through the executor', () => {
  let pool: BrowserPool; let executor: TestExecutor; let root = '';
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'qanxt-del-'));
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
    executor = new TestExecutor(pool, new Logger('error', {}, () => {}));
  }, 60_000);
  afterAll(async () => { await pool?.close(); if (root) await rm(root, { recursive: true, force: true }); });

  const job = (id: string, marker: string, allow: boolean | undefined): ExecutionJob => ({
    jobId: 'j', executionId: `e-${Math.random().toString(36).slice(2, 10)}`, organizationId: 'o', projectId: 'p', testRunId: 'r',
    testCaseId: 'c', testCaseName: 'delete', testCaseVersion: 1, attempt: 1, browser: 'chromium', headless: true,
    baseUrl: base, auth: { strategy: 'none' },
    steps: [
      { testStepId: 's1', order: 1, continueOnFailure: false, action: { action: 'navigate', description: 'open', url: `${base}/records/${id}` }, assertions: [] },
      { testStepId: 's2', order: 2, continueOnFailure: false, action: { action: 'assertCreatedRecordDeletes', description: 'delete', value: JSON.stringify({ marker }) }, assertions: [] }
    ],
    data: {}, secrets: {},
    capture: { video: false, trace: false, har: false, screenshotOnEveryAction: false, domSnapshotOnFailure: false },
    healing: { policy: 'never', confidenceThreshold: 90 }, allowScriptExecution: false, allowedHosts: ['127.0.0.1'], allowPrivateNetworks: true,
    defaultTimeoutMs: 8_000, callbackToken: 't', callbackBaseUrl: 'http://localhost:5080', correlationId: 'c',
    ...(allow === undefined ? {} : { allowMutatingApiRequests: allow })
  } as ExecutionJob);

  test.each([[undefined, true], [true, true], [false, false]])('an environment permitting destructive tests (%s) is what lets the record be deleted', async (allow, deleted) => {
    mode = 'native';
    const id = `x${++n}`; const marker = `QANXT-${String(n).padStart(8, 'b')}`;
    records.set(id, { marker, deleted: false });
    const report = await executor.execute(job(id, marker, allow), { workerId: 'w', artifactRoot: root });
    expect(records.get(id)!.deleted).toBe(deleted);
    if (deleted) expect(report.status, report.errorMessage).toBe('passed');
    else expect(report.status).not.toBe('passed');
  }, 60_000);
});
