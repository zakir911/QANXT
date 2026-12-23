import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { EvidenceCollector } from '../src/execution/evidence-collector.js';
import { SecretMasker } from '../src/security/masker.js';
import { Logger } from '../src/util/logger.js';
import { OracleError, type Observations } from '../src/execution/form-oracles.js';
import { assertResourcesLoad, linkIsBroken, linksToCheck, MAX_LINKS_CHECKED } from '../src/execution/resources-oracle.js';

const LINKS_ONLY = '{"document":false,"resources":false,"links":true}';

describe('which links are asked about', () => {
  const page = 'http://127.0.0.1:4000/orders';

  test('own-site links are kept once each, without their fragment', () => {
    expect(linksToCheck([
      { href: '/orders/1', text: 'Order 1' }, { href: '/orders/1#notes', text: 'Notes' },
      { href: 'help', text: 'Help' }
    ], page)).toEqual([
      { url: 'http://127.0.0.1:4000/orders/1', text: 'Order 1' },
      { url: 'http://127.0.0.1:4000/help', text: 'Help' }
    ]);
  });

  test('another site, mail, telephone and script links are not requested', () => {
    expect(linksToCheck([
      { href: 'https://example.com/x', text: 'Elsewhere' }, { href: 'mailto:a@b.test', text: 'Mail' },
      { href: 'tel:123', text: 'Call' }, { href: 'javascript:void(0)', text: 'Menu' }
    ], page)).toEqual([]);
  });

  test('a link that signs out, deletes, or is wired to a script is never followed', () => {
    expect(linksToCheck([
      { href: '/logout', text: 'Sign out' }, { href: '/account', text: 'Log out' },
      { href: '/orders/1/delete', text: 'Bin' }, { href: '/orders/2', text: 'Remove' },
      { href: '/orders/3', text: 'Order 3', wired: true }
    ], page)).toEqual([]);
  });

  test('a long listing is asked about up to the cap', () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ href: `/orders/${i}`, text: `Order ${i}` }));
    expect(linksToCheck(many, page)).toHaveLength(MAX_LINKS_CHECKED);
  });

  test('404, 410 and server errors are broken; a refusal and a success are not', () => {
    expect([404, 410, 500, 503].every(linkIsBroken)).toBe(true);
    expect([200, 301, 401, 403, undefined].some(linkIsBroken)).toBe(false);
  });
});

/** A page with dead links, its corrected twin, and a page whose links must not be requested. */
function site(requested: string[]): Server {
  return createServer((req, res) => {
    const url = req.url ?? '/';
    requested.push(url);
    const html = (status: number, body: string) => { res.writeHead(status, { 'content-type': 'text/html' }); res.end(`<!doctype html><title>t</title>${body}`); };
    if (url === '/broken') return html(200, '<h1>Orders</h1><a href="/orders">Orders</a> <a href="/reports">Reports</a> <a href="/crash">Crash</a> <a href="/admin">Admin</a> <a href="/archive">Archive</a>');
    if (url === '/fixed') return html(200, '<h1>Orders</h1><a href="/orders">Orders</a> <a href="/old-orders">Old orders</a> <a href="/admin">Admin</a> <a href="http://127.0.0.1:9/elsewhere">Partner</a>');
    if (url === '/dangerous') return html(200, '<h1>Orders</h1><a href="/logout">Sign out</a> <a href="/orders/1/delete">Delete</a> <a href="/orders/2" data-method="delete">Bin it</a> <a href="/orders">Orders</a>');
    if (url === '/orders') return html(200, '<h1>All orders</h1>');
    if (url === '/old-orders') { res.writeHead(301, { location: '/orders' }); return res.end(); }
    // A link that redirects to an address that does not exist is as broken as one that is not there.
    if (url === '/archive') { res.writeHead(301, { location: '/archive-gone' }); return res.end(); }
    if (url === '/admin') return html(403, '<h1>Not for you</h1>');
    if (url === '/crash') return html(500, '<h1>Oops</h1>');
    res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found');
  });
}

describe('the links a page shows, in a browser', () => {
  const requested: string[] = [];
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let page: Page;
  let collector: EvidenceCollector;
  const logger = new Logger('error', {}, () => {});
  const obs = (): Observations => ({
    network: () => collector.getNetworkEvents(), console: () => collector.getConsoleEvents(),
    settle: () => collector.settle(), networkMarkAtLastNavigation: () => 0,
    resources: () => collector.getResourceLoads(), resourceMarkAtLastNavigation: () => 0,
    urlAtLastNavigation: () => undefined, urlBeforeLastAction: () => undefined,
    textDigestBeforeLastAction: () => undefined, networkMarkBeforeLastAction: () => 0, workDir: '.'
  });

  beforeAll(async () => {
    server = site(requested);
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, logger);
  }, 60_000);
  beforeEach(async () => {
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 });
    page = await context.newPage();
    collector = new EvidenceCollector('.', new SecretMasker([]), logger);
    collector.attach(page);
    requested.length = 0;
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('a link to an address that does not exist and one that breaks are each named', async () => {
    await page.goto(`${base}/broken`);
    const failure = await assertResourcesLoad(page, obs(), LINKS_ONLY).catch(e => e);
    expect(failure).toBeInstanceOf(OracleError);
    expect(failure.message).toContain('Expected every link the page shows to its own site to lead somewhere');
    expect(failure.message).toContain('3 links it shows lead nowhere');
    expect(failure.message).toContain('/archive (HTTP 404)');
    expect(failure.message).toContain('"Reports"');
    expect(failure.message).toContain('/reports (HTTP 404)');
    expect(failure.message).toContain('/crash (HTTP 500)');
    expect(failure.message).not.toContain('/admin');
  });

  test('the corrected twin passes: a redirect, a refusal and another site are not broken links', async () => {
    await page.goto(`${base}/fixed`);
    await expect(assertResourcesLoad(page, obs(), LINKS_ONLY)).resolves.toBeUndefined();
    expect(requested).toContain('/old-orders');
    expect(requested).toContain('/admin');
  });

  test('sign-out and delete links are never requested', async () => {
    await page.goto(`${base}/dangerous`);
    await expect(assertResourcesLoad(page, obs(), LINKS_ONLY)).resolves.toBeUndefined();
    expect(requested).toContain('/orders');
    expect(requested).not.toContain('/logout');
    expect(requested).not.toContain('/orders/1/delete');
    expect(requested).not.toContain('/orders/2');
  });

  test('links are not asked about unless the step asks', async () => {
    await page.goto(`${base}/broken`);
    await expect(assertResourcesLoad(page, obs(), '{"document":false}')).resolves.toBeUndefined();
    expect(requested).not.toContain('/reports');
  });
});
