import { describe, expect, it } from 'vitest';
import { getWaveformPeaks } from '../src/lib/mediaWaveform';

describe('audio waveform peaks', () => {
  it('returns one peak per requested bucket', () => {
    expect(getWaveformPeaks(new Float32Array([0, 0.2, -0.8, 0.1, 0.4, -0.5]), 3)).toEqual([
      0.2, 0.8, 0.5,
    ]);
  });

  it('caps bucket count to the number of samples', () => {
    expect(getWaveformPeaks(new Float32Array([0.1, -0.6]), 10)).toEqual([0.1, 0.6]);
  });

  it('handles silence and empty input', () => {
    expect(getWaveformPeaks(new Float32Array(8), 4)).toEqual([0, 0, 0, 0]);
    expect(getWaveformPeaks(new Float32Array(), 4)).toEqual([]);
  });

  it('returns an empty result for invalid bucket counts', () => {
    expect(getWaveformPeaks(new Float32Array([1]), 0)).toEqual([]);
  });
});
