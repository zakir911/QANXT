import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DiscoveryCompletionReport } from '@qa-nxt/shared-types';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Crawler } from '../src/discovery/crawler.js';
import { Logger } from '../src/util/logger.js';

/**
 * The route-shape cap was eating the last step of every wizard, and the last step is the one
 * that matters.
 *
 * The cap stops a list of a thousand records becoming a thousand near-identical page nodes,
 * and it counts instances of a route shape. A wizard spread across addresses is frequently
 * one route shape with a different step in the query — `/payments/transfer`, `?step=1`,
 * `?step=2`, `?step=3` — so all four count against one allowance, and the default allowance
 * is three.
 *
 * Measured on the live banking lab rather than reasoned about: the crawl mapped
 * `/payments/transfer`, `?step=1` and `?step=2`, recorded that submitting step two led to
 * `?step=3`, and then **skipped step three** — the confirmation screen, where the amount and
 * the payee are shown back and where seventeen of that target's thirty-four planted defects
 * live. The exploration log said so, which is the honest part, and nothing else did.
 *
 * A page you can only reach by completing a form is not another row of a listing, so it gets
 * its own small allowance. Both halves are asserted here: the flow is followed past three,
 * and a listing of records is still capped.
 */
describe('a wizard spread across one route shape', () => {
  let server: Server;
  let pool: BrowserPool;
  let artifactDir: string;
  let base: string;

  const logger = new Logger('error', {}, () => {});

  const page = (title: string, body: string) =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      const path = url.pathname;
      res.writeHead(200, { 'content-type': 'text/html' });

      // A five-step flow at one address, each step reached only by submitting the one before.
      if (path === '/flow') {
        const step = Number(url.searchParams.get('step') ?? 1);
        if (step >= 5) return res.end(page('Done', '<h1>All done</h1><p>Step 5 of 5</p>'));
        return res.end(page(`Step ${step}`, `<h1>Step ${step} of 5</h1>
          <form method="get" action="/flow">
            <input type="hidden" name="step" value="${step + 1}">
            <label for="f">Field ${step}</label><input id="f" name="f${step}" required>
            <button type="submit">Continue</button>
          </form>`));
      }

      // An ordinary listing of records, reached by links: still capped.
      if (path === '/records') {
        return res.end(page('Records', Array.from({ length: 8 }, (_, i) =>
          `<a href="/records/${i + 1}">Record ${i + 1}</a>`).join(' ')));
      }
      if (path.startsWith('/records/')) {
        return res.end(page('Record', `<h1>Record ${path.split('/')[2]}</h1>`));
      }

      return res.end(page('Home', '<a href="/flow">Start the flow</a> <a href="/records">Records</a>'));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    pool = new BrowserPool(true, logger);
    artifactDir = await mkdtemp(join(tmpdir(), 'qanxt-wizard-cap-'));
  }, 120_000);

  afterAll(async () => {
    await pool?.close();
    if (artifactDir) await rm(artifactDir, { recursive: true, force: true });
    await new Promise<void>(resolve => server?.close(() => resolve()));
  });

  let report: DiscoveryCompletionReport;

  test('the flow is followed past the cap and the listing is still capped', async () => {
    const context = await pool.createContext('chromium', { defaultTimeoutMs: 8000, navigationTimeoutMs: 15_000 });
    const crawler = new Crawler(context, {
      baseUrl: `${base}/`,
      artifactDir,
      navigationTimeoutMs: 15_000,
      auth: { strategy: 'none' },
      budget: {
        allowedHosts: ['127.0.0.1'], excludedPathPrefixes: [], maxDepth: 6, maxPages: 60, maxActions: 60,
        // Three, the default, and the number the banking lab was losing step three to.
        maxInstancesPerRouteShape: 3,
        timeoutSeconds: 180, allowPrivateNetworks: true, respectRobotsTxt: false,
        interactionMode: 'navigation', allowStateChangingClicks: false, seedUrls: [], useSitemap: false
      } as never
    }, logger);
    report = await crawler.run('wizard-cap', 'worker-test');
    await context.close().catch(() => undefined);

    const steps = report.pages
      .map(p => new URL(p.url).searchParams.get('step'))
      .filter((step): step is string => step !== null)
      .sort();

    expect(steps.length, `flow steps mapped: ${steps.join(', ')}`).toBeGreaterThan(3);
    expect(steps).toContain('5');

    const records = report.pages.filter(p => /\/records\/\d+$/.test(new URL(p.url).pathname));
    expect(records.length, 'a listing of records is still capped: it is reached by links, not by submitting')
      .toBeLessThanOrEqual(3);
  }, 180_000);

  test('each step of the flow records where submitting it led', async () => {
    // The join the designer builds its prologue from. An observation, never an inference:
    // the form's action and hidden fields say where the request goes, and only the
    // application says where the user ends up.
    const withTransitions = report.pages
      .flatMap(p => p.forms ?? [])
      .filter(form => typeof form.submittingLedTo === 'string' && form.submittingLedTo.length > 0);

    expect(withTransitions.length).toBeGreaterThanOrEqual(3);
    for (const form of withTransitions) {
      expect(form.submittingLedTo).toMatch(/step=\d/);
    }
  }, 30_000);
});
