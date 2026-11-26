import { describe, expect, it } from 'vitest';
import { ART_HEIGHT, ART_SCALE, ART_WIDTH, OUTPUT_HEIGHT, OUTPUT_WIDTH, integerScaleFor } from '../../src/core/display';

describe('display', () => {
  it('maps 320x200 art to the Steam Deck screen at exactly 4x', () => {
    expect(ART_SCALE).toBe(4);
    expect(ART_WIDTH * ART_SCALE).toBe(OUTPUT_WIDTH);
    expect(ART_HEIGHT * ART_SCALE).toBe(OUTPUT_HEIGHT);
  });

  it('picks the largest whole-number scale that fits', () => {
    expect(integerScaleFor(1280, 800)).toBe(4);
    expect(integerScaleFor(1920, 1080)).toBe(5);
    expect(integerScaleFor(1366, 768)).toBe(3);
    expect(integerScaleFor(200, 100)).toBe(1);
  });
});
