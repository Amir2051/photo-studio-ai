import { describe, expect, it } from 'vitest';
import { buildTranscriptContext } from './transcript-context.ts';
import type { TranscriptDocument } from './transcript.ts';

const sample: TranscriptDocument = {
  format: 'vtt', sourceName: 'interview.vtt', importedAt: 1, timelineOffsetSeconds: 2.5,
  speakers: [
    { id: 'speaker-host', label: 'Host' },
    { id: 'speaker-guest', label: 'Guest 1' },
  ],
  cues: [
    { id: 'cue-1', start: 1, end: 2, text: 'Welcome to the show.', speakerId: 'speaker-host' },
    { id: 'cue-2', start: 2.2, end: 4, text: 'Thanks for having me.', speakerId: 'speaker-guest' },
  ],
};

describe('buildTranscriptContext', () => {
  it('includes speaker labels and timeline-offset-adjusted cue times', () => {
    const result = buildTranscriptContext(sample);
    expect(result).toContain('not independently verified against audio');
    const json = JSON.parse(result.slice(result.indexOf('{')));
    expect(json.speakers.map((speaker: { label: string }) => speaker.label)).toEqual(['Host', 'Guest 1']);
    expect(json.cues[0]).toMatchObject({ startSequenceSeconds: 3.5, endSequenceSeconds: 4.5, speaker: 'Host' });
    expect(json.cues[1]).toMatchObject({ startSequenceSeconds: 4.7, speaker: 'Guest 1' });
  });

  it('returns no context when there is no transcript', () => {
    expect(buildTranscriptContext(null)).toBe('');
    expect(buildTranscriptContext({ ...sample, cues: [] })).toBe('');
  });

  it('bounds transcript size without producing malformed JSON', () => {
    const manyCues = Array.from({ length: 80 }, (_, index) => ({
      id: `cue-${index}`, start: index, end: index + 0.8, text: `Dialogue ${index} `.repeat(20),
      speakerId: 'speaker-host',
    }));
    const result = buildTranscriptContext({ ...sample, cues: manyCues }, 900);
    const json = JSON.parse(result.slice(result.indexOf('{')));
    expect(json.includedCueCount).toBe(json.cues.length);
    expect(json.cues.length).toBeLessThan(80);
    expect(json.totalCueCount).toBe(80);
  });
  it('samples across the full recording instead of only the opening cues', () => {
    const longTranscript: TranscriptDocument = {
      ...sample,
      cues: Array.from({ length: 160 }, (_, index) => ({
        id: `cue-${index}`, start: index * 3, end: index * 3 + 1, text: `Segment ${index}`,
        speakerId: index % 2 ? 'speaker-guest' : 'speaker-host',
      })),
    };
    const result = buildTranscriptContext(longTranscript);
    const json = JSON.parse(result.slice(result.indexOf('{')));
    expect(json.totalCueCount).toBe(160);
    expect(json.includedCueCount).toBe(json.cues.length);
    expect(json.includedCueCount).toBeLessThanOrEqual(80);
    expect(json.sampling).toContain('evenly spaced');
    expect(json.cues[0].text).toBe('Segment 0');
    expect(json.cues.at(-1).text).toBe('Segment 159');
  });

});
