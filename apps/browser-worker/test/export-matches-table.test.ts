import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertExportMatchesTable, parseCsv } from '../src/execution/export-oracle.js';

/**
 * FUN-067: the export holds what the screen shows.
 *
 *   /complete     the CSV holds every row, and more than one page of them          pass
 *   /drops-row    the CSV leaves out a row the screen shows                        fail
 *   /drops-col    the CSV leaves out a column the screen shows                     fail
 *   /pdf          the export is a PDF                                              not evaluated
 *   /no-file      the control starts no download                                  not evaluated
 */
const ROWS = [['INV-101', 'Acme, Ltd', '120.00'], ['INV-102', 'Bolt "Co"', '75.50'], ['INV-103', 'Cobalt', '9.99']];
const csv = (rows: string[][], headings = ['Invoice', 'Customer', 'Total']) =>
  [headings, ...rows].map(r => r.map(f => /[",\n]/.test(f) ? `"${f.replace(/"/g, '""')}"` : f).join(',')).join('\r\n') + '\r\n';
const PAGE = (path: string) => `<!doctype html><title>Invoices</title><h1>Invoices</h1>
<a href="${path}/export">Export CSV</a>
<table><thead><tr><th>Invoice</th><th>Customer</th><th>Total</th></tr></thead><tbody>
${ROWS.map(r => `<tr>${r.map(c => `<td>${c.replace(/"/g, '&quot;')}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

describe('an export holds what the screen shows', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  const logger = new Logger('error', {}, () => {});
  const ask = async (path: string) => { await pg.goto(`${base}${path}`); return assertExportMatchesTable(pg, JSON.stringify({ control: 'Export CSV' })); };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0]!;
      const send = (type: string, name: string, body: string | Buffer) => {
        res.writeHead(200, { 'content-type': type, 'content-disposition': `attachment; filename="${name}"` });
        res.end(body);
      };
      if (path.endsWith('/export')) {
        const which = path.replace('/export', '');
        if (which === '/complete') return send('text/csv', 'invoices.csv', csv([...ROWS, ['INV-104', 'Delta', '1.00']]));
        if (which === '/drops-row') return send('text/csv', 'invoices.csv', csv(ROWS.filter(r => r[0] !== 'INV-102')));
        if (which === '/drops-col') return send('text/csv', 'invoices.csv', csv(ROWS.map(r => [r[0]!, r[1]!]), ['Invoice', 'Customer']));
        if (which === '/pdf') return send('application/pdf', 'invoices.pdf', Buffer.from('%PDF-1.4\n%fake\n'));
        res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<p>Your export will be emailed to you.</p>');
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(PAGE(path));
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, logger);
  }, 60_000);
  beforeEach(async () => {
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 5000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('a CSV holding every row, and more, passes; quoted commas and quotes are read as one field', async () => {
    await expect(ask('/complete')).resolves.toBeUndefined();
  }, 60_000);

  test('a CSV missing a row on screen fails, naming it', async () => {
    const result = ask('/drops-row');
    await expect(result).rejects.toThrow(OracleError);
    await expect(result).rejects.toThrow(/1 of the 3 row\(s\) on screen are not in it: "INV-102 \| Bolt "Co" \| 75.50"/);
  }, 60_000);

  test('a CSV missing a column on screen fails, naming it', async () => {
    const result = ask('/drops-col');
    await expect(result).rejects.toThrow(OracleError);
    await expect(result).rejects.toThrow(/its columns lack "Total"/);
  }, 60_000);

  test('a PDF export is named and not read', async () => {
    const result = ask('/pdf');
    await expect(result).rejects.toThrow(InconclusiveError);
    await expect(result).rejects.toThrow(/invoices\.pdf, a PDF file/);
  }, 60_000);

  test('a control that starts no download is not evaluated', async () => {
    const result = ask('/no-file');
    await expect(result).rejects.toThrow(InconclusiveError);
    await expect(result).rejects.toThrow(/started no download/);
  }, 60_000);

  test('the CSV reader handles quotes, doubled quotes, line breaks in fields and a byte-order mark', () => {
    expect(parseCsv('\uFEFFa,b\r\n"x, y","say ""hi"""\n"two\nlines",z\n')).toEqual([['a', 'b'], ['x, y', 'say "hi"'], ['two\nlines', 'z']]);
    expect(parseCsv('a;b\n1;2\n')).toEqual([['a', 'b'], ['1', '2']]);
    // A comma file keeps a semicolon inside a field: semicolons separate only where no comma does.
    expect(parseCsv('a,b\nx;y,z\n')).toEqual([['a', 'b'], ['x;y', 'z']]);
  });
});
