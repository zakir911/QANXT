import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { EvidenceCollector } from '../src/execution/evidence-collector.js';
import { SecretMasker } from '../src/security/masker.js';
import { Logger } from '../src/util/logger.js';
import { OracleError, type Observations } from '../src/execution/form-oracles.js';
import { assertResourcesLoad, brokenOwnResources, type ResourceLoad } from '../src/execution/resources-oracle.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** A site with a broken page, its corrected twin, and a page that answers 404 looking normal. */
function site(): Server {
  return createServer((req, res) => {
    const url = req.url ?? '/';
    const html = (status: number, body: string) => { res.writeHead(status, { 'content-type': 'text/html' }); res.end(`<!doctype html><title>t</title>${body}`); };
    if (url === '/broken') return html(200, '<link rel="stylesheet" href="/missing.css"><script src="/missing.js"></script><h1>Orders</h1><img src="/missing.png" alt="logo">');
    if (url === '/fixed') return html(200, '<link rel="stylesheet" href="/site.css"><script src="/site.js"></script><h1>Orders</h1><img src="/logo.png" alt="logo">');
    if (url === '/third-party') return html(200, '<h1>Orders</h1><img src="http://127.0.0.1:9/elsewhere.png" alt="x">');
    if (url === '/gone') return html(404, '<h1>Orders</h1><p>Everything looks fine.</p>');
    if (url === '/moved') { res.writeHead(302, { location: '/fixed' }); return res.end(); }
    if (url === '/corrupt-image') return html(200, '<h1>Orders</h1><img src="/corrupt.png" alt="logo">');
    if (url === '/site.css') { res.writeHead(200, { 'content-type': 'text/css' }); return res.end('h1{color:#111}'); }
    if (url === '/site.js') { res.writeHead(200, { 'content-type': 'application/javascript' }); return res.end('window.ok=1'); }
    if (url === '/logo.png') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG); }
    if (url === '/corrupt.png') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end('not an image'); }
    res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found');
  });
}

describe('which failed loads belong to the page', () => {
  const page = 'http://127.0.0.1:4000/orders';
  const load = (url: string, extra: Partial<ResourceLoad> = {}): ResourceLoad => ({ url, resourceType: 'script', statusCode: 404, ...extra });

  test('a same-origin script answering 404 is broken', () => {
    expect(brokenOwnResources([load('http://127.0.0.1:4000/app.js')], page)).toHaveLength(1);
  });

  test('a third-party file is not judged, and neither is the browser\'s own favicon request', () => {
    expect(brokenOwnResources([load('https://cdn.example.com/app.js'), load('http://127.0.0.1:4000/favicon.ico', { resourceType: 'image' })], page)).toEqual([]);
  });

  test('a request the browser cancelled by moving on is navigation, not a missing file', () => {
    expect(brokenOwnResources([load('http://127.0.0.1:4000/app.js', { statusCode: undefined, failureText: 'net::ERR_ABORTED' })], page)).toEqual([]);
    expect(brokenOwnResources([load('http://127.0.0.1:4000/app.js', { statusCode: undefined, failureText: 'net::ERR_CONNECTION_RESET' })], page)).toHaveLength(1);
  });

  test('documents and API calls are not this question', () => {
    expect(brokenOwnResources([load('http://127.0.0.1:4000/api/x', { resourceType: 'fetch' })], page)).toEqual([]);
  });

  test('the same file failing twice is one problem', () => {
    expect(brokenOwnResources([load('http://127.0.0.1:4000/a.css'), load('http://127.0.0.1:4000/a.css')], page)).toHaveLength(1);
  });
});

describe('a page and its own files, in a browser', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let page: Page;
  let collector: EvidenceCollector;
  let networkMark = 0;
  let resourceMark = 0;
  const logger = new Logger('error', {}, () => {});

  const obs = (): Observations => ({
    network: () => collector.getNetworkEvents(), console: () => collector.getConsoleEvents(),
    settle: () => collector.settle(), networkMarkAtLastNavigation: () => networkMark,
    resources: () => collector.getResourceLoads(), resourceMarkAtLastNavigation: () => resourceMark,
    urlAtLastNavigation: () => undefined, urlBeforeLastAction: () => undefined,
    textDigestBeforeLastAction: () => undefined, networkMarkBeforeLastAction: () => 0, workDir: '.'
  });
  const open = async (route: string) => {
    await collector.settle();
    networkMark = collector.getNetworkEvents().length;
    resourceMark = collector.getResourceLoads().length;
    await page.goto(`${base}${route}`, { waitUntil: 'load' });
  };

  beforeAll(async () => {
    server = site();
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
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('a missing script, stylesheet and image are each named', async () => {
    await open('/broken');
    const failure = await assertResourcesLoad(page, obs()).catch(e => e);
    expect(failure).toBeInstanceOf(OracleError);
    expect(failure.message).toContain('3 of its own files did not load');
    expect(failure.message).toContain('/missing.js (HTTP 404)');
    expect(failure.message).toContain('/missing.css (HTTP 404)');
    expect(failure.message).toContain('/missing.png (HTTP 404)');
  });

  test('the corrected twin passes', async () => {
    await open('/fixed');
    await expect(assertResourcesLoad(page, obs())).resolves.toBeUndefined();
  });

  test('a page answering 404 with ordinary content fails on its status', async () => {
    await open('/gone');
    const failure = await assertResourcesLoad(page, obs()).catch(e => e);
    expect(failure).toBeInstanceOf(OracleError);
    expect(failure.message).toContain('the page itself answered HTTP 404');
  });

  test('a redirect to a working page is a success', async () => {
    await open('/moved');
    await expect(assertResourcesLoad(page, obs())).resolves.toBeUndefined();
  });

  test('asking only about the document ignores a broken file, and only about files ignores the status', async () => {
    await open('/broken');
    await expect(assertResourcesLoad(page, obs(), '{"resources":false}')).resolves.toBeUndefined();
    await open('/gone');
    await expect(assertResourcesLoad(page, obs(), '{"document":false}')).resolves.toBeUndefined();
  });

  test('a third-party image that does not arrive is not called the page\'s fault', async () => {
    await open('/third-party');
    await expect(assertResourcesLoad(page, obs())).resolves.toBeUndefined();
  });

  test('an image that arrives but cannot be drawn is broken', async () => {
    await open('/corrupt-image');
    const failure = await assertResourcesLoad(page, obs()).catch(e => e);
    expect(failure).toBeInstanceOf(OracleError);
    expect(failure.message).toContain('/corrupt.png');
  });

  test('files that failed before the last navigation are not held against the next page', async () => {
    await open('/broken');
    await open('/fixed');
    await expect(assertResourcesLoad(page, obs())).resolves.toBeUndefined();
  });
});
