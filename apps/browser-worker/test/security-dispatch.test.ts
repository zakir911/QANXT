import { describe, expect, test } from 'vitest';
import type { BrowserContext } from 'playwright';
import type { SecurityTarget } from '@qa-nxt/shared-types';
import {
  RUNNABLE_CHECKS, RUNNERS, byRole, intruder, owner, privileged, readBackScreens, readOnly,
  requestShapeOf,
  type ScanContext, type SignedInIdentity
} from '../src/security/security-handler.js';
import { Logger } from '../src/util/logger.js';

/**
 * Which account each check acts as, and what it says when it cannot run.
 *
 * This file sat at 16.5% line coverage: the checks it dispatches to were covered well and the
 * dispatch itself was not. That is the wrong half to leave untested, because the dispatch
 * decides two things nothing downstream can correct.
 *
 * The first is which identity a check acts as. Pick the same account twice and an
 * authorization comparison stops comparing — it reports "both reach this route", which is true
 * and establishes nothing, because the lesser identity held every privilege. An honest-looking
 * inconclusive is the worst possible disguise for a check that could never have failed.
 *
 * The second is the sentence a check gives when its premise does not hold. Those sentences are
 * the product's honesty: the difference between "we looked and it is fine" and "we could not
 * look, and here is why" lives entirely in them.
 */

const identity = (label: string, role?: string, over: Partial<SignedInIdentity> = {}) => ({
  label, role, username: label, password: 'pw',
  headers: { cookie: `session=${label}` }, cookie: `session=${label}`, csrf: `csrf-${label}`,
  ...over
}) as SignedInIdentity;

const context = (identities: SignedInIdentity[], browser: BrowserContext | null = null): ScanContext => ({
  baseUrl: 'http://app.test',
  identities: new Map(identities.map(i => [i.label, i])),
  logger: new Logger('error', {}, () => {}),
  browser
});

const target = (over: Partial<SecurityTarget> = {}) => ({
  kind: 'endpoint', identifier: '/api/orders', httpMethod: 'POST',
  requiresAuthentication: true, parameters: [], checks: [],
  ...over
}) as SecurityTarget;

/** A scanner that records what it was asked and answers blandly. */
const quietScanner = () => {
  const sent: Record<string, unknown>[] = [];
  return {
    sent,
    async request(options: Record<string, unknown>) {
      sent.push(options);
      return { allowed: true, status: 200, responseBody: {}, responseText: '',
               headers: { get: () => null } };
    },
    // The real scanner's sign-in by the application's own form. Answers like a sign-in that
    // hands nothing back, which is what this stub's every request is.
    async submitSignIn(_baseUrl: string, username: string) {
      sent.push({ submitSignIn: username });
      return { allowed: true, status: 200, responseBody: {}, responseText: '',
               headers: { get: () => null } };
    }
  };
};

describe('choosing which account a check acts as', () => {
  test('the owner is found by any of the names a caller might use', () => {
    for (const role of ['owner', 'user', 'member', 'standard']) {
      expect(owner(context([identity('a', 'readonly'), identity('b', role)])).label).toBe('b');
    }
  });

  test('with no role named, the first identity is the owner rather than nobody', () => {
    expect(owner(context([identity('first'), identity('second')])).label).toBe('first');
  });

  test('the second identity is never the same object as the first', () => {
    // Position alone could return the identity the owner already resolved to, which is how a
    // comparison silently stops comparing.
    const ctx = context([identity('alice', 'owner'), identity('bob')]);

    expect(intruder(ctx)!.label).toBe('bob');
    expect(intruder(ctx)).not.toBe(owner(ctx));
  });

  test('with only one identity there is no second one, and the check must see that', () => {
    expect(intruder(context([identity('alice', 'owner')]))).toBeUndefined();
  });

  test('an intruder named as such is preferred over whoever happens to be second', () => {
    const ctx = context([identity('alice', 'owner'), identity('bob'), identity('eve', 'attacker')]);

    expect(intruder(ctx)!.label).toBe('eve');
  });

  test('a privileged identity is found under every spelling the launcher documents', () => {
    // The launcher's own documentation says "privileged"; this once looked only for "admin",
    // so a scan configured exactly as documented had no privileged identity and every check
    // needing one reported inconclusive while the identity sat in the map.
    for (const role of ['privileged', 'admin', 'administrator']) {
      expect(privileged(context([identity('a', 'owner'), identity('b', role)]))!.label).toBe('b');
    }
  });

  test('a read-only identity is found under every spelling too', () => {
    for (const role of ['readonly', 'read-only', 'viewer']) {
      expect(readOnly(context([identity('a', 'owner'), identity('b', role)]))!.label).toBe('b');
    }
  });

  test('a role nobody configured yields nothing rather than the wrong account', () => {
    const ctx = context([identity('a', 'owner')]);

    expect(privileged(ctx)).toBeUndefined();
    expect(readOnly(ctx)).toBeUndefined();
    expect(byRole(ctx, 'auditor')).toBeUndefined();
  });

  test('an identity with no role at all is never matched by role', () => {
    expect(byRole(context([identity('a')]), 'owner')).toBeUndefined();
  });
});

