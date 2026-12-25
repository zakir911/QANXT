import { createRequire } from 'node:module';

/** TSC-038: the Playwright version driving the browser, recorded beside the browser's own, so a
 * result can be traced to both. Read from the installed package rather than written down, so it
 * cannot disagree with what ran. */
export function driverVersion(): string {
  try { return (createRequire(import.meta.url)('playwright/package.json') as { version?: string }).version ?? 'unknown'; }
  catch { return 'unknown'; }
}

export function withDriver(browserVersion: string, driver = driverVersion()): string {
  return browserVersion ? `${browserVersion} · Playwright ${driver}` : `Playwright ${driver}`;
}
