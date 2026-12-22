import { describe, expect, test } from 'vitest';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type { ExecutionJob } from '@qa-nxt/shared-types';
import type { ControlPlaneClient } from '../src/api/control-plane-client.js';
import { createBaselineStore } from '../src/execution/baseline-store.js';

/**
 * Where an agreed appearance is kept.
 *
 * A visual check compares what the page looks like now against what somebody agreed to weeks
 * ago, so the baseline cannot live beside the run's evidence — it has to outlive the run. Two
 * ways this goes wrong and neither looks like a failure:
 *
 * - the key is built wrongly, so every run loads no baseline, saves a new one, and reports a
 *   pass. A visual suite that always passes is indistinguishable from one that never ran.
 * - the key is built too loosely, so a mobile screenshot is compared against a desktop
 *   baseline and every check fails on a difference nobody introduced.
 *
 * Both come down to what goes into the key, which is what most of these tests are about.
 */

/** Records what the client was asked for, and answers with whatever the test sets. */
const clientThatRecords = () => {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  let baseline: Buffer | null = null;
  let approved = false;

  const client = {
    // The store reads the image and its approval from one request.
    visualBaselineWithApproval: async (...args: unknown[]) => {
      calls.push({ method: 'visualBaseline', args });
      return baseline === null ? null : { png: baseline, approved };
    },
    putVisualBaseline: async (...args: unknown[]) => {
      calls.push({ method: 'putVisualBaseline', args });
      return 'baselines/stored.png';
    },
    uploadArtifact: async (...args: unknown[]) => {
      calls.push({ method: 'uploadArtifact', args });
      return `artifacts/${args[1]}`;
    }
  } as unknown as ControlPlaneClient;

  return {
    client, calls,
    answerWith: (png: Buffer | null, isApproved = false) => { baseline = png; approved = isApproved; }
  };
};

const job = (over: Partial<ExecutionJob> = {}) => ({
  executionId: 'exec-1', browser: 'chromium', ...over
} as ExecutionJob);

/** A real PNG header: the signature, then an IHDR whose width and height are readable. */
const png = (width: number, height: number): Buffer => {
  const buffer = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
};

const key = (name: string, width = 1280, height = 720) =>
  ({ name, viewport: { width, height } });

describe('loading the appearance somebody agreed to', () => {
  test('the key carries the test, the name, the browser and the viewport', () => {
    // All four, because the same page looks different in each combination and a baseline
    // shared across them would fail on a difference nobody introduced.
    const { client, calls } = clientThatRecords();
    const store = createBaselineStore(client, job({ executionId: 'exec-42', browser: 'firefox' }));

    return store.load(key('dashboard', 390, 844)).then(() => {
      expect(calls[0]!.method).toBe('visualBaseline');
      expect(calls[0]!.args[0]).toBe('exec-42');
      expect(calls[0]!.args[1]).toEqual({
        name: 'dashboard', browser: 'firefox', width: 390, height: 844
      });
    });
  });

  test('no baseline yet is null, not an error and not an empty image', async () => {
    // Null is how the runner knows to record a first baseline rather than compare against
    // nothing and call it a match.
    const { client, answerWith } = clientThatRecords();
    answerWith(null);

    await expect(createBaselineStore(client, job()).load(key('dashboard')))
      .resolves.toBeNull();
  });

  test('a stored baseline comes back as it was stored', async () => {
    const { client, answerWith } = clientThatRecords();
    const stored = png(1280, 720);
    answerWith(stored);

    const loaded = await createBaselineStore(client, job()).load(key('dashboard'));
    expect(loaded).toEqual(stored);
  });

  test('two viewports of one screen are two different baselines', async () => {
    const { client, calls } = clientThatRecords();
    const store = createBaselineStore(client, job());

    await store.load(key('dashboard', 1280, 720));
    await store.load(key('dashboard', 390, 844));

    expect(calls[0]!.args[1]).not.toEqual(calls[1]!.args[1]);
  });

  test('two browsers of one screen are two different baselines', async () => {
    const { client, calls } = clientThatRecords();

    await createBaselineStore(client, job({ browser: 'chromium' })).load(key('dashboard'));
    await createBaselineStore(client, job({ browser: 'webkit' })).load(key('dashboard'));

    expect(calls[0]!.args[1]).not.toEqual(calls[1]!.args[1]);
  });
});

