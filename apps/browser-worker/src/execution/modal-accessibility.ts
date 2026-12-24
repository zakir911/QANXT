import type { Page } from 'playwright';
import { watchSettling } from '../browser/settle.js';
import type { AccessibilityViolation } from '@qa-nxt/shared-types';
import { InconclusiveError, OracleError } from './form-oracles.js';
import { refuseNonHtml } from './focus-oracles.js';

/**
 * A modal that nothing but the eye can tell is a modal.
 *
 * axe checks a dialog that says it is one; it cannot check a `<div>` drawn over the page on a
 * dimmed backdrop, because nothing in the markup says what it is. To a sighted mouse user that
 * div is a dialog. To a screen-reader user it is more text somewhere in the page, announced
 * when they happen to reach it, and to a keyboard user Tab walks straight out of it into the
 * page the backdrop is meant to have put out of reach. The demo bank's payment confirmation is
 * exactly this (NB_D32), and the accessibility scan passed it.
 *
 * What counts as a modal is chosen narrowly, because a false accessibility failure on every
 * page with a sticky header would teach a team to ignore the check:
 *
 * - it is fixed to the viewport, covers at least an eighth of it and less than nine tenths;
 * - it holds something to press or type into;
 * - and behind it, lower in the stacking order, another fixed element covers nine tenths of
 *   the viewport or more — the backdrop. A cookie banner or a sticky header has none.
 *
 * Two questions are asked of each: is it announced as a dialog (role dialog or alertdialog, or
 * an open `<dialog>`), and does Tab stay inside it.
 */
