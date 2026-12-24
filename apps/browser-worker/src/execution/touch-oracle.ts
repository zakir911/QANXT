import type { Page } from 'playwright';
import { watchSettling } from '../browser/settle.js';
import { InconclusiveError, OracleError } from './form-oracles.js';

/**
 * Can everything a mouse reaches by hovering be reached by touch (MOB-006)?
 *
 * Chromium applies :hover on a tap, so a menu drawn with CSS hover alone does open on a phone
 * and is not reported. What a tap cannot reach, and this reports:
 *
 * - A menu whose script opens it only for a mouse pointer (pointerType === 'mouse', or a hover
 *   media query read in script): the tap reveals nothing.
 * - A menu whose trigger is a link: the tap follows the link, so the menu is never used. That
 *   is only a defect when the page the link opens does not offer the same links either; a
 *   section page listing its sub-pages is a sound design and passes.
 *
 * The touch reading is taken in a separate touch-screen context of the same size, carrying the
 * same session, so the only difference from the mouse reading is the pointer.
 */

interface Revealed { path: string; trigger: string; triggerHref: string | null; links: Array<{ href: string; text: string }> }

const CANDIDATES = 'nav li, nav [aria-haspopup], header li, header [aria-haspopup], [role="menubar"] > *, .dropdown, .menu, [class*="dropdown"], [class*="submenu"]';

async function hoverReveals(page: Page): Promise<Revealed[]> {
  const paths: string[] = await page.evaluate((selector) => {
    const pathOf = (el: Element): string => {
      const parts: string[] = [];
      for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
        const parent: Element | null = e.parentElement;
        const index = parent ? Array.from(parent.children).filter(c => c.tagName === e!.tagName).indexOf(e) + 1 : 1;
        parts.unshift(`${e.tagName.toLowerCase()}:nth-of-type(${index})`);
      }
      return `body > ${parts.join(' > ')}`;
    };
    const hidden = (a: Element) => { const r = (a as HTMLElement).getBoundingClientRect(); return r.width === 0 || r.height === 0 || getComputedStyle(a).visibility === 'hidden'; };
    return Array.from(document.querySelectorAll(selector))
      .filter(el => { const r = (el as HTMLElement).getBoundingClientRect(); return r.width > 0 && r.height > 0; })
      .filter(el => Array.from(el.querySelectorAll('a[href]')).some(hidden))
      .slice(0, 8).map(pathOf);
  }, CANDIDATES);

  const found: Revealed[] = [];
  for (const path of paths) {
    const box = await page.locator(path).boundingBox().catch(() => null);
    if (!box) continue;
    let settling = await watchSettling(page);
    await page.mouse.move(box.x + Math.min(10, box.width / 2), box.y + box.height / 2);
    await settling.wait({ atLeastMs: 300 });
    const revealed = await page.evaluate((p) => {
      const el = document.querySelector(p);
      if (!el) return null;
      const trigger = Array.from(el.children).find(c => (c as HTMLElement).getBoundingClientRect().height > 0) as HTMLElement | undefined;
      const links = Array.from(el.querySelectorAll('a[href]'))
        .filter(a => a !== trigger && !trigger?.contains(a))
        .filter(a => { const r = (a as HTMLElement).getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(a).visibility !== 'hidden'; })
        .map(a => ({ href: (a as HTMLAnchorElement).href, text: (a.textContent ?? '').trim() }));
      const href = trigger?.matches('a[href]') ? (trigger as HTMLAnchorElement).getAttribute('href') : null;
      return { trigger: (trigger?.textContent ?? '').trim().slice(0, 40), triggerHref: href, links };
    }, path);
    settling = await watchSettling(page);
    await page.mouse.move(0, 0);
    await settling.wait({ atLeastMs: 150 });
    if (revealed && revealed.links.length > 0) found.push({ path, ...revealed });
  }
  return found;
}

