import { describe, expect, test } from 'vitest';
import { parseRules } from '../src/execution/business-rules.js';

/**
 * UAT-001: the control plane reads Given/When/Then into rule lines (AcceptanceCriteria.cs) and
 * hands the worker those lines. These are the exact texts its tests assert, so the two sides
 * agree on the shape: if either changes, one of the two suites goes red.
 */
describe('rules expanded from acceptance criteria', () => {
  test('a refusal scenario parses as a submission rule with its values', () => {
    const { rules, problems } = parseRules([
      '# Feature: Credit notes',
      'rule CREDIT_OVER_THE_INVOICE_IS_REFUSED',
      '  means   Credit over the invoice is refused',
      '  submit  amount = 5000, invoice = INV-1',
      '  on      /invoices/credit',
      '  expect  refused'
    ].join('\n'));
    expect(problems).toEqual([]);
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ id: 'CREDIT_OVER_THE_INVOICE_IS_REFUSED', screen: '/invoices/credit', mustBe: 'refused',
      submit: [['amount', '5000'], ['invoice', 'INV-1']] });
  });

  test.each([
    ['expect  total == net + vat', '=='],
    ['expect  discount <= 0.2 * subtotal', '<='],
    ['expect  balance >= 0', '>=']
  ])('an outcome read from a Then step parses as a comparison: %s', (line, comparison) => {
    const { rules, problems } = parseRules(`rule S\n  means   S\n  on      /a\n  ${line}`);
    expect(problems).toEqual([]);
    expect(rules[0]).toMatchObject({ comparison });
  });

  test('a step left as a comment is ignored by the reader, and the rule with no expectation is named', () => {
    const { rules, problems } = parseRules('rule LOOKS_RIGHT\n  means   Looks right\n  # not checkable: the page looks right');
    expect(rules).toEqual([]);
    expect(problems.map(p => p.problem).join(' ')).toMatch(/LOOKS_RIGHT/);
  });
});
