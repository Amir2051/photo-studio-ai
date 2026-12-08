import { describe, expect, it } from 'vitest';
import { parseSubtitleTime, parseTranscript, serializeTranscript } from './transcript';

describe('subtitle transcript import', () => {
  it('parses numbered SRT cues and sorts them by time', () => {
    const parsed = parseTranscript('2\n00:00:03,500 --> 00:00:05,000\nSecond cue\n\n1\n00:00:00,000 --> 00:00:02,250\nFirst cue', 'sample.srt');
    expect(parsed.format).toBe('srt');
    expect(parsed.cues.map((cue) => cue.text)).toEqual(['First cue', 'Second cue']);
    expect(parsed.cues[0].end).toBe(2.25);
    expect(parsed.sourceName).toBe('sample.srt');
  });

  it('parses WebVTT cues with cue identifiers and strips presentation tags', () => {
    const parsed = parseTranscript('WEBVTT\n\nintro\n00:00:01.000 --> 00:00:02.500 align:start\n<v Speaker><b>Hello</b> &amp; welcome</v>', 'captions.vtt');
    expect(parsed.format).toBe('vtt');
    expect(parsed.cues[0].text).toBe('Hello & welcome');
  });

  it('supports hour timestamps and rejects invalid ranges', () => {
    expect(parseSubtitleTime('01:02:03.250')).toBe(3723.25);
    expect(() => parseSubtitleTime('00:61:00.000')).toThrow();
  });

  it('rejects empty files and cues with reversed timing', () => {
    expect(() => parseTranscript('not subtitles')).toThrow(/No subtitle cues/);
    expect(() => parseTranscript('00:00:02,000 --> 00:00:01,000\nBad cue')).toThrow(/ends before/);
  });

  it('exports a valid WebVTT document', () => {
    const parsed = parseTranscript('00:00:00,000 --> 00:00:01,250\nHello');
    expect(serializeTranscript(parsed)).toContain('00:00:00.000 --> 00:00:01.250');
  });
  it('preserves WebVTT voice speaker labels as editable speaker metadata', () => {
    const parsed = parseTranscript(
      'WEBVTT\n\n00:00:01.000 --> 00:00:02.500\n<v Host>Hello there</v>\n\n00:00:03.000 --> 00:00:04.000\n<v Guest 1>Welcome</v>',
      'interview.vtt'
    );
    expect(parsed.speakers).toEqual([
      { id: 'speaker-host', label: 'Host' },
      { id: 'speaker-guest-1', label: 'Guest 1' }
    ]);
    expect(parsed.cues.map((cue) => cue.speakerId)).toEqual(['speaker-host', 'speaker-guest-1']);
    expect(parsed.cues.map((cue) => cue.text)).toEqual(['Hello there', 'Welcome']);
  });

  it('round-trips speaker labels when exporting WebVTT', () => {
    const parsed = parseTranscript(
      'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v Host>Good morning</v>',
      'show.vtt'
    );
    expect(serializeTranscript(parsed)).toContain('<v Host>Good morning</v>');
  });

});
