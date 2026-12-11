export type TimelineMediaKind = 'video' | 'audio';

export interface TimelineClip {
  id: string;
  kind: TimelineMediaKind;
  start: number;
  end: number;
  timelineStart: number;
  playbackRate?: number;
  track?: number;
}

export const getClipLength = (clip: TimelineClip): number =>
  Math.max(0, clip.end - clip.start) / Math.max(0.05, clip.playbackRate ?? 1);

export const getTimelineDuration = (clips: TimelineClip[]): number =>
  clips.reduce((max, clip) => Math.max(max, clip.timelineStart + getClipLength(clip)), 0);

export const findClipAt = <T extends TimelineClip>(
  clips: T[],
  time: number,
  kind: TimelineMediaKind,
): T | undefined =>
  clips
    .filter(
      (clip) =>
        clip.kind === kind &&
        time >= clip.timelineStart &&
        time < clip.timelineStart + getClipLength(clip),
    )
    .reduce<T | undefined>(
      (latest, clip) => (!latest || clip.timelineStart >= latest.timelineStart ? clip : latest),
      undefined,
    );

export const splitTimelineClip = <T extends TimelineClip>(
  clip: T,
  time: number,
  createId: () => string,
): [T, T] | null => {
  const offset = time - clip.timelineStart;
  if (offset <= 0 || offset >= getClipLength(clip)) return null;

  const sourceSplit = getSourceTime(clip, time);
  return [
    { ...clip, end: sourceSplit },
    {
      ...clip,
      id: createId(),
      start: sourceSplit,
      timelineStart: time,
    },
  ];
};

export const getSourceTime = (clip: TimelineClip, timelineTime: number): number =>
  clip.start + Math.max(0, timelineTime - clip.timelineStart) * (clip.playbackRate ?? 1);

export const findClipsAt = <T extends TimelineClip>(
  clips: T[],
  time: number,
  kind: TimelineMediaKind,
): T[] => clips
  .filter((clip) =>
    clip.kind === kind &&
    time >= clip.timelineStart &&
    time < clip.timelineStart + getClipLength(clip),
  )
  .sort((a, b) => (a.track ?? 0) - (b.track ?? 0) || a.timelineStart - b.timelineStart);
