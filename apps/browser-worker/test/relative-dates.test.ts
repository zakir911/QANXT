import { describe, expect, test } from 'vitest';
import { relativeDates } from '../src/execution/business-rules.js';

/** CMP-013, LOC-011: a submitted date relative to the day the test runs. */
describe('relative dates in a submitted value', () => {
  const now = new Date(Date.UTC(2026, 11, 25, 23, 30));

  test('today, and years, months, weeks and days either way', () => {
    expect(relativeDates('{today}', now)).toBe('2026-12-25');
    expect(relativeDates('{today - 18y}', now)).toBe('2008-12-25');
    expect(relativeDates('{today-18y+1d}', now)).toBe('2008-12-26');
    expect(relativeDates('{today + 2w}', now)).toBe('2027-01-08');
    expect(relativeDates('{today - 3m}', now)).toBe('2026-09-25');
    expect(relativeDates('{today + 1m}', now)).toBe('2027-01-25');
    expect(relativeDates('{today - 13m}', now)).toBe('2025-11-25');
  });

  test('a day that does not exist in the target month is its last day, and days come after', () => {
    expect(relativeDates('{today + 1y}', new Date(Date.UTC(2028, 1, 29)))).toBe('2029-02-28');
    expect(relativeDates('{today + 1m}', new Date(Date.UTC(2027, 0, 31)))).toBe('2027-02-28');
    expect(relativeDates('{today + 1d - 1m}', new Date(Date.UTC(2027, 2, 31)))).toBe('2027-03-01', 'one month back is 28 February, then a day');
  });

  test('a text-box format after a bar, inside other text, and anything else left alone', () => {
    expect(relativeDates('{today - 18y | dd/mm/yyyy}', now)).toBe('25/12/2008');
    expect(relativeDates('{today | mm/dd/yyyy}', now)).toBe('12/25/2026');
    expect(relativeDates('{today|dd.mm.yyyy}', now)).toBe('25.12.2026');
    expect(relativeDates('{TODAY - 1D | DD-MM-YYYY}', now)).toBe('24-12-2026');
    expect(relativeDates('born {today - 65y} exactly', now)).toBe('born 1961-12-25 exactly');
    expect(relativeDates('{tomorrow}', now)).toBe('{tomorrow}');
    expect(relativeDates('{today - 3h}', now)).toBe('{today - 3h}');
    expect(relativeDates('R-{unique}', now)).toBe('R-{unique}');
  });

  test('worked in UTC: late in the evening west of Greenwich is still the UTC day, whatever the machine zone', () => {
    const zone = process.env.TZ;
    // Node reads TZ when a date is formatted, so the machine can be put west of Greenwich here.
    process.env.TZ = 'America/New_York';
    try {
      expect(new Date('2026-12-24T20:30:00-05:00').getDate()).toBe(24);
      expect(relativeDates('{today}', new Date('2026-12-24T20:30:00-05:00'))).toBe('2026-12-25');
      expect(relativeDates('{today - 1d}', new Date('2026-12-24T20:30:00-05:00'))).toBe('2026-12-24');
    } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
  });
});

import { parseRules } from '../src/execution/business-rules.js';

describe('an age-limit rule pair parses with its relative dates intact', () => {
  test('refused one day short of eighteen, accepted at exactly eighteen', () => {
    const { rules, problems } = parseRules([
      'rule UNDER_EIGHTEEN_IS_REFUSED',
      '  on      /register',
      '  means   Nobody under 18 may open an account.',
      '  submit  dateOfBirth = {today - 18y + 1d}, postcode = SW1A 1AA',
      '  expect  refused',
      '',
      'rule EIGHTEEN_TODAY_IS_ACCEPTED',
      '  on      /register',
      '  submit  dateOfBirth = {today - 18y | dd/mm/yyyy}',
      '  expect  accepted'
    ].join('\n'));
    expect(problems).toEqual([]);
    expect(rules.map(r => (r as { submit: Array<[string, string]> }).submit)).toEqual([
      [['dateOfBirth', '{today - 18y + 1d}'], ['postcode', 'SW1A 1AA']],
      [['dateOfBirth', '{today - 18y | dd/mm/yyyy}']]
    ]);
  });
});
