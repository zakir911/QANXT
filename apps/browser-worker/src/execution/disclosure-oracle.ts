import type { Locator, Page } from 'playwright';
import { watchSettling } from '../browser/settle.js';
import { InconclusiveError, OracleError } from './form-oracles.js';

/**
 * UIV-034: the page's menus, accordions, tabs, disclosures, tooltips and carousels, each driven
 * open, checked for what it reveals, and closed.
 *
 * - **A control with aria-expanded** (menu button, accordion header, disclosure): pressing it
 *   sets aria-expanded to true and shows what it controls, with text; pressing it again, or
 *   Escape for a menu, sets it back and hides it. A control that announces one state while
 *   showing the other is reported as well, because a screen reader is then told the opposite of
 *   what is on the screen.
 * - **A tab**: pressing it selects it, shows its own panel with text, and hides the others.
 * - **A details element**: its summary opens and closes it.
 * - **A tooltip** (aria-describedby naming a role=tooltip element): hovering shows it, Escape hides
 *   it without moving the pointer (WCAG 1.4.13).
 * - **A carousel** (aria-roledescription="carousel", or a region with Next/Previous controls):
 *   Next changes what is shown.
 *
 * At most a few of each, so a page of fifty accordions does not take minutes. A page with none
 * gets no verdict.
 */

const EACH = 4;

interface Shown { visible: boolean; text: string }

async function shown(locator: Locator): Promise<Shown> {
  return locator.first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    let visible = r.width > 0 && r.height > 0;
    for (let n: Element | null = el; n && visible; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) visible = false;
    }
    return { visible, text: ((el as HTMLElement).innerText ?? '').replace(/\s+/g, ' ').trim() };
  }).catch(() => ({ visible: false, text: '' }));
}

async function name(locator: Locator): Promise<string> {
  return locator.evaluate((el) => (el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.id || el.tagName).replace(/\s+/g, ' ').trim().slice(0, 40)).catch(() => '?');
}

async function controlled(page: Page, trigger: Locator): Promise<Locator | null> {
  const ids = ((await trigger.getAttribute('aria-controls')) ?? '').split(/\s+/).filter(Boolean);
  if (ids.length > 0) return page.locator(ids.map(id => `[id="${id.replace(/"/g, '\\"')}"]`).join(', ')).first();
  // A menu button with no aria-controls: the element right after it.
  const next = trigger.locator('xpath=following-sibling::*[1]');
  return (await next.count()) > 0 ? next : null;
}

/**
 * UIV-007: what a control just opened is drawn on top. The middle of the revealed element, and
 * of its first control, must be the element itself (or something inside it): otherwise another
 * part of the page covers it, and a click there lands on the wrong thing.
 */
async function coveredBy(target: Locator): Promise<string | null> {
  return target.first().evaluate((el) => {
    const points: Array<[number, number]> = [];
    const r = el.getBoundingClientRect();
    points.push([r.left + r.width / 2, r.top + Math.min(r.height / 2, 20)]);
    const first = el.querySelector('a, button, [role=menuitem], input');
    if (first) { const f = first.getBoundingClientRect(); points.push([f.left + f.width / 2, f.top + f.height / 2]); }
    for (const [x, y] of points) {
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
      const hit = document.elementFromPoint(x, y);
      if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) {
        return `${hit.tagName.toLowerCase()}${hit.id ? `#${hit.id}` : ''}${(hit as HTMLElement).innerText ? ` "${(hit as HTMLElement).innerText.replace(/\s+/g, ' ').trim().slice(0, 30)}"` : ''}`;
      }
    }
    return null;
  }).catch(() => null);
}

