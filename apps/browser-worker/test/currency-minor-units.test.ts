import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { assertCurrencyMinorUnits, decimalsShown, findMinorUnitMismatches } from '../src/execution/currency-oracle.js';

const sample = (text: string) => ({ where: 'p', text, whole: true });
const judged = (text: string) => findMinorUnitMismatches([sample(text)]).map(m => m.shown);

describe('the decimals each currency has (LOC-010)', () => {
  it('reads the digits after the last separator in either convention', () => {
    expect(decimalsShown('1,234.5')).toBe(1);
    expect(decimalsShown('1.234,50')).toBe(2);
    expect(decimalsShown('1200')).toBe(0);
  });

  it('reports a yen or won amount with decimals, a dinar with two, and a dollar with one', () => {
    expect(judged('Total JPY 1,200.00')).toEqual(['JPY 1,200.00']);
    expect(judged('₩15,000.5 due')).toEqual(['₩15,000.5']);
    expect(judged('Balance: KWD 12.50')).toEqual(['KWD 12.50']);
    expect(judged('12,5 € fee')).toEqual(['12,5 €']);
    expect(judged('Price $12.5')).toEqual(['$12.5']);
  });

  it('passes amounts shown correctly, rounded for display, or as three-decimal unit prices', () => {
    for (const fine of ['JPY 1,200', 'KWD 12.500', 'BHD 0.750', '$12.50', '£1,234.56', '€ 9,99', 'Unleaded $3.459',
                        '¥12.50', 'USD 1,200', 'Fee $12', 'KWD 12', '12.50 GBP', 'Ref 2024.5 filed']) {
      expect(judged(fine), fine).toEqual([]);
    }
  });

  it('does not read an exchange rate as an amount', () => {
    for (const rate of ['USD/JPY 151.23', 'Rate: JPY 151.23', '1 USD = 151.23 JPY', 'JPY 151.23 per USD', 'GBP 1 buys JPY 190.42', 'EUR 0.9234']) {
      expect(judged(rate), rate).toEqual([]);
    }
  });
});

describe('on a rendered page', () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch(); });
  afterAll(async () => { await browser.close(); });

  it('fails a statement that prints yen with decimals and passes its corrected twin', async () => {
    const page = await browser.newPage();
    await page.setContent('<main><h1>Statement</h1><table><tr><td>Hotel</td><td>JPY 18,400.00</td></tr><tr><td>Fee</td><td>KWD 4.25</td></tr></table></main>');
    await expect(assertCurrencyMinorUnits(page, 50)).rejects.toThrow(/"JPY 18,400.00" in .* shows 2 decimals; JPY has none.*"KWD 4.25" .* KWD has 3/);
    await page.setContent('<main><h1>Statement</h1><table><tr><td>Hotel</td><td>JPY 18,400</td></tr><tr><td>Fee</td><td>KWD 4.250</td></tr></table></main>');
    await expect(assertCurrencyMinorUnits(page, 50)).resolves.toMatch(/Every amount/);
    await page.close();
  });

  it('does not report an amount shown only while the page loads', async () => {
    const page = await browser.newPage();
    await page.setContent('<main><p id="t">USD 12.5</p><script>setTimeout(() => { document.getElementById("t").textContent = "USD 12.50"; }, 250);</script></main>');
    await expect(assertCurrencyMinorUnits(page, 600)).resolves.toMatch(/gone a second later/);
    await page.close();
  });
});
