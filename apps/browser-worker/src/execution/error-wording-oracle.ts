import type { Locator, Page } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';

/**
 * USA-004: a field's error message says what is wrong and how to put it right.
 *
 * Run after the field has been reported invalid. Its message is read from where a person would
 * find it: an element its aria-describedby or aria-errormessage names, an error printed beside
 * it, or the browser's own validation message. Then:
 *
 * - marked invalid with no message anywhere fails: a red border tells nobody what to change;
 * - a message that only says it is wrong ("Invalid", "Error", "Incorrect value", "Something went
 *   wrong") fails;
 * - anything that names the field, a requirement (required, must, at least, between, format,
 *   characters, digits, an example) or what to do (enter, choose, use) passes. The browser's own
 *   messages are of that kind.
 */

const GENERIC = /^(?:(?:this (?:field|value) is )?(?:invalid|not valid|wrong|incorrect|bad)(?: (?:input|value|entry|data|field|format))?|error|errors?(?: occurred)?|validation (?:error|failed)|please check (?:this|this field|your input)|something went wrong|failed|oops)[.!]*$/i;
const EXPLAINS = /\b(?:required|must|should|at least|at most|no more than|no less than|between|minimum|maximum|format|characters?|digits?|letters?|numbers?|e\.g\.|for example|such as|like|enter|fill (?:in|out)|provide|complete|choose|select|use|include|match|valid (?:email|date|phone|number|postcode|iban|card)|missing|empty|too (?:long|short|big|small|large|early|late)|before|after|only)\b/i;

export interface ErrorMessage { marked: boolean; messages: string[]; label: string }

export async function readErrorMessage(field: Locator): Promise<ErrorMessage> {
  return field.first().evaluate((el) => {
    const control = el as HTMLInputElement;
    const visible = (node: Element) => {
      const style = getComputedStyle(node);
      return style.display !== 'none' && style.visibility !== 'hidden' && node.getBoundingClientRect().height > 0;
    };
    const text = (n: Element) => (n.textContent ?? '').replace(/\s+/g, ' ').trim();
    const native = Boolean(control.form && !control.form.noValidate) && typeof control.checkValidity === 'function' && !control.validity.valid;
    const aria = control.getAttribute('aria-invalid') === 'true';
    const referenced = [control.getAttribute('aria-describedby'), control.getAttribute('aria-errormessage')]
      .filter(Boolean).join(' ').split(/\s+/).filter(Boolean)
      .map(id => document.getElementById(id)).filter((n): n is HTMLElement => n !== null && visible(n) && text(n).length > 0);
    let container: Element | null = control.parentElement;
    while (container && container.parentElement
      && container.parentElement.querySelectorAll('input:not([type=radio]), select, textarea').length <= 1) container = container.parentElement;
    const nearby = container
      ? Array.from(container.querySelectorAll('[class*="error"], [id$="-error"], [role="alert"]')).filter(n => visible(n) && text(n).length > 0)
      : [];
    const messages = [...referenced, ...nearby].map(text);
    if (native && control.validationMessage) messages.push(control.validationMessage);
    const label = Array.from(control.labels ?? []).map(text)[0] ?? control.getAttribute('aria-label') ?? control.name ?? '';
    return { marked: aria || native || nearby.length > 0 || referenced.length > 0, messages: Array.from(new Set(messages)), label };
  });
}

/** Pure: does this message say what is wrong and how to fix it? */
export function explains(message: string, label: string): boolean {
  const m = message.trim();
  if (m.length === 0 || GENERIC.test(m)) return false;
  const words = label.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length > 2 && !['the', 'your', 'and'].includes(w));
  if (words.some(w => m.toLowerCase().includes(w))) return true;
  return EXPLAINS.test(m);
}

export async function assertErrorExplains(page: Page, field: Locator): Promise<string> {
  await settlePage(page);
  const read = await readErrorMessage(field);
  const label = read.label || 'the field';
  if (!read.marked) throw new InconclusiveError(`Not evaluated: ${label} is not reported invalid, so there is no message to read.`);
  if (read.messages.length === 0)
    throw new OracleError(`${label} is marked invalid, but no message says what is wrong or how to put it right.`);
  if (read.messages.some(m => explains(m, label))) return `${label}'s message says what to change: "${read.messages.find(m => explains(m, label))!.slice(0, 80)}".`;
  throw new OracleError(`${label}'s error says only "${read.messages[0]!.slice(0, 80)}", which tells the user it is wrong but not what is wrong or how to put it right.`);
}
