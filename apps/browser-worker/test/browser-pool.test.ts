import { describe, expect, test } from 'vitest';
import { BrowserPool, hasDisplay } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';

function pool(workerHeadless: boolean, screen: boolean) {
  const lines: string[] = [];
  const logger = new Logger('debug', {}, line => lines.push(line));
  return { pool: new BrowserPool(workerHeadless, logger, () => screen), lines };
}

describe('watching a run in a browser window', () => {
  test('a run that asks to be watched opens a window on a worker with a screen', () => {
    expect(pool(true, true).pool.resolveHeadless(true)).toBe(false);
  });

  test('a run that does not ask stays headless', () => {
    expect(pool(true, true).pool.resolveHeadless(false)).toBe(true);
    expect(pool(true, true).pool.resolveHeadless(undefined)).toBe(true);
  });

  test('WORKER_HEADLESS=false still shows every job, as before', () => {
    expect(pool(false, true).pool.resolveHeadless(false)).toBe(false);
  });

  test('without a screen the run goes ahead headless and says so once', () => {
    const { pool: p, lines } = pool(true, false);
    expect(p.resolveHeadless(true)).toBe(true);
    expect(p.resolveHeadless(true)).toBe(true);
    expect(lines.filter(l => l.includes('has no screen'))).toHaveLength(1);
  });
});

describe('hasDisplay', () => {
  test('macOS and Windows have a desktop', () => {
    expect(hasDisplay('darwin', {})).toBe(true);
    expect(hasDisplay('win32', {})).toBe(true);
  });

  test('Linux has one only under X11 or Wayland', () => {
    expect(hasDisplay('linux', {})).toBe(false);
    expect(hasDisplay('linux', { DISPLAY: ':0' })).toBe(true);
    expect(hasDisplay('linux', { WAYLAND_DISPLAY: 'wayland-0' })).toBe(true);
  });
});

/**
 * Releasing Playwright's trace scratch.
 *
 * A trace's screenshots and DOM snapshots go into a directory that belongs to the browser
 * process and is shared by all of its contexts. It is removed when the browser closes, not
 * when a context does, and a trace that is discarded rather than saved still leaves its
 * blobs there. Measured on this project's own lab: a 6,372-test run left 45 such
 * directories totalling 13GB, one of them 11GB, on top of the 13GB the run meant to keep.
 * The disk filled and every browser-backed test after that failed with
 * ERR_INSUFFICIENT_RESOURCES — including, while this was being diagnosed, the suite that
 * tests the oracles.
 *
 * Driven against real browsers, because the claim is that a browser process goes away and
 * nothing short of one would show that.
 */
