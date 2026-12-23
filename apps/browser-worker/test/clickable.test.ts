import { describe, expect, it, test } from 'vitest';
import { decide, endsSession, linkLooksMutating, looksMutating, type ClickCandidate } from '../src/discovery/clickable.js';

/**
 * The crawler cannot know what a button does before it presses it. These tests are the
 * whole argument for letting it press anything at all on a running application, so they are
 * written from the destructive direction first: the question is not "does it find the nav",
 * it is "what will it refuse to touch".
 */
const candidate = (overrides: Partial<ClickCandidate> = {}): ClickCandidate => ({
  index: 0, tagName: 'button', role: 'button', accessibleName: 'Users', type: '',
  href: '', inForm: false, formMethod: '', inNav: false, disabled: false,
  selector: 'button', ...overrides
});

describe('what the crawler refuses to click', () => {
  const destructive = [
    'Delete', 'Delete user', 'Remove account', 'Destroy', 'Erase all', 'Purge records',
    'Submit', 'Save changes', 'Apply', 'Confirm', 'Approve request', 'Reject',
    'Send invite', 'Email customer', 'Publish', 'Deploy to production',
    'Pay now', 'Purchase', 'Checkout', 'Refund', 'Transfer funds', 'Withdraw',
    'Create user', 'Add payee', 'Update settings', 'Edit profile', 'Rename',
    'Cancel subscription', 'Revoke token', 'Disable account', 'Reset password',
    'Upload document', 'Import CSV', 'Export', 'Sign out', 'Log out'
  ];

  it.each(destructive)('refuses "%s" in interactive mode', name => {
    const decision = decide(candidate({ accessibleName: name }), 'interactive', false);

    expect(decision.click).toBe(false);
    // Signing out has its own refusal, which holds even when state-changing clicks are allowed.
    expect(decision.reason).toMatch(endsSession({ accessibleName: name }) ? /signs out/ : /changes data/);
  });

  it('refuses a submit button even when it is named something harmless', () => {
    // The type is a fact; the label is a claim. A submit button labelled "Continue"
    // submits the form.
    const decision = decide(
      candidate({ accessibleName: 'Continue', type: 'submit' }), 'interactive', false);

    expect(decision.click).toBe(false);
    expect(decision.reason).toContain('submit');
  });

  it('refuses a reset button', () => {
    expect(decide(candidate({ accessibleName: 'Start over', type: 'reset' }), 'interactive', false)
      .click).toBe(false);
  });

  it('refuses an unnamed control inside a form', () => {
    // With no label there is nothing to judge it by, and inside a form the most likely
    // thing an unnamed control does is submit it.
    const decision = decide(
      candidate({ accessibleName: '', inForm: true }), 'interactive', false);

    expect(decision.click).toBe(false);
  });

  it('refuses an unnamed control anywhere in interactive mode', () => {
    expect(decide(candidate({ accessibleName: '' }), 'interactive', false).click).toBe(false);
  });

  it('refuses a disabled control', () => {
    expect(decide(candidate({ accessibleName: 'Users', disabled: true }), 'interactive', false)
      .click).toBe(false);
  });

  it('clicks nothing at all in links mode, however safe it looks', () => {
    expect(decide(candidate({ accessibleName: 'Users', inNav: true }), 'links', false).click)
      .toBe(false);
  });
});

describe('what the crawler will click', () => {
  it('clicks a navigation item that is not a link', () => {
    // The case this exists for: an admin sidebar built from buttons that call a router.
    const decision = decide(candidate({ accessibleName: 'Users', inNav: true }), 'navigation', false);

    expect(decision.click).toBe(true);
    expect(decision.reason).toContain('navigation');
  });

  it.each(['link', 'menuitem', 'tab', 'treeitem'])('clicks a role=%s control', role => {
    expect(decide(candidate({ role, accessibleName: 'Reports' }), 'navigation', false).click)
      .toBe(true);
  });

  it('clicks an inert-looking control in interactive mode but not navigation mode', () => {
    const control = candidate({ accessibleName: 'Show details' });

    expect(decide(control, 'navigation', false).click).toBe(false);
    expect(decide(control, 'interactive', false).click).toBe(true);
  });

  it('leaves ordinary links to the link follower rather than clicking them twice', () => {
    const decision = decide(
      candidate({ tagName: 'a', href: 'https://site.test/users', accessibleName: 'Users' }),
      'interactive', false);

    expect(decision.click).toBe(false);
    expect(decision.reason).toContain('already followed');
  });

  it('clicks navigation even inside a form, because nav does live in forms', () => {
    expect(decide(
      candidate({ accessibleName: 'Next page', inForm: true, inNav: true }), 'navigation', false)
      .click).toBe(true);
  });
});

