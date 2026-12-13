import { describe, expect, it } from 'vitest';
import {
  buildMediaExportGraph,
  getExportSize,
  toSrt,
  type ExportClip,
} from '../src/lib/mediaExportGraph';

const clip = (patch: Partial<ExportClip> = {}): ExportClip => ({
  id: 'one',
  kind: 'video',
  start: 2,
  end: 7,
  timelineStart: 4,
  volume: 1,
  muted: false,
  eqLow: 0,
  eqMid: 0,
  eqHigh: 0,
  compression: 0,
  rumbleCut: 0,
  noiseGate: 0,
  transition: 'cut',
  transitionDuration: 0.5,
  ...patch,
});

describe('media export graph', () => {
  it('preserves clip source trim and timeline placement', () => {
    const graph = buildMediaExportGraph([clip()], [], [], '16:9');
    expect(graph.duration).toBe(9);
    expect(graph.filterComplex).toContain('trim=start=2:duration=5');
    expect(graph.filterComplex).toContain('setpts=PTS-STARTPTS+4/TB');
    expect(graph.filterComplex).toContain('color=c=black:s=1920x1080:r=30:d=9');
  });

  it('builds overlapping video layers and a fade-in transition', () => {
    const graph = buildMediaExportGraph(
      [
        clip({ id: 'a', end: 6 }),
        clip({
          id: 'b',
          start: 0,
          end: 4,
          timelineStart: 5,
          transition: 'fade',
          transitionDuration: 1,
        }),
      ],
      [],
      [],
      '9:16',
    );
    expect(graph.filterComplex).toContain('fade=t=in:st=0:d=1:alpha=1');
    expect(graph.filterComplex).toContain('overlay=eof_action=pass:shortest=0');
    expect(graph.videoSize).toBe('1080:1920');
    expect(graph.duration).toBe(9);
  });

  it('mixes audio clips with independent timeline delays and processing', () => {
    const graph = buildMediaExportGraph(
      [
        clip(),
        clip({
          id: 'audio-a',
          kind: 'audio',
          timelineStart: 1.25,
          volume: 0.5,
          eqLow: 2,
          compression: 20,
          noiseGate: 50,
        }),
        clip({ id: 'audio-b', kind: 'audio', timelineStart: 3 }),
      ],
      [],
      [],
      '1:1',
    );
    expect(graph.hasAudio).toBe(true);
    expect(graph.filterComplex).toContain('adelay=1250|1250');
    expect(graph.filterComplex).toContain('volume=0.5');
    expect(graph.filterComplex).toContain('amix=inputs=2');
    expect(graph.filterComplex).toContain('agate=threshold=');
    expect(graph.videoSize).toBe('1080:1080');
  });

  it('composites timed title and subtitle image overlays', () => {
    const graph = buildMediaExportGraph(
      [clip()],
      [{ id: 't', text: 'A title', start: 1, end: 3, position: 'top', color: '#ffcc00', size: 50 }],
      [{ id: 's', text: 'A caption', start: 2, end: 4 }],
      '16:9',
    );
    expect(graph.filterComplex).toContain('[1:v]overlay=');
    expect(graph.imageOverlayInputs).toBe(2);
    expect(graph.filterComplex).toContain('[2:v]overlay=');
    expect(graph.filterComplex).toContain("enable='between(t,1,3)'");
    expect(graph.filterComplex).toContain('format=yuv420p[vout]');
  });


  it('applies clip speed and color corrections to the final render graph', () => {
    const graph = buildMediaExportGraph(
      [clip({ playbackRate: 2, brightness: 0.12, contrast: 1.2, saturation: 1.4, gamma: 0.9, opacity: 0.8, fitMode: 'cover' })],
      [],
      [],
      '16:9',
      [],
      '4k',
      60,
    );
    expect(graph.duration).toBe(6.5);
    expect(graph.videoSize).toBe('3840:2160');
    expect(graph.filterComplex).toContain('setpts=(PTS-STARTPTS)/2');
    expect(graph.filterComplex).toContain('scale=3840:2160:force_original_aspect_ratio=increase,crop=3840:2160');
    expect(graph.filterComplex).toContain('eq=brightness=0.12:contrast=1.2:saturation=1.4:gamma=0.9');
    expect(graph.filterComplex).toContain('colorchannelmixer=aa=0.8');
    expect(graph.filterComplex).toContain('fps=60');
  });

  it('uses source-time speed when calculating timeline duration', () => {
    const graph = buildMediaExportGraph([clip({ playbackRate: 0.5 })], [], [], '16:9', [], '720p', 24);
    expect(graph.duration).toBe(14);
    expect(graph.videoSize).toBe('1280:720');
    expect(graph.filterComplex).toContain('setpts=(PTS-STARTPTS)/0.5');
    expect(graph.filterComplex).toContain('fps=24');
  });

  it('creates ordered SRT captions with millisecond timestamps', () => {
    expect(
      toSrt([
        { id: 'b', text: 'Second', start: 2.5, end: 4 },
        { id: 'a', text: 'First', start: 0, end: 2.25 },
      ]),
    ).toBe('1\n00:00:00,000 --> 00:00:02,250\nFirst\n\n2\n00:00:02,500 --> 00:00:04,000\nSecond\n');
  });

  it('includes embedded camera audio when the input probe finds an audio stream', () => {
    const graph = buildMediaExportGraph(
      [clip(), clip({ id: 'music', kind: 'audio', timelineStart: 1 })],
      [],
      [],
      '16:9',
      [0],
    );
    expect(graph.filterComplex).toContain('[0:a]atrim=start=2:duration=5');
    expect(graph.filterComplex).toContain('[1:a]atrim=start=2:duration=5');
    expect(graph.filterComplex).toContain('amix=inputs=2');
    expect(graph.hasAudio).toBe(true);
  });

  it('rejects exports with no video track and maps aspect ratios', () => {
    expect(() => buildMediaExportGraph([clip({ kind: 'audio' })], [], [], '16:9')).toThrow();
    expect(getExportSize('9:16')).toBe('1080:1920');
    expect(getExportSize('1:1')).toBe('1080:1080');
  });
});