describe('what a check says when it cannot run', () => {
  const run = (check: string, ctx: ScanContext, t: SecurityTarget = target()) =>
    RUNNERS[check]!(quietScanner() as never, t, ctx);

  test('every check in the runnable list has a runner, and every runner is listed', () => {
    // A name in one and not the other is a check that is either never dispatched or never
    // declared, and both failures are silent.
    expect([...RUNNABLE_CHECKS].sort()).toEqual(Object.keys(RUNNERS).sort());
    expect(RUNNABLE_CHECKS.length).toBeGreaterThan(20);
  });

  test('with no identity at all, the anti-forgery check says there was nobody to forge for', async () => {
    const result = await run('request.csrf', context([]));

    expect(result.inconclusive).toBe(true);
    expect(result.reason).toMatch(/nobody to forge a cross-site request on behalf of/);
    expect(result.findings).toEqual([]);
  });

  test('with a header-authenticated identity it says so, and names the scheme', async () => {
    // There is no cross-site request to forge against a bearer token, and saying "no finding"
    // would read as "this endpoint is protected".
    const bearer = identity('api', 'owner', {
      headers: { authorization: 'Bearer abc' }, cookie: null
    });

    const result = await run('request.csrf', context([bearer]));

    expect(result.inconclusive).toBe(true);
    expect(result.reason).toMatch(/bearer token/);
  });

  test('the origin check says the same thing in its own terms', async () => {
    const result = await run('request.origin', context([]));

    expect(result.inconclusive).toBe(true);
    expect(result.reason).toMatch(/two anonymous requests/);
  });

  test('the read-only check needs two different accounts and says which is missing', async () => {
    const onlyOne = await run('authz.readonly', context([identity('alice', 'owner')]));

    expect(onlyOne.inconclusive).toBe(true);
    expect(onlyOne.reason).toMatch(/read-only|second/i);
  });

  test('a check needing a witness page says so rather than probing blind', async () => {
    const result = await run('request.safe-verb-state-change',
      context([identity('alice', 'owner')]), target({ witnessUrl: null }));

    expect(result.inconclusive).toBe(true);
    expect(result.reason).toMatch(/reading a page before and after/);
    expect(result.reason).toMatch(/discovery recorded no page/);
  });

  test('a check needing a parameter says so when the endpoint has none', async () => {
    for (const check of ['api.input-validation', 'injection.sql', 'injection.template']) {
      const result = await run(check, context([identity('alice', 'owner')]),
                               target({ parameters: [] }));
      expect(result.inconclusive, check).toBe(true);
      expect(result.reason, check).toMatch(/parameter/i);
    }
  });

  test('a check needing a browser says the browser is missing, not that the page was clean', async () => {
    // A browser that failed to launch costs coverage. It must never look like a page that was
    // examined and found safe.
    const result = await run('xss.dom', context([identity('alice', 'owner')], null));

    expect(result.inconclusive).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.reason).toMatch(/browser/i);
  });

  test('every inconclusive reason is a sentence somebody could act on', async () => {
    // Not a code, not a word. The reason a check did not conclude is the most useful line in a
    // scan, and a reason that does not say what was missing is not one.
    const ctx = context([]);
    for (const check of Object.keys(RUNNERS)) {
      const result = await RUNNERS[check]!(quietScanner() as never, target(), ctx);
      if (result.inconclusive !== true) continue;
      expect(typeof result.reason, check).toBe('string');
      expect(result.reason!.length, `${check}: "${result.reason}"`).toBeGreaterThan(40);
      // Ends like a sentence rather than trailing off or stopping at a code.
      expect(result.reason, check).toMatch(/[.!?]$|[A-Za-z0-9)]$/);
    }
  });

  test('no check invents a finding when its premise does not hold', async () => {
    const ctx = context([]);
    for (const check of Object.keys(RUNNERS)) {
      const result = await RUNNERS[check]!(quietScanner() as never, target(), ctx);
      if (result.inconclusive === true || result.skipped === true) {
        expect(result.findings, check).toEqual([]);
      }
    }
  });
});