describe('a browser does not serve a whole run', () => {
  const logger = new Logger('debug', {}, () => {});

  test('a fresh browser replaces one that has served its allowance', async () => {
    const p = new BrowserPool(true, logger, () => false, 2);
    try {
      const first = await p.acquire('chromium');
      // Two contexts is the allowance; the third request must not come from this browser.
      const a = await p.createContext('chromium', { defaultTimeoutMs: 1000, navigationTimeoutMs: 5000 });
      const b = await p.createContext('chromium', { defaultTimeoutMs: 1000, navigationTimeoutMs: 5000 });
      const second = await p.acquire('chromium');

      expect(second).not.toBe(first);
      // The old one is still alive, because contexts are still open on it: closing it here
      // would close them underneath the tests using them.
      expect(first.isConnected()).toBe(true);

      await a.close();
      await b.close();
      // And once they are gone it closes itself, which is what frees the scratch.
      const freed = await Promise.race([
        new Promise<boolean>(resolve => first.on('disconnected', () => resolve(true))),
        new Promise<boolean>(resolve => setTimeout(() => resolve(false), 15_000))
      ]);
      expect(freed).toBe(true);
      expect(first.isConnected()).toBe(false);
      expect(second.isConnected()).toBe(true);
    } finally {
      await p.close().catch(() => undefined);
    }
  }, 90_000);

  test('a browser inside its allowance is reused, so the launch cost is not paid per test', async () => {
    const p = new BrowserPool(true, logger, () => false, 50);
    try {
      const first = await p.acquire('chromium');
      const context = await p.createContext('chromium', { defaultTimeoutMs: 1000, navigationTimeoutMs: 5000 });
      expect(await p.acquire('chromium')).toBe(first);
      await context.close();
    } finally {
      await p.close().catch(() => undefined);
    }
  }, 90_000);

  test('the browser that replaced a retired one is still the pool\'s after the retired one closes', async () => {
    // Found by the soak of 2026-12-22: ten browsers alive after four rounds, one more per
    // round. The `disconnected` handler removed the pool entry by key, so when the retired
    // browser finally closed, its event evicted the browser that had replaced it. That one
    // was then in neither the pool nor the retiring set, nothing would ever close it, and the
    // next request launched a third.
    // An allowance of two, so the replacement has room left when the pool is asked again: with
    // one, the next request would retire it correctly and the test could not tell the two apart.
    const p = new BrowserPool(true, logger, () => false, 2);
    const options = { defaultTimeoutMs: 1000, navigationTimeoutMs: 5000 };
    try {
      const first = await p.acquire('chromium');
      const a = await p.createContext('chromium', options);
      const b = await p.createContext('chromium', options);
      const c = await p.createContext('chromium', options);
      const second = c.browser()!;
      expect(second).not.toBe(first);

      const firstClosed = new Promise<void>(resolve => first.on('disconnected', () => resolve()));
      await a.close();
      await b.close();
      await firstClosed;
      await new Promise(resolve => setTimeout(resolve, 100));

      // The replacement is still the one the pool hands out: no third browser.
      expect(await p.acquire('chromium')).toBe(second);
      await c.close();
    } finally {
      await p.close().catch(() => undefined);
    }
  }, 90_000);

  test('two requests arriving together with no browser launch one, not two', async () => {
    // Defect 243: both awaited a launch, the second overwrote the first, and the first was
    // never closed. Every context must come from a browser the pool still owns.
    const p = new BrowserPool(true, logger, () => false, 10);
    const options = { defaultTimeoutMs: 1000, navigationTimeoutMs: 5000 };
    try {
      const [a, b] = await Promise.all([
        p.createContext('chromium', options),
        p.createContext('chromium', options)
      ]);
      expect(a.browser()).toBe(b.browser());
      expect(await p.acquire('chromium')).toBe(a.browser());
      await a.close();
      await b.close();
    } finally {
      await p.close().catch(() => undefined);
    }
  }, 90_000);

  test('closing the pool closes a retired browser too', async () => {
    // A retired browser waiting on a context leaked by a crashed test must not outlive
    // the pool, still holding its scratch.
    const p = new BrowserPool(true, logger, () => false, 1);
    const first = await p.acquire('chromium');
    const leaked = await p.createContext('chromium', { defaultTimeoutMs: 1000, navigationTimeoutMs: 5000 });
    await p.acquire('chromium');
    expect(first.isConnected()).toBe(true);

    await p.close();

    expect(first.isConnected()).toBe(false);
    void leaked;
  }, 90_000);
});

/**
 * A browser retired while another execution is still about to create on it.
 *
 * Found by the product's own verification run of 2026-12-07. `RLS-003` compares two runs
 * against the same broken deployment and requires nothing to have moved; it reported "1 that
 * used to fail now pass", and the test that moved had gone from `Error` to `Passed` with this
 * message:
 *
 *   browser.newContext: Protocol error (Browser.setDownloadBehavior):
 *   Failed to find browser context for id 10891FC7E490C95E331AC6E955A9FC71
 *
 * Not a test failure and not the planted fault, which only removes a field from the accounts
 * API: an infrastructure error that the comparison then read as a real movement. The shape of
 * the message matters — the browser is alive and answering, and does not own a context
 * Playwright had just made on it, which is what a browser closing underneath a creation looks
 * like.
 *
 * The race: `acquire` decided a browser still had allowance, and `createContext` spent that
 * allowance afterwards. Between those two, a second execution could read the same allowance as
 * unspent, take the same browser, tip the count over, and retire it. Retirement then asked
 * whether the browser held any contexts — and a caller that has not reached `newContext` yet
 * holds none — so it closed.
 *
 * Driven through a stub browser, because the claim is about the pool's accounting and ordering
 * rather than about Chromium. A real browser would make the interleaving a matter of luck.
 */
