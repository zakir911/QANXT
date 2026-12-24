import type { Page } from 'playwright';
import { watchSettling } from '../browser/settle.js';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';
import { refuseNonHtml } from './focus-oracles.js';

/**
 * ACC-012 (WCAG 2.1.1) and ACC-027 (WCAG 4.1.2), asked of the controls a page builds itself.
 *
 * A native checkbox, select or range input is operable from the keyboard and says what state it
 * is in without anyone doing anything. A `<div role="switch">` is operable and announced only if
 * its author wrote both, and axe-core can check neither: it reads that the role is there, not
 * that pressing Space does anything or that `aria-checked` follows.
 *
 * Each widget a page draws for itself (switch, checkbox, radio, tab, slider, spin button, a
 * button carrying `aria-pressed` or `aria-expanded`) is operated twice, from the keyboard with
 * the key its role is operated by, and with the mouse, and put back after each. The state the
 * role exposes is read before and after, and the widget is photographed:
 *
 * - the keyboard changes its state: operable and announced;
 * - the mouse changes it and the keyboard does nothing: works only with a mouse (2.1.1);
 * - it changes on screen and the state it exposes does not: a screen reader is told nothing
 *   happened (4.1.2);
 * - nothing changes either way: no verdict about that control.
 *
 * Controls whose words act (delete, pay, submit and the like) are never operated.
 */
const ACTING = /\b(delete|remove|pay|send|transfer|confirm|submit|approve|reject|close account|sign out|log ?out|buy|purchase)\b/i;

interface Read { state: string; picture: Buffer | null }

