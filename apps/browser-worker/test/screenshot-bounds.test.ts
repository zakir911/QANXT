import { describe, expect, it } from 'vitest';
import { boundedClip, MAX_SCREENSHOT_AREA, MAX_SCREENSHOT_WIDTH } from '../src/util/screenshot-bounds.js';

describe('boundedClip', () => {
  it('leaves an ordinary page whole', () => {
    expect(boundedClip(1280, 6000)).toBeNull();
    expect(boundedClip(1280, 13_107)).toBeNull();
  });

  it('cuts the page a 5,000-character value made 57,813 pixels wide to its top-left', () => {
    const clip = boundedClip(57_813, 5_760)!;
    expect(clip).toEqual({ x: 0, y: 0, width: MAX_SCREENSHOT_WIDTH, height: Math.floor(MAX_SCREENSHOT_AREA / MAX_SCREENSHOT_WIDTH) });
    expect(clip.width * clip.height).toBeLessThanOrEqual(MAX_SCREENSHOT_AREA);
  });

  it('keeps the full width of a very tall page and stops its height', () => {
    const clip = boundedClip(1280, 200_000)!;
    expect(clip.width).toBe(1280);
    expect(clip.width * clip.height).toBeLessThanOrEqual(MAX_SCREENSHOT_AREA);
    expect(clip.height).toBeGreaterThan(13_000);
  });

  it('cuts a page wider than a 4K screen even when its area would fit', () => {
    expect(boundedClip(5_000, 800)).toEqual({ x: 0, y: 0, width: MAX_SCREENSHOT_WIDTH, height: 800 });
  });

  it('says nothing when the size could not be read', () => {
    expect(boundedClip(0, 0)).toBeNull();
    expect(boundedClip(Number.NaN, 100)).toBeNull();
  });
});
