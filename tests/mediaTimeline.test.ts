import { describe, expect, it } from 'vitest';
import {
  findClipAt,
  findClipsAt,
  getClipLength,
  getSourceTime,
  getTimelineDuration,
  splitTimelineClip,
  type TimelineClip,
} from '../src/lib/mediaTimeline';

const clips: TimelineClip[] = [
  { id: 'v1', kind: 'video', start: 2, end: 12, timelineStart: 0 },
  { id: 'a1', kind: 'audio', start: 5, end: 15, timelineStart: 4 },
  { id: 'v2', kind: 'video', start: 0, end: 6, timelineStart: 10 },
];

describe('media timeline calculations', () => {
  it('calculates source duration and overall timeline duration', () => {
    expect(getClipLength(clips[0])).toBe(10);
    expect(getTimelineDuration(clips)).toBe(16);
  });

  it('finds the clip at a timeline position without treating the end as inclusive', () => {
    expect(findClipAt(clips, 9.99, 'video')?.id).toBe('v1');
    expect(findClipAt(clips, 10, 'video')?.id).toBe('v2');
    expect(findClipAt(clips, 10, 'audio')?.id).toBe('a1');
    expect(findClipAt(clips, 16, 'audio')).toBeUndefined();
  });

  it('returns every active video layer in track compositing order', () => {
    const layers = [
      { id: 'top', kind: 'video' as const, start: 0, end: 5, timelineStart: 0, track: 2 },
      { id: 'base', kind: 'video' as const, start: 0, end: 5, timelineStart: 0, track: 0 },
      { id: 'middle', kind: 'video' as const, start: 0, end: 5, timelineStart: 0, track: 1 },
    ];
    expect(findClipsAt(layers, 2, 'video').map((clip) => clip.id)).toEqual(['base', 'middle', 'top']);
  });

  it('converts source duration and source time correctly for variable playback speed', () => {
    const fast = { ...clips[0], playbackRate: 2 };
    expect(getClipLength(fast)).toBe(5);
    expect(getSourceTime(fast, 3)).toBe(8);
    expect(getTimelineDuration([fast])).toBe(5);
  });

  it('maps timeline time to the corresponding source-media time', () => {
    expect(getSourceTime(clips[1], 7.5)).toBe(8.5);
    expect(getSourceTime(clips[1], 2)).toBe(5);
  });

  it('splits a clip while preserving source continuity and timeline placement', () => {
    const split = splitTimelineClip(clips[0], 4, () => 'v1-right');
    expect(split?.[0]).toMatchObject({ id: 'v1', start: 2, end: 6, timelineStart: 0 });
    expect(split?.[1]).toMatchObject({
      id: 'v1-right',
      start: 6,
      end: 12,
      timelineStart: 4,
    });
    expect(getClipLength(split![0]) + getClipLength(split![1])).toBe(10);
  });

  it('rejects splits at or outside clip boundaries', () => {
    expect(splitTimelineClip(clips[0], 0, () => 'x')).toBeNull();
    expect(splitTimelineClip(clips[0], 10, () => 'x')).toBeNull();
    expect(splitTimelineClip(clips[0], 11, () => 'x')).toBeNull();
  });
});

describe('overlapping timeline clips', () => {
  it('selects the later-starting clip at an overlap point', () => {
    const first = { id: 'first', kind: 'video' as const, start: 0, end: 5, timelineStart: 0 };
    const second = { id: 'second', kind: 'video' as const, start: 0, end: 3, timelineStart: 3 };
    expect(findClipAt([first, second], 3.5, 'video')?.id).toBe('second');
  });
});
