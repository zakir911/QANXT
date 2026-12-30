import type { Page } from 'playwright';

/**
 * The most pixels a full-page screenshot draws: 4096 squared, about 16.8 million.
 *
 * A full-page screenshot has Chrome paint the whole document at once, and its memory grows with
 * the area. On 2026-12-30 one test typed a 5,000-character unbroken value into a payee, the bank
 * stored it, and `/payees` became 57,813 pixels wide; each full-page failure screenshot of it
 * took the browser to 4.5 GB, and a few at once took the machine (defect 276). Clipped to this
 * area the same capture peaked under 1 GB. A 1,280-wide page is still captured whole up to
 * 13,107 pixels tall.
 */
export const MAX_SCREENSHOT_AREA = 4096 * 4096;
/** The widest a full-page screenshot reaches: past a 4K screen, nobody is looking. */
export const MAX_SCREENSHOT_WIDTH = 3840;

export interface Clip { x: number; y: number; width: number; height: number }

/**
 * Where a full-page screenshot of a document this size should stop, or null when it fits.
 * Always the top-left of the page, so what is kept is what a person opening it sees first.
 */
export function boundedClip(width: number, height: number, viewportWidth = 1280): Clip | null {
  if (!(width > 0) || !(height > 0)) return null;
  if (width <= MAX_SCREENSHOT_WIDTH && width * height <= MAX_SCREENSHOT_AREA) return null;
  const w = Math.max(Math.min(width, MAX_SCREENSHOT_WIDTH), Math.min(width, viewportWidth));
  const h = Math.max(1, Math.min(height, Math.floor(MAX_SCREENSHOT_AREA / w)));
  return { x: 0, y: 0, width: w, height: h };
}

/**
 * Options for a full-page screenshot that cannot cost the machine its memory: the whole page
 * when it fits, its top-left `MAX_SCREENSHOT_AREA` when it does not. `clipped` says which, so
 * the caller can say so rather than present part of a page as all of it.
 */
export async function fullPageShot(page: Page): Promise<{ fullPage: true; clip?: Clip; clipped: boolean }> {
  const size = await page.evaluate(() => {
    const d = document.documentElement;
    const b = document.body;
    return {
      width: Math.max(d?.scrollWidth ?? 0, b?.scrollWidth ?? 0),
      height: Math.max(d?.scrollHeight ?? 0, b?.scrollHeight ?? 0)
    };
  }).catch(() => null);
  const clip = size ? boundedClip(size.width, size.height, page.viewportSize()?.width ?? 1280) : null;
  return clip ? { fullPage: true, clip, clipped: true } : { fullPage: true, clipped: false };
}