async function expanders(page: Page, problems: string[]): Promise<number> {
  const triggers = page.locator('[aria-expanded]:visible');
  const count = Math.min(await triggers.count(), EACH);
  let asked = 0;
  for (let i = 0; i < count; i++) {
    const trigger = triggers.nth(i);
    const target = await controlled(page, trigger);
    if (!target) continue;
    const label = await name(trigger);
    const startExpanded = (await trigger.getAttribute('aria-expanded')) === 'true';
    if (startExpanded) await trigger.click({ timeout: 3000 }).catch(() => undefined);
    asked++;
    const closed = await shown(target);
    if (closed.visible && (await trigger.getAttribute('aria-expanded')) !== 'true') {
      problems.push(`"${label}" says it is collapsed (aria-expanded="false") while what it controls is showing`);
      continue;
    }
    const settled1 = await watchSettling(page);
    await trigger.click({ timeout: 3000 }).catch(() => undefined);
    await settled1.wait({ atLeastMs: 350 });
    const open = await shown(target);
    const saysOpen = (await trigger.getAttribute('aria-expanded')) === 'true';
    if (!open.visible || open.text.length === 0) {
      problems.push(saysOpen
        ? `"${label}" says it is expanded, but nothing it controls appeared`
        : `pressing "${label}" revealed nothing`);
      continue;
    }
    if (!saysOpen) problems.push(`"${label}" shows its content but still says aria-expanded="false", so a screen reader is told it is closed`);
    const over = await coveredBy(target);
    if (over) problems.push(`what "${label}" opens is drawn under ${over}, so it cannot be clicked where it is shown`);
    // Close: Escape for a menu, otherwise the same control again.
    const isMenu = (await trigger.getAttribute('aria-haspopup')) !== null;
    const settled2 = await watchSettling(page);
    if (isMenu) await page.keyboard.press('Escape'); else await trigger.click({ timeout: 3000 }).catch(() => undefined);
    await settled2.wait({ atLeastMs: 350 });
    if ((await shown(target)).visible)
      problems.push(`"${label}" could not be closed again ${isMenu ? 'with Escape' : 'by pressing it'}`);
    if (startExpanded) await trigger.click({ timeout: 3000 }).catch(() => undefined);
  }
  return asked;
}

async function tabs(page: Page, problems: string[]): Promise<number> {
  const all = page.locator('[role="tab"]:visible');
  const count = Math.min(await all.count(), EACH);
  let asked = 0;
  for (let i = 0; i < count; i++) {
    const tab = all.nth(i);
    const panelId = await tab.getAttribute('aria-controls');
    if (!panelId) continue;
    asked++;
    const label = await name(tab);
    const settled3 = await watchSettling(page);
    await tab.click({ timeout: 3000 }).catch(() => undefined);
    await settled3.wait({ atLeastMs: 300 });
    const panel = await shown(page.locator(`[id="${panelId}"]`));
    if ((await tab.getAttribute('aria-selected')) !== 'true') problems.push(`the tab "${label}" was pressed but is not marked selected`);
    if (!panel.visible || panel.text.length === 0) { problems.push(`the tab "${label}" shows no panel of its own`); continue; }
    const others = await page.locator('[role="tabpanel"]').evaluateAll((els, own) =>
      els.filter(el => el.id !== own).filter(el => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden';
      }).length, panelId);
    if (others > 0) problems.push(`with the tab "${label}" selected, ${others} other tab panel${others === 1 ? ' is' : 's are'} still showing`);
  }
  return asked;
}

async function details(page: Page, problems: string[]): Promise<number> {
  const all = page.locator('details:visible');
  const count = Math.min(await all.count(), EACH);
  for (let i = 0; i < count; i++) {
    const d = all.nth(i);
    const summary = d.locator('summary').first();
    const label = await name(summary);
    const wasOpen = await d.evaluate(el => (el as HTMLDetailsElement).open);
    await summary.click({ timeout: 3000 }).catch(() => undefined);
    const now = await d.evaluate(el => (el as HTMLDetailsElement).open);
    if (now === wasOpen) problems.push(`"${label}" did not ${wasOpen ? 'close' : 'open'} when its summary was pressed`);
    else await summary.click({ timeout: 3000 }).catch(() => undefined);
  }
  return count;
}

