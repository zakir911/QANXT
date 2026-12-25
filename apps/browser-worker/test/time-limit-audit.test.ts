import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertTimeLimitExtendable } from '../src/execution/time-limit-audit.js';

const MIN = 60_000;
const page = (script: string, body = '') => `<!doctype html><html lang="en"><head><title>Account</title></head><body>
<nav><a href="#">Home</a> Thank you for banking with us. <a href="#">Sign out</a></nav><h1>Your account</h1>${body}
<script>let out = setTimeout(() => location.href = '/login', 3 * ${MIN});${script}</script></body></html>`;
const warn = (button: string, onPress: string) => `
setTimeout(() => { const d = document.createElement('div'); d.setAttribute('role', 'alertdialog');
  d.innerHTML = 'Your session is about to expire.' + ${JSON.stringify(button)}; document.body.appendChild(d);
  const b = d.querySelector('button'); if (b) b.onclick = () => { ${onPress} d.remove(); }; }, 2 * ${MIN});`;
const PAGES: Record<string, string> = {
  '/good': page(warn('<button>Stay signed in</button>', 'clearTimeout(out);')),
  '/no-warning': page(''),
  '/expired-page': page(`clearTimeout(out); setTimeout(() => location.href = '/session-expired', 3 * ${MIN});`),
  '/session-expired': '<!doctype html><html lang="en"><head><title>Ended</title></head><body><h1>Your visit has ended</h1></body></html>',
  '/no-button': page(warn('', '')),
  '/broken-extend': page(warn('<button>Stay signed in</button>', '')),
  '/confirm': page(`setTimeout(() => { if (confirm('Your session will expire. Continue?')) clearTimeout(out); }, 2 * ${MIN});`),
  '/confirm-ignored': page(`setTimeout(() => { confirm('Your session will expire. Continue?'); }, 2 * ${MIN});`),
  '/refused': '',
  '/none': '<!doctype html><html lang="en"><head><title>A</title></head><body><h1>Nothing times out</h1><a href="#">Sign out</a></body></html>',
  '/login': '<!doctype html><html lang="en"><head><title>Sign in</title></head><body><form><input type="password" aria-label="Password"></form></body></html>',
};

let server: Server; let base = ''; let pool: BrowserPool;
beforeAll(async () => {
  server = createServer((req, res) => { const path = new URL(req.url ?? '/', 'http://x').pathname; const body = PAGES[path]; res.writeHead(path === '/refused' ? 403 : body ? 200 : 404, { 'content-type': 'text/html' }); res.end(body ?? ''); });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  pool = new BrowserPool(true, new Logger('error', {}, () => {}));
}, 60000);
afterAll(async () => { await pool?.close(); server?.close(); });

/** Each case in a context of its own: a page clock is installed once per context. */
async function check(path: string, limitMinutes = 6): Promise<string> {
  const context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15000 } as never);
  try { return await assertTimeLimitExtendable(await context.newPage(), JSON.stringify({ page: base + path, limitMinutes })); }
  finally { await context.close(); }
}

describe('ACC-018: a time limit warns and can be extended', () => {
  test('a first page this account is refused is passed over for the next mapped page', async () => {
    const context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15000 } as never);
    try {
      expect(await assertTimeLimitExtendable(await context.newPage(), JSON.stringify({ page: base + '/refused', pages: [base + '/refused', base + '/good'], limitMinutes: 6 })))
        .toMatch(/^After 2 minute\(s\) the page warned/);
    } finally { await context.close(); }
    const again = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15000 } as never);
    try {
      await expect(assertTimeLimitExtendable(await again.newPage(), JSON.stringify({ page: base + '/refused', limitMinutes: 6 })))
        .rejects.toThrow(/^No page opened \(http:\/\/127\.0\.0\.1:\d+\/refused \(403\)\), so no time limit could be watched\.$/);
    } finally { await again.close(); }
  }, 60000);

  test('a warning with a working extension passes, naming both', async () => {
    expect(await check('/good')).toBe('After 2 minute(s) the page warned "Your session is about to expire." and offered "Stay signed in"; pressing it kept the user signed in for the next 2 minutes.');
  }, 60000);

  test('a native confirm that is honoured passes', async () => {
    expect(await check('/confirm')).toContain('the page asked "Your session will expire. Continue?"; accepting it kept the user signed in');
  }, 60000);

  test('a sign-out with no warning fails, though the menu says "Sign out" from the start', async () => {
    await expect(check('/no-warning')).rejects.toThrow(new OracleError('The user was signed out after 3 minute(s) with no warning before it and no way to extend the time (now at /login).'));
  }, 60000);

  test('a sign-out to a page that only says so, with no password field, is still a sign-out', async () => {
    await expect(check('/expired-page')).rejects.toThrow(/signed out after 3 minute\(s\) with no warning.*\(now at \/session-expired\)/);
  }, 60000);

  test('a warning with nothing to press fails', async () => {
    await expect(check('/no-button')).rejects.toThrow(/After 2 minute\(s\) the page warned "Your session is about to expire\." but offered no control to extend the time\./);
  }, 60000);

  test('an extension that does not extend fails', async () => {
    await expect(check('/broken-extend')).rejects.toThrow(/pressing "Stay signed in" did not extend it, and the user was signed out 1 minute\(s\) later/);
    await expect(check('/confirm-ignored')).rejects.toThrow(/accepting it still signed the user out a minute later/);
  }, 90000);

  test('nothing happening within the limit gives no verdict, and a sign-in page is not watched', async () => {
    await expect(check('/none', 4)).rejects.toThrow(InconclusiveError);
    await expect(check('/none', 4)).rejects.toThrow(/within 4 minute\(s\).*enforced only by the server/);
    await expect(check('/login')).rejects.toThrow(/opens on a sign-in screen/);
  }, 90000);
});
