import type { Page } from 'playwright';
import type { PageStateObservation } from '@qa-nxt/shared-types';
import { EMPTY_WORDS, ERROR_WORDS } from '../execution/data-states-oracle.js';
import { visibleLoadingIndicators } from '../execution/page-sweeps.js';

/**
 * TSC-050: the loading, empty and error states a page is seen in while it is mapped.
 *
 * A screen is more than its loaded state: the list with nothing in it, the message when its data
 * could not be fetched, the spinner before either. Discovery records the ones it saw, with what
 * showed each, so the map lists them as states of the page. It only records what it observed. The
 * forced versions of the error and loading states are a test (UIV-020), not a reading.
 *
 * - **loading**: an indefinite loading indicator showing as the document arrived. One that is
 *   still showing after a further `STUCK_MS` is recorded as well, with that said: a network that
 *   has gone quiet is not a page that has finished drawing.
 * - **empty**: a short line of the page's own text saying there is nothing to show.
 * - **error**: the document answered with an error status, or the page shows an alert whose words
 *   are an error. Validation messages are not in this list: nothing has been submitted yet.
 */
export const STUCK_MS = 3000;

export async function readPageStates(page: Page, httpStatus: number | undefined, loadingAtArrival: readonly string[]): Promise<PageStateObservation[]> {
  const states: PageStateObservation[] = [];
  let stillLoading = await visibleLoadingIndicators(page).catch(() => [] as string[]);
  const seen = loadingAtArrival[0] ?? stillLoading[0];
  for (const until = Date.now() + STUCK_MS; stillLoading.length > 0 && Date.now() < until;) {
    await page.waitForTimeout(250);
    stillLoading = await visibleLoadingIndicators(page).catch(() => [] as string[]);
  }
  if (seen) {
    states.push({ kind: 'loading', evidence: stillLoading.length > 0
      ? `${stillLoading[0]} was still showing ${STUCK_MS / 1000} seconds after the page settled`
      : `${seen} showed while the page loaded` });
  }

  const read = await page.evaluate(({ empty, error }) => {
    const emptyWords = new RegExp(empty, 'i');
    const errorWords = new RegExp(error, 'i');
    const visible = (el: Element): boolean => {
      const r = (el as HTMLElement).getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      for (let node: Element | null = el; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
      }
      return true;
    };
    const lines = (document.body?.innerText ?? '').split('\n').map(l => l.trim()).filter(l => l.length > 1 && l.length <= 80);
    const emptyLine = lines.find(l => emptyWords.test(l)) ?? null;
    const alerts = Array.from(document.querySelectorAll('[role=alert],[role=alertdialog],[aria-live=assertive],.alert-danger,.alert-error,.error-message,.error-page'))
      .filter(visible)
      .filter(el => !el.closest('form'))
      .map(el => ((el as HTMLElement).innerText ?? '').replace(/\s+/g, ' ').trim())
      .filter(t => t.length > 0 && errorWords.test(t));
    return { emptyLine, alert: alerts[0]?.slice(0, 120) ?? null };
  }, { empty: EMPTY_WORDS.source, error: ERROR_WORDS.source }).catch(() => ({ emptyLine: null, alert: null }));

  if (read.emptyLine) states.push({ kind: 'empty', evidence: `"${read.emptyLine}"` });
  if (httpStatus !== undefined && httpStatus >= 400) states.push({ kind: 'error', evidence: `the page answered ${httpStatus}` });
  else if (read.alert) states.push({ kind: 'error', evidence: `"${read.alert}"` });
  return states;
}
