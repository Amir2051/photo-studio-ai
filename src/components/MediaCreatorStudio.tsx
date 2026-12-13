import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getWaveformPeaks } from '../lib/mediaWaveform';
import { AUDIO_FILE_ACCEPT, classifyMediaFile, VIDEO_FILE_ACCEPT } from '../lib/mediaImport';
import { loadMediaFfmpeg } from '../lib/mediaFfmpeg';
import { buildMediaExportGraph, toSrt } from '../lib/mediaExportGraph';
import {
  findClipsAt,
  getClipLength,
  getSourceTime,
  getTimelineDuration,
  splitTimelineClip,
} from '../lib/mediaTimeline';

type MediaKind = 'video' | 'audio';
type MediaClip = {
  id: string;
  file: File;
  url: string;
  kind: MediaKind;
  duration: number;
  start: number;
  end: number;
  timelineStart: number;
  track: number;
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
  playbackRate: number;
  brightness: number;
  contrast: number;
  saturation: number;
  gamma: number;
  opacity: number;
  fitMode: 'contain' | 'cover';
};
type Suite = 'video' | 'podcast' | 'publish';
type TextOverlay = {
  id: string;
  text: string;
  start: number;
  end: number;
  position: 'top' | 'center' | 'bottom';
  color: string;
  size: number;
};
type SubtitleCue = { id: string; start: number; end: number; text: string };
const formatTime = (value: number) => {
  if (!Number.isFinite(value)) return '00:00';
  const total = Math.max(0, Math.floor(value));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};

