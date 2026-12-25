import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { inbox } from '@qa-nxt/security-engine';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertNotification, configuredInbox } from '../src/execution/notify-oracle.js';

/**
 * FUN-071: approving order o-1 should email the buyer once, naming the order. One server plays
 * both the application and a Mailpit-shaped mailbox, read through the real mail-catcher client.
 * The approve handler, by mode:
 *
 *   good       one email to the buyer naming o-1, sent after a short delay     pass
 *   tagged     the stated phrase is split by HTML tags, in the body only       pass
 *   none       sends nothing                                                   fail
 *   wrong      sends it to someone else                                        fail: none reached
 *   twice      sends it twice                                                  fail: duplicate
 *   vague      one email that does not name the order                          fail: words missing
 *   crash      500                                                             fail
 *   refused    403                                                             not evaluated
 *
 * A message to the buyer is already in the mailbox before every run, so a test that read the
 * whole mailbox rather than what is new would pass "none".
 */
type Mode = 'late' | 'good' | 'tagged' | 'none' | 'wrong' | 'twice' | 'vague' | 'crash' | 'refused';

describe('an action sends the email the owner says it sends', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  let mode: Mode;
  let mails: Array<{ ID: string; To: Array<{ Address: string }>; Subject: string; Created: string; Text: string }>;
  let presses: number;
  const send = (to: string, subject: string, text: string) => mails.push({ ID: `m${mails.length + 1}`, To: [{ Address: to }], Subject: subject, Created: new Date().toISOString(), Text: text });
  const run = async (destructive = true, withInbox = true, contains = ['o-1', 'approved'], nothing = false) => {
    await pg.goto(`${base}/orders/o-1`);
    const step = JSON.stringify({ press: 'Approve', to: 'buyer@shop.test', contains, withinSeconds: 3, settleMs: 600, ...(nothing ? { nothing: true } : {}) });
    return assertNotification(pg, step, 5000, destructive, withInbox ? inbox.mailCatcher(`${base}/mail`) : null).then(() => 'passed', (e: Error) => e);
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const out = (status: number, type: string, body: string) => { res.writeHead(status, { 'content-type': type }); res.end(body); };
      const html = (status: number, body: string) => out(status, 'text/html; charset=utf-8', `<!doctype html><main>${body}</main>`);
      const url = new URL(req.url ?? '/', base);
      if (url.pathname === '/mail/api/v1/messages') return out(200, 'application/json', JSON.stringify({ messages: mails.slice().reverse() }));
      const one = /^\/mail\/api\/v1\/message\/(\w+)$/.exec(url.pathname);
      if (one) { const m = mails.find(x => x.ID === one[1]); return m ? out(200, 'application/json', JSON.stringify({ HTML: '', Text: m.Text })) : out(404, 'text/plain', 'no'); }
      if (req.method === 'GET' && url.pathname === '/orders/o-1') return html(200, '<h1>Order o-1</h1><form method="post" action="/orders/o-1/approve"><button>Approve</button></form>');
      if (req.method === 'POST' && url.pathname === '/orders/o-1/approve') {
        req.resume(); presses++;
        if (mode === 'crash') return html(500, '<h1>Internal Server Error</h1>');
        if (mode === 'refused') return html(403, '<h1>Forbidden</h1>');
        setTimeout(() => {
          if (mode === 'good' || mode === 'twice') send('buyer@shop.test', 'Order o-1 approved', '<p>Your order o-1 has been approved.</p>');
          if (mode === 'twice') setTimeout(() => send('buyer@shop.test', 'Order o-1 approved', 'Your order o-1 has been approved.'), 200);
          if (mode === 'tagged') send('buyer@shop.test', 'An update', '<p>Your order <b>o-1</b> has <strong>been</strong> approved.</p>');
          if (mode === 'late') setTimeout(() => send('buyer@shop.test', 'Order o-1 approved', 'Your order o-1 has been approved.'), 1000);
          if (mode === 'wrong') send('someone@shop.test', 'Order o-1 approved', 'Your order o-1 has been approved.');
          if (mode === 'vague') send('buyer@shop.test', 'An update', 'Something changed on your account.');
        }, 400);
        return html(200, '<p>Approved.</p>');
      }
      html(404, 'not found');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  beforeEach(async () => {
    mode = 'good'; presses = 0; mails = [];
    send('buyer@shop.test', 'Order o-1 approved', 'Your order o-1 has been approved.');
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('one new email to the right person, naming the order, passes', async () => {
    expect(await run()).toBe('passed');
    expect(presses).toBe(1);
  }, 30_000);

  test('a stated phrase is read as the email reads, across the markup of its body', async () => {
    mode = 'tagged';
    expect(await run(true, true, ['has been approved'])).toBe('passed');
  }, 30_000);

  test('no new email fails, even with an older one already in the mailbox', async () => {
    mode = 'none';
    expect(((await run()) as Error).message).toBe('No email reached buyer@shop.test within 3 s of pressing "Approve".');
  }, 30_000);

  test('FUN-072: an action stated to send nothing passes when nothing comes, and fails when an email does', async () => {
    mode = 'none';
    expect(await run(true, true, [], true)).toBe('passed');
    mode = 'good';
    expect(((await run(true, true, [], true)) as Error).message).toBe('Pressing "Approve" sent 1 email to buyer@shop.test ("Order o-1 approved"), which was stated to receive nothing for it.');
    mode = 'wrong';
    expect(await run(true, true, [], true)).toBe('passed');
    // An email a second late still counts: "nothing yet" is not "nothing".
    mode = 'late';
    expect(((await run(true, true, [], true)) as Error).message).toMatch(/^Pressing "Approve" sent 1 email to buyer@shop\.test/);
  }, 30_000);

  test('an email to someone else does not count', async () => {
    mode = 'wrong';
    expect(await run()).toBeInstanceOf(OracleError);
  }, 30_000);

  test('two emails for one press fail as a duplicate', async () => {
    mode = 'twice';
    expect(((await run()) as Error).message).toBe('Pressing "Approve" once sent 2 emails to buyer@shop.test ("Order o-1 approved", "Order o-1 approved"). One action must send one notification.');
  }, 30_000);

  test('an email that does not carry the stated words fails, naming them', async () => {
    mode = 'vague';
    expect(((await run()) as Error).message).toBe('The email to buyer@shop.test ("An update") does not mention "o-1", "approved".');
  }, 30_000);

  test('a crash fails, and a refusal is not evaluated', async () => {
    mode = 'crash';
    expect(((await run()) as Error).message).toBe('Pressing "Approve" answered HTTP 500.');
    mode = 'refused';
    expect(((await run()) as Error).message).toMatch(/was refused \(403\), so nothing was owed a message/);
  }, 30_000);

  test('the mailbox is the one QANXT_INBOX_URL names, and only a web address names one', async () => {
    expect(configuredInbox(undefined)).toBeNull();
    expect(configuredInbox('mailpit:8025')).toBeNull();
    const named = configuredInbox(`${base}/mail`);
    expect((await named!.messages({ to: 'buyer@shop.test' })).map(m => m.subject)).toEqual(['Order o-1 approved']);
  }, 30_000);

  test('without destructive actions or a mailbox nothing is pressed', async () => {
    expect(await run(false)).toBeInstanceOf(InconclusiveError);
    const result = await run(true, false);
    expect((result as Error).message).toMatch(/no test mailbox is configured/);
    expect(presses).toBe(0);
  }, 30_000);
});
