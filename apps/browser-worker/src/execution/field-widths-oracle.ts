import type { Locator, Page } from 'playwright';
import { InconclusiveError, OracleError } from './form-oracles.js';

/**
 * MOB-017: is every field the form shows usable at this screen size?
 *
 * Asked inside each configured-viewport test, after the viewport is set and the form reached.
 * Whether each field is shown at all is that test's own visibility steps; this asks of every
 * field that is drawn whether it sits inside the window from side to side, is not cut off by a
 * container that clips its content, and is not covered by something else at its centre, each
 * after scrolling to it as a person would.
 */

interface FieldState { name: string; problem: string | null }

async function readFields(form: Locator): Promise<FieldState[]> {
  return form.evaluate((root) => {
    const fields = Array.from(root.querySelectorAll('input, select, textarea'))
      .filter(f => !['hidden', 'submit', 'button', 'reset', 'image'].includes((f as HTMLInputElement).type)) as HTMLElement[];
    const nameOf = (f: HTMLElement) => {
      const id = f.id && document.querySelector(`label[for="${CSS.escape(f.id)}"]`)?.textContent?.trim();
      return (f.getAttribute('aria-label') ?? id ?? f.closest('label')?.textContent?.trim() ?? f.getAttribute('name') ?? f.id ?? 'field').slice(0, 40);
    };
    const out: Array<{ name: string; problem: string | null }> = [];
    for (const f of fields) {
      const name = nameOf(f);
      const cs = getComputedStyle(f);
      const r0 = f.getBoundingClientRect();
      if (r0.width === 0 || r0.height === 0 || cs.visibility === 'hidden' || cs.display === 'none') continue;
      // scrollIntoView also scrolls containers that hide their overflow, which a person cannot
      // do; those are put back so a clipped field is measured where it really is.
      const clipping: Array<[Element, number, number]> = [];
      for (let a = f.parentElement; a && a !== document.body; a = a.parentElement) {
        const s = getComputedStyle(a);
        if (['hidden', 'clip'].includes(s.overflowX) || ['hidden', 'clip'].includes(s.overflowY)) clipping.push([a, a.scrollLeft, a.scrollTop]);
      }
      f.scrollIntoView({ block: 'center', inline: 'nearest' });
      for (const [a, left, top] of clipping) { a.scrollLeft = left; a.scrollTop = top; }
      const r = f.getBoundingClientRect();
      let problem: string | null = null;
      if (r.left < -1 || r.right > window.innerWidth + 1) problem = `runs outside the window (${Math.round(r.left)} to ${Math.round(r.right)} of ${window.innerWidth} px)`;
      else {
        for (let a = f.parentElement; a && a !== document.body; a = a.parentElement) {
          const s = getComputedStyle(a);
          if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
          const b = a.getBoundingClientRect();
          // A container that scrolls was scrolled to the field above, so outside it means clipped.
          if (r.right > b.right + 1 || r.left < b.left - 1 || r.bottom > b.bottom + 1 || r.top < b.top - 1) { problem = 'is cut off by its container'; break; }
        }
        if (!problem) {
          const hit = document.elementFromPoint(Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1), r.top + r.height / 2);
          const label = f.id ? document.querySelector(`label[for="${CSS.escape(f.id)}"]`) : null;
          if (hit && hit !== f && !f.contains(hit) && !hit.contains(f) && !(label && label.contains(hit)))
            problem = `is covered by ${hit.tagName.toLowerCase()}${hit.id ? '#' + hit.id : ''}`;
        }
      }
      out.push({ name, problem });
    }
    return out;
  });
}

export async function assertFieldsInView(page: Page, form: Locator): Promise<string> {
  const states = await readFields(form);
  if (states.length === 0) throw new InconclusiveError('Not evaluated: the form shows no fields at this size.');
  const width = page.viewportSize()?.width ?? 0;
  const problems = states.filter(s => s.problem).map(s => `"${s.name}" ${s.problem}`);
  if (problems.length > 0) throw new OracleError(`At ${width} px ${problems.length === 1 ? 'a field' : `${problems.length} fields`} the form shows cannot be used: ${problems.slice(0, 6).join('; ')}${problems.length > 6 ? `; and ${problems.length - 6} more` : ''}.`);
  return `All ${states.length} fields the form shows at ${width} px are inside the window, uncut and uncovered.`;
}
