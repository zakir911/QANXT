import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertNoPersonalDataLeaks, syntheticFor } from '../src/execution/personal-data-leak-oracle.js';

/**
 * A sign-up form, and a tracker on another origin.
 *
 *   good       the tracker hears "signup" and nothing typed; the form posts to the app    pass
 *   urlleak    an image beacon carries the email in its address                          fail
 *   bodyleak   a POST to the tracker carries the full name in its body                    fail
 *   encoded    the email goes out URL-encoded                                            fail
 *   ownlog     the app's own /api/errors receives the email                             fail
 *   oddpath    another host receives the email at an address that does not look like analytics  fail
 *   nextpage   signing up sets a cookie; only the welcome screen opened after reports it    fail (needs then)
 */
type Mode = 'good' | 'oddpath' | 'urlleak' | 'bodyleak' | 'encoded' | 'ownlog' | 'nextpage';

describe('personal data typed into a form does not leave for collection', () => {
  let app: Server, tracker: Server;
  let base: string, trackerBase: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  let mode: Mode;
  let heard: string[];
  let signups: number;
  const run = (destructive = true) => assertNoPersonalDataLeaks(pg, JSON.stringify({ screen: `${base}/signup`, fields: ['Email', 'Full name'], press: 'Sign up', then: `${base}/welcome` }), 5000, destructive)
    .then(() => 'passed', (e: Error) => e);

  beforeAll(async () => {
    tracker = createServer((req, res) => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => { heard.push(`${req.url} ${b}`); res.writeHead(204, { 'access-control-allow-origin': '*' }); res.end(); }); });
    await new Promise<void>(done => tracker.listen(0, '127.0.0.1', done));
    trackerBase = `http://localhost:${(tracker.address() as AddressInfo).port}`;
    app = createServer((req, res) => {
      const html = (body: string) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><main>${body}</main>`); };
      const url = new URL(req.url ?? '/', base);
      if (url.pathname === '/signup' && req.method === 'GET') {
        const send = {
          good: `new Image().src='${trackerBase}/collect?event=signup'`,
          urlleak: `new Image().src='${trackerBase}/collect?event=signup&email='+email`,
          bodyleak: `fetch('${trackerBase}/events',{method:'POST',mode:'no-cors',body:JSON.stringify({event:'signup',name:name})})`,
          encoded: `new Image().src='${trackerBase}/collect?u='+encodeURIComponent(email)`,
          ownlog: `fetch('/api/errors',{method:'POST',body:'signup failed for '+email})`,
          nextpage: `new Image().src='${trackerBase}/collect?event=signup'`,
          oddpath: `new Image().src='${trackerBase}/p/x.gif?e='+email`
        }[mode];
        return html(`<form method="post" action="/signup" onsubmit="var email=this.email.value,name=this.name.value;${send}"><label>Email <input name="email"></label><label>Full name <input name="name"></label><button>Sign up</button></form>`);
      }
      if (url.pathname === '/signup' && req.method === 'POST') {
        let b = ''; req.on('data', c => { b += c; });
        req.on('end', () => { signups++; const email = new URLSearchParams(b).get('email') ?? ''; res.writeHead(303, { location: '/done', ...(mode === 'nextpage' ? { 'set-cookie': `who=${encodeURIComponent(email)}; Path=/` } : {}) }); res.end(); });
        return;
      }
      if (url.pathname === '/done') return html('<h1>Thanks</h1>');
      if (url.pathname === '/welcome') return html(`<h1>Welcome</h1><script>new Image().src='${trackerBase}/collect?page=welcome&c='+encodeURIComponent(document.cookie)</script>`);
      if (url.pathname === '/api/errors') { req.resume(); res.writeHead(204); return res.end(); }
      res.writeHead(404); res.end();
    });
    await new Promise<void>(done => app.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
  }, 60_000);
  beforeEach(async () => {
    mode = 'good'; heard = []; signups = 0;
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => app?.close(done));
    await new Promise(done => tracker?.close(done));
  });

  test('a tracker that hears the event and nothing typed passes, and the form itself still carries the data', async () => {
    expect(await run()).toBe('passed');
    expect(signups).toBe(1);
    expect(heard.some(h => h.includes('event=signup'))).toBe(true);
  }, 30_000);

  test('each way the data leaves fails, naming the field and where it went', async () => {
    const expected: Array<[Mode, RegExp]> = [
      ['urlleak', /Email \(qanxt\.\w+@example\.test\) was sent to localhost:\d+/],
      ['bodyleak', /Full name \(Qanxt\w+\) was sent to localhost:\d+/],
      ['encoded', /Email \(qanxt\.\w+@example\.test\) was sent to localhost:\d+/],
      ['ownlog', /Email \(qanxt\.\w+@example\.test\) was sent to \/api\/errors \(this application's collection address\)/],
      ['oddpath', /Email \(qanxt\.\w+@example\.test\) was sent to localhost:\d+/],
      ['nextpage', /Email \(qanxt\.\w+@example\.test\) was sent to localhost:\d+/]
    ];
    for (const [m, why] of expected) {
      mode = m; heard = [];
      const result = await run();
      expect(result, m).toBeInstanceOf(OracleError);
      expect((result as Error).message, m).toMatch(why);
      expect((result as Error).message, m).toMatch(/^Personal data typed into \/signup left for collection: /);
    }
  }, 120_000);

  test('a field that is not there, or no destructive actions, is not evaluated', async () => {
    expect(await assertNoPersonalDataLeaks(pg, JSON.stringify({ screen: `${base}/signup`, fields: ['Phone'], press: 'Sign up' }), 5000, true).catch(e => e)).toBeInstanceOf(InconclusiveError);
    expect(await run(false)).toBeInstanceOf(InconclusiveError);
    expect(signups).toBe(0);
  }, 30_000);

  test('the synthetic data is recognisable and shaped for its field', () => {
    expect(syntheticFor('Email address', 'ab12')).toBe('qanxt.ab12@example.test');
    expect(syntheticFor('Mobile', 'ab12')).toBe('07700900120');
    expect(syntheticFor('Postcode', 'ab12')).toBe('SW1A 1AA');
    expect(syntheticFor('Full name', 'ab12')).toBe('Qanxtab12');
  });
});
