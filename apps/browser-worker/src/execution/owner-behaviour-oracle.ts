import type { Locator, Page, Response } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';

/**
 * Two behaviours only the owner can say are right, checked once they have said it.
 *
 * The same record saved from two tabs (`concurrent /customers/c-1/edit "Name" refused`): whether a
 * save made from a screen opened before someone else's save should be refused or should win is
 * the owner's policy. What is not a policy is the record silently taking the second value when
 * the owner said it must not, and that is what this reads.
 *
 * A gesture (`swipe left on /gallery "Photo 1" shows "Photo 2"`, `pinch out on /map "Map"`): real
 * touch input, sent through the browser's own input pipeline, and the result read off the screen.
 */

export interface ConcurrentDescriptor { path: string; field: string; expect: 'refused' | 'last-wins' }

/** Words an application uses to say a save was made from an out-of-date screen. */
export const CONFLICT_WORDS = /\b(conflict|out of date|stale|no longer (?:current|up to date)|(?:changed|modified|updated|edited|saved) (?:by (?:someone|somebody|another (?:user|person|session))|since you (?:opened|loaded|started)|elsewhere|in another (?:tab|window|session))|reload (?:the page )?and try again)\b/i;
const CONFLICT_STATUS = new Set([409, 412, 428]);

async function fieldOn(page: Page, name: string): Promise<Locator> {
  for (const candidate of [page.getByLabel(name, { exact: true }), page.getByLabel(name), page.getByRole('textbox', { name })]) {
    const first = candidate.first();
    if (await first.count() > 0 && await first.isVisible().catch(() => false)) return first;
  }
  throw new InconclusiveError(`No field called "${name}" is on this screen, so the two saves could not be made.`);
}

async function submitFor(page: Page, field: Locator): Promise<Locator> {
  const form = field.locator('xpath=ancestor::form[1]');
  if (await form.count() > 0) {
    const inForm = form.locator('button[type=submit], input[type=submit], button:not([type])').first();
    if (await inForm.count() > 0) return inForm;
  }
  const named = page.getByRole('button', { name: /^(save|update|submit|apply|confirm)\b/i }).first();
  if (await named.count() > 0) return named;
  throw new InconclusiveError('The field has no button to save it with: no submit button in its form and no Save, Update or Submit button on the screen.');
}

async function bodyText(page: Page): Promise<string> {
  return page.evaluate(() => document.body?.innerText ?? '').catch(() => '');
}

/** Fills the field, presses its save, and reports what the application said back. */
async function save(page: Page, field: string, value: string, timeoutMs: number): Promise<{ statuses: number[]; newText: string }> {
  const input = await fieldOn(page, field);
  const before = await bodyText(page);
  await input.fill(value, { timeout: timeoutMs });
  const statuses: number[] = [];
  const listener = (response: Response) => { if (response.request().method() !== 'GET') statuses.push(response.status()); };
  page.on('response', listener);
  try {
    await (await submitFor(page, input)).click({ timeout: timeoutMs });
    await settlePage(page);
  } finally { page.off('response', listener); }
  const after = await bodyText(page);
  const newText = after.split('\n').filter(line => !before.includes(line)).join('\n');
  return { statuses, newText };
}

