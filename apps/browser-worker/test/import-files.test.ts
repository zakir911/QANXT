import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertImportHandlesFiles, importFiles } from '../src/execution/import-oracle.js';

/**
 * A customer import at /customers/import with the columns Name, Email, Amount.
 *
 *   good            validates, names the bad row, skips duplicates, refuses garbage    pass
 *   lostrow         keeps only the first row of a file                                 fail
 *   dupes           a second import of one file adds the rows again                    fail
 *   unnamed         refuses the bad row without saying which                           fail
 *   wrongrow        names a row, but not the one that was wrong                        fail
 *   acceptbad       imports the bad row                                                fail
 *   crashbad        500 on the bad row                                                 fail
 *   crashempty      500 on a file with no rows                                         fail
 *   silentgarbage   "Import complete" for bytes that are not CSV                       fail
 *   refused         every import 403                                                   not evaluated
 */
type Mode = 'good' | 'wrongrow' | 'lostrow' | 'dupes' | 'unnamed' | 'acceptbad' | 'crashbad' | 'crashempty' | 'silentgarbage' | 'refused';

describe('an import screen given valid, bad, duplicate, empty and malformed files', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  let mode: Mode;
  let rows: string[][];
  const run = (columns = ['Name', 'Email', 'Amount'], bad?: { column: string; value: string }, destructive = true) => assertImportHandlesFiles(pg, JSON.stringify({
    screen: `${base}/customers/import`, field: 'Customer file', press: 'Import', columns, shows: `${base}/customers`, bad
  }), 5000, destructive).then(() => 'passed', (e: Error) => e);

  beforeAll(async () => {
    server = createServer((req, res) => {
      const html = (status: number, body: string) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><main>${body}</main>`); };
      const url = new URL(req.url ?? '/', base);
      if (req.method === 'GET' && url.pathname === '/customers/import') return html(200, '<h1>Import customers</h1><form method="post" enctype="multipart/form-data"><label>Customer file <input type="file" name="file"></label><button>Import</button></form>');
      if (req.method === 'GET' && url.pathname === '/customers') return html(200, `<h1>Customers</h1><table>${rows.map(r => `<tr><td>${r.join('</td><td>')}</td></tr>`).join('')}</table>`);
      if (req.method === 'POST' && url.pathname === '/customers/import') {
        const chunks: Buffer[] = [];
        req.on('data', c => chunks.push(c));
        req.on('end', () => {
          if (mode === 'refused') return html(403, 'Forbidden');
          const raw = Buffer.concat(chunks).toString('latin1');
          const start = raw.indexOf('\r\n\r\n') + 4;
          const content = raw.slice(start, raw.indexOf('\r\n--', start));
          const lines = content.split('\n').filter(Boolean);
          if (!/^Name,Email,Amount$/.test(lines[0] ?? '')) return html(mode === 'silentgarbage' ? 200 : 400, mode === 'silentgarbage' ? '<p>Import complete.</p>' : '<p>This file is not a CSV with the columns Name, Email, Amount.</p>');
          const data = lines.slice(1).map(l => l.split(','));
          if (data.length === 0) return mode === 'crashempty' ? html(500, 'Internal Server Error') : html(200, '<p>The file has no rows.</p>');
          const errors: string[] = [];
          let added = 0;
          for (const [i, r] of data.entries()) {
            if (!(r[1] ?? '').includes('@') && mode !== 'acceptbad') {
              if (mode === 'crashbad') return html(500, 'Internal Server Error');
              errors.push(mode === 'unnamed' ? 'A row could not be imported.' : `Row ${mode === 'wrongrow' ? i + 5 : i + 1}: Email is not valid.`);
              continue;
            }
            if (mode !== 'dupes' && rows.some(x => x[0] === r[0])) continue;
            if (mode === 'lostrow' && i > 0) continue;
            rows.push(r); added++;
          }
          html(200, `<p>${added} imported.</p>${errors.map(e => `<p>${e}</p>`).join('')}`);
        });
        return;
      }
      html(404, 'not found');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  beforeEach(async () => {
    mode = 'good'; rows = [['Existing Ltd', 'e@x.test', '1']];
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('the files are built from the headings, with a bad value only where it is known to be wrong', () => {
    const f = importFiles({ screen: '', field: '', press: '', shows: '', columns: ['Name', 'Email', 'Amount', 'Start date'] }, ['M0', 'M1', 'M2', 'M3', 'M4']);
    expect(f.valid).toBe('Name,Email,Amount,Start date\nM0,m0@example.test,10,2026-01-15\nM1,m1@example.test,11,2026-01-15\n');
    expect(f.badColumn).toBe('Email');
    expect(f.badRows!.split('\n')[2]).toBe('M3,not-an-email,13,2026-01-15');
    expect(f.empty).toBe('Name,Email,Amount,Start date\n');
    expect(importFiles({ screen: '', field: '', press: '', shows: '', columns: ['Name', 'Notes'] }, ['a', 'b', 'c', 'd', 'e']).badRows).toBeNull();
    const stated = importFiles({ screen: '', field: '', press: '', shows: '', columns: ['Name', 'Notes'], bad: { column: 'Notes', value: '' } }, ['a', 'b', 'c', 'd', 'e']);
    expect(stated.badRows!.split('\n')[2]).toBe('d,');
  });

  test('an import that handles every file passes', async () => {
    expect(await run()).toBe('passed');
    expect(rows).toHaveLength(5);
  }, 60_000);

  test('each mishandling fails, saying what happened', async () => {
    const expected: Array<[Mode, RegExp]> = [
      ['lostrow', /accepted but \/customers does not show the row QANXT-\w+/],
      ['dupes', /importing the same file twice shows QANXT-\w+ and QANXT-\w+ twice on \/customers/],
      ['unnamed', /did not say which row was wrong/],
      ['wrongrow', /did not say which row was wrong/],
      ['acceptbad', /the bad row \(QANXT-\w+, with Email wrong\) was imported/],
      ['crashbad', /a file whose second row has Email wrong answered HTTP 500/],
      ['crashempty', /a file with headings and no rows answered HTTP 500/],
      ['silentgarbage', /a malformed file was accepted without a word/]
    ];
    for (const [m, why] of expected) {
      mode = m; rows = [['Existing Ltd', 'e@x.test', '1']];
      const result = await run();
      expect(result, m).toBeInstanceOf(OracleError);
      expect((result as Error).message, m).toMatch(why);
    }
    mode = 'acceptbad'; rows = [];
    expect(((await run()) as Error).message).toMatch(/did not say which row was wrong.*the bad row/);
  }, 180_000);

  test('a refused import, no known-bad value, or no destructive actions is not evaluated', async () => {
    mode = 'refused';
    expect(await run()).toBeInstanceOf(InconclusiveError);
    mode = 'good';
    const plain = await run(['Name', 'Email', 'Amount'], { column: 'Nickname', value: 'x' });
    expect(plain).toBeInstanceOf(InconclusiveError);
    expect((plain as Error).message).toMatch(/no bad row was tried/);
    const before = rows.length;
    expect(await run(undefined, undefined, false)).toBeInstanceOf(InconclusiveError);
    expect(rows).toHaveLength(before);
  }, 60_000);

  test('a stated bad value is used in place of an inferred one', async () => {
    const result = await run(['Name', 'Email', 'Amount'], { column: 'Email', value: 'nobody' });
    expect(result).toBe('passed');
    expect(rows.some(r => r[1] === 'nobody')).toBe(false);
  }, 60_000);
});