describe('the state-changing escape hatch', () => {
  it('is off by default, so a delete button is refused', () => {
    expect(decide(candidate({ accessibleName: 'Delete user' }), 'interactive', false).click)
      .toBe(false);
  });

  it('permits a submit only when explicitly turned on', () => {
    const submit = candidate({ accessibleName: 'Save', type: 'submit' });

    expect(decide(submit, 'interactive', false).click).toBe(false);
    expect(decide(submit, 'interactive', true).click).toBe(true);
  });

  it('still refuses a disabled control even when state changes are permitted', () => {
    expect(decide(candidate({ accessibleName: 'Delete', disabled: true }), 'interactive', true)
      .click).toBe(false);
  });

  it('still clicks nothing in links mode even when state changes are permitted', () => {
    expect(decide(candidate({ accessibleName: 'Users', inNav: true }), 'links', true).click)
      .toBe(false);
  });
});

describe('matching a verb without catching a noun', () => {
  it.each(['Payments', 'Payees', 'Addresses', 'Editorial', 'Savings accounts', 'Sender report'])(
    'does not treat "%s" as mutating', name => {
      // Substring matching would skip every one of these: "pay" in Payments, "add" in
      // Addresses, "edit" in Editorial, "save" in Savings, "send" in Sender. Those are
      // ordinary nav items on a banking admin and skipping them defeats the point.
      expect(looksMutating(name)).toBe(false);
    });

  it.each(['Pay', 'Pay now', 'Add payee', 'Edit profile', 'Save', 'Send message'])(
    'still catches "%s"', name => {
      expect(looksMutating(name)).toBe(true);
    });

  it('is case insensitive', () => {
    expect(looksMutating('DELETE USER')).toBe(true);
    expect(looksMutating('delete user')).toBe(true);
  });

  it('treats an empty name as not mutating, so emptiness is judged elsewhere', () => {
    expect(looksMutating('')).toBe(false);
    expect(looksMutating('   ')).toBe(false);
  });
});

describe('an unrecognised mode', () => {
  it.each(['', 'LINKS', 'aggressive', 'undefined'])(
    'treats "%s" as links and clicks nothing', mode => {
      // The column was added with a default of "" before it was corrected, and an empty
      // string is not "links". Without this, a migration alone would have upgraded every
      // existing application from following links to clicking controls.
      const decision = decide(
        candidate({ accessibleName: 'Users', inNav: true }),
        mode as never,
        false);

      expect(decision.click).toBe(false);
    });

  it('still clicks nothing on an unrecognised mode even with state changes permitted', () => {
    expect(decide(candidate({ accessibleName: 'Users', inNav: true }), '' as never, true).click)
      .toBe(false);
  });
});

/**
 * Following a link is not free of consequence on an application that changes state through
 * links. A crawl of a permit register — mapping pages, following links, clicking nothing —
 * approved all three permits in it. `decide` already knew the word "approve"; it handed
 * anchors to link following, and link following tested nothing.
 */
