import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { EvidenceCollector } from '../src/execution/evidence-collector.js';
import { SecretMasker } from '../src/security/masker.js';
import { Logger } from '../src/util/logger.js';
import { assertRequests, OracleError, type Observations } from '../src/execution/form-oracles.js';

/**
 * A scripted form saved with the network down, then retried once it is back (NEG-030).
 * `queues` keeps the failed attempt and sends it again on reconnecting, so the retry makes a
 * second record; its twin reports the failure and keeps nothing.
 */
const form = (queues: boolean) => `<!doctype html><title>t</title>
  <form id="f"><label>Name <input name="name" value="Ada"></label><button>Save</button></form><p id="msg" role="status"></p>
  <script>
    const queued = [];
    const send = () => fetch('/api/save', { method: 'POST', body: 'name=Ada' });
    document.getElementById('f').addEventListener('submit', async e => {
      e.preventDefault();
      try { await send(); document.getElementById('msg').textContent = 'Saved'; }
      catch { ${queues ? 'queued.push(1); ' : ''}document.getElementById('msg').textContent = 'Could not save: you are offline'; }
    });
    ${queues ? "window.addEventListener('online', () => { while (queued.length) { queued.pop(); send(); } });" : ''}
  </script>`;

describe('a submission retried after the network returns', () => {
  let saves = 0;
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
  const once = JSON.stringify({ method: 'POST', urlContains: '/api/save', minCount: 1, maxCount: 1, countAnsweredOnly: true, scope: 'test' });

  /** The designed steps, driven directly: offline, submit, online, submit again. */
  const offlineThenRetry = async (route: string) => {
    await page.goto(`${base}${route}`);
    await context.setOffline(true);
    await page.click('button');
    await page.waitForTimeout(500);
    await context.setOffline(false);
    await page.waitForTimeout(500);
    await page.click('button');
    await page.getByText('Saved').waitFor();
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/api/save' && req.method === 'POST') { saves++; res.writeHead(201); return res.end('{}'); }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(form(req.url === '/queues'));
    });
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
    saves = 0;
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('an application that queued the failed attempt and also took the retry made two records', async () => {
    await offlineThenRetry('/queues');
    expect(saves).toBe(2);
    const failure = await assertRequests(page, once, obs()).catch(e => e);
    expect(failure).toBeInstanceOf(OracleError);
    expect(failure.message).toContain('expected at most 1 POST submission to "/api/save" the server answered and accepted but saw 2');
  }, 30_000);

  test('the corrected twin made one: the attempt that never reached the server is not counted', async () => {
    await offlineThenRetry('/plain');
    expect(saves).toBe(1);
    await expect(assertRequests(page, once, obs())).resolves.toBeUndefined();
  }, 30_000);

  test('without the option the attempt that never got an answer would be counted as a submission', async () => {
    await offlineThenRetry('/plain');
    const failure = await assertRequests(page, JSON.stringify({ method: 'POST', urlContains: '/api/save', maxCount: 1, scope: 'test' }), obs()).catch(e => e);
    // The browser records its failed attempt as a request with no answer; only the option keeps it out.
    expect(failure).toBeInstanceOf(OracleError);
    expect(failure.message).toContain('but saw 2');
  }, 30_000);
});
