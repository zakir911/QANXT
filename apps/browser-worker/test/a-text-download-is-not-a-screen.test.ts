import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { BrowserContext } from 'playwright';
import type { DiscoveryCompletionReport } from '@qa-nxt/shared-types';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Crawler, isFileServed, isScreenContentType } from '../src/discovery/crawler.js';
import { Logger } from '../src/util/logger.js';

/**
 * A response that is not HTML is not a screen, whatever the browser draws for it.
 *
 * The demo bank's statement download answers `text/plain`. Chromium renders a text file inside
 * a document of its own making, so discovery filed it as a page, the page designer gave it a
 * full suite — three screen sizes, colour, accessibility — and the accessibility test failed:
 * "Documents must have a <title>" and "<html> must have a lang attribute", about the wrapper
 * the browser put round a file, recorded as the application's fault.
 *
 * JSON already had this rule (defect 98). The paired half matters as much: a response that does
 * not say what it is stays a screen, because a navigation inside a single-page application has
 * no response of its own to read a type from.
 */
describe('a download that is not a page', () => {
  let server: Server;
  let pool: BrowserPool;
  let context: BrowserContext;
  let artifactDir: string;
  let report: DiscoveryCompletionReport;

  const logger = new Logger('error', {}, () => {});

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0] ?? '/';
      if (path === '/') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<html lang="en"><title>Bank</title><h1>Bank</h1>
          <a href="/statements/stm-1/download">Download statement</a>
          <a href="/help">Help</a>
          <a href="/legacy">Legacy screen</a>
          <a href="/moved">Old report</a>`);
        return;
      }
      if (path === '/statements/stm-1/download') {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Northwind statement 2026-11\nOpening 100.00\nClosing 80.00');
        return;
      }
      // Spelled the way some servers spell it, to show the rule reads the type and not a string.
      if (path === '/help') {
        res.writeHead(200, { 'content-type': 'Text/HTML; Charset=UTF-8' });
        res.end('<html lang="en"><title>Help</title><h1>Help</h1><a href="/">Home</a>');
        return;
      }
      // No content type at all. A screen unless something says otherwise.
      if (path === '/legacy') {
        res.writeHead(200);
        res.end('<h1>Legacy screen</h1><a href="/">Home</a>');
        return;
      }
      // A broken link the application published, answered the way several frameworks answer
      // one: in plain text.
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not Found');
    });
    await new Promise<void>(resolve => server.listen(4324, '127.0.0.1', resolve));

    artifactDir = await mkdtemp(join(tmpdir(), 'qanxt-text-download-'));
    pool = new BrowserPool(true, logger);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 10_000, navigationTimeoutMs: 20_000 });

    const crawler = new Crawler(context, {
      baseUrl: 'http://127.0.0.1:4324',
      artifactDir,
      navigationTimeoutMs: 20_000,
      auth: { strategy: 'none' },
      budget: {
        allowedHosts: ['127.0.0.1'], excludedPathPrefixes: [], maxDepth: 3, maxPages: 20, maxActions: 60,
        maxInstancesPerRouteShape: 4, timeoutSeconds: 120, allowPrivateNetworks: true, respectRobotsTxt: false
      }
    }, logger);

    report = await crawler.run('run-text-download', 'worker-test');
  }, 180_000);

  afterAll(async () => {
    await pool?.close();
    await new Promise<void>(resolve => server?.close(() => resolve()));
    if (artifactDir) await rm(artifactDir, { recursive: true, force: true });
  });

  test('a plain-text download is not in the page list', () => {
    expect(report.pages.map(page => page.route)).not.toContain('/statements/stm-1/download');
  });

  test('it is on the API surface instead, with what it answered', () => {
    // Kept off the screens is half of it. Dropped altogether, an authenticated download of a
    // record by its reference would reach no check at all, and that is the shape of a
    // statement one customer can fetch for another.
    const endpoint = report.apiEndpoints.find(e => e.sampleUrl.includes('/statements/stm-1/download'));

    expect(endpoint).toBeDefined();
    expect(endpoint!.method).toBe('GET');
    expect(endpoint!.responseContentType).toContain('text/plain');
    expect(endpoint!.responseSample).toContain('Opening 100.00');
  });

  test('it carries the screen whose link led to it', () => {
    // The download names a statement and no account. The screen that linked to it is the one
    // evidence of whose statement it is, and recording the download as its own witness — the
    // address it already is — gave the security scan nothing to read that from.
    const endpoint = report.apiEndpoints.find(e => e.sampleUrl.includes('/statements/stm-1/download'));
    const home = report.pages.find(page => page.route === '/');

    expect(home).toBeDefined();
    expect(endpoint!.triggeredByNormalizedUrl).toBe(home!.normalizedUrl);
  });

  test('the exploration log says what it was and where it went', () => {
    expect(report.progressLog).toContain('answered text/plain, not a page, so it is recorded as an endpoint');
  });

  test('HTML is a screen however the server spells its type', () => {
    expect(report.pages.find(page => page.route === '/help')?.kind).not.toBe('document');
    expect(report.pages.map(page => page.route)).toContain('/help');
  });

  test('a response that does not say what it is stays a screen', () => {
    expect(report.pages.map(page => page.route)).toContain('/legacy');
  });

  test('a broken link answered in plain text is still a page, so it can be reported', () => {
    // The paired refusal. Treating every non-HTML response as a file would quietly delete the
    // broken links a report exists to name, on any application whose 404 is text/plain.
    const moved = report.pages.find(page => page.route === '/moved');

    expect(moved).toBeDefined();
    expect(moved!.httpStatus).toBe(404);
  });

  test('the rule itself, read on its own', () => {
    expect(isScreenContentType(undefined)).toBe(true);
    expect(isScreenContentType('')).toBe(true);
    expect(isScreenContentType('text/html; charset=utf-8')).toBe(true);
    expect(isScreenContentType('application/xhtml+xml')).toBe(true);
    expect(isScreenContentType('text/plain')).toBe(false);
    expect(isScreenContentType('application/pdf')).toBe(false);
    expect(isScreenContentType('image/png')).toBe(false);
    expect(isFileServed('text/plain', 200)).toBe(true);
    expect(isFileServed('text/plain', 404)).toBe(false);
    expect(isFileServed('application/json', 200)).toBe(false);
    expect(isFileServed(undefined, 200)).toBe(false);
  });
});
