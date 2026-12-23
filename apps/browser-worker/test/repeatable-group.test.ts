import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertRepeatableGroup, nextName, skeletonOf } from '../src/execution/repeatable-group-oracle.js';

/**
 * NEG-023 against an order form whose "Add item" control stops at three items, one copy per mode:
 *
 *   good       the server refuses a fourth item and takes none                     pass
 *   trust      the server takes a fourth item                                       fail
 *   crashmax   the server fails on three items                                      fail
 *   crashzero  the server fails on none                                             fail
 *   nolimit    the control never stops offering items                               pass, limit not asked
 *   letters    item names carry no counter (itemA, itemB)                           pass, limit not asked
 *   picky      the server refuses every submission                                  not evaluated
 *   dead       the control adds nothing                                             not evaluated
 *   silent     at the limit the control stays enabled and adds nothing; a fourth taken  fail
 *   crashover  the server fails on a fourth item                                   fail
 *   sku        a description must start as the first item's does                  pass (new items copy it)
 */
const MAX = 3;
const page = (mode: string) => {
  const name = (i: number, f: string) => (mode === 'letters' ? `${f}${'ABCDEFGH'[i]}` : `items[${i}][${f}]`);
  const limit = mode === 'nolimit' ? 99 : MAX;
  return `<!doctype html><form method="post" action="/m/${mode}">
  <input name="customer" value="acme">
  <div id="items"><div><input name="${name(0, 'desc')}"><input type="number" name="${name(0, 'qty')}"></div></div>
  <button type="button" id="add">Add item</button><button type="submit">Place order</button></form>
  <script>
    const names = ${JSON.stringify(Array.from({ length: 10 }, (_, i) => [name(i, 'desc'), name(i, 'qty')]))};
    let n = 1;
    document.getElementById('add').onclick = () => {
      if (${mode === 'dead'}) return;
      if (n >= ${limit}) return;
      const d = document.createElement('div');
      d.innerHTML = '<input name="' + names[n][0] + '"><input type="number" name="' + names[n][1] + '">';
      document.getElementById('items').appendChild(d); n++;
      if (n >= ${limit} && ${mode !== 'silent'}) document.getElementById('add').disabled = true;
    };
  </script>`;
};

describe('a repeatable group is tried with none, the most allowed, and one more', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  const logger = new Logger('error', {}, () => {});
  const ask = async (mode: string, cap = 6) => {
    await pg.goto(`${base}/m/${mode}`);
    await pg.fill('[name="items[0][desc]"], [name="descA"]', 'Widget');
    await pg.fill('[name="items[0][qty]"], [name="qtyA"]', '2');
    return assertRepeatableGroup(pg, JSON.stringify({
      form: { strategy: 'css', value: 'form' }, add: { strategy: 'css', value: '#add' }, addLabel: 'Add item', cap
    }));
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const mode = (req.url ?? '/').split('/')[2] ?? 'good';
      if (req.method !== 'POST') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(page(mode)); }
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        const fields = [...new URLSearchParams(body).keys()];
        const items = new Set(fields.filter(f => /desc/.test(f))).size;
        const send = (status: number, text: string) => { res.writeHead(status, { 'content-type': 'text/html' }); res.end(text); };
        if (mode === 'picky') return send(422, 'Not today');
        if (mode === 'sku' && [...new URLSearchParams(body)].some(([k, v]) => /desc/.test(k) && v !== '' && !v.startsWith('W'))) return send(422, 'Unknown product');
        if (mode === 'crashover' && items > MAX) return send(500, 'IndexError: list index out of range');
        if (mode === 'crashmax' && items === MAX) return send(500, 'TypeError at OrderService.save');
        if (mode === 'crashzero' && items === 0) return send(500, 'Cannot read properties of undefined');
        if (items > MAX && mode !== 'trust' && mode !== 'nolimit' && mode !== 'silent') return send(422, 'An order holds at most three items');
        return send(200, 'Order placed');
      });
    }).listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, logger);
  }, 60_000);
  beforeEach(async () => {
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('a server that holds the form\'s limit passes', async () => {
    await expect(ask('good')).resolves.toBeUndefined();
  }, 60_000);

  test('a server that takes one item more than the form offers fails, naming the item sent', async () => {
    const error = await ask('trust').catch(e => e);
    expect(error).toBeInstanceOf(OracleError);
    expect(error.message).toContain('accepted one more');
    expect(error.message).toContain('items[3][desc]');
  }, 60_000);

  test('a server error at the most the form allows, or with no items, fails', async () => {
    const atMax = await ask('crashmax').catch(e => e);
    expect(atMax).toBeInstanceOf(OracleError);
    expect(atMax.message).toContain('as many as the form offers');
    const none = await ask('crashzero').catch(e => e);
    expect(none).toBeInstanceOf(OracleError);
    expect(none.message).toContain('no items at all');
  }, 60_000);

  test('a control that stays enabled at the limit and adds nothing still declares it', async () => {
    const error = await ask('silent').catch(e => e);
    expect(error).toBeInstanceOf(OracleError);
    expect(error.message).toContain('accepted one more');
  }, 60_000);

  test('a server error on one item more fails', async () => {
    const error = await ask('crashover').catch(e => e);
    expect(error).toBeInstanceOf(OracleError);
    expect(error.message).toContain('made the server fail');
  }, 60_000);

  test('new items are filled like the first, so a field with a format is not refused for this check\'s own value', async () => {
    await expect(ask('sku')).resolves.toBeUndefined();
  }, 60_000);

  test('a form that never stops offering items, or names them without a counter, passes without asking for one more', async () => {
    await expect(ask('nolimit', 5)).resolves.toBeUndefined();
    await expect(ask('letters')).resolves.toBeUndefined();
  }, 60_000);

  test('a server that refuses everything, or a control that adds nothing, is not evaluated', async () => {
    expect(await ask('picky').catch(e => e)).toBeInstanceOf(InconclusiveError);
    const dead = await ask('dead').catch(e => e);
    expect(dead).toBeInstanceOf(InconclusiveError);
    expect(dead.message).toContain('added no field');
  }, 60_000);
});

describe('the next item\'s names', () => {
  test('one counter differing by one is counted on', () => {
    expect(nextName('items[2][qty]', ['items[0][qty]', 'items[1][qty]', 'items[2][qty]'])).toBe('items[3][qty]');
    expect(nextName('line_3_price', ['line_2_price'])).toBe('line_4_price');
    expect(nextName('form-1-row-2', ['form-1-row-1'])).toBe('form-1-row-3');
  });
  test('names that differ in more than one place, by more than one, or not at all give nothing', () => {
    expect(nextName('a1b2', ['a0b1'])).toBeNull();
    expect(nextName('item5', ['item3'])).toBeNull();
    expect(nextName('itemB', ['itemA'])).toBeNull();
    expect(skeletonOf('items[12][qty]')).toBe('items[#][qty]');
  });
});
