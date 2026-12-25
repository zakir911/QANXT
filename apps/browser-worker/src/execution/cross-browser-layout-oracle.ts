import type { Page } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';
import type { FigureStore } from './recorded-figures-oracle.js';

/**
 * CBR-005: a screen's layout in each browser matches the reference browser's, within a tolerance
 * the owner states in pixels.
 *
 * The same test runs once per browser. Each run reads where the screen's headings, controls,
 * fields, images, tables and landmarks are at a fixed 1280 by 800 window. The reference browser's
 * first run records that layout (write-once: a person clears it to record a new one). Every later
 * run, in any browser, is compared with it: an element missing, or one moved or resized by more
 * than the tolerance, fails, naming the element and the difference. Images are not compared pixel
 * by pixel: fonts are drawn differently by every browser, and a tolerance in pixels of position is
 * one an owner can actually state.
 */
export interface LayoutDescriptor { screen: string; tolerance: number; reference?: string }
type Box = [number, number, number, number];

export async function readLayout(page: Page): Promise<Record<string, Box>> {
  return page.evaluate(() => {
    const out: Record<string, [number, number, number, number]> = {};
    const seen: Record<string, number> = {};
    const items = document.querySelectorAll('h1,h2,h3,button,a[href],input:not([type=hidden]),select,textarea,img,table,nav,main,header,footer,form,label');
    for (const e of Array.from(items)) {
      const r = e.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const name = ((e as HTMLElement).innerText || e.getAttribute('aria-label') || e.getAttribute('name') || e.getAttribute('alt') || e.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
      const base = `${e.tagName.toLowerCase()}${name ? ` "${name}"` : ''}`;
      const n = (seen[base] = (seen[base] ?? 0) + 1);
      out[n === 1 ? base : `${base} #${n}`] = [Math.round(r.left + scrollX), Math.round(r.top + scrollY), Math.round(r.width), Math.round(r.height)];
    }
    return out;
  });
}

export async function assertLayoutAcrossBrowsers(page: Page, value: string | undefined, timeoutMs: number, browser: string | undefined, store: FigureStore | undefined): Promise<void> {
  let d: LayoutDescriptor;
  try { d = JSON.parse(value ?? '') as LayoutDescriptor; } catch { throw new InconclusiveError('The step does not say which screen to compare.'); }
  if (!store) throw new InconclusiveError('Not evaluated: this run has nowhere to keep a recorded layout.');
  const reference = (d.reference ?? 'chromium').toLowerCase();
  const here = (browser ?? 'chromium').toLowerCase();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(d.screen, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  await settlePage(page);
  const now = await readLayout(page);
  const name = `layout:${reference}`;
  const recorded = await store.load(name);
  if (!recorded) {
    if (here !== reference) throw new InconclusiveError(`Not evaluated: no layout of this screen is recorded in ${reference}, the reference browser. Run this test in ${reference} first; ${here} is compared with it.`);
    await store.save(name, now as never);
    throw new InconclusiveError(`Recorded: the layout of this screen in ${reference} (${Object.keys(now).length} elements). Runs in other browsers are compared with it, within ${d.tolerance}px.`);
  }
  const was = recorded.values as unknown as Record<string, Box>;
  const problems: string[] = [];
  for (const [key, box] of Object.entries(was)) {
    const other = now[key];
    if (!other) { problems.push(`${key} is missing`); continue; }
    const moved = Math.max(Math.abs(other[0] - box[0]), Math.abs(other[1] - box[1]));
    const resized = Math.max(Math.abs(other[2] - box[2]), Math.abs(other[3] - box[3]));
    if (moved > d.tolerance) problems.push(`${key} is ${moved}px from where it is in ${reference}`);
    else if (resized > d.tolerance) problems.push(`${key} is ${other[2]}x${other[3]} where ${reference} draws it ${box[2]}x${box[3]}`);
  }
  if (problems.length > 0) {
    const shown = problems.slice(0, 8).join('; ') + (problems.length > 8 ? `; and ${problems.length - 8} more` : '');
    throw new OracleError(`In ${here}, this screen's layout differs from ${reference} by more than ${d.tolerance}px: ${shown}.`);
  }
}
