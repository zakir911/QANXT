import { describe, expect, it } from 'vitest';
import { ownerByWitness } from '../src/security/discovered-resource.js';

/**
 * Whose record a literal address is, read off the screen that linked to it.
 *
 * The bank's statement download, `/api/statements/stm-2001-11/download`, names a statement and
 * no account, so substituting a declared account into it asks for a statement that does not
 * exist. The screen it was found on, `/accounts/acc-2001/statement`, names an account one
 * customer is declared to own. The rule is that and no more: one identity, unambiguously.
 */
const okafor = { label: 'customer okafor', role: 'owner', resourceId: 'acc-1001' };
const brandt = { label: 'customer brandt', role: 'owner', resourceId: 'acc-2001' };
const teller = { label: 'teller duarte', role: 'staff', resourceId: 'acc-1001' };
const everyone = [okafor, brandt, teller];

const download = 'http://bank.test/api/statements/stm-2001-11/download';

describe('ownerByWitness', () => {
  it('names the identity whose declared resource the witness screen carries', () => {
    const found = ownerByWitness(everyone, download, 'http://bank.test/accounts/acc-2001/statement?period=2026-11');

    expect(found?.owner).toBe(brandt);
    expect(found?.resourceId).toBe('stm-2001-11');
    expect(found?.ownersResource).toBe('acc-2001');
  });

  it('names nobody when two identities share the resource the screen carries', () => {
    // acc-1001 is declared for a customer and a teller. Which of them "owns" what the screen
    // links to is not something a declaration settles.
    expect(ownerByWitness(everyone, download, 'http://bank.test/accounts/acc-1001/statement')).toBeNull();
  });

  it('names nobody when the screen carries no declared resource', () => {
    expect(ownerByWitness(everyone, download, 'http://bank.test/statements')).toBeNull();
  });

  it('reads a resource as a whole path segment, never as part of one', () => {
    expect(ownerByWitness(everyone, download, 'http://bank.test/accounts/acc-20011/statement')).toBeNull();
  });

  it('names nobody without a witness, or for an address that carries no reference', () => {
    expect(ownerByWitness(everyone, download, null)).toBeNull();
    expect(ownerByWitness(everyone, 'http://bank.test/api/statements/latest',
      'http://bank.test/accounts/acc-2001/statement')).toBeNull();
  });

  it('leaves a template to the declared-resource path it already has', () => {
    // One that also carries a literal reference, so the template is what refuses it and not
    // the absence of anything to read.
    expect(ownerByWitness(everyone, '/api/accounts/acc-2001/statements/{id}',
      'http://bank.test/accounts/acc-2001/statement')).toBeNull();
  });
});
