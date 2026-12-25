import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { driverVersion, withDriver } from '../src/execution/driver-version.js';

describe('TSC-038: the driver version recorded with the browser', () => {
  test('is the installed Playwright, not a written-down number', () => {
    const installed = (JSON.parse(readFileSync(createRequire(import.meta.url).resolve('playwright/package.json'), 'utf8')) as { version: string }).version;
    expect(driverVersion()).toBe(installed);
    expect(withDriver('141.0.7390.37')).toBe(`141.0.7390.37 · Playwright ${installed}`);
  });
  test('fits the 60 characters an execution stores, and says so when the browser did not answer', () => {
    expect(withDriver('141.0.7390.37', '1.56.0').length).toBeLessThanOrEqual(60);
    expect(withDriver('', '1.56.0')).toBe('Playwright 1.56.0');
  });
});