describe('linkLooksMutating', () => {
  const mutating = (name: string, url: string) => linkLooksMutating(name, url);

  describe('the password-reset screen is a screen, not an act', () => {
    /**
     * `reset` sits in the list of words that act the moment a link is opened, whose premise
     * is that none of them is a common way to name a screen. "Reset your password" is one of
     * the most common screen names there is, and refusing it cost the whole reset flow:
     * `/account/reset` went unmapped on a target whose reset tokens turn out to be
     * sequential.
     *
     * So a password reset falls through to the structural test — does the link address a
     * record — rather than being refused on the word. These tests pin both sides of that,
     * because the narrowing is only safe if the structural test still catches the act.
     */
    it('a reset link that addresses nothing is followed', () => {
      expect(mutating('Forgotten your password?', 'https://app.test/account/reset')).toBe(false);
      expect(mutating('Reset your password', 'https://app.test/password/reset')).toBe(false);
      expect(mutating('Password reset', 'https://app.test/auth/reset-password')).toBe(false);
      expect(mutating('Recover your password', 'https://app.test/recover')).toBe(false);
      expect(mutating('Change your password', 'https://app.test/account/password')).toBe(false);
    });

    it('a reset link that addresses a record is still refused', () => {
      // The hole the narrowing could have opened. An administrator's "reset this user's
      // password" link acts on arrival and names the user it acts on.
      expect(mutating('Reset password', 'https://app.test/users/42/reset-password')).toBe(true);
      expect(mutating('Reset password', 'https://app.test/admin/reset?userId=42')).toBe(true);
      expect(mutating('Reset', 'https://app.test/accounts/1001/password/reset')).toBe(true);
    });

    it('reset without a credential word is refused as before', () => {
      // The pairing is what identifies the screen. "Reset" on its own is "reset the counter",
      // "reset to defaults", "reset this device" at least as often.
      expect(mutating('Reset', 'https://app.test/settings/reset')).toBe(true);
      expect(mutating('Reset the dashboard', 'https://app.test/dashboard/reset')).toBe(true);
      expect(mutating('Restore defaults', 'https://app.test/settings/restore')).toBe(true);
    });

    it('the other words that act on arrival are untouched', () => {
      // Nothing else moved, which is the point of making the exception narrow.
      expect(mutating('Sign out', 'https://app.test/sign-out')).toBe(true);
      expect(mutating('Delete all', 'https://app.test/records/delete')).toBe(true);
      expect(mutating('Unsubscribe', 'https://app.test/unsubscribe')).toBe(true);
      expect(mutating('Clear basket', 'https://app.test/basket/clear')).toBe(true);
      // Even when a password is mentioned beside them, because the exception requires a
      // reset-shaped verb and not merely the word "password".
      expect(mutating('Delete my password vault', 'https://app.test/vault/delete')).toBe(true);
    });
  });
  const inNav = (name: string, url: string) => linkLooksMutating(name, url, true);

  it('refuses the link that approved every permit in a register', () => {
    expect(mutating('Approve', 'http://127.0.0.1:4700/approve.asp?id=1')).toBe(true);
  });

  it('reads the path when the link has no text of its own', () => {
    expect(mutating('', 'http://host/permits/1/revoke')).toBe(true);
    expect(mutating('', 'http://host/approve.asp?id=2')).toBe(true);
    expect(mutating('', 'http://host/api/v1/orders/9/cancel')).toBe(true);
  });

  it('reads a hyphenated or dotted path as words', () => {
    expect(mutating('', 'http://host/admin/delete-user')).toBe(true);
    expect(mutating('', 'http://host/invoice.remove.do')).toBe(true);
  });

  it('follows an ordinary page whose path merely contains those letters', () => {
    // The word-boundary rule in looksMutating is what makes these safe to follow, and it
    // is the reason this is tested rather than assumed: "payments" contains "pay".
    expect(mutating('Payments', 'http://host/payments')).toBe(false);
    expect(mutating('Saved searches', 'http://host/saved-searches')).toBe(false);
    expect(mutating('Address book', 'http://host/addresses')).toBe(false);
    expect(mutating('Permit register', 'http://host/list.asp')).toBe(false);
  });

  /**
   * A query string carries values, not intent. Refusing on it would stop the crawl reading
   * a filtered list, which is a page like any other.
   */
  it('does not read intent out of a query string', () => {
    expect(mutating('Cancelled orders', 'http://host/orders?status=cancelled')).toBe(false);
    expect(mutating('Search', 'http://host/search.asp?term=delete')).toBe(false);
    expect(mutating('', 'http://host/view.asp?next=/approve.asp')).toBe(false);
  });

  /**
   * The three regressions the word-list versions of this guard caused, kept as tests
   * because each was worse than the bug: applying a button vocabulary to links refused a
   * permit register's "New application", a banking application's "Fund transfer", and five
   * form-lab routes named "Checkout", "Save a draft", "Save a preference", "Transfer
   * money" and an upload. Every one of them only ever opened a form.
   */
  it('follows a link that opens a screen rather than making the change', () => {
    expect(mutating('New application', 'http://host/new.asp')).toBe(false);
    expect(mutating('Fund transfer', 'http://host/app/transfer')).toBe(false);
    expect(mutating('Checkout', 'http://host/checkout')).toBe(false);
    expect(mutating('Save a draft', 'http://host/client-silent-discard')).toBe(false);
    expect(mutating('Transfer money', 'http://host/duplicate-submit')).toBe(false);
    expect(mutating('Upload a document', 'http://host/file-upload')).toBe(false);
  });

  /**
   * What separates the two is not vocabulary, it is whether the link addresses something.
   * A link that performs an act acts on a record and carries its identifier.
   */
  it('refuses the same words once the link names a record', () => {
    expect(mutating('Pay', 'http://host/invoices/5/pay')).toBe(true);
    expect(mutating('Submit', 'http://host/orders/99/submit')).toBe(true);
    expect(mutating('Edit', 'http://host/profile/5/edit')).toBe(true);
    expect(mutating('Upload', 'http://host/permits/upload?id=7')).toBe(true);
  });

  /**
   * And some words complete the act on arrival with nothing to act on. Those are refused
   * whatever the link addresses, because "Clear basket" and "Reset" do it to everything.
   */
  it('refuses a word that acts on arrival even with no record named', () => {
    expect(mutating('Clear basket', 'http://host/cart/clear')).toBe(true);
    expect(mutating('Reset', 'http://host/admin/reset')).toBe(true);
    expect(mutating('Delete all', 'http://host/admin/delete-all')).toBe(true);
    expect(mutating('Archive', 'http://host/mail/archive')).toBe(true);
  });

  it('does not read a page number or a filter as a record', () => {
    expect(mutating('Save', 'http://host/drafts/save?page=2')).toBe(false);
    expect(mutating('Export', 'http://host/reports/export?format=csv&from=2026-01-01')).toBe(false);
  });

  it('refuses a sign-out link, which ends the crawl rather than changing a record', () => {
    expect(mutating('Sign out', 'http://host/auth/sign-out')).toBe(true);
    expect(mutating('', 'http://host/logout')).toBe(true);
  });

  /**
   * The second over-block, and the one that showed a word list cannot settle this: a
   * banking application's navigation carried "Fund transfer", which reads exactly like
   * "Approve" to a matcher and is the name of a screen. Refusing it took the transfer page
   * and its four-field form out of the crawl entirely.
   *
   * A region whose job is to move you around is structural evidence, and it needs no
   * vocabulary at all.
   */
  it('follows a mutating-sounding link that lives in a navigation region', () => {
    // A region whose job is to move you around is a second, independent reason to follow,
    // and it covers the case the structural rule alone does not: a navigation link that
    // does name a record, such as "Edit profile" pointing at /profile/5/edit.
    expect(mutating('Edit profile', 'http://host/profile/5/edit')).toBe(true);
    expect(inNav('Edit profile', 'http://host/profile/5/edit')).toBe(false);
    expect(inNav('Payments and transfers', 'http://host/app/payments')).toBe(false);
  });

  /**
   * Except signing out, which is in navigation on almost every application. It changes no
   * record; it ends the crawl's session, and everything mapped after it is a signed-out
   * shell.
   */
  it('refuses an act-on-arrival link even in a navigation region', () => {
    expect(inNav('Archive', 'http://host/mail/archive')).toBe(true);
    expect(inNav('Clear', 'http://host/cart/clear')).toBe(true);
  });

  it('refuses a sign-out link even in a navigation region', () => {
    expect(inNav('Sign out', 'http://host/auth/sign-out')).toBe(true);
    expect(inNav('Log out', 'http://host/logout')).toBe(true);
    expect(inNav('Unsubscribe', 'http://host/prefs/unsubscribe')).toBe(true);
  });

  it('still refuses a per-record action link outside a navigation region', () => {
    expect(mutating('Approve', 'http://host/approve.asp?id=1')).toBe(true);
    expect(mutating('Delete', 'http://host/permits/1/delete')).toBe(true);
  });

  it('copes with a relative or malformed URL rather than throwing', () => {
    expect(mutating('', '/permits/approve')).toBe(true);
    expect(mutating('', 'not a url at all')).toBe(false);
  });
});


