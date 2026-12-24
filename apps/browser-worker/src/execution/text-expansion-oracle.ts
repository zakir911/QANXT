import type { Page } from 'playwright';
import { InconclusiveError, OracleError } from './form-oracles.js';

/**
 * LOC-003: does the page survive text 40% longer, as German and Finnish are?
 *
 * Pseudo-translation done in the page itself, so it works whether or not the application has a
 * second language: every text node gets 40% more characters joined to its last word (a long
 * compound word cannot wrap, which is what breaks layouts). Then the controls and headings are
 * measured. Only what the expansion introduced counts:
 * - a button, link, label, tab, menu item or heading whose text is now clipped (its content wider
 *   or taller than its box, in a box that hides overflow, including an ellipsis), and
 * - sideways scrolling of the page that was not there before.
 * The page is reloaded afterwards, so nothing of the expansion is left behind.
 */

export const CONTROLS = 'button, a, label, [role="tab"], [role="menuitem"], [role="button"], h1, h2, h3, th, legend, summary, nav li';

export interface Measure { clipped: string[]; pageOverflow: number; count: number }

export async function measure(page: Page): Promise<Measure> {
  return page.evaluate((selector) => {
    const els = Array.from(document.querySelectorAll(selector)) as HTMLElement[];
    const clipped: string[] = [];
    let count = 0;
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || !(el.textContent ?? '').trim()) continue;
      count++;
      const cs = getComputedStyle(el);
      // An ellipsis needs hidden overflow too, so this also covers text cut short with "…".
      const hides = cs.overflowX !== 'visible' || cs.overflowY !== 'visible';
      if (hides && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)) {
        const key = el.getAttribute('data-qanxt-text') ?? (el.textContent ?? '').trim();
        clipped.push(`${el.tagName.toLowerCase()} "${key.slice(0, 30)}"`);
      }
    }
    return { clipped, pageOverflow: Math.max(0, document.documentElement.scrollWidth - window.innerWidth), count };
  }, CONTROLS);
}

export async function assertTextExpands(page: Page, timeoutMs: number): Promise<string> {
  const url = page.url();
  // The original text is kept on each element first, so a problem is named by what it said.
  await page.evaluate((selector) => {
    for (const el of Array.from(document.querySelectorAll(selector)))
      el.setAttribute('data-qanxt-text', (el.textContent ?? '').trim().replace(/\s+/g, ' '));
  }, CONTROLS);
  const before = await measure(page);
  if (before.count === 0) throw new InconclusiveError('Not evaluated: the page has no controls or headings with text to lengthen.');
  try {
    await page.evaluate(() => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
        acceptNode: n => (n.parentElement && !['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA'].includes(n.parentElement.tagName) && (n.textContent ?? '').trim()
          ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT)
      });
      const nodes: Text[] = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
      for (const n of nodes) {
        const text = n.textContent ?? '';
        const visible = text.trimEnd();
        const extra = 'ä'.repeat(Math.max(2, Math.ceil(visible.trim().length * 0.4)));
        n.textContent = visible + extra + text.slice(visible.length);
      }
    });
    await page.waitForTimeout(200);
    const after = await measure(page);
    const known = new Set(before.clipped);
    const clipped = after.clipped.filter(c => !known.has(c));
    const problems: string[] = [];
    if (clipped.length > 0) problems.push(`${clipped.length} ${clipped.length === 1 ? 'control or heading is' : 'controls and headings are'} cut off: ${clipped.slice(0, 6).join(', ')}${clipped.length > 6 ? ` and ${clipped.length - 6} more` : ''}`);
    if (after.pageOverflow > 8 && before.pageOverflow <= 8) problems.push(`the page now scrolls sideways by ${after.pageOverflow}px`);
    if (problems.length > 0)
      throw new OracleError(`With its text 40% longer, as German or Finnish would make it, ${problems.join('; and ')}. Each was whole before the text was lengthened.`);
    return `${after.count} controls and headings keep their text whole when it is 40% longer, and the page does not scroll sideways.`;
  } finally {
    await page.goto(url, { waitUntil: 'load', timeout: timeoutMs }).catch(() => undefined);
  }
}
