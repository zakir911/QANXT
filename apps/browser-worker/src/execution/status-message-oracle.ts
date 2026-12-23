import type { Locator, Page } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';
import { refuseNonHtml } from './focus-oracles.js';

/**
 * ACC-028, WCAG 4.1.3: a message the page shows in answer to something the user did reaches a
 * screen-reader user without anyone having to go looking for it.
 *
 * The submit control is pressed from the keyboard, with the required fields left empty, so the
 * page always has something to say and nothing is saved. Every block of text that appears is
 * then asked how a person who cannot see it would learn of it. Any one of these is enough:
 *
 * - it is inside a live region (role status, alert or log, `aria-live` polite or assertive, an
 *   `<output>`), so the screen reader reads it as it arrives;
 * - focus moved onto it or into it, so it is read where focus landed;
 * - the control focus is on names it, through `aria-describedby` or `aria-errormessage`, so it
 *   is read with that control.
 *
 * Text that none of those carry is announced to nobody: a sighted user sees "Please enter your
 * sort code" and a screen-reader user hears nothing at all. A form that the browser's own
 * validation stops shows no text of the page's, and a submission that loads another page is a
 * fresh document that a screen reader reads from the top; neither is a verdict.
 */
export async function assertStatusAnnounced(page: Page, submit: Locator): Promise<void> {
  await settlePage(page);
  await refuseNonHtml(page);
  const before = new URL(page.url());
  await page.evaluate(() => {
    const seen = new Set<string>();
    for (const el of Array.from(document.body.querySelectorAll('*'))) {
      const own = Array.from(el.childNodes).filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent ?? '').join(' ').replace(/\s+/g, ' ').trim();
      if (own) seen.add(own);
    }
    (window as unknown as { __qanxtTextBefore: string[] }).__qanxtTextBefore = Array.from(seen);
  });
  await submit.first().focus({ timeout: 3000 });
  await submit.first().press('Enter');
  await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => undefined);
  await page.waitForTimeout(800);
  const after = new URL(page.url());
  const loaded = await page.evaluate(() => !(window as unknown as { __qanxtTextBefore?: string[] }).__qanxtTextBefore).catch(() => true);
  if (loaded || after.pathname !== before.pathname || after.search !== before.search) {
    throw new InconclusiveError('Submitting loaded another page, which a screen reader reads from the top, so there was no status message on this page to ask about.');
  }
  const read = await page.evaluate(() => {
    const before = new Set((window as unknown as { __qanxtTextBefore: string[] }).__qanxtTextBefore);
    const visible = (el: Element) => {
      if ((el as HTMLElement).closest('[hidden], [aria-hidden="true"]')) return false;
      const style = getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && el.getClientRects().length > 0;
    };
    const live = (el: Element) => Boolean(el.closest('[role="status"], [role="alert"], [role="log"], [aria-live="polite"], [aria-live="assertive"], output'));
    const active = document.activeElement;
    const described = new Set<string>();
    for (const attr of ['aria-describedby', 'aria-errormessage', 'aria-labelledby']) {
      for (const id of (active?.getAttribute(attr) ?? '').split(/\s+/).filter(Boolean)) described.add(id);
    }
    const namedByFocus = (el: Element) => {
      for (let node: Element | null = el; node; node = node.parentElement) if (node.id && described.has(node.id)) return true;
      return false;
    };
    const messages: Array<{ text: string; announced: boolean }> = [];
    for (const el of Array.from(document.body.querySelectorAll('*'))) {
      if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'OPTION'].includes(el.tagName)) continue;
      const own = Array.from(el.childNodes).filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent ?? '').join(' ').replace(/\s+/g, ' ').trim();
      if (own.length < 3 || before.has(own) || !visible(el)) continue;
      const focusHere = Boolean(active && (el === active || el.contains(active) || active.contains(el)));
      messages.push({ text: own.slice(0, 80), announced: live(el) || focusHere || namedByFocus(el) });
    }
    return { messages, focusedOn: active && active !== document.body ? active.tagName.toLowerCase() : 'the page' };
  });
  if (read.messages.length === 0) {
    throw new InconclusiveError('Submitting with the required fields empty put no new text on the page: the browser\'s own validation stopped it, or the page said nothing.');
  }
  const silent = read.messages.filter(m => !m.announced);
  if (silent.length > 0) {
    throw new OracleError(`${silent.length} of ${read.messages.length} message${read.messages.length === 1 ? '' : 's'} shown after submitting reach${silent.length === 1 ? 'es' : ''} no screen reader: `
      + `${silent.slice(0, 4).map(m => `"${m.text}"`).join(', ')}${silent.length > 4 ? `, and ${silent.length - 4} more` : ''}. `
      + `${silent.length === 1 ? 'It is' : 'Each is'} outside any live region, focus did not move to it, and the control focus is on (${read.focusedOn}) does not name it (WCAG 4.1.3).`);
  }
}
