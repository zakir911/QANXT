import { describe, expect, test } from 'vitest';
import { loadConfig } from '../src/config.js';

/**
 * The worker's configuration, read once at startup.
 *
 * It was at zero coverage, which is the wrong place for a gap: every value here either bounds
 * what a run may do to somebody's application or decides whether the worker can talk to the
 * control plane at all. A misread bound does not announce itself — it runs a longer crawl, or
 * holds a job past the point another worker reclaims it, and the symptom appears somewhere
 * else entirely.
 *
 * The file's own promise is that "a misconfigured worker fails immediately and loudly rather
 * than halfway through a run", so these tests are mostly about the loudness.
 */
const base = { WORKER_TOKEN: 'a-token' };

describe('the worker configuration', () => {
  test('a worker with no token refuses to start, and says which setting is missing', () => {
    // The one genuinely required value: without it the worker cannot identify itself and
    // every job it claims would be rejected, one at a time, for the life of the process.
    expect(() => loadConfig({})).toThrow(/WORKER_TOKEN must be set/);
    expect(() => loadConfig({ WORKER_TOKEN: '   ' })).toThrow(/WORKER_TOKEN must be set/);
  });

  test('the defaults are the documented ones', () => {
    const config = loadConfig({ ...base });

    // 6 since it was measured: at 2 a 986-test run moved at about 22 tests a minute and the
    // driver scores at 30 minutes, so 334 tests never ran. At 6 the same run moves at about
    // 61 a minute and finishes. The cost is a browser context rather than a browser, and
    // memory barely moved.
    expect(config.concurrency).toBe(6);
    expect(config.headless).toBe(true);
    expect(config.defaultBrowser).toBe('chromium');
    expect(config.actionTimeoutMs).toBe(15_000);
    expect(config.navigationTimeoutMs).toBe(30_000);
    expect(config.jobVisibilityMs).toBe(15 * 60_000);
    expect(config.pollIntervalMs).toBe(2_000);
    expect(config.logLevel).toBe('info');
    expect(config.workerId).toMatch(/^worker-\d+$/);
  });

  test('a trailing slash on the control plane address is removed, however many there are', () => {
    // Every request the worker makes is built by joining a path onto this, so a trailing
    // slash produces `//api/v1/...`. Some servers accept that and some route it elsewhere.
    expect(loadConfig({ ...base, API_URL: 'http://api.test/' }).controlPlaneUrl)
      .toBe('http://api.test');
    expect(loadConfig({ ...base, API_URL: 'http://api.test///' }).controlPlaneUrl)
      .toBe('http://api.test');
    expect(loadConfig({ ...base, API_URL: 'http://api.test' }).controlPlaneUrl)
      .toBe('http://api.test');
  });

  test('a token is trimmed, so a newline from a secret file does not travel in a header', () => {
    // A secret read from a file arrives with the newline attached, and a header value with a
    // newline in it is either rejected or, worse, splits the header.
    expect(loadConfig({ WORKER_TOKEN: '  a-token\n' }).workerToken).toBe('a-token');
  });

  describe('a numeric bound outside its range is refused rather than clamped', () => {
    // Clamping would be the friendlier choice and the wrong one: a person who asked for 500
    // concurrent browsers has misunderstood something, and silently giving them 32 leaves
    // them believing the number they set is the number in force.
    const cases: Array<[string, string, RegExp]> = [
      ['WORKER_CONCURRENCY', '0', /between 1 and 32/],
      ['WORKER_CONCURRENCY', '33', /between 1 and 32/],
      ['WORKER_CONCURRENCY', '-1', /between 1 and 32/],
      ['WORKER_ACTION_TIMEOUT_MS', '999', /between 1000 and 300000/],
      ['WORKER_ACTION_TIMEOUT_MS', '300001', /between 1000 and 300000/],
      ['WORKER_NAVIGATION_TIMEOUT_MS', '10', /between 1000 and 300000/],
      ['WORKER_JOB_VISIBILITY_MS', '59000', /between 60000 and 14400000/],
      ['WORKER_POLL_INTERVAL_MS', '249', /between 250 and 60000/],
      ['WORKER_POLL_INTERVAL_MS', '60001', /between 250 and 60000/]
    ];

    for (const [name, value, message] of cases) {
      test(`${name}=${value}`, () => {
        expect(() => loadConfig({ ...base, [name]: value })).toThrow(message);
        // And the message names the setting, so the person reading a crash log knows which
        // one to change without reading the source.
        expect(() => loadConfig({ ...base, [name]: value })).toThrow(new RegExp(name));
      });
    }
  });

  test('a value that is not a number at all is refused, not read as a zero', () => {
    // `parseInt('abc')` is NaN and `Number('')` is 0; either one silently becoming a bound
    // is how a poll interval ends up at zero and a worker spins.
    expect(() => loadConfig({ ...base, WORKER_CONCURRENCY: 'four' })).toThrow(/must be an integer/);
    expect(() => loadConfig({ ...base, WORKER_POLL_INTERVAL_MS: 'abc' })).toThrow(/must be an integer/);
  });

  test('an empty numeric setting falls back to the default rather than failing', () => {
    // An unset variable and one set to the empty string are the same thing to anyone writing
    // a compose file, and failing on the second would be a trap.
    expect(loadConfig({ ...base, WORKER_CONCURRENCY: '' }).concurrency).toBe(6);
    expect(loadConfig({ ...base, WORKER_POLL_INTERVAL_MS: '   ' }).pollIntervalMs).toBe(2_000);
  });

  test('the bounds accept their own endpoints', () => {
    // Off-by-one in the other direction: a documented maximum that is refused is a lie in
    // the documentation.
    expect(loadConfig({ ...base, WORKER_CONCURRENCY: '1' }).concurrency).toBe(1);
    expect(loadConfig({ ...base, WORKER_CONCURRENCY: '32' }).concurrency).toBe(32);
    expect(loadConfig({ ...base, WORKER_POLL_INTERVAL_MS: '250' }).pollIntervalMs).toBe(250);
    expect(loadConfig({ ...base, WORKER_POLL_INTERVAL_MS: '60000' }).pollIntervalMs).toBe(60_000);
    expect(loadConfig({ ...base, WORKER_JOB_VISIBILITY_MS: '60000' }).jobVisibilityMs).toBe(60_000);
  });

  test('only the three browsers Playwright drives are accepted, in any letter case', () => {
    expect(loadConfig({ ...base, WORKER_DEFAULT_BROWSER: 'FIREFOX' }).defaultBrowser).toBe('firefox');
    expect(loadConfig({ ...base, WORKER_DEFAULT_BROWSER: 'WebKit' }).defaultBrowser).toBe('webkit');
    expect(() => loadConfig({ ...base, WORKER_DEFAULT_BROWSER: 'edge' }))
      .toThrow(/must be chromium, firefox or webkit/);
    // Named in the message, because "edge" is a reasonable thing to have tried.
    expect(() => loadConfig({ ...base, WORKER_DEFAULT_BROWSER: 'edge' })).toThrow(/edge/);
  });

  test('only the four log levels are accepted, in any letter case', () => {
    expect(loadConfig({ ...base, LOG_LEVEL: 'DEBUG' }).logLevel).toBe('debug');
    expect(() => loadConfig({ ...base, LOG_LEVEL: 'verbose' })).toThrow(/must be debug, info, warn or error/);
    expect(() => loadConfig({ ...base, LOG_LEVEL: 'trace' })).toThrow(/trace/);
  });

  test('headless is on unless it is switched off exactly', () => {
    // A head needs a display, and the worker usually has none, so anything ambiguous has to
    // mean headless. "0" and "no" look like an attempt to switch it off and do not: that is
    // the behaviour as written, and asserting it is how a change to it gets noticed.
    expect(loadConfig({ ...base, WORKER_HEADLESS: 'false' }).headless).toBe(false);
    expect(loadConfig({ ...base, WORKER_HEADLESS: 'true' }).headless).toBe(true);
    expect(loadConfig({ ...base, WORKER_HEADLESS: '0' }).headless).toBe(true);
    expect(loadConfig({ ...base, WORKER_HEADLESS: 'no' }).headless).toBe(true);
    expect(loadConfig({ ...base, WORKER_HEADLESS: 'FALSE' }).headless).toBe(true);
  });

  test('the worker id and the artifact directory are taken as given', () => {
    const config = loadConfig({
      ...base, WORKER_ID: 'worker-ci-7', WORKER_ARTIFACT_DIR: '/var/tmp/evidence',
      REDIS_URL: 'redis-primary:6380'
    });
    expect(config.workerId).toBe('worker-ci-7');
    expect(config.artifactTempDir).toBe('/var/tmp/evidence');
    expect(config.redisUrl).toBe('redis-primary:6380');
  });
});
