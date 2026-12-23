import type { Page } from 'playwright';

/**
 * The page must not arrive at an address (SEC-016).
 *
 * Used after a wizard's later step is opened out of order and submitted: the flow has to refuse
 * it, and a refusal can look like many things (an error on the same screen, a redirect back to
 * step one, a message page). Arriving where the in-order flow arrives is the one outcome that
 * is a defect. `unwanted` is a path, optionally with query parameters that must all be present
 * with those values (`/pay?step=3` matches `/pay?amount=1&step=3`). A navigation the submit
 * started may still be in flight, so this waits for up to `waitMs` and passes only if the
 * address never appears. Returns the failure, or null.
 */
export function reaches(href: string, unwanted: string): boolean {
  let at: URL;
  try { at = new URL(href); } catch { return false; }
  const [path = "", query = ""] = unwanted.split("?");
  if (at.pathname.replace(/\/+$/, '') !== path.replace(/\/+$/, '')) return false;
  for (const [key, value] of new URLSearchParams(query)) if (at.searchParams.get(key) !== value) return false;
  return true;
}

export async function urlNotReached(page: Pick<Page, 'waitForURL' | 'url'>, unwanted: string, waitMs: number): Promise<string | null> {
  const reached = await page.waitForURL(url => reaches(url.href, unwanted), { timeout: waitMs, waitUntil: 'commit' })
    .then(() => true, () => false);
  return reached
    ? `The page arrived at "${page.url()}", which is where the flow goes when this step is completed in order, `
      + 'so the step was accepted without the steps before it.'
    : null;
}
