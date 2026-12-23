import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import type { BrowserAction } from '@qa-nxt/shared-types';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertDisabledControlsInert, describeEffects } from '../src/execution/disabled-oracle.js';
import { runAction, type ActionContext } from '../src/execution/action-runner.js';

describe('what a disabled control did', () => {
  test('nothing a person would notice is no sentence at all', () => {
    expect(describeEffects('Approve', 'clicked', { writes: [] })).toBeUndefined();
  });

  test('each effect is named', () => {
    const sentence = describeEffects('Approve', 'pressed with Enter', {
      navigatedTo: 'http://x/next', writes: ['POST /api/approve'], dialog: 'a dialog on the page', popup: 'http://x/pop'
    })!;
    expect(sentence).toContain('"Approve", pressed with Enter');
    expect(sentence).toContain('went to http://x/next');
    expect(sentence).toContain('tried to send POST /api/approve (stopped by the test)');
    expect(sentence).toContain('opened a dialog on the page');
    expect(sentence).toContain('opened a new window at http://x/pop');
  });
});

/**
 * The same three controls drawn as disabled, with handlers that ignore that (broken) or honour
 * it (fixed), and a sign-out link marked disabled that must never be followed.
 */
const controls = (honour: boolean) => `
  <h1>Invoices</h1>
  <a href="/archive" aria-disabled="true" id="archive">Archive</a>
  <button aria-disabled="true" id="approve">Approve</button>
  <span role="button" tabindex="0" aria-disabled="true" id="filter">Filter</span>
  <a href="/logout" aria-disabled="true">Sign out</a>
  <div role="dialog" id="dlg" hidden>Filters</div>
  <script>
    const honour = ${honour};
    const off = el => honour && el.getAttribute('aria-disabled') === 'true';
    document.getElementById('archive').addEventListener('click', e => { if (off(e.currentTarget)) e.preventDefault(); });
    document.getElementById('approve').addEventListener('click', e => {
      if (off(e.currentTarget)) return;
      fetch('/api/approve', { method: 'POST', body: '{}' }).catch(() => {});
    });
    // Only the keyboard path is wired here, so a test that only clicks would miss it.
    document.getElementById('filter').addEventListener('keydown', e => {
      if (e.key !== 'Enter' || off(e.currentTarget)) return;
      document.getElementById('dlg').hidden = false;
    });
  </script>`;

function site(requested: string[]): Server {
  return createServer((req, res) => {
    const url = req.url ?? '/';
    requested.push(`${req.method} ${url}`);
    const html = (body: string) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<!doctype html><title>t</title>${body}`); };
    if (url === '/broken') return html(controls(false));
    if (url === '/fixed') return html(controls(true));
    if (url === '/none') return html('<h1>Invoices</h1><button>Approve</button><button disabled>Export</button>');
    if (url === '/native-only') return html('<h1>Invoices</h1><button disabled aria-disabled="true">Export</button>');
    if (url === '/one-link') return html('<h1>Invoices</h1><a href="/archive" aria-disabled="true">Archive</a>');
    if (url === '/only-sign-out') return html('<h1>Bye</h1><a href="/logout" aria-disabled="true">Sign out</a>');
    if (url === '/archive') return html('<h1>Archive</h1>');
    res.writeHead(404); res.end();
  });
}

describe('controls marked disabled, in a browser', () => {
  const requested: string[] = [];
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let page: Page;
  const logger = new Logger('error', {}, () => {});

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
    requested.length = 0;
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('a disabled link that navigates, a button that writes, and a key press that opens a dialog are each named', async () => {
    await page.goto(`${base}/broken`);
    const failure = await assertDisabledControlsInert(page, 300).catch(e => e);
    expect(failure).toBeInstanceOf(OracleError);
    expect(failure.message).toContain('"Archive", clicked, went to');
    expect(failure.message).toContain('/archive');
    expect(failure.message).toContain('"Approve", clicked, tried to send POST /api/approve (stopped by the test)');
    expect(failure.message).toContain('"Filter", pressed with Enter, opened a dialog on the page');
    expect(failure.message).not.toContain('"Filter", clicked');
    // The write was stopped before it reached the server, and sign-out was never followed.
    expect(requested).not.toContain('POST /api/approve');
    expect(requested).not.toContain('GET /logout');
    expect(page.url()).toBe(`${base}/broken`);
  }, 30_000);

  test('the corrected twin, whose handlers honour aria-disabled, passes', async () => {
    await page.goto(`${base}/fixed`);
    await expect(assertDisabledControlsInert(page, 300)).resolves.toBeUndefined();
    expect(requested).not.toContain('GET /logout');
  }, 30_000);

  test('a page with no control marked aria-disabled, only a natively disabled one, is not judged', async () => {
    await page.goto(`${base}/none`);
    await expect(assertDisabledControlsInert(page, 300)).rejects.toBeInstanceOf(InconclusiveError);
  });

  test('a control the browser itself keeps disabled is not tried, so a page with only that is not judged', async () => {
    await page.goto(`${base}/native-only`);
    await expect(assertDisabledControlsInert(page, 300)).rejects.toBeInstanceOf(InconclusiveError);
  });

  test('after a disabled link navigated, the page is put back where the test found it', async () => {
    await page.goto(`${base}/one-link`);
    await expect(assertDisabledControlsInert(page, 300)).rejects.toBeInstanceOf(OracleError);
    expect(page.url()).toBe(`${base}/one-link`);
  }, 30_000);

  test('a page whose only disabled control signs out is not judged, and the link is not followed', async () => {
    await page.goto(`${base}/only-sign-out`);
    await expect(assertDisabledControlsInert(page, 300)).rejects.toBeInstanceOf(InconclusiveError);
    expect(requested).not.toContain('GET /logout');
  });

  test('the action runner reaches the check', async () => {
    await page.goto(`${base}/broken`);
    const context: ActionContext = {
      defaultTimeoutMs: 3000, allowScriptExecution: false, allowedHosts: ['127.0.0.1'],
      allowPrivateNetworks: true, baseUrl: base, resolveValue: raw => raw, resolveTemplate: raw => raw
    };
    await expect(runAction(page, { action: 'assertDisabledControlsInert', description: 'Confirm' } as BrowserAction, context))
      .rejects.toThrow('aria-disabled');
  }, 30_000);
});
