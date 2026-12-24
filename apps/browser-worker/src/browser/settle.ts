import type { Page, Request } from 'playwright';

/**
 * TSC-015: wait for the page to finish reacting, not for a fixed time.
 *
 * A fixed wait after an action is a guess about how fast the application is. On a slow one, the
 * check reads the screen before the answer has arrived and reports what was not yet there. This
 * waits at least as long as the old delay (a debounced handler that reacts at 300ms still has its
 * time), then for as long as the page is still working: a fetch, an XHR or a document request the
 * action started is still pending, or the document changed within the last `quietMs`. It never
 * waits past `atMostMs`, and it says whether the page went quiet or the ceiling was reached.
 *
 * Call `watchSettling` before the action, so the requests the action sends are counted.
 */
export interface Settling {
  wait(options: { atLeastMs: number; quietMs?: number; atMostMs?: number }): Promise<{ waitedMs: number; quiet: boolean }>;
}

const WATCHED = new Set(['fetch', 'xhr', 'document']);

export async function watchSettling(page: Page): Promise<Settling> {
  const started = Date.now();
  const pending = new Set<Request>();
  const onRequest = (request: Request) => { if (WATCHED.has(request.resourceType())) pending.add(request); };
  const onDone = (request: Request) => { pending.delete(request); };
  page.on('request', onRequest);
  page.on('requestfinished', onDone);
  page.on('requestfailed', onDone);
  // How many changes the document had made when the watch began: a page that has changed
  // nothing since is quiet as soon as the minimum is up, however recently it last changed.
  const changesAtStart = await page.evaluate(() => {
    const w = window as unknown as { __qanxtChanges?: { count: number; last: number } };
    if (!w.__qanxtChanges) {
      const changes = { count: 0, last: performance.now() };
      w.__qanxtChanges = changes;
      new MutationObserver(() => { changes.count++; changes.last = performance.now(); })
        .observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    }
    return w.__qanxtChanges.count;
  }).catch(() => 0);

  return {
    // The quiet window is never longer than the minimum the caller chose: a check that presses
    // Tab forty times with 40ms between is not made to wait 150ms after each.
    async wait({ atLeastMs, quietMs = Math.min(150, Math.max(atLeastMs, 1)), atMostMs = atLeastMs + 2500 }) {
      try {
        await page.waitForTimeout(atLeastMs);
        while (Date.now() - started < atMostMs) {
          // A navigation in progress has no document to ask; wait for the next one instead.
          const changes = await page.evaluate(() => {
            const c = (window as unknown as { __qanxtChanges?: { count: number; last: number } }).__qanxtChanges;
            return c ? { count: c.count, since: performance.now() - c.last } : { count: 0, since: Number.POSITIVE_INFINITY };
          }).catch(() => null);
          if (changes === null) {
            await page.waitForLoadState('domcontentloaded', { timeout: Math.max(1, atMostMs - (Date.now() - started)) }).catch(() => undefined);
            continue;
          }
          const quietNow = changes.count === changesAtStart || changes.since >= quietMs;
          if (pending.size === 0 && quietNow) return { waitedMs: Date.now() - started, quiet: true };
          await page.waitForTimeout(50);
        }
        return { waitedMs: Date.now() - started, quiet: false };
      } finally {
        page.off('request', onRequest);
        page.off('requestfinished', onDone);
        page.off('requestfailed', onDone);
      }
    }
  };
}
