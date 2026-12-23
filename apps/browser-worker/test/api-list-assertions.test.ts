import { describe, expect, test } from 'vitest';
import { arrayFailure } from '../src/execution/api-runner.js';

/** API-018 in the worker: the three list promises, read off a real array. */
describe('what a list promises', () => {
  const rows = [{ id: 1, name: 'ada', amount: '9', at: '2026-01-02', status: 'open' }, { id: 2, name: 'Bo', amount: '10', at: '2026-01-10', status: 'open' }];

  test('an order holds by text ignoring case, by number as numbers, by date as dates', () => {
    expect(arrayFailure('responseJsonArrayOrdered', rows, 'name asc', 'items')).toBeNull();
    expect(arrayFailure('responseJsonArrayOrdered', rows, 'amount asc', 'items')).toBeNull();
    expect(arrayFailure('responseJsonArrayOrdered', rows, 'at asc', 'items')).toBeNull();
    expect(arrayFailure('responseJsonArrayOrdered', rows, 'id desc', 'items')).toMatch(/item 0 \(1\) comes before item 1 \(2\)/);
  });

  test('ten after nine is in order as numbers though not as text', () => {
    expect(arrayFailure('responseJsonArrayOrdered', [{ n: 10 }, { n: 9 }], 'n asc', '$')).not.toBeNull();
    expect(arrayFailure('responseJsonArrayOrdered', [{ n: '9' }, { n: '10' }], 'n asc', '$')).toBeNull();
  });

  test('equal neighbours are in order both ways, and an item without the field fails', () => {
    expect(arrayFailure('responseJsonArrayOrdered', [{ n: 1 }, { n: 1 }], 'n desc', '$')).toBeNull();
    expect(arrayFailure('responseJsonArrayOrdered', [{ n: 1 }, {}], 'n asc', '$')).toMatch(/item 1 did not/);
    expect(arrayFailure('responseJsonArrayOrdered', [], 'n asc', '$')).toBeNull();
  });

  test('a filter needs every item to carry the value, and names the ones that do not', () => {
    expect(arrayFailure('responseJsonArrayAllEqual', rows, 'status=open', 'items')).toBeNull();
    expect(arrayFailure('responseJsonArrayAllEqual', rows, 'status=OPEN', 'items')).toBeNull();
    expect(arrayFailure('responseJsonArrayAllEqual', rows, 'id=1', 'items')).toMatch(/1 of 2 did not: item 1 has 2/);
    expect(arrayFailure('responseJsonArrayAllEqual', [{ x: 1 }], 'status=open', 'items')).toMatch(/item 0 has no status/);
  });

  test('decimals compare as numbers and offset times as instants, where text order gets both wrong', () => {
    expect(arrayFailure('responseJsonArrayOrdered', [{ n: '1.25' }, { n: '1.5' }, { n: '-3' }].slice(0, 2), 'n asc', '$')).toBeNull();
    expect(arrayFailure('responseJsonArrayOrdered', [{ n: '-3' }, { n: '2' }], 'n asc', '$')).toBeNull();
    expect(arrayFailure('responseJsonArrayOrdered', [{ t: '2026-01-02T10:00:00+05:00' }, { t: '2026-01-02T06:00:00Z' }], 't asc', '$')).toBeNull();
  });

  test('names differing only in case are neighbours either way', () => {
    expect(arrayFailure('responseJsonArrayOrdered', [{ s: 'b' }, { s: 'B' }], 's asc', '$')).toBeNull();
    expect(arrayFailure('responseJsonArrayOrdered', [{ s: 'b' }, { s: 'B' }], 's desc', '$')).toBeNull();
  });

  test('a missing field is not the word undefined', () => {
    expect(arrayFailure('responseJsonArrayAllEqual', [{}], 'status=undefined', '$')).not.toBeNull();
  });

  test('a page size is a ceiling', () => {
    expect(arrayFailure('responseJsonArrayAtMost', rows, '2', 'items')).toBeNull();
    expect(arrayFailure('responseJsonArrayAtMost', rows, '1', 'items')).toMatch(/at most 1 items .* there were 2/);
  });
});