/**
 * MOB-007: actions shown only while a mouse is over their row or card ("Edit", "Delete" on a
 * table row). Hidden here means no size, hidden visibility or no opacity, counting ancestors.
 */
interface RowActions { path: string; row: string; names: string[] }

const ROWS = 'main tr, table tr, [role="row"], main li, main article, main [class*="card"]';

const visibleIn = (root: Element, names: string[] | null): string[] => {
  const shown = (el: Element): boolean => {
    const r = (el as HTMLElement).getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    }
    return true;
  };
  const nameOf = (el: Element) => ((el.getAttribute('aria-label') ?? el.textContent) ?? '').trim().slice(0, 30);
  return Array.from(root.querySelectorAll('button, a[href], [role="button"]'))
    .filter(el => shown(el)).map(nameOf).filter(n => n && (names === null || names.includes(n)));
};

async function hoverActions(page: Page): Promise<RowActions[]> {
  const rows: Array<{ path: string; row: string; hidden: string[] }> = await page.evaluate(({ selector, visibleSrc }) => {
    const visible = new Function(`return (${visibleSrc})`)() as (root: Element, names: string[] | null) => string[];
    const pathOf = (el: Element): string => {
      const parts: string[] = [];
      for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
        const parent: Element | null = e.parentElement;
        const index = parent ? Array.from(parent.children).filter(c => c.tagName === e!.tagName).indexOf(e) + 1 : 1;
        parts.unshift(`${e.tagName.toLowerCase()}:nth-of-type(${index})`);
      }
      return `body > ${parts.join(' > ')}`;
    };
    const nameOf = (el: Element) => ((el.getAttribute('aria-label') ?? el.textContent) ?? '').trim().slice(0, 30);
    return Array.from(document.querySelectorAll(selector))
      .filter(el => !el.closest('nav, header'))
      .filter(el => { const r = (el as HTMLElement).getBoundingClientRect(); return r.width > 0 && r.height > 0; })
      .map(el => {
        const all = Array.from(el.querySelectorAll('button, a[href], [role="button"]')).map(nameOf).filter(Boolean);
        const shown = new Set(visible(el, null));
        const copy = el.cloneNode(true) as Element;
        copy.querySelectorAll('button, a[href], [role="button"]').forEach(c => c.remove());
        return { path: pathOf(el), row: (copy.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 30), hidden: all.filter(n => !shown.has(n)) };
      })
      .filter(r => r.hidden.length > 0).slice(0, 6);
  }, { selector: ROWS, visibleSrc: visibleIn.toString() });

  const found: RowActions[] = [];
  for (const row of rows) {
    const box = await page.locator(row.path).boundingBox().catch(() => null);
    if (!box) continue;
    let settling = await watchSettling(page);
    await page.mouse.move(box.x + 3, box.y + box.height / 2);
    await settling.wait({ atLeastMs: 250 });
    const names = await page.evaluate(({ p, names, visibleSrc }) => {
      const el = document.querySelector(p); if (!el) return [];
      return (new Function(`return (${visibleSrc})`)() as (root: Element, n: string[]) => string[])(el, names);
    }, { p: row.path, names: row.hidden, visibleSrc: visibleIn.toString() });
    settling = await watchSettling(page);
    await page.mouse.move(0, 0);
    await settling.wait({ atLeastMs: 100 });
    if (names.length > 0) found.push({ path: row.path, row: row.row, names: [...new Set(names)] });
  }
  return found;
}

