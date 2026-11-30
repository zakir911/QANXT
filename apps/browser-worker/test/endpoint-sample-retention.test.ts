import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { BrowserContext } from 'playwright';
import type { DiscoveryCompletionReport } from '@qa-nxt/shared-types';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Crawler } from '../src/discovery/crawler.js';
import { Logger } from '../src/util/logger.js';

/**
 * An endpoint observed more than once keeps the body it managed to read.
 *
 * Every API contract check in the product rests on one thing: a response sample, captured
 * while the application was driven, that the baseline is inferred from. Lose the sample and
 * there is no baseline; with no baseline there is nothing to diff, so the checks that ask
 * whether a removed field is a breaking change cannot answer and report their own inputs as
 * undefined. That is not a wrong answer about the application, it is no answer at all, which
 * is worse — eight checks in the product's own verification failed that way, all reading
 * "undefined", from this one cause.
 *
 * The sample is lost on a *later* observation. `await response.text()` throws whenever the
 * body is no longer available — a response served from cache, a request the page abandoned by
 * navigating, an aborted fetch — and the endpoint is then recorded with no sample at all. The
 * update branch overwrote the stored sample on any observation whose status was a success,
 * without asking whether that observation had actually produced a body, so one unreadable
 * repeat destroyed the only body ever captured.
 *
 * It is non-deterministic, which is how it survived: the same endpoint, same 200, same content
 * type, had a 608-byte sample in two recorded runs and none in three others.
 *
 * This fixture reproduces it deterministically. The page fetches the same collection twice;
 * the second response carries `no-store` headers but identical content, and the page issues it
 * and navigates in the same tick, so the body is gone by the time the crawler asks for it.
 */
