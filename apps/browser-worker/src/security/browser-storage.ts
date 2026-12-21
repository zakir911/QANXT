import type { BrowserContext, Page } from 'playwright';
import { SECURITY_RISK, SeverityFactors, confidenceFrom } from '@qa-nxt/security-engine';
import type { CheckResult, SecurityScanner } from '@qa-nxt/security-engine';
import { performLogin } from '../browser/authenticator.js';
import type { Logger } from '../util/logger.js';

/**
 * A session credential the application writes into the browser's own storage (WSTG-CLNT-12).
 *
 * localStorage and sessionStorage are readable by every script the page runs, so a token kept
 * there belongs to the first script injection that reaches the page; a cookie marked HttpOnly does
 * not. This signs in through the application's own form in a browser context of its own — never the
 * scan's shared one, which the other browser checks need anonymous — reads both stores before and
 * after, and judges only what sign-in put there. A value present before sign-in is not the session.
 *
 * Values are read in memory and never recorded: a finding names the store, the key and the shape
 * ("a JWT", "a 40-character token"), not the value.
 */

export interface BrowserStorageOptions {
  scanner: SecurityScanner;
  context: BrowserContext;
  baseUrl: string;
  path: string;
  identity: { username: string; password: string; label: string };
  logger: Logger;
  testId?: string;
}

type Store = 'localStorage' | 'sessionStorage';
export type Snapshot = Record<Store, Record<string, string>>;

const CREDENTIAL_KEY = /token|jwt|auth|session|bearer|credential|access|refresh|secret|apikey|api_key/i;
const JWT = /^eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*$/;
const TOKENISH = /^[A-Za-z0-9._~+/=-]{16,}$/;

export interface StoredCredential { store: Store; key: string; path: string; shape: string }

/** Every leaf of a stored value that is a credential, with the path inside a JSON value. */
function credentialsIn(key: string, value: string): Array<{ path: string; shape: string }> {
  const found: Array<{ path: string; shape: string }> = [];
  const judge = (name: string, leaf: unknown, path: string) => {
    if (typeof leaf !== 'string') return;
    if (JWT.test(leaf)) found.push({ path, shape: 'a JWT' });
    else if (CREDENTIAL_KEY.test(name) && TOKENISH.test(leaf)) found.push({ path, shape: `a ${leaf.length}-character token` });
  };
  let parsed: unknown = undefined;
  if (/^\s*[{[]/.test(value)) { try { parsed = JSON.parse(value); } catch { parsed = undefined; } }
  if (parsed === undefined) { judge(key, value, key); return found; }
  const walk = (node: unknown, name: string, path: string, depth: number) => {
    if (depth > 6 || node === null) return;
    if (Array.isArray(node)) { node.slice(0, 20).forEach((n, i) => walk(n, name, `${path}[${i}]`, depth + 1)); return; }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>).slice(0, 50)) walk(v, k, `${path}.${k}`, depth + 1);
      return;
    }
    judge(name, node, path);
  };
  walk(parsed, key, key, 0);
  return found;
}

/** What sign-in wrote into either store that is a credential. Values never leave this function. */
export function credentialsWrittenBySignIn(before: Snapshot, after: Snapshot): StoredCredential[] {
  const found: StoredCredential[] = [];
  for (const store of ['localStorage', 'sessionStorage'] as const) {
    for (const [key, value] of Object.entries(after[store] ?? {})) {
      if ((before[store] ?? {})[key] === value) continue;
      for (const c of credentialsIn(key, value)) found.push({ store, key, ...c });
    }
  }
  return found;
}

const readStores = (page: Page): Promise<Snapshot> => page.evaluate(() => {
  const read = (s: Storage) => { const o: Record<string, string> = {}; for (let i = 0; i < s.length; i++) { const k = s.key(i); if (k !== null) o[k] = s.getItem(k) ?? ''; } return o; };
  try { return { localStorage: read(window.localStorage), sessionStorage: read(window.sessionStorage) }; }
  catch { return { localStorage: {}, sessionStorage: {} }; }
}) as Promise<Snapshot>;

