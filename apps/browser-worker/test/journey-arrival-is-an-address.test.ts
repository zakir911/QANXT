import { describe, expect, test } from 'vitest';
import { sameJourneyPage } from '../src/execution/action-runner.js';

/**
 * Arrival at a journey's page, decided by its address. A form located by position is on every
 * page of a journey, so it could not tell step seven from step one, and a journey that
 * enforces its order answers a later page's address with a redirect to the first.
 */
describe('the same page of a journey', () => {
  const at = (u: string) => new URL(u);

  test('the same step, whatever answers the earlier steps put in the address', () => {
    // The bank's step three is recorded with the values discovery typed; a test types its own.
    expect(sameJourneyPage(at('http://b/pay?step=3&amount=12.34&ref=QANXT-1'), at('http://b/pay?step=3&amount=1&ref='))).toBe(true);
    expect(sameJourneyPage(at('http://l/onboard/review/'), at('http://l/onboard/review'))).toBe(true);
  });

  test('another step of the same address is not arrival', () => {
    expect(sameJourneyPage(at('http://l/loan?step=1'), at('http://l/loan?step=7'))).toBe(false);
    expect(sameJourneyPage(at('http://l/loan'), at('http://l/loan?step=7'))).toBe(false);
  });

  test('another page, or another site, is not arrival', () => {
    expect(sameJourneyPage(at('http://l/onboard/business'), at('http://l/onboard/review'))).toBe(false);
    expect(sameJourneyPage(at('http://other/onboard/review'), at('http://l/onboard/review'))).toBe(false);
  });
});
