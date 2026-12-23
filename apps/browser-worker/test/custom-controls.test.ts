import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertCustomControlsOperable } from '../src/execution/custom-control-oracle.js';

/** A switch drawn as a div, with modes for what its author wrote. */
const toggle = (mode: string) => `<body style="margin:20px">
  <style>.sw{display:inline-block;width:48px;height:24px;background:#bbb;border-radius:12px}.sw.on{background:#1d4ed8}</style>
  <span>Email alerts</span> <div id="sw" class="sw" role="switch" aria-label="Email alerts" ${mode === 'unreachable' ? '' : 'tabindex="0"'} aria-checked="false"></div>
  <script>
    const sw = document.getElementById('sw');
    const flip = () => { sw.classList.toggle('on'); if ('${mode}' !== 'silent') sw.setAttribute('aria-checked', sw.classList.contains('on') ? 'true' : 'false'); };
    sw.addEventListener('click', flip);
    sw.addEventListener('keydown', e => { if ((e.key === ' ' || e.key === 'Enter') && '${mode}' !== 'mouse' && '${mode}' !== 'unreachable') { e.preventDefault(); flip(); } });
  </script></body>`;

const tabs = (keyboard: boolean, second = false) => `<body style="margin:20px"><div><div role="tablist">
  <button role="tab" id="t1" aria-selected="${!second}" tabindex="${second ? -1 : 0}">Summary</button><button role="tab" id="t2" aria-selected="${second}" tabindex="${second ? 0 : -1}">History</button></div>
  <div id="panel">${second ? 'History' : 'Summary'} panel</div></div>
  <script>
    const tabs = [document.getElementById('t1'), document.getElementById('t2')];
    const pick = i => { tabs.forEach((t, j) => { t.setAttribute('aria-selected', String(i === j)); t.tabIndex = i === j ? 0 : -1; }); tabs[i].focus(); document.getElementById('panel').textContent = tabs[i].textContent + ' panel'; };
    tabs.forEach((t, i) => t.addEventListener('click', () => pick(i)));
    ${keyboard ? "document.querySelector('[role=tablist]').addEventListener('keydown', e => { const i = tabs.indexOf(document.activeElement); if (e.key === 'ArrowRight') pick((i + 1) % 2); if (e.key === 'ArrowLeft') pick((i + 1) % 2); });" : ''}
  </script></body>`;

describe('custom controls are operable and announced', () => {
  let pool: BrowserPool; let context: BrowserContext; let page: Page;
  beforeAll(async () => { pool = new BrowserPool(true, new Logger('error', {}, () => {})); context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 }); }, 60_000);
  afterAll(async () => { await context?.close().catch(() => undefined); await pool?.close?.().catch(() => undefined); });
  const ask = async (html: string) => {
    await page?.close().catch(() => undefined); page = await context.newPage(); await page.setContent(html);
    const e = await assertCustomControlsOperable(page).then(() => undefined, (x: unknown) => x as Error);
    return { e, checked: await page.locator('#sw').getAttribute('aria-checked').catch(() => null), on: await page.locator('#sw.on').count().catch(() => 0) };
  };

  test('a switch its author finished passes, and is left as it was found', async () => {
    const r = await ask(toggle('good'));
    expect(r.e).toBeUndefined();
    expect(r.checked).toBe('false');
    expect(r.on).toBe(0);
  }, 60_000);

  test('a switch that only a click flips fails as mouse-only', async () => {
    const r = await ask(toggle('mouse'));
    expect(r.e).toBeInstanceOf(OracleError);
    expect(r.e!.message, r.e!.message).toContain('works with a mouse and not from the keyboard: "Email alerts" (switch)');
    expect(r.on).toBe(0);
  }, 60_000);

  test('a switch the keyboard cannot reach says so', async () => {
    const r = await ask(toggle('unreachable'));
    expect(r.e!.message).toContain('"Email alerts" (switch), which the keyboard cannot reach');
  }, 60_000);

  test('a switch that changes colour and never its aria-checked fails as unannounced', async () => {
    const r = await ask(toggle('silent'));
    expect(r.e).toBeInstanceOf(OracleError);
    expect(r.e!.message).toContain('changes on screen without the state it exposes changing');
    expect(r.e!.message).not.toContain('not from the keyboard');
  }, 60_000);

  test('tabs that follow the arrow keys pass, and tabs only a click moves fail', async () => {
    expect((await ask(tabs(true))).e).toBeUndefined();
    const e = (await ask(tabs(false))).e;
    expect(e!.message).toContain('"Summary" (tab)');
    // Entered where the keyboard enters it: at the selected tab, wherever that is in the list.
    expect((await ask(tabs(true, true))).e).toBeUndefined();
  }, 60_000);

  test('a control whose words act is never operated, and native controls are left to the browser', async () => {
    const r = await ask(`<button aria-pressed="false" id="sw" onclick="document.title='deleted'">Delete all payees</button><input type="checkbox" role="switch" aria-label="Native switch">`);
    expect(r.e).toBeInstanceOf(InconclusiveError);
    expect(await page.title()).not.toBe('deleted');
  }, 60_000);

  test('a widget that changes nothing either way is not a verdict', async () => {
    const r = await ask('<div role="switch" tabindex="0" aria-checked="false" aria-label="Decorative" style="width:40px;height:20px;background:#ccc"></div>');
    expect(r.e).toBeInstanceOf(InconclusiveError);
    expect(r.e!.message).toContain('none changed');
  }, 60_000);

  test('tabs built from buttons, each in the Tab order and pressed with Enter, are operable from the keyboard', async () => {
    // The shape freight-platform draws: no arrow keys, every tab its own stop, a click handler a button's Enter fires.
    const r = await ask(`<div><div role="tablist"><button role="tab" aria-selected="true">Rates</button><button role="tab" aria-selected="false">Lanes</button></div><div id="p">Rates panel</div></div>
      <script>const l = document.querySelector('[role=tablist]'); l.addEventListener('click', e => { const t = e.target.closest('[role=tab]'); if (!t) return;
        for (const o of l.querySelectorAll('[role=tab]')) o.setAttribute('aria-selected', String(o === t)); document.getElementById('p').textContent = t.textContent + ' panel'; });</script>`);
    expect(r.e).toBeUndefined();
  }, 60_000);

  test('a toggle built on a button that answers Enter but not Space is operable', async () => {
    const r = await ask(`<div id="sw" role="switch" tabindex="0" aria-checked="false" aria-label="Alerts" style="width:40px;height:20px;background:#ccc"></div>
      <script>const s = document.getElementById('sw'); const f = () => { const on = s.getAttribute('aria-checked') !== 'true'; s.setAttribute('aria-checked', String(on)); s.style.background = on ? '#1d4ed8' : '#ccc'; };
        s.addEventListener('click', f); s.addEventListener('keydown', e => { if (e.key === 'Enter') f(); });</script>`);
    expect(r.e).toBeUndefined();
    expect(r.checked).toBe('false');
  }, 60_000);
});