describe('agreeing a new appearance', () => {
  test('the image\'s own size is read off the PNG and stored beside the viewport size', async () => {
    // They differ: a 390-wide viewport on a device with two physical pixels per CSS pixel
    // produces a 780-wide image, and a comparison that confuses the two rejects every
    // screenshot taken on a retina display.
    const { client, calls } = clientThatRecords();

    await createBaselineStore(client, job()).save(key('dashboard', 390, 844), png(780, 1688));

    expect(calls[0]!.args[1]).toEqual({
      name: 'dashboard', browser: 'chromium',
      width: 390, height: 844, imageWidth: 780, imageHeight: 1688
    });
  });

  test('the bytes are sent unchanged', async () => {
    const { client, calls } = clientThatRecords();
    const image = png(1280, 720);

    await createBaselineStore(client, job()).save(key('dashboard'), image);

    expect(calls[0]!.args[2]).toBe(image);
  });

  test('a buffer too short to hold a PNG header reports zero rather than reading past it', async () => {
    // Reading a UInt32 past the end of a Buffer throws, and a throw here would fail a run
    // over a truncated screenshot rather than reporting it.
    const { client, calls } = clientThatRecords();

    await createBaselineStore(client, job()).save(key('dashboard'), Buffer.alloc(8));

    expect(calls[0]!.args[1]).toMatchObject({ imageWidth: 0, imageHeight: 0 });
  });

  test('the storage key the platform returns is handed back', async () => {
    const { client } = clientThatRecords();
    await expect(createBaselineStore(client, job()).save(key('d'), png(1, 1)))
      .resolves.toBe('baselines/stored.png');
  });
});

