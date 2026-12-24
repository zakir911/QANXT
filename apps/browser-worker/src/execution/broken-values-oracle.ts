import type { Page } from 'playwright';
import { OracleError } from './form-oracles.js';

/**
 * Does the page print a value its own code failed to produce?
 *
 * £NaN after arithmetic on a figure that arrived as text or not at all, "undefined" for a
 * field read under a name the response does not use, [object Object] for a whole record
 * dropped into a cell, Invalid Date for a date parsed from a format the code did not
 * expect, {{ total }} for a template that never ran. None of these is a wrong figure that
 * a calculation check could catch — it is not a figure — and no field check reaches a
 * screen that merely displays. The demo bank prints exactly this on its account screen
 * once its balance has been through an unvalidated write.
 *
 * The rules are narrow on purpose, because a false bug costs more than a missed one:
 *
 * - English uses "undefined" and "infinity" as words, so those count only as the whole
 *   text of an element, or beside a currency sign or a percent sign — never inside prose.
 * - "null" counts only beside a currency sign: a cell reading just "null" can be an
 *   honest label on a developer-facing screen. The one exception is the screen a submission
 *   lands on when it left optional fields empty: there a cell reading just "null" is the empty
 *   field stored as the word, and the step says so by passing `emptyFields`.
 * - Code, preformatted text and anything a user types into are not read, because an
 *   application documenting its own template syntax is not broken.
 * - What is read must still be there a second later, so a value shown for one frame while
 *   the page loads is not reported as what the user sees.
 */

export interface TextSample {
  /** A short description of the element that shows the text. */
  where: string;
  /** The text of one text node (or a read-only control's value), whitespace collapsed. */
  text: string;
  /** True when this is the element's entire visible text, not a fragment of it. */
  whole: boolean;
}

export interface BrokenValue {
  where: string;
  shown: string;
  kind: string;
}

const CURRENCY = String.raw`(?:[£$€¥₹]|\b(?:USD|GBP|EUR|INR|AED|JPY)\b)`;

/**
 * NEG-014: a binary floating-point remainder printed as a figure. 0.1 + 0.2 is
 * 0.30000000000000004 in every language that adds in doubles, and 0.7 + 0.1 is
 * 0.7999999999999999. Twelve to seventeen decimals (a double prints no more) with a run of eight
 * zeros or nines in them is that remainder; pi to fifteen places, a long reference, a figure with
 * more digits than a double holds, or an ordinary amount is not.
 */
const FLOAT_TAIL = /(?<![\d.,])-?\d{1,15}\.(?=\d{12,17}(?!\d))\d*?(?:0{8,}[1-9]\d{0,3}|9{8,}\d{0,4})(?![\d])/;