export async function assertHoverContentReachableByTouch(page: Page, timeoutMs = 15000): Promise<string> {
  const menus = await hoverReveals(page);
  const actions = await hoverActions(page);
  if (menus.length === 0 && actions.length === 0) return 'Nothing on the page is revealed only by hovering.';
  const browser = page.context().browser();
  if (!browser) throw new InconclusiveError('No browser to open a touch-screen context in.');
  const viewport = page.viewportSize() ?? { width: 1280, height: 720 };
  const touch = await browser.newContext({ hasTouch: true, isMobile: false, viewport, storageState: await page.context().storageState() });
  const problems: string[] = [];
  try {
    for (const menu of menus) {
      const tab = await touch.newPage();
      try {
        await tab.goto(page.url(), { waitUntil: 'domcontentloaded', timeout: timeoutMs });
        const trigger = tab.locator(`${menu.path} > *`).filter({ hasText: menu.trigger }).first();
        if (await trigger.count() === 0 || !(await trigger.isVisible())) continue;
        const before = tab.url();
        const settling = await watchSettling(tab);
        await trigger.tap({ timeout: timeoutMs });
        await settling.wait({ atLeastMs: 400 });
        await tab.waitForLoadState('domcontentloaded').catch(() => undefined);
        const shown = async () => tab.evaluate((hrefs: string[]) => hrefs.filter(h => Array.from(document.querySelectorAll('a[href]'))
          .some(a => (a as HTMLAnchorElement).href === h && (a as HTMLElement).getBoundingClientRect().height > 0
            && getComputedStyle(a).visibility !== 'hidden')).length, menu.links.map(l => l.href));
        const reachable = await shown();
        const names = menu.links.slice(0, 4).map(l => `"${l.text || l.href}"`).join(', ');
        if (tab.url() !== before) {
          if (reachable < menu.links.length)
            problems.push(`tapping "${menu.trigger}" follows its link to ${new URL(tab.url()).pathname}, which does not offer ${names} either, so on a touch screen those links cannot be reached from here`);
        } else if (reachable < menu.links.length) {
          problems.push(`tapping "${menu.trigger}" does not open what hovering it shows (${names}); the menu responds to a mouse pointer only`);
        }
      } finally { await tab.close(); }
    }
    for (const row of actions) {
      const tab = await touch.newPage();
      try {
        await tab.goto(page.url(), { waitUntil: 'domcontentloaded', timeout: timeoutMs });
        const box = await tab.locator(row.path).boundingBox().catch(() => null);
        if (!box) continue;
        const before = tab.url();
        const settling = await watchSettling(tab);
        await tab.touchscreen.tap(box.x + 3, box.y + box.height / 2);
        await settling.wait({ atLeastMs: 400 });
        await tab.waitForLoadState('domcontentloaded').catch(() => undefined);
        const navigated = tab.url() !== before;
        const reached = await tab.evaluate(({ p, names, visibleSrc }) => {
          const root = p ? document.querySelector(p) : document.body; if (!root) return [];
          return (new Function(`return (${visibleSrc})`)() as (r: Element, n: string[]) => string[])(root, names);
        }, { p: navigated ? null : row.path, names: row.names, visibleSrc: visibleIn.toString() });
        const missing = row.names.filter(n => !reached.includes(n));
        if (missing.length === 0) continue;
        const names = missing.slice(0, 4).map(n => `"${n}"`).join(', ');
        problems.push(navigated
          ? `tapping the row "${row.row}" opens ${new URL(tab.url()).pathname}, which does not offer ${names}, the actions a mouse sees on hovering the row`
          : `tapping the row "${row.row}" does not show ${names}, which appear only while a mouse is over it`);
      } finally { await tab.close(); }
    }
  } finally { await touch.close(); }
  if (problems.length > 0) {
    throw new OracleError(`${problems.length === 1 ? 'Something' : `${problems.length} things`} reached by hovering cannot be reached by touch: ${problems.join('; ')}. `
      + 'The touch reading was taken in a touch-screen browser of the same size with the same session, so the pointer is the only difference.');
  }
  return [menus.length ? `${menus.length} menu(s) revealed by hovering also open on a tap or lead to a page offering the same links.` : '',
    actions.length ? `${actions.length} row(s) whose actions appear on hover also show them on a tap.` : ''].filter(Boolean).join(' ');
}