describe('the request shape a check sends', () => {
  test('a target carrying nothing yields an empty body and JSON, the safe default', () => {
    expect(requestShapeOf(target())).toEqual({
      body: {}, contentType: 'application/json', tokenField: null
    });
  });

  test('a declared form body, content type and token field are all carried through', () => {
    const shape = requestShapeOf(target({
      requestContentType: 'application/x-www-form-urlencoded',
      requestSample: '{"delta":"1","reason":"Damage"}',
      requestTokenField: '_csrf'
    }));

    expect(shape.contentType).toBe('application/x-www-form-urlencoded');
    expect(shape.body).toEqual({ delta: '1', reason: 'Damage' });
    expect(shape.tokenField).toBe('_csrf');
  });

  test('a malformed sample is treated as no sample rather than thrown', () => {
    // The surface is built elsewhere. A check that cannot read it should still run with what it
    // has and say so, not take the scan down.
    const shape = requestShapeOf(target({ requestSample: 'not json at all' }));

    expect(shape.body).toEqual({});
  });

  test('a sample that is not an object is ignored, including an array and a bare value', () => {
    for (const sample of ['[1,2,3]', '"a string"', '42', 'null']) {
      expect(requestShapeOf(target({ requestSample: sample })).body, sample).toEqual({});
    }
  });

  test('a blank content type or token field falls back rather than sending an empty one', () => {
    const shape = requestShapeOf(target({ requestContentType: '   ', requestTokenField: '  ' }));

    expect(shape.contentType).toBe('application/json');
    expect(shape.tokenField).toBeNull();
  });
});

describe('stored XSS is written in one place and read in another', () => {
  /**
   * The check asked for both at one address, and that is the shape of the lab rather than the
   * shape of the flaw: the XSS lab serves `POST /profile` and `GET /profile`, so it passed there
   * and nowhere else. Across one container's runs it was dispatched 26 times against four
   * applications and stored nothing — 21 write-refused, 17 of those a 404, and 5 with no field.
   */
  test('the marker is read back on the screen the form lives on', async () => {
    const scanner = quietScanner();

    await RUNNERS['xss.stored']!(
      scanner as never,
      target({ identifier: '/transfers', httpMethod: 'POST', parameters: ['reference'],
               witnessUrl: '/statements' }),
      context([identity('customer okafor', 'owner')]));

    const asked = scanner.sent.map(s => `${String(s.method ?? 'GET')} ${String(s.url)}`);
    expect(asked.some(a => a === 'POST http://app.test/transfers')).toBe(true);
    expect(asked.some(a => a === 'GET http://app.test/statements')).toBe(true);
    expect(asked.some(a => a === 'GET http://app.test/transfers')).toBe(false);
  });

  test('with no screen recorded, the write address is read back', async () => {
    // The API case, and what this always did: `POST /api/profile` then `GET /api/profile`. The
    // paired case, because a fix that always used the witness would read nothing at all here.
    const scanner = quietScanner();

    await RUNNERS['xss.stored']!(
      scanner as never,
      target({ identifier: '/api/profile', httpMethod: 'POST', parameters: ['bio'] }),
      context([identity('customer okafor', 'owner')]));

    const asked = scanner.sent.map(s => `${String(s.method ?? 'GET')} ${String(s.url)}`);
    expect(asked.some(a => a === 'POST http://app.test/api/profile')).toBe(true);
    expect(asked.some(a => a === 'GET http://app.test/api/profile')).toBe(true);
  });

  test('the other signed-in screens are read for a stored copy, never a sign-out', async () => {
    // NB_D27: the reference is typed on the payment form and rendered on the statement.
    const scanner = quietScanner();
    await RUNNERS['xss.stored']!(
      scanner as never,
      target({ identifier: '/payments/transfer', httpMethod: 'POST', parameters: ['reference'],
               witnessUrl: '/payments/transfer' }),
      { ...context([identity('customer okafor', 'owner')]),
        authenticatedAddresses: ['/accounts'],
        authenticatedPages: ['/accounts', '/accounts/acc-1/statement', '/sign-out'] });

    const asked = scanner.sent.map(s => `${String(s.method ?? 'GET')} ${String(s.url)}`);
    expect(asked).toContain('GET http://app.test/accounts/acc-1/statement');
    expect(asked.some(a => a.includes('/sign-out'))).toBe(false);
  });
});

describe('a stored value is read where another account reviews it (SEC-003)', () => {
  test('a screen only the supervisor reaches is read with the supervisor\'s session', async () => {
    const scanner = quietScanner();
    const okafor = identity('customer okafor', 'owner');
    const vance = identity('supervisor vance', 'admin');
    await RUNNERS['xss.stored']!(
      scanner as never,
      target({ identifier: '/disputes', httpMethod: 'POST', parameters: ['details'] }),
      { ...context([okafor, vance]), pagesReachedAs: new Map([['supervisor vance', ['/admin/disputes']]]) });

    const read = scanner.sent.find(s => String(s.url) === 'http://app.test/admin/disputes');
    expect(read).toBeDefined();
    expect(read!.as).toBe('supervisor vance');
  });
});