export async function assertConcurrentEdit(page: Page, value: string | undefined, timeoutMs: number): Promise<void> {
  let config: ConcurrentDescriptor;
  try { config = JSON.parse(value ?? '') as ConcurrentDescriptor; } catch { throw new InconclusiveError('The step does not say which field to save twice.'); }
  const address = page.url();
  const stamp = Date.now().toString(36);
  const first = `QA NXT first ${stamp}`;
  const second = `QA NXT second ${stamp}`;

  // Both tabs show the record before either is saved: that is the situation being asked about.
  const other = await page.context().newPage();
  try {
    await other.goto(address, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    await settlePage(other);
    await fieldOn(other, config.field);
    await save(page, config.field, first, timeoutMs);
    const late = await save(other, config.field, second, timeoutMs);

    const check = await page.context().newPage();
    let stored: string;
    try {
      await check.goto(address, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      await settlePage(check);
      stored = await (await fieldOn(check, config.field)).inputValue({ timeout: timeoutMs });
    } finally { await check.close().catch(() => undefined); }

    const conflictStatus = late.statuses.find(s => CONFLICT_STATUS.has(s));
    const conflictWords = CONFLICT_WORDS.exec(late.newText)?.[0];
    const warned = conflictStatus !== undefined ? `answered HTTP ${conflictStatus}` : conflictWords ? `said "${conflictWords}"` : undefined;

    if (stored !== first && stored !== second)
      throw new InconclusiveError(`After both saves "${config.field}" reads "${stored}", neither value sent, so neither save is known to have been stored. Check that the field saves at all.`);
    if (config.expect === 'refused') {
      if (stored === second)
        throw new OracleError(`The second save, made from a screen opened before the first was saved, replaced it${warned ? ` (the application ${warned}, and stored it anyway)` : ' without a word'}: "${config.field}" now reads "${second}", and "${first}" is lost. The owner states such a save must be refused.`);
      if (!warned)
        throw new OracleError(`The first save was kept, but the second was dropped without telling the person who made it: no conflict status and no message saying the record had changed. The owner states it must be refused, and a refusal nobody sees is lost work.`);
      return;
    }
    if (stored === first)
      throw new OracleError(`The owner states the last save wins, but "${config.field}" still reads the first value "${first}"${warned ? ` and the second save ${warned}` : ''}.`);
  } finally {
    await other.close().catch(() => undefined);
  }
}

export interface GestureDescriptor { gesture: 'swipe' | 'pinch'; direction: 'left' | 'right' | 'up' | 'down' | 'out' | 'in'; target: string; shows?: string }

/**
 * The thing the owner named. The same words often label a link, a heading or a button that leads
 * to it ("Map" in the navigation, "Map" over the map), and touching the label instead tests the
 * label. So the first match that is none of those is chosen, and a label only when nothing else
 * carries the name.
 */
async function boxOf(page: Page, text: string) {
  const matches = page.getByText(text, { exact: false });
  const count = Math.min(await matches.count(), 20);
  if (count === 0) throw new InconclusiveError(`Nothing on the screen reads "${text}", so there was nothing to touch.`);
  let target = matches.first();
  for (let i = 0; i < count; i++) {
    const candidate = matches.nth(i);
    const isLabel = await candidate.evaluate(el => el.closest(
      'a, button, label, legend, summary, nav, h1, h2, h3, h4, h5, h6, [role=link], [role=button], [role=heading], [role=tab], [role=menuitem]') !== null).catch(() => true);
    if (!isLabel && await candidate.isVisible().catch(() => false)) { target = candidate; break; }
  }
  const box = await target.boundingBox();
  if (!box || box.width < 4 || box.height < 4) throw new InconclusiveError(`"${text}" is on the page but not drawn where it can be touched.`);
  return { target, box };
}

/** Whether some element carrying `text` is drawn inside the window and inside every box that clips it. */
async function shownInView(page: Page, text: string): Promise<boolean> {
  return page.evaluate((wanted: string) => {
    const lower = wanted.toLowerCase();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!(node.textContent ?? '').toLowerCase().includes(lower)) continue;
      const element = node.parentElement;
      if (!element) continue;
      let rect = element.getBoundingClientRect();
      let left = Math.max(rect.left, 0), top = Math.max(rect.top, 0);
      let right = Math.min(rect.right, innerWidth), bottom = Math.min(rect.bottom, innerHeight);
      for (let up = element.parentElement; up; up = up.parentElement) {
        const style = getComputedStyle(up);
        if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
          rect = up.getBoundingClientRect();
          left = Math.max(left, rect.left); top = Math.max(top, rect.top);
          right = Math.min(right, rect.right); bottom = Math.min(bottom, rect.bottom);
        }
      }
      const style = getComputedStyle(element);
      if (right - left > 2 && bottom - top > 2 && style.visibility !== 'hidden' && Number(style.opacity) > 0.05) return true;
    }
    return false;
  }, text);
}

