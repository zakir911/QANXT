import { describe, expect, test } from 'vitest';
import type { NetworkEventReport } from '@qa-nxt/shared-types';
import { acceptedBy } from '../src/execution/form-oracles.js';

/**
 * A screen that says nothing after a submission, while the server answered 201, has accepted
 * it. clinic-spa's booking with its end before its start was reported as "refuses a wrong value
 * without telling the user", which tells a developer the opposite of what happened.
 */
const event = (method: string, url: string, statusCode: number, responseBodyExcerpt?: string): NetworkEventReport =>
  ({ method, url, statusCode, resourceType: 'fetch', responseBodyExcerpt } as NetworkEventReport);

describe('what the server did with a submission', () => {
  test('201 is an acceptance, and the keep-alive after it is not the submission', () => {
    const found = acceptedBy([
      event('GET', 'http://c/api/appointments', 200),
      event('POST', 'http://c/api/appointments', 201),
      event('POST', 'http://c/api/session', 200),
    ]);
    expect(found?.url).toBe('http://c/api/appointments');
  });

  test('a refusal is not an acceptance, whatever is sent after it', () => {
    expect(acceptedBy([event('POST', 'http://c/api/appointments', 400), event('POST', 'http://c/api/session', 200)])).toBeUndefined();
    expect(acceptedBy([event('POST', 'http://c/api/session', 200)])).toBeUndefined();
  });

  test('a 200 carrying an error envelope is a refusal', () => {
    expect(acceptedBy([event('POST', 'http://c/api/book', 200, '{"errors":{"end":["End must be after start"]}}')])).toBeUndefined();
    expect(acceptedBy([event('POST', 'http://c/api/book', 200, '{"id":"apt-9"}')])?.statusCode).toBe(200);
  });
});
