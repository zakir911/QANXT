import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DiscoveryCompletionReport } from '@qa-nxt/shared-types';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Crawler } from '../src/discovery/crawler.js';
import { Logger } from '../src/util/logger.js';

/**
 * A twelve-page journey is mapped to its last page, in both shapes journeys are built in.
 *
 * Measured on `test-lab/long-journey` before this: discovery mapped **three of its twenty-four
 * journey pages**. Four limits, each enough on its own:
 *
 * - every step counted as one level deeper, and the default depth is three;
 * - the per-shape allowance for steps was six, so `?step=7` onwards was skipped;
 * - the filler typed `1` into every number and read no pattern, so a minimum of 1,000 and an
 *   eight-digit company number were refused by the browser and Continue did nothing;
 * - a POST step was never filled, so a journey that saves each page and redirects to the next
 *   was its first page alone — and a required checkbox was never ticked at all, because its
 *   value reads "on" before anyone touches it.
 *
 * The server here does what the lab's does: a later page opened before the ones ahead of it
 * were completed redirects to the first, so a page is only mapped if the flow really was driven.
 */
describe('a long journey', () => {
  let server: Server;
  let pool: BrowserPool;
  let artifactDir: string;
  let base: string;
  const logger = new Logger('error', {}, () => {});

  const STEPS = 12;
  const PAGES = ['business', 'contact', 'address', 'ownership', 'trading', 'turnover',
    'banking', 'premises', 'references', 'insurance', 'consents', 'review'];
  const sessions = new Map<string, { loan: number; onboard: number }>();

  /** What each loan step asks for: the shapes the filler used to get wrong. */
  const loanField = (n: number) => [
    '<input name="name" maxlength="80" required>',
    '<input name="company" pattern="[0-9]{8}" required>',
    '<input type="email" name="email" required>',
    '<input type="tel" name="phone" pattern="[0-9 +]{7,15}" required>',
    '<input type="number" name="amount" min="1000" max="500000" required>',
    '<select name="purpose" required><option value="">Choose</option><option>Equipment</option></select>',
    '<input type="date" name="start" required>',
    '<input type="number" name="term" min="12" max="360" required>',
    '<input type="number" name="turnover" min="0" required>',
    '<textarea name="collateral" required></textarea>',
    '<input name="guarantor" required>',
    '<input type="checkbox" name="declaration" required>'
  ][n - 1];

  const valid = (n: number, q: URLSearchParams) => {
    const v = [...q.entries()].find(([k]) => k !== 'step' && k !== 'go')?.[1] ?? '';
    if (n === 2) return /^\d{8}$/.test(v);
    if (n === 5) return Number(v) >= 1000;
    if (n === 8) return Number(v) >= 12;
    return v !== '';
  };

  const html = (title: string, body: string) =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><main>${body}</main></body></html>`;

  const body = (req: IncomingMessage) => new Promise<URLSearchParams>(resolve => {
    let data = '';
    req.on('data', chunk => { data += chunk; });
    req.on('end', () => resolve(new URLSearchParams(data)));
  });

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      let sid = /sid=(\w+)/.exec(req.headers.cookie ?? '')?.[1];
      const headers: Record<string, string> = { 'content-type': 'text/html' };
      if (!sid || !sessions.has(sid)) {
        sid = Math.random().toString(36).slice(2);
        sessions.set(sid, { loan: 0, onboard: 0 });
        headers['set-cookie'] = `sid=${sid}; Path=/`;
      }
      const s = sessions.get(sid)!;
      const go = (to: string, status = 302) => { res.writeHead(status, { ...headers, location: to }); res.end(); };

      if (url.pathname === '/loan') {
        const n = Number(url.searchParams.get('step') ?? 1);
        if (n > s.loan + 1) return go('/loan?step=1');
        if (url.searchParams.get('go') === '1' && n < STEPS && valid(n, url.searchParams)) {
          s.loan = Math.max(s.loan, n);
          return go(`/loan?step=${n + 1}`);
        }
        res.writeHead(200, headers);
        return res.end(html(`Step ${n}`, `<h1>Loan application</h1><p>Step ${n} of ${STEPS}</p>
          <form method="get" action="/loan"><input type="hidden" name="step" value="${n}"><input type="hidden" name="go" value="1">
          <label>Answer ${loanField(n)}</label><button type="submit">Continue</button></form>`));
      }

      const named = /^\/onboard\/(\w+)$/.exec(url.pathname);
      if (named) {
        const i = PAGES.indexOf(named[1]!);
        if (i < 0 || i > s.onboard) return go('/onboard/business');
        if (req.method === 'POST' && i < PAGES.length - 1) {
          const form = await body(req);
          if ((form.get('answer') ?? '') !== '') {
            s.onboard = Math.max(s.onboard, i + 1);
            return go(`/onboard/${PAGES[i + 1]}`, 303);
          }
        }
        res.writeHead(200, headers);
        const field = i === 10 ? '<input type="checkbox" name="answer" required>'
          : i === 7 ? '<input type="radio" name="answer" value="Owned" required><input type="radio" name="answer" value="Leased" required>'
          : '<input name="answer" required>';
        return res.end(html(PAGES[i]!, `<h1>Onboarding</h1><p class="progress">Page ${i + 1} of ${PAGES.length}</p>
          <form method="post" action="/onboard/${PAGES[i]}"><label>Answer ${i === PAGES.length - 1 ? '' : field}</label>
          <button type="submit">Save and continue</button></form>`));
      }

      // A "create" form that posts and redirects to the record it made: a transition, and not a
      // flow, because nothing calls it a step.
      if (url.pathname === '/notes/new') {
        if (req.method === 'POST') return go('/notes/7', 303);
        res.writeHead(200, headers);
        return res.end(html('New note', '<h1>New note</h1><form method="post"><label>Text <input name="text" required></label><button type="submit">Create</button></form>'));
      }
      if (url.pathname === '/notes/7') { res.writeHead(200, headers); return res.end(html('Note', '<h1>Note 7</h1>')); }

      res.writeHead(200, headers);
      res.end(html('Home', '<a href="/loan?step=1">Loan</a> <a href="/onboard/business">Onboarding</a> <a href="/notes/new">New note</a>'));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, logger);
    artifactDir = await mkdtemp(join(tmpdir(), 'qanxt-long-journey-'));
  }, 120_000);

  afterAll(async () => {
    await pool?.close();
    if (artifactDir) await rm(artifactDir, { recursive: true, force: true });
    await new Promise<void>(resolve => server?.close(() => resolve()));
  });

  const crawl = async (allowStateChangingClicks: boolean) => {
    const context = await pool.createContext('chromium', { defaultTimeoutMs: 8000, navigationTimeoutMs: 15_000 });
    const crawler = new Crawler(context, {
      baseUrl: `${base}/`,
      artifactDir,
      navigationTimeoutMs: 15_000,
      auth: { strategy: 'none' },
      budget: {
        // The product's defaults: depth three, three pages per route shape.
        allowedHosts: ['127.0.0.1'], excludedPathPrefixes: [], maxDepth: 3, maxPages: 80, maxActions: 200,
        maxInstancesPerRouteShape: 3,
        timeoutSeconds: 240, allowPrivateNetworks: true, respectRobotsTxt: false,
        interactionMode: 'navigation', allowStateChangingClicks, seedUrls: [], useSitemap: false
      } as never
    }, logger);
    const report = await crawler.run(`long-journey-${allowStateChangingClicks}`, 'worker-test');
    await context.close().catch(() => undefined);
    return report;
  };

  const loanSteps = (report: DiscoveryCompletionReport) => [...new Set(report.pages
    .filter(p => new URL(p.url).pathname === '/loan')
    .map(p => Number(new URL(p.url).searchParams.get('step') ?? 1)))].sort((a, b) => a - b);

  const onboardPages = (report: DiscoveryCompletionReport) => PAGES.filter(slug =>
    report.pages.some(p => new URL(p.url).pathname === `/onboard/${slug}`));

  let authorised: DiscoveryCompletionReport;

  test('with interaction authorised, every page of both journeys is mapped', async () => {
    authorised = await crawl(true);

    expect(loanSteps(authorised), 'loan steps mapped').toEqual(Array.from({ length: STEPS }, (_, i) => i + 1));
    expect(onboardPages(authorised), 'onboarding pages mapped').toEqual(PAGES);
  }, 240_000);

  test('each step records where completing it led, and how', async () => {
    const forms = authorised.pages.flatMap(p => (p.forms ?? []).map(form => ({ url: p.url, form })));

    for (let n = 1; n < STEPS; n++) {
      const step = forms.find(({ url, form }) => new URL(url).pathname === '/loan'
        && new URL(url).searchParams.get('step') === String(n) && form.submittingLedTo);
      expect(step?.form.submittingLedTo, `loan step ${n}`).toBe(`${base}/loan?step=${n + 1}`);
      expect(step?.form.submittingLedToBy, `loan step ${n}`).toBe('get');
    }
    for (let i = 0; i < PAGES.length - 1; i++) {
      const page = forms.find(({ url }) => new URL(url).pathname === `/onboard/${PAGES[i]}`);
      expect(page?.form.submittingLedTo, `onboarding page ${PAGES[i]}`).toBe(`${base}/onboard/${PAGES[i + 1]}`);
      expect(page?.form.submittingLedToBy, `onboarding page ${PAGES[i]}`).toBe('post-redirect');
    }
  }, 30_000);

  test('a form that posts and redirects without calling itself a step is not recorded as one', async () => {
    const create = authorised.pages.find(p => new URL(p.url).pathname === '/notes/new')?.forms?.[0];
    expect(create, 'the create form was mapped').toBeDefined();
    expect(create!.submittingLedTo).toBeUndefined();
  }, 30_000);

  test('without the authorisation, a POST step is never filled and the GET journey is still mapped whole', async () => {
    // The paired half: the permission is what lets a POST be filled and pressed. The GET
    // journey needs none, because a GET submits nothing the application stores.
    const unauthorised = await crawl(false);

    expect(loanSteps(unauthorised)).toEqual(Array.from({ length: STEPS }, (_, i) => i + 1));
    expect(onboardPages(unauthorised)).toEqual(['business']);
  }, 240_000);
});
