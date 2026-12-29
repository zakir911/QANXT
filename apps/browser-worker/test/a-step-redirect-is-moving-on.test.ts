import { describe, expect, test } from 'vitest';
import { sameRoute } from '../src/execution/form-oracles.js';

/**
 * A redirect back to the posted path is a refusal; a redirect to the next step of the same
 * path is not. A journey whose steps share /loan was read as refusing every answer it accepted.
 */
describe('where a submission was sent next', () => {
  test('the next step of the same address is moving on', () => {
    expect(sameRoute('/loan?step=9', 'http://l/loan?step=8&term=361&go=1')).toBe(false);
  });
  test('the same step again is a refusal', () => {
    expect(sameRoute('/loan?step=8', 'http://l/loan?step=8&term=361&go=1')).toBe(true);
    expect(sameRoute('/pay?error=amount', 'http://b/pay')).toBe(true);
  });
  test('another address is moving on', () => {
    expect(sameRoute('/onboard/insurance', 'http://l/onboard/references')).toBe(false);
  });
});
