import type { Page } from 'playwright';
import { watchSettling } from '../browser/settle.js';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';

/**
 * ACC-016, WCAG 2.4.7 and 2.4.11: where the keyboard is has to be seen, and not under something
 * stuck to the screen.
 *
 * The page is walked with Tab, as a keyboard user walks it. At each stop the control is
 * photographed focused and then, after focus is taken away, unfocused, in the same frame. If the
 * two pictures are the same, focus there cannot be seen: an `outline: none` with nothing in its
 * place is the commonest accessibility defect there is, and axe-core cannot see it because the
 * style only applies while focused. The text caret is hidden in both pictures, so a text box is
 * judged on its ring and not on a cursor. Transitions are finished before each picture.
 *
 * And at each stop, what is drawn at the control's centre is read: a header or banner fixed to
 * the screen painted over the focused control hides it as completely as no ring at all.
 */
/**
 * A document that is not a web page (a text or JSON download, an image) is drawn by the browser's
 * own viewer, and judging that viewer would report the browser rather than the application.
 */
export async function refuseNonHtml(page: Page): Promise<void> {
  const type = await page.evaluate(() => document.contentType).catch(() => 'text/html');
  if (type !== 'text/html' && type !== 'application/xhtml+xml') {
    throw new InconclusiveError(`The address serves ${type}, not a web page, so what is on screen is the browser's own viewer and says nothing about the application.`);
  }
}

export interface FocusStop { name: string; changedPixels: number; area: number; hiddenBy: string | null }

/** The share of a control's picture that has to change on focus for focus to count as shown. */
export const VISIBLE_SHARE = 0.01;

export async function assertFocusVisible(page: Page, maxStops = 25): Promise<void> {
  await settlePage(page);
  await refuseNonHtml(page);
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    window.scrollTo(0, 0);
  });
  const stops: FocusStop[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < maxStops; i++) {
    const settled1 = await watchSettling(page);
    await page.keyboard.press('Tab');
    await settled1.wait({ atLeastMs: 80 });
    const at = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body || el === document.documentElement) return null;
      if (!el.id) el.dataset.qanxtFocus = el.dataset.qanxtFocus ?? String(Math.random()).slice(2);
      const key = el.id ? `#${el.id}` : `[data-qanxt-focus="${el.dataset.qanxtFocus}"]`;
      const r = el.getBoundingClientRect();
      const name = (el.getAttribute('aria-label') || el.innerText || (el as HTMLInputElement).labels?.[0]?.innerText
        || el.getAttribute('placeholder') || el.getAttribute('name') || el.tagName.toLowerCase()).replace(/\s+/g, ' ').trim().slice(0, 40);
      // What is painted at the centre: the control itself, something inside it, or something on top.
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      let hiddenBy: string | null = null;
      if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) {
        for (let node: Element | null = hit; node; node = node.parentElement) {
          const position = getComputedStyle(node).position;
          if (position === 'fixed' || position === 'sticky') {
            hiddenBy = `${node.tagName.toLowerCase()}${node.id ? `#${node.id}` : ''}`;
            break;
          }
        }
      }
      return { key, name, box: { x: r.left, y: r.top, width: r.width, height: r.height }, hiddenBy,
               vw: document.documentElement.clientWidth, vh: window.innerHeight };
    });
    if (at === null || seen.has(at.key)) break;
    seen.add(at.key);
    const pad = 4;
    const x = Math.max(0, Math.floor(at.box.x - pad));
    const y = Math.max(0, Math.floor(at.box.y - pad));
    const width = Math.min(at.vw - x, Math.ceil(at.box.width + pad * 2));
    const height = Math.min(at.vh - y, Math.ceil(at.box.height + pad * 2));
    if (width < 4 || height < 4) continue;
    const clip = { x, y, width, height };
    const focused = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
    await page.evaluate(key => (document.querySelector(key) as HTMLElement | null)?.blur(), at.key);
    await page.waitForTimeout(80);
    const unfocused = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
    // Focus is put back before the next Tab, so the page's own keyboard handling sees the Tab
    // arrive on the control, as a person's would: a dialog that keeps focus inside itself does
    // so on that keypress, and a blurred control would let the walk escape it.
    await page.evaluate(key => (document.querySelector(key) as HTMLElement | null)?.focus({ preventScroll: true }), at.key);
    const a = PNG.sync.read(focused);
    const b = PNG.sync.read(unfocused);
    if (a.width !== b.width || a.height !== b.height) continue;
    const changed = pixelmatch(a.data, b.data, undefined, a.width, a.height, { threshold: 0.1 });
    stops.push({ name: at.name, changedPixels: changed, area: a.width * a.height, hiddenBy: at.hiddenBy });
  }
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.()).catch(() => undefined);

  if (stops.length === 0) {
    throw new InconclusiveError('Pressing Tab reached no control on the page, so there was no focus to look at.');
  }
  const unseen = stops.filter(s => s.changedPixels < Math.max(8, s.area * VISIBLE_SHARE));
  const hidden = stops.filter(s => s.hiddenBy !== null);
  const problems: string[] = [];
  if (unseen.length > 0) {
    problems.push(`focus cannot be seen on ${unseen.length} of ${stops.length} controls reached by Tab: `
      + `${unseen.slice(0, 6).map(s => `"${s.name}" (${s.changedPixels} of ${s.area} pixels change)`).join(', ')}`
      + `${unseen.length > 6 ? `, and ${unseen.length - 6} more` : ''} (WCAG 2.4.7)`);
  }
  if (hidden.length > 0) {
    problems.push(`${hidden.length} focused control${hidden.length === 1 ? ' is' : 's are'} under something fixed to the screen: `
      + `${hidden.slice(0, 4).map(s => `"${s.name}" under ${s.hiddenBy}`).join(', ')} (WCAG 2.4.11)`);
  }
  if (problems.length > 0) {
    throw new OracleError(`${problems.join('; and ')}. Each control was photographed focused and unfocused in the same place.`);
  }
}

