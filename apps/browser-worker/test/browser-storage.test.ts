import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext } from 'playwright';
import { SecurityScanner } from '@qa-nxt/security-engine';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { checkBrowserStorage, credentialsWrittenBySignIn } from '../src/security/browser-storage.js';
import { Logger } from '../src/util/logger.js';

/** A sign-in page whose script stores the session one way or another after a correct password. */
const page = (afterSignIn: string, beforeSignIn = '') => `<!doctype html><html lang="en"><head><title>Sign in</title></head><body>
<main><h1>Sign in</h1><form id="f"><label>Username <input name="username" autocomplete="username"></label>
<label>Password <input type="password" name="password"></label><button type="submit">Sign in</button></form>
<p id="state">Signed out</p></main>
<script>${beforeSignIn}
document.getElementById('f').addEventListener('submit', async e => {
  e.preventDefault();
  const ok = document.querySelector('[name=password]').value === 'Synthetic-1';
  if (!ok) { document.getElementById('state').textContent = 'Wrong password'; return; }
  ${afterSignIn}
  history.pushState({}, '', '/home'); document.querySelector('main').innerHTML = '<h1>Welcome</h1><a href="/signout">Sign out</a>';
});</script></body></html>`;

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0LXVzZXIifQ.c2lnbmF0dXJlLXNpZ25hdHVyZQ';
const VARIANTS: Record<string, string> = {
  '/jwt-local': page(`localStorage.setItem('access_token', '${JWT}');`),
  '/json-session': page(`sessionStorage.setItem('auth', JSON.stringify({ user: 'test', tokens: { refresh: 'r3fr3sh-${'a'.repeat(30)}' } }));`),
  '/cookie': page(`document.cookie = 'theme=dark'; localStorage.setItem('lastScreen', 'home');`),
  '/analytics': page(`localStorage.setItem('ui', 'ready');`, `localStorage.setItem('analytics_session', 'anon-${'b'.repeat(24)}');`)
};

describe('what sign-in leaves in browser storage', () => {
  let pool: BrowserPool; let context: BrowserContext; let server: http.Server; let base: string;
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const html = VARIANTS[new URL(req.url ?? '/', 'http://x').pathname];
      res.writeHead(html ? 200 : 404, { 'content-type': 'text/html' }); res.end(html ?? 'not found');
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, new Logger('error', {}, () => {}));
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
  }, 120_000);
  afterAll(async () => { await context?.close().catch(() => undefined); await pool?.close(); server?.close(); });

  const scanner = (allowWrites = true) => new SecurityScanner({ profile: 'standard', scope: {
    enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'],
    allowActiveTesting: allowWrites, allowDestructiveTesting: false, authorizationNote: 'A local server started by this test.' } } as never);
  const run = (path: string, password = 'Synthetic-1', s = scanner()) => checkBrowserStorage({
    scanner: s as never, context, baseUrl: base, path,
    identity: { username: 'test-user', password, label: 'test-user' }, logger: new Logger('error', {}, () => {})
  });

  test('a JWT written to localStorage at sign-in is reported, without its value', async () => {
    const result = await run('/jwt-local');
    expect(result.findings.map(f => [f.cwe, f.parameter])).toEqual([['CWE-922', 'access_token']]);
    expect(JSON.stringify(result.findings)).not.toContain(JWT);
    expect(result.findings[0]!.description).toMatch(/holds a JWT/);
  }, 60_000);

  test('a token inside a JSON value in sessionStorage is reported by its path', async () => {
    const result = await run('/json-session');
    expect(result.findings.map(f => f.parameter)).toEqual(['auth.tokens.refresh']);
    expect(result.findings[0]!.title).toMatch(/sessionStorage/);
  }, 60_000);

  test('an application keeping only preferences in storage is a pass', async () => {
    const result = await run('/cookie');
    expect(result.findings).toEqual([]);
    expect(result.ok).toBe(true);
  }, 60_000);

  test('a value written before sign-in is not the session', async () => {
    const result = await run('/analytics');
    expect(result.findings).toEqual([]);
    expect(result.ok).toBe(true);
  }, 60_000);

  test('a sign-in that does not succeed is not testable, never clean', async () => {
    const result = await run('/jwt-local', 'wrong');
    expect(result.inconclusive).toBe(true);
    expect(result.reason).toMatch(/did not succeed/);
  }, 60_000);

  test('the shared browser context is left signed out', async () => {
    await run('/jwt-local');
    const probe = await context.newPage();
    await probe.goto(`${base}/jwt-local`);
    expect(await probe.evaluate(() => localStorage.getItem('access_token'))).toBeNull();
    await probe.close();
  }, 60_000);

  test('the judgement compares before and after', () => {
    const before = { localStorage: { access_token: JWT }, sessionStorage: {} };
    expect(credentialsWrittenBySignIn(before, before)).toEqual([]);
    expect(credentialsWrittenBySignIn({ localStorage: {}, sessionStorage: {} },
      { localStorage: { note: 'session notes are long enough to be a token?' }, sessionStorage: {} })).toEqual([]);
    expect(credentialsWrittenBySignIn({ localStorage: {}, sessionStorage: {} },
      { localStorage: { sessionId: 'abcdefABCDEF0123456789' }, sessionStorage: {} }).map(c => c.shape)).toEqual(['a 22-character token']);
    expect(credentialsWrittenBySignIn({ localStorage: {}, sessionStorage: {} },
      { localStorage: { cartId: 'abcdefABCDEF0123456789' }, sessionStorage: {} }), 'a long value under an ordinary name is not a credential').toEqual([]);
  });
});