const RULES: Array<{ kind: string; pattern: RegExp }> = [
  { kind: 'an object printed instead of one of its fields', pattern: /\[object (?:Object|Promise|Array)\]/ },
  { kind: 'a date that could not be read', pattern: /\bInvalid Date\b/ },
  { kind: 'a template placeholder that was never filled', pattern: /\{\{\s*[A-Za-z_$][\w.$]*\s*\}\}|\$\{[A-Za-z_$][\w.$]*\}/ },
  { kind: 'an amount that is not a number', pattern: new RegExp(`${CURRENCY}\\s?-?(?:NaN|undefined|null|-?Infinity)\\b`) },
  { kind: 'an amount that is not a number', pattern: /\b(?:NaN|undefined|null)\s?(?:[£$€¥₹]|\b(?:USD|GBP|EUR|INR)\b)/ },
  { kind: 'a percentage that is not a number', pattern: /(?:\bNaN|\bundefined|-?\bInfinity)\s?%/ },
  { kind: 'NaN, a calculation that had nothing to calculate with', pattern: /(?:^|[\s(:=])-?NaN(?=$|[\s),.;:])/ },
  { kind: 'a floating-point remainder printed as a figure (0.1 + 0.2 shown as 0.30000000000000004)',
    pattern: FLOAT_TAIL },
  // UIV-013: filler and notes a person left in. Lorem ipsum in any case; TODO and FIXME only in
  // capitals and only as a note (followed by a colon or dash, or the whole text), because "Todo
  // list" and "my todos" are an application's own words.
  { kind: 'filler text left in (lorem ipsum)', pattern: /\blorem\s+ipsum\b|\bdolor\s+sit\s+amet\b/i },
  { kind: 'a developer\'s note left on the screen', pattern: /\b(?:TODO|FIXME)\b\s*[:\-–—(]|^(?:TODO|FIXME)\.?$/ }
];

const WHOLE = /^-?(?:NaN|undefined|Infinity)$/;



/** The floating-point remainder in a text, or null. */
export function floatTail(text: string): string | null {
  return FLOAT_TAIL.exec(String(text ?? ''))?.[0] ?? null;
}

/**
 * A message key shown where its text was meant: `checkout.error.card_declined` or
 * `ERROR_CARD_DECLINED_TITLE`. Only ever the whole text of an element, and only with three or
 * more parts, because two-part forms are ordinary (`IN_PROGRESS`, `v1.2`) and a dotted name
 * that ends like a host or a file (`docs.example.com`, `report.final.pdf`) is one.
 */
const DOTTED_KEY = /^[a-z][a-zA-Z0-9_]*(?:\.[a-zA-Z0-9_]+){2,}$/;
const CAPS_KEY = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+){2,}$/;
const NOT_A_KEY_ENDING = new Set([
  'com', 'org', 'net', 'io', 'in', 'uk', 'us', 'de', 'fr', 'eu', 'gov', 'edu', 'co', 'info', 'biz', 'app', 'dev', 'ai',
  'pdf', 'csv', 'xlsx', 'xls', 'doc', 'docx', 'txt', 'json', 'xml', 'zip', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'js',
  'css', 'html', 'htm', 'md', 'log', 'gz', 'tar', 'mp4', 'mp3'
]);
const MISSING_TRANSLATION = /\btranslation missing:\s*\S+|\[missing "[^"]+" translation\]|\bMISSING_TRANSLATION\b|\?\?\?[A-Za-z_.]+\?\?\?/;

/** Pure: does a whole element's text read as a message key rather than a message? */
export function looksLikeMessageKey(text: string): boolean {
  if (CAPS_KEY.test(text)) return true;
  if (!DOTTED_KEY.test(text)) return false;
  const parts = text.split('.');
  // A version (`v1.2.3`) is a letter and numbers; a key names things after its first part.
  if (!parts.slice(1).some(part => /[A-Za-z]/.test(part))) return false;
  return !NOT_A_KEY_ENDING.has(parts[parts.length - 1]!.toLowerCase());
}

/** Pure: which samples show a broken value. Exported so the rules are testable without a browser. */
export interface BrokenValueOptions {
  /** The page follows a submission that left optional fields empty, so an element reading
   *  only "null" is one of them stored as the word. */
  emptyFields?: boolean;
}

