import { describe, expect, test } from 'vitest';
import { callRuleFunction, checkRule, fieldsIn, parseExpression, parseRules, type BusinessRule } from '../src/execution/business-rules.js';

/**
 * The functions a stated rule may use. Each exists because a real policy is written that way:
 * chargeable weight is the higher of two weights, a payout is capped, a weight is rounded up to
 * the carrier's step, overtime starts above a threshold. Each case pairs a screen that breaks
 * the policy with one that keeps it.
 */
const rule = (expression: string, within = 0.01): BusinessRule => {
  const parsed = parseExpression(expression);
  if ('problem' in parsed) throw new Error(`fixture does not parse: ${parsed.problem}`);
  return { id: 'R', screen: '/x', means: '', within, line: 1, expression, ...parsed } as BusinessRule;
};
const values = (pairs: Record<string, number>) => new Map(Object.entries(pairs));
const outcome = (expression: string, pairs: Record<string, number>, within = 0.01) => checkRule(rule(expression, within), values(pairs)).outcome;

describe('policies the functions let an owner state', () => {
  test('chargeable weight is the higher of actual and volumetric', () => {
    const r = 'chargeable == max(actual, volumetric)';
    expect(outcome(r, { chargeable: 18, actual: 12, volumetric: 18 })).toBe('held');
    expect(outcome(r, { chargeable: 12, actual: 12, volumetric: 18 })).toBe('broken');
  });

  test('weight is rounded up to the carrier\'s half kilo', () => {
    const r = 'billed == ceil(chargeable, 0.5)';
    expect(outcome(r, { billed: 12.5, chargeable: 12.1 })).toBe('held');
    expect(outcome(r, { billed: 12, chargeable: 12.1 })).toBe('broken');
    expect(outcome(r, { billed: 12, chargeable: 12 })).toBe('held');
  });

  test('a claim pays the loss less the excess, up to the limit', () => {
    const r = 'payout == min(loss - excess, limit)';
    expect(outcome(r, { payout: 5000, loss: 9000, excess: 250, limit: 5000 })).toBe('held');
    expect(outcome(r, { payout: 8750, loss: 9000, excess: 250, limit: 5000 })).toBe('broken');
  });

  test('overtime is paid only above the threshold', () => {
    const r = 'overtimePay == max(0, hours - threshold) * rate';
    expect(outcome(r, { overtimePay: 0, hours: 35, threshold: 40, rate: 20 })).toBe('held');
    expect(outcome(r, { overtimePay: -100, hours: 35, threshold: 40, rate: 20 })).toBe('broken');
  });

  test('interest is rounded to the nearest penny, halves up, not down', () => {
    const r = 'interest == round(balance * rate / 365, 0.01)';
    expect(outcome(r, { interest: 0.03, balance: 1000, rate: 0.009125 }, 0)).toBe('held');
    expect(outcome(r, { interest: 0.02, balance: 1000, rate: 0.009125 }, 0)).toBe('broken');
  });
});

describe('the arithmetic itself', () => {
  test.each([
    ['max', [3, 9, 4], 9], ['min', [3, 9, 4], 3], ['abs', [-7.5], 7.5],
    ['ceil', [2.1], 3], ['ceil', [2.0], 2], ['ceil', [12.01, 0.5], 12.5],
    ['floor', [2.9], 2], ['floor', [12.49, 0.5], 12],
    ['round', [2.5], 3], ['round', [2.675, 0.01], 2.68], ['round', [-2.5], -2],
    // Each of these lands a hair off a whole step in binary (1.005 / 0.01 is 100.4999…,
    // 2.1 / 0.7 is 3.0000…04, 0.3 / 0.1 is 2.9999…96), so without the nudge each rounds the
    // wrong way and a correct penny reads as a broken rule.
    ['round', [1.005, 0.01], 1.01], ['ceil', [2.1, 0.7], 2.1], ['floor', [0.3, 0.1], 0.3]
  ] as const)('%s(%j) is %d', (fn, args, expected) => {
    expect(callRuleFunction(fn, [...args])).toBeCloseTo(expected, 9);
  });

  test('a step of zero is not a step, and the rule cannot be evaluated rather than holding', () => {
    expect(callRuleFunction('ceil', [5, 0])).toBeNaN();
    expect(outcome('a == ceil(b, step)', { a: 5, b: 5, step: 0 })).toBe('cannotTell');
    // A negative step would otherwise round 5 to 5 and call the rule held.
    expect(callRuleFunction('ceil', [5, -1])).toBeNaN();
    expect(outcome('a == ceil(b, step)', { a: 5, b: 5, step: -1 })).toBe('cannotTell');
  });

  test('the fields inside a function are fields the rule reads', () => {
    const parsed = parseExpression('a == max(b, c * d)');
    if ('problem' in parsed) throw new Error(parsed.problem);
    expect(fieldsIn(parsed.right).sort()).toEqual(['b', 'c', 'd']);
  });

  test('functions nest, and bind like a figure inside arithmetic', () => {
    expect(outcome('a == 2 * max(1, min(b, 3)) + 1', { a: 7, b: 10 })).toBe('held');
  });
});

describe('refusing a function it does not know', () => {
  test.each([
    ['a == eval(b)', "'eval' is not a function"],
    ['a == constructor(b)', "'constructor' is not a function"],
    ['a == max(b)', 'max takes at least 2 figures, and was given 1'],
    ['a == abs(b, c)', 'abs takes 1 figure, and was given 2'],
    ['a == ceil(b, 1, 2)', 'ceil takes 1 or 2 figures, and was given 3'],
    ['a == max(b, c', 'max( was opened and never closed']
  ])('%s is refused: %s', (expression, problem) => {
    const parsed = parseExpression(expression);
    expect('problem' in parsed && parsed.problem).toContain(problem);
  });

  test('a figure that happens to be called max is still a figure when no bracket follows', () => {
    expect(outcome('total <= max', { total: 4, max: 5 })).toBe('held');
  });

  test('a rules file using a function is read with no problem', () => {
    const { rules, problems } = parseRules(`rule CHARGEABLE
  on      /quotes/{id}
  means   Chargeable weight is the higher of actual and volumetric weight.
  expect  chargeableWeight == max(actualWeight, volumetricWeight)
  within  0.01`);
    expect(problems).toEqual([]);
    expect(rules).toHaveLength(1);
  });
});
