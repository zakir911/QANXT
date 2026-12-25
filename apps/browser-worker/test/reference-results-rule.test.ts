import { describe, expect, test } from 'vitest';
import { checkRule, parseRules, type CalculationRule } from '../src/execution/business-rules.js';

/** UAT-008: a figure the old system produced, stated as the reference a screen must match. */
describe('a reference result from the old system', () => {
  const { rules, problems } = parseRules([
    'rule MARCH_REVENUE_MATCHES_THE_OLD_LEDGER',
    '  on      /reports/monthly?month=2026-03',
    '  means   The old ledger reported 12,345.67 of revenue for March 2026.',
    '  expect  totalRevenue == 12345.67'
  ].join('\n'));

  test('parses as a calculation rule with a literal on one side', () => {
    expect(problems).toEqual([]);
    expect(rules).toHaveLength(1);
    expect(rules[0]!.kind).toBe('calculation');
  });

  test('a screen showing the same figure holds, and one off by a penny does not', () => {
    const rule = rules[0] as CalculationRule;
    expect(checkRule(rule, new Map([['totalrevenue', 12345.67]])).outcome).toBe('held');
    const off = checkRule(rule, new Map([['totalrevenue', 12345.66]]));
    expect(off.outcome).toBe('broken');
    expect(off.detail).toMatch(/12345\.66/);
  });
});