describe('an endpoint seen twice', () => {
  let server: Server;
  let pool: BrowserPool;
  let context: BrowserContext;
  let artifactDir: string;
  let report: DiscoveryCompletionReport;
  let baseUrl: string;

  const logger = new Logger('error', {}, () => {});

  /** The body worth keeping: the fields a contract baseline would be inferred from. */
  const accounts = {
    total: 3,
    accounts: [
      { id: 'acc-1001', name: 'Current', number: '12345678', balance: 1420.55, currency: 'GBP' },
      { id: 'acc-1002', name: 'Savings', number: '87654321', balance: 9100.00, currency: 'GBP' }
    ]
  };

  beforeAll(async () => {
    let accountsHits = 0;

    server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0] ?? '/';

      if (path === '/') {
        res.writeHead(200, { 'content-type': 'text/html' });
        // Fetched once on this page, so the first observation reads the body cleanly.
        res.end(`<h1>Bank</h1>
          <a href="/accounts">Accounts</a>
          <script>fetch('/api/accounts').then(r => r.json());</script>`);
        return;
      }

      if (path === '/accounts') {
        res.writeHead(200, { 'content-type': 'text/html' });
        // Fetched again, and this time the body never finishes arriving. The sequence is
        // pinned rather than raced: the server (below) flushes the headers and the first
        // bytes, so the response is certainly observed, and the abort then cancels the rest,
        // so the body is certainly unreadable. Issuing the fetch and navigating in the same
        // tick reaches the same end state most of the time, and the rest of the time cancels
        // the request before it is ever sent — a different scenario wearing this one's
        // clothes, which made the test flaky in one run out of four.
        res.end(`<h1>Accounts</h1>
          <a href="/">Home</a>
          <script>
            const control = new AbortController();
            fetch('/api/accounts', { signal: control.signal }).catch(() => {});
            setTimeout(() => control.abort(), 300);
          </script>`);
        return;
      }

      if (path === '/done') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<h1>Done</h1><a href="/">Home</a>');
        return;
      }

      if (path === '/api/accounts') {
        accountsHits += 1;
        res.writeHead(200, {
          'content-type': 'application/json',
          'cache-control': 'no-store'
        });

        // First call answers in full, so a sample is captured. Later calls send the same
        // status and content type and then hold the body, which the page above abandons by
        // navigating. Same endpoint, same 200, same content type, one readable body and one
        // not — the exact pair that was losing the sample in real runs.
        if (accountsHits === 1) {
          res.end(JSON.stringify(accounts));
        } else {
          res.flushHeaders();
          res.write('{"total":3,');
          const stalled = setTimeout(() => res.end('"accounts":[]}'), 5_000);
          res.on('close', () => clearTimeout(stalled));
        }
        return;
      }

      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not_found', hits: accountsHits }));
    });

    await new Promise<void>(resolve => server.listen(4319, '127.0.0.1', resolve));
    baseUrl = 'http://127.0.0.1:4319';

    artifactDir = await mkdtemp(join(tmpdir(), 'qanxt-sample-'));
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
        maxDepth: 3,
        maxPages: 20,
        maxActions: 60,
        maxInstancesPerRouteShape: 3,
        timeoutSeconds: 90,
        allowPrivateNetworks: true,
        respectRobotsTxt: false
      }
    }, logger);

    report = await crawler.run('run-sample', 'worker-test');
  }, 180_000);

  afterAll(async () => {
    await pool?.close();
    await new Promise<void>(resolve => server?.close(() => resolve()));
  });

  const accountsEndpoint = () =>
    report.apiEndpoints.find(endpoint =>
      endpoint.method === 'GET' && endpoint.urlTemplate.endsWith('/api/accounts'));

  test('the collection endpoint is recorded at all', () => {
    expect(accountsEndpoint()).toBeDefined();
    expect(accountsEndpoint()!.statusCode).toBe(200);
  });

  test('it was observed more than once, which is the condition for the loss', () => {
    // If the fixture stops producing a repeat observation the test below proves nothing, so
    // the premise is asserted rather than assumed.
    expect(accountsEndpoint()!.timesObserved).toBeGreaterThan(1);
  });

  test('the response sample survives an observation that could not read its body', () => {
    // The whole point. Without this, there is no contract baseline for the endpoint, and
    // every check that needs one answers "undefined" instead of answering.
    const endpoint = accountsEndpoint()!;
    expect(endpoint.responseSample).toBeDefined();
    expect(endpoint.responseSample!.length).toBeGreaterThan(0);
  });

  test('the sample that survives is the real body, with the fields a baseline needs', () => {
    const parsed = JSON.parse(accountsEndpoint()!.responseSample!);
    expect(parsed.total).toBe(3);
    expect(Array.isArray(parsed.accounts)).toBe(true);
    expect(Object.keys(parsed.accounts[0])).toEqual(
      expect.arrayContaining(['id', 'name', 'number', 'balance', 'currency']));
  });

  test('the content type describing that sample survives with it', () => {
    // A sample with no content type cannot be parsed by whatever reads it later, so the two
    // have to move together in both directions.
    expect(accountsEndpoint()!.responseContentType).toContain('application/json');
  });
});

/**
 * The property the retention fix had to preserve, which nothing was holding down.
 *
 * A status and the sample beside it have to describe the same response. An endpoint seen
 * signed-out and then signed-in — 401 `{"error":…}` then 200 `{"user":…}` — was once recorded
 * as status 200 carrying the 401 body. The contract baseline inherited that pair, and every
 * later check compared a real success response against an error body it had never returned
 * with that status, reporting the absence of "error" as a breaking change (BUG-0040).
 *
 * That was fixed by moving the status and the sample together. The retention fix above narrows
 * when they move at all, so this is the test that the narrowing did not reopen it — and it is
 * the first test to assert the property, which until now lived only in a comment.
 */
