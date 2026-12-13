export interface ExportClip {
  id: string;
  kind: 'video' | 'audio';
  start: number;
  end: number;
  timelineStart: number;
  volume: number;
  muted: boolean;
  eqLow: number;
  eqMid: number;
  eqHigh: number;
  compression: number;
  rumbleCut: number;
  noiseGate: number;
  transition: 'cut' | 'fade';
  transitionDuration: number;
  playbackRate?: number;
  brightness?: number;
  contrast?: number;
  saturation?: number;
  gamma?: number;
  opacity?: number;
  fitMode?: 'contain' | 'cover';
  track?: number;
}
export interface ExportText {
  id: string;
  text: string;
  start: number;
  end: number;
  position?: 'top' | 'center' | 'bottom';
  color?: string;
  size?: number;
}
export interface ExportGraph {
  filterComplex: string;
  duration: number;
  hasAudio: boolean;
  videoSize: string;
  imageOverlayInputs: number;
}

const number = (value: number): string => String(Math.round(value * 1000) / 1000);
export const getExportSize = (aspect: string, resolution = '1080p'): string => {
  const base = resolution === '4k' ? 2160 : resolution === '720p' ? 720 : 1080;
  if (aspect === '9:16') return `${base}:${Math.round((base * 16) / 9)}`;
  if (aspect === '1:1') return `${base}:${base}`;
  return `${Math.round((base * 16) / 9)}:${base}`;
};

