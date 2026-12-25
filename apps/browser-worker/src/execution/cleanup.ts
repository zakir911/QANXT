import type { Dialog, Page } from 'playwright';
import { OracleError, settlePage } from './form-oracles.js';
import { createdMarks } from './created-record-oracle.js';

/**
 * SEC-104: the records a test creates are removed when it ends, where the owner said how: a
 * listing that shows a record by its marker ({value} in the address is replaced by it) and the
 * control beside it that deletes it. Run whether the test passed or failed; a failure of the test
 * itself is never hidden behind a failure to clean up, and a passing test whose records could not
 * be removed fails saying so, because test data left in an application is a defect of the run.
 */
export interface CleanupDescriptor { list: string; press: string }

const path = (address: string) => { const u = new URL(address); return u.pathname + u.search; };

async function removeOne(page: Page, c: CleanupDescriptor, mark: string, timeoutMs: number): Promise<string | null> {
  const address = c.list.replace(/\{value\}/g, encodeURIComponent(mark));
  const open = async () => { await page.goto(address, { waitUntil: 'domcontentloaded', timeout: timeoutMs }); await settlePage(page); };
  await open();
  const found = await page.evaluate(({ mark, press }) => {
    const named = (e: Element) => ((e as HTMLElement).innerText || (e as HTMLInputElement).value || e.getAttribute('aria-label') || '').trim().toLowerCase() === press.toLowerCase();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      if (!node.textContent?.includes(mark)) continue;
      for (let at = node.parentElement; at && at !== document.body; at = at.parentElement) {
        const control = Array.from(at.querySelectorAll('button, a, input[type=submit]')).find(named);
        if (control) { control.setAttribute('data-qanxt-clean', '1'); return 'control'; }
      }
      return 'record';
    }
    return 'gone';
  }, { mark, press: c.press });
  if (found === 'gone') return null;
  if (found === 'record') return `${mark} is listed on ${path(address)} with no control called "${c.press}" beside it`;
  const accept = (d: Dialog) => { void d.accept().catch(() => undefined); };
  page.on('dialog', accept);
  let status = 0;
  const listener = (r: import('playwright').Response) => { if (r.request().method() !== 'GET') status = Math.max(status, r.status()); };
  page.on('response', listener);
  try {
    await page.locator('[data-qanxt-clean="1"]').first().click({ timeout: timeoutMs });
    await settlePage(page);
  } finally { page.off('dialog', accept); page.off('response', listener); }
  if (status >= 400) return `pressing "${c.press}" beside ${mark} was answered HTTP ${status}`;
  await open();
  return (await page.evaluate(() => document.body?.innerText ?? '')).includes(mark) ? `${mark} is still listed on ${path(address)} after "${c.press}"` : null;
}

/** Runs the test, then removes every record it reports having created. */
export async function withCleanup(page: Page, cleanup: CleanupDescriptor | undefined, created: string[], timeoutMs: number, test: () => Promise<void>): Promise<void> {
  let failure: unknown = null;
  try { await test(); } catch (e) { failure = e; }
  const left: string[] = [];
  if (cleanup) {
    for (const mark of created) {
      const why = await removeOne(page, cleanup, mark, timeoutMs).catch((e: Error) => `${mark} could not be removed (${e.message.split('\n')[0]})`);
      if (why) left.push(why);
    }
  }
  if (failure !== null) throw failure;
  if (left.length > 0) throw new OracleError(`The test passed, but the records it created could not all be removed: ${left.join('; ')}.`);
}

/** Runs a record-creating check with the cleanup its step names, if any, over every marker it handed out. */
export async function cleanedUp(page: Page, value: string | undefined, timeoutMs: number, test: () => Promise<void>): Promise<void> {
  let cleanup: CleanupDescriptor | undefined;
  try { cleanup = (JSON.parse(value ?? '{}') as { cleanup?: CleanupDescriptor }).cleanup; } catch { cleanup = undefined; }
  const created: string[] = [];
  await createdMarks.run(created, () => withCleanup(page, cleanup, created, timeoutMs, test));
}