describe('which screens a stored value is looked for on', () => {
  test('listings first, then the rest, with no template and no sign-out', () => {
    expect(readBackScreens([
      '/accounts', 'http://app.test/accounts/acc-1/statement', '/accounts/{id}', '/logout',
      '/sign-out', '/settings', '/transactions', '/accounts'
    ])).toEqual(['/accounts/acc-1/statement', '/transactions', '/accounts', '/settings']);
  });

  test('it is bounded, so a large application does not turn one write into a crawl', () => {
    const many = Array.from({ length: 40 }, (_, i) => `/page-${i}`);
    expect(readBackScreens(many)).toHaveLength(15);
  });
});

/**
 * A literal address found on one customer's own record: whose it is, and who tries to read it.
 *
 * The bank's statement download names a statement and no account. The declared-resource path
 * substituted the owner's account into it and asked for `/api/statements/acc-1001/download`,
 * which does not exist, so the check answered "the owner could not read their own resource" on
 * a statement any customer could fetch. The screen it was found on names the account, and so
 * the customer who owns it.
 */
describe('authz.bola on an address found on an owner\'s record', () => {
  const download = 'http://app.test/api/statements/stm-2001-11/download';
  const okafor = () => identity('customer okafor', 'owner', { resourceId: 'acc-1001' });
  const brandt = () => identity('customer brandt', 'owner', { resourceId: 'acc-2001' });
  const teller = () => identity('teller duarte', 'staff', { resourceId: 'acc-1001' });
  const asked = (scanner: ReturnType<typeof quietScanner>) =>
    scanner.sent.map(s => `${String(s.as)} ${String(s.url)}`);

  test('the record\'s owner reads it by its own reference and a peer customer tries', async () => {
    const scanner = quietScanner();
    await RUNNERS['authz.bola']!(scanner as never,
      target({ identifier: download, httpMethod: 'GET',
               witnessUrl: 'http://app.test/accounts/acc-2001/statement?period=2026-11' }),
      context([teller(), okafor(), brandt()]));

    expect(asked(scanner)).toEqual([
      `customer brandt ${download}`,
      `customer okafor ${download}`
    ]);
  });

  test('a member of staff is never the intruder, because staff may be meant to read it', async () => {
    const result = await RUNNERS['authz.bola']!(quietScanner() as never,
      target({ identifier: download, httpMethod: 'GET',
               witnessUrl: 'http://app.test/accounts/acc-2001/statement' }),
      context([teller(), brandt()]));

    expect(result.inconclusive).toBe(true);
    expect(result.reason).toContain('no other identity with the same role');
  });

  test('without a screen that names an owner, the declared-resource path is unchanged', async () => {
    const scanner = quietScanner();
    await RUNNERS['authz.bola']!(scanner as never,
      target({ identifier: '/api/accounts/{id}', httpMethod: 'GET' }),
      context([okafor(), brandt()]));

    expect(asked(scanner)[0]).toBe('customer okafor http://app.test/api/accounts/acc-1001');
  });
});

describe('injection.path probes the parameter that names a file', () => {
  test('it reads through the file parameter rather than whichever came first', async () => {
    const scanner = quietScanner();
    await RUNNERS['injection.path']!(scanner as never,
      target({ kind: 'page', identifier: '/docs/view', httpMethod: 'GET', parameters: ['q', 'file'] }),
      context([identity('alice', 'owner')]));
    const urls = scanner.sent.map(s => String(s.url));
    expect(urls.length).toBeGreaterThan(1);
    for (const url of urls) {
      expect(new URL(url).searchParams.has('file'), url).toBe(true);
      expect(new URL(url).searchParams.has('q'), url).toBe(false);
    }
    // As the owner, which is what reaches a reader behind a sign-in.
    expect(scanner.sent.every(s => (s.headers as Record<string, string> | undefined)?.cookie === 'session=alice')).toBe(true);
  });

  test('with no file parameter it says so', async () => {
    const result = await RUNNERS['injection.path']!(quietScanner() as never,
      target({ parameters: ['q'] }), context([identity('alice', 'owner')]));
    expect(result.inconclusive).toBe(true);
    expect(result.reason).toMatch(/named like a file/);
  });
});