export async function checkBrowserStorage(options: BrowserStorageOptions): Promise<CheckResult> {
  const { scanner, context, baseUrl, path, identity, logger } = options;
  const testId = options.testId ?? 'passive.browser-storage';
  const loginUrl = new URL(path, baseUrl).toString();

  const decision = await scanner.authorize({ url: loginUrl, method: 'POST', risk: SECURITY_RISK.ACTIVE, testId, isAuthentication: true });
  if (!decision.allowed) return { skipped: true, decision: decision.decision, findings: [] };

  const browser = context.browser();
  if (!browser) {
    return { skipped: false, findings: [], inconclusive: true,
             reason: 'A separate browser context could not be opened, and signing in inside the shared one would leave the other browser checks signed in.' };
  }
  const own = await browser.newContext();
  const started = Date.now();
  try {
    const page = await own.newPage();
    const landing = await page.goto(loginUrl, { waitUntil: 'load' }).catch(() => null);
    const before = await readStores(page).catch(() => ({ localStorage: {}, sessionStorage: {} }) as Snapshot);
    const login = await performLogin(page, { strategy: 'formLogin', loginUrl, username: identity.username, password: identity.password },
      { navigationTimeoutMs: 20_000, actionTimeoutMs: 10_000 });
    const after = await readStores(page).catch(() => ({ localStorage: {}, sessionStorage: {} }) as Snapshot);

    const exchange = scanner.record({
      method: 'POST', url: loginUrl, testId, as: identity.label,
      note: 'signing in through the application\'s own form in a browser of its own, then reading what it stored',
      requestHeaders: {}, requestBody: null, status: landing?.status() ?? 0, responseHeaders: {},
      responseBody: null, durationMs: Date.now() - started
    });
    const observations = [{ signedIn: login.succeeded,
      keysAfter: { localStorage: Object.keys(after.localStorage).length, sessionStorage: Object.keys(after.sessionStorage).length } }];

    if (!login.succeeded) {
      return { skipped: false, findings: [], inconclusive: true, observations,
               reason: `Signing in as ${identity.label} in a browser did not succeed (${login.message}), so what the application stores after sign-in could not be read.` };
    }
    const stored = credentialsWrittenBySignIn(before, after);
    if (stored.length === 0) {
      return { skipped: false, findings: [], ok: true, observations,
               detail: `after signing in as ${identity.label}, neither localStorage nor sessionStorage holds anything shaped like a session credential` };
    }
    logger.warn('Sign-in wrote a credential into browser storage', { path, count: stored.length });
    const findings = stored.map(item => ({
      category: 'SensitiveBrowserStorage', testId,
      subject: `storage:${item.store}:${item.key}`,
      title: `Sign-in writes a credential into ${item.store}`,
      endpoint: path, httpMethod: 'GET', parameter: item.path, observedAsRole: identity.label,
      description: `After signing in, ${item.store} holds ${item.shape} under "${item.path}", which was not there before. `
        + 'Every script the page runs can read it. The value itself is not reproduced here or in the evidence.',
      impact: item.store === 'localStorage'
        ? 'One script injection anywhere in the application reads the session and keeps it after the browser closes.'
        : 'One script injection on any page of this tab reads the session.',
      remediation: 'Keep the session in a cookie marked HttpOnly, Secure and SameSite, which scripts cannot read.',
      cwe: 'CWE-922', cweConfidence: 'confirmed', owaspWebCategory: 'A04:2021', owaspApiCategory: 'API2:2023',
      // Reading the token needs a script injection first, which is what 'difficult' is for.
      severityFactors: new SeverityFactors('difficult', 'serious', 'none', 'credentials', 'authenticatedUsers'),
      // Seen once, and read straight out of the store: unambiguous, not reproduced.
      confidence: confidenceFrom({ reproduced: false, corroborated: false, unambiguous: true }),
      exchanges: [exchange]
    }));
    return { skipped: false, findings, observations };
  } finally {
    await own.close().catch(() => undefined);
  }
}
