import { describe, expect, it } from 'vitest';
import { pagesByAccount, readersOf, type SignedInIdentity } from '../src/security/security-handler.js';

/** SEC-003: a value stored as one account is read back on the screens only another reaches. */
const id = (label: string, username: string, role = 'owner'): SignedInIdentity =>
  ({ label, username, role, headers: { cookie: `sid=${username}` }, cookie: `sid=${username}` } as unknown as SignedInIdentity);

describe('reading a stored value as the account that reviews it', () => {
  const targets = [
    { kind: 'page', identifier: '/admin/review', reachedAs: 'Supervisor Vance' },
    { kind: 'page', identifier: '/admin/review', reachedAs: 'supervisor vance' },
    { kind: 'page', identifier: '/teller/queue', reachedAs: 'the teller (t.duarte)' },
    { kind: 'endpoint', identifier: '/api/admin', reachedAs: 'supervisor vance' },
    { kind: 'page', identifier: '/payees', reachedAs: null }
  ];

  it('groups only pages, by account, once each', () => {
    expect([...pagesByAccount(targets)]).toEqual([
      ['supervisor vance', ['/admin/review']],
      ['the teller (t.duarte)', ['/teller/queue']]
    ]);
  });

  it('matches an account by label or by the username discovery wrote beside it, and never the writer', () => {
    const writer = id('customer okafor', 'okafor');
    const vance = id('supervisor vance', 'vance', 'admin');
    const duarte = id('teller duarte', 't.duarte');
    const context = { identities: new Map([['a', writer], ['b', vance], ['c', duarte]]), pagesReachedAs: pagesByAccount(targets) };
    const readers = readersOf(context as never, writer);
    expect(readers.map(r => [r.actor.label, r.paths])).toEqual([
      ['supervisor vance', ['/admin/review']],
      ['teller duarte', ['/teller/queue']]
    ]);
    const asVance = readersOf(context as never, vance);
    expect(asVance.map(r => r.actor.label)).toEqual(['teller duarte']);
  });

  it('an account nobody signed in as is not read as anyone', () => {
    const context = { identities: new Map([['a', id('customer okafor', 'okafor')]]), pagesReachedAs: pagesByAccount(targets) };
    expect(readersOf(context as never)).toEqual([]);
  });
});
