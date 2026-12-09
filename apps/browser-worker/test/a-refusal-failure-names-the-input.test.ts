import { describe, expect, it } from 'vitest';
import type { NetworkEventReport } from '@qa-nxt/shared-types';
import { submittedValues } from '../src/execution/form-oracles.js';

/**
 * A failure that does not say what was submitted cannot be acted on, or told apart.
 *
 * "Expected the submission to be refused, but it was accepted: the form is gone; no field is
 * marked invalid; no error message is shown" is true, complete about the signals, and silent on
 * the one thing a reader needs: which value the application should have refused.
 *
 * Measured on a retail banking target: one such failure, on the payment wizard's amount field,
 * was claimed by three different planted defects at once — a negative amount, a third decimal
 * place, and a success screen shown for a rejected transfer — and the measurement credited none
 * of them, correctly, because that sentence does not distinguish them. It is produced word for
 * word by all three.
 *
 * Read from the request rather than from the test's intent, because what a form was *given* and
 * what it *sent* are different claims and only the second is evidence.
 */
describe('what the submission carried', () => {
  const event = (over: Partial<NetworkEventReport> = {}): NetworkEventReport => ({
    method: 'POST', url: 'http://bank.test/payments/transfer', resourceType: 'document',
    statusCode: 200, durationMs: 5, requestSizeBytes: 0, responseSizeBytes: 0,
    isFailed: false, occurredAt: '2026-12-09T00:00:00Z', ...over
  });

  it('reads a GET form submission out of the query', () => {
    // The banking wizard's step two, which is a GET form carrying a hidden step.
    const sent = submittedValues([event({
      method: 'GET',
      url: 'http://bank.test/payments/transfer?step=3&amount=%20%20%20&reference='
    })]);

    expect(sent).toContain('amount="   "');
    expect(sent).toContain('step="3"');
  });

  it('reads a POST form submission out of the body', () => {
    const sent = submittedValues([event({ requestBodyExcerpt: 'payeeId=pay-1&amount=-250.00' })]);

    expect(sent).toContain('amount="-250.00"');
  });

  it('reads a JSON body', () => {
    const sent = submittedValues([event({
      requestBodyExcerpt: '{"amount":"10.129","reference":"Precision"}'
    })]);

    expect(sent).toContain('amount="10.129"');
  });

  it('tells a negative amount from a third decimal place, which is the whole point', () => {
    const negative = submittedValues([event({ requestBodyExcerpt: 'amount=-250.00' })]);
    const precision = submittedValues([event({ requestBodyExcerpt: 'amount=10.129' })]);

    expect(negative).not.toEqual(precision);
  });

  it('withholds the value of anything that names a secret, and still names the field', () => {
    // A failure message is written into a report and a bug tracker.
    const sent = submittedValues([event({
      requestBodyExcerpt: 'username=a.okafor&password=Northwind!2026&cardNumber=4000001234567899'
    })]);

    expect(sent).toContain('username="a.okafor"');
    expect(sent).toContain('password=(withheld)');
    expect(sent).toContain('cardNumber=(withheld)');
    expect(sent).not.toContain('Northwind!2026');
    expect(sent).not.toContain('4000001234567899');
  });

  it('ignores the page load that follows the submission, and takes the submission', () => {
    // The real sequence, and the order matters: the form posts, then the browser loads the
    // page the server sent back. Searching from the end, that page load is seen first. The
    // first version of this test put the submission last, so it passed whether or not the
    // page load was excluded, and deleting the exclusion left it green — a test of nothing.
    const sent = submittedValues([
      event({ method: 'GET', url: 'http://bank.test/app.css', resourceType: 'stylesheet' }),
      event({ requestBodyExcerpt: 'amount=-250.00' }),
      event({ method: 'GET', url: 'http://bank.test/payments/confirm', resourceType: 'document' })
    ]);

    expect(sent).toContain('amount="-250.00"');
  });

  it('says nothing rather than guessing when no submission was observed', () => {
    // A form submitted by script with no body, or a window that caught nothing. Silence is
    // right here: an invented value in a failure message is worse than none.
    expect(submittedValues([])).toBeNull();
    expect(submittedValues([event({ method: 'GET', url: 'http://bank.test/accounts' })])).toBeNull();
  });

  it('caps how much it prints, so one failure cannot carry a whole form', () => {
    const many = Array.from({ length: 20 }, (_, i) => `field${i}=value${i}`).join('&');
    const sent = submittedValues([event({ requestBodyExcerpt: many })])!;

    expect(sent).toContain('field0="value0"');
    expect(sent).not.toContain('field9="value9"');
  });
});
