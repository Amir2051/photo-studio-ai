import { describe, expect, it } from 'vitest';
import { analyzeRgbaHistogram, recommendColorAdjustments } from '../src/lib/compositionSuggestions';

function rgba(fill: [number, number, number], count: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(count * 4);
  for (let i = 0; i < count; i += 1) {
    data[i * 4] = fill[0];
    data[i * 4 + 1] = fill[1];
    data[i * 4 + 2] = fill[2];
    data[i * 4 + 3] = 255;
  }
  return data;
}

describe('local composition suggestions', () => {
  it('measures luminance, clipping and saturation from sampled RGBA pixels', () => {
    const stats = analyzeRgbaHistogram(rgba([32, 32, 32], 100));
    expect(stats.meanLuminance).toBe(32);
    expect(stats.shadowClipRatio).toBe(0);
    expect(stats.highlightClipRatio).toBe(0);
    expect(stats.meanSaturation).toBe(0);
  });

  it('suggests lifting dark images and restoring restrained color', () => {
    const suggestions = recommendColorAdjustments(analyzeRgbaHistogram(rgba([42, 42, 42], 100)));
    expect(suggestions.map((item) => item.id)).toContain('lift-exposure');
    expect(suggestions.map((item) => item.id)).toContain('add-vibrance');
  });

  it('suggests highlight recovery for clipped highlights', () => {
    const data = new Uint8ClampedArray(100 * 4);
    for (let i = 0; i < 100; i += 1) {
      const value = i < 10 ? 255 : 120;
      data.set([value, value, value, 255], i * 4);
    }
    const suggestions = recommendColorAdjustments(analyzeRgbaHistogram(data));
    expect(suggestions.map((item) => item.id)).toContain('recover-highlights');
  });

  it('rejects an empty pixel buffer', () => {
    expect(() => analyzeRgbaHistogram(new Uint8ClampedArray())).toThrow('does not contain readable pixels');
  });
});
