import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { chromium, type Browser } from 'playwright';
import { assertEditTouchesOnlyItsField, changedOthers } from '../src/execution/edit-isolation-oracle.js';

type Mode = 'sound' | 'clears-address' | 'refuses' | 'drops-save' | 'another-test' | 'flicker';

function server(mode: Mode) {
  const record: Record<string, string> = { name: 'Ada Okafor', phone: '0207 946 0000', address: '1 High St', city: 'Leeds' };
  let saves = 0;
  let readsAfterSave = 0;
  const form = (error = '') => `<!doctype html><title>Edit</title><main><h1>Edit customer</h1>${error}<form method="post" action="/customers/7/edit">
    ${Object.entries(record).map(([k, v]) => `<label>${k} <input name="${k}" value="${v.replace(/"/g, '&quot;')}"></label>`).join('')}
    <input type="hidden" name="csrf" value="t${saves}"><button>Save</button></form></main>`;
  const s = http.createServer((req, res) => {
    if (req.method === 'POST') {
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        const sent = Object.fromEntries(new URLSearchParams(body));
        saves++;
        if (mode === 'refuses') { res.writeHead(422, { 'content-type': 'text/html' }); res.end(form('<p role="alert">Phone numbers cannot be changed online.</p>')); return; }
        if (mode !== 'drops-save') for (const k of Object.keys(record)) if (k in sent) record[k] = sent[k]!;
        if (mode === 'clears-address' && saves === 1) record.address = '';
        if (mode === 'another-test' && saves === 1) record.city = 'qanxt 42';
        res.writeHead(303, { location: '/customers/7' }); res.end();
      });
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    if (mode === 'flicker' && saves === 1 && req.url?.endsWith('/edit') && readsAfterSave++ === 0) {
      const held = record.address; record.address = ''; const page = form(); record.address = held; res.end(page); return;
    }
    res.end(req.url === '/customers/7' ? `<main><h1>${record.name}</h1><a href="/customers/7/edit">Edit</a></main>` : form());
  });
  return { s, record };
}

describe('saving one field of an edit form (FUN-031)', () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch(); });
  afterAll(async () => { await browser.close(); });

  async function run(mode: Mode) {
    const { s, record } = server(mode);
    await new Promise<void>(r => s.listen(0, '127.0.0.1', () => r()));
    const url = `http://127.0.0.1:${(s.address() as { port: number }).port}/customers/7/edit`;
    const page = await browser.newPage();
    try {
      await page.goto(url);
      const outcome = await assertEditTouchesOnlyItsField(page, page.locator('[name=phone]'), async () => { await page.goto(url); }, 5000, 50)
        .then(v => ({ ok: v }), (e: Error) => ({ error: e }));
      return { outcome, record };
    } finally { await page.close(); s.close(); }
  }

  it('passes a form whose save changes only the field edited, and puts the old value back', async () => {
    const { outcome, record } = await run('sound');
    expect(outcome).toMatchObject({ ok: expect.stringMatching(/kept the other 3 field/) });
    expect(record.phone).toBe('0207 946 0000');
  });

  it('fails a form whose save clears a field nobody touched, naming it and both values', async () => {
    const { outcome } = await run('clears-address');
    expect('error' in outcome && outcome.error.name).toBe('OracleError');
    expect('error' in outcome && outcome.error.message).toMatch(/Saving a change to phone alone changed another field: address went from "1 High St" to ""/);
  });

  it('cannot judge a save the application refused', async () => {
    const { outcome } = await run('refuses');
    expect('error' in outcome && outcome.error.name).toBe('InconclusiveError');
    expect('error' in outcome && outcome.error.message).toMatch(/refused the change \(Phone numbers cannot be changed online\.\)/);
  });

  it('cannot judge a save that was not kept', async () => {
    const { outcome } = await run('drops-save');
    expect('error' in outcome && outcome.error.name).toBe('InconclusiveError');
    expect('error' in outcome && outcome.error.message).toMatch(/save was not kept/);
  });

  it('does not blame the application for a value another test wrote', async () => {
    const { outcome } = await run('another-test');
    expect('error' in outcome && outcome.error.name).toBe('InconclusiveError');
    expect('error' in outcome && outcome.error.message).toMatch(/city changed to a value another test writes/);
  });

  it('does not report a field that read differently once and then as it was', async () => {
    const { outcome } = await run('flicker');
    expect(outcome).toMatchObject({ ok: expect.stringMatching(/kept the other 3 field/) });
  });

  it('compares every field but the edited one', () => {
    expect(changedOthers({ a: '1', b: '2', c: '3' }, { a: 'x', b: '2', c: '4' }, 'a')).toEqual([{ name: 'c', from: '3', to: '4' }]);
  });
});