/**
 * ACC-013, WCAG 2.1.2: a keyboard user can always Tab away.
 *
 * The page is walked with Tab from the top. Walking off the end of the page is the normal
 * ending: the browser takes focus to its own controls. A walk that comes back to a control it
 * has already been on has gone round in a circle, which is a trap when there are controls on
 * the page it never reached, because the keyboard cannot get to them. A circle through every
 * control is a page that wraps focus on purpose, and is not a trap; nor is one inside a dialog
 * that is open, which is what a dialog is meant to do.
 */
export async function assertNoKeyboardTrap(page: Page, maxStops = 60): Promise<void> {
  await settlePage(page);
  await refuseNonHtml(page);
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur?.(); window.scrollTo(0, 0); });
  const order: string[] = [];
  let circled: string | null = null;
  let sameControl = 0;
  for (let i = 0; i < maxStops; i++) {
    const settled2 = await watchSettling(page);
    await page.keyboard.press('Tab');
    await settled2.wait({ atLeastMs: 40 });
    const at = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body || el === document.documentElement) return null;
      el.dataset.qanxtTrap = el.dataset.qanxtTrap ?? String(Math.random()).slice(2);
      return el.dataset.qanxtTrap;
    });
    if (at === null) break;
    // Tab landing on the control it was already on is a control with parts of its own: a date
    // box takes a Tab for each of its day, month and year. Only a return to an earlier control
    // is a circle. Six Tabs held by one control is more parts than any native control has, so
    // that control is keeping the keyboard, which is a trap of its own.
    if (order[order.length - 1] === at) {
      if (++sameControl < 6) continue;
      circled = at; break;
    }
    sameControl = 0;
    if (order.includes(at)) { circled = at; break; }
    order.push(at);
  }
  if (circled === null) {
    if (order.length === 0) throw new InconclusiveError('Pressing Tab reached no control on the page.');
    if (order.length >= maxStops) throw new InconclusiveError(`The page has more than ${maxStops} controls in its Tab order, and the walk stopped there.`);
    return;
  }
  const missed = await page.evaluate((reached: string[]) => {
    const dialogOpen = Array.from(document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]'))
      .some(d => (d as HTMLElement).offsetParent !== null || getComputedStyle(d).position === 'fixed');
    const focusable = Array.from(document.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]'))
      .filter(el => !(el as HTMLButtonElement).disabled && el.tabIndex >= 0 && (el as HTMLInputElement).type !== 'hidden'
        && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden');
    const names = focusable.filter(el => !reached.includes(el.dataset.qanxtTrap ?? ''))
      .map(el => (el.getAttribute('aria-label') || el.innerText || (el as HTMLInputElement).labels?.[0]?.innerText || el.getAttribute('name') || el.tagName.toLowerCase())
        .replace(/\s+/g, ' ').trim().slice(0, 40));
    const where = (document.querySelector(`[data-qanxt-trap="${reached[0]}"]`) as HTMLElement | null)?.parentElement?.closest('[id]')?.id ?? null;
    return { dialogOpen, names, where };
  }, order);
  if (missed.dialogOpen || missed.names.length === 0) return;
  throw new OracleError(`Tab goes round ${order.length} control${order.length === 1 ? '' : 's'}${missed.where ? ` inside #${missed.where}` : ''} and back to the first, `
    + `and ${missed.names.length} control${missed.names.length === 1 ? '' : 's'} on the page cannot be reached by keyboard: `
    + `${missed.names.slice(0, 6).map(n => `"${n}"`).join(', ')}${missed.names.length > 6 ? `, and ${missed.names.length - 6} more` : ''}. `
    + 'No dialog is open, so nothing on the page asks to hold focus there (WCAG 2.1.2).');
}
