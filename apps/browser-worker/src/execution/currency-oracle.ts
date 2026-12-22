import type { Page } from 'playwright';
import { OracleError } from './form-oracles.js';
import { readSamples, type TextSample } from './broken-values-oracle.js';

/**
 * Does every amount show the number of decimals its currency has (LOC-010)?
 *
 * ISO 4217 gives each currency its minor unit: the yen and the won have none, the Kuwaiti and
 * Bahraini dinar have three, most others two. `JPY 1,200.00` invents a unit the yen does not
 * have, `KWD 12.50` drops the fils a payment is settled in, and `$12.5` is a number formatted
 * without a currency in mind.
 *
 * Narrow on purpose, because a false bug costs more than a missed one:
 *
 * - The currency must be named by its ISO code or by a symbol that means one currency. `¥` is
 *   the yen and the yuan, which has two decimals, so it is not read.
 * - An amount with no decimals is never judged: rounding for display is a choice.
 * - Three decimals are never judged for a two-decimal currency — a fuel price per litre is
 *   quoted that way — and three digits after a separator may be grouping, not decimals.
 * - Four or more decimals are a rate, never an amount.
 * - Text that reads as an exchange rate (two currencies, a slash, "rate", "per", "=") is skipped.
 * - What is read must still be there a second later.
 */

const ZERO = ['BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'];
const THREE = ['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND'];
const TWO = ['USD', 'EUR', 'GBP', 'INR', 'AED', 'AUD', 'CAD', 'CHF', 'CNY', 'HKD', 'NZD', 'SGD', 'ZAR', 'SEK', 'NOK', 'DKK', 'MXN', 'BRL', 'SAR', 'QAR', 'PLN'];
const SYMBOLS: Record<string, string> = { '£': 'GBP', '€': 'EUR', '$': 'USD', '₹': 'INR', '₩': 'KRW' };

export function minorUnitsOf(code: string): number | null {
  if (ZERO.includes(code)) return 0;
  if (THREE.includes(code)) return 3;
  if (TWO.includes(code)) return 2;
  return null;
}

const CODES = [...ZERO, ...THREE, ...TWO].join('|');
const NUMBER = String.raw`\d[\d,.\u00a0\u202f' ]*\d|\d`;
const PATTERNS = [
  new RegExp(String.raw`\b(${CODES})\s?-?(${NUMBER})`, 'g'),
  new RegExp(String.raw`(?<![\d.,])(${NUMBER})\s?(${CODES})\b`, 'g'),
  new RegExp(String.raw`([£€$₹₩])\s?-?(${NUMBER})`, 'g'),
  new RegExp(String.raw`(?<![\d.,])(${NUMBER})\s?([£€₹₩])`, 'g')
];

/** Digits after the last separator, or 0 when the number has none. */
export function decimalsShown(number: string): number {
  const match = /[.,](\d+)$/.exec(number.trim());
  return match?.[1]?.length ?? 0;
}

export interface MinorUnitMismatch { where: string; shown: string; currency: string; expected: number; decimals: number }

export function findMinorUnitMismatches(samples: TextSample[]): MinorUnitMismatch[] {
  const found: MinorUnitMismatch[] = [];
  for (const sample of samples) {
    const text = sample.text;
    if (/[/=]|\brate\b|\bper\b|\bfx\b/i.test(text)) continue;
    if (new Set([...text.matchAll(new RegExp(String.raw`\b(${CODES})\b`, 'g'))].map(m => m[1])).size > 1) continue;
    for (const [index, pattern] of PATTERNS.entries()) {
      for (const match of text.matchAll(pattern)) {
        const codeFirst = index === 0 || index === 2;
        const label = (codeFirst ? match[1] : match[2]) ?? '';
        const number = (codeFirst ? match[2] : match[1]) ?? '';
        const currency = SYMBOLS[label] ?? label;
        const expected = minorUnitsOf(currency);
        const decimals = decimalsShown(number);
        if (expected === null || decimals === 0 || decimals >= 4 || decimals === expected) continue;
        if (decimals === 3) continue;
        found.push({ where: sample.where, shown: match[0].trim(), currency, expected, decimals });
      }
    }
  }
  const seen = new Set<string>();
  return found.filter(m => { const key = `${m.where}|${m.shown}`; if (seen.has(key)) return false; seen.add(key); return true; });
}

export async function assertCurrencyMinorUnits(page: Page, settleMs = 1000): Promise<string> {
  const first = findMinorUnitMismatches(await readSamples(page));
  if (first.length === 0) return 'Every amount whose currency is named shows the decimals that currency has, or none.';
  await page.waitForTimeout(settleMs);
  const again = new Set(findMinorUnitMismatches(await readSamples(page)).map(m => `${m.where}|${m.shown}`));
  const held = first.filter(m => again.has(`${m.where}|${m.shown}`));
  if (held.length === 0) return 'An amount with the wrong decimals was shown while the page loaded and was gone a second later.';
  const described = held.slice(0, 5).map(m =>
    `"${m.shown}" in ${m.where} shows ${m.decimals} decimal${m.decimals === 1 ? '' : 's'}; ${m.currency} has ${m.expected === 0 ? 'none' : m.expected}`).join('; ');
  const more = held.length > 5 ? `, and ${held.length - 5} more` : '';
  throw new OracleError(
    `${held.length === 1 ? 'An amount is' : `${held.length} amounts are`} shown with the wrong number of decimals for the currency: `
    + `${described}${more}. The minor units are ISO 4217's. Each was read twice, a second apart. Amounts with no decimals, `
    + 'with three for a two-decimal currency, and anything that reads as an exchange rate were not judged.'
  );
}