export const buildMediaExportGraph = (
  clips: ExportClip[],
  overlays: ExportText[],
  subtitles: ExportText[],
  aspect: string,
  embeddedAudioIndices: number[] = [],
  resolution = '1080p',
  frameRate = 30,
): ExportGraph => {
  const duration = clips.reduce(
    (max, clip) => Math.max(
      max,
      clip.timelineStart + Math.max(0, clip.end - clip.start) / Math.max(0.05, clip.playbackRate ?? 1),
    ),
    0,
  );
  const video = clips
    .map((clip, inputIndex) => ({ clip, inputIndex }))
    .filter(({ clip }) => clip.kind === 'video')
    .sort((a, b) => (a.clip.track ?? 0) - (b.clip.track ?? 0) || a.clip.timelineStart - b.clip.timelineStart);
  const audio = clips
    .map((clip, inputIndex) => ({ clip, inputIndex }))
    .filter(({ clip }) => clip.kind === 'audio');
  const size = getExportSize(aspect, resolution);
  const filters: string[] = [];
  if (!video.length) throw new Error('At least one video clip is required for MP4 export.');
  filters.push(
    `color=c=black:s=${size.replace(':', 'x')}:r=${frameRate}:d=${number(duration)},format=rgba[base0]`,
  );
  video.forEach(({ clip, inputIndex }, index) => {
    const length = Math.max(0.05, clip.end - clip.start);
    const speed = Math.max(0.05, clip.playbackRate ?? 1);
    const fade = clip.transition === 'fade' ? Math.min(clip.transitionDuration, length / speed) : 0;
    const width = size.split(':')[0];
    const height = size.split(':')[1];
    const scale = clip.fitMode === 'cover'
      ? `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`
      : `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${size}:(ow-iw)/2:(oh-ih)/2`;
    const color = `eq=brightness=${number(clip.brightness ?? 0)}:contrast=${number(clip.contrast ?? 1)}:saturation=${number(clip.saturation ?? 1)}:gamma=${number(clip.gamma ?? 1)}`;
    const opacity = Math.min(1, Math.max(0, clip.opacity ?? 1));
    filters.push(
      `[${inputIndex}:v]trim=start=${number(clip.start)}:duration=${number(length)},setpts=(PTS-STARTPTS)/${number(speed)},${scale},setsar=1,${color},fps=${frameRate},format=rgba,colorchannelmixer=aa=${number(opacity)}${fade ? `,fade=t=in:st=0:d=${number(fade)}:alpha=1` : ''},setpts=PTS-STARTPTS+${number(clip.timelineStart)}/TB[v${index}]`,
    );
    filters.push(
      `[base${index}][v${index}]overlay=eof_action=pass:shortest=0:format=auto[base${index + 1}]`,
    );
  });
  let videoLabel = `base${video.length}`;
  const textItems = [
    ...overlays.map((item) => ({ ...item, kind: 'title' as const })),
    ...subtitles.map((item) => ({ ...item, kind: 'subtitle' as const })),
  ];
  textItems.forEach((item, index) => {
    const inputIndex = clips.length + index;
    filters.push(
      `[${videoLabel}][${inputIndex}:v]overlay=eof_action=pass:shortest=0:format=auto:enable='between(t,${number(item.start)},${number(item.end)})'[text${index}]`,
    );
    videoLabel = `text${index}`;
  });
  filters.push(`[${videoLabel}]format=yuv420p[vout]`);
  const audioSources = [
    ...audio.map(({ clip, inputIndex }) => ({ clip, inputIndex, embedded: false })),
    ...video
      .filter(({ inputIndex }) => embeddedAudioIndices.includes(inputIndex))
      .map(({ clip, inputIndex }) => ({ clip, inputIndex, embedded: true })),
  ];
  audioSources.forEach(({ clip, inputIndex, embedded }, index) => {
    const length = Math.max(0.05, clip.end - clip.start);
    const speed = Math.max(0.05, clip.playbackRate ?? 1);
    const delay = Math.max(0, Math.round(clip.timelineStart * 1000));
    if (embedded) {
      filters.push(
        `[${inputIndex}:a]atrim=start=${number(clip.start)}:duration=${number(length)},asetpts=PTS-STARTPTS,${speed === 1 ? 'anull' : `atempo=${number(speed)}`},volume=${clip.muted ? 0 : number(clip.volume)},adelay=${delay}|${delay}[a${index}]`,
      );
      return;
    }
    const gate =
      clip.noiseGate > 0
        ? `,agate=threshold=${number(0.001 + clip.noiseGate * 0.0005)}:ratio=4:attack=10:release=150`
        : '';
    const highpass =
      clip.rumbleCut > 0 ? `,highpass=f=${Math.round(70 + clip.rumbleCut * 1.8)}` : '';
    const compression =
      clip.compression > 0
        ? `,acompressor=threshold=${number(-8 - clip.compression * 0.42)}dB:ratio=${number(1 + clip.compression * 0.18)}:attack=20:release=180`
        : '';
    filters.push(
      `[${inputIndex}:a]atrim=start=${number(clip.start)}:duration=${number(length)},asetpts=PTS-STARTPTS,${speed === 1 ? 'anull' : `atempo=${number(speed)}`},volume=${clip.muted ? 0 : number(clip.volume)},bass=g=${number(clip.eqLow)}:f=180,equalizer=f=1200:t=q:w=0.8:g=${number(clip.eqMid)},treble=g=${number(clip.eqHigh)}:f=6500${highpass}${compression}${gate},adelay=${delay}|${delay}[a${index}]`,
    );
  });
  if (audioSources.length > 1) {
    filters.push(
      `${audioSources.map((_, index) => `[a${index}]`).join('')}amix=inputs=${audioSources.length}:duration=longest:dropout_transition=0:normalize=0[aout]`,
    );
  } else if (audioSources.length === 1) {
    filters.push('[a0]anull[aout]');
  }
  return {
    filterComplex: filters.join(';'),
    duration,
    hasAudio: audioSources.length > 0,
    videoSize: size,
    imageOverlayInputs: textItems.length,
  };
};

export const toSrt = (cues: ExportText[]): string => {
  const stamp = (seconds: number): string => {
    const milliseconds = Math.max(0, Math.round(seconds * 1000));
    const hours = Math.floor(milliseconds / 3600000);
    const minutes = Math.floor((milliseconds % 3600000) / 60000);
    const secs = Math.floor((milliseconds % 60000) / 1000);
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(milliseconds % 1000).padStart(3, '0')}`;
  };
  return cues
    .slice()
    .sort((a, b) => a.start - b.start)
    .map((cue, index) => `${index + 1}\n${stamp(cue.start)} --> ${stamp(cue.end)}\n${cue.text}\n`)
    .join('\n');
};
