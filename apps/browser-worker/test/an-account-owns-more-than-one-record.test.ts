import { describe, expect, test } from 'vitest';
import type { SecurityScanJob, SecurityTarget } from '@qa-nxt/shared-types';
import {
  RUNNERS, signInIdentities, type ScanContext, type SignedInIdentity
} from '../src/security/security-handler.js';
import { ownerByWitness, referencesOf } from '../src/security/discovered-resource.js';
import { Logger } from '../src/util/logger.js';

/**
 * One account owns records of more than one kind.
 *
 * On the demo bank a customer owns an account (acc-1001) and is a customer (cus-1), and
 * `/api/customers/{id}/payees` takes the second. With one declared reference per account the
 * object-level read through that route could not be asked: the account id went in, the
 * endpoint answered every caller with that id and an empty list, and nothing was learned.
 */

const logger = new Logger('error', {}, () => {});
const identity = (label: string, role: string, resourceId: string) => ({
  label, role, username: label, password: 'pw', resourceId,
  references: referencesOf({ resourceId }),
  headers: { cookie: `session=${label}` }, cookie: `session=${label}`, csrf: null
}) as unknown as SignedInIdentity;

const context = (identities: SignedInIdentity[]): ScanContext => ({
  baseUrl: 'http://bank.test',
  identities: new Map(identities.map(i => [i.label, i])),
  logger, browser: null
});

const payeesRoute = { kind: 'endpoint', identifier: '/api/customers/{id}/payees', httpMethod: 'GET',
  requiresAuthentication: true, parameters: [], checks: [] } as unknown as SecurityTarget;

const PAYEES: Record<string, unknown[]> = {
  'cus-1': [{ id: 'pay-1', nickname: 'Landlord', number: '55779911' }],
  'cus-2': [{ id: 'pay-7', nickname: 'Gym', number: '11223344' }]
};
const CUSTOMER_OF: Record<string, string> = { 'customer okafor': 'cus-1', 'customer brandt': 'cus-2' };

/** The bank's endpoint: `restricts` false is the planted defect, true is the fixed copy. */
const bank = (restricts: boolean) => {
  const asked: string[] = [];
  return {
    asked,
    async request({ url, as }: { url: string; as: string }) {
      asked.push(`${as} ${url}`);
      const id = /customers\/([^/]+)\/payees/.exec(url)?.[1] ?? '';
      if (restricts && CUSTOMER_OF[as] !== id) {
        return { allowed: true, status: 403, responseBody: { error: 'forbidden' }, responseHeaders: {} };
      }
      return { allowed: true, status: 200, responseBody: { customerId: id, payees: PAYEES[id] ?? [] },
               responseHeaders: { 'content-type': 'application/json' } };
    }
  };
};

describe('reading the references an account owns', () => {
  test('several are written as one value, separated by commas', () => {
    expect(referencesOf({ resourceId: ' acc-1001, cus-1 ,acc-1001,, ' })).toEqual(['acc-1001', 'cus-1']);
    expect(referencesOf({ resourceId: 'acc-1001' })).toEqual(['acc-1001']);
    expect(referencesOf({ resourceId: null })).toEqual([]);
    expect(referencesOf({ resourceId: 'ignored', references: ['x', 'y'] })).toEqual(['x', 'y']);
  });

  test('signing in keeps one reference as resourceId and all of them as references', async () => {
    const scanner = { signIn: async () => ({ cookie: 'session=1' }) };
    const job = { baseUrl: 'http://bank.test', identities: [
      { label: 'customer okafor', username: 'a', password: 'p', role: 'owner', resourceId: 'acc-1001, cus-1' },
      { label: 'customer brandt', username: 'b', password: 'p', role: 'owner' }
    ] } as unknown as SecurityScanJob;

    const signedIn = await signInIdentities(scanner as never, job, logger);

    expect(signedIn.get('customer okafor')?.resourceId).toBe('acc-1001');
    expect(signedIn.get('customer okafor')?.references).toEqual(['acc-1001', 'cus-1']);
    expect(signedIn.get('customer brandt')?.resourceId).toBeUndefined();
  });
});

describe('an object-level read keyed by the second kind of reference', () => {
  const okafor = () => identity('customer okafor', 'owner', 'acc-1001, cus-1');
  const brandt = () => identity('customer brandt', 'owner', 'acc-2001, cus-2');

  test('another customer handed the owner\'s payees is found, through the customer reference', async () => {
    const scanner = bank(false);
    const result = await RUNNERS['authz.bola']!(scanner as never, payeesRoute, context([okafor(), brandt()]));

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]!.cwe).toBe('CWE-639');
    expect(result.findings[0]!.description).toContain('cus-1');
    // Both references were tried; the account one answered with nothing of the owner's.
    expect(scanner.asked).toContain('customer okafor http://bank.test/api/customers/acc-1001/payees');
    expect(scanner.asked).toContain('customer brandt http://bank.test/api/customers/cus-1/payees');
  });

  test('the same endpoint refusing the other customer is a clean pass, not a finding', async () => {
    const result = await RUNNERS['authz.bola']!(bank(true) as never, payeesRoute, context([okafor(), brandt()]));
    expect(result.findings).toHaveLength(0);
    expect(result.ok).toBe(true);
  });

  test('a leak through one reference is reported even when another reference is refused properly', async () => {
    // A route that guards one kind of record and not the other is a defect in the second;
    // the clean answer about the first must not stand in for it.
    const asked: string[] = [];
    const mixed = {
      async request({ url, as }: { url: string; as: string }) {
        asked.push(`${as} ${url}`);
        const id = /customers\/([^/]+)\/payees/.exec(url)?.[1] ?? '';
        if (id === 'acc-1001' && as !== 'customer okafor') {
          return { allowed: true, status: 403, responseBody: { error: 'forbidden' }, responseHeaders: {} };
        }
        return { allowed: true, status: 200, responseBody: { customerId: id, payees: [{ nickname: `of ${id}` }] },
                 responseHeaders: { 'content-type': 'application/json' } };
      }
    };
    const result = await RUNNERS['authz.bola']!(mixed as never, payeesRoute, context([okafor(), brandt()]));
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]!.description).toContain('cus-1');
  });

  test('the wrong kind of reference alone is inconclusive, saying the answer held nothing', async () => {
    const accountOnly = identity('customer okafor', 'owner', 'acc-1001, acc-1002');
    const result = await RUNNERS['authz.bola']!(bank(false) as never, payeesRoute, context([accountOnly, brandt()]));
    expect(result.findings).toHaveLength(0);
    expect(result.inconclusive).toBe(true);
    expect(result.reason).toContain('held nothing but that identifier');
  });
});

describe('whose record a screen names, when an account owns several', () => {
  test('a screen naming the second reference still names its owner', () => {
    const found = ownerByWitness(
      [{ label: 'okafor', resourceId: 'acc-1001, cus-1' }, { label: 'brandt', resourceId: 'acc-2001, cus-2' }],
      'http://bank.test/api/statements/stm-9/download', 'http://bank.test/customers/cus-2/statements');
    expect(found?.owner.label).toBe('brandt');
    expect(found?.ownersResource).toBe('cus-2');
  });
});
