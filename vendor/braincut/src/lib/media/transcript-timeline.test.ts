import { describe, expect, it } from 'vitest';
import { createSequence } from '#lib/project/defaults.ts';
import { createTranscriptCaptionTracks } from './transcript-timeline.ts';
import type { TranscriptDocument } from './transcript.ts';

function transcript(cues: TranscriptDocument['cues'], timelineOffsetSeconds = 0): TranscriptDocument {
  return { format: 'srt', cues, sourceName: 'captions.srt', importedAt: 1, timelineOffsetSeconds };
}

describe('transcript caption timeline conversion', () => {
  it('creates editable title clips on a dedicated caption track', () => {
    const sequence = createSequence({ name: 'Main', width: 1920, height: 1080, fps: 30 });
    const result = createTranscriptCaptionTracks(sequence, transcript([
      { id: 'a', start: 1, end: 2.5, text: 'First caption' },
      { id: 'b', start: 3, end: 4, text: 'Second caption' }
    ]));

    expect(result.addedCount).toBe(2);
    expect(result.tracks).toHaveLength(1);
    expect(result.tracks[0].name).toBe('Captions');
    expect(result.tracks[0].clips.map((clip) => [clip.start, clip.duration])).toEqual([[1, 1.5], [3, 1]]);
    expect(result.tracks[0].clips[0].kind).toBe('title');
    expect(result.tracks[0].clips[0].title?.text).toBe('First caption');
    expect(result.tracks[0].clips[0].title?.box.y).toBe(0.84);
  });

  it('applies timeline offsets and clips captions that begin before zero', () => {
    const sequence = createSequence({ name: 'Main', width: 1920, height: 1080, fps: 25 });
    const result = createTranscriptCaptionTracks(sequence, transcript([
      { id: 'a', start: 0, end: 1, text: 'Partly before zero' },
      { id: 'b', start: 2, end: 3, text: 'Shifted later' }
    ], -0.5));

    expect(result.tracks[0].clips.map((clip) => [clip.start, clip.duration])).toEqual([[0, 0.52], [1.52, 1]]);
  });

  it('puts overlapping speaker cues on separate tracks', () => {
    const sequence = createSequence({ name: 'Main', width: 1920, height: 1080, fps: 30 });
    const result = createTranscriptCaptionTracks(sequence, transcript([
      { id: 'a', start: 1, end: 3, text: 'Speaker one' },
      { id: 'b', start: 2, end: 4, text: 'Speaker two' },
      { id: 'c', start: 4, end: 5, text: 'Speaker one again' }
    ]));

    expect(result.tracks).toHaveLength(2);
    expect(result.tracks[0].clips.map((clip) => clip.title?.text)).toEqual(['Speaker one', 'Speaker one again']);
    expect(result.tracks[1].clips.map((clip) => clip.title?.text)).toEqual(['Speaker two']);
  });

  it('skips invalid cues and cues entirely before the sequence start', () => {
    const sequence = createSequence({ name: 'Main', width: 1920, height: 1080, fps: 30 });
    const result = createTranscriptCaptionTracks(sequence, transcript([
      { id: 'a', start: -4, end: -2, text: 'Before sequence' },
      { id: 'b', start: 2, end: 1, text: 'Invalid timing' },
      { id: 'c', start: 1, end: 2, text: '   ' }
    ]));

    expect(result.addedCount).toBe(0);
    expect(result.skippedCount).toBe(3);
    expect(result.tracks).toHaveLength(0);
  });

  it('does not mutate the source sequence and avoids existing track names', () => {
    const sequence = createSequence({ name: 'Main', width: 1920, height: 1080, fps: 30 });
    sequence.tracks[0].name = 'Captions';
    const result = createTranscriptCaptionTracks(sequence, transcript([
      { id: 'a', start: 1, end: 2, text: 'Caption' }
    ]));

    expect(result.tracks[0].name).toBe('Captions 2');
    expect(sequence.tracks).toHaveLength(6);
    expect(sequence.tracks[0].clips).toHaveLength(0);
  });
  it('creates named speaker tracks for diarized transcript cues', () => {
    const sequence = createSequence({ name: 'Main', width: 1920, height: 1080, fps: 30 });
    const diarized: TranscriptDocument = {
      ...transcript([
        { id: 'a', start: 1, end: 3, text: 'Host speaks', speakerId: 'host' },
        { id: 'b', start: 2, end: 4, text: 'Guest speaks', speakerId: 'guest' },
        { id: 'c', start: 4, end: 5, text: 'Host again', speakerId: 'host' }
      ]),
      speakers: [{ id: 'host', label: 'Host' }, { id: 'guest', label: 'Guest 1' }]
    };
    const result = createTranscriptCaptionTracks(sequence, diarized);
    expect(result.tracks.map((track) => track.name)).toEqual(['Host', 'Guest 1']);
    expect(result.tracks[0].clips.map((clip) => clip.title?.text)).toEqual(['Host speaks', 'Host again']);
    expect(result.tracks[1].clips.map((clip) => clip.title?.text)).toEqual(['Guest speaks']);
  });

});
