/**
 * Which accounts a screen offers its controls to — the other half of an authorization fact.
 *
 * `authz.vertical` wrote the rule down long before anything could supply it: *a control the
 * privileged user is shown and the lesser user is not is the application declaring the route
 * restricted*. Both authorization checks were reduced to reading the witness screen over HTTP
 * with no browser, which works on server-rendered markup and reads a shell on anything
 * client-rendered — so on clinic-spa the honest answer was "neither copy of this screen names
 * this endpoint" and the finding could only rest on a configured role, at `likely`.
 *
 * The evidence was in the run and being thrown away twice over. The extra-account pass had each
 * page open in a real browser and recorded only its links. And for an application whose session
 * lives in the page it did not run at all: clinic-spa's own log read *"2 further accounts were
 * configured, and the application was not mapped as any of them"*, which excluded by
 * construction exactly the applications this matters most for.
 *
 * The fixture is clinic-spa's shape rather than clinic-spa, so the two accounts and the one
 * differing control are the only variables: one screen, the same status for both, the control
 * drawn for one of them and wired to an address by a click handler.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Crawler } from '../src/discovery/crawler.js';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import type { BrowserContext } from 'playwright';
import type { DiscoveryReport } from '@qa-nxt/shared-types';

function scheduler(): Promise<{ baseUrl: string; server: Server }> {
  const sessions = new Map<string, string>();
  const server = createServer((request, response) => {
    const path = (request.url ?? '/').split('?')[0];
    // The token arrives in a header, from a variable the page holds. Not a cookie: a cookie
    // survives a document load, so a fixture using one is not the shape this test is about and
    // would let a crawl that loads addresses pass. Mutation caught exactly that.
    const token = String(request.headers['x-session'] ?? '') || undefined;
    const role = token ? sessions.get(token) : undefined;
    const json = (code: number, body: unknown) => {
      response.writeHead(code, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };

    if (path === '/api/session' && request.method === 'POST') {
      let body = '';
      request.on('data', chunk => { body += chunk; });
      request.on('end', () => {
        const who = String(JSON.parse(body || '{}').username ?? '');
        const issued = `tok-${who}`;
        sessions.set(issued, who === 'reception' ? 'receptionist' : 'clinician');
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ token: issued }));
      });
      return;
    }
    request.resume();
    if (path === '/api/me') return role ? json(200, { role }) : json(401, { error: 'sign in' });
    if (path === '/api/appointments' && request.method === 'GET') {
      return role ? json(200, [{ id: 'apt-1', patient: 'A. Patient' }]) : json(401, {});
    }
    if (/^\/api\/appointments\/[^/]+\/cancel$/.test(path) && request.method === 'POST') {
      // The planted flaw, so the two halves join to something: withheld in the interface,
      // permitted to anybody signed in.
      return role ? json(200, { cancelled: true }) : json(401, {});
    }

    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(`<!doctype html><title>Scheduler</title><div id="root"></div><script>
      // Held in a variable, so a document load signs this session out. That is the shape the
      // multi-account pass used to refuse outright.
      let token = null;
      const api = (p, init) => fetch(p, {
        ...(init ?? {}),
        headers: { ...((init ?? {}).headers ?? {}), ...(token ? { 'x-session': token } : {}) }
      }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
      async function render() {
        const me = await api('/api/me');
        const root = document.getElementById('root');
        if (me.status !== 200) {
          root.innerHTML = '<h1>Sign in</h1><form id="in">'
            + '<label for="u">Username</label><input id="u" name="username" value="dr.okafor">'
            + '<label for="p">Password</label><input id="p" name="password" type="password" value="pw">'
            + '<button type="submit">Sign in</button></form>';
          document.getElementById('in').addEventListener('submit', async e => {
            e.preventDefault();
            const signedIn = await api('/api/session', { method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ username: document.getElementById('u').value }) });
            token = signedIn.body?.token ?? null;
            // Lands on a route of its own, as an application does rather than leaving the
            // signed-in screen at the sign-in address. Without this the only page the crawl
            // ever maps is the login screen it mapped before signing in, and there is no
            // second reading of anything to compare.
            history.pushState({}, '', '/schedule');
            render();
          });
          return;
        }
        const appts = await api('/api/appointments');
        root.innerHTML = '<h1>Schedule</h1><nav><a href="/schedule">Schedule</a>'
          + '<a href="/patients">Patients</a></nav>'
          + (appts.body ?? []).map(a => '<div>' + a.patient
              // Drawn for everybody and hidden for the receptionist, which is the second way
              // an application withholds an action — and the one that reads backwards if a
              // reader counts controls it cannot see. Mutation caught that too: a fixture that
              // simply omitted the control let "count everything" pass.
              + '<button data-testid="cancel-' + a.id + '"'
              + (me.body.role === 'receptionist' ? ' style="display:none"' : '')
              + '>Cancel</button></div>').join('');
        document.querySelectorAll('[data-testid^="cancel-"]').forEach(b =>
          b.addEventListener('click', async () => {
            await api('/api/appointments/' + b.getAttribute('data-testid').slice(7) + '/cancel',
              { method: 'POST' });
            render();
          }));
        document.querySelectorAll('nav a').forEach(a =>
          a.addEventListener('click', e => {
            e.preventDefault();
            history.pushState({}, '', a.getAttribute('href'));
            render();
          }));
      }
      window.addEventListener('popstate', render);
      render();
    </script>`);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    resolve({ baseUrl: `http://127.0.0.1:${address.port}`, server });
  }));
}

describe('a control one account is shown and another is not', () => {
  let pool: BrowserPool | undefined;
  let context: BrowserContext | undefined;
  let app: { baseUrl: string; server: Server } | undefined;
  let artifactDir = '';
  let report: DiscoveryReport;

  beforeAll(async () => {
    app = await scheduler();
    artifactDir = await mkdtemp(join(tmpdir(), 'qanxt-controls-'));
    pool = new BrowserPool({ maxContexts: 1 }, new Logger('error', {}, () => {}));
    context = await pool.createContext('chromium', {
      defaultTimeoutMs: 10_000, navigationTimeoutMs: 20_000
    });
    const crawler = new Crawler(context, {
      baseUrl: app.baseUrl,
      artifactDir,
      navigationTimeoutMs: 20_000,
      auth: {
        strategy: 'formLogin',
        loginUrl: app.baseUrl,
        username: 'dr.okafor',
        password: 'pw',
        additionalIdentities: [
          { label: 'reception', username: 'reception', password: 'pw', role: 'readonly' }
        ]
      },
      budget: {
        allowedHosts: ['127.0.0.1'], excludedPathPrefixes: [],
        maxDepth: 3, maxPages: 8, maxActions: 40, maxInstancesPerRouteShape: 3,
        timeoutSeconds: 150, allowPrivateNetworks: true, respectRobotsTxt: false,
        interactionMode: 'interactive', allowStateChangingClicks: true
      }
    }, new Logger('error', {}, () => {}));
    report = await crawler.run('run-under-test', 'worker-test');
  }, 300_000);

  afterAll(async () => {
    await pool?.close();
    await new Promise<void>(resolve => app?.server.close(() => resolve()));
    if (artifactDir) await rm(artifactDir, { recursive: true, force: true });
  });

  /** Every page that was read as more than one account. */
  const entries = () => report.controlsOfferedTo ?? [];

  it('reads a screen as more than one account, even with the session in the page', () => {
    // The bail this replaces returned before any of this, on exactly this shape of
    // application, and said a second sign-in could not be driven the same way.
    expect(entries().length,
      `progress log:\n${report.progressLog}`).toBeGreaterThan(0);
  });

  it('records the Cancel control as shown to one account and withheld from the other', () => {
    const screen = entries().find(entry =>
      Object.values(entry.byAccount).some(names => names.includes('Cancel')));
    expect(screen, `recorded: ${JSON.stringify(entries())}`).toBeDefined();

    const accounts = Object.entries(screen!.byAccount);
    const shown = accounts.filter(([, names]) => names.includes('Cancel')).map(([who]) => who);
    const withheld = accounts.filter(([, names]) => !names.includes('Cancel')).map(([who]) => who);

    expect(shown.length, `shown to: ${shown.join(', ')}`).toBeGreaterThan(0);
    expect(withheld.some(who => who.includes('reception')),
      `withheld from: ${withheld.join(', ')}`).toBe(true);
  });

  it('a control both accounts are shown is not read as withheld from either', () => {
    // The paired acceptance case — and the one I have now chosen badly three times, so it is
    // chosen here by what it has to rule out: a reader that recorded nothing for the second
    // account would satisfy the test above and make every control look restricted.
    const screen = entries().find(entry =>
      Object.values(entry.byAccount).some(names => names.includes('Schedule')));
    expect(screen, `recorded: ${JSON.stringify(entries())}`).toBeDefined();

    const readings = Object.values(screen!.byAccount);
    expect(readings.length, 'only one account was read, so nothing is being compared')
      .toBeGreaterThan(1);
    expect(readings.every(names => names.includes('Schedule')),
      `by account: ${JSON.stringify(screen!.byAccount)}`).toBe(true);
  });
});
