import { describe, expect, test } from 'vitest';
import { isScriptError } from '../src/execution/evidence-collector.js';

/**
 * The browser reporting a response is not the page's script failing.
 *
 * Chromium logs "Failed to load resource: …" at level error for every refused page and failed
 * subresource. Counted as a console error, it let the classifier file a screenshot timeout on a
 * refused screen as "the front end probably failed to render" — a page that ran no script. The
 * control plane holds the same rule for re-analysis; these two must agree.
 */
describe('which console lines are script errors', () => {
  test.each([
    ['error', 'Failed to load resource: the server responded with a status of 403 (Forbidden)', false],
    ['error', '  failed to load resource: net::ERR_CONNECTION_REFUSED', false],
    ['error', 'Uncaught (in promise) Error: payment failed', true],
    // An uncaught exception is the page's whatever its words say.
    ['pageerror', 'Failed to load resource: thrown by the application itself', true],
    ['warn', 'Something deprecated', false]
  ])('%s "%s" is a script error: %s', (level, message, expected) => {
    expect(isScriptError(level, message)).toBe(expected);
  });
});
