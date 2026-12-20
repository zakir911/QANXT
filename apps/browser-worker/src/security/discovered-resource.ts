/**
 * The record a check can treat as the owning identity's, taken from what discovery reached.
 *
 * ## Why this is needed
 *
 * `authz.bola` compares what an identity can read against what a stranger can read, so it
 * has to be pointed at a record the first identity owns. Without one it says so and stops,
 * which is the right answer and not a pass.
 *
 * Nothing ever supplied one. Every scan driver in this project declares identities as
 * label, username, password and role, because that is what signing in needs — so the check
 * that exists to find an IDOR reported "give the identity a resourceId it owns" on every
 * target of every run, and the planted IDOR sat there untested.
 *
 * ## Why the sample URL is a legitimate answer
 *
 * Discovery walks the application *signed in as an identity*. Every address it recorded is
 * an address that identity reached and was shown. So the concrete identifier in a sample
 * URL is, by construction, a record available to the identity the crawl ran as — which is
 * what the check needs. It is weaker than a record created for the test and declared, and it
 * is far better than nothing: the alternative is a check that never runs.
 *
 * It is derived, not assumed, and a declared resourceId always wins. A caller that knows
 * which record belongs to whom is a better authority than a crawl.
 */

/**
 * The identifier a template's placeholder stood for in one concrete address.
 *
 * Compares the two by path segment, which is what makes it safe: a template segment holding
 * a placeholder is matched against the sample's segment in the same position, and nothing
 * else is read. A sample that does not line up with the template segment for segment yields
 * nothing rather than a guess.
 *
 * @param template e.g. "/api/shipments/{id}" or "/shipments/:id"
 * @param sample   e.g. "http://host/api/shipments/shp-0008" or the path alone
 * @returns the identifier, or null when it cannot be read off cleanly
 */
export function identifierFromSample(template: string, sample: string | null | undefined): string | null {
  if (!template || !sample) return null;

  const placeholder = /^(\{[^}]*\}|:[^/]+)$/;
  if (!placeholder.test(template.split('/').find(s => placeholder.test(s)) ?? '')) return null;

  const pathOf = (value: string) => {
    try {
      return new URL(value).pathname;
    } catch {
      return value.split('?')[0] ?? value;
    }
  };

  const wanted = (template.split('?')[0] ?? '').split('/').filter(s => s.length > 0);
  const given = (pathOf(sample) ?? '').split('/').filter(s => s.length > 0);
  if (wanted.length !== given.length) return null;

  let found: string | null = null;
  for (let i = 0; i < wanted.length; i++) {
    const expected = wanted[i] ?? '';
    const actual = given[i] ?? '';
    if (placeholder.test(expected)) {
      // More than one placeholder and it is no longer clear which record is "the" record.
      if (found !== null) return null;
      found = actual;
      continue;
    }
    // A literal segment that does not match means this sample is not an instance of this
    // template, whatever else lines up.
    if (expected.toLowerCase() !== actual.toLowerCase()) return null;
  }

  if (found === null || found.length === 0) return null;
  // A placeholder that matched another placeholder establishes nothing.
  if (placeholder.test(found)) return null;
  return found;
}

/**
 * Patterns for a path segment that is a record's reference rather than a word somebody chose
 * for a route. The engine's `templateFromLiteral` uses the same list, and the API's surface
 * builder the same rule, so the three agree on what counts as an identifier.
 */
const LOOKS_LIKE_AN_IDENTIFIER = [
  /^\d+$/,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^[0-9a-f]{16,}$/i,
  /^[A-Za-z]{1,6}(?:[-_]\d+)+$/,
  /^[A-Za-z]{0,4}\d{2,}[A-Za-z0-9]*$/
];

const segmentsOf = (value: string): string[] => {
  let path = value;
  try {
    path = new URL(value).pathname;
  } catch {
    path = value.split('?')[0] ?? value;
  }
  return path.split('/').filter(s => s.length > 0);
};

export interface WitnessedOwnership<T> {
  owner: T;
  /** The literal reference the endpoint carries, which is the owner's record. */
  resourceId: string;
  /** The declared resource of the owner that the witness screen names. */
  ownersResource: string;
}

/**
 * Whose record a literal address is, read off the screen it was found on.
 *
 * A statement download, `/api/statements/stm-2001-11/download`, names a statement and no
 * account, so no declared resource can be substituted into it: the owner's account id there
 * asks for a statement that does not exist and the check answers "the owner could not read
 * their own resource". But the screen that linked to it was `/accounts/acc-2001/statement`,
 * and acc-2001 is a resource one identity was declared to own. A link on the owner's own
 * record, to a record under it, is the owner's — which is the same reasoning a person testing
 * by hand uses, and it is grounded in a declaration rather than in where the crawl happened
 * to be.
 *
 * Nothing is returned unless exactly one identity's declared resource appears, as a whole
 * path segment, on the witness screen, and the address itself carries a literal reference.
 * Two identities sharing a resource, or a witness naming none, is not an ownership.
 */
/**
 * Every reference an identity was declared to own.
 *
 * One account usually owns records of more than one kind: on the demo bank a customer owns an
 * account, acc-1001, and is a customer, cus-1, and `/api/customers/{id}/payees` takes the
 * second. A single resourceId could name only one, so an object-level read keyed by the other
 * could not be asked at all. Several are written as one value separated by commas, which keeps
 * the configuration a string everywhere it already travels; the first is the primary one.
 */
export function referencesOf(identity: { resourceId?: string | null; references?: readonly string[] }): string[] {
  if (identity.references && identity.references.length > 0) return [...identity.references];
  return [...new Set((identity.resourceId ?? '').split(',').map(r => r.trim()).filter(r => r.length > 0))];
}

export function ownerByWitness<T extends { resourceId?: string | null; references?: readonly string[] }>(
  identities: readonly T[],
  address: string,
  witnessUrl: string | null | undefined
): WitnessedOwnership<T> | null {
  if (!witnessUrl || !address || /\{[^}]*\}/.test(address)) return null;

  const segments = segmentsOf(address);
  // From the end, as the engine templates: the last reference is the record addressed.
  let resourceId: string | null = null;
  for (let i = segments.length - 1; i >= 1; i--) {
    const segment = segments[i] ?? '';
    if (LOOKS_LIKE_AN_IDENTIFIER.some(p => p.test(segment))) { resourceId = segment; break; }
  }
  if (!resourceId) return null;

  const onWitness = new Set(segmentsOf(witnessUrl).map(s => s.toLowerCase()));
  const onScreen = (i: T) => referencesOf(i).filter(r => onWitness.has(r.toLowerCase()));
  const named = identities.filter(i => onScreen(i).length > 0);
  const resources = new Set(named.flatMap(i => onScreen(i).map(r => r.toLowerCase())));
  if (resources.size !== 1) return null;
  // The owner of that resource, and only an unambiguous one.
  if (named.length !== 1) return null;

  const owner = named[0]!;
  return { owner, resourceId, ownersResource: onScreen(owner)[0]! };
}
