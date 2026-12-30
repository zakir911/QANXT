import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';
import type { Page } from 'playwright';
import { fullPageShot } from '../util/screenshot-bounds.js';

import {
  DEFAULT_MAX_DIFFERENCE_PERCENT,
  DEFAULT_ON_DIFFERENCE,
  DEFAULT_PIXEL_THRESHOLD,
  DEFAULT_VISUAL_VIEWPORT,
  describeVisual,
  type VisualCheckDescriptor,
  type VisualComparison,
  type VisualVerdict
} from '@qa-nxt/shared-types';

/**
 * Captures the page and compares it with a stored baseline.
 *
 * Two things dominate whether a visual check is worth having, and neither is the
 * comparison itself.
 *
 * **Determinism.** A screenshot taken twice of an unchanged page must be the same
 * screenshot. Animations, carets, late fonts and lazy images each break that, and each is
 * dealt with explicitly below rather than papered over with a sleep. A check that reports
 * a difference because a caret blinked teaches its readers that diffs are meaningless.
 *
 * **What a difference means.** Most are intentional. The verdict is reported; the policy
 * of what it does to the run belongs to the caller, and defaults to asking a person.
 */

export class VisualError extends Error {
  constructor(message: string, readonly comparison: VisualComparison) {
    super(message);
    this.name = 'VisualError';
  }
}

/** A baseline's identity: which check, at which size. */
export interface BaselineKey {
  name: string;
  viewport: { width: number; height: number };
}

export interface BaselineStore {
  /** The stored baseline for this key, or null when there is none yet. */
  load(key: BaselineKey): Promise<Buffer | null>;
  /**
   * Whether a person approved the baseline the last `load` of this key returned. Optional, and
   * absent is read as not approved, so a store that cannot say understates rather than overstates.
   */
  approved?(key: BaselineKey): boolean;
  /** Stores a capture as the baseline for this key. */
  save(key: BaselineKey, png: Buffer): Promise<string>;
  /** Stores an image for a reviewer to look at. Returns its storage key. */
  attach(name: string, kind: 'actual' | 'diff' | 'baseline', png: Buffer): Promise<string>;
}

/**
 * CSS that removes the things which differ between two screenshots of an unchanged page.
 *
 * Injected rather than passed to Playwright's own animation option because that covers CSS
 * animations and transitions only. A blinking caret, a smooth-scroll behaviour and a
 * lazy-loaded image are three separate sources of the same problem.
 */
const DETERMINISM_CSS = `
*, *::before, *::after {
  animation-duration: 0s !important;
  animation-delay: 0s !important;
  animation-iteration-count: 1 !important;
  transition-duration: 0s !important;
  transition-delay: 0s !important;
  scroll-behavior: auto !important;
}
/* A text caret blinks, so a screenshot of a focused field differs from itself. */
* { caret-color: transparent !important; }
/* Lazy images decode when they scroll into view, so a full-page capture can catch one
   mid-load. Forcing eager loading is not possible from CSS, so the worker sets the
   attribute directly; this only stops the placeholder transition. */
img { image-rendering: auto !important; }
`;

export interface VisualCheckOptions {
  descriptor: VisualCheckDescriptor;
  store: BaselineStore;
  browser: string;
  /** Falls back to the step's order when the descriptor does not name the baseline. */
  defaultName: string;
}

