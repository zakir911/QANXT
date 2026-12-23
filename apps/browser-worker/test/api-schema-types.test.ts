import { describe, expect, test } from 'vitest';
import { readJsonPath } from '@qa-nxt/shared-types';
import { typeFailure } from '../src/execution/api-runner.js';

/** API-003 in the worker: a field has a type its schema allows, null and absence only where it says. */
describe('a field is what its schema says', () => {
  const body = { id: 7, rate: 1.5, name: 'Mum', nick: null, tags: [], bank: {}, ok: true };
  const check = (path: string, expected: string) => typeFailure(readJsonPath(body, path), expected, path);

  test('each JSON type is told apart', () => {
    expect(check('id', 'integer')).toBeNull();
    expect(check('rate', 'number')).toBeNull();
    expect(check('id', 'number')).toBeNull();
    expect(check('name', 'string')).toBeNull();
    expect(check('tags', 'array')).toBeNull();
    expect(check('bank', 'object')).toBeNull();
    expect(check('ok', 'boolean')).toBeNull();
  });

  test('a fraction is not an integer, and an array is not an object', () => {
    expect(check('rate', 'integer')).toMatch(/to be integer, as the schema declares, but it was number \(1\.5\)/);
    expect(check('tags', 'object')).toMatch(/but it was array/);
    expect(check('id', 'string')).toMatch(/but it was integer/);
  });

  test('null passes only where the schema says nullable', () => {
    expect(check('nick', 'string|null')).toBeNull();
    expect(check('nick', 'string')).toMatch(/but it was null/);
  });

  test('absence passes only where the field is not required', () => {
    expect(check('missing', 'string|absent')).toBeNull();
    expect(check('missing', 'string')).toMatch(/absent and the schema requires it/);
    expect(check('missing', 'string|null')).not.toBeNull();
  });
});

import { evaluateResponseAssertion, isResponseAssertion, type ApiRequestOutcome } from '../src/execution/api-runner.js';

describe('the four new response assertions are evaluated, not refused as unknown', () => {
  const outcome = (body: unknown): ApiRequestOutcome => ({
    record: { statusCode: 200, statusText: '', durationMs: 5, responseHeaders: {} } as unknown as ApiRequestOutcome['record'],
    parsedBody: body, bodyText: JSON.stringify(body), captured: {}
  });
  const context = { resolveValue: (v?: string) => v } as unknown as Parameters<typeof evaluateResponseAssertion>[2];
  const ask = (type: string, attribute: string, expected: string, body: unknown) =>
    evaluateResponseAssertion({ type, attribute, expected, description: type } as never, outcome(body), context).failure;

  test.each([
    ['responseJsonPathType', 'id', 'integer', { id: 1 }, { id: 'one' }],
    ['responseJsonArrayOrdered', 'items', 'n asc', { items: [{ n: 1 }, { n: 2 }] }, { items: [{ n: 2 }, { n: 1 }] }],
    ['responseJsonArrayAllEqual', 'items', 's=a', { items: [{ s: 'a' }] }, { items: [{ s: 'b' }] }],
    ['responseJsonArrayAtMost', '$', '1', [{}], [{}, {}]]
  ])('%s passes the good answer and fails the bad one', (type, attribute, expected, good, bad) => {
    expect(isResponseAssertion(type as never)).toBe(true);
    expect(ask(type, attribute, expected, good)).toBeNull();
    expect(ask(type, attribute, expected, bad)).toBeTruthy();
  });

  test('a list assertion pointed at something that is not a list says so', () => {
    expect(ask('responseJsonArrayAtMost', 'items', '2', { items: 'x' })).toMatch(/Expected a list at "items"/);
  });
});
