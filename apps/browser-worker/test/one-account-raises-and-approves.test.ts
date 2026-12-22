import { describe, expect, test } from 'vitest';
import type { SecurityTarget } from '@qa-nxt/shared-types';
import { RUNNERS, type ScanContext, type SignedInIdentity } from '../src/security/security-handler.js';
import { Logger } from '../src/util/logger.js';

/**
 * Maker-checker through the worker's own runner, against an approvals service that takes the
 * declared addresses as the control plane sends them: absolute, with {id} in the approval path.
 * A runner that hands the engine `%7Bid%7D` would leave the check refusing an address it cannot
 * fill, and every engine test would still pass.
 */
const logger = new Logger('error', {}, () => {});
const identity = (label: string, role: string) => ({
  label, role, username: label, password: 'pw',
  headers: { cookie: `sid=${label}` }, cookie: `sid=${label}`, csrf: null
}) as unknown as SignedInIdentity;
const context = (identities: SignedInIdentity[]): ScanContext => ({
  baseUrl: 'http://refunds.test', identities: new Map(identities.map(i => [i.label, i])), logger, browser: null
});
const approval = { kind: 'endpoint', identifier: 'http://refunds.test/api/refunds/{id}/approve', httpMethod: 'POST',
  requiresAuthentication: true, parameters: [], checks: ['authz.self-approval'],
  raisedThrough: 'http://refunds.test/api/refunds', requestContentType: 'application/json',
  requestSample: '{"amount":"10.00"}' } as unknown as SecurityTarget;

const service = (selfApprovalAllowed: boolean) => {
  const raisedBy = new Map<string, string>();
  const bodies: unknown[] = [];
  let next = 1;
  return {
    bodies,
    async request({ url, as, body }: { url: string; as: string; body: unknown }) {
      const path = new URL(url).pathname;
      if (path === '/api/refunds') {
        bodies.push(body);
        const id = `rf-${next++}`; raisedBy.set(id, as);
        return { allowed: true, status: 201, responseBody: { id }, responseHeaders: {}, headers: {} };
      }
      const id = /^\/api\/refunds\/([^/]+)\/approve$/.exec(path)?.[1];
      if (!id || !raisedBy.has(id)) return { allowed: true, status: 404, responseBody: {}, responseHeaders: {}, headers: {} };
      if (!selfApprovalAllowed && raisedBy.get(id) === as) {
        return { allowed: true, status: 403, responseBody: { error: 'you raised this' }, responseHeaders: {}, headers: {} };
      }
      return { allowed: true, status: 200, responseBody: { id, status: 'approved' }, responseHeaders: {}, headers: {} };
    }
  };
};
const run = (scanner: unknown, ids: SignedInIdentity[]) =>
  RUNNERS['authz.self-approval']!(scanner as never, approval, context(ids)) as Promise<{
    findings: Array<{ observedAsRole: string; description: string }>; ok?: boolean; inconclusive?: boolean; reason?: string }>;

describe('maker-checker through the runner', () => {
  test('an approver approving their own refund is reported against the maker', async () => {
    const scanner = service(true);
    const result = await run(scanner, [identity('clerk maya', 'maker'), identity('clerk carl', 'checker')]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]!.observedAsRole).toBe('clerk maya');
    // The declared body went with every raise.
    expect(scanner.bodies).toEqual([{ amount: '10.00' }, { amount: '10.00' }]);
  });

  test('the twin that refuses the raiser passes', async () => {
    const result = await run(service(false), [identity('clerk maya', 'maker'), identity('clerk carl', 'checker')]);
    expect(result.findings).toHaveLength(0);
    expect(result.ok).toBe(true);
  });

  test('a read-only account is never cast as the checker', async () => {
    const result = await run(service(true), [identity('clerk maya', 'user'), identity('auditor sima', 'readonly')]);
    expect(result.inconclusive).toBe(true);
    expect(result.reason).toMatch(/Two accounts/);
  });
});
