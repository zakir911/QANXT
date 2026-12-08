import { describe, it, expect } from 'vitest';
import { ADDRESS_NO_APPLICATION_SERVES, answersWithoutASession, inferRequiresAuthentication,
  PAGES_PROBED_FOR_PUBLIC_ACCESS, provesNothingAboutAccess,
  chooseIdentitiesToMapAs, IDENTITIES_MAPPED, IDENTITIES_SIGNED_IN,
  navigationShapesNotYetMapped } from '../src/discovery/classify.js';

/**
 * Which pages need a session, asked rather than assumed.
 *
 * `inferRequiresAuthentication` flagged every page in an authenticated crawl as protected.
 * Its comment claimed a page was treated as behind authentication if reaching it required a
 * session; the code established only that the crawl held one. On a university registry whose
 * password-reset page is public by design, the scan then reported "Protected data is served
 * to an unauthenticated caller" against it — a false positive on a page whose whole purpose
 * is to be reachable by somebody who cannot sign in.
 *
 * The probe is deliberately one-directional: it can clear the flag, never set it. Every
 * uncertain answer reads as protected, because calling a protected page public turns a real
 * finding into silence and calling a public page protected costs one dismissible finding.
 */
const answer = (over: Partial<{ status: number; url: string; body: string }> = {}) => ({
  status: 200, url: 'https://app.test/account/reset', body: '<h1>Reset your password</h1>', ...over
});

describe('answersWithoutASession', () => {
  it('accepts a 200 at the address asked for with no password field', () => {
    expect(answersWithoutASession(answer(), 'https://app.test/account/reset')).toBe(true);
  });

  it('refuses anything that is not a 2xx', () => {
    for (const status of [301, 302, 401, 403, 404, 500]) {
      expect(answersWithoutASession(answer({ status }), 'https://app.test/account/reset'))
        .toBe(false);
    }
  });

  it('refuses an answer that redirected to a different address', () => {
    // How most frameworks refuse an anonymous caller: 200, but at the sign-in page.
    expect(answersWithoutASession(
      answer({ url: 'https://app.test/sign-in' }), 'https://app.test/grades')).toBe(false);
  });

  it('refuses a body carrying a password field, whatever address it came back under', () => {
    // How the rest refuse one: the sign-in form rendered at 200 under the original address.
    const body = '<form><input name="u"><input type="password" name="p"></form>';
    expect(answersWithoutASession(
      answer({ url: 'https://app.test/grades', body }), 'https://app.test/grades')).toBe(false);
  });

  it('is not fooled by a tidied trailing slash or a dropped query', () => {
    expect(answersWithoutASession(
      answer({ url: 'https://app.test/account/reset/' }), 'https://app.test/account/reset'))
      .toBe(true);
    expect(answersWithoutASession(
      answer({ url: 'https://app.test/account/reset' }), 'https://app.test/account/reset?from=nav'))
      .toBe(true);
  });

  it('refuses an answer from another origin', () => {
    expect(answersWithoutASession(
      answer({ url: 'https://elsewhere.test/account/reset' }), 'https://app.test/account/reset'))
      .toBe(false);
  });

  it('refuses an unparseable address rather than guessing', () => {
    expect(answersWithoutASession(answer({ url: 'not-an-address' }), 'also-not-one')).toBe(false);
  });

  it('is bounded, so a large map does not cost a request per page without limit', () => {
    expect(PAGES_PROBED_FOR_PUBLIC_ACCESS).toBeGreaterThan(0);
    expect(PAGES_PROBED_FOR_PUBLIC_ACCESS).toBeLessThanOrEqual(200);
  });
});

describe('inferRequiresAuthentication, the crawl\'s first reading', () => {
  const capture = (hasPasswordField: boolean) => ({ hasPasswordField } as never);

  it('is false when the crawl held no session', () => {
    expect(inferRequiresAuthentication(capture(false), false)).toBe(false);
  });

  it('is true for a page reached with a session, which the probe may then clear', () => {
    expect(inferRequiresAuthentication(capture(false), true)).toBe(true);
  });

  it('is false for a page carrying a password field, which is the sign-in screen', () => {
    expect(inferRequiresAuthentication(capture(true), true)).toBe(false);
  });
});

/**
 * Which accounts the application is mapped as, when more are configured than will be used.
 *
 * Taking the first few off the list is the obvious thing and it is wrong. A navigation differs
 * by role, so two accounts holding the same role see the same menu and the second teaches
 * nothing the first did not.
 *
 * Measured on a university registry configured with four accounts — a lecturer (the one the
 * crawl signs in as), two students and a registrar. The first two of the remaining three were
 * both students. The pass ran correctly, reported "found no screen the primary account had not
 * already reached" twice, and never reached the registrar, who is the only account whose menu
 * carries the grade-override entry. The bound was doing its job; the choice was not.
 */
