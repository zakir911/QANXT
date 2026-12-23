import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Crawler } from '../src/discovery/crawler.js';
import { Logger } from '../src/util/logger.js';

/**
 * FUN-008: a control that is pressed and does nothing — no navigation, no request, no change
 * to the page, no dialog, no new tab — is named for review as a possible dead control.
 *
 * One page with a dead button and one control of each kind that does something, each of which
 * must stay off the list: one that only changes the page, one that only sends a request, one
 * that only opens a dialog, one that opens a tab, and the submit of a required field left
 * empty, which the browser holds back and which is the browser working.
 */
const PAGE = `<!doctype html><html><head><title>Tools</title></head><body>
<h1>Tools</h1>
<button type="button" id="dead">Refresh totals</button>
<button type="button" id="toggle" onclick="document.getElementById('panel').hidden = !document.getElementById('panel').hidden">Show details</button>
<div id="panel" hidden>Details</div>
<button type="button" id="ping" onclick="fetch('/api/ping')">Check status</button>
<button type="button" id="alert" onclick="alert('Saved')">Explain</button>
<button type="button" id="tab" onclick="window.open('/', '_blank')">Open help</button>
<form method="get" action="/search" novalidate-not><input name="q" required aria-label="Query" pattern="zzz-[0-9]{9}"><button type="submit" id="go">Search</button></form>
</body></html>`;

describe('a pressed control that does nothing is named for review', () => {
  let server: Server;
  let baseUrl: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let artifactDir: string;
  const logger = new Logger('error', {}, () => {});

  beforeAll(async () => {
    server = createServer((request, response) => {
      const path = (request.url ?? '/').split('?')[0]!;
      if (path === '/api/ping') { response.writeHead(200, { 'content-type': 'application/json' }); response.end('{"ok":true}'); return; }
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(path === '/' ? PAGE : '<!doctype html><title>Other</title><h1>Other</h1>');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    artifactDir = await mkdtemp(join(tmpdir(), 'qanxt-dead-'));
    pool = new BrowserPool(true, logger);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 8000, navigationTimeoutMs: 15_000 });
  }, 120_000);

  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise<void>(resolve => server?.close(() => resolve()));
    if (artifactDir) await rm(artifactDir, { recursive: true, force: true });
  });

  test('only the button that does nothing is listed', async () => {
    const crawler = new Crawler(context, {
      baseUrl: `${baseUrl}/`, artifactDir, navigationTimeoutMs: 15_000, auth: { strategy: 'none' },
      budget: {
        allowedHosts: ['127.0.0.1'], excludedPathPrefixes: [], maxDepth: 1, maxPages: 5, maxActions: 100,
        maxInstancesPerRouteShape: 3, timeoutSeconds: 90, allowPrivateNetworks: true, respectRobotsTxt: false,
        interactionMode: 'interactive', allowStateChangingClicks: true, seedUrls: [], useSitemap: false
      } as never
    }, logger);
    const report = await crawler.run(`run-${Math.random().toString(36).slice(2)}`, 'worker-test');
    const line = report.progressLog.split('\n').find(l => /did nothing observable/.test(l)) ?? '';
    expect(line).toMatch(/1 control was pressed and did nothing observable/);
    expect(line).toContain('"Refresh totals" on /');
    for (const alive of ['Show details', 'Check status', 'Explain', 'Open help', 'Search']) expect(line).not.toContain(alive);
    // Pressed, so its absence above is a verdict and not a control the crawl never reached.
    for (const pressed of ['Refresh totals', 'Show details', 'Check status', 'Explain', 'Open help']) {
      expect(report.progressLog).not.toMatch(new RegExp(`Did not click "${pressed}"`));
    }
  }, 120_000);
});