describe('authz.bola on an address that edits a record', () => {
  /** Records any account may change: the defect. GET reads, PATCH merges. */
  const records = () => {
    const store: Record<string, Record<string, string>> = { 's-1': { programme: 'Physics' } };
    const sent: Array<{ method: string; url: string; cookie?: string }> = [];
    return {
      sent, store,
      async request({ url, method = 'GET', headers = {}, body }: Record<string, any>) {
        sent.push({ method, url, cookie: headers.cookie });
        const id = String(url).split('/').pop()!;
        if (!store[id]) return { allowed: true, status: 404, responseBody: {} };
        if (method !== 'GET') Object.assign(store[id]!, body);
        return { allowed: true, status: 200, responseBody: store[id], headers: { get: () => null } };
      }
    };
  };
  const patchTarget = target({ identifier: '/api/students/{id}', httpMethod: 'PATCH',
                                requestSample: JSON.stringify({ programme: 'Physics' }) });

  test('a PATCH is asked whether a stranger can change it, not whether they can read it', async () => {
    const scanner = records();
    const result = await RUNNERS['authz.bola']!(scanner as never, patchTarget,
      context([identity('alice', 'owner', { resourceId: 's-1' }), identity('bob', 'owner', { resourceId: 's-2' })]));
    expect(result.findings?.[0]?.cwe).toBe('CWE-639');
    expect(scanner.sent.some(r => r.method === 'PATCH' && r.cookie === 'session=bob')).toBe(true);
    expect(scanner.store['s-1']!.programme).toBe('Physics');
  });

  test('an account declared to own the same record is not used as the stranger', async () => {
    // A lecturer and their student both declare the student's record; the write must come from
    // the other student, never from the record's own student.
    const scanner = records();
    await RUNNERS['authz.bola']!(scanner as never, patchTarget, context([
      identity('lecturer', 'owner', { resourceId: 's-1' }),
      identity('ahmed', 'owner', { resourceId: 's-1' }),
      identity('bako', 'owner', { resourceId: 's-2' }),
      identity('registrar', 'privileged')
    ]));
    const writers = new Set(scanner.sent.filter(r => r.method === 'PATCH').map(r => r.cookie));
    expect(writers).toEqual(new Set(['session=lecturer', 'session=bako']));
  });

  test('a peer of the owner\'s role is the stranger before an account of another role', async () => {
    const scanner = records();
    await RUNNERS['authz.bola']!(scanner as never, patchTarget, context([
      identity('alice', 'owner', { resourceId: 's-1' }),
      identity('teller', 'staff'),
      identity('bob', 'owner', { resourceId: 's-2' })
    ]));
    const writers = new Set(scanner.sent.filter(r => r.method === 'PATCH').map(r => r.cookie));
    expect(writers).toEqual(new Set(['session=alice', 'session=bob']));
  });

  test('across tenants: an account in another tenant is the stranger, never a colleague in the owner\'s', async () => {
    // SEC-044. Two accounts of acme and one of globex: acme's colleague may rightly share the
    // record, so the write comes from globex, and the label says which line it crossed.
    const scanner = records();
    const result = await RUNNERS['authz.bola']!(scanner as never, patchTarget, context([
      identity('alice', 'owner', { resourceId: 's-1', tenant: 'acme' }),
      identity('carol', 'owner', { resourceId: 's-3', tenant: 'acme' }),
      identity('gus', 'owner', { resourceId: 's-2', tenant: 'globex' })
    ]));
    const writers = scanner.sent.filter(r => r.method === 'PATCH').map(r => r.cookie);
    expect(writers).toContain('session=gus');
    expect(writers).not.toContain('session=carol');
    expect(JSON.stringify(result.findings)).toMatch(/gus \(tenant globex\)/);
  });

  test('an account in another tenant is preferred to one that names no tenant, even listed later', async () => {
    const scanner = records();
    await RUNNERS['authz.bola']!(scanner as never, patchTarget, context([
      identity('alice', 'owner', { resourceId: 's-1', tenant: 'acme' }),
      identity('pat', 'owner', { resourceId: 's-4' }),
      identity('gus', 'owner', { resourceId: 's-2', tenant: 'globex' })
    ]));
    const onAlices = scanner.sent.filter(r => r.method === 'PATCH' && r.url.endsWith('/s-1')).map(r => r.cookie);
    expect(onAlices).toContain('session=gus');
    expect(onAlices).not.toContain('session=pat');
  });

  test('when the only other accounts are colleagues in the owner\'s tenant, nothing is attempted', async () => {
    const scanner = records();
    const result = await RUNNERS['authz.bola']!(scanner as never, patchTarget, context([
      identity('alice', 'owner', { resourceId: 's-1', tenant: 'acme' }),
      identity('carol', 'owner', { resourceId: 's-3', tenant: 'ACME' })
    ]));
    expect(result.inconclusive).toBe(true);
    expect(scanner.sent.filter(r => r.method === 'PATCH')).toEqual([]);
  });

  test('when every other account owns the record or administers it, nothing is attempted', async () => {
    const scanner = records();
    const result = await RUNNERS['authz.bola']!(scanner as never, patchTarget, context([
      identity('lecturer', 'owner', { resourceId: 's-1' }),
      identity('ahmed', 'owner', { resourceId: 's-1' }),
      identity('registrar', 'privileged')
    ]));
    expect(result.inconclusive).toBe(true);
    expect(result.reason).toMatch(/stranger to s-1/);
    expect(scanner.sent.filter(r => r.method === 'PATCH')).toEqual([]);
  });

  test('a literal address is written as the account that declares the record it names', async () => {
    // Discovery records the profile save as PATCH /api/students/s-2: it is bob's record, whoever
    // the first configured account is.
    const scanner = records();
    scanner.store['s-2'] = { programme: 'History' };
    const result = await RUNNERS['authz.bola']!(scanner as never,
      target({ identifier: '/api/students/s-2', httpMethod: 'PATCH', requestSample: JSON.stringify({ programme: 'History' }) }),
      context([identity('alice', 'owner', { resourceId: 's-1' }), identity('bob', 'owner', { resourceId: 's-2' })]));
    expect(result.findings?.[0]?.observedAsRole).toBe('alice');
    const writes = scanner.sent.filter(r => r.method === 'PATCH');
    expect(writes[0]!.cookie).toBe('session=bob');
    expect(writes.every(w => w.url.endsWith('/api/students/s-2'))).toBe(true);
  });

  test('a literal address naming nobody\'s record is not attempted', async () => {
    const scanner = records();
    const result = await RUNNERS['authz.bola']!(scanner as never,
      target({ identifier: '/api/students/s-9', httpMethod: 'PATCH', requestSample: JSON.stringify({ programme: 'x' }) }),
      context([identity('alice', 'owner', { resourceId: 's-1' }), identity('bob', 'owner', { resourceId: 's-2' })]));
    expect(result.inconclusive).toBe(true);
    expect(result.reason).toMatch(/no configured account is declared to own/);
    expect(scanner.sent).toEqual([]);
  });

  test('with no record declared for the owner it says so', async () => {
    const result = await RUNNERS['authz.bola']!(records() as never, patchTarget,
      context([identity('alice', 'owner'), identity('bob', 'owner')]));
    expect(result.inconclusive).toBe(true);
    expect(result.reason).toMatch(/declared to own/);
  });

  test('a GET address is still asked the read question', async () => {
    const scanner = records();
    await RUNNERS['authz.bola']!(scanner as never, target({ identifier: '/api/students/{id}', httpMethod: 'GET' }),
      context([identity('alice', 'owner', { resourceId: 's-1' }), identity('bob', 'owner', { resourceId: 's-2' })]));
    expect(scanner.sent.every(r => r.method === 'GET')).toBe(true);
  });
});

