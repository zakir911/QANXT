import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import { chromium, type Browser } from 'playwright';
import { assertSavedValuesReadBack, encodingBreak, InconclusiveError, OracleError } from '../src/execution/form-oracles.js';

/**
 * DAT-002: the value saved with accents, other scripts and an emoji is read back from the record
 * page. The server shows it as sent, in the wrong encoding (UTF-8 bytes read as Latin-1), with
 * question marks for what it could not store, decomposed, or not at all.
 */
const sent = 'QANXT-1a2b3c4d Zoë Ñandú 李雷 Ωμέγα 👋🏽 مرحبا';
const other = 'QANXT-99887766';
const shown: Record<string, string> = {
  intact: sent,
  latin1: Buffer.from(sent, 'utf8').toString('latin1'),
  questions: sent.replace(/[^\x00-\x7f]/gu, '?'),
  decomposed: sent.normalize('NFD'),
  confirmation: 'Thank you, your reference is R-1'
};
let server: Server; let base = ''; let browser: Browser;
beforeAll(async () => {
  server = createServer((req, res) => {
    const kind = (req.url ?? '').slice('/record/'.length);
    const body = kind === 'confirmation' ? shown.confirmation : `<dl><dt>Name</dt><dd>${shown[kind]}</dd><dt>Notes</dt><dd>${other}</dd></dl>`;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><meta charset="utf-8"><body>${body}</body>`);
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.launch();
}, 60_000);
afterAll(async () => { await browser?.close(); server?.close(); });

const values = JSON.stringify({ values: [{ label: 'Name', value: sent }, { label: 'Notes', value: other }] });
async function readBack(kind: string) {
  const page = await browser.newPage();
  await page.goto(`${base}/record/${kind}`);
  const obs = { urlBeforeLastAction: () => `${base}/form` } as never;
  try { await assertSavedValuesReadBack(page, values, obs); return null; } catch (e) { return e as Error; } finally { await page.close(); }
}

describe('text in other scripts comes back unchanged', () => {
  test('shown as sent passes, and so does the same text decomposed', async () => {
    expect(await readBack('intact')).toBeNull();
    expect(await readBack('decomposed')).toBeNull();
  }, 30_000);

  test.each(['latin1', 'questions'])('shown %s is an encoding fault naming where it changed', async kind => {
    const e = await readBack(kind);
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toMatch(/intact up to "ë" and different from there/);
    expect(e!.message).toMatch(/wrong character encoding/);
  }, 30_000);

  test('a confirmation page showing nothing submitted reaches no verdict', async () => {
    expect(await readBack('confirmation')).toBeInstanceOf(InconclusiveError);
  }, 30_000);

  test('the break is found only after an ASCII start long enough to be the value', () => {
    expect(encodingBreak('qanxt-1a2b zoã«', 'qanxt-1a2b zoë')).toBe('ë');
    expect(encodingBreak('zo?', 'zoë')).toBeNull();
    expect(encodingBreak('something else', 'qanxt-1a2b zoë')).toBeNull();
    expect(encodingBreak('qanxt-1a2b', 'qanxt-1a2b')).toBeNull();
  });
});