export async function modalViolations(page: Page, ignoredRules: readonly string[] = []): Promise<AccessibilityViolation[]> {
  const ignored = new Set(ignoredRules);
  const modals = await page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const viewport = vw * vh;
    const fixed = Array.from(document.querySelectorAll<HTMLElement>('body *')).filter(el => {
      const style = getComputedStyle(el);
      if (style.position !== 'fixed' || style.display === 'none' || style.visibility === 'hidden') return false;
      if (Number(style.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const area = (el: Element) => {
      const r = el.getBoundingClientRect();
      const w = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
      const h = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
      return (w * h) / viewport;
    };
    const z = (el: Element) => { const v = Number(getComputedStyle(el).zIndex); return Number.isFinite(v) ? v : 0; };
    const focusable = 'a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
    const found: Array<{ selector: string; html: string; announced: boolean; focusables: number }> = [];
    let index = 0;
    for (const candidate of fixed) {
      const share = area(candidate);
      if (share < 0.125 || share >= 0.9) continue;
      const focusables = candidate.querySelectorAll(focusable).length;
      if (focusables === 0) continue;
      const backdrop = fixed.some(other => other !== candidate && !other.contains(candidate) && !candidate.contains(other)
        && area(other) >= 0.9 && z(other) < z(candidate));
      if (!backdrop) continue;
      const announced = Boolean(candidate.closest('[role="dialog"],[role="alertdialog"],dialog[open]'));
      const marker = `qanxt-modal-${index++}`;
      candidate.setAttribute('data-qanxt-modal', marker);
      const testId = candidate.getAttribute('data-testid');
      found.push({
        selector: testId ? `[data-testid="${testId}"]` : `[data-qanxt-modal="${marker}"]`,
        html: candidate.outerHTML.slice(0, 400), announced, focusables
      });
    }
    return found;
  });

  const violations: AccessibilityViolation[] = [];
  const unannounced = modals.filter(m => !m.announced);
  if (unannounced.length > 0 && !ignored.has('qanxt-modal-not-announced')) {
    violations.push({
      id: 'qanxt-modal-not-announced', impact: 'serious',
      description: 'An element drawn over the page on a backdrop, as a modal dialog, is not marked as a dialog.',
      help: 'A modal must have role="dialog" (or be an open <dialog>) so assistive technology announces it as one',
      helpUrl: 'https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/',
      tags: ['wcag2a', 'wcag412', 'qanxt'],
      nodes: unannounced.map(m => ({
        target: m.selector, html: m.html,
        failureSummary: 'It covers part of the viewport over a full-screen backdrop and holds a control, so it is a modal '
          + 'to anyone who can see it; it carries no role="dialog", so a screen reader reads it as more of the page.'
      }))
    });
  }

  if (!ignored.has('qanxt-modal-focus-escapes')) {
    const escaped: typeof modals = [];
    for (const modal of modals) {
      // Tab once more than there are controls inside: a trap brings focus back round, and an
      // open modal lets it out onto the page behind the backdrop.
      let left = false;
      for (let press = 0; press < modal.focusables + 1 && !left; press++) {
        await page.keyboard.press('Tab');
        left = await page.evaluate(selector => {
          const active = document.activeElement;
          if (!active || active === document.body || active === document.documentElement) return false;
          const box = document.querySelector(selector);
          return Boolean(box) && !box!.contains(active);
        }, modal.selector);
      }
      if (left) escaped.push(modal);
    }
    if (escaped.length > 0) {
      violations.push({
        id: 'qanxt-modal-focus-escapes', impact: 'serious',
        description: 'Pressing Tab inside a modal moves focus to the page behind its backdrop.',
        help: 'A modal must keep keyboard focus inside it until it is closed',
        helpUrl: 'https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/',
        tags: ['wcag2a', 'wcag243', 'qanxt'],
        nodes: escaped.map(m => ({
          target: m.selector, html: m.html,
          failureSummary: `Tab was pressed ${m.focusables + 1} times and focus reached an element outside the modal, `
            + 'which the backdrop is drawn to put out of reach.'
        }))
      });
    }
  }
  return violations;
}

/**
 * ACC-017: focus goes into a dialog when it opens, and back to what opened it when it closes.
 *
 * A dialog that opens while focus stays on the button behind it leaves a keyboard or
 * screen-reader user on the page the dialog has covered; one that closes and drops focus on the
 * body sends them back to the top of the page. Neither is visible in markup, so each is asked by
 * opening the dialog.
 *
 * Only a control that says it opens one is pressed, because pressing buttons to see what they
 * do is how a test changes data: `aria-haspopup="dialog"`, `aria-controls` naming a dialog, a
 * framework's modal toggle, or words that open something to look at ("Details", "Help",
 * "Filters") on a button that does not submit. Words that act ("Delete", "Pay", "Confirm") are
 * never pressed. It is then closed with Escape, or with its own Close or Cancel control where
 * Escape does nothing.
 */
const OPENER_WORDS = /^\s*(open|view|show|details?|more|help|info(rmation)?|filters?|settings|options|preview|learn more|about|edit profile)\b/i;
const ACTING_WORDS = /\b(delete|remove|pay|send|transfer|confirm|submit|approve|reject|cancel order|close account|sign out|log ?out|buy|purchase)\b/i;

export async function assertDialogFocus(page: Page, maxOpeners = 6): Promise<void> {
  await refuseNonHtml(page);
  const openers = await page.evaluate(({ opener, acting }) => {
    const openerWords = new RegExp(opener, 'i');
    const actingWords = new RegExp(acting, 'i');
    const candidates = Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"], a[href="#"], a[role="button"]')).filter(el => {
      if ((el as HTMLButtonElement).disabled || el.getClientRects().length === 0) return false;
      if (el instanceof HTMLButtonElement && el.type === 'submit' && el.form) return false;
      const words = (el.getAttribute('aria-label') || el.innerText || '').replace(/\s+/g, ' ').trim();
      if (actingWords.test(words)) return false;
      const popup = el.getAttribute('aria-haspopup');
      const controls = el.getAttribute('aria-controls');
      const controlled = controls ? document.getElementById(controls) : null;
      return popup === 'dialog' || popup === 'true' && controlled?.matches('dialog,[role=dialog],[role=alertdialog]')
        || Boolean(controlled?.matches('dialog,[role=dialog],[role=alertdialog]'))
        || el.hasAttribute('data-bs-toggle') && el.getAttribute('data-bs-toggle') === 'modal'
        || el.hasAttribute('data-toggle') && el.getAttribute('data-toggle') === 'modal'
        || openerWords.test(words);
    });
    return candidates.map((el, i) => {
      el.setAttribute('data-qanxt-opener', String(i));
      return { key: String(i), name: (el.getAttribute('aria-label') || el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 40) };
    });
  }, { opener: OPENER_WORDS.source, acting: ACTING_WORDS.source });

  const openDialog = () => page.evaluate(() => {
    const dialogs = Array.from(document.querySelectorAll<HTMLElement>('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]'))
      .filter(d => d.getClientRects().length > 0 && getComputedStyle(d).visibility !== 'hidden' && getComputedStyle(d).display !== 'none');
    const dialog = dialogs[dialogs.length - 1];
    if (!dialog) return null;
    // A panel that says it is not modal leaves the page usable behind it, so neither moving focus
    // into it nor bringing focus back is asked of it.
    if (dialog.getAttribute('aria-modal') === 'false') return { inside: false, focusedOn: '', nonModal: true };
    dialog.setAttribute('data-qanxt-dialog', '1');
    const active = document.activeElement;
    return { inside: Boolean(active && dialog.contains(active)), focusedOn: active && active !== document.body
      ? (active.getAttribute('aria-label') || (active as HTMLElement).innerText || active.tagName.toLowerCase()).replace(/\s+/g, ' ').trim().slice(0, 40) : 'the page itself', nonModal: false };
  });

  const problems: string[] = [];
  const nonModal: string[] = [];
  let tried = 0;
  for (const opener of openers.slice(0, maxOpeners)) {
    const control = page.locator(`[data-qanxt-opener="${opener.key}"]`);
    await control.focus().catch(() => undefined);
    let settling = await watchSettling(page);
    await page.keyboard.press('Enter');
    await settling.wait({ atLeastMs: 400 });
    const opened = await openDialog();
    if (!opened) continue;
    if (opened.nonModal) {
      nonModal.push(opener.name);
      settling = await watchSettling(page);
      await control.press('Enter').catch(() => undefined);
      await settling.wait({ atLeastMs: 300 });
      if (await openDialog()) await page.keyboard.press('Escape').catch(() => undefined);
      continue;
    }
    tried++;
    if (!opened.inside) problems.push(`"${opener.name}" opens a dialog and focus stays on ${opened.focusedOn === opener.name ? 'the button behind it' : opened.focusedOn}, outside the dialog`);
    settling = await watchSettling(page);
    await page.keyboard.press('Escape');
    await settling.wait({ atLeastMs: 300 });
    if (await openDialog()) {
      const close = page.locator('[data-qanxt-dialog] button, [data-qanxt-dialog] [role="button"]').filter({ hasText: /close|cancel|dismiss|done|ok|×|✕/i }).first();
      const closeByLabel = page.locator('[data-qanxt-dialog] [aria-label*="close" i]').first();
      settling = await watchSettling(page);
      if (await close.count()) await close.press('Enter').catch(() => undefined);
      else if (await closeByLabel.count()) await closeByLabel.press('Enter').catch(() => undefined);
      await settling.wait({ atLeastMs: 300 });
    }
    if (await openDialog()) {
      problems.push(`the dialog "${opener.name}" opens closes neither with Escape nor with a Close or Cancel control of its own`);
      break;
    }
    const back = await page.evaluate(key => document.activeElement?.getAttribute('data-qanxt-opener') === key, opener.key);
    if (!back) {
      const now = await page.evaluate(() => { const a = document.activeElement; return !a || a === document.body ? 'the top of the page' : (a.getAttribute('aria-label') || (a as HTMLElement).innerText || a.tagName.toLowerCase()).trim().slice(0, 40); });
      problems.push(`closing the dialog "${opener.name}" opens leaves focus on ${now}, not back on "${opener.name}"`);
    }
  }
  if (tried === 0 && nonModal.length > 0) {
    throw new InconclusiveError(`${nonModal.map(n => `"${n}"`).join(', ')} open${nonModal.length === 1 ? 's' : ''} a panel declared non-modal (aria-modal="false"), which leaves the page usable behind it, so where focus goes is not asked of it.`);
  }
  if (tried === 0) {
    throw new InconclusiveError(openers.length === 0
      ? 'No control on the page says it opens a dialog, so there was nothing to open.'
      : `${openers.length} control${openers.length === 1 ? '' : 's'} that might open a dialog ${openers.length === 1 ? 'was' : 'were'} pressed and none opened one.`);
  }
  if (problems.length > 0) throw new OracleError(`${problems.join('; ')}. Each dialog was opened and closed from the keyboard.`);
}
