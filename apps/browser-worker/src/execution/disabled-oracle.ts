import type { Dialog, Page, Request, Route } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';

/**
 * A control that says it is disabled must do nothing when it is used.
 *
 * A natively disabled `<button disabled>` is inert by the browser's own rules and is not
 * asked about. The question is for a control that declares itself disabled with
 * `aria-disabled="true"`: the browser still delivers a click and a key press to it, so only the
 * application's own code keeps it inert, and a menu item or row action drawn grey that still
 * navigates, submits or opens a dialog is a defect a mouse user and a keyboard user both meet.
 *
 * Nothing is changed by asking. Every request other than a read is intercepted and aborted
 * while the controls are tried, so a control that wrongly sends a write is caught trying
 * rather than allowed to succeed. A control whose words or address say it signs out or deletes
 * is not pressed at all, because even a read to it is not a harmless question.
 */

/** Words meaning that following a control ends the session or removes something. */
const STATE_CHANGING = /\b(log[-_ ]?out|sign[-_ ]?out|logoff|delete|remove|destroy|unsubscribe|revoke|deactivate|purge)\b/i;

/** The most controls one page is asked about. */
export const MAX_DISABLED_CONTROLS = 10;

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** What a disabled control did when used; empty when it did nothing a person would notice. */
export interface DisabledEffects {
  navigatedTo?: string;
  writes: string[];
  dialog?: string;
  popup?: string;
}

/** The sentence for one control's effects, or undefined when it stayed inert. */
export function describeEffects(label: string, how: string, effects: DisabledEffects): string | undefined {
  const did: string[] = [];
  if (effects.navigatedTo) did.push(`went to ${effects.navigatedTo}`);
  for (const write of effects.writes) did.push(`tried to send ${write} (stopped by the test)`);
  if (effects.dialog) did.push(`opened ${effects.dialog}`);
  if (effects.popup) did.push(`opened a new window at ${effects.popup}`);
  return did.length > 0 ? `"${label}", ${how}, ${did.join(' and ')}` : undefined;
}

interface Candidate { index: number; label: string; href: string | null; keyboard: boolean }

/** Marks the controls that declare themselves disabled and returns them in page order. */
async function markCandidates(page: Page): Promise<Candidate[]> {
  return page.evaluate((max: number) => {
    const selector = 'a, button, input[type="button"], input[type="submit"], [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="option"]';
    const out: { index: number; label: string; href: string | null; keyboard: boolean }[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
      if (el.getAttribute('aria-disabled') !== 'true') continue;
      if ((el as HTMLButtonElement).disabled) continue;
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      if (style.visibility === 'hidden' || style.display === 'none' || rect.width === 0 || rect.height === 0) continue;
      const index = out.length;
      el.setAttribute('data-qanxt-disabled', String(index));
      const label = (el.getAttribute('aria-label') || el.innerText || (el as HTMLInputElement).value || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      out.push({ index, label, href: el.getAttribute('href'), keyboard: el.tabIndex >= 0 });
      if (out.length >= max) break;
    }
    return out;
  }, MAX_DISABLED_CONTROLS).catch(() => []);
}

async function openDialogs(page: Page): Promise<number> {
  return page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"], dialog[open]'))
    .filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; }).length)
    .catch(() => 0);
}

export async function assertDisabledControlsInert(page: Page, waitMs = 600): Promise<void> {
  await settlePage(page);
  const start = page.url();
  const first = await markCandidates(page);
  if (first.length === 0) {
    throw new InconclusiveError('No control on this page declared itself disabled when the test ran, so there was nothing to try. Discovery saw one, so the page may draw it only in some states.');
  }

  const writes: string[] = [];
  const guard = async (route: Route, request: Request) => {
    if (WRITE_METHODS.has(request.method())) {
      let path = request.url();
      try { path = new URL(request.url()).pathname; } catch { /* keep the whole address */ }
      writes.push(`${request.method()} ${path}`);
      return route.abort('blockedbyclient');
    }
    return route.continue();
  };
  let dialog: string | undefined;
  const onDialog = (d: Dialog) => { dialog = `a browser ${d.type()} saying "${d.message().slice(0, 60)}"`; void d.dismiss().catch(() => undefined); };
  let popup: string | undefined;
  const onPopup = (p: Page) => { popup = p.url(); void p.close().catch(() => undefined); };

  await page.route('**/*', guard);
  page.on('dialog', onDialog);
  page.on('popup', onPopup);
  const problems: string[] = [];
  const skipped: string[] = [];
  try {
    for (const candidate of first) {
      if (STATE_CHANGING.test(candidate.label) || (candidate.href && STATE_CHANGING.test(candidate.href))) {
        skipped.push(candidate.label || candidate.href || 'a control');
        continue;
      }
      for (const how of candidate.keyboard ? ['clicked', 'pressed with Enter'] : ['clicked']) {
        if (page.url() !== start) await page.goto(start, { waitUntil: 'load' }).catch(() => undefined);
        // Marks are lost on a reload, and the order of the page does not change, so re-marking
        // finds the same control under the same number.
        await markCandidates(page);
        const control = page.locator(`[data-qanxt-disabled="${candidate.index}"]`).first();
        if (await control.count() === 0) continue;
        const dialogsBefore = await openDialogs(page);
        writes.length = 0; dialog = undefined; popup = undefined;
        try {
          if (how === 'clicked') {
            // Playwright will not click an aria-disabled element, but a person's mouse is not
            // refused: click where it is drawn, which also hits whatever covers it, as theirs would.
            await control.scrollIntoViewIfNeeded({ timeout: 2000 });
            const box = await control.boundingBox();
            if (!box) continue;
            await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
          } else { await control.focus({ timeout: 2000 }); await page.keyboard.press('Enter'); }
        } catch {
          continue; // covered or moved: a person could not use it either, so it says nothing
        }
        await page.waitForTimeout(waitMs);
        const now = page.url();
        const effects: DisabledEffects = {
          navigatedTo: now !== start && now.split('#')[0] !== start.split('#')[0] ? now : undefined,
          writes: [...writes],
          dialog: dialog ?? ((await openDialogs(page)) > dialogsBefore ? 'a dialog on the page' : undefined),
          popup
        };
        const sentence = describeEffects(candidate.label || candidate.href || `control ${candidate.index + 1}`, how, effects);
        if (sentence) problems.push(sentence);
      }
    }
  } finally {
    page.off('dialog', onDialog);
    page.off('popup', onPopup);
    await page.unroute('**/*', guard).catch(() => undefined);
    if (page.url() !== start) await page.goto(start, { waitUntil: 'load' }).catch(() => undefined);
  }

  if (problems.length > 0) {
    throw new OracleError(
      `${problems.length === 1 ? 'A control' : `${problems.length} uses of controls`} the page marks as disabled (aria-disabled="true") still acted: `
      + problems.slice(0, 5).join('; ') + (problems.length > 5 ? `; and ${problems.length - 5} more` : '')
      + '. A control drawn as unavailable that still works misleads everyone using the page, and is often the only thing standing between a user and an action they should not take.'
    );
  }
  if (skipped.length === first.length) {
    throw new InconclusiveError(`Every control the page marks as disabled reads as one that signs out or deletes (${skipped.join(', ')}), so none was pressed.`);
  }
}
