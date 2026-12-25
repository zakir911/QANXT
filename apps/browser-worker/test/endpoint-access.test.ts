import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import { chromium, type Browser, type Page } from 'playwright';
import { assertAccess } from '../src/execution/owner-expectations-oracle.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';

/**
 * API-015 in the worker: an endpoint called with the signed-in account's own cookie. The server
 * answers per role, and one route moves a stranger to the sign-in page; another fails.
 */
let server: Server; let base = ''; let browser: Browser;
beforeAll(async () => {
  server = createServer((req, res) => {
    const role = /role=(\w+)/.exec(req.headers.cookie ?? '')?.[1];
    if (req.url === '/api/admin') return void res.writeHead(role === 'supervisor' ? 200 : 403).end('{}');
    if (req.url === '/api/get-only') return void res.writeHead(req.method === 'HEAD' ? 403 : 200).end();
    if (req.url === '/api/open') return void res.writeHead(200).end('{}');
    if (req.url === '/api/redirect') return void res.writeHead(role ? 200 : 302, role ? {} : { location: '/login' }).end();
    if (req.url === '/api/elsewhere') return void res.writeHead(302, { location: '/dashboard' }).end();
    if (req.url === '/api/broken') return void res.writeHead(500).end();
    if (req.url === '/api/teapot') return void res.writeHead(418).end();
    if (req.url === '/api/v1/orders') return void res.writeHead(410).end('{"error":"v1 retired"}');
    if (req.url === '/api/v2/orders') return void res.writeHead(200).end('[]');
    res.writeHead(200, { 'content-type': 'text/html' }).end('<p>home</p>');
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.launch();
}, 60_000);
afterAll(async () => { await browser?.close(); server?.close(); });

async function as(role: string | null): Promise<Page> {
  const context = await browser.newContext();
  if (role) await context.addCookies([{ name: 'role', value: role, url: base }]);
  return context.newPage();
}
const ask = (page: Page, expect: string, path: string, method = 'GET') =>
  assertAccess(page, { settle: async () => {} } as never, JSON.stringify({ expect, path, method }), 5_000, base);

describe('who may call which endpoint', () => {
  test('the session decides: refused to the teller, allowed to the supervisor', async () => {
    const teller = await as('teller'), supervisor = await as('supervisor');
    await expect(ask(teller, 'refused', '/api/admin')).resolves.toBeUndefined();
    await expect(ask(supervisor, 'allowed', '/api/admin')).resolves.toBeUndefined();
    await expect(ask(teller, 'allowed', '/api/admin')).rejects.toThrow(OracleError);
    await expect(ask(supervisor, 'refused', '/api/admin')).rejects.toThrow(/answered HTTP 200 with the account's own session/);
    await expect(ask(supervisor, 'refused', '/api/admin', 'HEAD')).rejects.toThrow(OracleError);
  }, 30_000);

  test('a move to the sign-in page is a refusal; a move anywhere else decides nothing', async () => {
    const stranger = await as(null);
    await expect(ask(stranger, 'refused', '/api/redirect')).resolves.toBeUndefined();
    await expect(ask(stranger, 'allowed', '/api/redirect')).rejects.toThrow(/moved to \/login/);
    await expect(ask(stranger, 'refused', '/api/elsewhere')).rejects.toThrow(InconclusiveError);
  }, 30_000);

  test('a server error or an odd status is neither answer', async () => {
    const teller = await as('teller');
    await expect(ask(teller, 'refused', '/api/broken')).rejects.toThrow(/A server error is neither a refusal nor a permission/);
    await expect(ask(teller, 'allowed', '/api/teapot')).rejects.toThrow(/neither a refusal nor a success/);
    await expect(ask(teller, 'withheld', '/api/admin')).rejects.toThrow(InconclusiveError);
  }, 30_000);

  test('the stated method is the one sent', async () => {
    await expect(ask(await as('teller'), 'refused', '/api/get-only', 'HEAD')).resolves.toBeUndefined();
  }, 30_000);

  test('an open endpoint stated refused fails', async () => {
    await expect(ask(await as('teller'), 'refused', '/api/open')).rejects.toThrow(OracleError);
  }, 30_000);
  test('API-023: a retired version answering 410 is refused, and the supported one is allowed', async () => {
    const page = await as('customer');
    await expect(ask(page, 'refused', '/api/v1/orders')).resolves.toBeUndefined();
    await expect(ask(page, 'allowed', '/api/v1/orders')).rejects.toThrow(/answered HTTP 410/);
    await expect(ask(page, 'allowed', '/api/v2/orders')).resolves.toBeUndefined();
    await expect(ask(page, 'refused', '/api/v2/orders')).rejects.toThrow(OracleError);
  });
});
