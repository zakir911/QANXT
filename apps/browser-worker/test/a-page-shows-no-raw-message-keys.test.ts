import { describe, expect, test } from 'vitest';
import { findBrokenValues, looksLikeMessageKey } from '../src/execution/broken-values-oracle.js';

const whole = (text: string) => ({ where: 'span', text, whole: true });
const part = (text: string) => ({ where: 'p', text, whole: false });

describe('a message key shown instead of its text', () => {
  test.each(['checkout.error.card_declined', 'error.code.123', 'ERROR_CARD_DECLINED', 'PAYMENT_FORM_SUBMIT_LABEL'])(
    '%s is a key', key => {
      expect(looksLikeMessageKey(key)).toBe(true);
      expect(findBrokenValues([whole(key)])[0]?.kind).toBe('a message key shown instead of the text it stands for');
    });

  test.each(['IN_PROGRESS', 'v1.2.3', 'docs.example.com', 'report.final.pdf', 'app.config', 'Mr.Smith.Jones', 'Order placed'])(
    '%s is not', text => {
      expect(looksLikeMessageKey(text)).toBe(false);
      expect(findBrokenValues([whole(text)])).toEqual([]);
    });

  test('a key-shaped word inside a sentence is prose, not a key', () => {
    expect(findBrokenValues([part('Set checkout.error.card_declined in the file')])).toEqual([]);
  });
});

describe('a translation that is missing', () => {
  test.each(['translation missing: en.orders.title', '[missing "fr.cart.empty" translation]', 'MISSING_TRANSLATION', '???orders.title???'])(
    '%s is reported, inside a sentence too', text => {
      expect(findBrokenValues([part(`Heading: ${text}`)])[0]?.kind).toBe('a translation that is missing');
    });

  test('a sentence about translations is not', () => {
    expect(findBrokenValues([part('This translation is missing a few words, sorry')])).toEqual([]);
  });
});
