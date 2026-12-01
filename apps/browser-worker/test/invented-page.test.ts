import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { BrowserContext } from 'playwright';
import type { DiscoveryCompletionReport } from '@qa-nxt/shared-types';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Crawler } from '../src/discovery/crawler.js';
import { Logger } from '../src/util/logger.js';

/**
 * An address the crawler invented and the application denies is not a page either.
 *
 * `readJsonDocument` already refused to record such a URL as an *endpoint*, and said so in the
 * exploration log: "it is recorded as an endpoint rather than a page". The page record was
 * written unconditionally a few lines earlier, so the dead guess was filed as a page anyway
 * and that note was false.
 *
 * Measured on the demo bank before the fix: 14 of 25 discovered pages were `/api/...`
 * documents and 11 of those answered 404 — among them three `/api/dashboard/{id}` addresses
 * the application has never had, each classified `dashboard` because the word appears in the
 * path, each receiving a full page suite. The page precision check reported 5 extra routes
 * rather than 14 only because it collapses identifiers into `:id`.
 *
 * A JSON response that *does* exist stays on the map, as a document rather than a screen: the
 * two halves are separate properties and this file asserts both.
 */
describe('an address the crawler invented', () => {
  let server: Server;
  let pool: BrowserPool;
  let context: BrowserContext;
  let artifactDir: string;
  let report: DiscoveryCompletionReport;
  let baseUrl: string;

  const logger = new Logger('error', {}, () => {});

  beforeAll(async () => {
    // Freight's shape exactly, because the fabrication depends on it. Each record carries a
    // nested array, and an entry in that array has a field named `code` — one of the names a
    // record's own identifier is given. `identifiersIn` finds the first array in the document
    // and reads that field, so "DEP-01" gets appended to the *record's* path, producing an
    // address no route serves.
    const accounts = [
      { id: 'acc-1001', name: 'Current', status: 'OPEN' },
      { id: 'acc-1002', name: 'Savings', status: 'OPEN' }
    ];
    const entries: Record<string, unknown> = {
      'acc-1001': {
        id: 'acc-1001', name: 'Current',
        transactions: [{ code: 'DEP-01', amount: 120.5 }, { code: 'WDL-02', amount: -40 }]
      },
      'acc-1002': {
        id: 'acc-1002', name: 'Savings',
        transactions: [{ code: 'DEP-07', amount: 900 }]
      }
    };

    server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0] ?? '/';
      const json = (code: number, body: unknown) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };

      if (path === '/') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<h1>Bank</h1>
          <a href="/api/accounts">The accounts API</a>
          <a href="/dashboard">Dashboard</a>
          <a href="/statements">Statements</a>`);
        return;
      }

      // A real screen, to prove the page list is not simply being emptied.
      if (path === '/dashboard') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<h1>Dashboard</h1><a href="/">Home</a><table><tr><td>1</td></tr></table>');
        return;
      }

      // A dead link the application itself declares. Whose idea the URL was is the whole
      // distinction: this one is the application's, so it is a real finding and has to stay
      // on the page list for the report to be able to say the link is broken.
      if (path === '/statements') {
        res.writeHead(404, { 'content-type': 'text/html' });
        res.end('<h1>Not found</h1><p>No such page.</p>');
        return;
      }

      if (path === '/api/accounts') return json(200, { total: accounts.length, accounts });

      // The record address exists. Anything the crawler derives from a field that is not an
      // identifier — a status, a name — does not.
      const one = /^\/api\/accounts\/([^/]+)$/.exec(path);
      if (one) {
        const found = entries[one[1]!];
        return found ? json(200, found) : json(404, { error: 'not_found' });
      }

      return json(404, { error: 'not_found' });
    });

    await new Promise<void>(resolve => server.listen(4322, '127.0.0.1', resolve));
    baseUrl = 'http://127.0.0.1:4322';

    artifactDir = await mkdtemp(join(tmpdir(), 'qanxt-invented-page-'));
    pool = new BrowserPool(true, logger);
    context = await pool.createContext('chromium', {
      defaultTimeoutMs: 10_000, navigationTimeoutMs: 20_000
    });

    const crawler = new Crawler(context, {
      baseUrl,
      artifactDir,
      navigationTimeoutMs: 20_000,
      auth: { strategy: 'none' },
      budget: {
        allowedHosts: ['127.0.0.1'],
        excludedPathPrefixes: [],
        maxDepth: 4,
        maxPages: 30,
        maxActions: 80,
        maxInstancesPerRouteShape: 4,
        timeoutSeconds: 120,
        allowPrivateNetworks: true,
        respectRobotsTxt: false
      }
    }, logger);

    report = await crawler.run('run-invented-page', 'worker-test');
  }, 180_000);

  afterAll(async () => {
    await pool?.close();
    await new Promise<void>(resolve => server?.close(() => resolve()));
    if (artifactDir) await rm(artifactDir, { recursive: true, force: true });
  });

  test('the premise: the crawler did derive addresses from the collection', () => {
    // Without this the rest could pass because nothing was ever guessed. "DEP-01" is a
    // transaction code read out of a record's nested array as if it addressed a record below
    // that record — the same shape that put twelve fabricated rows on freight's surface.
    const derived = /\/api\/accounts\/acc-\d+\/(DEP|WDL)-\d+/.test(report.progressLog ?? '')
      || (report.progressLog ?? '').includes('does not address a record this way');

    expect(derived).toBe(true);
  });

  test('no page is recorded for an address the crawler invented and the application denies', () => {
    // The shape of the fabrication: a literal record id followed by something read out of
    // that record, which no route serves.
    const invented = report.pages
      .filter(page => /\/api\/accounts\/acc-\d+\/./.test(page.route));

    expect(invented.map(page => `${page.route} (${page.httpStatus})`)).toEqual([]);
  });

  test('a dead link the application itself declares is still recorded as a page', () => {
    // The guard must turn on whose idea the address was, not on the status. Dropping every
    // 404 would be simpler and would silently delete the broken links a report exists to
    // name — the product would stop reporting a class of real defect in order to make its
    // own precision score look better.
    const statements = report.pages.find(page => page.route === '/statements');

    expect(statements).toBeDefined();
    expect(statements!.httpStatus).toBe(404);
  });

  test('the real screens are still on the map', () => {
    const routes = report.pages.map(page => page.route);

    expect(routes).toContain('/');
    expect(routes).toContain('/dashboard');
  });

  test('a JSON response that exists is not in the page list at all', () => {
    // The second half of the fix, and marking the kind was not enough on its own.
    //
    // Leaving a document in the list with a label invites the precision measurement to
    // exclude documents from its comparison — and the invented addresses this crawler used
    // to file answered 404 *with JSON bodies*, so they would have been excluded by the same
    // rule and the measurement would have passed with the defect in place. A document that
    // is not in the page list cannot be excluded from a comparison it is not in.
    const inThePageList = report.pages.filter(page => page.route.startsWith('/api/'));

    expect(inThePageList.map(page => page.route)).toEqual([]);
  });

  test('the real screens are not swept out with the documents', () => {
    // The guard is on what the response was, not on where it lives, so a screen is kept
    // whatever its address. Without this the change above could have emptied the page list.
    const dashboard = report.pages.find(page => page.route === '/dashboard');

    expect(dashboard).toBeDefined();
    expect(dashboard!.kind).not.toBe('document');
    expect(report.pages.length).toBeGreaterThanOrEqual(3);
  });

  test('the collection and the record endpoint are on the API surface', () => {
    // Where the document went. The fix removes pages, not endpoints: what the application
    // actually serves is still recorded where the contract checks and the security scan look
    // for it. This is the test that makes the one above a move rather than a deletion.
    const templates = report.apiEndpoints.map(endpoint => endpoint.urlTemplate);

    expect(templates).toContain(`${baseUrl}/api/accounts`);
    expect(templates.some(template => template === `${baseUrl}/api/accounts/{id}`)).toBe(true);
  });
});
