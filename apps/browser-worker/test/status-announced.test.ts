import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertStatusAnnounced } from '../src/execution/status-message-oracle.js';

/**
 * ACC-028. One form, a message shown on an empty submission, and the ways it can reach a
 * screen reader or fail to:
 *   silent      a plain <p> appears                                   fail
 *   live        the same text inside role=status                      pass
 *   alert       an element with role=alert inserted                   pass
 *   focus       focus moved to the message (tabindex=-1)              pass
 *   described   focus moved to the field, which aria-describedby's it pass
 *   mixed       a live summary and one plain field hint               fail, naming the hint
 */
const form = (mode: string) => `<body><h1>Add payee</h1>
  <form id="f" novalidate><label for="sc">Sort code</label><input id="sc" name="sc"><div id="out" ${mode === 'live' || mode === 'mixed' ? 'role="status"' : ''}></div>
  <button id="go" type="submit">Save payee</button></form>
  <script>
    document.getElementById('f').addEventListener('submit', e => {
      e.preventDefault();
      const mode = '${mode}', out = document.getElementById('out');
      if (mode === 'alert') { const a = document.createElement('div'); a.setAttribute('role', 'alert'); a.textContent = 'Please enter your sort code'; document.body.appendChild(a); return; }
      if (mode === 'native') return;
      const p = document.createElement('p'); p.id = 'msg'; p.textContent = 'Please enter your sort code';
      if (mode === 'mixed') { out.textContent = 'There is 1 problem'; p.textContent = 'Six digits, like 12-34-56'; document.getElementById('f').appendChild(p); return; }
      (mode === 'live' ? out : document.getElementById('f')).appendChild(p);
      if (mode === 'focus') { p.tabIndex = -1; p.focus(); }
      if (mode === 'described') { document.getElementById('sc').setAttribute('aria-describedby', 'msg'); document.getElementById('sc').focus(); }
    });
  </script></body>`;

describe('status messages are announced', () => {
  let pool: BrowserPool; let context: BrowserContext; let page: Page;
  beforeAll(async () => { pool = new BrowserPool(true, new Logger('error', {}, () => {})); context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 }); }, 60_000);
  afterAll(async () => { await context?.close().catch(() => undefined); await pool?.close?.().catch(() => undefined); });
  const ask = async (mode: string) => {
    await page?.close().catch(() => undefined); page = await context.newPage(); await page.setContent(form(mode));
    return assertStatusAnnounced(page, page.locator('#go')).then(() => undefined, (e: unknown) => e as Error);
  };

  test('a message nobody announces fails, quoting it', async () => {
    const e = await ask('silent');
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toContain('"Please enter your sort code"');
  }, 60_000);

  test.each(['live', 'alert', 'focus', 'described'])('a message carried by %s passes', async mode => {
    expect(await ask(mode)).toBeUndefined();
  }, 60_000);

  test('a live summary does not excuse a hint outside it', async () => {
    const e = await ask('mixed');
    expect(e!.message).toContain('1 of 2 messages');
    expect(e!.message).toContain('"Six digits, like 12-34-56"');
    expect(e!.message).not.toContain('There is 1 problem');
  }, 60_000);

  test('a page that says nothing is not a verdict', async () => {
    expect(await ask('native')).toBeInstanceOf(InconclusiveError);
  }, 60_000);
});
