import type { MediaItem, Sequence } from '#lib/project/types.ts';

/**
 * Lists source media referenced by enabled clips in the selected render range.
 * Keep this aligned with the renderer's missing-file guard so the UI can
 * prevent a render that is guaranteed to fail before the user starts it.
 */
export function missingMediaForRange(
  sequence: Sequence,
  start: number,
  end: number,
  getMedia: (id: string) => Pick<MediaItem, 'name' | 'status'> | undefined
): string[] {
  const names = new Set<string>();
  for (const track of sequence.tracks) {
    if (track.hidden || track.muted) continue;
    for (const clip of track.clips) {
      if (!clip.enabled || !clip.mediaId) continue;
      if (clip.start >= end || clip.start + clip.duration <= start) continue;
      const media = getMedia(clip.mediaId);
      if (!media) names.add(clip.name);
      else if (media.status === 'missing') names.add(media.name);
    }
  }
  return [...names];
}
