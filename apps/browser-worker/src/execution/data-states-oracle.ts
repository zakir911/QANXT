import type { Page, Route } from 'playwright';
import { InconclusiveError, OracleError, settlePage } from './form-oracles.js';
import { findBrokenValues, readSamples } from './broken-values-oracle.js';
import { visibleLoadingIndicators } from './page-sweeps.js';

/**
 * UIV-020: each data area's error and loading states, forced rather than waited for.
 *
 * The page's own data requests (same-origin fetch or XHR, GET) are answered by the test. Two
 * passes, each a fresh load:
 *
 * 1. **They fail** (500 with an error body). A page that says so passes. One that keeps its
 *    spinner, prints a broken value, says there is nothing ("No items") when it could not ask,
 *    or loses its content without a word fails. A page whose text did not change was not relying
 *    on those requests, which is a pass.
 * 2. **They are slow** (held for a few seconds). Saying there is nothing while the answer is still
 *    on its way fails; so does never showing the content once it arrives.
 *
 * A page that makes no data request of its own is rendered on the server, and neither question
 * applies to it: no verdict.
 */

export const ERROR_WORDS = /\b(?:error|couldn['’]?t|could not|can['’]?t|cannot|unable|failed|failure|try again|retry|went wrong|problem|unavailable|not available|isn['’]?t available|offline|reload)\b/i;
export const EMPTY_WORDS = /\b(?:no (?:\w+ ){0,2}(?:found|yet|to show|available|results?|records?|items?|data|entries|orders|accounts|transactions|messages)|nothing (?:here|to show|yet|found)|is empty|0 (?:results|items|records))\b/i;
export const SLOW_MS = 3000;

async function visibleText(page: Page): Promise<string> {
  return page.evaluate(() => document.body?.innerText ?? '').catch(() => '');
}

const lines = (text: string): string[] => text.split('\n').map(l => l.trim()).filter(l => l.length > 1);

/** Pure: the verdict on a page whose data requests failed, against how it reads normally. */
export function judgeFailed(normal: string, failed: string, spinners: string[], broken: string[]): string | null {
  const before = lines(normal);
  const after = lines(failed);
  const newLines = after.filter(l => !before.includes(l));
  if (newLines.some(l => ERROR_WORDS.test(l))) return null;
  if (spinners.length > 0)
    return `its loading indicator never ended (${spinners.join(', ')}), so the user waits for an answer that is not coming`;
  if (broken.length > 0) return `it printed ${broken.slice(0, 3).map(b => `"${b}"`).join(', ')} where the data should be`;
  const claim = newLines.find(l => EMPTY_WORDS.test(l));
  if (claim) return `it said "${claim}", telling the user there is nothing when it could not ask`;
  const lost = before.filter(l => !after.includes(l));
  if (lost.length >= 3 || (before.length > 0 && lost.length / before.length >= 0.3))
    return `${lost.length} line${lost.length === 1 ? '' : 's'} of its content went away (such as "${lost[0]!.slice(0, 40)}") and nothing said why`;
  return null;
}

export async function assertDataStatesDesigned(page: Page, timeoutMs: number): Promise<string> {
  const url = page.url();
  const origin = new URL(url).origin;
  await settlePage(page);
  const normal = await visibleText(page);

  let mode: 'fail' | 'slow' = 'fail';
  let intercepted = 0;
  const handler = async (route: Route) => {
    const request = route.request();
    if (request.method() !== 'GET' || !['fetch', 'xhr'].includes(request.resourceType())
        || !request.url().startsWith(origin)) return route.continue();
    if (mode === 'fail') intercepted++;
    if (mode === 'fail')
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Internal Server Error' }) });
    await new Promise(resolve => setTimeout(resolve, SLOW_MS));
    return route.continue().catch(() => undefined);
  };
  await page.route('**/*', handler);
  try {
    // 1. Failing.
    await page.goto(url, { waitUntil: 'load', timeout: timeoutMs });
    await settlePage(page);
    if (intercepted === 0)
      throw new InconclusiveError('Not evaluated: the page made no data request of its own, so its content comes with the page and has no separate error or loading state to force.');
    await page.waitForTimeout(1500);
    let spinners = await visibleLoadingIndicators(page);
    for (let waited = 0; spinners.length > 0 && waited < 4000; waited += 500) {
      await page.waitForTimeout(500);
      spinners = await visibleLoadingIndicators(page);
    }
    const failedText = await visibleText(page);
    const broken = findBrokenValues(await readSamples(page)).map(b => b.shown);
    const failed = judgeFailed(normal, failedText, spinners, broken);

    // 2. Slow.
    mode = 'slow';
    const problems: string[] = [];
    if (failed) problems.push(`When its data requests failed, ${failed}.`);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    await page.waitForTimeout(Math.min(1500, SLOW_MS / 2));
    const waiting = await visibleText(page);
    const premature = lines(waiting).filter(l => !lines(normal).includes(l)).find(l => EMPTY_WORDS.test(l));
    if (premature) problems.push(`While its data was still on its way, it said "${premature}", so a user who looks before the answer arrives is told there is nothing.`);
    await page.waitForTimeout(SLOW_MS + 1500);
    await settlePage(page);
    const arrived = lines(await visibleText(page));
    const missing = lines(normal).filter(l => !arrived.includes(l));
    if (missing.length >= 3 || (lines(normal).length > 0 && missing.length / lines(normal).length >= 0.3))
      problems.push(`When its data took ${SLOW_MS / 1000} seconds, the content never appeared (such as "${missing[0]!.slice(0, 40)}").`);

    if (problems.length > 0) throw new OracleError(problems.join(' '));
    return `With its ${intercepted} data request${intercepted === 1 ? '' : 's'} failing, the page said so or did not depend on them; with them slow, it claimed nothing early and showed the content once it came.`;
  } finally {
    await page.unroute('**/*', handler).catch(() => undefined);
    await page.goto(url, { waitUntil: 'load', timeout: timeoutMs }).catch(() => undefined);
  }
}
