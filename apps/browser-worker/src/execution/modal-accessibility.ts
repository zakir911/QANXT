import type { Page } from 'playwright';
import type { AccessibilityViolation } from '@qa-nxt/shared-types';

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
