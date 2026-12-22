import { describe, expect, it } from 'vitest';
import { signBody } from '../src/execution/api-runner.js';
import { interpolateReferences, resolveReference, uniqueValue } from '../src/execution/executor.js';
import type { ExecutionJob } from '@qa-nxt/shared-types';

const job = () => ({ data: {}, secrets: {} }) as unknown as ExecutionJob;

describe('signing a webhook body as it is sent', () => {
  // RFC 4231, test case 2.
  const RFC = '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843';

  it('computes the HMAC of the exact body, with the receiver\'s prefix', () => {
    expect(signBody('what do ya want for nothing?', 'Jefe', { algorithm: 'hmacSha256', header: 'x', secret: 's' })).toBe(RFC);
    expect(signBody('what do ya want for nothing?', 'Jefe', { algorithm: 'hmacSha256', header: 'x', secret: 's', prefix: 'sha256=' })).toBe(`sha256=${RFC}`);
    expect(signBody('what do ya want for nothing?', 'Jefe', { algorithm: 'hmacSha256', header: 'x', secret: 's', encoding: 'base64' }))
      .toBe(Buffer.from(RFC, 'hex').toString('base64'));
    expect(signBody('what do ya want for nothing? ', 'Jefe', { algorithm: 'hmacSha256', header: 'x', secret: 's' })).not.toBe(RFC);
  });

  it('tampers by changing one character and keeping the form', () => {
    const bad = signBody('what do ya want for nothing?', 'Jefe', { algorithm: 'hmacSha256', header: 'x', secret: 's', tamper: true });
    expect(bad).not.toBe(RFC);
    expect(bad).toHaveLength(RFC.length);
    expect([...bad].filter((c, i) => c !== RFC[i])).toHaveLength(1);
    expect(bad).toMatch(/^[0-9a-f]+$/);
  });

  it('knows sha1 and sha512 too', () => {
    expect(signBody('x', 'k', { algorithm: 'hmacSha1', header: 'h', secret: 's' })).toHaveLength(40);
    expect(signBody('x', 'k', { algorithm: 'hmacSha512', header: 'h', secret: 's' })).toHaveLength(128);
  });
});

describe('a value made for one run', () => {
  it('is the same wherever it appears in one execution and new in the next', () => {
    const one = job();
    const id = uniqueValue('event', one);
    expect(id).toMatch(/^qanxt-[0-9a-f]{12}$/);
    expect(resolveReference('${unique:event}', one)).toBe(id);
    expect(interpolateReferences('{"id":"${unique:event}","other":"${unique:resource}"}', one))
      .toBe(`{"id":"${id}","other":"${uniqueValue('resource', one)}"}`);
    expect(uniqueValue('resource', one)).not.toBe(id);
    expect(uniqueValue('event', job())).not.toBe(id);
  });
});