/**
 * A wizard spread across addresses, which nothing could reach.
 *
 * `<form method="get">` with a hidden `step`, a Continue button, the next step served at
 * `?step=2`. HTTP defines GET as safe and that is *why* applications advance a wizard with
 * one. Pressing Continue is the only way in: the Back links that lead to the later steps
 * exist only on those steps, so without it the second and third steps of a payment flow are
 * unreachable and a three-screen flow looks like one screen.
 *
 * Measured on a retail banking target: step one at /payments/transfer was mapped, steps two
 * and three were not, and seventeen of its thirty-four planted defects live behind them.
 *
 * The refusals below are the reason this is narrow rather than a general "press the submit".
 */
describe('a submit button in a GET form', () => {
  const continueButton = (overrides: Partial<ClickCandidate> = {}) => candidate({
    accessibleName: 'Continue', type: 'submit', inForm: true, formMethod: 'get', ...overrides
  });

  it('is pressed, because a GET form is navigation', () => {
    const decision = decide(continueButton(), 'navigation', false);

    expect(decision.click).toBe(true);
    expect(decision.reason).toContain('GET form');
  });

  it('is still refused when the form posts', () => {
    expect(decide(continueButton({ formMethod: 'post' }), 'navigation', false).click).toBe(false);
  });

  it('is refused when its own label says it changes something', () => {
    // A legacy target in this same lab changes state on a GET, and the words on the control
    // are what stops discovery approving its permits while mapping them. The application's
    // own language outranks the verb.
    for (const label of ['Pay now', 'Approve request', 'Delete', 'Transfer funds', 'Confirm']) {
      expect(decide(continueButton({ accessibleName: label }), 'navigation', false).click)
        .toBe(false);
    }
  });

  it('is refused when it is a reset rather than a submit', () => {
    expect(decide(continueButton({ type: 'reset' }), 'navigation', false).click).toBe(false);
  });

  it('is refused when the form method is not stated at all', () => {
    // '' means the control is not in a form as far as the extractor could tell. Treating an
    // unknown method as GET would press every submit on the page.
    expect(decide(continueButton({ formMethod: '' }), 'navigation', false).click).toBe(false);
  });

  it('is still refused while the crawl is following links only', () => {
    expect(decide(continueButton(), 'links-only' as never, false).click).toBe(false);
  });
});