describe('authz.bola reads as a stranger to the record', () => {
  test('an account declared to own the record too is never cast as the intruder', async () => {
    // Measured on the registry: lecturer chen and student ahmed both declare stu-1001, and the
    // read check published "student ahmed can read a resource owned by lecturer chen" about
    // ahmed's own record.
    const sent: Array<{ cookie?: string }> = [];
    const scanner = { async request({ headers = {} }: Record<string, any>) {
      sent.push({ cookie: headers.cookie });
      return { allowed: true, status: 200, responseBody: { id: 'stu-1001', name: 'Ahmed' }, headers: { get: () => null } };
    } };
    await RUNNERS['authz.bola']!(scanner as never, target({ identifier: '/api/students/{id}', httpMethod: 'GET' }),
      context([identity('chen', 'owner', { resourceId: 'stu-1001' }),
               identity('ahmed', 'owner', { resourceId: 'stu-1001' }),
               identity('bako', 'owner', { resourceId: 'stu-1002' })]));
    const who = new Set(sent.map(r => r.cookie));
    expect(who.has('session=ahmed')).toBe(false);
    expect(who.has('session=bako')).toBe(true);
  });

  test('an owner of several records is compared with a stranger to each', async () => {
    const sent: Array<{ cookie?: string; url: string }> = [];
    const scanner = { async request({ url, headers = {} }: Record<string, any>) {
      sent.push({ url, cookie: headers.cookie });
      return { allowed: true, status: 200, responseBody: { id: String(url).split('/').pop(), name: 'x' }, headers: { get: () => null } };
    } };
    await RUNNERS['authz.bola']!(scanner as never, target({ identifier: '/api/records/{id}', httpMethod: 'GET' }),
      context([identity('chen', 'owner', { resourceId: 'stu-1001, crs-1' }),
               identity('ahmed', 'owner', { resourceId: 'stu-1001' }),
               identity('bako', 'owner', { resourceId: 'stu-1002' })]));
    const asAhmed = sent.filter(r => r.cookie === 'session=ahmed').map(r => r.url);
    expect(asAhmed.some(u => u.endsWith('/stu-1001'))).toBe(false);
  });

  test('with no stranger to a declared record, it says so rather than comparing an owner with an owner', async () => {
    const result = await RUNNERS['authz.bola']!({ async request() { throw new Error('nothing should be sent'); } } as never,
      target({ identifier: '/api/students/{id}', httpMethod: 'GET' }),
      context([identity('chen', 'owner', { resourceId: 'stu-1001' }), identity('ahmed', 'owner', { resourceId: 'stu-1001' })]));
    expect(result.inconclusive).toBe(true);
    expect(result.reason).toMatch(/stranger to stu-1001/);
  });
});

