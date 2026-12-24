import type { Locator } from 'playwright';
import { InconclusiveError, OracleError } from './form-oracles.js';

/**
 * USA-003: every field the form shows has a label a sighted person can read, beside or above it.
 *
 * axe passes a field named only by its placeholder or its aria-label, because a screen reader has
 * a name to read. A sighted person does not: a placeholder vanishes as soon as they type, and an
 * aria-label is never drawn. So for each drawn field:
 *
 * - a visible label is a `<label>` tied to it (for/id or wrapping), or an element its
 *   aria-labelledby names, that is drawn and has text;
 * - no visible label, and a name from placeholder or aria-label only, fails;
 * - a visible label that is below the field, or more than 48 px from it on the side it is on,
 *   fails as out of place. A checkbox or radio's label sits to its right, which is where it goes.
 *
 * A search box with a visible search button beside it is labelled by the button, the convention
 * people read, and passes. A field with no name of any kind is axe's to report, not this.
 */

export interface LabelProblem { field: string; problem: string }

export async function labelProblems(form: Locator): Promise<{ problems: LabelProblem[]; checked: number }> {
  return form.first().evaluate((root) => {
    const shown = (el: Element | null): el is HTMLElement => {
      if (!el) return false;
      const r = (el as HTMLElement).getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      for (let n: Element | null = el; n; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
      }
      // Visually hidden ("sr-only") text is for screen readers, not for the eye.
      return !(r.width <= 1 && r.height <= 1);
    };
    const text = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    const fields = Array.from(root.querySelectorAll('input, select, textarea')).filter(el => {
      const type = (el.getAttribute('type') ?? 'text').toLowerCase();
      return !['hidden', 'submit', 'button', 'image', 'reset'].includes(type) && shown(el);
    }) as HTMLInputElement[];
    const problems: Array<{ field: string; problem: string }> = [];
    for (const field of fields) {
      const type = (field.getAttribute('type') ?? 'text').toLowerCase();
      const own = field.getBoundingClientRect();
      const labels: HTMLElement[] = Array.from(field.labels ?? []).filter(l => shown(l) && text(l).length > 0) as HTMLElement[];
      for (const id of (field.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)) {
        const el = document.getElementById(id);
        if (shown(el) && text(el).length > 0) labels.push(el);
      }
      const placeholder = field.getAttribute('placeholder')?.trim();
      const aria = field.getAttribute('aria-label')?.trim();
      const name = aria || placeholder || field.name || field.id || type;
      if (labels.length === 0) {
        if (!placeholder && !aria) continue;
        const searchy = type === 'search' || field.getAttribute('role') === 'searchbox' || /search|find/i.test(`${aria ?? ''} ${placeholder ?? ''} ${field.name}`);
        const beside = searchy && Array.from((field.parentElement ?? root).querySelectorAll('button, [role=button], input[type=submit]'))
          .some(b => shown(b) && /search|find|go/i.test(`${text(b)} ${b.getAttribute('aria-label') ?? ''} ${(b as HTMLInputElement).value ?? ''}`));
        if (beside) continue;
        problems.push({ field: name, problem: `is named only by its ${aria ? 'aria-label' : 'placeholder'}, so nothing on the screen says what it is${aria ? '' : ' once something is typed'}` });
        continue;
      }
      const placed = labels.some(l => {
        const r = l.getBoundingClientRect();
        const overlapsH = r.left < own.right && r.right > own.left;
        const overlapsV = r.top < own.bottom && r.bottom > own.top;
        const above = r.bottom <= own.top + 4 && overlapsH && own.top - r.bottom <= 48;
        const left = r.right <= own.left + 4 && overlapsV && own.left - r.right <= 48;
        const right = (type === 'checkbox' || type === 'radio') && r.left >= own.right - 4 && overlapsV && r.left - own.right <= 48;
        // A label drawn over the field (a floating label, or one wrapping it) is where the eye looks.
        const over = overlapsH && overlapsV;
        return above || left || right || over;
      });
      if (!placed) {
        const r = labels[0]!.getBoundingClientRect();
        const where = r.top >= own.bottom - 4 ? 'below it' : 'away from it';
        problems.push({ field: text(labels[0]!) || name, problem: `has its label "${text(labels[0]!).slice(0, 40)}" ${where}, not beside or above it` });
      }
    }
    return { problems, checked: fields.length };
  });
}

export async function assertFieldsHaveVisibleLabels(form: Locator): Promise<string> {
  const { problems, checked } = await labelProblems(form);
  if (checked === 0) throw new InconclusiveError('Not evaluated: the form shows no field to label.');
  if (problems.length > 0) {
    throw new OracleError(`${problems.length === 1 ? 'A field' : `${problems.length} fields`} the form shows ${problems.length === 1 ? 'has' : 'have'} no label a person can read where they look for it: `
      + problems.slice(0, 6).map(p => `"${p.field}" ${p.problem}`).join('; ') + (problems.length > 6 ? `; and ${problems.length - 6} more` : '') + '.');
  }
  return `All ${checked} fields the form shows have a visible label beside or above them.`;
}
