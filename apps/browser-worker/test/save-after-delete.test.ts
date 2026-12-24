import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertSaveAfterDelete } from '../src/execution/owner-behaviour-oracle.js';

/**
 * NEG-027: one person has a record's edit screen open, another deletes the record, the first saves.
 * The fixture's record r1 is deleted by a confirmed Delete button. What its edit form does when the
 * record is gone depends on the mode:
 *
 *   told        404 and "This record no longer exists"                        pass
 *   bare404     404 with a page that names nothing                          pass: the status says it
 *   conflict    200 page saying it was deleted by someone else               pass
 *   crash       500 with the server's error page                             fail: crash
 *   resurrect   the save creates the record again                            fail: brought back
 *   silent      200 "Saved"; the record stays gone                           fail: change lost
 *   undeletable Delete does nothing                                          not evaluated
 */
type Mode = 'told' | 'bare404' | 'conflict' | 'crash' | 'resurrect' | 'silent' | 'undeletable';

describe('a save made after someone else deleted the record', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  let mode: Mode;
  let exists: boolean;
  let deletes: number;
  const step = (extra: Record<string, unknown> = {}) => JSON.stringify({ field: 'Name', deleteOn: `${base}/records/r1`, press: 'Delete', ...extra });
  const run = async (destructive = true, pageAs?: (a: string) => Promise<Page | string>, extra: Record<string, unknown> = {}) => {
    await pg.goto(`${base}/records/r1/edit`);
    return assertSaveAfterDelete(pg, step(extra), 5000, destructive, pageAs).then(() => 'passed', (e: Error) => e);
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = req.url ?? '/';
      const html = (status: number, body: string) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><main>${body}</main>`); };
      if (req.method === 'GET' && path === '/records/r1') {
        return exists
          ? html(200, `<h1>Record r1</h1><form method="post" action="/records/r1/delete" onsubmit="return confirm('Delete r1?')"><button>Delete</button></form>`)
          : html(404, '<h1>Not found</h1>');
      }
      if (req.method === 'GET' && path === '/records/r1/edit') {
        return html(200, '<h1>Edit r1</h1><form method="post" action="/records/r1/edit"><label for="n">Name</label><input id="n" name="name" value="Acme"><button type="submit">Save</button></form>');
      }
      if (req.method === 'POST' && path === '/records/r1/delete') {
        req.resume();
        if (mode !== 'undeletable') { exists = false; deletes++; }
        res.writeHead(303, { location: '/records' }); return res.end();
      }
      if (req.method === 'GET' && path === '/records') return html(200, '<h1>Records</h1>');
      if (req.method === 'POST' && path === '/records/r1/edit') {
        req.resume();
        if (exists) return html(200, '<p>Saved.</p>');
        switch (mode) {
          case 'told': return html(404, '<p>This record no longer exists.</p>');
          case 'bare404': return html(404, '<h1>Oops</h1>');
          case 'conflict': return html(200, '<p>This record was deleted by someone else while you were editing it.</p>');
          case 'crash': return html(500, '<h1>Internal Server Error</h1><pre>NullReferenceException at RecordsController.Edit</pre>');
          case 'resurrect': exists = true; return html(200, '<p>Saved.</p>');
          default: return html(200, '<p>Saved.</p>');
        }
      }
      html(404, 'not found');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  beforeEach(async () => {
    exists = true; deletes = 0; mode = 'told';
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('an application that says the record no longer exists passes, after a confirmed delete', async () => {
    expect(await run()).toBe('passed');
    expect(deletes).toBe(1);
  }, 30_000);

  test('a 404 with a page that names nothing still tells the browser the record is gone, and passes', async () => {
    mode = 'bare404';
    expect(await run()).toBe('passed');
  }, 30_000);

  test('a 200 page saying the record was deleted by someone else also passes', async () => {
    mode = 'conflict';
    expect(await run()).toBe('passed');
  }, 30_000);

  test('a crash fails, naming the status and what the screen said', async () => {
    mode = 'crash';
    const result = await run();
    expect(result).toBeInstanceOf(OracleError);
    expect((result as Error).message).toBe('Saving a record someone had just deleted crashed the application: it answered HTTP 500 and the screen says "Internal Server Error". It should say the record no longer exists.');
  }, 30_000);

  test('a save that recreates the deleted record fails', async () => {
    mode = 'resurrect';
    const result = await run();
    expect(result).toBeInstanceOf(OracleError);
    expect((result as Error).message).toMatch(/^Saving a record someone had just deleted brought it back: \S+ answered 404 after the delete and 200 after the save\./);
  }, 30_000);

  test('a save answered as if it worked, while the record stays gone, fails', async () => {
    mode = 'silent';
    const result = await run();
    expect(result).toBeInstanceOf(OracleError);
    expect((result as Error).message).toMatch(/was answered as if it worked \(HTTP 200\), and the record is still gone/);
  }, 30_000);

  test('a record that does not go away when Delete is pressed is not evaluated', async () => {
    mode = 'undeletable';
    const result = await run();
    expect(result).toBeInstanceOf(InconclusiveError);
    expect((result as Error).message).toMatch(/still opens \(200\) after "Delete" was pressed/);
  }, 30_000);

  test('nothing is deleted unless the run allows changes that cannot be undone', async () => {
    expect(await run(false)).toBeInstanceOf(InconclusiveError);
    expect(deletes).toBe(0);
    expect(exists).toBe(true);
  }, 30_000);

  test('the delete is made as the named account, on that account\'s own page', async () => {
    const other = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    const asked: string[] = [];
    try {
      const otherPage = await other.newPage();
      mode = 'crash';
      const result = await run(true, async a => { asked.push(a); return otherPage; }, { by: 'supervisor vance' });
      expect(asked).toEqual(['supervisor vance']);
      expect(deletes).toBe(1);
      expect(result).toBeInstanceOf(OracleError);
    } finally { await other.close(); }
  }, 30_000);

  test('an account that cannot be signed in as is not evaluated, and nothing is deleted', async () => {
    const result = await run(true, async () => 'sign-in failed', { by: 'supervisor vance' });
    expect(result).toBeInstanceOf(InconclusiveError);
    expect((result as Error).message).toMatch(/could not act as supervisor vance — sign-in failed/);
    expect(deletes).toBe(0);
  }, 30_000);
});
