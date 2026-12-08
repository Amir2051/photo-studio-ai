import { createTitleClip, createTrack } from '#lib/project/defaults.ts';
import { snapToFrame } from '#lib/project/time.ts';
import type { Sequence, Track } from '#lib/project/types.ts';
import type { TranscriptDocument } from './transcript.ts';

export interface TranscriptTimelineResult {
  tracks: Track[];
  addedCount: number;
  skippedCount: number;
}

/** Build editable title clips on dedicated video tracks without changing the sequence. */
export function createTranscriptCaptionTracks(
  sequence: Pick<Sequence, 'fps' | 'height' | 'tracks'>,
  transcript: TranscriptDocument,
): TranscriptTimelineResult {
  const fps = Number.isFinite(sequence.fps) && sequence.fps > 0 ? sequence.fps : 30;
  const frame = 1 / fps;
  const offset = Number.isFinite(transcript.timelineOffsetSeconds) ? transcript.timelineOffsetSeconds ?? 0 : 0;
  const lanes: Array<{ track: Track; end: number; speakerId?: string }> = [];
  const speakerLabels = new Map((transcript.speakers ?? []).map((speaker) => [speaker.id, speaker.label]));
  const existingNames = new Set(sequence.tracks.map((track) => track.name));
  let addedCount = 0;
  let skippedCount = 0;

  const cues = [...transcript.cues].sort((a, b) => a.start - b.start || a.end - b.end);
  for (const cue of cues) {
    if (!Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.end <= cue.start || !cue.text.trim()) {
      skippedCount += 1;
      continue;
    }

    const sourceStart = cue.start + offset;
    const sourceEnd = cue.end + offset;
    if (sourceEnd <= 0) {
      skippedCount += 1;
      continue;
    }

    const start = snapToFrame(Math.max(0, sourceStart), fps);
    const end = snapToFrame(sourceEnd, fps);
    const duration = Math.max(frame, end - start);
    if (!Number.isFinite(start) || !Number.isFinite(duration) || duration <= 0) {
      skippedCount += 1;
      continue;
    }

    // Subtitle sources can contain simultaneous speakers. Keep overlapping
    // cues on separate video tracks so no cue overwrites another.
    let lane = lanes.find((candidate) => candidate.speakerId === cue.speakerId && candidate.end <= start + 1e-6);
    if (!lane) {
      const track = createTrack('video', sequence.tracks.filter((item) => item.kind === 'video').length + lanes.length);
      const baseName = cue.speakerId ? (speakerLabels.get(cue.speakerId) ?? 'Speaker') : 'Captions';
      let name = baseName;
      let serial = 2;
      while (existingNames.has(name)) name = `${baseName} ${serial++}`;
      existingNames.add(name);
      track.name = name;
      track.height = 48;
      lane = { track, end: 0, speakerId: cue.speakerId };
      lanes.push(lane);
    }

    const clip = createTitleClip(start, duration, cue.text.trim());
    clip.name = cue.text.replace(/\s+/g, ' ').trim().slice(0, 42) || 'Caption';
    if (clip.title) {
      clip.title.fontSize = Math.round(Math.min(64, Math.max(28, sequence.height * 0.044)));
      clip.title.fontWeight = 700;
      clip.title.color = '#ffffff';
      clip.title.align = 'center';
      clip.title.stroke = { color: '#000000', width: Math.max(2, Math.round(sequence.height * 0.003)) };
      clip.title.shadow = { color: '#000000', blur: 4, x: 0, y: 2 };
      clip.title.background = { color: '#111827', padding: Math.max(10, Math.round(sequence.height * 0.012)) };
      clip.title.box = { x: 0.06, y: 0.84, width: 0.88 };
    }
    lane.track.clips.push(clip);
    lane.end = start + duration;
    addedCount += 1;
  }

  for (const lane of lanes) lane.track.clips.sort((a, b) => a.start - b.start);
  return { tracks: lanes.map((lane) => lane.track), addedCount, skippedCount };
}
