import { describe, expect, it } from 'vitest';
import { toCsv } from './csv';

const body = (csv: string) => csv.replace(/^\uFEFF/, '').split('\r\n');

describe('toCsv', () => {
  it('starts with a byte-order mark so Excel reads the text as UTF-8', () => {
    expect(toCsv(['a'], [['é']]).charCodeAt(0)).toBe(0xfeff);
  });

  it('quotes a value holding a comma, a quote or a line break, and doubles its quotes', () => {
    expect(body(toCsv(['name'], [['a, b'], ['say "hi"'], ['one\ntwo']]))).toEqual([
      'name', '"a, b"', '"say ""hi"""', '"one\ntwo"',
    ]);
  });

  it('never lets a test name run as a formula on the machine that opens the file', () => {
    const rows = body(toCsv(['name'], [['=HYPERLINK("x")'], ['+1'], ['-cmd'], ['@SUM(A1)']]));
    expect(rows.slice(1).every(row => row.replace(/^"/, '').startsWith("'"))).toBe(true);
  });

  it('leaves numbers as numbers, negative ones included, and empties as empty', () => {
    expect(body(toCsv(['a', 'b', 'c'], [[-5, null, undefined]]))[1]).toBe('-5,,');
  });
});
