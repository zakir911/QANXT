import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { assertNoBrokenValues, findBrokenValues } from '../src/execution/broken-values-oracle.js';
import { OracleError } from '../src/execution/form-oracles.js';

const part = (text: string, where = 'dd') => ({ where, text, whole: false });
const whole = (text: string, where = 'td') => ({ where, text, whole: true });

describe('which printed values are broken', () => {
  test.each([
    ['£NaN', 'an amount'],
    ['Balance: £ -NaN', 'an amount'],
    ['GBP undefined', 'an amount'],
    ['$null', 'an amount'],
    ['NaN €', 'an amount'],
    ['Rate NaN%', 'a percentage'],
    ['Owner: [object Object]', 'an object'],
    ['Opened Invalid Date', 'a date'],
    ['Hello {{ customer.name }}', 'a template'],
    ['Total ${total}', 'a template'],
    ['Balance NaN', 'NaN']
  ])('%s is broken', (text, kind) => {
    const found = findBrokenValues([part(text)]);
    expect(found).toHaveLength(1);
    expect(found[0]!.kind).toContain(kind);
  });

  test.each(['NaN', 'undefined', 'Infinity', '-Infinity'])('an element reading only %s is broken', text => {
    expect(findBrokenValues([whole(text)])).toHaveLength(1);
  });

  // The paired acceptances: English and honest labels that look like the defect.
  test.each([
    'The result is undefined when no rate applies.',
    'Coverage to infinity and beyond',
    'Your nan visited the branch',
    'Banana',
    'Result: null',
    '£12.40',
    '12.5%',
    'Use {name} in the greeting',
    'NaNa Holdings Ltd'
  ])('%s is not broken', text => {
    expect(findBrokenValues([part(text)])).toEqual([]);
  });

  test('undefined counts as the whole text of an element and not as a fragment of one', () => {
    expect(findBrokenValues([part('undefined')])).toEqual([]);
    expect(findBrokenValues([whole('undefined')])).toHaveLength(1);
  });

  test('a cell reading only null is an honest label, not a broken value', () => {
    expect(findBrokenValues([whole('null')])).toEqual([]);
  });

  test('the same value in the same place is reported once', () => {
    expect(findBrokenValues([part('£NaN'), part('£NaN'), part('£NaN', 'span')])).toHaveLength(2);
  });
});

describe('reading a rendered page', () => {
  let pool: BrowserPool;
  let context: BrowserContext;
  let page: Page;
  const logger = new Logger('error', {}, () => {});

  beforeAll(async () => { pool = new BrowserPool(true, logger); }, 60_000);
  beforeEach(async () => {
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 });
    page = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
  });

  const show = (body: string) => page.setContent(`<!doctype html><meta charset="utf-8"><body>${body}</body>`);

  test('a balance printed as £NaN fails, naming where it is', async () => {
    await show('<dl><dt>Cleared balance</dt><dd data-testid="cleared">£NaN</dd></dl>');
    const failure = await assertNoBrokenValues(page, 50).catch(e => e);
    expect(failure).toBeInstanceOf(OracleError);
    expect(failure.message).toContain('"£NaN"');
    expect(failure.message).toContain('data-testid=cleared');
    expect(failure.message).toContain('near "Cleared balance"');
  });

  test('a sign and a value in separate elements still fail, on the value', async () => {
    await show('<p>Available <span>£</span><span class="v">NaN</span></p>');
    await expect(assertNoBrokenValues(page, 50)).rejects.toBeInstanceOf(OracleError);
  });

  test('the same screen with a real balance passes', async () => {
    await show('<dl><dt>Cleared balance</dt><dd>£2,450.00</dd></dl><p>Interest is undefined for closed accounts.</p>');
    await expect(assertNoBrokenValues(page, 50)).resolves.toBeUndefined();
  });

  test('code, hidden elements and anything a user types into are not read', async () => {
    await show(`<pre>{{ total }}</pre><code>£NaN</code><div style="display:none">£NaN</div>
      <span style="visibility:hidden">[object Object]</span><textarea>£NaN</textarea><input value="£NaN">`);
    await expect(assertNoBrokenValues(page, 50)).resolves.toBeUndefined();
  });

  test('a read-only box showing a broken total is read, because it is a display', async () => {
    await show('<label>Total <input readonly value="£NaN"></label>');
    await expect(assertNoBrokenValues(page, 50)).rejects.toBeInstanceOf(OracleError);
  });

  test('a value shown for a moment while the page loads is not reported', async () => {
    await show(`<dd id="b">£NaN</dd><script>setTimeout(() => { document.getElementById('b').textContent = '£10.00'; }, 150);</script>`);
    await expect(assertNoBrokenValues(page, 600)).resolves.toBeUndefined();
  });

  test('a value that is still there a moment later is reported', async () => {
    await show(`<dd id="b">£NaN</dd><dd id="c">£1.00</dd><script>setTimeout(() => { document.getElementById('c').textContent = '£2.00'; }, 150);</script>`);
    await expect(assertNoBrokenValues(page, 600)).rejects.toBeInstanceOf(OracleError);
  });
});