export async function runVisualCheck(
  page: Page,
  { descriptor, store, browser, defaultName }: VisualCheckOptions
): Promise<VisualComparison> {
  const name = (descriptor.name ?? defaultName).trim() || defaultName;
  const viewport = descriptor.viewport ?? DEFAULT_VISUAL_VIEWPORT;
  const maxDifferencePercent = descriptor.maxDifferencePercent ?? DEFAULT_MAX_DIFFERENCE_PERCENT;
  const pixelThreshold = descriptor.pixelThreshold ?? DEFAULT_PIXEL_THRESHOLD;
  const declared = (descriptor.mask ?? []).filter(selector => selector.trim().length > 0);
  // Found at the capture's own viewport, which can show or hide regions.
  const dynamic = descriptor.autoMask ? await markDynamicRegions(page, viewport, descriptor.selector) : [];
  const masked = dynamic.length > 0 ? [...declared, `[${DYNAMIC_ATTRIBUTE}]`] : declared;

  let actual: Buffer;
  try { actual = await capture(page, { ...descriptor, viewport }, masked); }
  finally { if (descriptor.autoMask) await restoreDynamicText(page); }
  const captured = PNG.sync.read(actual);

  const base = {
    name,
    masked,
    ...(descriptor.autoMask ? { autoMasked: dynamic } : {}),
    viewport,
    browser,
    width: captured.width,
    height: captured.height,
    totalPixels: captured.width * captured.height,
    maxDifferencePercent,
    capturedAt: new Date().toISOString()
  };

  // Asked for explicitly by a person approving a change. A run that updates its own
  // baselines cannot regress, because it agrees with itself every time.
  if (descriptor.updateBaseline) {
    const key = await store.save({ name, viewport }, actual);
    return { ...base, verdict: 'newBaseline', differingPixels: 0, differencePercent: 0, baselineKey: key };
  }

  const baselineBytes = await store.load({ name, viewport });

  if (baselineBytes === null) {
    // The first capture becomes the baseline and nothing is compared. Reported as its own
    // verdict rather than as a pass: "nothing to compare against" and "identical to the
    // baseline" are different statements, and a first run reported as a pass would be a
    // green tick for a check that did not happen.
    const key = await store.save({ name, viewport }, actual);
    return { ...base, verdict: 'newBaseline', differingPixels: 0, differencePercent: 0, baselineKey: key };
  }

  const baseline = PNG.sync.read(baselineBytes);

  if (baseline.width !== captured.width || baseline.height !== captured.height) {
    // pixelmatch requires equal dimensions, and a resize is itself a visual change worth
    // a person's attention — scaling one to fit the other would hide it.
    const [baselineKey, actualKey] = await Promise.all([
      store.attach(name, 'baseline', baselineBytes),
      store.attach(name, 'actual', actual)
    ]);

    return {
      ...base,
      verdict: 'sizeChanged',
      differingPixels: 0,
      differencePercent: 0,
      baselineWidth: baseline.width,
      baselineHeight: baseline.height,
      baselineKey,
      actualKey
    };
  }

  const diff = new PNG({ width: captured.width, height: captured.height });
  const differingPixels = pixelmatch(
    baseline.data, captured.data, diff.data, captured.width, captured.height,
    { threshold: pixelThreshold, includeAA: false });

  const differencePercent = base.totalPixels === 0
    ? 0
    : (differingPixels / base.totalPixels) * 100;

  const verdict: VisualVerdict = differencePercent > maxDifferencePercent
    ? 'differs'
    : store.approved?.({ name, viewport }) ? 'match' : 'matchUnapproved';

  if (verdict === 'match' || verdict === 'matchUnapproved') {
    // Nothing stored on a match. Three images per passing step is a storage bill for
    // pictures nobody opens.
    return { ...base, verdict, differingPixels, differencePercent };
  }

  const [baselineKey, actualKey, diffKey] = await Promise.all([
    store.attach(name, 'baseline', baselineBytes),
    store.attach(name, 'actual', actual),
    store.attach(name, 'diff', PNG.sync.write(diff))
  ]);

  return { ...base, verdict, differingPixels, differencePercent, baselineKey, actualKey, diffKey };
}

export const DYNAMIC_ATTRIBUTE = 'data-qanxt-dynamic';
/** How long two reads of the page's text are apart when looking for text that changes on its own. */
export const DYNAMIC_READ_GAP_MS = 1200;

/**
 * UIV-024: marks each region that would differ between two shots of an unchanged page, and
 * returns a description of each. Three kinds:
 *
 * - by what it is: a <time> or [datetime], an <iframe> (adverts and embeds), <video>, <canvas>;
 * - by what it says: a short text that is a time of day, a date, "3 minutes ago", a UUID or a
 *   long hexadecimal id. A figure is not one of these: an amount is what the comparison is for;
 * - by what it does: text that changes between two reads a moment apart (a counter, a ticker).
 *
 * Only leaf elements are judged by their text, so a paragraph mentioning a date does not
 * mask the paragraph.
 */
export async function markDynamicRegions(page: Page, viewport: { width: number; height: number }, scope?: string): Promise<string[]> {
  await page.setViewportSize(viewport);
  const read = () => page.evaluate(({ attribute, scope }) => {
    const root = (scope ? document.querySelector(scope) : null) ?? document.body;
    const texts: Record<string, string> = {};
    let n = 0;
    for (const el of Array.from(root.querySelectorAll('*'))) {
      if (el.children.length > 0) continue;
      const key = el.getAttribute(`${attribute}-key`) ?? String(n++);
      el.setAttribute(`${attribute}-key`, key);
      texts[key] = (el.textContent ?? '').trim();
    }
    return texts;
  }, { attribute: DYNAMIC_ATTRIBUTE, scope: scope ?? null });
  const first = await read();
  await page.waitForTimeout(DYNAMIC_READ_GAP_MS);
  const second = await read();
  const changed = Object.keys(second).filter(k => k in first && first[k] !== second[k]);

  return page.evaluate(({ attribute, scope, changed }) => {
    const root = (scope ? document.querySelector(scope) : null) ?? document.body;
    const TIME = /^(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\s?[AaPp]\.?[Mm]\.?)?$/;
    const DATE = /^(?:\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}|\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s+\d{2,4})?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?,?(?:\s+\d{2,4})?|(?:today|yesterday|tomorrow|just now|\d+\s+(?:second|minute|hour|day|week|month|year)s?\s+ago))$/i;
    const ID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,})$/i;
    const found: string[] = [];
    // A text region is also given one fixed placeholder while the shot is taken: "3 March"
    // and "28 November" are different widths, so a mask alone paints different boxes and the
    // two shots still differ. restoreDynamicText puts the real text back afterwards.
    // The box is fixed as well: a counter that keeps ticking writes over the placeholder, and a
    // box that follows its text would then be a different width in each shot.
    const held = ((window as unknown as { __qanxtHeld?: Array<[Element, string, string | null]> }).__qanxtHeld ??= []);
    const mark = (el: Element, why: string, text = false) => {
      if (el.closest(`[${attribute}]`)) return;
      el.setAttribute(attribute, '');
      if (text) {
        held.push([el, el.textContent ?? '', el.getAttribute('style')]);
        el.textContent = '0000';
        (el as HTMLElement).style.cssText += ';display:inline-block;width:6ch;height:1.2em;overflow:hidden;white-space:nowrap;vertical-align:bottom';
      }
      found.push(`${el.tagName.toLowerCase()} ${why}`);
    };
    for (const el of Array.from(root.querySelectorAll('time, [datetime], iframe, video, canvas'))) mark(el, '(changes by nature)');
    for (const el of Array.from(root.querySelectorAll(`[${attribute}-key]`))) {
      const text = (el.textContent ?? '').trim();
      const stripped = text.replace(/^(?:updated|last updated|as of|at|on|generated|ref(?:erence)?|id|session)\s*:?\s*/i, '');
      if (changed.includes(el.getAttribute(`${attribute}-key`)!)) mark(el, `"${text.slice(0, 40)}" (changed while read)`, true);
      else if (TIME.test(stripped) || DATE.test(stripped) || ID.test(stripped)) mark(el, `"${text.slice(0, 40)}"`, true);
    }
    for (const el of Array.from(document.querySelectorAll(`[${attribute}-key]`))) el.removeAttribute(`${attribute}-key`);
    return found;
  }, { attribute: DYNAMIC_ATTRIBUTE, scope: scope ?? null, changed });
}

