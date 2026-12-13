export const getWaveformPeaks = (samples: Float32Array, bucketCount = 900): number[] => {
  if (bucketCount <= 0 || samples.length === 0) return [];
  const count = Math.min(bucketCount, samples.length);
  return Array.from({ length: count }, (_, index) => {
    const start = Math.floor((index * samples.length) / count);
    const end = Math.max(start + 1, Math.floor(((index + 1) * samples.length) / count));
    let peak = 0;
    for (let sample = start; sample < end; sample += 1)
      peak = Math.max(peak, Math.abs(samples[sample]));
    return Math.round(peak * 1_000_000) / 1_000_000;
  });
};