export async function assertCustomControlsOperable(page: Page, maxControls = 12): Promise<void> {
  await settlePage(page);
  await refuseNonHtml(page);
  const controls = await page.evaluate(({ acting, max }) => {
    const actingWords = new RegExp(acting, 'i');
    const selector = '[role="switch"], [role="checkbox"], [role="radio"], [role="tab"], [role="slider"], [role="spinbutton"], [role="menuitemcheckbox"], [aria-pressed], [aria-expanded]';
    const found: Array<{ key: string; role: string; name: string }> = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
      if (found.length >= max) break;
      if (el.matches('input, select, textarea, option, details > summary')) continue;
      if (el.getClientRects().length === 0 || getComputedStyle(el).visibility === 'hidden' || el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled) continue;
      const name = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim().slice(0, 40);
      if (actingWords.test(name)) continue;
      const role = el.getAttribute('role') ?? (el.hasAttribute('aria-pressed') ? 'pressed' : 'expanded');
      // A tab list is one control to the keyboard: it is entered at its selected tab and moved
      // through with the arrows, so it is operated once, from there.
      if (role === 'tab') {
        const list = el.closest('[role="tablist"]');
        if (list && list.querySelector('[data-qanxt-widget]')) continue;
        const selected = list?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
        if (selected && selected !== el) continue;
      }
      el.dataset.qanxtWidget = String(found.length);
      found.push({ key: String(found.length), role, name: name || role });
    }
    return found;
  }, { acting: ACTING.source, max: maxControls });
  if (controls.length === 0) throw new InconclusiveError('The page draws no switch, tab, slider or other widget of its own, so there was nothing beyond native controls to operate.');

  const keyFor = (role: string) => role === 'slider' || role === 'spinbutton' ? 'ArrowRight' : role === 'tab' ? 'ArrowRight' : role === 'expanded' ? 'Enter' : 'Space';
  const undoKeyFor = (role: string) => role === 'slider' || role === 'spinbutton' || role === 'tab' ? 'ArrowLeft' : keyFor(role);

  const read = async (key: string, role: string): Promise<Read> => {
    const at = page.locator(`[data-qanxt-widget="${key}"]`);
    const state = await at.evaluate((el, r) => {
      const group = r === 'tab' ? el.closest('[role="tablist"]') : null;
      if (group) return Array.from(group.querySelectorAll('[role="tab"]')).map(t => t.getAttribute('aria-selected')).join(',');
      return ['aria-checked', 'aria-pressed', 'aria-expanded', 'aria-selected', 'aria-valuenow', 'aria-valuetext']
        .map(a => `${a}=${el.getAttribute(a) ?? ''}`).join(';');
    }, role).catch(() => '');
    // The widget's surroundings too: a tab's panel, a disclosure's content, a slider's printed value.
    const box = await at.evaluate(el => {
      const r = (el.closest('[role="tablist"]')?.parentElement ?? el.parentElement ?? el).getBoundingClientRect();
      return { x: Math.max(0, r.left), y: Math.max(0, r.top), width: Math.min(r.width, window.innerWidth - Math.max(0, r.left)), height: Math.min(r.height, window.innerHeight - Math.max(0, r.top)) };
    }).catch(() => null);
    const picture = box && box.width >= 4 && box.height >= 4
      ? await page.screenshot({ clip: box, animations: 'disabled', caret: 'hide' }).catch(() => null) : null;
    return { state, picture };
  };
  const pictureChanged = (a: Read, b: Read) => {
    if (!a.picture || !b.picture) return false;
    const x = PNG.sync.read(a.picture), y = PNG.sync.read(b.picture);
    if (x.width !== y.width || x.height !== y.height) return true;
    return pixelmatch(x.data, y.data, undefined, x.width, x.height, { threshold: 0.1 }) > 8;
  };

  const mouseOnly: string[] = [];
  const unannounced: string[] = [];
  let judged = 0;
  for (const control of controls) {
    const at = page.locator(`[data-qanxt-widget="${control.key}"]`);
    await at.scrollIntoViewIfNeeded().catch(() => undefined);
    // Keyboard first. Read once focused, so the focus ring is in both pictures and is not
    // taken for the control changing.
    const settled1 = await watchSettling(page);
    const focused = await at.focus({ timeout: 1500 }).then(() => at.evaluate(el => el === document.activeElement), () => false);
    await settled1.wait({ atLeastMs: 100 });
    const start = await read(control.key, control.role);
    let keyboardState = start;
    if (focused) {
      // WCAG 2.1.1 asks that it can be done from the keyboard, not with one key in particular:
      // the key its role is operated by, then Enter and Space, which a control built on a
      // button answers to, and for a tab list whose tabs are each in the Tab order, the next tab
      // reached with Tab and pressed with Enter.
      const attempts: Array<{ key: string; undo: () => Promise<void> }> = [];
      const primary = keyFor(control.role);
      attempts.push({ key: primary, undo: () => page.keyboard.press(undoKeyFor(control.role)) });
      for (const key of ['Enter', 'Space']) {
        if (key !== primary && control.role !== 'slider' && control.role !== 'spinbutton' && control.role !== 'tab') attempts.push({ key, undo: () => page.keyboard.press(key) });
      }
      for (const attempt of attempts) {
        await at.focus().catch(() => undefined);
        const settled2 = await watchSettling(page);
        await page.keyboard.press(attempt.key);
        await settled2.wait({ atLeastMs: 250 });
        keyboardState = await read(control.key, control.role);
        if (keyboardState.state !== start.state || pictureChanged(start, keyboardState)) {
          await at.focus().catch(() => undefined);
          await attempt.undo().catch(() => undefined);
          await page.waitForTimeout(150);
          break;
        }
      }
      if (control.role === 'tab' && keyboardState.state === start.state && !pictureChanged(start, keyboardState)) {
        await at.focus().catch(() => undefined);
        await page.keyboard.press('Tab');
        const onNextTab = await page.evaluate(key => {
          const a = document.activeElement;
          return Boolean(a && a.getAttribute('role') === 'tab' && a !== document.querySelector(`[data-qanxt-widget="${key}"]`)
            && a.closest('[role="tablist"]') === document.querySelector(`[data-qanxt-widget="${key}"]`)?.closest('[role="tablist"]'));
        }, control.key);
        if (onNextTab) {
          const settled3 = await watchSettling(page);
          await page.keyboard.press('Enter');
          await settled3.wait({ atLeastMs: 250 });
          keyboardState = await read(control.key, control.role);
          if (keyboardState.state !== start.state || pictureChanged(start, keyboardState)) {
            await at.focus().catch(() => undefined);
            const settled4 = await watchSettling(page);
            await page.keyboard.press('Enter').catch(() => undefined);
            await settled4.wait({ atLeastMs: 150 });
          }
        }
      }
    }
    const keyboardWorked = keyboardState.state !== start.state;
    const keyboardDrew = pictureChanged(start, keyboardState);
    // Then the mouse, from where it was put back.
    const reset = await read(control.key, control.role);
    // A tab list is pressed at its next tab: the selected one is already selected.
    const pressed = control.role === 'tab'
      ? page.locator(`[data-qanxt-widget="${control.key}"] ~ [role="tab"]`).first()
      : at;
    const settled5 = await watchSettling(page);
    await pressed.click({ timeout: 1500 }).catch(() => undefined);
    await settled5.wait({ atLeastMs: 250 });
    const clicked = await read(control.key, control.role);
    const mouseState = clicked.state !== reset.state;
    const mouseDrew = pictureChanged(reset, clicked);
    if (mouseState || mouseDrew) {
      if (control.role === 'tab') {
        await at.click({ timeout: 1500 }).catch(() => undefined);
      } else if (control.role === 'slider' || control.role === 'spinbutton') {
        // A click on a slider is not undone by clicking again.
        await at.focus().catch(() => undefined);
        await page.keyboard.press(undoKeyFor(control.role)).catch(() => undefined);
      } else {
        await at.click({ timeout: 1500 }).catch(() => undefined);
      }
      await page.waitForTimeout(150);
    }
    if (!keyboardWorked && !keyboardDrew && !mouseState && !mouseDrew) continue;
    judged++;
    const label = `"${control.name}" (${control.role === 'pressed' ? 'toggle button' : control.role === 'expanded' ? 'disclosure button' : control.role})`;
    if (!keyboardWorked && !keyboardDrew && (mouseState || mouseDrew)) {
      mouseOnly.push(`${label}${focused ? '' : ', which the keyboard cannot reach'}`);
    } else if ((keyboardDrew && !keyboardWorked) || (mouseDrew && !mouseState)) {
      unannounced.push(label);
    }
  }

  if (judged === 0) {
    throw new InconclusiveError(`${controls.length} widget${controls.length === 1 ? '' : 's'} the page draws for itself ${controls.length === 1 ? 'was' : 'were'} operated, and none changed with the keyboard or the mouse.`);
  }
  const problems: string[] = [];
  if (mouseOnly.length > 0) problems.push(`${mouseOnly.length} work${mouseOnly.length === 1 ? 's' : ''} with a mouse and not from the keyboard: ${mouseOnly.slice(0, 5).join(', ')} (WCAG 2.1.1)`);
  if (unannounced.length > 0) problems.push(`${unannounced.length} change${unannounced.length === 1 ? 's' : ''} on screen without the state ${unannounced.length === 1 ? 'it exposes' : 'they expose'} changing, so a screen reader is told nothing happened: ${unannounced.slice(0, 5).join(', ')} (WCAG 4.1.2)`);
  if (problems.length > 0) throw new OracleError(`Of ${judged} widget${judged === 1 ? '' : 's'} the page draws for itself, ${problems.join('; and ')}. Each was operated from the keyboard and with the mouse, and put back.`);
}
