import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { EvidenceCollector } from '../src/execution/evidence-collector.js';
import { SecretMasker } from '../src/security/masker.js';
import { Logger } from '../src/util/logger.js';
import { assertRequests, InconclusiveError, OracleError, type Observations } from '../src/execution/form-oracles.js';

/**
 * FUN-024: a conditional field typed into and then hidden again.
 *
 * A form that only hides the field still sends it, which is not a defect on its own: a server
 * that discards the answer is correct. Four forms, one per outcome:
 *   /disables   the field is disabled when hidden, so nothing is sent                  pass
 *   /stores     sent, stored, and shown on the record                                   fail
 *   /discards   sent, and the record shows the other values without it                  pass
 *   /thanks     sent, and the answer is a thank-you page                                not evaluated
 */
const FORM = (mode: string) => `<!doctype html><title>Account</title>
<form method="post" action="/save?mode=${mode}">
  <label>Name <input name="name"></label>
  <label><input type="checkbox" name="business" id="business"> Business account</label>
  <div id="company-wrap" hidden><label>Company <input name="company" id="company"></label></div>
  <button>Save</button>
</form>
<script>
  const box = document.getElementById('business'), wrap = document.getElementById('company-wrap'), company = document.getElementById('company');
  box.addEventListener('change', () => { wrap.hidden = !box.checked; ${mode === 'disables' ? 'company.disabled = !box.checked;' : ''} });
</script>`;

describe('a field hidden again is not sent, or not kept', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let page: Page;
  let collector: EvidenceCollector;
  const records = new Map<string, { name: string; company?: string }>();
  const logger = new Logger('error', {}, () => {});
  let before: string | undefined;
  const obs = (): Observations => ({
    network: () => collector.getNetworkEvents(), console: () => collector.getConsoleEvents(),
    settle: () => collector.settle(), networkMarkAtLastNavigation: () => 0,
    resources: () => collector.getResourceLoads(), resourceMarkAtLastNavigation: () => 0,
    urlAtLastNavigation: () => undefined, urlBeforeLastAction: () => before,
    textDigestBeforeLastAction: () => undefined, networkMarkBeforeLastAction: () => 0, workDir: '.'
  });
  const expectation = JSON.stringify({
    method: 'POST', urlContains: '/save', minCount: 1, premiseMinCount: 1, scope: 'submission',
    bodyLacks: 'QANXT-c0ffee11', keptValues: [{ label: 'Name', value: 'QANXT-aa11bb22' }]
  });

  /** The designed steps: reveal, type, hide again, submit. */
  const typeThenHide = async (mode: string) => {
    await page.goto(`${base}/${mode}`);
    await page.fill('input[name=name]', 'QANXT-aa11bb22');
    await page.check('#business');
    await page.fill('#company', 'QANXT-c0ffee11');
    await page.uncheck('#business');
    expect(await page.isHidden('#company')).toBe(true);
    before = page.url();
    await Promise.all([page.waitForNavigation(), page.click('button')]);
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      if (req.method === 'POST' && url.pathname === '/save') {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => {
          const form = new URLSearchParams(body);
          const mode = url.searchParams.get('mode')!;
          const id = String(records.size + 1);
          // A server that discards the answer reads the trigger; the defective one stores whatever came.
          const company = mode === 'discards' && form.get('business') !== 'on' ? undefined : form.get('company') ?? undefined;
          records.set(id, { name: form.get('name') ?? '', company });
          res.writeHead(303, { location: mode === 'thanks' ? '/thank-you' : `/record/${id}` });
          res.end();
        });
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      if (url.pathname.startsWith('/record/')) {
        const r = records.get(url.pathname.split('/')[2]!)!;
        return res.end(`<!doctype html><title>Record</title><dl><dt>Name</dt><dd>${r.name}</dd>${r.company ? `<dt>Company</dt><dd>${r.company}</dd>` : ''}</dl>`);
      }
      if (url.pathname === '/thank-you') return res.end('<!doctype html><title>Thanks</title><p>Thank you, your account was created.</p>');
      res.end(FORM(url.pathname.slice(1)));
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, logger);
  }, 60_000);
  beforeEach(async () => {
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    page = await context.newPage();
    collector = new EvidenceCollector('.', new SecretMasker([]), logger);
    collector.attach(page);
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('a field disabled when hidden is not sent, and passes', async () => {
    await typeThenHide('disables');
    await expect(assertRequests(page, expectation, obs())).resolves.toBeUndefined();
  }, 30_000);

  test('a hidden answer that was sent and stored with the record fails, naming it', async () => {
    await typeThenHide('stores');
    const result = assertRequests(page, expectation, obs());
    await expect(result).rejects.toThrow(OracleError);
    await expect(result).rejects.toThrow(/POST \/save\?mode=stores carried "QANXT-c0ffee11".*\/record\/\d+, shows it/);
  }, 30_000);

  test('a hidden answer the server discarded passes, because the record shows the rest without it', async () => {
    await typeThenHide('discards');
    await expect(assertRequests(page, expectation, obs())).resolves.toBeUndefined();
  }, 30_000);

  test('a hidden answer sent to a server that answers with a thank-you page is not evaluated', async () => {
    await typeThenHide('thanks');
    const result = assertRequests(page, expectation, obs());
    await expect(result).rejects.toThrow(InconclusiveError);
    await expect(result).rejects.toThrow(/carried "QANXT-c0ffee11".*a confirmation rather than the record/);
  }, 30_000);
});
