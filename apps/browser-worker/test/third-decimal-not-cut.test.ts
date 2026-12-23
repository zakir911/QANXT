import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertFigureNotTruncated, readFigure } from '../src/execution/truncation-oracle.js';

const figures = { entered: '37.419', truncated: '37.41', rounded: '37.42' };
const value = JSON.stringify(figures);

describe('reading the figure off a screen', () => {
  test('kept as typed, rounded, cut, or absent', () => {
    expect(readFigure('Paid £37.419', figures)).toBe('kept');
    expect(readFigure('Paid £37.42', figures)).toBe('kept');
    expect(readFigure('Paid £37.41', figures)).toBe('cut');
    expect(readFigure('Balance £137.41, ref 37.411', figures)).toBe('absent');
    expect(readFigure('Paid 37.41 of 37.419 asked', figures)).toBe('kept');
  });
});

/**
 * A payment in the bank's shape: /pay takes an amount, /confirm shows it as typed and carries
 * it in a hidden field, and Confirm works the figure out. `mode` decides how.
 */
type Mode = 'truncates-on-confirm' | 'keeps' | 'rounds' | 'refuses' | 'truncates-at-once' | 'says-nothing';
const amountOf = (mode: Mode, raw: string) =>
  mode.startsWith('truncates') ? (Math.trunc(Number(raw) * 100) / 100).toFixed(2)
    : mode === 'rounds' ? Number(raw).toFixed(2) : raw;

function bank(): Server {
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    let body = ''; for await (const c of req) body += c;
    const mode = url.pathname.split('/')[1] as Mode;
    const step = url.pathname.split('/')[2];
    const html = (b: string, status = 200) => { res.writeHead(status, { 'content-type': 'text/html' }); res.end(`<!doctype html><title>t</title>${b}`); };
    if (step === 'pay') return html(`<form method="get" action="/${mode}/confirm"><label>Amount (£) <input name="amount"></label><button>Continue</button></form>`);
    if (step === 'confirm') {
      const raw = url.searchParams.get('amount') ?? '';
      if (mode === 'refuses' && !/^\d+(\.\d{1,2})?$/.test(raw)) {
        return html(`<form method="get" action="/${mode}/confirm"><label>Amount (£) <input name="amount" aria-invalid="true" value="${raw}"></label><p role="alert">Use at most two decimals.</p><button>Continue</button></form>`, 422);
      }
      // A sign-out form is a submit over a hidden field too, and must never be pressed.
      if (mode === 'truncates-at-once') return html(`<p>Paid £${amountOf(mode, raw)}</p><form method="post" action="/${mode}/signout"><input type="hidden" name="_csrf" value="t1"><button>Sign out</button></form>`);
      // An edit form carries the figure too, but has a field to type into: it is not the confirmation.
      return html(`<form method="get" action="/truncates-at-once/confirm"><label>Note <input name="note"></label><input type="hidden" name="amount" value="${raw}"><button>Change</button></form>`
        + `<dl><dt>Amount</dt><dd>£${raw}</dd></dl><form method="post" action="/${mode}/done"><input type="hidden" name="amount" value="${raw}"><button>Confirm payment</button></form>`);
    }
    if (step === 'signout') return html('<p>You have signed out.</p>');
    if (step === 'done') {
      const raw = new URLSearchParams(body).get('amount') ?? '';
      return html(mode === 'says-nothing' ? '<p>Thank you.</p>' : `<h1>Payment sent</h1><p>Paid <strong>£${amountOf(mode, raw)}</strong></p>`);
    }
    html('not found', 404);
  });
}

describe('an amount with a third decimal (NEG-011)', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let page: Page;
  const logger = new Logger('error', {}, () => {});

  const payThenCheck = async (mode: Mode) => {
    await page.goto(`${base}/${mode}/pay`);
    await page.fill('input[name=amount]', '37.419');
    await Promise.all([page.waitForLoadState('load'), page.click('button')]);
    return assertFigureNotTruncated(page, value).then(() => 'passed', e => e);
  };

  beforeAll(async () => {
    server = bank();
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, logger);
  }, 60_000);
  beforeEach(async () => {
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 });
    page = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('a bank that shows the figure as typed and cuts it off on Confirm fails, after the confirmation is submitted', async () => {
    const r = await payThenCheck('truncates-on-confirm');
    expect(r).toBeInstanceOf(OracleError);
    expect(r.message).toContain('after the confirmation step it led to was submitted the screen shows 37.41 and neither of the others');
    expect(page.url()).toContain('/done');
  }, 30_000);

  test('cut off on the first screen fails without needing a confirmation', async () => {
    const r = await payThenCheck('truncates-at-once');
    expect(r).toBeInstanceOf(OracleError);
    expect(r.message).toContain('after it was submitted the screen shows 37.41');
    expect(page.url()).not.toContain('signout');
  }, 30_000);

  test('kept as typed passes, and so does rounding, which is the business\'s decision', async () => {
    expect(await payThenCheck('keeps')).toBe('passed');
    expect(await payThenCheck('rounds')).toBe('passed');
  }, 30_000);

  test('refused passes, and nothing is confirmed', async () => {
    expect(await payThenCheck('refuses')).toBe('passed');
    expect(page.url()).not.toContain('/done');
  }, 30_000);

  test('a screen that shows no figure and no refusal is not verified, rather than passed', async () => {
    const r = await payThenCheck('says-nothing');
    expect(r).toBeInstanceOf(InconclusiveError);
  }, 30_000);
});
