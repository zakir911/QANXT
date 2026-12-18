import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { contextAuthOptions } from '../src/browser/authenticator.js';
import { PreconditionNotMetError, runAction, type ActionContext } from '../src/execution/action-runner.js';
import { credentialsSentOnEveryRequest } from '../src/execution/executor.js';
import { Logger } from '../src/util/logger.js';
import { SecretMasker } from '../src/security/masker.js';

/**
 * "Sign out by clearing the session", on an application that signs in with HTTP Basic.
 *
 * permits-legacy answers 401 to a request without credentials, and six "is not shown to a
 * signed-out visitor" tests failed on it, filed as one Critical security bug: the page was
 * still shown. It was shown because the test never signed out. Basic credentials are not a
 * cookie; Chromium caches them for the origin, and clearing cookies, dropping the context's
 * credentials and stripping the Authorization header from every request all left it signed
 * in (measured, 200 on each, beside a credential-free control at 401). A browser cannot sign
 * out of Basic authentication, so the question the test asks cannot be asked in it: the
 * execution is blocked with that reason, never failed against the application.
 */
describe('a session a browser cannot clear', () => {
  let server: Server;
  let pool: BrowserPool;
  let base: string;
  const logger = new Logger('error', {}, () => {});
  const expected = `Basic ${Buffer.from('clerk:pw').toString('base64')}`;

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.headers.authorization !== expected) {
        res.writeHead(401, { 'www-authenticate': 'Basic realm="permits"', 'content-type': 'text/html' });
        return res.end('<!doctype html><html lang="en"><title>Sign in</title><p>Sign in required</p></html>');
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><html lang="en"><title>Register</title><h1>Permit register</h1></html>');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, logger);
  }, 120_000);

  afterAll(async () => {
    await pool?.close();
    await new Promise<void>(resolve => server?.close(() => resolve()));
  });

  function actionContext(extra: Partial<ActionContext> = {}): ActionContext {
    return {
      defaultTimeoutMs: 5000, allowScriptExecution: false, allowedHosts: ['127.0.0.1'],
      allowPrivateNetworks: true, baseUrl: base, resolveValue: raw => raw, resolveTemplate: raw => raw,
      ...extra
    } as ActionContext;
  }

  const clear = { action: 'clearCookies', description: 'Sign out by clearing the session' } as never;

  test('clearing cookies leaves a Basic-auth browser signed in, which is why the step cannot count as signing out', async () => {
    const auth = { strategy: 'basicAuth', username: 'clerk', password: 'pw' } as never;
    const context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000, ...contextAuthOptions(auth) });
    try {
      const page = await context.newPage();
      expect((await page.goto(base))?.status()).toBe(200);
      await context.clearCookies();
      expect((await page.goto(base))?.status(), 'the fact the fix rests on').toBe(200);

      const why = credentialsSentOnEveryRequest(auth);
      expect(why).toBeDefined();
      await expect(runAction(page, clear, actionContext({ credentialsOutliveTheSession: why })))
        .rejects.toBeInstanceOf(PreconditionNotMetError);
    } finally {
      await context.close();
    }
  }, 60_000);

  test('a session held in cookies and storage is still cleared, and the step passes', async () => {
    // Paired: an application signing in by form keeps its session where clearing reaches it.
    const auth = { strategy: 'form', username: 'clerk', password: 'pw' } as never;
    expect(credentialsSentOnEveryRequest(auth)).toBeUndefined();

    const context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    try {
      const page = await context.newPage();
      await page.goto(base);
      const ctx = actionContext();
      await runAction(page, clear, ctx);
      expect(ctx.sessionCleared).toBe(true);
    } finally {
      await context.close();
    }
  }, 60_000);

  test('the reason survives the secret masker, so the person reading it can', () => {
    // The first wording read "HTTP Basic ***REDACTED***" on the live run: "Basic <word>" is
    // the shape of a credential, and the masker is right to treat it as one.
    const why = credentialsSentOnEveryRequest({ strategy: 'basicAuth', username: 'clerk', password: 'pw' } as never)!;
    expect(new SecretMasker().maskText(why)).toBe(why);
  });

  test('a bearer token sent as a fixed header cannot be cleared either', () => {
    expect(credentialsSentOnEveryRequest({ strategy: 'bearerToken', bearerToken: 't' } as never)).toBeDefined();
    expect(credentialsSentOnEveryRequest({ strategy: 'bearerToken' } as never)).toBeUndefined();
  });
});
