import { describe, expect, it } from 'vitest';
import { readableEndpoint } from '../src/security/security-handler.js';

// token-api's verbose-error finding was published as `/api/orders/%7Bid%7D`: the check built
// the address with `new URL(..).pathname`, which percent-encodes a route template's braces.
describe('a finding names its route the way a person writes it', () => {
  it('decodes the braces of a route template', () => {
    expect(readableEndpoint('/api/orders/%7Bid%7D')).toBe('/api/orders/{id}');
    expect(readableEndpoint('http://127.0.0.1:4900/accounts/%7bid%7d/statement')).toBe('http://127.0.0.1:4900/accounts/{id}/statement');
  });

  it('leaves every other percent-encoding as it was requested', () => {
    expect(readableEndpoint('/search?q=a%20b%26c')).toBe('/search?q=a%20b%26c');
    expect(readableEndpoint('/accounts/{id}')).toBe('/accounts/{id}');
  });

  it('keeps an absent address absent', () => {
    expect(readableEndpoint(undefined)).toBeNull();
    expect(readableEndpoint('')).toBeNull();
  });
});

describe('the report the control plane receives', () => {
  it('carries the readable route, not the encoded one the check built', async () => {
    const { toReport } = await import('../src/security/security-handler.js');
    const finding = {
      category: 'VerboseErrorDisclosure', title: 't', testId: 'passive.sensitive-data',
      endpoint: '/api/orders/%7Bid%7D', confidence: 'High',
      severityFactors: { severity: 'Medium', toJSON: () => ({}) },
      description: 'd', impact: 'i', remediation: 'r', exchanges: [], occurrences: 1, seenAt: ['/api/orders/%7Bid%7D']
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(toReport(finding as any).endpoint).toBe('/api/orders/{id}');
  });
});
