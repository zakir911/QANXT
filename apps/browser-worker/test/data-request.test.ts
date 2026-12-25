import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertDataRequestHonoured } from '../src/execution/data-request-oracle.js';

/**
 * Customers, each on its own page with Edit and Delete, listed on /customers, searchable on
 * /search?q= (through a separate index) and copied into /report.
 *
 *   good         a correction and an erasure reach every screen                 pass
 *   staleindex   the search index keeps the old name after a correction         correct fails
 *   stalereport  the report is a copy that neither correction nor erasure reach  both fail
 *   softdelete   erasing hides the customer from lists but its page remains     erase fails
 *   deletefails  Delete answers 500                                             erase fails
 *   savefails    saving the edit answers 500                                    correct fails
 *   stalepage    the record's own page keeps showing the name it was created with  correct fails
 *   noreport     the report shows no customers                                  erase not evaluated
 */
type Mode = 'good' | 'stalepage' | 'staleindex' | 'stalereport' | 'softdelete' | 'deletefails' | 'savefails' | 'noreport';

describe('a request to correct or erase data is honoured everywhere', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  let mode: Mode;
  let customers: Map<number, { name: string; hidden: boolean; first: string }>;
  let index: Map<number, string>;
  let report: Map<number, string>;
  let next: number;
  const run = (kind: 'correct' | 'erase', destructive = true) => assertDataRequestHonoured(pg, JSON.stringify({
    kind, create: `${base}/customers/new`, field: 'Name', press: 'Save', edit: 'Edit', save: 'Save', erase: 'Delete',
    screens: [`${base}/customers`, `${base}/search?q={value}`, `${base}/report`]
  }), 5000, destructive).then(() => 'passed', (e: Error) => e);

  beforeAll(async () => {
    server = createServer((req, res) => {
      const html = (status: number, body: string) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><main>${body}</main>`); };
      const body = (then: (form: URLSearchParams) => void) => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => then(new URLSearchParams(b))); };
      const url = new URL(req.url ?? '/', base);
      const form = (action: string, name = '') => `<form method="post" action="${action}"><label>Name <input name="name" value="${name}"></label><button>Save</button></form>`;
      if (url.pathname === '/customers/new') return html(200, form('/customers'));
      if (url.pathname === '/customers' && req.method === 'POST') return body(f => {
        const id = next++; const name = f.get('name') ?? '';
        customers.set(id, { name, hidden: false, first: name }); index.set(id, name); if (mode !== 'noreport') report.set(id, name);
        res.writeHead(303, { location: `/customers/${id}` }); res.end();
      });
      const one = /^\/customers\/(\d+)(\/edit|\/delete)?$/.exec(url.pathname);
      if (one) {
        const id = Number(one[1]); const c = customers.get(id);
        if (!one[2] && req.method === 'POST') return body(f => {
          if (mode === 'savefails') return html(500, 'Internal Server Error');
          const name = f.get('name') ?? ''; customers.set(id, { ...c!, name });
          if (mode !== 'staleindex') index.set(id, name);
          if (mode !== 'stalereport' && report.has(id)) report.set(id, name);
          res.writeHead(303, { location: `/customers/${id}` }); res.end();
        });
        if (one[2] === '/delete') return body(() => {
          if (mode === 'deletefails') return html(500, 'Internal Server Error');
          if (mode === 'softdelete') customers.set(id, { ...c!, hidden: true }); else customers.delete(id);
          index.delete(id); if (mode !== 'stalereport') report.delete(id);
          res.writeHead(303, { location: '/customers' }); res.end();
        });
        if (!c) return html(404, 'Not found');
        if (one[2] === '/edit') return html(200, form(`/customers/${id}`, c.name));
        return html(200, `<h1>${mode === 'stalepage' ? c.first : c.name}</h1><a href="/customers/${id}/edit">Edit</a><form method="post" action="/customers/${id}/delete" onsubmit="return confirm('Delete?')"><button>Delete</button></form>`);
      }
      if (url.pathname === '/customers') return html(200, [...customers.values()].filter(c => !c.hidden).map(c => `<p>${c.name}</p>`).join('') || 'none');
      if (url.pathname === '/search') { const q = url.searchParams.get('q') ?? ''; return html(200, [...index.values()].filter(n => n.includes(q)).map(n => `<p>${n}</p>`).join('') || 'no results'); }
      if (url.pathname === '/report') return html(200, [...report.values()].map(n => `<td>${n}</td>`).join('') || 'empty');
      html(404, 'not found');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  beforeEach(async () => {
    mode = 'good'; customers = new Map(); index = new Map(); report = new Map(); next = 1;
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('a correction and an erasure that reach every screen pass, and the erased record is gone', async () => {
    expect(await run('correct')).toBe('passed');
    expect(await run('erase')).toBe('passed');
    expect(customers.size).toBe(1);
    expect([...report.values()]).toEqual([...index.values()]);
  }, 60_000);

  test('a correction that does not reach a screen fails, naming it', async () => {
    mode = 'staleindex';
    let r = await run('correct') as Error;
    expect(r).toBeInstanceOf(OracleError);
    expect(r.message).toMatch(/^Name was corrected from QANXT-\w+ to QANXT-\w+ and saved, but \/search\?q=QANXT-\w+ does not show the corrected value; \/search\?q=QANXT-\w+ still shows the old value\. A correction must reach every place/);
    mode = 'stalereport';
    r = await run('correct') as Error;
    expect(r.message).toMatch(/but \/report does not show the corrected value; \/report still shows the old value\./);
    mode = 'stalepage';
    expect(((await run('correct')) as Error).message).toMatch(/and saved, but \/customers\/\d+ does not show the corrected value; \/customers\/\d+ still shows the old value\./);
    mode = 'savefails';
    expect(((await run('correct')) as Error).message).toMatch(/^Saving a correction of Name on the record at \/customers\/\d+ answered HTTP 500\.$/);
  }, 90_000);

  test('an erasure that leaves the data anywhere fails, naming where', async () => {
    mode = 'stalereport';
    expect(((await run('erase')) as Error).message).toMatch(/^The record QANXT-\w+ was erased with "Delete", but \/report still shows it\. Erased data must be gone/);
    mode = 'softdelete';
    expect(((await run('erase')) as Error).message).toMatch(/but its own page, \/customers\/\d+, still shows it\./);
    mode = 'deletefails';
    expect(((await run('erase')) as Error).message).toMatch(/^Pressing "Delete" on the record at \/customers\/\d+ answered HTTP 500, so the erasure was not done\.$/);
  }, 90_000);

  test('a screen that never showed the record, or no destructive actions, is not evaluated', async () => {
    mode = 'noreport';
    const r = await run('erase');
    expect(r).toBeInstanceOf(InconclusiveError);
    expect((r as Error).message).toMatch(/\/report does not show the new record \(QANXT-\w+\) before it is erased/);
    expect(customers.size).toBe(1);
    expect(await run('correct', false)).toBeInstanceOf(InconclusiveError);
    expect(customers.size).toBe(1);
  }, 60_000);
});