describe('request.host-header asks as whoever the page is built for', () => {
  const recording = () => {
    const sent: Array<Record<string, any>> = [];
    return { sent, async request(o: Record<string, any>) {
      sent.push(o);
      return { allowed: true, status: 200, responseHeaders: {}, responseText: '<h1>x</h1>', headers: { get: () => null } };
    } };
  };

  test('a page behind a sign-in is requested as the owner, forged header on the second request only', async () => {
    const s = recording();
    const result = await RUNNERS['request.host-header']!(s as never,
      target({ kind: 'page', identifier: '/accounts', httpMethod: 'GET', requiresAuthentication: true }),
      context([identity('alice', 'owner')]));
    expect(result.ok).toBe(true);
    expect(s.sent.map(r => r.headers.cookie)).toEqual(['session=alice', 'session=alice']);
    expect(s.sent[1]!.headers['x-forwarded-host']).toBe('qanxt-host-probe.invalid');
  });

  test('a public page is requested with no session', async () => {
    const s = recording();
    await RUNNERS['request.host-header']!(s as never,
      target({ kind: 'page', identifier: '/login', httpMethod: 'GET', requiresAuthentication: false }),
      context([identity('alice', 'owner')]));
    expect(s.sent.every(r => r.headers.cookie === undefined)).toBe(true);
  });
});