describe('choosing which accounts to map as', () => {
  const identity = (label: string, role?: string) => ({ label, ...(role ? { role } : {}) });

  it('prefers a distinct role over the next account on the list', () => {
    const chosen = chooseIdentitiesToMapAs([
      identity('student ahmed', 'student'),
      identity('student bako', 'student'),
      identity('registrar dlamini', 'registrar')
    ], 2);

    expect(chosen.map(c => c.label)).toEqual(['student ahmed', 'registrar dlamini']);
  });

  it('keeps the order the owner gave', () => {
    const chosen = chooseIdentitiesToMapAs([
      identity('a', 'viewer'), identity('b', 'admin'), identity('c', 'editor')
    ], 3);

    expect(chosen.map(c => c.label)).toEqual(['a', 'b', 'c']);
  });

  it('honours the bound', () => {
    const chosen = chooseIdentitiesToMapAs([
      identity('a', 'one'), identity('b', 'two'), identity('c', 'three'), identity('d', 'four')
    ], 2);

    expect(chosen).toHaveLength(2);
  });

  it('treats accounts with no role stated as distinct, because nothing says otherwise', () => {
    const chosen = chooseIdentitiesToMapAs([identity('a'), identity('b'), identity('c')], 3);

    expect(chosen).toHaveLength(3);
  });

  it('matches roles regardless of case or surrounding space', () => {
    const chosen = chooseIdentitiesToMapAs([
      identity('a', 'Student'), identity('b', ' student '), identity('c', 'registrar')
    ], 3);

    expect(chosen.map(c => c.label)).toEqual(['a', 'c']);
  });

  it('returns nothing when nothing is configured, which is the normal case', () => {
    expect(chooseIdentitiesToMapAs([])).toEqual([]);
  });

  it('maps as three accounts by default, enough for admin, standard and read-only', () => {
    expect(IDENTITIES_MAPPED).toBe(3);
  });
});

describe('a credential-free answer that proves nothing', () => {
  /**
   * The regression this exists to stop. A client-rendered application serves one shell for
   * every address and draws the screen in the browser, so GET /dashboard with no cookie
   * comes back 200, at the address asked for, with no password field in the markup — all
   * three of the things that otherwise mean the page is public.
   *
   * Measured on the lab bank: eight private routes, eight identical 598-byte answers, and
   * the probe cleared every one. The product then reported that a banking application
   * needs no session for anything, and the sign-out replay check lost every address it had.
   */
  const shell = '<!doctype html><div id="root"></div><script src="/app.js"></script>';

  it('is recognised when an address the application cannot route answers the same way', () => {
    expect(provesNothingAboutAccess(shell, shell)).toBe(true);
  });

  it('ignores surrounding whitespace, which a server may add or trim', () => {
    expect(provesNothingAboutAccess(`\n${shell}\n`, `  ${shell}  `)).toBe(true);
  });

  it('does not fire when the page answered with content of its own', () => {
    expect(provesNothingAboutAccess('<h1>Reset your password</h1>', shell)).toBe(false);
  });

  it('does not fire when the application refused the impossible address properly', () => {
    // null is "the probe got a non-2xx or an empty body", so the application routes and a
    // real page's 200 means what it says. This is the case defect 108 was about: a
    // password-reset page that is public by design must still be separated out.
    expect(provesNothingAboutAccess('<h1>Reset your password</h1>', null)).toBe(false);
    expect(provesNothingAboutAccess(shell, null)).toBe(false);
  });

  it('names an address no application could plausibly be serving', () => {
    expect(ADDRESS_NO_APPLICATION_SERVES.startsWith('/__qanxt-probe-')).toBe(true);
  });
});

/**
 * Whether an account's navigation differs, which is what the bound on accounts exists for.
 *
 * `chooseIdentitiesToMapAs` above picks one account per distinct role, and the role it cannot
 * see is the primary one's: it is handed the *additional* accounts only. On a retail banking
 * target whose primary account is a customer and whose list begins with a second customer,
 * that spent the first of three slots re-mapping the role already mapped. The second customer
 * reached seven screens no other account had — which reads like the mechanism working — and
 * all seven were that customer's own accounts, statements and interest pages, under four
 * route shapes every one of which was already mapped under the first customer's identifiers.
 *
 * The supervisor, the only account whose menu carries the back-office adjustment and freeze
 * controls, was fourth on the list and was never signed in as. Two planted defects live
 * behind those two controls.
 *
 * So the slot is spent on a navigation that offers a route shape nothing has mapped, and the
 * fixtures below are that run's own data.
 */
describe('whether mapping as an account is worth a slot', () => {
  /** The addresses the second customer's navigation offered, and the shapes already mapped. */
  const anotherCustomer = [
    '/accounts/{id}', '/accounts/{id}/statement', '/accounts/{id}/interest', '/accounts/{id}'
  ];
  const mappedAsTheFirstCustomer = new Set([
    '/', '/accounts', '/accounts/{id}', '/accounts/{id}/statement', '/accounts/{id}/interest',
    '/payments/transfer', '/transactions'
  ]);

  it('finds nothing new when an account offers its own records under shapes already mapped', () => {
    expect(navigationShapesNotYetMapped(anotherCustomer, mappedAsTheFirstCustomer)).toEqual([]);
  });

  it('finds the shape an account with a different menu offers', () => {
    const supervisor = [...anotherCustomer, '/admin', '/backoffice'];

    expect(navigationShapesNotYetMapped(supervisor, mappedAsTheFirstCustomer))
      .toEqual(['/admin', '/backoffice']);
  });

  it('reports each new shape once, however many addresses carry it', () => {
    const offered = ['/admin', '/admin', '/admin'];

    expect(navigationShapesNotYetMapped(offered, mappedAsTheFirstCustomer)).toEqual(['/admin']);
  });

  it('signs in as more accounts than it crawls as, or it cannot tell which differ', () => {
    expect(IDENTITIES_SIGNED_IN).toBeGreaterThan(IDENTITIES_MAPPED);
  });
});
