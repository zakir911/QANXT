import { describe, expect, test } from 'vitest';
import { errorMarkerIn } from '@qa-nxt/shared-types';
import { evaluateResponseAssertion, isResponseAssertion, type ApiRequestOutcome } from '../src/execution/api-runner.js';

const outcome = (statusCode: number, body: unknown): ApiRequestOutcome => ({
  record: { statusCode, statusText: '', durationMs: 5, responseHeaders: {} } as unknown as ApiRequestOutcome['record'],
  parsedBody: body, bodyText: JSON.stringify(body), captured: {}
});
const context = { resolveValue: (v?: string) => v } as unknown as Parameters<typeof evaluateResponseAssertion>[2];
const ask = (statusCode: number, body: unknown) =>
  evaluateResponseAssertion({ type: 'responseCarriesNoError', description: 'no error' } as never, outcome(statusCode, body), context).failure;

describe('a failure answered as success', () => {
  test('is a response assertion the runner evaluates', () => expect(isResponseAssertion('responseCarriesNoError')).toBe(true));

  test.each([
    [{ data: null, errors: [{ message: 'Cannot query field "x"' }] }, 'an "errors" list with 1 entry: "Cannot query field "x""'],
    [{ success: false, message: 'Card declined' }, '"success": false'],
    [{ ok: false }, '"ok": false'],
    [{ status: 'error' }, '"status": "error"'],
    [{ error: 'Insufficient funds' }, '"error": "Insufficient funds"'],
    [{ error: { code: 42 } }, '"error": an object']
  ])('%j in a 200 fails and names what it said', (body, said) => {
    expect(ask(200, body)).toContain(said);
  });

  test.each([
    [{ data: { id: 1 }, errors: [] }],
    [{ error: null, success: true, status: 'open' }],
    [{ order: { error: 'from a previous attempt' } }],
    [[{ error: 'rows are records' }]]
  ])('%j passes: nothing at the top level reports a failure', body => {
    expect(ask(200, body)).toBeNull();
  });

  test('a 4xx saying it failed is honest, not hidden', () => {
    expect(ask(400, { error: 'Bad amount' })).toBeNull();
  });

  test('the marker reads only objects', () => {
    expect(errorMarkerIn('error')).toBeNull();
    expect(errorMarkerIn(null)).toBeNull();
  });
});
