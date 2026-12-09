import { describe, expect, test } from 'vitest';
import {
  SIGN_OUT_SETTLE_MS, settledSignOut, sessionGate,
  type SignInObservation
} from '../src/browser/session.js';

/**
 * Discovery asks one question before it decides how to move through an application: does a
 * fresh page load keep the user signed in? "No" means the session lives in the page, so
 * every address loaded would come up as a signed-out shell, and discovery must move through
 * the application from inside instead — by its links and its router.
 *
 * That answer used to be decided by the first look at a probe tab, and "signed out" won on
 * sight. An application that paints its sign-in screen and then replaces it once it has
 * restored a token from storage therefore answered "no", and discovery stopped loading
 * addresses for the rest of the run. It reached only what it could click, and about one run
 * in ten published a whole application as three pages — which reads as a product that cannot
 * see an application, not as a flake.
 *
 * Two properties fix it, and both are asserted here: the answer is the state that HELD, not
 * the state that appeared; and the restrictive answer has to reproduce before it is believed.
 */
describe('a flash of the sign-in page is not an application that signs out on a load', () => {
  const at = (ms: number, signedOut: boolean): SignInObservation => ({ signedOut, at: ms });

  test('a sign-out that holds for the settle window is the answer', () => {
    const observations = [
      at(0, true), at(250, true), at(500, true), at(1000, true), at(1500, true), at(2000, true)
    ];

    expect(settledSignOut(observations)).toBe(true);
  });

  test('a session that holds for the settle window is the answer', () => {
    const observations = [
      at(0, false), at(250, false), at(1000, false), at(2100, false)
    ];

    expect(settledSignOut(observations)).toBe(false);
  });

  test('a sign-in screen replaced once the session is restored does not decide it', () => {
    // The shape that caused the defect: the probe tab shows the sign-in screen for the
    // first few hundred milliseconds, then the application reads its token and renders.
    const observations = [
      at(0, true), at(250, true), at(500, true),
      at(750, false), at(1000, false), at(2000, false), at(2800, false)
    ];

    expect(settledSignOut(observations)).toBe(false);
  });

  test('the probe does not stop watching at the flash, which is the whole defect', () => {
    // The loop asks after every look and stops at the first answer, so what matters is not
    // the verdict over the finished sequence but the verdict over each growing prefix. The
    // old code answered "signed out" at the first look; this asserts that no prefix up to
    // and including the flash gives an answer at all.
    const looks = [
      at(0, true), at(250, true), at(500, true),
      at(750, false), at(1000, false), at(2000, false), at(2800, false)
    ];

    const stoppedAfter = looks.findIndex((_, i) => settledSignOut(looks.slice(0, i + 1)) !== null);

    expect(stoppedAfter).toBeGreaterThanOrEqual(3, 'stopping at index 0-2 is answering from the flash');
    expect(settledSignOut(looks.slice(0, stoppedAfter + 1)))
      .toBe(false);
  });

  test('the settle clock restarts the moment the state changes', () => {
    // Signed out for long enough to settle, and then not. The old answer must not survive
    // the change: what counts is how long the CURRENT state has held.
    const settled = [at(0, true), at(1000, true), at(2500, true)];
    expect(settledSignOut(settled)).toBe(true);

    const changed = [...settled, at(2750, false)];
    expect(settledSignOut(changed)).toBeNull();
  });

  test('nothing is decided while the answer keeps changing', () => {
    const flapping = [
      at(0, true), at(250, false), at(500, true), at(750, false), at(1000, true), at(1250, false)
    ];

    // Unestablished, so the caller keeps the behaviour that worked before the check existed
    // and goes on loading addresses.
    expect(settledSignOut(flapping)).toBeNull();
  });

  test('one look decides nothing, however it reads', () => {
    expect(settledSignOut([at(0, true)])).toBeNull();
    expect(settledSignOut([at(0, false)])).toBeNull();
    expect(settledSignOut([])).toBeNull();
  });

  test('the window the probe watches for is longer than the settle it needs', () => {
    // The probe stops at max(SIGN_OUT_SETTLE_MS + 500, min(timeoutMs, 8000)). A navigation
    // timeout shorter than the settle window would otherwise end every watch before any
    // answer could hold, and every application would read as one that survives a load.
    const watched = (timeoutMs: number) => Math.max(SIGN_OUT_SETTLE_MS + 500, Math.min(timeoutMs, 8000));

    expect(watched(30_000)).toBeGreaterThan(SIGN_OUT_SETTLE_MS);
    expect(watched(1000)).toBeGreaterThan(SIGN_OUT_SETTLE_MS);
  });
});

describe('the gate believes "the session dies on a load" only when it reproduces', () => {
  const key = () => `test-${Math.random().toString(36).slice(2)}`;

  test('the restrictive answer has to be given twice', async () => {
    let asked = 0;
    const answer = await sessionGate.survivesLoad(key(), async () => { asked++; return false; });

    expect(answer).toBe(false);
    expect(asked, 'one transient "no" costs the whole map, so it is checked again').toBe(2);
  });

  test('a second look that disagrees keeps discovery loading addresses', async () => {
    const answers = [false, true];
    const answer = await sessionGate.survivesLoad(key(), async () => answers.shift()!);

    expect(answer).toBe(true);
    expect(answers).toHaveLength(0);
  });

  test('"the session survives" is taken on one look', async () => {
    let asked = 0;
    const answer = await sessionGate.survivesLoad(key(), async () => { asked++; return true; });

    expect(answer).toBe(true);
    expect(asked, 'the permissive answer is what an unestablished answer falls back to anyway').toBe(1);
  });

  test('the answer is remembered, so an application is asked once a run', async () => {
    const k = key();
    let asked = 0;
    const check = async () => { asked++; return true; };

    await sessionGate.survivesLoad(k, check);
    await sessionGate.survivesLoad(k, check);
    await sessionGate.survivesLoad(k, check);

    expect(asked).toBe(1);
  });

  test('a remembered "no" is not re-asked either', async () => {
    const k = key();
    let asked = 0;
    const check = async () => { asked++; return false; };

    await sessionGate.survivesLoad(k, check);
    expect(asked).toBe(2);

    expect(await sessionGate.survivesLoad(k, check)).toBe(false);
    expect(asked, 'two looks established it; a third run of the probe costs a tab load for nothing').toBe(2);
  });
});
