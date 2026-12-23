import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import { chromium, type Browser } from 'playwright';
import { assertTimeSurvivesTimeZones, convert, judge, offsetMinutes, timePattern, dayPatterns } from '../src/execution/timezone-oracle.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';

/**
 * FUN-052, DAT-004. The record page renders a saved value in the browser, as many applications
 * do: as typed, as an instant in the viewer's zone (both right), with the winter offset all year,
 * with the offset applied the wrong way, a date parsed as midnight UTC, or not at all.
 * The value was saved from UTC; 2026-03-08 is the day the United States moves its clocks.
 */
const render: Record<string, string> = {
  wall: `document.body.textContent = 'Due: ' + v.replace('T', ' ');`,
  instant: `document.body.textContent = 'Due: ' + new Date(v + 'Z').toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });`,
  winter: `const off = new Date(2026, 0, 15).getTimezoneOffset();
    document.body.textContent = 'Due: ' + new Date(Date.parse(v + 'Z') - off * 60000).toLocaleString('en-US', { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' });`,
  backwards: `const off = new Date(v + 'Z').getTimezoneOffset();
    document.body.textContent = 'Due: ' + new Date(Date.parse(v + 'Z') + off * 60000).toLocaleString('en-US', { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' });`,
  dateRight: `const [y, m, d] = v.split('-'); document.body.textContent = 'Born: ' + Number(m) + '/' + Number(d) + '/' + y;`,
  dateUtc: `document.body.textContent = 'Born: ' + new Date(v).toLocaleDateString('en-US');`,
  none: `document.body.textContent = 'Saved. Reference R-1';`
};
let server: Server; let base = ''; let browser: Browser;
beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><body><script>const v = ${JSON.stringify(u.searchParams.get('v'))};${render[u.searchParams.get('mode')!]}</script></body>`);
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.launch();
}, 60_000);
afterAll(async () => { await browser?.close(); server?.close(); });

async function check(mode: string, kind: 'date' | 'datetime', entered: string) {
  const context = await browser.newContext({ timezoneId: 'UTC', locale: 'en-US' });
  const page = await context.newPage();
  await page.goto(`${base}/record?mode=${mode}&v=${encodeURIComponent(entered)}`);
  try { await assertTimeSurvivesTimeZones(page, JSON.stringify({ label: 'Due', entered, kind }), 10_000); return null; }
  catch (e) { return e as Error; } finally { await context.close(); }
}

describe('a saved time read in other time zones', () => {
  test('kept as typed, or as the same moment converted, both pass', async () => {
    expect(await check('wall', 'datetime', '2026-03-08T10:30')).toBeNull();
    expect(await check('instant', 'datetime', '2026-03-08T10:30')).toBeNull();
  }, 60_000);

  test('the winter offset after the clocks change fails in Los Angeles alone', async () => {
    const e = await check('winter', 'datetime', '2026-03-08T10:30');
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toMatch(/in America\/Los_Angeles it shows neither 2026-03-08 10:30 as typed nor 2026-03-08 03:30/);
    expect(e!.message).not.toMatch(/Kolkata/);
  }, 60_000);

  test('an offset applied the wrong way fails in both zones', async () => {
    const e = await check('backwards', 'datetime', '2026-03-08T10:30');
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toMatch(/Los_Angeles.*Kolkata/s);
  }, 60_000);

  test('a date is the same day everywhere; parsed as midnight UTC it is a day earlier in Los Angeles', async () => {
    expect(await check('dateRight', 'date', '2026-03-08')).toBeNull();
    const e = await check('dateUtc', 'date', '2026-03-08');
    expect(e).toBeInstanceOf(OracleError);
    expect(e!.message).toMatch(/in America\/Los_Angeles it shows a day earlier/);
    expect(e!.message).not.toMatch(/Kolkata/);
  }, 60_000);

  test('a page that does not show the value reaches no verdict', async () => {
    expect(await check('none', 'datetime', '2026-03-08T10:30')).toBeInstanceOf(InconclusiveError);
    expect(await check('none', 'date', '2026-03-08')).toBeInstanceOf(InconclusiveError);
  }, 60_000);

  test('a value without its kind or its time is refused as a broken step', async () => {
    expect(await check('wall', 'datetime', '2026-03-08')).toBeInstanceOf(OracleError);
  }, 60_000);
});

describe('the arithmetic', () => {
  test('offsets know daylight saving and half hours', () => {
    expect(offsetMinutes('America/Los_Angeles', new Date('2026-01-15T12:00Z'))).toBe(-480);
    expect(offsetMinutes('America/Los_Angeles', new Date('2026-03-08T10:30Z'))).toBe(-420);
    expect(offsetMinutes('Asia/Kolkata', new Date('2026-03-08T10:30Z'))).toBe(330);
    expect(convert('2026-03-08T10:30', 'UTC', 'America/Los_Angeles')).toEqual({ y: 2026, m: 3, d: 8, h: 3, min: 30 });
    expect(convert('2026-03-08T22:00', 'UTC', 'Asia/Kolkata')).toEqual({ y: 2026, m: 3, d: 9, h: 3, min: 30 });
    expect(convert('2026-03-08T03:30', 'America/Los_Angeles', 'UTC')).toEqual({ y: 2026, m: 3, d: 8, h: 10, min: 30 });
  });

  test('times and days are matched as written, not inside other numbers', () => {
    expect(timePattern(3, 30).test('3:30 AM')).toBe(true);
    expect(timePattern(3, 30).test('03:30')).toBe(true);
    expect(timePattern(3, 30).test('13:30')).toBe(false);
    expect(timePattern(3, 30).test('3:30 PM')).toBe(false);
    expect(timePattern(15, 30).test('3:30 pm')).toBe(true);
    expect(timePattern(15, 30).test('3:30 am')).toBe(false);
    expect(timePattern(0, 5).test('12:05 AM')).toBe(true);
    const day = dayPatterns(2026, 3, 8);
    for (const s of ['2026-03-08', '3/8/2026', '08/03/2026', '8.3.2026', 'Mar 8, 2026', '8 March 2026', '2026年3月8日']) expect(day.some(p => p.test(s)), s).toBe(true);
    for (const s of ['2026-03-18', '3/18/2026', '13/8/2026']) expect(day.some(p => p.test(s)), s).toBe(false);
  });

  test('a time is only the record when its day is beside it', () => {
    const v = { label: 'Due', entered: '2026-03-08T10:30', kind: 'datetime' as const };
    expect(judge(v, 'UTC', [{ zone: 'UTC', text: 'Server time 10:30' }, { zone: 'Asia/Kolkata', text: '' }])?.inconclusive)
      .toMatch(/does not show Due/);
    const dayWrong = judge(v, 'UTC', [{ zone: 'UTC', text: 'Mar 8, 2026, 10:30 AM' }, { zone: 'Asia/Kolkata', text: 'Mar 7, 2026, 10:30 AM' }]);
    expect(dayWrong?.fail).toMatch(/in Asia\/Kolkata it shows neither/);
  });

  test('a reading in the saving zone is required', () => {
    expect(judge({ label: 'Due', entered: '2026-03-08', kind: 'date' }, 'UTC', [{ zone: 'Asia/Kolkata', text: '3/8/2026' }])?.inconclusive).toMatch(/not read in the time zone it was saved from/);
  });
});