describe('retiring a browser that another execution is still using', () => {
  /** Enough of Playwright's Browser for the pool's accounting. */
  function stubBrowser() {
    const contexts: object[] = [];
    const listeners: (() => void)[] = [];
    let connected = true;
    let closed = 0;
    return {
      browser: {
        isConnected: () => connected,
        contexts: () => contexts,
        // The pool listens for a browser dropping out from under it.
        on: (event: string, handler: () => void) => {
          if (event === 'disconnected') listeners.push(handler);
        },
        close: async () => { closed++; connected = false; listeners.forEach(h => h()); },
        newContext: async () => {
          if (!connected) throw new Error('Protocol error: Failed to find browser context');
          const context = {
            setDefaultTimeout() {}, setDefaultNavigationTimeout() {}
          };
          contexts.push(context);
          return context;
        }
      },
      get closed() { return closed; },
      get contextCount() { return contexts.length; }
    };
  }

  /** A pool whose launches hand back stubs, with an allowance of one context per browser. */
  function stubbedPool(stubs: ReturnType<typeof stubBrowser>[]) {
    const logger = new Logger('debug', {}, () => {});
    const p = new BrowserPool(true, logger, () => false, 1);
    let next = 0;
    // The one seam that would otherwise need a real Chromium.
    (p as unknown as { engineFor: () => unknown }).engineFor = () => ({
      launch: async () => stubs[next++]!.browser
    });
    return p;
  }

  test('a browser is not retired out from under a creation that has not finished', async () => {
    // The original bug, and it needs the creation to be genuinely suspended.
    //
    // Found by mutation: the first version of this test awaited the first context before
    // starting the second, so by then the browser held one and retirement waited for that
    // reason alone. Removing the in-flight guard — the whole fix — left it passing. A test
    // that names a race and never interleaves is a test of nothing.
    const first = stubBrowser();
    const second = stubBrowser();
    const p = stubbedPool([first, second]);

    // The first creation is held inside `newContext`, which is exactly where the real one was:
    // past `acquire`, so the allowance is spent, and holding no context yet.
    let release = () => {};
    const held = new Promise<void>(resolve => { release = () => resolve(); });
    const realNewContext = first.browser.newContext;
    let heldOnce = false;
    first.browser.newContext = async () => {
      // Only the first creation is suspended. Holding every call on this browser would
      // deadlock the test rather than interleave it.
      if (!heldOnce) { heldOnce = true; await held; }
      return realNewContext();
    };

    const a = p.createContext('chromium', { defaultTimeoutMs: 1, navigationTimeoutMs: 1 });
    // Let `acquire` and the suspended `newContext` run up to the hold.
    await new Promise(resolve => setImmediate(resolve));
    expect(first.contextCount).toBe(0);

    // The second creation finds the allowance spent and retires the first browser. Its
    // retirement poll runs now, while the first browser holds no context and one is being
    // made on it.
    const b = await p.createContext('chromium', { defaultTimeoutMs: 1, navigationTimeoutMs: 1 });
    expect(b).toBeTruthy();
    await new Promise(resolve => setImmediate(resolve));

    // Without the in-flight guard the browser is closed here, and the held creation then
    // fails the way the verification run did.
    expect(first.closed).toBe(0);

    release();
    await expect(a).resolves.toBeTruthy();
    expect(first.contextCount).toBe(1);
  });

  test('the allowance is spent where it is decided, so two executions cannot both claim it', async () => {
    // The accounting half of the fix. With an allowance of one, two concurrent creations must
    // not both be handed the same browser: the first spends it inside `acquire`, before any
    // await, so the second launches its own.
    const first = stubBrowser();
    const second = stubBrowser();
    const p = stubbedPool([first, second]);

    const [a, b] = await Promise.all([
      p.createContext('chromium', { defaultTimeoutMs: 1, navigationTimeoutMs: 1 }),
      p.createContext('chromium', { defaultTimeoutMs: 1, navigationTimeoutMs: 1 })
    ]);

    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    // One context each, rather than two on the first browser and an over-spent allowance.
    expect(first.contextCount).toBe(1);
    expect(second.contextCount).toBe(1);
  });

  test('a creation that throws does not pin a browser out of retirement for ever', async () => {
    const broken = stubBrowser();
    broken.browser.newContext = async () => { throw new Error('launch failed'); };
    const p = stubbedPool([broken, stubBrowser()]);

    await expect(p.createContext('chromium', { defaultTimeoutMs: 1, navigationTimeoutMs: 1 }))
      .rejects.toThrow('launch failed');

    // The in-flight marker is released in a finally, so the next retirement can proceed.
    const creating = (p as unknown as { creating: Map<unknown, number> }).creating;
    expect(creating.size).toBe(0);
  });
});
