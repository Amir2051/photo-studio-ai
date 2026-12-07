import { describe, expect, it } from 'vitest';
import { suggestHighlights } from './highlights';
import type { CaptionCue } from '#lib/captions/parse.ts';

const cues: CaptionCue[] = [
  { index: 1, start: 0, end: 3, text: 'Welcome back everyone.' },
  { index: 2, start: 4, end: 7, text: 'Today I want to share an important mistake I made.' },
  { index: 3, start: 7, end: 10, text: 'The truth is I lost ten thousand dollars because I ignored the warning.' },
  { index: 4, start: 11, end: 14, text: 'But then I discovered a better solution.' },
  { index: 5, start: 15, end: 18, text: 'Here is exactly how I fixed it.' },
  { index: 6, start: 45, end: 48, text: 'Um, uh, like, you know.' },
  { index: 7, start: 80, end: 84, text: 'Why does this work? Let me show you the results.' },
  { index: 8, start: 85, end: 89, text: 'We tested three different approaches and this one was the best.' },
];

describe('local AutoClip highlight suggestions', () => {
  it('ranks hook-rich moments and returns chronological, non-overlapping drafts', () => {
    const results = suggestHighlights(cues, 120, { limit: 5, minDuration: 12, maxDuration: 30 });
    expect(results.length).toBeGreaterThanOrEqual(2);
    expect(results.map((item) => item.start)).toEqual([...results.map((item) => item.start)].sort((a, b) => a - b));
    for (let i = 1; i < results.length; i += 1) expect(results[i].start).toBeGreaterThanOrEqual(results[i - 1].end - 0.01);
    expect(results.some((item) => /important mistake|truth is/i.test(item.excerpt))).toBe(true);
  });

  it('bounds every suggestion to the source media duration', () => {
    const results = suggestHighlights([{ index: 1, start: 96, end: 100, text: 'The most important result is finally here!' }], 100, { minDuration: 12, maxDuration: 20 });
    expect(results).toHaveLength(1);
    expect(results[0].end).toBe(100);
    expect(results[0].start).toBeGreaterThanOrEqual(0);
  });

  it('returns no suggestions for invalid duration or empty transcript', () => {
    expect(suggestHighlights(cues, 0)).toEqual([]);
    expect(suggestHighlights([], 120)).toEqual([]);
  });

  it('ignores malformed and out-of-range cues', () => {
    const results = suggestHighlights([
      { index: 1, start: -5, end: -1, text: 'Important truth!' },
      { index: 2, start: 140, end: 150, text: 'The best result is here!' },
      { index: 3, start: 1, end: 3, text: 'The important discovery happened now!' },
    ], 100);
    expect(results.every((item) => item.start >= 0 && item.end <= 100)).toBe(true);
  });

  it('does not exceed the requested suggestion limit', () => {
    const many = Array.from({ length: 30 }, (_, index) => ({
      index: index + 1, start: index * 50, end: index * 50 + 4,
      text: `The important result number ${index + 1} finally shows why this works!`,
    }));
    expect(suggestHighlights(many, 1600, { limit: 3 })).toHaveLength(3);
  });
});