export default function MediaCreatorStudio({ onBack, initialSuite = 'video' }: { onBack: () => void; initialSuite?: Suite }): React.JSX.Element {
  const [suite, setSuite] = useState<Suite>(initialSuite);
  const [clips, setClips] = useState<MediaClip[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState(
    'Import video or audio to start a local project. Your media stays on this device.',
  );
  const [aspect, setAspect] = useState('16:9');
  const [resolution, setResolution] = useState('1080p');
  const [frameRate, setFrameRate] = useState(30);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [waveforms, setWaveforms] = useState<Record<string, number[]>>({});
  const [projectName, setProjectName] = useState('Untitled creator project');
  const [overlays, setOverlays] = useState<TextOverlay[]>([]);
  const [subtitles, setSubtitles] = useState<SubtitleCue[]>([]);
  const [subtitleDraft, setSubtitleDraft] = useState('');
  const [overlayDraft, setOverlayDraft] = useState('');
  const [ffmpegReady, setFfmpegReady] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const videoRefs = useRef(new Map<string, HTMLVideoElement>());
  const audioRefs = useRef(new Map<string, HTMLAudioElement>());
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioNodesRef = useRef(
    new Map<
      string,
      {
        gain: GainNode;
        highpass: BiquadFilterNode;
        low: BiquadFilterNode;
        mid: BiquadFilterNode;
        high: BiquadFilterNode;
        compressor: DynamicsCompressorNode;
        gate: GainNode;
        analyser: AnalyserNode;
      }
    >(),
  );
  const dragRef = useRef<{
    id: string;
    pointerX: number;
    start: number;
    track: number;
    laneWidth: number;
    mode: 'move' | 'trim-start' | 'trim-end';
    sourceStart: number;
    sourceEnd: number;
  } | null>(null);
  const animationRef = useRef<number | null>(null);
  const lastFrameRef = useRef<number | null>(null);
  const clipsRef = useRef(clips);
  const playheadRef = useRef(playhead);
  const playingRef = useRef(playing);
  const selected = clips.find((clip) => clip.id === selectedId) ?? null;
  const totalDuration = useMemo(() => getTimelineDuration(clips), [clips]);
  const activeVideos = useMemo(() => findClipsAt(clips, playhead, 'video'), [clips, playhead]);
  const audioClips = clips.filter((clip) => clip.kind === 'audio');
  const timelineScale = Math.max(totalDuration, 30);

  useEffect(() => {
    clipsRef.current = clips;
  }, [clips]);
  useEffect(() => {
    playheadRef.current = playhead;
  }, [playhead]);
  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);
  useEffect(() => () => clipsRef.current.forEach((clip) => URL.revokeObjectURL(clip.url)), []);
  useEffect(() => {
    const move = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const lane = document.querySelector('.creator-track-lane');
      if (!lane) return;
      const delta = ((event.clientX - drag.pointerX) / drag.laneWidth) * timelineScale;
      const trackRows = Array.from(document.querySelectorAll<HTMLElement>('.creator-track'));
      const row = trackRows.find((item) => {
        const rect = item.getBoundingClientRect();
        return event.clientY >= rect.top && event.clientY <= rect.bottom;
      });
      const rowIndex = row ? trackRows.indexOf(row) : drag.track;
      const movingClip = clipsRef.current.find((clip) => clip.id === drag.id);
      if (!movingClip) return;
      if (drag.mode === 'trim-start') {
        const nextSourceStart = Math.max(
          0,
          Math.min(drag.sourceEnd - 0.05, drag.sourceStart + delta * movingClip.playbackRate),
        );
        const sourceDelta = nextSourceStart - drag.sourceStart;
        updateClip(drag.id, {
          start: nextSourceStart,
          timelineStart: Math.max(0, drag.start + sourceDelta / movingClip.playbackRate),
        });
        return;
      }
      if (drag.mode === 'trim-end') {
        updateClip(drag.id, {
          end: Math.max(
            drag.sourceStart + 0.05,
            Math.min(movingClip.duration, drag.sourceEnd + delta * movingClip.playbackRate),
          ),
        });
        return;
      }
      const nextTrack = movingClip.kind === 'video'
        ? Math.max(0, Math.min(2, rowIndex))
        : Math.max(3, Math.min(5, rowIndex < 3 ? drag.track : rowIndex));
      updateClip(drag.id, {
        timelineStart: Math.max(0, drag.start + delta),
        track: nextTrack,
      });
    };
    const end = () => {
      dragRef.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
  }, [timelineScale]);

  const importFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    const additions: MediaClip[] = [];
    for (const file of Array.from(files)) {
      const kind: MediaKind | null = classifyMediaFile(file);
      if (!kind) continue;
      const probeUrl = URL.createObjectURL(file);
      const duration = await new Promise<number>((resolve) => {
        const probe = document.createElement(kind);
        probe.preload = 'metadata';
        probe.onloadedmetadata = () => {
          resolve(Number.isFinite(probe.duration) ? probe.duration : 0);
          URL.revokeObjectURL(probeUrl);
        };
        probe.onerror = () => {
          resolve(0);
          URL.revokeObjectURL(probeUrl);
        };
        probe.src = probeUrl;
      });
      const timelineStart =
        kind === 'video'
          ? Math.max(
              0,
              ...clipsRef.current
                .filter((clip) => clip.kind === 'video')
                .map((clip) => clip.timelineStart + getClipLength(clip)),
              ...additions
                .filter((clip) => clip.kind === 'video')
                .map((clip) => clip.timelineStart + getClipLength(clip)),
            )
          : 0;
      if (!Number.isFinite(duration) || duration <= 0) {
        URL.revokeObjectURL(probeUrl);
        setNotice(`${file.name}: the browser could not read its duration or decode its media. Try an H.264/AAC MP4 or WAV/MP3 source.`);
        continue;
      }
      additions.push({
        id: crypto.randomUUID(),
        file,
        url: URL.createObjectURL(file),
        kind,
        duration,
        start: 0,
        end: duration,
        timelineStart,
        track: kind === 'video' ? 0 : 3,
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
        playbackRate: 1,
        brightness: 0,
        contrast: 1,
        saturation: 1,
        gamma: 1,
        opacity: 1,
        fitMode: 'contain',
      });
    }
    if (!additions.length) {
      setNotice('No usable media was imported. Choose a video or audio file with a readable duration.');
      return;
    }
    setClips((current) => [...current, ...additions]);
    for (const clip of additions.filter((item) => item.kind === 'audio')) {
      void (async () => {
        let context: AudioContext | null = null;
        try {
          const Context = window.AudioContext;
          if (!Context) return;
          context = new Context();
          const decoded = await context.decodeAudioData(await clip.file.arrayBuffer());
          const peaks = getWaveformPeaks(decoded.getChannelData(0), 900);
          setWaveforms((current) => ({ ...current, [clip.id]: peaks }));
        } catch {
          setNotice('Audio imported. Waveform decoding is unavailable for this file format.');
        } finally {
          await context?.close().catch(() => undefined);
        }
      })();
    }
    setSelectedId(additions[0].id);
    setPlayhead(0);
    setNotice(
      `${additions.length} media file${additions.length === 1 ? '' : 's'} added. Video clips are appended to Video 1; audio clips start together on Audio 1.`,
    );
  };

  const updateClip = (id: string, patch: Partial<MediaClip>) =>
    setClips((items) => items.map((clip) => (clip.id === id ? { ...clip, ...patch } : clip)));
  const ensureAudioGraph = (clip: MediaClip, element: HTMLAudioElement) => {
    let context = audioContextRef.current;
    if (!context) {
      context = new AudioContext();
      audioContextRef.current = context;
    }
    let nodes = audioNodesRef.current.get(clip.id);
    if (!nodes) {
      const source = context.createMediaElementSource(element);
      const highpass = context.createBiquadFilter();
      highpass.type = 'highpass';
      const low = context.createBiquadFilter();
      low.type = 'lowshelf';
      low.frequency.value = 180;
      const mid = context.createBiquadFilter();
      mid.type = 'peaking';
      mid.frequency.value = 1200;
      mid.Q.value = 0.8;
      const high = context.createBiquadFilter();
      high.type = 'highshelf';
      high.frequency.value = 6500;
      const compressor = context.createDynamicsCompressor();
      const gain = context.createGain();
      source.connect(highpass);
      highpass.connect(low);
      low.connect(mid);
      mid.connect(high);
      high.connect(compressor);
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      const gate = context.createGain();
      compressor.connect(analyser);
      analyser.connect(gate);
      gate.connect(gain);
      gain.connect(context.destination);
      nodes = { gain, highpass, low, mid, high, compressor, gate, analyser };
      audioNodesRef.current.set(clip.id, nodes);
    }
    nodes.highpass.frequency.setTargetAtTime(
      clip.rumbleCut ? 70 + clip.rumbleCut * 1.8 : 20,
      context.currentTime,
      0.03,
    );
    nodes.low.gain.setTargetAtTime(clip.eqLow, context.currentTime, 0.03);
    nodes.mid.gain.setTargetAtTime(clip.eqMid, context.currentTime, 0.03);
    nodes.high.gain.setTargetAtTime(clip.eqHigh, context.currentTime, 0.03);
    nodes.compressor.threshold.setTargetAtTime(
      -8 - clip.compression * 0.42,
      context.currentTime,
      0.03,
    );
    nodes.compressor.ratio.setTargetAtTime(1 + clip.compression * 0.18, context.currentTime, 0.03);
    nodes.gate.gain.setTargetAtTime(clip.noiseGate ? 1 : 1, context.currentTime, 0.03);
    nodes.gain.gain.setTargetAtTime(clip.muted ? 0 : clip.volume, context.currentTime, 0.03);
    return { context, nodes };
  };

  useEffect(() => {
    clips
      .filter((clip) => clip.kind === 'audio')
      .forEach((clip) => {
        const nodes = audioNodesRef.current.get(clip.id);
        const context = audioContextRef.current;
        if (!nodes || !context) return;
        nodes.highpass.frequency.setTargetAtTime(
          clip.rumbleCut ? 70 + clip.rumbleCut * 1.8 : 20,
          context.currentTime,
          0.03,
        );
        nodes.low.gain.setTargetAtTime(clip.eqLow, context.currentTime, 0.03);
        nodes.mid.gain.setTargetAtTime(clip.eqMid, context.currentTime, 0.03);
        nodes.high.gain.setTargetAtTime(clip.eqHigh, context.currentTime, 0.03);
        nodes.compressor.threshold.setTargetAtTime(
          -8 - clip.compression * 0.42,
          context.currentTime,
          0.03,
        );
        nodes.compressor.ratio.setTargetAtTime(
          1 + clip.compression * 0.18,
          context.currentTime,
          0.03,
        );
        nodes.gate.gain.setTargetAtTime(clip.noiseGate ? 1 : 1, context.currentTime, 0.03);
        nodes.gain.gain.setTargetAtTime(clip.muted ? 0 : clip.volume, context.currentTime, 0.03);
      });
  }, [clips]);

  const pausePlayback = useCallback(() => {
    setPlaying(false);
    if (animationRef.current !== null) cancelAnimationFrame(animationRef.current);
    animationRef.current = null;
    lastFrameRef.current = null;
    videoRefs.current.forEach((video) => video.pause());
    audioRefs.current.forEach((audio) => audio.pause());
  }, []);

  const seek = useCallback(
    (time: number) => {
      const bounded = Math.max(0, Math.min(time, totalDuration));
      setPlayhead(bounded);
      playheadRef.current = bounded;
      const nowClips = clipsRef.current;
      const activeVideoClips = findClipsAt(nowClips, bounded, 'video');
      const activeVideoIds = new Set(activeVideoClips.map((clip) => clip.id));
      videoRefs.current.forEach((video, id) => {
        if (!activeVideoIds.has(id)) video.pause();
      });
      activeVideoClips.forEach((videoClip) => {
        const video = videoRefs.current.get(videoClip.id);
        if (!video) return;
        video.playbackRate = videoClip.playbackRate;
        const sourceTime = getSourceTime(videoClip, bounded);
        if (Math.abs(video.currentTime - sourceTime) > 0.12) video.currentTime = sourceTime;
      });
      nowClips
        .filter((clip) => clip.kind === 'audio')
        .forEach((clip) => {
          const audio = audioRefs.current.get(clip.id);
          if (!audio) return;
          audio.playbackRate = clip.playbackRate;
          const active =
            bounded >= clip.timelineStart && bounded < clip.timelineStart + getClipLength(clip);
          if (active) {
            const sourceTime = getSourceTime(clip, bounded);
            if (Math.abs(audio.currentTime - sourceTime) > 0.12) audio.currentTime = sourceTime;
          } else audio.pause();
        });
    },
    [totalDuration],
  );

  const play = async () => {
    if (!clips.length || totalDuration <= 0) return;
    let startAt = playheadRef.current;
    if (startAt >= totalDuration) {
      startAt = 0;
      seek(0);
    }
    try {
      for (const videoClip of findClipsAt(clips, startAt, 'video')) {
        const video = videoRefs.current.get(videoClip.id);
        if (!video) continue;
        const sourceTime = getSourceTime(videoClip, startAt);
        if (Math.abs(video.currentTime - sourceTime) > 0.15) video.currentTime = sourceTime;
        video.playbackRate = videoClip.playbackRate;
        await video.play();
      }
    } catch {
      setNotice('Browser blocked video playback. Press Play again after interacting with the preview.');
      return;
    }
    for (const clip of audioClips) {
      const audio = audioRefs.current.get(clip.id);
      if (
        !audio ||
        startAt < clip.timelineStart ||
        startAt >= clip.timelineStart + getClipLength(clip) ||
        clip.muted
      )
        continue;
      const graph = ensureAudioGraph(clip, audio);
      await graph.context.resume();
      audio.volume = 1;
      audio.currentTime = getSourceTime(clip, startAt);
      try {
        await audio.play();
      } catch {
        setNotice('Browser blocked an audio track. Press Play again to start playback.');
      }
    }
    setPlaying(true);
    lastFrameRef.current = null;
    const tick = (now: number) => {
      if (!playingRef.current) return;
      if (lastFrameRef.current !== null) {
        const next = playheadRef.current + Math.min((now - lastFrameRef.current) / 1000, 0.1);
        if (next >= totalDuration) {
          setPlayhead(totalDuration);
          playheadRef.current = totalDuration;
          pausePlayback();
          return;
        }
        setPlayhead(next);
        playheadRef.current = next;
        const currentClips = clipsRef.current;
        const currentVideos = findClipsAt(currentClips, next, 'video');
        const currentVideoIds = new Set(currentVideos.map((clip) => clip.id));
        videoRefs.current.forEach((video, id) => {
          if (!currentVideoIds.has(id) && !video.paused) video.pause();
        });
        currentVideos.forEach((currentVideo) => {
          const video = videoRefs.current.get(currentVideo.id);
          if (!video) return;
          video.playbackRate = currentVideo.playbackRate;
          const sourceTime = getSourceTime(currentVideo, next);
          if (Math.abs(video.currentTime - sourceTime) > 0.35) video.currentTime = sourceTime;
          if (video.paused) void video.play().catch(() => undefined);
        });
        currentClips
          .filter((clip) => clip.kind === 'audio')
          .forEach((clip) => {
            const nodes = audioNodesRef.current.get(clip.id);
            const context = audioContextRef.current;
            if (nodes && context && clip.noiseGate > 0) {
              const samples = new Float32Array(nodes.analyser.fftSize);
              nodes.analyser.getFloatTimeDomainData(samples);
              let energy = 0;
              for (const sample of samples) energy += sample * sample;
              const rmsDb = 20 * Math.log10(Math.max(0.00001, Math.sqrt(energy / samples.length)));
              nodes.gate.gain.setTargetAtTime(
                rmsDb > -60 + clip.noiseGate * 0.45 ? 1 : 0.04,
                context.currentTime,
                0.025,
              );
            } else if (nodes && context)
              nodes.gate.gain.setTargetAtTime(1, context.currentTime, 0.025);
            const audio = audioRefs.current.get(clip.id);
            if (!audio) return;
            const active =
              next >= clip.timelineStart &&
              next < clip.timelineStart + getClipLength(clip) &&
              !clip.muted;
            if (!active) {
              if (!audio.paused) audio.pause();
              return;
            }
            audio.playbackRate = clip.playbackRate;
            const sourceTime = getSourceTime(clip, next);
            audio.volume = 1;
            if (Math.abs(audio.currentTime - sourceTime) > 0.4) audio.currentTime = sourceTime;
            if (audio.paused) void audio.play().catch(() => undefined);
          });
      }
      lastFrameRef.current = now;
      animationRef.current = requestAnimationFrame(tick);
    };
    animationRef.current = requestAnimationFrame(tick);
  };

  const splitSelected = () => {
    if (
      !selected ||
      playhead <= selected.timelineStart ||
      playhead >= selected.timelineStart + getClipLength(selected)
    ) {
      setNotice('Move the playhead inside the selected clip before splitting.');
      return;
    }
    const split = splitTimelineClip(selected, playhead, () => crypto.randomUUID());
    if (!split) {
      setNotice('The clip could not be split at this position.');
      return;
    }
    const [left, right] = split;
    updateClip(selected.id, { end: left.end });
    setClips((items) => [...items, right]);
    setSelectedId(right.id);
    setNotice('Clip split at the playhead. Both segments remain editable.');
  };

  const removeSelected = () => {
    if (!selected) return;
    pausePlayback();
    URL.revokeObjectURL(selected.url);
    audioRefs.current.delete(selected.id);
    audioNodesRef.current.delete(selected.id);
    setWaveforms((current) => {
      const next = { ...current };
      delete next[selected.id];
      return next;
    });
    setClips((items) => items.filter((clip) => clip.id !== selected.id));
    setSelectedId('');
  };

  const addOverlay = () => {
    const text = overlayDraft.trim();
    if (!text) return;
    setOverlays((items) => [
      ...items,
      {
        id: crypto.randomUUID(),
        text,
        start: playhead,
        end: Math.max(playhead + 1, totalDuration),
        position: 'center',
        color: '#ffffff',
        size: 52,
      },
    ]);
    setOverlayDraft('');
  };
  const addSubtitle = () => {
    const text = subtitleDraft.trim();
    if (!text) return;
    setSubtitles((items) =>
      [
        ...items,
        {
          id: crypto.randomUUID(),
          start: playhead,
          end: Math.max(playhead + 2, playhead + 0.5),
          text,
        },
      ].sort((a, b) => a.start - b.start),
    );
    setSubtitleDraft('');
  };
  const exportMp4 = async () => {
    const videoClips = clips.filter((clip) => clip.kind === 'video');
    if (!videoClips.length) {
      setNotice('Add at least one video clip before MP4 export.');
      return;
    }
    pausePlayback();
    setExporting(true);
    setNotice('Loading FFmpeg locally. The first export downloads its 31 MB WebAssembly core.');
    try {
      const ffmpeg = await loadMediaFfmpeg((message) => {
        if (/frame=|time=|error/i.test(message)) setNotice('FFmpeg: ' + message.slice(0, 140));
      });
      const ordered = clips.slice();
      for (let index = 0; index < ordered.length; index += 1) {
        const clip = ordered[index];
        const extension =
          clip.file.name
            .split('.')
            .pop()
            ?.replace(/[^a-z0-9]/gi, '') || (clip.kind === 'video' ? 'mp4' : 'mp3');
        await ffmpeg.writeFile(
          'media_' + index + '.' + extension,
          new Uint8Array(await clip.file.arrayBuffer()),
        );
      }
      const embeddedAudioIndices: number[] = [];
      for (let index = 0; index < ordered.length; index += 1) {
        const clip = ordered[index];
        if (clip.kind !== 'video') continue;
        const extension =
          clip.file.name
            .split('.')
            .pop()
            ?.replace(/[^a-z0-9]/gi, '') || 'mp4';
        let hasAudio = false;
        const probeLog = ({ message }: { message: string }) => {
          if (/Stream #0:\d+.*Audio:/i.test(message)) hasAudio = true;
        };
        ffmpeg.on('log', probeLog);
        await ffmpeg.exec(['-i', 'media_' + index + '.' + extension]);
        ffmpeg.off('log', probeLog);
        if (hasAudio) embeddedAudioIndices.push(index);
      }
      const graph = buildMediaExportGraph(
        ordered,
        overlays,
        subtitles,
        aspect,
        embeddedAudioIndices,
        resolution,
        frameRate,
      );
      const width = Number(graph.videoSize.split(':')[0]);
      const height = Number(graph.videoSize.split(':')[1]);
      const textItems = [
        ...overlays.map((item) => ({ ...item, kind: 'title' as const })),
        ...subtitles.map((item) => ({ ...item, kind: 'subtitle' as const })),
      ];
      for (let index = 0; index < textItems.length; index += 1) {
        const item = textItems[index];
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Could not render title and subtitle graphics.');
        const subtitle = item.kind === 'subtitle';
        const fontSize = subtitle
          ? Math.max(22, Math.round(height * 0.045))
          : Math.max(20, Math.round(((item.size || 52) * width) / 1280));
        context.font = '700 ' + fontSize + 'px sans-serif';
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.lineJoin = 'round';
        context.lineWidth = Math.max(3, fontSize * 0.12);
        context.strokeStyle = 'rgba(0,0,0,0.88)';
        context.fillStyle = 'color' in item ? item.color : '#ffffff';
        context.shadowColor = 'rgba(0,0,0,0.85)';
        context.shadowBlur = fontSize * 0.2;
        const maxWidth = width * 0.88;
        const words = item.text.split(/\s+/);
        const lines: string[] = [];
        let line = '';
        for (const word of words) {
          const candidate = line ? line + ' ' + word : word;
          if (line && context.measureText(candidate).width > maxWidth) {
            lines.push(line);
            line = word;
          } else line = candidate;
        }
        if (line) lines.push(line);
        const lineHeight = fontSize * 1.2;
        const centerY = subtitle
          ? height * 0.88
          : item.position === 'top'
            ? height * 0.16
            : item.position === 'bottom'
              ? height * 0.82
              : height * 0.5;
        if (subtitle) {
          const boxHeight = lines.length * lineHeight + fontSize * 0.7;
          context.fillStyle = 'rgba(0,0,0,0.68)';
          context.fillRect(width * 0.04, centerY - boxHeight / 2, width * 0.92, boxHeight);
          context.fillStyle = '#ffffff';
        }
        lines.forEach((text, lineIndex) => {
          const y = centerY + (lineIndex - (lines.length - 1) / 2) * lineHeight;
          context.strokeText(text, width / 2, y, maxWidth);
          context.fillText(text, width / 2, y, maxWidth);
        });
        const png = await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob(
            (blob) => (blob ? resolve(blob) : reject(new Error('PNG overlay rendering failed.'))),
            'image/png',
          ),
        );
        await ffmpeg.writeFile(
          'overlay_' + index + '.png',
          new Uint8Array(await png.arrayBuffer()),
        );
      }
      const args: string[] = [];
      ordered.forEach((clip, index) => {
        const extension =
          clip.file.name
            .split('.')
            .pop()
            ?.replace(/[^a-z0-9]/gi, '') || (clip.kind === 'video' ? 'mp4' : 'mp3');
        args.push('-i', 'media_' + index + '.' + extension);
      });
      for (let index = 0; index < graph.imageOverlayInputs; index += 1) {
        args.push('-loop', '1', '-framerate', '30', '-i', 'overlay_' + index + '.png');
      }
      args.push('-filter_complex', graph.filterComplex, '-map', '[vout]');
      if (graph.hasAudio) args.push('-map', '[aout]');
      args.push(
        '-t',
        String(graph.duration),
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-crf',
        '20',
        '-r',
        String(frameRate),
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
      );
      if (graph.hasAudio) args.push('-c:a', 'aac', '-b:a', '192k');
      args.push('creator-export.mp4');
      setNotice(
        'Rendering your full timeline: clip positions, fades, titles, subtitles and mixed audio are being composited.',
      );
      const exitCode = await ffmpeg.exec(args);
      if (exitCode !== 0)
        throw new Error(
          'FFmpeg exited with code ' + exitCode + '. Check imported media formats and timeline.',
        );
      const data = await ffmpeg.readFile('creator-export.mp4');
      const bytes = new Uint8Array(data as Uint8Array);
      const blob = new Blob([bytes.buffer], { type: 'video/mp4' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download =
        (projectName.trim().replace(/[^a-z0-9-_]+/gi, '-') || 'creator-project') + '.mp4';
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
      if (subtitles.length) {
        const subtitleUrl = URL.createObjectURL(
          new Blob([toSrt(subtitles)], { type: 'application/x-subrip' }),
        );
        const subtitleLink = document.createElement('a');
        subtitleLink.href = subtitleUrl;
        subtitleLink.download =
          (projectName.trim().replace(/[^a-z0-9-_]+/gi, '-') || 'creator-project') + '.srt';
        subtitleLink.click();
        window.setTimeout(() => URL.revokeObjectURL(subtitleUrl), 30000);
      }
      setFfmpegReady(true);
      setNotice(
        'MP4 export completed at ' + resolution + ' / ' + frameRate + ' fps. ' +
          formatTime(graph.duration) +
          ' timeline rendered with ' +
          videoClips.length +
          ' video clips, ' +
          ordered.filter((clip) => clip.kind === 'audio').length +
          ' audio clips, titles and captions.',
      );
    } catch (error) {
      setNotice(
        error instanceof Error ? 'MP4 export failed: ' + error.message : 'MP4 export failed.',
      );
    } finally {
      setExporting(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(target.tagName))) return;
      if (event.code === 'Space') {
        event.preventDefault();
        if (playing) pausePlayback();
        else void play();
      } else if (event.key.toLowerCase() === 's' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        splitSelected();
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        if (selected) {
          event.preventDefault();
          removeSelected();
        }
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        const step = 1 / frameRate;
        seek(playhead + (event.key === 'ArrowLeft' ? -step : step));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [frameRate, playhead, playing, selected, seek, clips, audioClips, totalDuration, play, pausePlayback, splitSelected, removeSelected]);

  useEffect(() => {
    const activeIds = new Set(activeVideos.map((clip) => clip.id));
    videoRefs.current.forEach((video, id) => {
      if (!activeIds.has(id)) {
        video.pause();
        return;
      }
      const clip = activeVideos.find((item) => item.id === id);
      if (!clip) return;
      video.playbackRate = clip.playbackRate;
      if (!playing) {
        const sourceTime = getSourceTime(clip, playhead);
        if (Math.abs(video.currentTime - sourceTime) > 0.15) video.currentTime = sourceTime;
      }
    });
  }, [activeVideos, playhead, playing]);

  return (
    <div className="creator-shell">
      <header className="creator-header">
        <button className="button button-quiet" onClick={onBack}>
          ← Photo Studio
        </button>
        <div className="creator-brand">
          <span className="brand-mark">EF</span>
          <div>
            <strong>EVERY FRAME FIRST</strong>
            <small>CREATOR STUDIO</small>
          </div>
        </div>
        <div className="creator-header-actions">
          <span className="creator-local-dot">● LOCAL PROJECT</span>
          <button className="button button-primary creator-import-primary" type="button" onClick={() => videoInputRef.current?.click()}>
            <span aria-hidden="true">↥</span> Import video footage
          </button>
        </div>
        <input
          ref={inputRef}
          className="visually-hidden"
          type="file"
          multiple
          accept="video/*,audio/*,.mp4,.m4v,.mov,.webm,.mkv,.avi,.mts,.m2ts,.mxf,.3gp,.mp3,.wav,.m4a,.aac,.flac,.ogg,.opus,.aiff,.aif"
          onChange={(event) => {
            void importFiles(event.target.files);
            event.target.value = '';
          }}
        />
        <input
          ref={videoInputRef}
          className="visually-hidden"
          type="file"
          multiple
          accept={VIDEO_FILE_ACCEPT}
          onChange={(event) => {
            void importFiles(event.target.files);
            event.target.value = '';
          }}
        />
        <input
          ref={audioInputRef}
          className="visually-hidden"
          type="file"
          multiple
          accept={AUDIO_FILE_ACCEPT}
          onChange={(event) => {
            void importFiles(event.target.files);
            event.target.value = '';
          }}
        />
      </header>
      <nav className="creator-tabs" aria-label="Creator workspaces">
        {(['video', 'podcast', 'publish'] as Suite[]).map((item) => (
          <button
            key={item}
            className={suite === item ? 'selected' : ''}
            onClick={() => {
              pausePlayback();
              setSuite(item);
            }}
          >
            {item === 'video'
              ? '▣ Video Studio'
              : item === 'podcast'
                ? '◖ Podcast Studio'
                : '⇧ YouTube & Publish'}
          </button>
        ))}
      </nav>
      <main className="creator-main">
        <div className="creator-title-row">
          <div>
            <p className="eyebrow">
              {suite === 'video'
                ? 'NON-LINEAR VIDEO EDITOR'
                : suite === 'podcast'
                  ? 'MULTITRACK AUDIO WORKSPACE'
                  : 'CREATOR PUBLISHING'}
            </p>
            <h1>
              {suite === 'video'
                ? 'Video Studio'
                : suite === 'podcast'
                  ? 'Podcast Studio'
                  : 'YouTube & Publish'}
            </h1>
            <p className="subheading">
              {suite === 'video'
                ? 'Build long-form videos, Shorts, reels, and social stories.'
                : suite === 'podcast'
                  ? 'Edit conversations, clean up audio, and produce polished episodes.'
                  : 'Prepare exports and connect your channel when publishing is ready.'}
            </p>
          </div>
          <input
            className="creator-project-name"
            aria-label="Project name"
            value={projectName}
            onChange={(event) => setProjectName(event.target.value)}
          />
        </div>
        {suite === 'publish' ? (
          <section className="creator-publish-panel">
            <h2>YouTube publishing</h2>
            <p>
              Channel connection and direct uploads will be enabled after secure OAuth and YouTube
              API integration.
            </p>
            <div className="creator-feature-grid">
              <article>
                <strong>Video export</strong>
                <span>
                  Local MP4 export uses FFmpeg WebAssembly; browser WebM remains available as a
                  fallback.
                </span>
              </article>
              <article>
                <strong>Metadata</strong>
                <span>Title, description, tags, thumbnail, chapters</span>
              </article>
              <article>
                <strong>Visibility</strong>
                <span>Private, unlisted, or public—with explicit confirmation</span>
              </article>
            </div>
            <button className="button" disabled>
              Connect YouTube account · Coming in publishing phase
            </button>
          </section>
        ) : (
          <>
            {suite === 'video' && (
              <section
                className={`creator-video-dropzone ${draggingFiles ? 'is-dragging' : ''} ${clips.length ? 'has-media' : ''}`}
                onDragEnter={(event) => { event.preventDefault(); setDraggingFiles(true); }}
                onDragOver={(event) => event.preventDefault()}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDraggingFiles(false);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  setDraggingFiles(false);
                  void importFiles(event.dataTransfer.files);
                }}
              >
                <div className="creator-drop-icon">⇧</div>
                <div className="creator-drop-copy">
                  <strong>{clips.some((clip) => clip.kind === 'video') ? 'Add more footage to your edit' : 'Import video footage to start editing'}</strong>
                  <span>Choose footage from your computer or drag files into this area. Your original media stays on this device.</span>
                </div>
                <div className="creator-import-actions">
                  <button className="button button-primary" type="button" onClick={() => videoInputRef.current?.click()}>
                    ↥ Import video footage
                  </button>
                  <button className="button button-quiet" type="button" onClick={() => audioInputRef.current?.click()}>
                    ♫ Add audio
                  </button>
                </div>
                <span className="creator-drop-formats">VIDEO: MP4 · MOV · M4V · WEBM · MKV · AVI · MTS · MXF</span>
              </section>
            )}
            <section className="creator-workbench">
              <div className="creator-preview-panel">
                <div className="creator-panel-heading">
                  <span>PREVIEW MONITOR</span>
                  <select
                    value={aspect}
                    onChange={(event) => setAspect(event.target.value)}
                    aria-label="Canvas aspect ratio"
                  >
                    <option>16:9</option>
                    <option>9:16</option>
                    <option>1:1</option>
                  </select>
                </div>
                <div className={`creator-monitor ratio-${aspect.replace(':', '-')}`}>
                  {activeVideos.length ? (
                    activeVideos.map((clip, layerIndex) => (
                      <video
                        key={clip.id}
                        ref={(element) => {
                          if (element) {
                            videoRefs.current.set(clip.id, element);
                            element.volume = clip.volume;
                          } else videoRefs.current.delete(clip.id);
                        }}
                        src={clip.url}
                        controls={false}
                        playsInline
                        muted={layerIndex !== activeVideos.length - 1 || clip.muted}
                        style={{
                          position: 'absolute',
                          inset: 0,
                          zIndex: clip.track + 1,
                          objectFit: clip.fitMode,
                          filter: `brightness(${1 + clip.brightness}) contrast(${clip.contrast}) saturate(${clip.saturation})`,
                          opacity: clip.opacity * (clip.transition === 'fade'
                            ? Math.min(1, Math.max(0, (playhead - clip.timelineStart) / clip.transitionDuration))
                            : 1),
                        }}
                      />
                    ))
                  ) : (
                    <div className="creator-empty-preview">
                      <span>▶</span>
                      <strong>
                        {clips.length ? 'No video at this playhead' : 'Your edit appears here'}
                      </strong>
                      <small>
                        {clips.length
                          ? 'Move to a video clip or import video media'
                          : 'Import a video to preview it on the canvas'}
                      </small>
                    </div>
                  )}
                  {overlays
                    .filter((item) => playhead >= item.start && playhead < item.end)
                    .map((item) => (
                      <div
                        key={item.id}
                        className={'creator-live-title title-' + item.position}
                        style={{
                          color: item.color,
                          fontSize: 'clamp(16px, ' + item.size / 7 + 'px, 42px)',
                        }}
                      >
                        {item.text}
                      </div>
                    ))}
                  {subtitles
                    .filter((item) => playhead >= item.start && playhead < item.end)
                    .map((item) => (
                      <div key={item.id} className="creator-live-subtitle">
                        {item.text}
                      </div>
                    ))}
                </div>
                <div className="creator-output-settings">
                  <label>Resolution
                    <select value={resolution} onChange={(event) => setResolution(event.target.value)}>
                      <option value="720p">HD · 720p</option>
                      <option value="1080p">Full HD · 1080p</option>
                      <option value="4k">Ultra HD · 4K</option>
                    </select>
                  </label>
                  <label>Frame rate
                    <select value={frameRate} onChange={(event) => setFrameRate(Number(event.target.value))}>
                      <option value={24}>24 fps · Cinema</option>
                      <option value={25}>25 fps · PAL</option>
                      <option value={30}>30 fps · Standard</option>
                      <option value={50}>50 fps</option>
                      <option value={60}>60 fps · Smooth</option>
                    </select>
                  </label>
                </div>
                <div className="creator-transport">
                  <button
                    className="button"
                    disabled={!clips.length || exporting}
                    onClick={() => (playing ? pausePlayback() : void play())}
                  >
                    {playing ? 'Ⅱ Pause' : '▶ Play'}
                  </button>
                  <span>
                    {formatTime(playhead)} / {formatTime(totalDuration)}
                  </span>
                  <button
                    className="button"
                    disabled={!selected || exporting}
                    onClick={splitSelected}
                  >
                    Split at playhead
                  </button>
                  <button
                    className="button button-primary"
                    disabled={!clips.some((clip) => clip.kind === 'video') || exporting}
                    onClick={() => void exportMp4()}
                  >
                    {exporting ? 'Rendering…' : 'Render MP4'}
                  </button>
                </div>
              </div>
              <aside className="creator-inspector">
                <div className="creator-panel-heading">
                  {suite === 'video' ? 'CLIP INSPECTOR' : 'AUDIO INSPECTOR'}
                </div>
                {selected ? (
                  <>
                    <strong className="creator-selected-name">{selected.file.name}</strong>
                    {selected.kind === 'video' && (
                      <>
                      <div className="creator-audio-tools">
                        <h3>Motion & framing</h3>
                        <label>Playback speed <output>{selected.playbackRate.toFixed(2)}×</output>
                          <input type="range" min="0.5" max="2" step="0.05" value={selected.playbackRate}
                            onChange={(event) => updateClip(selected.id, { playbackRate: Number(event.target.value) })} />
                        </label>
                        <label>Frame fit
                          <select value={selected.fitMode} onChange={(event) => updateClip(selected.id, { fitMode: event.target.value as 'contain' | 'cover' })}>
                            <option value="contain">Fit · show entire frame</option>
                            <option value="cover">Fill · crop to canvas</option>
                          </select>
                        </label>
                        <label>Opacity <output>{Math.round(selected.opacity * 100)}%</output>
                          <input type="range" min="0" max="1" step="0.01" value={selected.opacity}
                            onChange={(event) => updateClip(selected.id, { opacity: Number(event.target.value) })} />
                        </label>
                      </div>
                      <div className="creator-audio-tools">
                        <h3>Color correction</h3>
                        <p>Live monitor adjustments are also included in the final FFmpeg render.</p>
                        {([
                          ['brightness', 'Exposure / brightness', -0.5, 0.5, 0.01],
                          ['contrast', 'Contrast', 0.5, 1.5, 0.01],
                          ['saturation', 'Saturation', 0, 2, 0.01],
                          ['gamma', 'Gamma', 0.5, 1.5, 0.01],
                        ] as const).map(([key, label, min, max, step]) => (
                          <label key={key}>{label}<output>{selected[key].toFixed(2)}</output>
                            <input type="range" min={min} max={max} step={step} value={selected[key]}
                              onChange={(event) => updateClip(selected.id, { [key]: Number(event.target.value) })} />
                          </label>
                        ))}
                        <button className="button button-quiet" type="button" onClick={() => updateClip(selected.id, { brightness: 0, contrast: 1, saturation: 1, gamma: 1, opacity: 1, playbackRate: 1, fitMode: 'contain' })}>Reset video adjustments</button>
                      </div>
                      <div className="creator-audio-tools">
                        <h3>Camera audio</h3>
                        <label>Source audio volume <output>{Math.round(selected.volume * 100)}%</output>
                          <input type="range" min="0" max="1" step="0.01" value={selected.volume}
                            onChange={(event) => updateClip(selected.id, { volume: Number(event.target.value) })} />
                        </label>
                        <label className="creator-mute-label">
                          <input type="checkbox" checked={selected.muted}
                            onChange={(event) => updateClip(selected.id, { muted: event.target.checked })} />
                          Mute camera audio
                        </label>
                      </div>
                      <div className="creator-audio-tools">
                        <h3>Clip transition</h3>
                        <label>
                          Transition
                          <select
                            value={selected.transition}
                            onChange={(event) =>
                              updateClip(selected.id, {
                                transition: event.target.value as 'cut' | 'fade',
                              })
                            }
                          >
                            <option value="cut">Cut</option>
                            <option value="fade">Fade in</option>
                          </select>
                        </label>
                        <label>
                          Fade duration <output>{selected.transitionDuration.toFixed(1)}s</output>
                          <input
                            type="range"
                            min="0.1"
                            max="2"
                            step="0.1"
                            value={selected.transitionDuration}
                            onChange={(event) =>
                              updateClip(selected.id, {
                                transitionDuration: Number(event.target.value),
                              })
                            }
                          />
                        </label>
                      </div>
                      </>
                    )}
                    <label>
                      Source in <output>{formatTime(selected.start)}</output>
                      <input
                        type="range"
                        min="0"
                        max={Math.max(0, selected.duration)}
                        step="0.05"
                        value={selected.start}
                        onChange={(event) =>
                          updateClip(selected.id, {
                            start: Math.min(Number(event.target.value), selected.end - 0.05),
                          })
                        }
                      />
                    </label>
                    <label>
                      Source out <output>{formatTime(selected.end)}</output>
                      <input
                        type="range"
                        min="0"
                        max={Math.max(0, selected.duration)}
                        step="0.05"
                        value={selected.end}
                        onChange={(event) =>
                          updateClip(selected.id, {
                            end: Math.max(Number(event.target.value), selected.start + 0.05),
                          })
                        }
                      />
                    </label>
                    <label>
                      Timeline position <output>{formatTime(selected.timelineStart)}</output>
                      <input
                        type="range"
                        min="0"
                        max={Math.max(0, totalDuration)}
                        step="0.1"
                        value={selected.timelineStart}
                        onChange={(event) =>
                          updateClip(selected.id, { timelineStart: Number(event.target.value) })
                        }
                      />
                    </label>
                    {selected.kind === 'audio' && (
                      <>
                        <label>
                          Track
                          <select
                            value={selected.track}
                            onChange={(event) =>
                              updateClip(selected.id, { track: Number(event.target.value) })
                            }
                          >
                            <option value={3}>Audio 1</option>
                            <option value={4}>Audio 2</option>
                            <option value={5}>Audio 3</option>
                          </select>
                        </label>
                        <label>
                          Volume <output>{Math.round(selected.volume * 100)}%</output>
                          <input
                            type="range"
                            min="0"
                            max="1"
                            step="0.01"
                            value={selected.volume}
                            onChange={(event) =>
                              updateClip(selected.id, { volume: Number(event.target.value) })
                            }
                          />
                        </label>
                        <label className="creator-mute-label">
                          <input
                            type="checkbox"
                            checked={selected.muted}
                            onChange={(event) =>
                              updateClip(selected.id, { muted: event.target.checked })
                            }
                          />{' '}
                          Mute this clip
                        </label>
                        <div className="creator-audio-tools">
                          <h3>Audio processing</h3>
                          <p>Live EQ, compression, and rumble filtering through Web Audio.</p>
                          {(
                            [
                              ['eqLow', 'Low EQ', -12, 12, 'dB'],
                              ['eqMid', 'Mid EQ', -12, 12, 'dB'],
                              ['eqHigh', 'High EQ', -12, 12, 'dB'],
                              ['compression', 'Compression', 0, 100, '%'],
                              ['rumbleCut', 'Rumble reduction', 0, 100, '%'],
                              ['noiseGate', 'Noise gate', 0, 100, '%'],
                            ] as const
                          ).map(([key, label, min, max, unit]) => (
                            <label key={key}>
                              {label}
                              <output>
                                {selected[key]}
                                {unit}
                              </output>
                              <input
                                type="range"
                                min={min}
                                max={max}
                                step="1"
                                value={selected[key]}
                                onChange={(event) =>
                                  updateClip(selected.id, { [key]: Number(event.target.value) })
                                }
                              />
                            </label>
                          ))}
                        </div>
                      </>
                    )}
                    <button className="button button-quiet" onClick={removeSelected}>
                      Remove clip
                    </button>
                  </>
                ) : (
                  <p className="creator-muted">
                    Select a timeline clip to adjust source trim and placement.
                  </p>
                )}
                {suite === 'podcast' && (
                  <div className="creator-audio-tools">
                    <h3>Podcast production</h3>
                    <p>
                      Multitrack playback, live three-band EQ, dynamics compression, and rumble
                      filtering are available per clip. Dedicated denoising and loudness mastering
                      remain future work.
                    </p>
                  </div>
                )}
              </aside>
            </section>
            <section className="creator-overlay-tools">
              <div>
                <h3>Titles & text overlays</h3>
                <div className="creator-inline-controls">
                  <input
                    value={overlayDraft}
                    onChange={(event) => setOverlayDraft(event.target.value)}
                    placeholder="Enter a title or text overlay"
                  />
                  <button className="button" onClick={addOverlay}>
                    Add at playhead
                  </button>
                </div>
                {overlays.map((item) => (
                  <div className="creator-caption-row" key={item.id}>
                    <span>
                      {formatTime(item.start)} · {item.text}
                    </span>
                    <button
                      className="button button-quiet"
                      onClick={() =>
                        setOverlays((items) => items.filter((entry) => entry.id !== item.id))
                      }
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
              <div>
                <h3>Subtitles & captions</h3>
                <div className="creator-inline-controls">
                  <input
                    value={subtitleDraft}
                    onChange={(event) => setSubtitleDraft(event.target.value)}
                    placeholder="Type subtitle at playhead"
                  />
                  <button className="button" onClick={addSubtitle}>
                    Add caption
                  </button>
                </div>
                {subtitles.map((item) => (
                  <div className="creator-caption-row" key={item.id}>
                    <span>
                      {formatTime(item.start)}–{formatTime(item.end)} · {item.text}
                    </span>
                    <button
                      className="button button-quiet"
                      onClick={() =>
                        setSubtitles((items) => items.filter((entry) => entry.id !== item.id))
                      }
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            </section>
            <section className="creator-timeline">
              <div className="creator-timeline-head">
                <div>
                  <strong>EDIT TIMELINE</strong>
                  <small>
                    {clips.length} clips · {audioClips.length} audio clips · {formatTime(totalDuration)} · Space play · S split · Del remove · ←/→ frame
                  </small>
                </div>
                <button className="button" onClick={() => inputRef.current?.click()}>
                  ＋ Add track media
                </button>
              </div>
              <div className="creator-ruler">
                <span>00:00</span>
                <span>{formatTime(timelineScale / 4)}</span>
                <span>{formatTime(timelineScale / 2)}</span>
                <span>{formatTime(timelineScale * 0.75)}</span>
                <span>{formatTime(timelineScale)}</span>
              </div>
              {[0, 1, 2, 3, 4, 5].map((track) => (
                <div className="creator-track" key={track}>
                  <div className="creator-track-label">
                    {track < 3 ? `VIDEO ${track + 1}` : `AUDIO ${track - 2}`}
                  </div>
                  <div
                    className="creator-track-lane"
                    onClick={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect();
                      seek(Math.max(0, ((event.clientX - rect.left) / rect.width) * timelineScale));
                    }}
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => {
                      event.preventDefault();
                      const files = event.dataTransfer.files;
                      if (files.length) void importFiles(files);
                    }}
                  >
                    <div
                      className="creator-playhead"
                      style={{ left: `${(playhead / timelineScale) * 100}%` }}
                    />
                    {clips
                      .filter((clip) => clip.track === track)
                      .map((clip) => (
                        <button
                          key={clip.id}
                          className={`creator-clip ${clip.kind} ${selectedId === clip.id ? 'active' : ''}`}
                          style={{
                            left: `${(clip.timelineStart / timelineScale) * 100}%`,
                            width: `${Math.max(1.5, (getClipLength(clip) / timelineScale) * 100)}%`,
                          }}
                          onPointerDown={(event) => {
                            if (event.button !== 0) return;
                            event.stopPropagation();
                            const lane = event.currentTarget.parentElement;
                            if (!lane) return;
                            dragRef.current = {
                              id: clip.id,
                              pointerX: event.clientX,
                              start: clip.timelineStart,
                              track: clip.track,
                              laneWidth: lane.getBoundingClientRect().width,
                              mode: 'move',
                              sourceStart: clip.start,
                              sourceEnd: clip.end,
                            };
                            setSelectedId(clip.id);
                          }}
                          onClick={(event) => {
                            event.stopPropagation();
                            setSelectedId(clip.id);
                            if (!dragRef.current) seek(clip.timelineStart);
                          }}
                          title="Drag to move this clip or change its track"
                        >
                          <span
                            className="creator-trim-handle left"
                            role="presentation"
                            onPointerDown={(event) => {
                              event.stopPropagation();
                              const lane = event.currentTarget.parentElement?.parentElement;
                              if (!lane) return;
                              dragRef.current = { id: clip.id, pointerX: event.clientX, start: clip.timelineStart, track: clip.track, laneWidth: lane.getBoundingClientRect().width, mode: 'trim-start', sourceStart: clip.start, sourceEnd: clip.end };
                              setSelectedId(clip.id);
                            }}
                          />
                          <span
                            className="creator-trim-handle right"
                            role="presentation"
                            onPointerDown={(event) => {
                              event.stopPropagation();
                              const lane = event.currentTarget.parentElement?.parentElement;
                              if (!lane) return;
                              dragRef.current = { id: clip.id, pointerX: event.clientX, start: clip.timelineStart, track: clip.track, laneWidth: lane.getBoundingClientRect().width, mode: 'trim-end', sourceStart: clip.start, sourceEnd: clip.end };
                              setSelectedId(clip.id);
                            }}
                          />
                          {clip.kind === 'audio' && waveforms[clip.id] ? (
                            <span className="creator-waveform" aria-label="Audio waveform">
                              {waveforms[clip.id]
                                .filter((_, index) => index % 5 === 0)
                                .map((peak, index) => (
                                  <i
                                    key={index}
                                    style={{ height: `${Math.max(8, peak * 100)}%` }}
                                  />
                                ))}
                            </span>
                          ) : null}
                          <span>
                            {clip.kind === 'video' ? '▣' : '♫'} {clip.file.name}
                          </span>
                          <small>{formatTime(getClipLength(clip))}</small>
                        </button>
                      ))}
                  </div>
                </div>
              ))}
              {!clips.length && (
                <p className="creator-timeline-empty">
                  Import media to create your first timeline clip.
                </p>
              )}
            </section>
            {clips
              .filter((clip) => clip.kind === 'audio')
              .map((clip) => (
                <audio
                  key={clip.id}
                  ref={(element) => {
                    if (element) audioRefs.current.set(clip.id, element);
                    else audioRefs.current.delete(clip.id);
                  }}
                  src={clip.url}
                  preload="auto"
                />
              ))}
          </>
        )}
        <p className="creator-notice" role="status">
          {notice}
        </p>
      </main>
    </div>
  );
}
