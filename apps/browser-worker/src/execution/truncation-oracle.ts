import type { Page } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';

/**
 * NEG-011: an amount typed with more decimals than its currency has. Refusing it is right,
 * keeping it as typed is right, and rounding it is a business decision this cannot second-guess.
 * Cutting the extra digits off without a word is the defect: the customer asked for one figure
 * and the record holds another. The entered figure is chosen so the three answers differ
 * (37.419 rounds to 37.42 and truncates to 37.41), so which happened is read off the screen.
 *
 * Many applications only work the figure out when it is committed: a payment wizard shows the
 * amount as typed on its confirmation step and truncates on Confirm. When the screen after the
 * submission is such a step, a form with nothing to type into that carries the entered figure
 * in a hidden field, it is submitted too and the screen after that is the one read.
 */
export interface TruncationExpectation {
  entered: string;
  truncated: string;
  rounded: string;
}

const figureIn = (text: string, figure: string): boolean =>
  new RegExp(`(^|[^\\d.])${figure.replace('.', '\\.')}(?![\\d])`).test(text);

/** What the screen says about the figure: kept (as entered or rounded), cut, or neither. */
export function readFigure(text: string, e: TruncationExpectation): 'kept' | 'cut' | 'absent' {
  if (figureIn(text, e.entered) || figureIn(text, e.rounded)) return 'kept';
  if (figureIn(text, e.truncated)) return 'cut';
  return 'absent';
}

export async function assertFigureNotTruncated(page: Page, value: string | undefined): Promise<void> {
  let e: TruncationExpectation;
  try { e = JSON.parse(value ?? '') as TruncationExpectation; } catch { throw new OracleError('The truncation check was given no figures to compare.'); }
  if (!e?.entered || !e.truncated || !e.rounded) throw new OracleError('The truncation check needs the entered, truncated and rounded figures.');

  await settlePage(page);
  // A confirmation step: a form with a submit, nothing to type into, carrying the figure.
  const confirm = await page.evaluate(entered => {
    for (const form of Array.from(document.forms)) {
      const fields = Array.from(form.elements) as HTMLInputElement[];
      const typed = fields.filter(f => ['INPUT', 'SELECT', 'TEXTAREA'].includes(f.tagName)
        && !['hidden', 'submit', 'button', 'image', 'reset'].includes((f.type || '').toLowerCase()));
      const carries = fields.some(f => f.type === 'hidden' && f.value.trim() === entered);
      const submit = fields.find(f => (f.tagName === 'BUTTON' && (f.type || 'submit') === 'submit') || (f.tagName === 'INPUT' && f.type === 'submit'));
      if (typed.length === 0 && carries && submit) {
        submit.setAttribute('data-qanxt-confirm', '1');
        return true;
      }
    }
    return false;
  }, e.entered);
  let confirmed = false;
  if (confirm) {
    await Promise.all([
      page.waitForLoadState('load').catch(() => undefined),
      page.locator('[data-qanxt-confirm="1"]').first().click()
    ]);
    await settlePage(page);
    confirmed = true;
  }

  const text = await page.evaluate(() => document.body?.innerText ?? '');
  const where = confirmed ? 'after the confirmation step it led to was submitted' : 'after it was submitted';
  const verdict = readFigure(text, e);
  if (verdict === 'cut') {
    throw new OracleError(`Expected ${e.entered} to be refused, kept as typed, or rounded to ${e.rounded}, but ${where} the screen shows ${e.truncated} `
      + `and neither of the others: the third decimal was cut off without a word, so the record holds a different figure from the one asked for.`);
  }
  if (verdict === 'kept') return;
  // No figure at all: a refusal is the right answer and is recognisable by the form refusing.
  const refused = await page.evaluate(() =>
    !!document.querySelector('[aria-invalid="true"], input:invalid, [role="alert"]:not(:empty), .error:not(:empty), .invalid-feedback:not(:empty)'));
  if (refused) return;
  throw new InconclusiveError(`${e.entered} was submitted and the screen ${where} shows none of ${e.entered}, ${e.rounded} or ${e.truncated}, and no refusal, `
    + 'so whether the extra decimal was kept, rounded or cut off cannot be read from it.');
}