/** Puts back the text markDynamicRegions replaced, and removes its marks. */
export async function restoreDynamicText(page: Page): Promise<void> {
  await page.evaluate((attribute) => {
    const w = window as unknown as { __qanxtHeld?: Array<[Element, string, string | null]> };
    for (const [el, text, style] of w.__qanxtHeld ?? []) {
      el.textContent = text;
      if (style === null) el.removeAttribute('style'); else el.setAttribute('style', style);
    }
    delete w.__qanxtHeld;
    for (const el of Array.from(document.querySelectorAll(`[${attribute}]`))) el.removeAttribute(attribute);
  }, DYNAMIC_ATTRIBUTE).catch(() => undefined);
}

/**
 * Runs the check and throws when the caller's policy says a difference should fail.
 *
 * `review` — the default — does not throw. The verdict travels with the step and the
 * quality gate decides, because "somebody should look at this" is not the same as "this
 * build is broken", and conflating them is what gets a visual suite deleted.
 */
export async function runVisualStep(
  page: Page,
  options: VisualCheckOptions
): Promise<VisualComparison> {
  const comparison = await runVisualCheck(page, options);
  const policy = options.descriptor.onDifference ?? DEFAULT_ON_DIFFERENCE;

  if (policy === 'fail' && (comparison.verdict === 'differs' || comparison.verdict === 'sizeChanged')) {
    throw new VisualError(describeVisual(comparison), comparison);
  }

  return comparison;
}

/**
 * Takes the screenshot, having first removed everything that differs between two shots of
 * an unchanged page.
 */
async function capture(
  page: Page,
  options: VisualCheckDescriptor & { viewport: { width: number; height: number } },
  masked: string[]
): Promise<Buffer> {
  await page.setViewportSize(options.viewport);

  await page.addStyleTag({ content: DETERMINISM_CSS });

  // Lazy images decode when they scroll into view, so a full-page capture can otherwise
  // catch one part-loaded. Forcing eager loading has to happen in the page.
  await page.evaluate(() => {
    for (const image of Array.from(document.querySelectorAll('img[loading="lazy"]'))) {
      image.setAttribute('loading', 'eager');
    }
  });

  // A web font that arrives after the screenshot changes every glyph in it. This is the
  // one wait that is not guesswork.
  await page.evaluate(() => document.fonts?.ready).catch(() => undefined);

  // Focus leaves a ring on whichever control has it, and which control that is depends on
  // what the previous step did.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.()).catch(() => undefined);

  if (options.settleMs && options.settleMs > 0) {
    await page.waitForTimeout(Math.min(options.settleMs, 10_000));
  }

  const target = options.selector
    ? page.locator(options.selector).first()
    : page;

  // A full-page baseline is bounded like every other full-page capture (defect 276); the bound
  // depends only on the page's size, so a baseline and the capture compared against it agree.
  const bounds = !options.selector && options.fullPage ? await fullPageShot(page) : null;
  return target.screenshot({
    ...(options.selector ? {} : { fullPage: options.fullPage ?? false }),
    ...(bounds?.clip ? { clip: bounds.clip } : {}),
    animations: 'disabled',
    caret: 'hide',
    // Painted over rather than cut out: removing an element reflows the page, so the
    // comparison would then report every pixel below it as different.
    mask: masked.map(selector => page.locator(selector)),
    maskColor: '#FF00FF',
    type: 'png'
  });
}
