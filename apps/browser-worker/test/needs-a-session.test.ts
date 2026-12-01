import { describe, it, expect } from 'vitest';
import { answersWithoutASession, inferRequiresAuthentication, PAGES_PROBED_FOR_PUBLIC_ACCESS,
  chooseIdentitiesToMapAs, IDENTITIES_MAPPED } from '../src/discovery/classify.js';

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
