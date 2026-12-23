import { describe, expect, it } from 'vitest';
import { reaches, urlNotReached } from '../src/execution/url-oracle.js';

describe('a step submitted out of order must not arrive where the in-order flow does (SEC-016)', () => {
  it('matches the path and every named parameter, whatever else the address carries', () => {
    expect(reaches('http://b.test/pay?amount=1&step=3', '/pay?step=3')).toBe(true);
    expect(reaches('http://b.test/pay/?step=3', '/pay?step=3')).toBe(true);
    expect(reaches('http://b.test/pay?step=1', '/pay?step=3')).toBe(false);
    expect(reaches('http://b.test/pay?step=3', '/other?step=3')).toBe(false);
    expect(reaches('http://b.test/pay', '/pay?step=3')).toBe(false);
  });

  const page = (href: string) => ({
    url: () => href,
    waitForURL: async (match: (u: URL) => boolean) => { if (!match(new URL(href))) throw new Error('timeout'); }
  });

  it('fails when the flow moved on, and passes when it was sent back', async () => {
    expect(await urlNotReached(page('http://b.test/pay?step=3&amount=1') as never, '/pay?step=3', 10)).toMatch(/accepted without the steps before it/);
    expect(await urlNotReached(page('http://b.test/pay?step=1') as never, '/pay?step=3', 10)).toBeNull();
  });
});
