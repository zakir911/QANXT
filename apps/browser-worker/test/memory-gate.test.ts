import { describe, expect, it } from 'vitest';
import { MemoryGate, memoryFloorBytes, parseMeminfo } from '../src/util/memory-gate.js';

const GB = 1024 ** 3;
const quiet = () => { const lines: string[] = []; return { lines, warn: (m: string) => lines.push(`warn ${m}`), info: (m: string) => lines.push(`info ${m}`) }; };
const at = (available: number) => () => ({ availableBytes: available, totalBytes: 16 * GB });

describe('defect 274: no new job while the machine is short of memory', () => {
  it('takes jobs while memory is above the floor', () => {
    expect(new MemoryGate(2 * GB, quiet(), at(6 * GB)).admits(5)).toBe(true);
  });

  it('takes nothing new below the floor while it is running something', () => {
    expect(new MemoryGate(2 * GB, quiet(), at(1 * GB)).admits(3)).toBe(false);
  });

  it('always takes one job when it holds none, so a short machine slows the queue rather than stopping it', () => {
    expect(new MemoryGate(2 * GB, quiet(), at(0.5 * GB)).admits(0)).toBe(true);
  });

  it('says once when it stops taking jobs and once when it starts again', () => {
    let available = 1 * GB;
    const log = quiet();
    const gate = new MemoryGate(2 * GB, log, () => ({ availableBytes: available, totalBytes: 16 * GB }));
    gate.admits(2); gate.admits(2); gate.admits(2);
    available = 4 * GB;
    gate.admits(2); gate.admits(2);
    expect(log.lines).toEqual(['warn Taking no new jobs until memory is available again', 'info Memory is available again; taking jobs']);
  });

  it('reads available memory the way the kernel counts it, cache included', () => {
    const text = 'MemTotal:       16473600 kB\nMemFree:          512000 kB\nMemAvailable:    8236800 kB\nBuffers: 1 kB\n';
    expect(parseMeminfo(text)).toEqual({ availableBytes: 8236800 * 1024, totalBytes: 16473600 * 1024 });
    expect(parseMeminfo('MemTotal: 1 kB\n')).toBeNull();
  });

  it('defaults the floor to 1.5 GB or a tenth of the machine, whichever is larger, and honours a setting', () => {
    expect(memoryFloorBytes(undefined, 8 * GB)).toBe(1.5 * GB);
    expect(memoryFloorBytes(undefined, 32 * GB)).toBe(3.2 * GB);
    expect(memoryFloorBytes(512, 32 * GB)).toBe(512 * 1024 * 1024);
    expect(memoryFloorBytes(0, 32 * GB)).toBe(0);
  });
});
