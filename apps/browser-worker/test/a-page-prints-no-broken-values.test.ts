import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { assertNoBrokenValues, findBrokenValues } from '../src/execution/broken-values-oracle.js';
import { OracleError } from '../src/execution/form-oracles.js';
import { runAction, type ActionContext } from '../src/execution/action-runner.js';
import type { BrowserAction } from '@qa-nxt/shared-types';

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
    ['Balance NaN', 'NaN'],
    ['Total £0.30000000000000004', 'floating-point'],
    ['Due 0.7999999999999999', 'floating-point'],
    ['-1.1000000000000001 kg', 'floating-point'],
    ['Lorem ipsum dolor sit amet, consectetur', 'lorem ipsum'],
    ['About us: lorem IPSUM', 'lorem ipsum'],
    ['Quisque dolor sit amet', 'lorem ipsum'],
    ['TODO: write the refund policy', "developer's note"],
    ['Shipping FIXME - real rates', "developer's note"],
    ['TODO', "developer's note"],
    ['FIXME.', "developer's note"],
    ['Price TODO (ask finance)', "developer's note"]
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
    'NaNa Holdings Ltd',
    // NEG-014's paired acceptances: long decimals that are not a remainder.
    'pi is 3.141592653589793',
    'Rate 0.123456789012',
    'Ref 1000000000.5',
    'Batch 2026.000000001',
    'Total £0.30',
    'Order 12.000000000000004567',
    'Rate 0.123456700012',
    'Account 12345678901234567.000000000001',
    // UIV-013's paired acceptances: an application's own words.
    'Todo list',
    'My todos: 3 open',
    'Add a TODO item',
    'TODO list',
    'Lorem Ltd, Ipsum Road',
    'Fixme Plumbing Services',
    'Todo: pick up dry cleaning'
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

  test('after a submission that left fields empty, a cell reading only null is the empty field stored as the word', () => {
    // FUN-020. Still only the whole text: "null and void" in prose is English.
    const found = findBrokenValues([whole('null')], { emptyFields: true });
    expect(found).toHaveLength(1);
    expect(found[0].kind).toBe('a field left empty, stored and shown as the word null');
    expect(findBrokenValues([part('null')], { emptyFields: true })).toEqual([]);
    expect(findBrokenValues([whole('Nullable')], { emptyFields: true })).toEqual([]);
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

  test('an about page left with filler text and a note fails, naming each (UIV-013)', async () => {
    await show('<main><h1>About us</h1><p data-testid="story">Lorem ipsum dolor sit amet, consectetur adipiscing elit.</p>'
      + '<section><h2>Returns</h2><p>TODO: confirm the 30-day window with legal</p></section><ul class="todo"><li>Todo list</li></ul></main>');
    const failure = await assertNoBrokenValues(page, 50).catch(e => e);
    expect(failure).toBeInstanceOf(OracleError);
    expect(failure.message).toMatch(/filler text left in \(lorem ipsum\)/);
    expect(failure.message).toMatch(/developer's note left on the screen/);
    expect(failure.message).not.toMatch(/Todo list/);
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

  test('a saved record showing its empty optional field as null fails when the step says fields were left empty', async () => {
    const saved = '<h1>Saved</h1><dl><dt>Name</dt><dd>Ada</dd><dt>Nickname</dt><dd>null</dd><dt>Notes</dt><dd>undefined</dd></dl>';
    await show(saved);
    const failure = await assertNoBrokenValues(page, 50, '{"emptyFields":true}').catch(e => e);
    expect(failure).toBeInstanceOf(OracleError);
    expect(failure.message).toContain('2 values');
    expect(failure.message).toContain('stored and shown as the word null');
    // Without the step saying so, the null is read as a label and only the undefined fails.
    const plain = await assertNoBrokenValues(page, 50).catch(e => e);
    expect(plain.message).toContain('a value its code');
  });

  test('the step\'s value reaches the check through the action runner', async () => {
    await show('<h1>Saved</h1><dl><dt>Nickname</dt><dd>null</dd></dl>');
    const context: ActionContext = {
      defaultTimeoutMs: 3000, allowScriptExecution: false, allowedHosts: ['127.0.0.1'],
      allowPrivateNetworks: true, baseUrl: 'http://127.0.0.1', resolveValue: raw => raw, resolveTemplate: raw => raw
    };
    const step = (value?: string) => runAction(page, { action: 'assertNoBrokenValues', description: 'Confirm', value } as BrowserAction, context);
    await expect(step('{"emptyFields":true}')).rejects.toThrow('stored and shown as the word null');
    await expect(step()).resolves.not.toThrow();
  }, 20_000);

  test('the corrected twin, showing the empty field as empty, passes', async () => {
    await show('<h1>Saved</h1><dl><dt>Name</dt><dd>Ada</dd><dt>Nickname</dt><dd></dd><dt>Notes</dt><dd>—</dd></dl>');
    await expect(assertNoBrokenValues(page, 50, '{"emptyFields":true}')).resolves.toBeUndefined();
  });

  test('a value that is still there a moment later is reported', async () => {
    await show(`<dd id="b">£NaN</dd><dd id="c">£1.00</dd><script>setTimeout(() => { document.getElementById('c').textContent = '£2.00'; }, 150);</script>`);
    await expect(assertNoBrokenValues(page, 600)).rejects.toBeInstanceOf(OracleError);
  });
});