describe('the three images a reviewer looks at', () => {
  test('each kind is attached under a name that says which it is', async () => {
    const { client, calls } = clientThatRecords();
    const store = createBaselineStore(client, job());

    for (const kind of ['actual', 'diff', 'baseline'] as const) {
      await store.attach('dashboard', kind, png(2, 2));
    }

    expect(calls.map(c => c.args[1])).toEqual([
      'visual-dashboard-actual.png', 'visual-dashboard-diff.png', 'visual-dashboard-baseline.png'
    ]);
    expect(calls.every(c => c.args[2] === 'image/png')).toBe(true);
  });

  test('the file written to disk holds the bytes that were passed', async () => {
    const { client, calls } = clientThatRecords();
    const image = png(4, 4);

    await createBaselineStore(client, job()).attach('dashboard', 'diff', image);

    const written = await readFile(calls[0]!.args[0] as string);
    expect(written).toEqual(image);
  });

  test('a name carrying path separators cannot reach outside the directory', async () => {
    // The name comes from a test definition, so it is somebody's text. A traversal here would
    // write a file wherever it pointed, under the worker's own permissions.
    //
    // Dots survive — they are wanted, for a name like `orders-v1.2` — so `..` is still in the
    // filename. What makes that safe is that the separators do not: the result is one flat
    // name inside the directory just created for it, and `..` without a `/` after it cannot
    // climb anywhere.
    const { client, calls } = clientThatRecords();
    const directory = (await import('node:os')).tmpdir();

    await createBaselineStore(client, job()).attach('../../etc/passwd', 'actual', png(1, 1));

    const path = calls[0]!.args[0] as string;
    expect(basename(path)).toBe('..-..-etc-passwd-actual.png');
    expect(basename(path)).not.toContain('/');
    expect(path.startsWith(directory)).toBe(true);
    // One directory deep inside the temp directory, which is where mkdtemp put it.
    expect(path.slice(directory.length + 1).split('/')).toHaveLength(2);
  });

  test('a name that is only a separator cannot name a directory', async () => {
    const { client, calls } = clientThatRecords();

    await createBaselineStore(client, job()).attach('/', 'actual', png(1, 1));

    expect(basename(calls[0]!.args[0] as string)).toBe('--actual.png');
  });

  test('spaces, slashes and punctuation all become dashes', async () => {
    const { client, calls } = clientThatRecords();

    await createBaselineStore(client, job()).attach('Orders / new: step 1', 'actual', png(1, 1));

    expect(calls[0]!.args[1]).toBe('visual-Orders-new-step-1-actual.png');
  });

  test('dots, underscores and dashes are kept, because they are how people name things', async () => {
    const { client, calls } = clientThatRecords();

    await createBaselineStore(client, job()).attach('orders_new-v1.2', 'actual', png(1, 1));

    expect(calls[0]!.args[1]).toBe('visual-orders_new-v1.2-actual.png');
  });

  test('a name of nothing but punctuation still produces a usable filename', async () => {
    const { client, calls } = clientThatRecords();

    await createBaselineStore(client, job()).attach('///', 'diff', png(1, 1));

    // A single dash, because consecutive stripped characters collapse into one. Ugly, and
    // still a valid distinct filename inside its own directory.
    expect(calls[0]!.args[1]).toBe('visual---diff.png');
  });

  test('an empty name falls back to a word rather than producing a dotfile', async () => {
    // The only input that reaches the fallback: anything non-empty leaves at least one dash
    // behind. Without it the name would start with a dash and the file would be `-diff.png`.
    const { client, calls } = clientThatRecords();

    await createBaselineStore(client, job()).attach('', 'diff', png(1, 1));

    expect(calls[0]!.args[1]).toBe('visual-baseline-diff.png');
  });

  test('a very long name is cut rather than rejected', async () => {
    const { client, calls } = clientThatRecords();

    await createBaselineStore(client, job()).attach('x'.repeat(500), 'actual', png(1, 1));

    const name = calls[0]!.args[1] as string;
    expect(name).toBe(`visual-${'x'.repeat(80)}-actual.png`);
  });

  test('two attachments of one name do not collide, because each gets its own directory', async () => {
    const { client, calls } = clientThatRecords();
    const store = createBaselineStore(client, job());

    await store.attach('dashboard', 'actual', png(1, 1));
    await store.attach('dashboard', 'actual', png(2, 2));

    expect(calls[0]!.args[0]).not.toBe(calls[1]!.args[0]);
  });

  test('the storage key the platform returns is handed back', async () => {
    const { client } = clientThatRecords();
    await expect(createBaselineStore(client, job()).attach('d', 'diff', png(1, 1)))
      .resolves.toBe('artifacts/visual-d-diff.png');
  });
});

describe('whether a person approved the baseline', () => {
  test('the approval comes back with the image, per key', async () => {
    const { client, answerWith } = clientThatRecords();
    const store = createBaselineStore(client, job());
    answerWith(png(1280, 720), true);
    await store.load(key('dashboard'));
    answerWith(png(390, 844), false);
    await store.load(key('dashboard', 390, 844));
    expect(store.approved!(key('dashboard'))).toBe(true);
    expect(store.approved!(key('dashboard', 390, 844))).toBe(false);
  });

  test('a key never loaded, or with no baseline, is not approved', async () => {
    const { client, answerWith } = clientThatRecords();
    const store = createBaselineStore(client, job());
    expect(store.approved!(key('dashboard'))).toBe(false);
    answerWith(null);
    await store.load(key('dashboard'));
    expect(store.approved!(key('dashboard'))).toBe(false);
  });
});