async function scaleOf(page: Page, target: Locator): Promise<{ viewport: number; width: number; transform: number }> {
  const viewport = await page.evaluate(() => window.visualViewport?.scale ?? 1);
  const width = (await target.boundingBox())?.width ?? 0;
  const transform = await target.evaluate(el => {
    for (let node: Element | null = el; node; node = node.parentElement) {
      const t = getComputedStyle(node).transform;
      if (t && t !== 'none') { const m = new DOMMatrixReadOnly(t); return Math.hypot(m.a, m.b); }
    }
    return 1;
  }).catch(() => 1);
  return { viewport, width, transform };
}

export async function assertGesture(page: Page, value: string | undefined, timeoutMs: number): Promise<void> {
  let config: GestureDescriptor;
  try { config = JSON.parse(value ?? '') as GestureDescriptor; } catch { throw new InconclusiveError('The step does not say which gesture to make.'); }
  let cdp;
  try { cdp = await page.context().newCDPSession(page); }
  catch { throw new InconclusiveError('Touch gestures are sent through Chromium\'s input pipeline, and this run is not in Chromium.'); }
  try {
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    const { target, box } = await boxOf(page, config.target);
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: Array<{ x: number; y: number }>) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, id) => ({ x: Math.round(p.x), y: Math.round(p.y), id })) });
    const steps = 12;

    if (config.gesture === 'swipe') {
      const shows = config.shows ?? '';
      if (await shownInView(page, shows))
        throw new InconclusiveError(`"${shows}" is already shown before the swipe, so seeing it afterwards would prove nothing about the swipe.`);
      const dx = config.direction === 'left' ? -1 : config.direction === 'right' ? 1 : 0;
      const dy = config.direction === 'up' ? -1 : config.direction === 'down' ? 1 : 0;
      const reach = (dx !== 0 ? box.width : box.height) * 0.35;
      const start = { x: cx - dx * reach, y: cy - dy * reach };
      await touch('touchStart', [start]);
      for (let i = 1; i <= steps; i++) {
        await touch('touchMove', [{ x: start.x + dx * 2 * reach * i / steps, y: start.y + dy * 2 * reach * i / steps }]);
        await page.waitForTimeout(16);
      }
      await touch('touchEnd', []);
      const until = Date.now() + Math.min(timeoutMs, 3000);
      while (Date.now() < until) {
        if (await shownInView(page, shows)) return;
        await page.waitForTimeout(150);
      }
      throw new OracleError(`Swiping ${config.direction} on "${config.target}" did not bring "${shows}" into view.`);
    }

    const before = await scaleOf(page, target);
    const spread = Math.min(box.width, box.height) * 0.4;
    const [from, to] = config.direction === 'out' ? [spread * 0.25, spread] : [spread, spread * 0.25];
    await touch('touchStart', [{ x: cx - from, y: cy }, { x: cx + from, y: cy }]);
    for (let i = 1; i <= steps; i++) {
      const d = from + (to - from) * i / steps;
      await touch('touchMove', [{ x: cx - d, y: cy }, { x: cx + d, y: cy }]);
      await page.waitForTimeout(16);
    }
    await touch('touchEnd', []);
    await page.waitForTimeout(400);
    const after = await scaleOf(page, target);
    const grew = (a: number, b: number) => config.direction === 'out' ? b > a * 1.05 : b < a * 0.95;
    if (grew(before.width, after.width) || grew(before.transform, after.transform)) return;
    // The browser zooming the whole page is the browser's doing, not the application's: on a
    // desktop browser it happens over any page, so it says nothing about the target.
    if (grew(before.viewport, after.viewport))
      throw new InconclusiveError(`Pinching ${config.direction} zoomed the whole page (${before.viewport.toFixed(2)} to ${after.viewport.toFixed(2)}), which the browser does by itself, and "${config.target}" itself did not change size. Whether the application zooms it could not be told apart from that.`);
    throw new OracleError(`Pinching ${config.direction} on "${config.target}" did not ${config.direction === 'out' ? 'enlarge' : 'shrink'} it: `
      + `its width went ${before.width.toFixed(0)}px to ${after.width.toFixed(0)}px, its scale ${before.transform.toFixed(2)} to ${after.transform.toFixed(2)}, and the page zoom ${before.viewport.toFixed(2)} to ${after.viewport.toFixed(2)}.`);
  } finally {
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => undefined);
    await cdp.detach().catch(() => undefined);
  }
}
