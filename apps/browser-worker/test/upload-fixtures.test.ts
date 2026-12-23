import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { materialiseFixture } from '../src/execution/form-oracles.js';

/** FUN-064: the files an upload is refused with are what their names say they are. */
describe('upload fixtures', () => {
  it('an empty file has no bytes, and a disguised one starts as a program under its harmless name', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'qanxt-fixture-'));
    try {
      const empty = await materialiseFixture('fixture:pdf:0', dir);
      expect(empty.endsWith('.pdf')).toBe(true);
      expect((await readFile(empty)).length).toBe(0);

      const disguised = await materialiseFixture('fixture:pdf:2048:disguised', dir);
      expect(disguised.endsWith('.pdf')).toBe(true);
      const bytes = await readFile(disguised);
      expect(bytes.length).toBe(2048);
      expect(bytes.subarray(0, 2).toString('latin1')).toBe('MZ');

      const plain = await readFile(await materialiseFixture('fixture:pdf:2048', dir));
      expect(plain.subarray(0, 4).toString('latin1')).toBe('%PDF');
      await expect(materialiseFixture('fixture:pdf:10:other', dir)).rejects.toThrow(/not an upload fixture/);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