export function findBrokenValues(samples: TextSample[], options: BrokenValueOptions = {}): BrokenValue[] {
  const found: BrokenValue[] = [];
  const seen = new Set<string>();
  for (const sample of samples) {
    const text = sample.text.trim();
    if (!text) continue;
    let kind: string | undefined;
    let shown: string | undefined;
    if (sample.whole && WHOLE.test(text)) {
      kind = /undefined/.test(text) ? 'a value that was never set' : 'a calculation that had nothing to calculate with';
      shown = text;
    } else if (options.emptyFields && sample.whole && /^null$/i.test(text)) {
      kind = 'a field left empty, stored and shown as the word null';
      shown = text;
    } else if (sample.whole && looksLikeMessageKey(text)) {
      kind = 'a message key shown instead of the text it stands for';
      shown = text;
    } else if (MISSING_TRANSLATION.test(text)) {
      const match = MISSING_TRANSLATION.exec(text)!;
      kind = 'a translation that is missing';
      shown = snippet(text, match.index, match[0].length);
    } else {
      for (const rule of RULES) {
        const match = rule.pattern.exec(text);
        if (match) { kind = rule.kind; shown = snippet(text, match.index, match[0].length); break; }
      }
    }
    if (!kind || !shown) continue;
    const key = `${sample.where}|${shown}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({ where: sample.where, shown, kind });
  }
  return found;
}

function snippet(text: string, at: number, length: number): string {
  const start = Math.max(0, at - 30);
  const end = Math.min(text.length, at + length + 30);
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

export async function readSamples(page: Page): Promise<TextSample[]> {
  return page.evaluate(() => {
    const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'CODE', 'PRE', 'KBD', 'SAMP', 'TEXTAREA', 'SVG']);
    const visible = (el: Element): boolean => {
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return false;
      return el.getClientRects().length > 0;
    };
    const describe = (el: Element): string => {
      const tag = el.tagName.toLowerCase();
      const id = el.id ? `#${el.id}` : '';
      const testId = el.getAttribute('data-testid');
      // A definition or a cell is labelled by its neighbour, not by anything inside it.
      const sibling = el.closest('dd,td')?.previousElementSibling;
      const label = sibling && /^(DT|TH)$/.test(sibling.tagName)
        ? sibling
        : el.closest('tr,li,section,article,div')?.querySelector('th,dt,label,h1,h2,h3,h4');
      const near = label && label !== el && label.textContent ? ` near "${label.textContent.trim().replace(/\s+/g, ' ').slice(0, 40)}"` : '';
      return `${tag}${id}${testId ? `[data-testid=${testId}]` : ''}${near}`;
    };
    const samples: Array<{ where: string; text: string; whole: boolean }> = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent) continue;
      let excluded = false;
      for (let el: Element | null = parent; el; el = el.parentElement) {
        if (skip.has(el.tagName.toUpperCase()) || (el as HTMLElement).isContentEditable) { excluded = true; break; }
      }
      if (excluded || !visible(parent)) continue;
      const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const whole = (parent.textContent ?? '').replace(/\s+/g, ' ').trim() === text;
      samples.push({ where: describe(parent), text, whole });
    }
    // A read-only control is a display, not an input: a total shown in a disabled box is
    // what the user reads. Anything a user can type into is theirs, and is not read.
    for (const el of Array.from(document.querySelectorAll('input[readonly],input[disabled],output'))) {
      if (!visible(el)) continue;
      const value = el instanceof HTMLInputElement ? el.value : (el.textContent ?? '');
      const text = value.replace(/\s+/g, ' ').trim();
      if (text) samples.push({ where: describe(el), text, whole: true });
    }
    return samples;
  });
}

export async function assertNoBrokenValues(page: Page, settleMs = 1000, value?: string): Promise<void> {
  let options: BrokenValueOptions = {};
  try { options = value ? JSON.parse(value) as BrokenValueOptions : {}; } catch { options = {}; }
  const first = findBrokenValues(await readSamples(page), options);
  if (first.length === 0) return;
  await page.waitForTimeout(settleMs);
  const again = new Set(findBrokenValues(await readSamples(page), options).map(b => `${b.where}|${b.shown}`));
  const held = first.filter(b => again.has(`${b.where}|${b.shown}`));
  if (held.length === 0) return;

  const described = held.slice(0, 5).map(b => `"${b.shown}" in ${b.where} (${b.kind})`).join('; ');
  const more = held.length > 5 ? `, and ${held.length - 5} more` : '';
  throw new OracleError(
    `The page prints ${held.length === 1 ? 'a value' : `${held.length} values`} its code failed to produce: `
    + `${described}${more}. Each was read off the rendered page twice, a second apart, so it is what `
    + 'the user sees rather than a frame shown while loading. The usual causes are arithmetic on a value '
    + 'that arrived as text or not at all, a field read under a name the response does not use, and an '
    + 'object rendered where one of its properties was meant.'
  );
}
