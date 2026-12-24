import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertParentDelete } from '../src/execution/parent-delete-oracle.js';

/**
 * FUN-034: customer c-9 has order o-77. The fixture's delete handler, by mode:
 *
 *   refuses     keeps both, 409 and "c-9 still has orders"          blocked: pass   cascade: not evaluated
 *   bystatus    keeps both, 409 with a page that names nothing          blocked: pass (the status says it)
 *   bywords     keeps both, redirects back to "in use by 1 order"      blocked: pass (the words say it)
 *   quiet       keeps both, says nothing                            blocked: fail
 *   orphans     deletes c-9, keeps o-77                             blocked: fail   cascade: fail (orphan)
 *   cascades    deletes both                                        blocked: fail   cascade: pass
 *   wrongway    keeps c-9, deletes o-77                             blocked: fail
 *   crash       500                                                 fail
 */
type Mode = 'refuses' | 'bystatus' | 'bywords' | 'quiet' | 'orphans' | 'cascades' | 'wrongway' | 'crash';

describe('deleting a record another depends on', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  let mode: Mode;
  let customer: boolean;
  let order: boolean;
  let flash: string;
  let posts: number;
  const run = async (expect: 'blocked' | 'cascade', destructive = true, extra: Record<string, unknown> = {}) => {
    await pg.goto(`${base}/customers/c-9`);
    const step = JSON.stringify({ press: 'Delete customer', child: `${base}/orders/o-77`, expect, ...extra });
    return assertParentDelete(pg, step, 5000, destructive).then(() => 'passed', (e: Error) => e);
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const html = (status: number, body: string) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><main>${body}</main>`); };
      if (req.method === 'GET' && req.url === '/customers/c-9') {
        if (!customer) return html(404, '<h1>Not found</h1>');
        const shown = flash; flash = '';
        return html(200, `${shown ? `<p role="alert">${shown}</p>` : ''}<h1>Customer c-9</h1><form method="post" action="/customers/c-9/delete" onsubmit="return confirm('Delete?')"><button>Delete customer</button></form>`);
      }
      if (req.method === 'GET' && req.url === '/orders/o-77') return order ? html(200, '<h1>Order o-77 for c-9</h1>') : html(404, '<h1>Not found</h1>');
      if (req.method === 'GET' && req.url === '/customers') return html(200, '<h1>Customers</h1>');
      if (req.method === 'POST' && req.url === '/customers/c-9/delete') {
        req.resume(); posts++;
        switch (mode) {
          case 'refuses': flash = 'Customer c-9 still has orders. Delete its orders first.'; res.writeHead(409, { 'content-type': 'text/html' }); return res.end('<!doctype html><main><p>Customer c-9 still has orders. Delete its orders first.</p></main>');
          case 'bystatus': res.writeHead(409, { 'content-type': 'text/html' }); return res.end('<!doctype html><main><h1>Conflict</h1></main>');
          case 'bywords': flash = 'This customer is in use by 1 order.'; res.writeHead(303, { location: '/customers/c-9' }); return res.end();
          case 'quiet': res.writeHead(303, { location: '/customers/c-9' }); return res.end();
          case 'orphans': customer = false; break;
          case 'cascades': customer = false; order = false; break;
          case 'wrongway': order = false; res.writeHead(303, { location: '/customers/c-9' }); return res.end();
          case 'crash': return html(500, '<h1>Internal Server Error</h1>');
        }
        res.writeHead(303, { location: '/customers' }); return res.end();
      }
      html(404, 'not found');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  beforeEach(async () => {
    mode = 'refuses'; customer = true; order = true; flash = ''; posts = 0;
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('blocked: a refusal that keeps both and says why passes', async () => {
    expect(await run('blocked')).toBe('passed');
    expect(posts).toBe(1);
  }, 30_000);

  test('blocked: a refusal by status alone, or by words alone, also passes', async () => {
    mode = 'bystatus';
    expect(await run('blocked')).toBe('passed');
    mode = 'bywords';
    expect(await run('blocked')).toBe('passed');
  }, 30_000);

  test('blocked: a refusal nobody is told about fails', async () => {
    mode = 'quiet';
    expect(((await run('blocked')) as Error).message).toMatch(/^\/customers\/c-9 was kept, as the owner states, but nothing said why/);
  }, 30_000);

  test('blocked: a delete that goes through fails, and names the orphan it left', async () => {
    mode = 'orphans';
    const result = await run('blocked');
    expect(result).toBeInstanceOf(OracleError);
    expect((result as Error).message).toBe('/customers/c-9 was deleted (it now answers 404) although /orders/o-77 depends on it, and the owner states such a delete must be refused. /orders/o-77 still opens, pointing at a record that is gone.');
  }, 30_000);

  test('blocked: a delete carried through to both still fails', async () => {
    mode = 'cascades';
    expect(((await run('blocked')) as Error).message).toMatch(/^\/customers\/c-9 was deleted \(it now answers 404\) although \/orders\/o-77 depends on it, and the owner states such a delete must be refused\.$/);
  }, 30_000);

  test('blocked: keeping the parent and deleting what depends on it fails', async () => {
    mode = 'wrongway';
    expect(((await run('blocked')) as Error).message).toMatch(/was kept, but \/orders\/o-77 no longer opens \(404\)/);
  }, 30_000);

  test('cascade: deleting both passes', async () => {
    mode = 'cascades';
    expect(await run('cascade')).toBe('passed');
  }, 30_000);

  test('cascade: a dependent left behind is an orphan and fails', async () => {
    mode = 'orphans';
    expect(((await run('cascade')) as Error).message).toBe('/customers/c-9 was deleted, but /orders/o-77, which depends on it, still opens (200). The owner states the delete is carried through, and a record left pointing at one that is gone is an orphan.');
  }, 30_000);

  test('cascade: a refused delete is not evaluated', async () => {
    expect(await run('cascade')).toBeInstanceOf(InconclusiveError);
  }, 30_000);

  test('a crash fails whichever rule is stated', async () => {
    mode = 'crash';
    expect(((await run('blocked')) as Error).message).toBe('Pressing "Delete customer" on a record another depends on answered HTTP 500. It should refuse and say why.');
  }, 30_000);

  test('nothing is pressed unless destructive actions are allowed, or when the dependent does not open first', async () => {
    expect(await run('blocked', false)).toBeInstanceOf(InconclusiveError);
    order = false;
    expect(((await run('blocked')) as Error).message).toMatch(/dependent record \/orders\/o-77 does not open before anything is pressed/);
    expect(posts).toBe(0);
  }, 30_000);
});