async function tooltips(page: Page, problems: string[]): Promise<number> {
  const all = page.locator('[aria-describedby]:visible');
  const total = await all.count();
  let asked = 0;
  for (let i = 0; i < total && asked < EACH; i++) {
    const trigger = all.nth(i);
    const id = ((await trigger.getAttribute('aria-describedby')) ?? '').split(/\s+/)[0];
    if (!id) continue;
    const tip = page.locator(`[id="${id}"][role="tooltip"]`);
    if ((await tip.count()) === 0) continue;
    asked++;
    const label = await name(trigger);
    const settled4 = await watchSettling(page);
    await trigger.hover({ timeout: 3000 }).catch(() => undefined);
    await settled4.wait({ atLeastMs: 400 });
    const open = await shown(tip);
    if (!open.visible || open.text.length === 0) { problems.push(`hovering "${label}" did not show its tooltip`); continue; }
    const overTip = await coveredBy(tip);
    if (overTip) problems.push(`the tooltip of "${label}" is drawn under ${overTip}`);
    // ACC-011, WCAG 1.4.13 "hoverable": moving the pointer from the trigger onto the tooltip keeps it.
    const box = await tip.first().boundingBox();
    const from = await trigger.boundingBox();
    if (box && from) {
      // The point of the tooltip nearest the trigger, reached in a straight line, as a person moves.
      const fx = from.x + from.width / 2, fy = from.y + from.height / 2;
      const tx = Math.min(Math.max(fx, box.x + 2), box.x + box.width - 2), ty = Math.min(Math.max(fy, box.y + 2), box.y + box.height - 2);
      await page.mouse.move(fx, fy);
      await page.mouse.move(tx, ty, { steps: 6 });
      await page.waitForTimeout(400);
      if (!(await shown(tip)).visible) problems.push(`the tooltip of "${label}" disappears when the pointer moves onto it, so it cannot be read with magnification`);
      await trigger.hover({ timeout: 3000 }).catch(() => undefined);
    }
    const settled5 = await watchSettling(page);
    await page.keyboard.press('Escape');
    await settled5.wait({ atLeastMs: 250 });
    if ((await shown(tip)).visible) problems.push(`the tooltip of "${label}" cannot be dismissed with Escape without moving the pointer away`);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(250);
    // ACC-011: a keyboard user reaches the same help by focusing the trigger.
    await trigger.focus({ timeout: 3000 }).catch(() => undefined);
    await page.waitForTimeout(400);
    if (!(await shown(tip)).visible) problems.push(`focusing "${label}" does not show its tooltip, so keyboard users never see it`);
    await trigger.evaluate(el => (el as HTMLElement).blur()).catch(() => undefined);
  }
  return asked;
}

async function carousels(page: Page, problems: string[]): Promise<number> {
  const regions = page.locator('[aria-roledescription="carousel" i]:visible');
  const count = Math.min(await regions.count(), EACH);
  for (let i = 0; i < count; i++) {
    const region = regions.nth(i);
    const label = (await region.getAttribute('aria-label')) ?? 'carousel';
    const next = region.getByRole('button', { name: /next|forward|›|→|»/i }).first();
    if ((await next.count()) === 0) { problems.push(`the ${label} carousel has no Next control`); continue; }
    const before = await region.evaluate(el => (el as HTMLElement).innerText.replace(/\s+/g, ' ').trim());
    const settled6 = await watchSettling(page);
    await next.click({ timeout: 3000 }).catch(() => undefined);
    await settled6.wait({ atLeastMs: 500 });
    const after = await region.evaluate(el => (el as HTMLElement).innerText.replace(/\s+/g, ' ').trim());
    if (after === before) problems.push(`pressing Next in the ${label} carousel did not change what it shows`);
  }
  return count;
}

export async function assertDisclosuresWork(page: Page): Promise<string> {
  const problems: string[] = [];
  const counts = {
    'menu or accordion': await expanders(page, problems),
    tab: await tabs(page, problems),
    'details block': await details(page, problems),
    tooltip: await tooltips(page, problems),
    carousel: await carousels(page, problems)
  };
  const asked = Object.entries(counts).filter(([, n]) => n > 0);
  if (asked.length === 0)
    throw new InconclusiveError('Not evaluated: the page has no menu, accordion, tab, details block, tooltip or carousel to drive.');
  if (problems.length > 0) throw new OracleError(`${problems.length === 1 ? 'A control that reveals content' : `${problems.length} controls that reveal content`} did not work as it says: ${problems.join('; ')}.`);
  return `Opened, read and closed ${asked.map(([k, n]) => `${n} ${k}${n === 1 ? '' : k.endsWith('s') ? '' : 's'}`).join(', ')}.`;
}
