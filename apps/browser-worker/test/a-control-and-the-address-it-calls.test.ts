/**
 * The address a pressed control was followed by, recorded against the control.
 *
 * Half of an authorization fact, and the half that is invisible in markup. A button with a
 * JavaScript click handler names no endpoint anywhere in the document: clinic-spa's Cancel is
 * `<button data-testid="cancel-apt-1">Cancel</button>` and the address it POSTs to exists only
 * inside a listener. So a check reading the screen cannot say which address a control is for,
 * however carefully it reads, and `authz.readonly`'s rule — *a control one account is shown and
 * another is not is the application declaring the route restricted* — had nothing to join the
 * two halves with.
 *
 * Server-rendered and unauthenticated on purpose: this asserts the join alone, with no session
 * probe and no second account in the way. The per-account half is a separate question and is
 * NOT claimed by this file.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Crawler } from '../src/discovery/crawler.js';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import type { BrowserContext } from 'playwright';
import type { DiscoveryReport } from '@qa-nxt/shared-types';

function appWithAHandlerButton(): Promise<{ baseUrl: string; server: Server }> {
  const server = createServer((request, response) => {
    const path = (request.url ?? '/').split('?')[0];
    if (path === '/api/appointments/apt-1/cancel' && request.method === 'POST') {
      request.resume();
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"cancelled":true}');
      return;
    }
    if (path === '/api/appointments') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('[{"id":"apt-1"}]');
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(`<!doctype html><title>Schedule</title>
      <h1>Schedule</h1>
      <p>A. Patient — booked</p>
      <button data-testid="cancel-apt-1">Cancel</button>
      <script>
        // Fetched by the page itself, before anything is pressed. The control case below
        // depends on this existing: an address the application asks for on its own must carry
        // no attribution.
        fetch('/api/appointments');
        document.querySelector('[data-testid="cancel-apt-1"]').addEventListener('click', () => {
          fetch('/api/appointments/apt-1/cancel', { method: 'POST' });
        });
      </script>`);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    resolve({ baseUrl: `http://127.0.0.1:${address.port}`, server });
  }));
}

describe('a control and the address it calls', () => {
  let pool: BrowserPool | undefined;
  let context: BrowserContext | undefined;
  let app: { baseUrl: string; server: Server } | undefined;
  let artifactDir = '';
  let report: DiscoveryReport;

  beforeAll(async () => {
    app = await appWithAHandlerButton();
    artifactDir = await mkdtemp(join(tmpdir(), 'qanxt-join-'));
    pool = new BrowserPool({ maxContexts: 1 }, new Logger('error', {}, () => {}));
    context = await pool.createContext('chromium', {
      defaultTimeoutMs: 10_000, navigationTimeoutMs: 20_000
    });
    const crawler = new Crawler(context, {
      baseUrl: app.baseUrl,
      artifactDir,
      navigationTimeoutMs: 20_000,
      auth: { strategy: 'none' },
      budget: {
        allowedHosts: ['127.0.0.1'], excludedPathPrefixes: [],
        maxDepth: 2, maxPages: 4, maxActions: 20, maxInstancesPerRouteShape: 3,
        timeoutSeconds: 90, allowPrivateNetworks: true, respectRobotsTxt: false,
        // Pressing it is the only way to see what it calls, which is why clinic-spa needs
        // this authorisation and defect 81 records that it does.
        interactionMode: 'interactive', allowStateChangingClicks: true
      }
    }, new Logger('error', {}, () => {}));
    report = await crawler.run('run-under-test', 'worker-test');
  }, 180_000);

  afterAll(async () => {
    await pool?.close();
    await new Promise<void>(resolve => app?.server.close(() => resolve()));
    if (artifactDir) await rm(artifactDir, { recursive: true, force: true });
  });

  it('attributes the cancel address to the control named Cancel', () => {
    const cancel = report.apiEndpoints.find(endpoint =>
      endpoint.method === 'POST' && endpoint.urlTemplate.includes('/cancel'));

    expect(cancel, `seen: ${report.apiEndpoints.map(e => `${e.method} ${e.urlTemplate}`).join(', ')}`)
      .toBeDefined();
    expect(cancel!.triggeredByControl?.accessibleName).toBe('Cancel');
    expect(cancel!.triggeredByControl?.onNormalizedUrl).toBeTruthy();
  });

  it('does not attribute an address the application fetched on its own', () => {
    // The paired acceptance case, and the one that matters here: an attribution that might be
    // wrong is worse than none, because a privilege claim rests on it. `/api/appointments` is
    // fetched by the page itself before anything is pressed, so it must carry no control.
    //
    // This is the case I have chosen badly three times today, so it is chosen by what the
    // mutation would break: dropping the "already seen" guard attributes whatever was in
    // flight to whichever control happened to be pressed first.
    const list = report.apiEndpoints.find(endpoint =>
      endpoint.method === 'GET' && endpoint.urlTemplate.endsWith('/api/appointments'));

    expect(list, `seen: ${report.apiEndpoints.map(e => `${e.method} ${e.urlTemplate}`).join(', ')}`)
      .toBeDefined();
    expect(list!.triggeredByControl).toBeUndefined();
  });
});
