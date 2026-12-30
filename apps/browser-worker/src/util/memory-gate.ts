import { readFileSync } from 'node:fs';
import { freemem, totalmem } from 'node:os';
import type { Logger } from './logger.js';

/**
 * Defect 274: the worker takes a new job only while the machine has memory for it.
 *
 * Measured on 2026-12-30: the bank's 2,482 tests and then a twelve-page journey's 2,612 beside
 * three small targets ran in one worker, and the kernel killed a headless Chrome at 5.7 GB and
 * then a Chrome and the worker itself together. Every test it held died with it, and the queue
 * waited twenty minutes for a process that no longer existed. Before this the only limit was a
 * count — six at once — which says nothing about how much six of *these* tests need.
 *
 * Below the floor the worker finishes what it holds and takes nothing new until memory comes
 * back. It always admits one job when it holds none, so a machine that is short for reasons of
 * its own slows the queue to one at a time rather than stopping it: a stopped worker is the
 * failure this exists to prevent, not a safer version of it.
 */
export interface MemoryReading { availableBytes: number; totalBytes: number }

/** MemAvailable and MemTotal from /proc/meminfo, which counts reclaimable cache as available. */
export function parseMeminfo(text: string): MemoryReading | null {
  const kib = (key: string) => {
    const match = new RegExp(`^${key}:\\s+(\\d+)\\s+kB`, 'm').exec(text);
    return match ? Number(match[1]) * 1024 : null;
  };
  const available = kib('MemAvailable');
  const total = kib('MemTotal');
  return available !== null && total !== null ? { availableBytes: available, totalBytes: total } : null;
}

export function readMemory(): MemoryReading {
  try {
    const parsed = parseMeminfo(readFileSync('/proc/meminfo', 'utf8'));
    if (parsed) return parsed;
  } catch { /* not Linux */ }
  // os.freemem leaves out reclaimable cache, so it reads low; erring towards waiting is the
  // safe direction where nothing better is offered.
  return { availableBytes: freemem(), totalBytes: totalmem() };
}

/** The floor: WORKER_MEMORY_FLOOR_MB, or the larger of 1.5 GB and a tenth of the machine. */
export function memoryFloorBytes(configuredMb: number | undefined, totalBytes: number): number {
  if (configuredMb !== undefined && Number.isFinite(configuredMb) && configuredMb >= 0) return configuredMb * 1024 * 1024;
  return Math.max(1.5 * 1024 ** 3, totalBytes / 10);
}

export class MemoryGate {
  private closed = false;

  constructor(
    private readonly floorBytes: number,
    private readonly logger: Pick<Logger, 'warn' | 'info'>,
    private readonly read: () => MemoryReading = readMemory
  ) {}

  /** Whether a new job may start, given how many this worker is already running. */
  admits(inFlight: number): boolean {
    const { availableBytes } = this.read();
    const short = availableBytes < this.floorBytes;
    if (short && !this.closed) {
      this.closed = true;
      this.logger.warn('Taking no new jobs until memory is available again', {
        availableMb: Math.round(availableBytes / 1048576), floorMb: Math.round(this.floorBytes / 1048576), inFlight
      });
    } else if (!short && this.closed) {
      this.closed = false;
      this.logger.info('Memory is available again; taking jobs', { availableMb: Math.round(availableBytes / 1048576) });
    }
    return !short || inFlight === 0;
  }
}
