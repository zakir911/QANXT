import { describe, expect, test } from 'vitest';
import { onlyListed } from './ApplicationGraphPage';

/** TSC-048: a page only the sitemap or the route list names is marked as not linked from any page. */
describe('onlyListed', () => {
  test('a page found only in a list is not reachable by navigation', () => {
    expect(onlyListed('sitemap')).toBe(true);
    expect(onlyListed('route list')).toBe(true);
    expect(onlyListed('sitemap, route list')).toBe(true);
  });
  test('a page links, the start address or another account reached is', () => {
    expect(onlyListed('links, sitemap')).toBe(false);
    expect(onlyListed('start address, route list')).toBe(false);
    expect(onlyListed('another account, route list')).toBe(false);
    expect(onlyListed('links')).toBe(false);
    expect(onlyListed(undefined)).toBe(false);
    expect(onlyListed('')).toBe(false);
  });
});
