import { describe, expect, it } from 'vitest';
import { createClipFromMedia, createSequence } from '#lib/project/defaults.ts';
import type { MediaItem } from '#lib/project/types.ts';
import { missingMediaForRange } from './render-preflight';

function media(id: string, name: string, status: MediaItem['status'] = 'ready'): MediaItem {
  return {
    id, name, kind: 'video', binId: null, duration: 8, width: 1920, height: 1080,
    fps: 30, hasVideo: true, hasAudio: true, channels: 2, sampleRate: 48000,
    videoCodec: 'avc', audioCodec: 'aac', container: 'mp4', mimeType: 'video/mp4',
    fileSize: 1024, rotation: 0, alpha: false, status, proxy: null, converted: null,
    thumbnail: null, label: 'none', addedAt: 0
  };
}

describe('missingMediaForRange', () => {
  it('lists unavailable sources used by enabled clips in the selected range', () => {
    const sequence = createSequence({ name: 'Cut', width: 1920, height: 1080, fps: 30 });
    const missing = media('gone', 'offline-source.mp4', 'missing');
    const ready = media('ready', 'online-source.mp4');
    const missingClip = createClipFromMedia(missing, 0, { fps: 30 }).video!;
    const readyClip = createClipFromMedia(ready, 4, { fps: 30 }).video!;
    const outsideClip = createClipFromMedia(media('outside', 'outside.mp4'), 10, { fps: 30 }).video!;
    const disabledClip = createClipFromMedia(media('disabled', 'disabled.mp4', 'missing'), 1, { fps: 30 }).video!;
    disabledClip.enabled = false;
    sequence.tracks[0].clips.push(missingClip, readyClip, outsideClip, disabledClip);

    const byId = new Map([
      ['gone', missing],
      ['ready', ready],
      ['outside', media('outside', 'outside.mp4')],
      ['disabled', media('disabled', 'disabled.mp4', 'missing')]
    ]);
    expect(missingMediaForRange(sequence, 0, 8, (id) => byId.get(id))).toEqual(['offline-source.mp4']);
  });

  it('does not block on muted, hidden, or non-overlapping tracks', () => {
    const sequence = createSequence({ name: 'Cut', width: 1920, height: 1080, fps: 30 });
    const hiddenClip = createClipFromMedia(media('hidden', 'hidden.mp4', 'missing'), 0, { fps: 30 }).video!;
    sequence.tracks[0].hidden = true;
    sequence.tracks[0].clips.push(hiddenClip);
    const mutedTrack = sequence.tracks.find((track) => track.kind === 'audio')!;
    mutedTrack.muted = true;
    const mutedClip = createClipFromMedia(media('muted', 'muted.mp4', 'missing'), 0, { kind: 'audio', fps: 30 }).audio!;
    mutedTrack.clips.push(mutedClip);

    expect(missingMediaForRange(sequence, 0, 8, () => undefined)).toEqual([]);
  });

  it('uses the clip name when the media record is absent', () => {
    const sequence = createSequence({ name: 'Cut', width: 1920, height: 1080, fps: 30 });
    const clip = createClipFromMedia(media('gone', 'missing-record.mp4'), 0, { fps: 30 }).video!;
    sequence.tracks[0].clips.push(clip);
    expect(missingMediaForRange(sequence, 0, 8, () => undefined)).toEqual(['missing-record.mp4']);
  });

  it('deduplicates repeated clips that reference the same missing source', () => {
    const sequence = createSequence({ name: 'Cut', width: 1920, height: 1080, fps: 30 });
    const source = media('gone', 'same-file.mp4', 'missing');
    sequence.tracks[0].clips.push(
      createClipFromMedia(source, 0, { fps: 30 }).video!,
      createClipFromMedia(source, 4, { fps: 30 }).video!
    );
    expect(missingMediaForRange(sequence, 0, 8, () => source)).toEqual(['same-file.mp4']);
  });
});
