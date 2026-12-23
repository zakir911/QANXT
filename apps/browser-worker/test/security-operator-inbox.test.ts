import { describe, expect, test } from 'vitest';
import { operatorInbox } from '../src/security/security-handler.js';

describe('the test mailbox comes from the operator, or not at all', () => {
  test('unset or not a web address: no mailbox, so the email checks say so instead of guessing', () => {
    expect(operatorInbox(undefined)).toBeNull();
    expect(operatorInbox('')).toBeNull();
    expect(operatorInbox('mailpit:8025')).toBeNull();
  });
  test('a web address is read as a mail catcher', () => {
    const box = operatorInbox('http://127.0.0.1:8025');
    expect(typeof box?.waitFor).toBe('function');
  });
});
