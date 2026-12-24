import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertTestRecordsOnce, duplicatedTokens } from '../src/execution/test-records-oracle.js';

/**
 * DAT-006: the records QA NXT's tests made, found on a listing.
 *
 *   /list/once     each test record on one row, each opens                 pass
 *   /list/twice    one execution's value on two rows                       fail: duplicate
 *   /list/orphan   a test record whose own page answers 404                fail: orphan
 *   /list/stable   one stable form marker on two rows (two runs)           pass
 *   /list/none     no test record at all                                   not evaluated
 */
const ROW = (id: string, text: string) => `<tr><td><a href="/records/${id}">${id}</a></td><td>${text}</td></tr>`;
const LISTS: Record<string, string> = {
  once: ROW('r1', 'Supplier qanxt-0a1b2c3d4e5f') + ROW('r2', 'Supplier QANXT-9f8e7d') + ROW('r3', 'Acme Ltd'),
  twice: ROW('r1', 'Supplier qanxt-0a1b2c3d4e5f') + ROW('r2', 'Supplier qanxt-0a1b2c3d4e5f') + ROW('r3', 'Acme Ltd'),
  orphan: ROW('r1', 'Supplier qanxt-0a1b2c3d4e5f') + ROW('gone', 'Supplier QANXT-9f8e7d'),
  stable: ROW('r1', 'Supplier QANXT-9f8e7d') + ROW('r2', 'Supplier QANXT-9f8e7d'),
  none: ROW('r1', 'Acme Ltd') + ROW('r2', 'Bolt plc')
};

describe('records a test made, each listed once and still there', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  const ask = async (list: string) => {
    await pg.goto(`${base}/list/${list}`);
    return assertTestRecordsOnce(pg).then(() => 'passed', (e: Error) => e);
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = req.url ?? '/';
      const list = /^\/list\/(\w+)$/.exec(path)?.[1];
      if (list === 'elsewhere') {
        // The same server under another name is another origin: its link is not this application's to open.
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end(`<!doctype html><main><table><tr><td><a href="${base.replace('127.0.0.1', 'localhost')}/records/gone">x</a></td><td>Supplier QANXT-9f8e7d</td></tr></table></main>`);
      }
      if (list && LISTS[list]) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(`<!doctype html><main><table><tr><th>Id</th><th>Name</th></tr>${LISTS[list]}</table></main>`); }
      if (/^\/records\/r\d$/.test(path)) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<h1>Record</h1>'); }
      res.writeHead(404); res.end('not found');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  beforeEach(async () => {
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('each test record on one row, each still opening, passes', async () => {
    expect(await ask('once')).toBe('passed');
  }, 30_000);

  test('one execution\'s value on two rows is one submission made into two records', async () => {
    const result = await ask('twice');
    expect(result).toBeInstanceOf(OracleError);
    expect((result as Error).message).toMatch(/^A value made for one execution, and so submitted once, is listed on more than one row: 'qanxt-0a1b2c3d4e5f' on 2 rows \("r1 Supplier qanxt-0a1b2c3d4e5f", "r2 Supplier qanxt-0a1b2c3d4e5f"\)\. One submission made more than one record/);
  }, 30_000);

  test('a listed test record whose page is gone is an orphan', async () => {
    const result = await ask('orphan');
    expect(result).toBeInstanceOf(OracleError);
    expect((result as Error).message).toMatch(/"gone Supplier QANXT-9f8e7d" links to \/records\/gone, which answered 404/);
    expect((result as Error).message).not.toMatch(/r1 Supplier/);
  }, 30_000);

  test('a link to another origin is never opened, so it is never called an orphan', async () => {
    expect(await ask('elsewhere')).toBe('passed');
  }, 30_000);

  test('a stable marker on two rows is two runs of one test, not a duplicate', async () => {
    expect(await ask('stable')).toBe('passed');
  }, 30_000);

  test('a listing with no test record is not evaluated, and says to run it after the form tests', async () => {
    const result = await ask('none');
    expect(result).toBeInstanceOf(InconclusiveError);
    expect((result as Error).message).toMatch(/of 2 rows this listing shows, none is a record a QA NXT test made/);
  }, 30_000);

  test('only a value made for one execution counts as a duplicate, whatever its case', () => {
    expect(duplicatedTokens([{ text: 'a qanxt-0a1b2c3d4e5f', link: null }, { text: 'b QANXT-0A1B2C3D4E5F', link: null }]).map(d => d.token)).toEqual(['qanxt-0a1b2c3d4e5f']);
    expect(duplicatedTokens([{ text: 'qanxtmz1k2ab9xq1', link: null }, { text: 'qanxtmz1k2ab9xq1', link: null }])).toHaveLength(1);
    expect(duplicatedTokens([{ text: 'QANXT-9f8e7d', link: null }, { text: 'QANXT-9f8e7d', link: null }])).toEqual([]);
    expect(duplicatedTokens([{ text: 'qanxt-0a1b2c3d4e5f and qanxt-0a1b2c3d4e5f', link: null }])).toEqual([]);
  });
});