describe('signing out is never pressed, whatever is authorised', () => {
  test.each(['Sign out', 'Log out', 'Logout', 'sign-out now', 'Log off'])('"%s" is refused with state-changing clicks authorised', name => {
    const d = decide(candidate({ accessibleName: name, type: 'submit', inForm: true, formMethod: 'post' }), 'interactive', true);
    expect(d.click).toBe(false);
    expect(d.reason).toMatch(/signs out/);
  });
  test('a button with other words in a form posting to /logout is refused too', () => {
    const d = decide(candidate({ accessibleName: 'Exit', type: 'submit', inForm: true, formMethod: 'post', formAction: '/account/logout' }), 'interactive', true);
    expect(d.click).toBe(false);
  });
  test('the paired control: a submit in an ordinary form is still pressed when authorised', () => {
    expect(decide(candidate({ accessibleName: 'Import', type: 'submit', inForm: true, formMethod: 'post', formAction: '/api/import' }), 'interactive', true).click).toBe(true);
    // Words containing the letters are not the phrase.
    expect(endsSession({ accessibleName: 'Blogout archive', formAction: '/catalogue' })).toBe(false);
    expect(endsSession({ accessibleName: 'Go', formAction: '/blogs/logouts-explained' })).toBe(false);
    expect(endsSession({ accessibleName: 'Go', formAction: '/articles/whylogout' })).toBe(false);
  });
});