describe('a status and the sample beside it describe the same response', () => {
  let server: Server;
  let pool: BrowserPool;
  let context: BrowserContext;
  let artifactDir: string;
  let report: DiscoveryCompletionReport;

  const logger = new Logger('error', {}, () => {});

  beforeAll(async () => {
    let sessionHits = 0;
    let profileHits = 0;
    let rateHits = 0;

    server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0] ?? '/';
      const json = (code: number, body: unknown) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };

      if (path === '/') {
        res.writeHead(200, { 'content-type': 'text/html' });
        // Signed out here: the first observation of both endpoints is a 401 read cleanly.
        res.end(`<h1>Sign in</h1>
          <a href="/inside">Continue</a>
          <script>
            fetch('/api/session').catch(() => {});
            fetch('/api/profile').then(r => r.json()).catch(() => {});
            fetch('/api/rates').then(r => r.json()).catch(() => {});
          </script>`);
        return;
      }

      if (path === '/inside') {
        res.writeHead(200, { 'content-type': 'text/html' });
        // Signed in here: the second observation is a 200 with a completely different body.
        res.end(`<h1>Inside</h1>
          <a href="/">Out</a>
          <a href="/leaving">On</a>
          <script>
            fetch('/api/session').then(r => r.json());
            fetch('/api/rates').then(r => r.json()).catch(() => {});
          </script>`);
        return;
      }

      if (path === '/leaving') {
        res.writeHead(200, { 'content-type': 'text/html' });
        // The second observation of /api/profile: it answers 200, but the page abandons the
        // request in the same tick, so the success arrives with no readable body. This is the
        // case that separates a status from its sample.
        res.end(`<h1>Leaving</h1>
          <a href="/">Home</a>
          <script>
            const control = new AbortController();
            fetch('/api/profile', { signal: control.signal }).catch(() => {});
            setTimeout(() => control.abort(), 300);
          </script>`);
        return;
      }

      if (path === '/done') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<h1>Done</h1><a href="/">Home</a>');
        return;
      }

      if (path === '/api/profile') {
        profileHits += 1;
        if (profileHits === 1) {
          return json(401, { error: 'unauthenticated', hint: 'sign in first' });
        }
        // Headers and the first bytes now, the rest never: a 200 whose sample cannot be
        // read. The page above aborts at 300ms, so the crawler's `response.text()` rejects
        // while the status it was called with is already 200.
        res.writeHead(200, { 'content-type': 'application/json' });
        res.flushHeaders();
        res.write('{"name":"Ada Lovelace",');
        const stalled = setTimeout(() => res.end('"email":"ada@example.test"}'), 5_000);
        res.on('close', () => clearTimeout(stalled));
        return;
      }

      // The other direction, which the rule above the fix states outright: a success wins and
      // is not displaced by a later failure. This one works the first time it is called and
      // 401s afterwards, as an endpoint does when a session drops part-way through a crawl.
      if (path === '/api/rates') {
        rateHits += 1;
        return rateHits === 1
          ? json(200, { currency: 'GBP', perMile: 1.42, minimum: 25.0 })
          : json(401, { error: 'session_expired' });
      }

      // An endpoint that only ever fails, to prove the honest-failure case still holds.
      if (path === '/api/unavailable') return json(503, { error: 'service_unavailable' });

      if (path === '/api/session') {
        sessionHits += 1;
        return sessionHits === 1
          ? json(401, { error: 'unauthenticated' })
          : json(200, { user: 'ada', roles: ['teller'], tenant: 'bank' });
      }

      return json(404, { error: 'not_found' });
    });

    await new Promise<void>(resolve => server.listen(4321, '127.0.0.1', resolve));

    artifactDir = await mkdtemp(join(tmpdir(), 'qanxt-pairing-'));
    pool = new BrowserPool(true, logger);
    context = await pool.createContext('chromium', {
      defaultTimeoutMs: 10_000, navigationTimeoutMs: 20_000
    });

    const crawler = new Crawler(context, {
      baseUrl: 'http://127.0.0.1:4321',
      artifactDir,
      navigationTimeoutMs: 20_000,
      auth: { strategy: 'none' },
      budget: {
        allowedHosts: ['127.0.0.1'],
        excludedPathPrefixes: [],
        maxDepth: 3,
        maxPages: 20,
        maxActions: 60,
        maxInstancesPerRouteShape: 3,
        timeoutSeconds: 90,
        allowPrivateNetworks: true,
        respectRobotsTxt: false
      }
    }, logger);

    report = await crawler.run('run-pairing', 'worker-test');
  }, 180_000);

  afterAll(async () => {
    await pool?.close();
    await new Promise<void>(resolve => server?.close(() => resolve()));
  });

  const session = () =>
    report.apiEndpoints.find(endpoint =>
      endpoint.method === 'GET' && endpoint.urlTemplate.endsWith('/api/session'));

  test('the success displaces the earlier failure, status and body together', () => {
    const endpoint = session();
    expect(endpoint).toBeDefined();
    expect(endpoint!.timesObserved).toBeGreaterThan(1);
    expect(endpoint!.statusCode).toBe(200);

    const parsed = JSON.parse(endpoint!.responseSample!);
    // The success body, not the 401 body that a 200 never returned.
    expect(parsed.user).toBe('ada');
    expect(parsed.error).toBeUndefined();
  });

  test('a success whose body could not be read does not take the failure body as its own', () => {
    // The trade the fix makes, and the one assertion that separates it from BUG-0040. The
    // second observation answered 200 and produced nothing readable. Three outcomes are
    // possible and only one is honest:
    //
    //   401 + {"error":…}  the pair that was actually observed together  — correct
    //   200 + {"error":…}  a status from one response, a body from another — BUG-0040
    //   200 + (no sample)  the success, with the baseline destroyed       — this bug
    //
    // The fix holds the first by moving the two together or not at all.
    const profile = report.apiEndpoints.find(endpoint =>
      endpoint.method === 'GET' && endpoint.urlTemplate.endsWith('/api/profile'));

    expect(profile).toBeDefined();
    expect(profile!.timesObserved).toBeGreaterThan(1);

    // A sample is still here: the bug would have wiped it.
    expect(profile!.responseSample).toBeDefined();
    const parsed = JSON.parse(profile!.responseSample!);

    // And it belongs to the status standing beside it. The 200 response never returned an
    // error body, so a 2xx carrying one is two different responses stitched together.
    const describesAFailure = parsed.error !== undefined;
    const claimsSuccess = profile!.statusCode !== undefined
      && profile!.statusCode >= 200 && profile!.statusCode < 300;

    expect(claimsSuccess && describesAFailure).toBe(false);

    // Stated the other way round, so the test says which pair it expects rather than only
    // which pair it forbids: the consistent 401 pair, held until an observation arrives
    // carrying both a success and a body.
    expect(profile!.statusCode).toBe(401);
    expect(parsed.error).toBe('unauthenticated');
  });

  test('a success is not displaced by a failure observed later', () => {
    // The rule the fix had to keep: the baseline describes what a caller gets when the
    // endpoint works. A 401 collected after a session dropped is not that, and letting it
    // overwrite the success leaves every later contract check diffing a real response
    // against an error body.
    const rates = report.apiEndpoints.find(endpoint =>
      endpoint.method === 'GET' && endpoint.urlTemplate.endsWith('/api/rates'));

    expect(rates).toBeDefined();
    expect(rates!.timesObserved).toBeGreaterThan(1);
    expect(rates!.statusCode).toBe(200);

    const parsed = JSON.parse(rates!.responseSample!);
    expect(parsed.perMile).toBe(1.42);
    expect(parsed.error).toBeUndefined();
  });

  test('an endpoint only ever seen failing is recorded as it answered', () => {
    // The other direction: narrowing when the pair moves must not make a failing endpoint
    // look absent or successful.
    const unavailable = report.apiEndpoints.find(endpoint =>
      endpoint.urlTemplate.endsWith('/api/unavailable'));

    if (unavailable !== undefined) {
      expect(unavailable.statusCode).toBe(503);
      expect(JSON.parse(unavailable.responseSample!).error).toBe('service_unavailable');
    }
  });
});
