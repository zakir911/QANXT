import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { EvidenceCollector } from '../src/execution/evidence-collector.js';
import { SecretMasker } from '../src/security/masker.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError, type Observations } from '../src/execution/form-oracles.js';
import { assertAccess, assertSearchFinds, searchVariants, pathMatches, refusalReasons } from '../src/execution/owner-expectations-oracle.js';

/**
 * What an owner stated about access and search, read in a real browser. The shapes that must be
 * told apart: every way of refusing (a status, a move to sign-in, the words), a page that only
 * talks about permissions and refuses nothing, a crash (which decides nothing), a control shown,
 * hidden, disabled or drawn late, and a search that ignores what is typed.
 */
const ROWS = ['TESCO STORES 4.20', 'AMAZON MARKETPLACE 12.00', 'TFL TRAVEL 2.80'];

function site(): Server {
  return createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const html = (status: number, body: string) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><html><body>${body}</body></html>`); };
    switch (url.pathname) {
      case '/admin': return html(200, '<h1>Admin</h1><button>Freeze account</button>');
      case '/admin-403': return html(403, '<h1>Admin</h1>');
      case '/admin-redirect': res.writeHead(302, { location: '/login' }); return res.end();
      case '/admin-elsewhere': res.writeHead(302, { location: '/home' }); return res.end();
      case '/home': return html(200, '<h1>Home</h1>');
      case '/login': return html(200, '<form><label>User <input name=u></label><label>Password <input type=password name=p></label><button>Sign in</button></form>');
      case '/admin-words': return html(200, '<h1>Admin</h1><p>Access denied. You do not have permission to view this page.</p>');
      case '/admin-disabled': return html(200, '<h1>Admin</h1><button disabled>Freeze account</button>');
      case '/admin-hidden': return html(200, '<h1>Admin</h1><button style="display:none">Freeze account</button>');
      case '/admin-late': return html(200, '<h1>Admin</h1><div id=a></div><script>setTimeout(()=>{document.getElementById("a").innerHTML="<button>Freeze account</button>"},800)</script>');
      case '/settings/permissions': return html(200, '<h1>Permissions</h1><p>Manage which role has which permission.</p>');
      case '/crash': return html(500, '<h1>Something went wrong</h1>');
      case '/accounts/acc-1001': return html(200, '<h1>Account</h1>');
      case '/transactions':
      case '/transactions-ignores': {
        const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
        const shown = url.pathname === '/transactions-ignores' ? ROWS : ROWS.filter(r => r.toLowerCase().includes(q));
        return html(200, `<form><label>Search <input type=search name=q value=""></label></form><ul>${shown.map(r => `<li>${r}</li>`).join('')}</ul>`);
      }
      // A filter drawn in the page that does nothing at all for a term with capitals in it, so
      // whatever the previous search left on the screen stays there.
      case '/tx-stale': return html(200, `<input type=search aria-label=Search id=q><ul id=l></ul><script>
        const rows = ${JSON.stringify(ROWS)};
        const draw = v => { document.getElementById('l').innerHTML = rows.filter(r => r.toLowerCase().includes(v.trim().toLowerCase())).map(r => '<li>' + r + '</li>').join(''); };
        draw('');
        document.getElementById('q').addEventListener('input', e => { if (!/[A-Z]/.test(e.target.value)) draw(e.target.value); });
      </script>`);
      // FUN-039: one way each of getting a typed search wrong.
      case '/tx-untrimmed':
      case '/tx-case':
      case '/tx-whole': {
        const raw = url.searchParams.get('q') ?? '';
        const shown = ROWS.filter(r => url.pathname === '/tx-untrimmed' ? r.toLowerCase().includes(raw.toLowerCase())
          : url.pathname === '/tx-case' ? r.includes(raw.trim())
          : r.toLowerCase().split(/\s+/).includes(raw.trim().toLowerCase()));
        return html(200, `<form><label>Search <input type=search name=q value=""></label></form><ul>${shown.map(r => `<li>${r}</li>`).join('')}</ul>`);
      }
      case '/labelled-search': {
        const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
        return html(200, `<form method=get><label for=q>Description contains</label><input id=q name=q><button type=submit>Search</button></form>`
          + `<table>${ROWS.filter(r => r.toLowerCase().includes(q)).map(r => `<tr><td>${r}</td></tr>`).join('')}</table>`);
      }
      case '/no-search': return html(200, `<ul>${ROWS.map(r => `<li>${r}</li>`).join('')}</ul>`);
      default: res.writeHead(404); return res.end();
    }
  });
}

describe('owner-stated access and search, in a browser', () => {
  let server: Server; let base: string; let pool: BrowserPool; let context: BrowserContext; let page: Page;
  let collector: EvidenceCollector; let networkMark = 0;
  const logger = new Logger('error', {}, () => {});
  const obs = (): Observations => ({
    network: () => collector.getNetworkEvents(), console: () => collector.getConsoleEvents(),
    settle: () => collector.settle(), networkMarkAtLastNavigation: () => networkMark,
    resources: () => collector.getResourceLoads(), resourceMarkAtLastNavigation: () => 0,
    urlAtLastNavigation: () => undefined, urlBeforeLastAction: () => undefined,
    textDigestBeforeLastAction: () => undefined, networkMarkBeforeLastAction: () => 0, workDir: '.'
  });
  const open = async (route: string) => {
    await collector.settle();
    networkMark = collector.getNetworkEvents().length;
    await page.goto(`${base}${route}`, { waitUntil: 'load' });
  };
  const access = (expect: string, path: string, control?: string) =>
    assertAccess(page, obs(), JSON.stringify({ expect, path, control }), 4000).then(() => 'passed', (e: Error) => e);

  beforeAll(async () => {
    server = site();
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
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('each way of refusing counts as refused', async () => {
    await open('/admin-403'); expect(await access('refused', '/admin-403')).toBe('passed');
    await open('/admin-redirect'); expect(await access('refused', '/admin-redirect')).toBe('passed');
    await open('/admin-words'); expect(await access('refused', '/admin-words')).toBe('passed');
  });

  test('a screen that is shown fails a stated refusal, saying what it answered', async () => {
    await open('/admin');
    const failure = await access('refused', '/admin');
    expect(failure).toBeInstanceOf(OracleError);
    expect((failure as Error).message).toMatch(/Expected \/admin to be refused to this account, but it was shown: it answered HTTP 200 at \/admin/);
  });

  test('an open screen passes a stated permission, including one that only talks about permissions', async () => {
    await open('/admin'); expect(await access('allowed', '/admin')).toBe('passed');
    await open('/settings/permissions'); expect(await access('allowed', '/settings/permissions')).toBe('passed');
  });

  test('a refused screen fails a stated permission and names how it was refused', async () => {
    await open('/admin-403');
    expect(((await access('allowed', '/admin-403')) as Error).message).toMatch(/the page answered HTTP 403/);
    await open('/admin-redirect');
    expect(((await access('allowed', '/admin-redirect')) as Error).message).toMatch(/sent the account to a sign-in page \(\/login\)/);
  });

  test('a screen that quietly sends the account somewhere else is not open to it, nor refused in so many words', async () => {
    await open('/admin-elsewhere');
    expect(((await access('allowed', '/admin-elsewhere')) as Error).message).toMatch(/it was moved to \/home/);
    expect(await access('refused', '/admin-elsewhere'), 'a move to an ordinary page is not one of the ways of refusing').toBeInstanceOf(OracleError);
  });

  test('a server error decides nothing either way', async () => {
    await open('/crash');
    expect(await access('refused', '/crash')).toBeInstanceOf(InconclusiveError);
    expect(await access('allowed', '/crash')).toBeInstanceOf(InconclusiveError);
  });

  test('a control is offered only when it is shown and usable, including one drawn late', async () => {
    await open('/admin'); expect(await access('offered', '/admin', 'Freeze account')).toBe('passed');
    await open('/admin-late'); expect(await access('offered', '/admin-late', 'Freeze account')).toBe('passed');
    await open('/admin-disabled');
    expect(((await access('offered', '/admin-disabled', 'Freeze account')) as Error).message).toMatch(/cannot be used \(hidden or disabled\)/);
    await open('/settings/permissions');
    expect(((await access('offered', '/settings/permissions', 'Freeze account')) as Error).message).toMatch(/no control of that name/);
  });

  test('a control is withheld when absent, hidden or disabled, and not when it is offered', async () => {
    for (const route of ['/admin-disabled', '/admin-hidden', '/settings/permissions']) {
      await open(route); expect(await access('withheld', route, 'Freeze account'), route).toBe('passed');
    }
    await open('/admin');
    expect(((await access('withheld', '/admin', 'Freeze account')) as Error).message).toMatch(/is shown and can be used/);
    await open('/admin-late');
    expect(await access('withheld', '/admin-late', 'Freeze account'), 'a control drawn after the page settles is still offered').toBeInstanceOf(OracleError);
  });

  test('whether a refused screen offers a control is not a question it can answer', async () => {
    await open('/admin-403');
    const result = await access('withheld', '/admin-403', 'Freeze account');
    expect(result).toBeInstanceOf(InconclusiveError);
    expect((result as Error).message).toMatch(/itself was refused/);
  });

  test('where the account landed is read from the page as it is, with {id} standing for a segment', async () => {
    await open('/accounts/acc-1001');
    expect(await access('lands', '/accounts/{id}')).toBe('passed');
    expect(((await access('lands', '/admin')) as Error).message).toMatch(/landed on \/accounts\/acc-1001/);
  });

  test('a search on known data shows the row, and a search for nothing does not', async () => {
    await open('/transactions');
    expect(await assertSearchFinds(page, obs(), JSON.stringify({ term: 'tesco', finds: 'TESCO STORES' }), 4000).then(() => 'passed')).toBe('passed');
  });

  test('a search that misses the row fails, naming both', async () => {
    await open('/transactions');
    const failure = await assertSearchFinds(page, obs(), JSON.stringify({ term: 'sainsbury', finds: 'SAINSBURY' }), 4000).catch(e => e);
    expect(failure).toBeInstanceOf(OracleError);
    expect(failure.message).toBe('Searching for "sainsbury" did not show "SAINSBURY".');
  });

  test('a search that misses the term typed with spaces, in another case or in part fails, naming each', async () => {
    const ask = async (path: string, term: string, exact?: boolean) => {
      await open(path);
      return assertSearchFinds(page, obs(), JSON.stringify({ term, finds: 'TESCO STORES', ...(exact ? { exact } : {}) }), 4000).then(() => 'passed', e => e);
    };
    const untrimmed = await ask('/tx-untrimmed', 'tesco');
    expect(untrimmed).toBeInstanceOf(OracleError);
    expect(untrimmed.message).toContain('searching for "  tesco  " (with spaces around it) does not');
    const caseBound = await ask('/tx-case', 'TESCO');
    expect(caseBound).toBeInstanceOf(OracleError);
    expect(caseBound.message).toContain('"tesco" (in a different case)');
    expect(caseBound.message).toContain('add "exact" to the search line');
    const whole = await ask('/tx-whole', 'tesco');
    expect(whole).toBeInstanceOf(OracleError);
    expect(whole.message).toContain('"tes" (its first part)');
    // A variant that leaves the screen as it was must not pass on what the search before it showed.
    const stale = await ask('/tx-stale', 'tesco');
    expect(stale).toBeInstanceOf(OracleError);
    expect(stale.message).toContain('"TESCO" (in a different case)');
    // Stated exact, a whole-term search is right; stray spaces are still asked.
    expect(await ask('/tx-whole', 'tesco', true)).toBe('passed');
    expect(await ask('/tx-case', 'TESCO', true)).toBe('passed');
    expect((await ask('/tx-untrimmed', 'tesco', true)).message).toContain('with spaces around it');
  }, 60_000);

  test('the variants of a term', () => {
    expect(searchVariants('Tesco', false)).toEqual([
      { term: '  Tesco  ', what: 'with spaces around it' }, { term: 'tESCO', what: 'in a different case' }, { term: 'Tes', what: 'its first part' }]);
    expect(searchVariants('123', false)).toEqual([{ term: '  123  ', what: 'with spaces around it' }]);
    expect(searchVariants('Tesco', true)).toEqual([{ term: '  Tesco  ', what: 'with spaces around it' }]);
  });

  test('a page that shows the row whatever is searched proves nothing about the search', async () => {
    await open('/transactions-ignores');
    const result = await assertSearchFinds(page, obs(), JSON.stringify({ term: 'tesco', finds: 'TESCO STORES' }), 4000).catch(e => e);
    expect(result).toBeInstanceOf(InconclusiveError);
    expect(result.message).toMatch(/shown after searching for "qanxt-no-match-[a-z0-9]+" as well/);
  });

  test('a plain text box in a form whose button says Search is the search box', async () => {
    await open('/labelled-search');
    expect(await assertSearchFinds(page, obs(), JSON.stringify({ term: 'amazon', finds: 'AMAZON MARKETPLACE' }), 4000).then(() => 'passed')).toBe('passed');
  });

  test('no search box is said, not failed', async () => {
    await open('/no-search');
    expect(await assertSearchFinds(page, obs(), JSON.stringify({ term: 'tesco', finds: 'TESCO' }), 4000).catch(e => e)).toBeInstanceOf(InconclusiveError);
  });
});

describe('reading a refusal', () => {
  test('a path shape matches one segment per placeholder, and a trailing slash is the same page', () => {
    expect(pathMatches('/accounts/{id}', '/accounts/acc-1')).toBe(true);
    expect(pathMatches('/accounts/{id}', '/accounts/acc-1/edit')).toBe(false);
    expect(pathMatches('/admin', '/admin/')).toBe(true);
    expect(pathMatches('/admin', '/administrator')).toBe(false);
  });

  test('a move to a page that is not a sign-in is not a refusal on its own', () => {
    expect(refusalReasons('/admin', { path: '/dashboard', passwordShown: false })).toEqual([]);
    expect(refusalReasons('/admin', { path: '/auth/login', passwordShown: false })).toHaveLength(1);
    expect(refusalReasons('/admin', { status: 404, path: '/admin', passwordShown: false })).toEqual(['the page answered HTTP 404']);
  });
});