describe('the passive cache and version checks', () => {
  test('passive.cache-control reads the page as the owner and again with no session', async () => {
    const sent: Array<Record<string, any>> = [];
    const scanner = { async request(o: Record<string, any>) {
      sent.push(o);
      return o.headers?.cookie
        ? { allowed: true, status: 200, responseText: '<h1>mine</h1>', responseHeaders: {} }
        : { allowed: true, status: 302, responseText: '', responseHeaders: { location: '/sign-in' } };
    } };
    const result = await RUNNERS['passive.cache-control']!(scanner as never,
      target({ kind: 'page', identifier: '/statement', httpMethod: 'GET' }), context([identity('alice', 'owner')]));
    expect(result.findings?.[0]?.cwe).toBe('CWE-525');
    expect(sent.map(r => r.headers?.cookie)).toEqual(['session=alice', undefined]);
  });

  test('auth.session-fixation needs an account, and stands down without one', async () => {
    const sent: unknown[] = [];
    const scanner = { async request(o: unknown) { sent.push(o); return { allowed: true, status: 404, responseText: '', responseHeaders: {} }; } };
    const result = await RUNNERS['auth.session-fixation']!(scanner as never,
      target({ kind: 'page', identifier: '/login', httpMethod: 'GET' }), context([]));
    expect(result.inconclusive).toBe(true);
    expect(sent).toEqual([]);
  });

  test('auth.session-fixation signs in as the owner through the application\'s own form', async () => {
    const asked: unknown[] = [];
    const scanner = {
      async findSignInForm(baseUrl: string) { asked.push(baseUrl); return null; },
      async request() { return { allowed: true, status: 404, responseText: '', responseHeaders: {} }; }
    };
    const result = await RUNNERS['auth.session-fixation']!(scanner as never,
      target({ kind: 'page', identifier: '/login', httpMethod: 'GET' }), context([identity('alice', 'owner')]));
    expect(asked.length).toBe(1);
    expect(result.reason).toMatch(/No sign-in form is served as HTML/);
  });

  test('passive.sri reads the page the target names', async () => {
    const asked: string[] = [];
    const scanner = { async request(o: { url: string }) { asked.push(o.url); return { allowed: true, status: 200, responseText: '<script src="https://cdn.vendor.test/x.js"></script>', responseHeaders: {} }; } };
    const result = await RUNNERS['passive.sri']!(scanner as never,
      target({ kind: 'page', identifier: '/account', httpMethod: 'GET' }), context([]));
    expect(asked[0]).toMatch(/\/account$/);
    expect(result.findings?.[0]?.cwe).toBe('CWE-829');
  });

  test('passive.cleartext reads the page the target names', async () => {
    const asked: string[] = [];
    const scanner = { async request(o: { url: string }) { asked.push(o.url); return { allowed: true, status: 200, responseText: '<form><input type="password" name="p"></form>', responseHeaders: {} }; } };
    const result = await RUNNERS['passive.cleartext']!(scanner as never,
      target({ kind: 'page', identifier: '/login', httpMethod: 'GET' }), { ...context([]), baseUrl: 'http://staging.example.com' });
    expect(asked[0]).toBe('http://staging.example.com/login');
    expect(result.findings?.[0]?.cwe).toBe('CWE-319');
  });

  test('passive.password-change reads the page as the owner, then with no session', async () => {
    const sent: Array<Record<string, any>> = [];
    const scanner = { async request(o: Record<string, any>) {
      sent.push(o);
      return o.headers?.cookie
        ? { allowed: true, status: 200, responseText: '<form><input type="password" name="newPassword"></form>', responseHeaders: {} }
        : { allowed: true, status: 302, responseText: '', responseHeaders: { location: '/sign-in' } };
    } };
    const result = await RUNNERS['passive.password-change']!(scanner as never,
      target({ kind: 'page', identifier: '/account/password', httpMethod: 'GET' }), context([identity('alice', 'owner')]));
    expect(result.findings?.[0]?.cwe).toBe('CWE-620');
    expect(sent.map(r => r.headers?.cookie)).toEqual(['session=alice', undefined]);
  });

  test('request.header-injection sends the destination parameter the surface found', async () => {
    const asked: string[] = [];
    const scanner = { async request(o: { url: string }) { asked.push(o.url); return { allowed: true, status: 302, responseText: '', responseHeaders: { location: '/' } }; } };
    const result = await RUNNERS['request.header-injection']!(scanner as never,
      target({ kind: 'endpoint', identifier: '/go', httpMethod: 'GET', parameters: ['page', 'returnUrl'] }), context([]));
    expect(asked.every(u => u.includes('/go?returnUrl='))).toBe(true);
    expect(result.ok).toBe(true);
  });

  test('auth.default-credentials never tries a configured name, even one that did not sign in', async () => {
    const tried: string[] = [];
    const scanner = {
      async submitSignIn(_base: string, username: string) { tried.push(username); return { allowed: true, status: 200, responseText: '', responseHeaders: {} }; },
      async request() { return { allowed: true, status: 200, responseText: '', responseHeaders: {} }; }
    };
    const result = await RUNNERS['auth.default-credentials']!(scanner as never,
      target({ kind: 'page', identifier: '/login', httpMethod: 'GET' }), { ...context([]), configuredUsernames: ['admin'] });
    expect(tried).not.toContain('admin');
    expect(tried).toContain('administrator');
    expect(result.ok).toBe(true);
  });

  test('passive.session-in-url reads the page as the owner', async () => {
    const sent: Array<Record<string, any>> = [];
    const scanner = { async request(o: Record<string, any>) { sent.push(o); return { allowed: true, status: 200, responseText: '<a href="/x;jsessionid=ABC">x</a>', responseHeaders: {} }; } };
    const result = await RUNNERS['passive.session-in-url']!(scanner as never,
      target({ kind: 'page', identifier: '/account', httpMethod: 'GET' }), context([identity('alice', 'owner')]));
    expect(sent[0]?.headers?.cookie).toBe('session=alice');
    expect(result.findings?.[0]?.cwe).toBe('CWE-598');
  });

  test('passive.version reads the page\'s own headers', async () => {
    const scanner = { async request() { return { allowed: true, status: 200, responseText: '', responseHeaders: { server: 'Kestrel/8.0.1' } }; } };
    const result = await RUNNERS['passive.version']!(scanner as never,
      target({ kind: 'page', identifier: '/', httpMethod: 'GET' }), context([]));
    expect(result.findings?.[0]?.parameter).toBe('server');
  });
});

describe('request.ssrf: a form is submitted through its page, a query parameter is asked in the query', () => {
  test('a POST form with a recorded page is read from that page, as the owner, never as a signed-out GET', async () => {
    const scanner = quietScanner();
    const result = await RUNNERS['request.ssrf']!(scanner as never,
      target({ identifier: '/timetable/import', httpMethod: 'POST', parameters: ['url'], witnessUrl: '/timetable' }),
      context([identity('lecturer chen', 'owner')]));
    expect(String(scanner.sent[0]!.url)).toBe('http://app.test/timetable');
    expect(scanner.sent[0]!.as).toBe('lecturer chen');
    expect(scanner.sent.some(s => String(s.url).includes('?url='))).toBe(false);
    expect((result as { reason?: string }).reason).toMatch(/carries no form with a field that takes an address/);
  });
  test('an endpoint with no page keeps the query-string probes', async () => {
    const scanner = quietScanner();
    await RUNNERS['request.ssrf']!(scanner as never,
      target({ identifier: '/fetch', httpMethod: 'GET', parameters: ['url'] }), context([]));
    expect(String(scanner.sent[0]!.url)).toMatch(/^http:\/\/app\.test\/fetch\?url=/);
  });
});
