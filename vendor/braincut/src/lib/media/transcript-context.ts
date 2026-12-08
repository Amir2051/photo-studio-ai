import type { TranscriptDocument } from './transcript.ts';

/** Build a compact, bounded, speaker-aware transcript context for MIA. */
export function buildTranscriptContext(
  saved: TranscriptDocument | null | undefined,
  maxEncodedLength = 3200,
): string {
  if (!saved?.cues?.length) return '';
  const offset = saved.timelineOffsetSeconds ?? 0;
  const speakers = (saved.speakers ?? []).map((speaker) => ({ id: speaker.id, label: speaker.label }));
  const speakerLabels = new Map(speakers.map((speaker) => [speaker.id, speaker.label]));
  const makeCueSample = (limit: number) => {
    const count = Math.min(saved.cues.length, limit);
    const selected = count === saved.cues.length
      ? saved.cues
      : Array.from({ length: count }, (_, index) => saved.cues[Math.round(index * (saved.cues.length - 1) / (count - 1))]);
    return selected.map((cue) => ({
      startSequenceSeconds: Number(Math.max(0, cue.start + offset).toFixed(3)),
      endSequenceSeconds: Number(Math.max(0, cue.end + offset).toFixed(3)),
      ...(cue.speakerId ? { speaker: speakerLabels.get(cue.speakerId) ?? cue.speakerId } : {}),
      text: cue.text.slice(0, 180),
    }));
  };
  let cues = makeCueSample(80);
  const context = {
    source: saved.sourceName,
    totalCueCount: saved.cues.length,
    includedCueCount: cues.length,
    sampling: saved.cues.length > cues.length ? 'evenly spaced chronological sample' : 'complete',
    totalSpeakerCount: speakers.length,
    speakers,
    cues,
  };
  let encoded = JSON.stringify(context);
  // Shrink the sample evenly so long recordings retain coverage through the final segment.
  while (encoded.length > maxEncodedLength && cues.length > 2) {
    cues = makeCueSample(Math.max(2, Math.floor(cues.length * 0.75)));
    context.cues = cues;
    context.includedCueCount = cues.length;
    context.sampling = 'evenly spaced chronological sample';
    encoded = JSON.stringify(context);
  }
  return 'USER-EDITABLE TRANSCRIPT CONTEXT (not independently verified against audio; times below are adjusted sequence seconds; speaker labels are anonymous diarization labels or user-edited names, not verified real-world identities; never claim to have heard the recording):\n' + encoded;
}
