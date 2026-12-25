import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertDeleteRestores, assertDuplicateMakesCopy } from '../src/execution/record-actions.js';

interface Rec { name: string; owner: string; status: string; notes: string; updated: string; deleted?: boolean }

describe('duplicating, deleting and restoring a record (FUN-037, FUN-035)', () => {
  let server: Server; let base = ''; let pool: BrowserPool; let context: BrowserContext; let pg: Page;
  let recs: Record<string, Rec> = {}; let next = 100;
  const open = async (path: string) => { await pg.goto(`${base}${path}`, { waitUntil: 'load' }); return pg; };
  const outcome = (p: Promise<unknown>) => p.then(v => (typeof v === 'string' ? v : 'passed'), (e: Error) => e);
  const fails = async (p: Promise<unknown>, message: RegExp) => { const e = await outcome(p); expect(e).toBeInstanceOf(OracleError); expect((e as Error).message).toMatch(message); };

  beforeEach(() => { recs = { '7': { name: 'Order 7', owner: 'Dana Ruiz', status: 'Open', notes: 'Ship before Friday', updated: '10:42' } }; next = 100; });
  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      const mode = url.searchParams.get('mode') ?? 'good';
      const q = `?mode=${mode}`;
      const page = (body: string) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>T</title></head><body><main>${body}</main></body></html>`); };
      const go = (to: string) => { res.writeHead(303, { location: to }); res.end(); };
      const m = /^\/rec\/(\w+)(?:\/(dup|del|restore))?$/.exec(url.pathname);
      if (m && req.method === 'POST') {
        req.resume(); req.on('end', () => {
          const [, id, act] = m; const r = recs[id!]!;
          if (act === 'dup') {
            const nid = String(next++);
            recs[nid] = { ...r, name: `Copy of ${r.name}`, notes: mode === 'dup-drops' ? '' : r.notes, updated: '11:05' };
            if (mode === 'dup-mutates') r.status = 'Copied';
            return go(mode === 'dup-inline' ? `/rec/${id}${q}` : `/rec/${nid}${q}`);
          }
          if (act === 'del') { r.deleted = true; return go(`/recs${q}&undo=${id}`); }
          if (act === 'restore') { r.deleted = mode === 'del-gone'; if (mode === 'del-loses') r.owner = ''; return go(`/rec/${id}${q}`); }
        });
        return;
      }
      if (m) {
        const r = recs[m[1]!];
        if (!r || r.deleted) { res.writeHead(404); return res.end('Not found'); }
        const dup = mode === 'dup-form' ? `<a href="/rec/${m[1]}/copy-form${q}">Duplicate</a>` : `<form method="post" action="/rec/${m[1]}/dup${q}"><button>Duplicate</button></form>`;
        const del = mode === 'del-modal'
          ? `<button type="button" onclick="document.getElementById('sure').showModal()">Delete</button><dialog id="sure"><form method="post" action="/rec/${m[1]}/del${q}"><button>Yes, delete</button></form></dialog>`
          : `<form method="post" action="/rec/${m[1]}/del${q}" onsubmit="return confirm('Delete this order?')"><button>Delete</button></form>`;
        const actions = dup + del;
        return page(`<h1>${r.name}</h1><dl><dt>Owner</dt><dd>${r.owner}</dd><dt>Status</dt><dd>${r.status}</dd><dt>Notes</dt><dd>${r.notes}</dd><dt>Reference</dt><dd>REF-${m[1]}</dd></dl><p>Updated ${r.updated}</p>${mode === 'bare' ? '' : actions}`);
      }
      const c = /^\/rec\/(\w+)\/copy-form$/.exec(url.pathname);
      if (c) return page(`<form method="post" action="/rec/${c[1]}/dup${q}"><input name="name" aria-label="Name" value="Copy"><button>Save</button></form>`);
      if (url.pathname === '/trash') return page(`<table>${Object.entries(recs).filter(([, r]) => r.deleted).map(([id, r]) => `<tr><td>${r.name}</td><td><form method="post" action="/rec/${id}/restore${q}"><button>Restore</button></form></td></tr>`).join('')}</table>`);
      if (url.pathname === '/recs') {
        if (mode === 'del-bin') return page('<p>Deleted.</p><a href="/trash?mode=del-bin">Trash</a>');
        const undo = url.searchParams.get('undo');
        return page(`<p>Deleted.</p>${undo && mode !== 'del-none' ? `<form method="post" action="/rec/${undo}/restore${q}"><button>Undo</button></form>` : ''}`);
      }
      res.writeHead(404); res.end();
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

  test('a duplicate is a new record holding what the original holds, and the original is unchanged (FUN-037)', async () => {
    expect(await outcome(assertDuplicateMakesCopy(await open('/rec/7?mode=good'), true, 5000))).toBe('Duplicating made a new record at /rec/100?mode=good showing everything the original shows, and the original is unchanged.');
    await fails(assertDuplicateMakesCopy(await open('/rec/7?mode=dup-drops'), true, 5000), /the copy at \/rec\/101\?mode=dup-drops does not show "Ship before Friday"\.$/);
    await fails(assertDuplicateMakesCopy(await open('/rec/7?mode=dup-mutates'), true, 5000), /the original at \/rec\/7\?mode=dup-mutates no longer shows "Open"\.$/);
    // A copy that opens as a form to save first is saved and then read.
    expect(await outcome(assertDuplicateMakesCopy(await open('/rec/7?mode=dup-form'), true, 5000))).toMatch(/^Duplicating made a new record at \/rec\/103\?mode=dup-form/);
    // Without writes allowed nothing is pressed; without the action nothing is asked.
    expect(await outcome(assertDuplicateMakesCopy(await open('/rec/7?mode=good'), false, 5000))).toBeInstanceOf(InconclusiveError);
    // A copy made without moving to it says nothing about where it is.
    expect(await outcome(assertDuplicateMakesCopy(await open('/rec/7?mode=dup-inline'), true, 5000))).toBeInstanceOf(InconclusiveError);
    expect(Object.keys(recs)).toEqual(['7', '100', '101', '102', '103', '104']);
    expect(await outcome(assertDuplicateMakesCopy(await open('/rec/7?mode=bare'), true, 5000))).toBeInstanceOf(InconclusiveError);
  }, 60_000);

  test('a deleted record comes back whole when restored (FUN-035)', async () => {
    expect(await outcome(assertDeleteRestores(await open('/rec/7?mode=good'), true, 5000))).toBe('The record was deleted and restored, and /rec/7?mode=good shows everything it showed before.');
    await fails(assertDeleteRestores(await open('/rec/7?mode=del-loses'), true, 5000), /no longer shows "Dana Ruiz": the restore brought it back incomplete/);
    recs['7']!.owner = 'Dana Ruiz';
    // A confirmation the application draws itself, and a record found again in the trash.
    expect(await outcome(assertDeleteRestores(await open('/rec/7?mode=del-modal'), true, 5000))).toMatch(/shows everything it showed before\.$/);
    expect(await outcome(assertDeleteRestores(await open('/rec/7?mode=del-bin'), true, 5000))).toMatch(/shows everything it showed before\.$/);
    await fails(assertDeleteRestores(await open('/rec/7?mode=del-gone'), true, 5000), /then answered HTTP 404: the restore did not bring it back/);
    recs['7']!.deleted = false;
    expect(await outcome(assertDeleteRestores(await open('/rec/7?mode=del-none'), true, 5000))).toBeInstanceOf(InconclusiveError);
    recs['7']!.deleted = false;
    expect(await outcome(assertDeleteRestores(await open('/rec/7?mode=good'), false, 5000))).toBeInstanceOf(InconclusiveError);
    expect(recs['7']!.deleted).toBeFalsy();
  }, 60_000);
});
