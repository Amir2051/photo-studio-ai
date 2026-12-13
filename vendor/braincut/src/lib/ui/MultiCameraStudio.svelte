<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import QRCode from 'qrcode';
  import { resolve } from '$app/paths';
  import { get } from 'svelte/store';
  import { getStudioAuth } from './studioAuth';
  import { recordingFile } from '#lib/media/recording.ts';
  import { buildCameraConstraints, cameraInputErrorMessage } from '#lib/media/camera-input.ts';
  import CameraHardwareControls from './CameraHardwareControls.svelte';
  import CameraCompanionPanel from './CameraCompanionPanel.svelte';
  import { resolveWhipSessionUrl } from '#lib/media/whip-session.ts';
  import { resolveWhepSessionUrl } from '#lib/media/whep-session.ts';
  import { importFiles } from '#lib/media/import.ts';
  import { createClipFromMedia } from '#lib/project/defaults.ts';
  import { addTrack, canPlace, placeClips } from '#lib/project/ops.ts';
  import { activeSequence, editSequence } from '#lib/project/store.ts';
  import { addToast, playhead, selection } from '#lib/stores/app.ts';
  import type { Sequence, Track, TrackKind } from '#lib/project/types.ts';

  type Source = { id: string; name: string; deviceId: string; stream: MediaStream; video: HTMLVideoElement; audioEnabled: boolean };
  type CameraLook = { preset: string; brightness: number; contrast: number; saturation: number; warmth: number; grayscale: number };
  type CameraCapture = { sourceId: string; name: string; index: number; recorder: MediaRecorder; chunks: Blob[]; output: MediaStream; ownedTracks: MediaStreamTrack[]; canvas: HTMLCanvasElement };
  const DEFAULT_LOOK: CameraLook = { preset: 'custom', brightness: 1, contrast: 1, saturation: 1, warmth: 0, grayscale: 0 };
  const LOOK_PRESETS: Record<string, CameraLook> = {
    natural: { preset: 'natural', brightness: 1, contrast: 1, saturation: 1, warmth: 0, grayscale: 0 },
    warm: { preset: 'warm', brightness: 1.04, contrast: 1.04, saturation: 1.08, warmth: 0.18, grayscale: 0 },
    cool: { preset: 'cool', brightness: 1.02, contrast: 1.06, saturation: 0.94, warmth: 0, grayscale: 0 },
    cinematic: { preset: 'cinematic', brightness: 0.98, contrast: 1.16, saturation: 0.82, warmth: 0.08, grayscale: 0 },
    vivid: { preset: 'vivid', brightness: 1.03, contrast: 1.12, saturation: 1.35, warmth: 0, grayscale: 0 },
    vintage: { preset: 'vintage', brightness: 1.04, contrast: 0.92, saturation: 0.78, warmth: 0.32, grayscale: 0 },
    mono: { preset: 'mono', brightness: 1.02, contrast: 1.08, saturation: 0, warmth: 0, grayscale: 1 },
  };
  let cameras = $state<MediaDeviceInfo[]>([]);
  let slots = $state.raw<Source[]>([]);
  let selected = $state('');
  let lookSourceId = $state('');
  let cameraLooks = $state<Record<string, CameraLook>>({});
  let layout = $state<'single'|'split'|'pip'|'quad'>('single');
  let title = $state('');
  let subtitle = $state('');
  let screen = $state<Source | null>(null);
  let canvas: HTMLCanvasElement;
  let connected = $state(false);
  let recording = $state(false);
  let recordingStarting = $state(false);
  type RecordingAnchor = { sequenceId: string; start: number; fps: number; capturedAt: number };
  let recordingAnchor: RecordingAnchor | null = null;
  let seconds = $state(0);
  let status = $state('Connect up to four cameras, then choose a program view.');
  let frame = 0;
  let lastPreviewFrameAt = 0;
  let recorder: MediaRecorder | null = null;
  let cameraCaptures: CameraCapture[] = [];
  let recordingOutput: MediaStream | null = null;
  let chunks: Blob[] = [];
  let timer: ReturnType<typeof setInterval> | null = null;
  let startedAt = 0;
  type AudioMix = { context: AudioContext; stream: MediaStream; nodes: MediaStreamAudioSourceNode[]; gains: Map<string, GainNode> };
  let recordingAudioMix: AudioMix | null = null;
  let broadcastAudioMix: AudioMix | null = null;
  let disposed = false;
  let whipEndpoint = $state('');
  let whipToken = $state('');
  let whepEndpoint = $state('');
  let whepToken = $state('');
  let viewerStatus = $state('Not connected');
  let viewerVideo: HTMLVideoElement;
  let viewerPeer = $state.raw<RTCPeerConnection | null>(null);
  let whepSessionUrl = '';
  let whepSessionOrigin = '';
  let broadcasting = $state(false);
  let broadcastStatus = $state('Not connected');
  let peer: RTCPeerConnection | null = null;
  let whipSessionUrl = '';
  let whipSessionOrigin = '';
  let broadcastStream: MediaStream | null = null;
  let broadcastStartedAt = 0;
  let bitrateKbps = $state(0);
  let streamFps = $state(0);
  let latencyMs = $state(0);
  let statsTimer: ReturnType<typeof setInterval> | null = null;
  let previousOutbound: { bytes: number; timestamp: number; frames: number } | null = null;
  type Guest = { id: string; name: string; status: string; audioEnabled: boolean; videoEnabled: boolean; quality: string; deviceId?: string; deviceType?: string; capabilities?: string[] };
  type ProductionRoom = {
    slot: number;
    roomCode: string;
    hostToken: string;
    guestToken: string;
    inviteUrl: string;
    qrCode: string;
    status: string;
    busy: boolean;
    socket: WebSocket | null;
    reconnectTimer: ReturnType<typeof setTimeout> | null;
    reconnectAttempt: number;
    iceServers: RTCIceServer[];
    peers: Map<string, RTCPeerConnection>;
    pendingCandidates: Map<string, Array<RTCIceCandidateInit | null>>;
    sourcePending: Set<string>;
    guests: Guest[];
    statsTimer: ReturnType<typeof setInterval> | null;
  };
  const PRODUCTION_PHONE_SESSION_KEY = 'minu-studio-production-phone-camera-session-v2';
  const LEGACY_PRODUCTION_PHONE_SESSION_KEY = 'minu-studio-production-phone-camera-session-v1';
  const initialRoom = (slot: number): ProductionRoom => ({
    slot, roomCode: '', hostToken: '', guestToken: '', inviteUrl: '', qrCode: '',
    status: 'No production room open', busy: false, socket: null,
    reconnectTimer: null, reconnectAttempt: 0,
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    peers: new Map(), pendingCandidates: new Map(), sourcePending: new Set(),
    guests: [], statsTimer: null,
  });
  // Room records contain browser-native objects (WebSocket, timers, Maps, RTCPeerConnection).
  // Keep them raw; every UI-visible room change goes through patchRoom() and replaces the array.
  let productionRooms = $state.raw<ProductionRoom[]>([1, 2, 3, 4].map(initialRoom));
  let roomVideoElements: (HTMLVideoElement | undefined)[] = [];
  const roomFor = (slot: number) => productionRooms.find((room) => room.slot === slot)!;
  function roomSource(slot: number) {
    const room = roomFor(slot);
    const guest = room.guests.find((item) => item.status === 'Live') ?? room.guests[0];
    return guest ? slots.find((source) => source.id === `guest-${slot}-${guest.id}`) : undefined;
  }
  $effect(() => {
    const sources = slots;
    const rooms = productionRooms;
    for (const room of rooms) {
      const guest = room.guests.find((item) => item.status === 'Live') ?? room.guests[0];
      const source = guest ? sources.find((item) => item.id === `guest-${room.slot}-${guest.id}`) : undefined;
      const video = roomVideoElements[room.slot - 1];
      const stream = source?.stream ?? null;
      if (video && video.srcObject !== stream) {
        video.srcObject = stream;
        if (stream) void video.play().catch(() => {});
      }
    }
  });
  function patchRoom(slot: number, patch: Partial<ProductionRoom>) {
    productionRooms = productionRooms.map((room) => room.slot === slot ? { ...room, ...patch } : room);
  }
  function persistProductionRooms() {
    try {
      const saved = productionRooms.filter((room) => room.roomCode && room.hostToken).map((room) => ({ slot: room.slot, roomCode: room.roomCode, hostToken: room.hostToken, guestToken: room.guestToken }));
      if (saved.length) localStorage.setItem(PRODUCTION_PHONE_SESSION_KEY, JSON.stringify(saved));
      else localStorage.removeItem(PRODUCTION_PHONE_SESSION_KEY);
    } catch { /* storage is optional */ }
  }
  async function restoreProductionRooms() {
    try {
      const current = JSON.parse(localStorage.getItem(PRODUCTION_PHONE_SESSION_KEY) || 'null');
      const legacy = current ? null : JSON.parse(localStorage.getItem(LEGACY_PRODUCTION_PHONE_SESSION_KEY) || 'null');
      const savedRooms = Array.isArray(current) ? current : legacy ? [{ ...legacy, slot: 1 }] : [];
      for (const saved of savedRooms) {
        if (!Number.isInteger(saved.slot) || saved.slot < 1 || saved.slot > 4 || typeof saved.roomCode !== 'string' || typeof saved.hostToken !== 'string' || typeof saved.guestToken !== 'string') continue;
        patchRoom(saved.slot, { roomCode: saved.roomCode, hostToken: saved.hostToken, guestToken: saved.guestToken, status: 'Reconnecting to saved production room…' });
        if (saved.guestToken) await updateGuestInviteQr(saved.slot);
        void createProductionRoom(saved.slot, { roomCode: saved.roomCode, hostToken: saved.hostToken, guestToken: saved.guestToken });
      }
      if (legacy) { try { localStorage.removeItem(LEGACY_PRODUCTION_PHONE_SESSION_KEY); } catch {} }
      // Keep all four camera bays ready so every bay always has its own pairing QR.
      for (const room of productionRooms) {
        if (!savedRooms.some((saved: { slot?: number }) => saved.slot === room.slot)) {
          void createProductionRoom(room.slot);
        }
      }
    } catch { /* unavailable or invalid browser storage */ }
  }

  async function refresh() {
    try { cameras = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput'); }
    catch { status = 'Could not list cameras. Check browser permissions.'; }
  }
  onMount(() => { void refresh(); void restoreProductionRooms(); navigator.mediaDevices?.addEventListener?.('devicechange', refresh); });
  function release(source: Source) { source.stream.getTracks().forEach((t) => t.stop()); }
  function releaseAudio(mix: AudioMix | null) {
    if (!mix) return; mix.nodes.forEach((n) => { try { n.disconnect(); } catch {} });
    mix.gains.forEach((g) => { try { g.disconnect(); } catch {} });
    mix.stream.getTracks().forEach((t) => t.stop()); void mix.context.close().catch(() => {});
  }
  function teardown() {
    cancelAnimationFrame(frame); slots.forEach(release); slots = [];
    if (screen) release(screen); screen = null; releaseAudio(recordingAudioMix); releaseAudio(broadcastAudioMix); recordingAudioMix = null; broadcastAudioMix = null; connected = false;
  }
  onDestroy(() => {
    disposed = true; if (timer) clearInterval(timer);
    stopBroadcast();
    stopWhepViewer();
    for (const room of productionRooms) closeRoom(room.slot, false, false, false);
    if (recorder && recorder.state !== 'inactive') { recorder.onstop = null; recorder.stop(); }
    recordingOutput?.getTracks().forEach((track) => track.stop()); recordingOutput = null;
    for (const capture of cameraCaptures) { if (capture.recorder.state !== 'inactive') { capture.recorder.onstop = null; try { capture.recorder.stop(); } catch {} } capture.ownedTracks.forEach((track) => track.stop()); }
    cameraCaptures = [];
    teardown(); navigator.mediaDevices?.removeEventListener?.('devicechange', refresh);
  });

  async function addCamera(deviceId: string) {
    if (recording || recordingStarting) return;
    if (!deviceId || slots.filter((s) => s.id.startsWith('cam-')).length >= 4 || slots.some((s) => s.deviceId === deviceId)) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia(buildCameraConstraints({ deviceId, width: 1920, height: 1080, frameRate: 30, audio: true }));
      const video = document.createElement('video'); video.srcObject = stream; video.muted = true; video.playsInline = true; await video.play();
      const device = cameras.find((d) => d.deviceId === deviceId);
      const source = { id: `cam-${deviceId}`, name: device?.label || `Camera ${slots.length + 1}`, deviceId, stream, video, audioEnabled: true };
      const videoTrack = stream.getVideoTracks()[0];
      videoTrack?.addEventListener('ended', () => {
        const active = slots.find((item) => item.id === source.id);
        if (!active) return;
        stopCameraCapture(source.id);
        release(active);
        slots = slots.filter((item) => item.id !== source.id);
        if (lookSourceId === source.id) lookSourceId = allSources()[0]?.id ?? '';
        if (selected === source.id) selected = allSources()[0]?.id ?? '';
        connected = allSources().length > 0;
        status = `${source.name} disconnected. Reconnect it from Add camera.`;
        if (connected) startPreview();
        else { cancelAnimationFrame(frame); if (recording) stopRecording(); }
        void refresh();
      });
      slots = [...slots, source]; if (!selected) selected = source.id; if (!lookSourceId) lookSourceId = source.id;
      connected = true; status = `${slots.length} camera source${slots.length === 1 ? '' : 's'} connected.`; startPreview();
    } catch (e) { status = cameraInputErrorMessage(e); }
  }
  async function addScreen() {
    if (!navigator.mediaDevices?.getDisplayMedia || screen) return;
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 30 } }, audio: true });
      const video = document.createElement('video'); video.srcObject = stream; video.muted = true; video.playsInline = true; await video.play();
      screen = { id: 'screen', name: 'Screen share', deviceId: '', stream, video, audioEnabled: true };
      stream.getVideoTracks()[0]?.addEventListener('ended', () => { if (screen) { release(screen); screen = null; status = 'Screen sharing stopped.'; } });
      connected = true; status = 'Screen share connected.'; startPreview();
    } catch (e) { status = e instanceof Error ? e.message : 'Screen sharing was cancelled.'; }
  }

  function allSources() { return [...slots, ...screen ? [screen] : []]; }
  function availableCameraSources() { return allSources().filter((source) => source.id !== 'screen' && source.stream.getVideoTracks().some((track) => track.readyState === 'live')); }
  function startPreview() {
    if (!canvas) return;
    cancelAnimationFrame(frame);
    const draw = (timestamp: number) => { if (timestamp - lastPreviewFrameAt >= 1000 / 30) { renderFrame(); lastPreviewFrameAt = timestamp; } frame = requestAnimationFrame(draw); };
    frame = requestAnimationFrame(draw);
  }
  function cameraLook(sourceId: string): CameraLook { return cameraLooks[sourceId] ?? DEFAULT_LOOK; }
  function filterCss(sourceId: string): string {
    const look = cameraLook(sourceId);
    if (look.brightness === 1 && look.contrast === 1 && look.saturation === 1 && look.warmth === 0 && look.grayscale === 0) return 'none';
    return `brightness(${look.brightness}) contrast(${look.contrast}) saturate(${look.saturation}) sepia(${look.warmth}) grayscale(${look.grayscale})`;
  }
  function updateCameraLook(sourceId: string, patch: Partial<CameraLook>) {
    if (!sourceId) return;
    cameraLooks = { ...cameraLooks, [sourceId]: { ...cameraLook(sourceId), ...patch, preset: patch.preset ?? 'custom' } };
  }
  function applyLookPreset(sourceId: string, preset: string) {
    const look = LOOK_PRESETS[preset];
    if (look) cameraLooks = { ...cameraLooks, [sourceId]: { ...look } };
  }
  function drawFit(ctx: CanvasRenderingContext2D, source: Source, x: number, y: number, w: number, h: number) {
    const video = source.video;
    if (video.readyState < 2 || !video.videoWidth) return;
    const scale = Math.max(w / video.videoWidth, h / video.videoHeight); const sw = w / scale, sh = h / scale;
    ctx.save(); ctx.filter = filterCss(source.id);
    ctx.drawImage(video, (video.videoWidth-sw)/2, (video.videoHeight-sh)/2, sw, sh, x, y, w, h);
    ctx.restore();
  }
  function renderFrame() {
    if (!canvas) return; const ctx = canvas.getContext('2d'); if (!ctx) return;
    const w = canvas.width, h = canvas.height; ctx.fillStyle = '#080b11'; ctx.fillRect(0,0,w,h);
    const sources = allSources(); const primary = sources.find((s) => s.id === selected) ?? sources[0];
    if (layout === 'split' && sources.length > 1) {
      const secondary = sources.find((s) => s.id !== primary?.id);
      if (primary) drawFit(ctx, primary, 0,0,w/2,h);
      if (secondary) drawFit(ctx,secondary,w/2,0,w/2,h);
      ctx.strokeStyle='#fff';ctx.lineWidth=4;ctx.beginPath();ctx.moveTo(w/2,0);ctx.lineTo(w/2,h);ctx.stroke();
    } else if (layout === 'quad') {
      sources.slice(0, 4).forEach((s, i) => { const x = i % 2 * w / 2, y = Math.floor(i / 2) * h / 2; drawFit(ctx, s, x, y, w / 2, h / 2); ctx.strokeStyle = '#111827'; ctx.lineWidth = 3; ctx.strokeRect(x, y, w / 2, h / 2); });
    } else {
      if (primary) drawFit(ctx, primary, 0,0,w,h);
      if (layout === 'pip' && sources.length > 1) { const secondary = sources.find((s) => s.id !== primary?.id); if (secondary) { const pw=w*.32,ph=h*.32;ctx.save();ctx.shadowColor='#000';ctx.shadowBlur=24;drawFit(ctx,secondary,w-pw-34,34,pw,ph);ctx.strokeStyle='#fff';ctx.lineWidth=5;ctx.strokeRect(w-pw-34,34,pw,ph);ctx.restore(); } }
    }
    if (title || subtitle) { const boxH=subtitle?112:76;ctx.fillStyle='rgba(5,9,18,.78)';ctx.fillRect(0,h-boxH,w,boxH);ctx.fillStyle='#fff';ctx.font='600 40px Inter, sans-serif';ctx.fillText(title,48,h-boxH+48,w-96);if(subtitle){ctx.fillStyle='#cbd5e1';ctx.font='26px Inter, sans-serif';ctx.fillText(subtitle,48,h-22,w-96);} }
    for (const capture of cameraCaptures) {
      const source = sources.find((item) => item.id === capture.sourceId);
      if (!source) continue;
      const captureCtx = capture.canvas.getContext('2d');
      if (!captureCtx) continue;
      captureCtx.fillStyle = '#080b11'; captureCtx.fillRect(0, 0, capture.canvas.width, capture.canvas.height);
      drawFit(captureCtx, source, 0, 0, capture.canvas.width, capture.canvas.height);
    }
  }
  async function captureAudio(): Promise<AudioMix | null> {
    const streams = allSources().filter((s)=>s.audioEnabled && s.stream.getAudioTracks().length);
    if (!streams.length) return null;
    const context = new AudioContext(); const destination = context.createMediaStreamDestination();
    const mix: AudioMix = { context, stream: destination.stream, nodes: [], gains: new Map() };
    for (const source of streams) { const node=context.createMediaStreamSource(source.stream);const gain=context.createGain();gain.gain.value=1;node.connect(gain);gain.connect(destination);mix.nodes.push(node);mix.gains.set(source.id,gain); }
    await context.resume(); return mix;
  }

  function freeTrack(seq: Sequence, kind: TrackKind, start: number, duration: number): Track | undefined {
    const available = seq.tracks.filter((t) => t.kind === kind && !t.locked);
    const found = available.find((t) => canPlace(seq, t.id, start, duration));
    if (found) return found;
    const id = addTrack(seq, kind);
    return seq.tracks.find((t) => t.id === id);
  }
  async function importProgram(file: File, anchor: RecordingAnchor) {
    const imported = await importFiles([file]);
    const media = imported.find((m) => m.kind === 'video' && m.status === 'ready' && m.hasVideo);

    if (!media) throw new Error('The program recording could not be decoded.');

    const seq = get(activeSequence);

    if (!seq || seq.id !== anchor.sequenceId) throw new Error('The active sequence changed before the recording could be imported.');

    const start = anchor.start;
    const pair = createClipFromMedia(media, start, { fps: anchor.fps });

    if (!pair.video) throw new Error('No video stream found in the recording.');

    let vId: string | null = null,
      aId: string | null = null;

    editSequence('record multicamera program', (draft) => {
      const v = freeTrack(draft, 'video', start, (pair.video!).duration);

      if (!v) return;

      const placements = [{ trackId: v.id, clip: pair.video! }];

      if (pair.audio) {
        const a = freeTrack(draft, 'audio', start, pair.audio.duration);

        if (a) {
          placements.push({ trackId: a.id, clip: pair.audio });
          aId = a.id;
        }
      }

      const placed = placeClips(draft, placements, 'overwrite');

      if (placed.includes((pair.video!).id)) vId = v.id;
    });

    if (!vId) throw new Error('No unlocked video track available.');

    selection.set([pair.video.id, ...pair.audio && aId ? [pair.audio.id] : []]);
  }
  async function importCameraCapture(file: File, name: string, index: number, anchor: RecordingAnchor) {
    const imported = await importFiles([file]);
    const media = imported.find((item) => item.kind === 'video' && item.status === 'ready' && item.hasVideo);
    if (!media) throw new Error(`${name} recording could not be decoded.`);
    const sequence = get(activeSequence);
    if (!sequence || sequence.id !== anchor.sequenceId) throw new Error('The active sequence changed before camera recordings could be imported.');
    const pair = createClipFromMedia(media, anchor.start, { fps: anchor.fps });
    if (!pair.video) throw new Error(`No video stream found in ${name}'s recording.`);
    const selectedIds: string[] = [];
    editSequence(`record ${name} camera angle`, (draft) => {
      const videoId = addTrack(draft, 'video');
      const videoTrack = draft.tracks.find((track) => track.id === videoId);
      if (!videoTrack) return;
      videoTrack.name = `MCAM ${index + 1} · ${name}`;
      videoTrack.hidden = true;
      videoTrack.transitions = [];
      pair.video!.name = `${name} · Camera angle`;
      if (placeClips(draft, [{ trackId: videoTrack.id, clip: pair.video! }], 'overwrite').includes(pair.video!.id)) selectedIds.push(pair.video!.id);
      if (pair.audio) {
        const audioId = addTrack(draft, 'audio');
        const audioTrack = draft.tracks.find((track) => track.id === audioId);
        if (audioTrack) {
          audioTrack.name = `MCAM AUDIO ${index + 1} · ${name}`;
          pair.audio.name = `${name} · Camera audio`;
          if (placeClips(draft, [{ trackId: audioTrack.id, clip: pair.audio }], 'overwrite').includes(pair.audio.id)) selectedIds.push(pair.audio.id);
        }
      }
    });
    if (!selectedIds.length) throw new Error(`Could not place ${name}'s camera recording on the timeline.`);
    selection.set(selectedIds);
  }

  function waitForIce(pc: RTCPeerConnection, timeoutMs = 12000): Promise<void> {
    if (pc.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = () => { if (done) return; done = true; clearTimeout(timeout); pc.removeEventListener('icegatheringstatechange', check); resolve(); };
      const check = () => { if (pc.iceGatheringState === 'complete') finish(); };
      const timeout = setTimeout(() => { if (done) return; done = true; pc.removeEventListener('icegatheringstatechange', check); reject(new Error('ICE candidate gathering timed out. Check network access and TURN/STUN configuration.')); }, timeoutMs);
      pc.addEventListener('icegatheringstatechange', check);
    });
  }
  async function waitForFirstVideoFrame(video: HTMLVideoElement, timeoutMs = 15000): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => { clearTimeout(timeout); video.removeEventListener('loadeddata', check); video.removeEventListener('resize', check); video.removeEventListener('error', fail); };
      const check = () => { if (video.videoWidth > 0 && video.videoHeight > 0 && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) { cleanup(); resolve(); } };
      const fail = () => { cleanup(); reject(new Error('The browser could not decode the incoming camera video.')); };
      const timeout = setTimeout(() => { cleanup(); reject(new Error('The phone connected but did not deliver a video frame. Keep its camera page open and check camera permission.')); }, timeoutMs);
      video.addEventListener('loadeddata', check);
      video.addEventListener('resize', check);
      video.addEventListener('error', fail);
      check();
    });
    if ('requestVideoFrameCallback' in video) {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('The phone video has no advancing frames. Keep its camera page open and check camera permission.')), timeoutMs);
        video.requestVideoFrameCallback(() => { clearTimeout(timeout); resolve(); });
      });
    }
  }
  const guestSignalBase = (import.meta.env.VITE_GUEST_SIGNAL_URL || '').replace(/\/$/, '');
  function roomSocketUrl() { if (guestSignalBase) return `${guestSignalBase.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:')}/ws`; const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'; return `${protocol}//${location.host}/ws`; }
  function scheduleProductionRoomReconnect(slot: number) {
    const room = roomFor(slot);
    if (disposed || !room.roomCode || !room.hostToken || room.reconnectTimer) return;
    const delay = Math.min(15_000, 1_000 * 2 ** room.reconnectAttempt);
    patchRoom(slot, { status: `Production room disconnected · reconnecting in ${Math.ceil(delay / 1_000)}s…`, reconnectAttempt: room.reconnectAttempt + 1 });
    const timerId = setTimeout(() => {
      const latest = roomFor(slot);
      patchRoom(slot, { reconnectTimer: null });
      if (!disposed && latest.roomCode && latest.hostToken && !latest.socket) void createProductionRoom(slot, { roomCode: latest.roomCode, hostToken: latest.hostToken, guestToken: latest.guestToken });
    }, delay);
    patchRoom(slot, { reconnectTimer: timerId });
  }
  async function createProductionRoom(slot: number, saved?: { roomCode: string; hostToken: string; guestToken?: string }) {
    let current = roomFor(slot);
    if (current.busy || current.socket) return;
    patchRoom(slot, { busy: true, status: saved ? 'Reconnecting to saved production room…' : 'Creating private production room…' });
    try {
      let room: { roomCode: string; hostToken: string; guestToken?: string };
      if (saved) room = saved;
      else {
        patchRoom(slot, { status: 'Contacting the secure guest-room service…' });
        // Match the single-camera pairing flow: use the authenticated Studio
        // token when the editor is embedded in its parent shell, but do not
        // block standalone editor sessions. The signaling service supports
        // short-lived, origin-restricted anonymous guest rooms for this route.
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        try {
          const auth = await getStudioAuth();
          headers.authorization = `Bearer ${auth.token}`;
        } catch {
          // Standalone editor has no parent Studio token provider.
        }
        const response = await fetch(`${guestSignalBase}/api/guest-rooms`, { method: 'POST', cache: 'no-store', headers, body: '{}' });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || `Could not create room (HTTP ${response.status}). Try again in a few seconds if the service is waking.`);
        room = payload;
      }
      patchRoom(slot, { roomCode: room.roomCode, hostToken: room.hostToken, guestToken: room.guestToken ?? roomFor(slot).guestToken });
      persistProductionRooms();
      const socket = new WebSocket(`${roomSocketUrl()}?room=${encodeURIComponent(room.roomCode)}&role=host&token=${encodeURIComponent(room.hostToken)}`);
      patchRoom(slot, { socket });
      socket.onopen = () => {
        const latest = roomFor(slot);
        if (latest.reconnectTimer) clearTimeout(latest.reconnectTimer);
        if (latest.statsTimer) clearInterval(latest.statsTimer);
        patchRoom(slot, { reconnectTimer: null, reconnectAttempt: 0, status: 'Room signaling connected · waiting for host authorization', statsTimer: setInterval(() => void refreshGuestQuality(slot), 3000) });
      };
      socket.onmessage = async (event) => {
        const message = JSON.parse(event.data);
        if (message.type === 'host-ready') {
          patchRoom(slot, { iceServers: message.iceServers ?? roomFor(slot).iceServers, status: 'Room open · share guest invitation' });
          socket.send(JSON.stringify({ type: 'invite-guests' }));
        } else if (message.type === 'guest-invite') {
          patchRoom(slot, { guestToken: message.guestToken }); persistProductionRooms();
          await updateGuestInviteQr(slot);
          patchRoom(slot, { status: `Room ${slot} open · scan its QR code with a phone` });
        } else if (message.type === 'guest-joined') {
          void connectRoomGuest(slot, message.guestId);
          if (message.device?.id) updateGuest(slot, message.guestId, { name: message.device.name || 'Registered device', deviceId: message.device.id, deviceType: message.device.deviceType });
        } else if (message.type === 'guest-device-updated' && message.device?.id) {
          updateGuest(slot, message.guestId, { name: message.device.name || 'Registered device', deviceId: message.device.id, deviceType: message.device.deviceType });
        } else if (message.type === 'answer') {
          const pc = roomFor(slot).peers.get(message.guestId);
          if (pc) void pc.setRemoteDescription({ type: 'answer', sdp: message.sdp }).then(async () => {
            const latest = roomFor(slot); const pending = latest.pendingCandidates.get(message.guestId) ?? [];
            latest.pendingCandidates.delete(message.guestId);
            for (const candidate of pending) await pc.addIceCandidate(candidate);
            updateGuest(slot, message.guestId, { status: 'Connected' });
          }).catch(() => updateGuest(slot, message.guestId, { status: 'Answer rejected' }));
        } else if (message.type === 'candidate') {
          const latest = roomFor(slot); const pc = latest.peers.get(message.guestId);
          if (pc) {
            if (pc.remoteDescription) void pc.addIceCandidate(message.candidate).catch(() => updateGuest(slot, message.guestId, { status: 'Network candidate rejected' }));
            else { latest.pendingCandidates.set(message.guestId, [...latest.pendingCandidates.get(message.guestId) ?? [], message.candidate]); patchRoom(slot, { pendingCandidates: latest.pendingCandidates }); }
          }
        } else if (message.type === 'guest-left') removeRoomGuest(slot, message.guestId);
        else if (message.type === 'guest-status') updateGuest(slot, message.guestId, { status: message.status.replaceAll('-', ' ') });
        else if (message.type === 'error') {
          patchRoom(slot, { status: message.message });
          if (/Room not found|expired|Invalid host credentials/i.test(message.message)) closeRoom(slot, false, false, true);
        } else if (message.type === 'room-closed') { patchRoom(slot, { status: 'Room closed' }); closeRoom(slot, false, false, true); }
      };
      socket.onerror = () => patchRoom(slot, { status: 'Room signaling connection failed. Check the local signaling service.' });
      socket.onclose = () => {
        if (roomFor(slot).socket === socket) {
          const latest = roomFor(slot);
          if (latest.statsTimer) clearInterval(latest.statsTimer);
          patchRoom(slot, { socket: null, statsTimer: null });
          for (const id of [...roomFor(slot).peers.keys()]) removeRoomGuest(slot, id);
          if (!disposed && roomFor(slot).roomCode && roomFor(slot).hostToken) scheduleProductionRoomReconnect(slot);
        }
      };
    } catch (e) {
      patchRoom(slot, { status: e instanceof Error ? e.message : 'Could not create production room.', roomCode: '', hostToken: '', guestToken: '', socket: null });
    } finally { patchRoom(slot, { busy: false }); persistProductionRooms(); }
  }
  async function connectRoomGuest(slot: number, guestId: string) {
    let room = roomFor(slot);
    if (!room.socket || room.peers.has(guestId)) return;
    const pc = new RTCPeerConnection({ iceServers: room.iceServers, bundlePolicy: 'max-bundle' });
    room.peers.set(guestId, pc); patchRoom(slot, { peers: room.peers });
    const guest: Guest = { id: guestId, name: `Room ${slot} · Guest ${room.guests.length + 1}`, status: 'Negotiating', audioEnabled: true, videoEnabled: true, quality: 'Measuring…' };
    patchRoom(slot, { guests: [...room.guests, guest] });
    pc.addTransceiver('video', { direction: 'recvonly' }); pc.addTransceiver('audio', { direction: 'recvonly' });
    pc.onicecandidate = (event) => { const socket = roomFor(slot).socket; if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'candidate', guestId, candidate: event.candidate?.toJSON() ?? null })); };
    pc.ontrack = async (event) => {
      if (event.track.kind !== 'video') return;
      const stream = event.streams[0] ?? new MediaStream([event.track]); const sourceId = `guest-${slot}-${guestId}`;
      if (!stream.getVideoTracks().length || slots.some((source) => source.id === sourceId) || roomFor(slot).sourcePending.has(guestId)) return;
      roomFor(slot).sourcePending.add(guestId);
      const video = document.createElement('video'); video.srcObject = stream; video.muted = true; video.playsInline = true;
      try {
        await video.play();
        await waitForFirstVideoFrame(video);
        if (disposed || roomFor(slot).peers.get(guestId) !== pc) return;
        const name = roomFor(slot).guests.find((g) => g.id === guestId)?.name ?? `Room ${slot} · Participant`;
        const source: Source = { id: sourceId, name, deviceId: '', stream, video, audioEnabled: true };
        slots = [...slots, source]; if (!selected) selected = source.id; if (!lookSourceId) lookSourceId = source.id;
        connected = true; roomFor(slot).sourcePending.delete(guestId); patchRoom(slot, { sourcePending: roomFor(slot).sourcePending });
        startPreview(); updateGuest(slot, guestId, { status: 'Live' }); if (recording) status = `${source.name} connected during recording; it will be available in the next take.`;
      } catch (error) {
        roomFor(slot).sourcePending.delete(guestId); patchRoom(slot, { sourcePending: roomFor(slot).sourcePending });
        updateGuest(slot, guestId, { status: error instanceof Error ? `No live video: ${error.message}` : 'No live video frames' });
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected' && !slots.some((source) => source.id === `guest-${slot}-${guestId}`)) updateGuest(slot, guestId, { status: 'Connected · waiting for video frames' });
      else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected' || pc.connectionState === 'closed') updateGuest(slot, guestId, { status: pc.connectionState });
    };
    try { const offer = await pc.createOffer(); await pc.setLocalDescription(offer); const socket = roomFor(slot).socket; if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'offer', guestId, sdp: pc.localDescription?.sdp })); }
    catch (e) { updateGuest(slot, guestId, { status: e instanceof Error ? e.message : 'Offer failed' }); }
  }
  function updateGuest(slot: number, id: string, patch: Partial<Guest>) {
    const room = roomFor(slot);
    const normalized = patch.name ? { ...patch, name: patch.name.startsWith(`Room ${slot} ·`) ? patch.name : `Room ${slot} · ${patch.name}` } : patch;
    patchRoom(slot, { guests: room.guests.map((guest) => guest.id === id ? { ...guest, ...normalized } : guest) });
    if (normalized.name) slots = slots.map((source) => source.id === `guest-${slot}-${id}` ? { ...source, name: normalized.name! } : source);
  }
  function removeRoomGuest(slot: number, id: string) {
    const room = roomFor(slot); room.sourcePending.delete(id);
    const pc = room.peers.get(id); room.pendingCandidates.delete(id);
    if (pc) { pc.ontrack = null; pc.close(); room.peers.delete(id); }
    const sourceId = `guest-${slot}-${id}`; const source = slots.find((item) => item.id === sourceId);
    if (source) { stopCameraCapture(sourceId); release(source); slots = slots.filter((item) => item.id !== sourceId); if (lookSourceId === sourceId) lookSourceId = allSources()[0]?.id ?? ''; }
    patchRoom(slot, { peers: room.peers, pendingCandidates: room.pendingCandidates, sourcePending: room.sourcePending, guests: room.guests.filter((guest) => guest.id !== id) });
    if (selected === sourceId) selected = slots[0]?.id ?? '';
    connected = allSources().length > 0;
    if (!connected && recording) stopRecording();
  }
  function guestControl(slot: number, id: string, action: 'mute-audio'|'enable-audio'|'disable-video'|'enable-video'|'kick') {
    const room = roomFor(slot); room.socket?.send(JSON.stringify({ type: 'host-control', guestId: id, action }));
    if (action === 'kick') removeRoomGuest(slot, id);
    if (action === 'mute-audio' || action === 'enable-audio') {
      const source = slots.find((item) => item.id === `guest-${slot}-${id}`);
      if (source) {
        const enabled = action === 'enable-audio';
        for (const mix of [recordingAudioMix, broadcastAudioMix]) { const gain = mix?.gains.get(source.id); if (gain && mix) gain.gain.setTargetAtTime(enabled ? 1 : 0, mix.context.currentTime, 0.015); }
        slots = slots.map((item) => item.id === source.id ? { ...item, audioEnabled: enabled } : item); updateGuest(slot, id, { audioEnabled: enabled });
      }
    }
    if (action === 'disable-video' || action === 'enable-video') updateGuest(slot, id, { videoEnabled: action === 'enable-video' });
  }
  async function refreshGuestQuality(slot: number) {
    const room = roomFor(slot);
    for (const [id, pc] of room.peers) {
      try {
        const stats = await pc.getStats(); let rtt = 0, bitrate = 0;
        stats.forEach((report) => { if (report.type === 'candidate-pair' && report.state === 'succeeded' && (report.selected || report.nominated)) rtt = Math.round((report.currentRoundTripTime || 0) * 1000); if (report.type === 'inbound-rtp' && report.kind === 'video') bitrate = Math.round((report.bytesReceived || 0) / 1024); });
        updateGuest(slot, id, { quality: `${rtt ? `${rtt} ms RTT` : 'RTT —'} · ${bitrate ? `${bitrate} KB received` : 'video waiting'}` });
      } catch { updateGuest(slot, id, { quality: 'Stats unavailable' }); }
    }
  }
  function closeRoom(slot: number, showStatus = true, closeRemote = true, clearSaved = true) {
    const room = roomFor(slot);
    if (room.statsTimer) clearInterval(room.statsTimer);
    if (room.reconnectTimer) clearTimeout(room.reconnectTimer);
    for (const id of [...room.peers.keys()]) removeRoomGuest(slot, id);
    const socket = roomFor(slot).socket;
    if (socket) { if (closeRemote && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'close-room' })); socket.onclose = null; socket.close(); }
    patchRoom(slot, { socket: null, statsTimer: null, reconnectTimer: null, reconnectAttempt: 0, roomCode: '', hostToken: '', guestToken: '', inviteUrl: '', qrCode: '', peers: new Map(), pendingCandidates: new Map(), sourcePending: new Set(), guests: [], status: showStatus ? 'Production room closed' : room.status });
    if (clearSaved) persistProductionRooms();
  }
  function buildGuestInviteUrl(slot: number): string {
    const room = roomFor(slot); const editorRoot = new URL(resolve('/'), location.origin);
    return `${new URL('guest.html', editorRoot)}#room=${encodeURIComponent(room.roomCode)}&token=${encodeURIComponent(room.guestToken)}`;
  }
  async function updateGuestInviteQr(slot: number) {
    const room = roomFor(slot); if (!room.roomCode || !room.guestToken) return;
    const roomCode = room.roomCode; const guestToken = room.guestToken;
    const inviteUrl = buildGuestInviteUrl(slot);
    try {
      const qrCode = await QRCode.toDataURL(inviteUrl, { errorCorrectionLevel: 'M', margin: 2, width: 240, color: { dark: '#111827', light: '#ffffff' } });
      const latest = roomFor(slot); if (latest.roomCode !== roomCode || latest.guestToken !== guestToken) return;
      patchRoom(slot, { inviteUrl, qrCode });
    } catch {
      const latest = roomFor(slot); if (latest.roomCode !== roomCode || latest.guestToken !== guestToken) return;
      patchRoom(slot, { inviteUrl, qrCode: '', status: 'Invitation ready · QR generation failed; copy the private link instead.' });
    }
  }
  async function copyGuestInvite(slot: number) {
    const room = roomFor(slot);
    if (!room.guestToken || !room.roomCode) return;
    const invite = room.inviteUrl || buildGuestInviteUrl(slot);
    try { await navigator.clipboard.writeText(invite); patchRoom(slot, { status: `Room ${slot} private phone invitation link copied.` }); }
    catch { patchRoom(slot, { status: `Clipboard unavailable · private link: ${invite}` }); }
  }

  async function sendGuestInvite(slot: number) {
    const room = roomFor(slot);
    if (!room.guestToken || !room.roomCode) {
      patchRoom(slot, { status: 'This camera invitation is still preparing. Try again when the room is ready.' });
      return;
    }
    const invite = room.inviteUrl || buildGuestInviteUrl(slot);
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `Join Camera ${slot} · Mini Studio`,
          text: `Use this private link to connect your phone as Camera ${slot}.`,
          url: invite
        });
        patchRoom(slot, { status: `Camera ${slot} invitation shared.` });
        return;
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          patchRoom(slot, { status: 'Share cancelled. This camera invitation is still ready.' });
          return;
        }
        // If the native share sheet is unavailable, fall back to copying the same private link.
      }
    }
    try {
      await navigator.clipboard.writeText(invite);
      patchRoom(slot, { status: `Sharing is unavailable here · Camera ${slot} private invite link copied. Paste it into a message.` });
    } catch {
      patchRoom(slot, { status: `Could not open sharing or copy the link. Use Copy Link for Camera ${slot}.` });
    }
  }

  async function scopedMediaMTXEndpoint(endpoint: string, kind: 'whip' | 'whep', fallbackToken: string) {
    const parsed = new URL(endpoint);
    if (parsed.origin !== 'https://stream.safenestt.com') return { endpoint, token: fallbackToken };
    const auth = await getStudioAuth();
    if (!auth.token || !auth.user.id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(auth.user.id)) {
      throw new Error('Sign in to Minu Studio to use your private live stream.');
    }
    parsed.pathname = `/studio-live/${auth.user.id}/${kind}`;
    parsed.search = '';
    parsed.hash = '';
    return { endpoint: parsed.toString(), token: auth.token };
  }

  function selectMediaMTXDestination() {
    const base = 'https://stream.safenestt.com/studio-live';
    whipEndpoint = `${base}/whip`;
    whepEndpoint = `${base}/whep`;
    whipToken = '';
    whepToken = '';
    broadcastStatus = 'MediaMTX selected · publishing uses your signed-in account and private stream path.';
    viewerStatus = 'MediaMTX selected · viewing uses your signed-in account and private stream path.';
  }

  async function startWhepViewer() {
    if (viewerPeer) return;
    let endpoint = whepEndpoint.trim();
    if (!/^https:\/\//i.test(endpoint)) {
      viewerStatus = 'Enter a secure HTTPS WHEP playback endpoint.';
      return;
    }

    try {
      const scoped = await scopedMediaMTXEndpoint(endpoint, 'whep', whepToken);
      endpoint = scoped.endpoint;
      whepEndpoint = endpoint;
      whepToken = scoped.token;
      viewerStatus = 'Connecting to live stream…';
      const pc = new RTCPeerConnection({ bundlePolicy: 'max-bundle' });
      viewerPeer = pc;
      pc.addTransceiver('video', { direction: 'recvonly' });
      pc.addTransceiver('audio', { direction: 'recvonly' });
      pc.ontrack = (event) => {
        if (!viewerVideo) return;
        const stream = event.streams[0] ?? new MediaStream([event.track]);
        viewerVideo.srcObject = stream;
        void viewerVideo.play().catch(() => {});
      };
      pc.onconnectionstatechange = () => {
        if (viewerPeer !== pc) return;
        if (pc.connectionState === 'connected') viewerStatus = 'Live · MediaMTX WebRTC connected';
        else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
          viewerStatus = `Viewer connection ${pc.connectionState}.`;
        }
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await waitForIce(pc);
      const headers: Record<string, string> = { 'Content-Type': 'application/sdp', 'Accept': 'application/sdp' };
      if (whepToken.trim()) headers.Authorization = `Bearer ${whepToken.trim()}`;
      const response = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: pc.localDescription?.sdp ?? offer.sdp,
        redirect: 'error'
      });
      if (!response.ok) throw new Error(`WHEP server returned HTTP ${response.status}. Check stream availability, token and CORS settings.`);
      const location = response.headers.get('Location');
      if (!location) throw new Error('WHEP server did not expose its session Location header.');
      const session = resolveWhepSessionUrl(endpoint, location);
      whepSessionUrl = session.url;
      whepSessionOrigin = session.origin;
      const answer = await response.text();
      if (!answer.startsWith('v=0')) throw new Error('The streaming service returned an invalid WHEP SDP answer.');
      await pc.setRemoteDescription({ type: 'answer', sdp: answer });
      viewerStatus = 'WHEP session accepted · waiting for media…';
    } catch (error) {
      const message = error instanceof Error
        ? (error.message.includes('Failed to fetch') ? 'Could not reach MediaMTX. Verify HTTPS, WHEP endpoint and CORS.' : error.message)
        : 'Could not connect to the MediaMTX viewer.';
      stopWhepViewer(true);
      viewerStatus = message;
    }
  }

  function stopWhepViewer(sendDelete = true) {
    if (sendDelete && whepSessionUrl && whepSessionOrigin) {
      const sessionUrl = new URL(whepSessionUrl);
      if (sessionUrl.protocol === 'https:' && sessionUrl.origin === whepSessionOrigin) {
        const headers: Record<string, string> = {};
        if (whepToken.trim()) headers.Authorization = `Bearer ${whepToken.trim()}`;
        void fetch(sessionUrl.toString(), { method: 'DELETE', headers, keepalive: true }).catch(() => {});
      }
    }
    whepSessionUrl = '';
    whepSessionOrigin = '';
    if (viewerPeer) {
      viewerPeer.onconnectionstatechange = null;
      viewerPeer.ontrack = null;
      viewerPeer.close();
      viewerPeer = null;
    }
    if (viewerVideo) {
      viewerVideo.srcObject = null;
    }
    if (!disposed) viewerStatus = 'Not connected';
  }

  async function startBroadcast() {
    if (broadcasting || !allSources().length) return;
    let endpoint = whipEndpoint.trim();

    if (!(/^https:\/\//i).test(endpoint)) {
      broadcastStatus = 'Enter a secure HTTPS WHIP endpoint.';

      return;
    }

    try {
      const scoped = await scopedMediaMTXEndpoint(endpoint, 'whip', whipToken);
      endpoint = scoped.endpoint;
      whipEndpoint = endpoint;
      whipToken = scoped.token;
      broadcastStatus = 'Preparing secure WebRTC connection…';
      const video = canvas.captureStream(30);
      broadcastAudioMix = await captureAudio();
      const audio = broadcastAudioMix?.stream.getAudioTracks() ?? [];
      broadcastStream = new MediaStream([...video.getVideoTracks(), ...audio]);
      peer = new RTCPeerConnection({ bundlePolicy: 'max-bundle' });
      broadcastStream.getTracks().forEach((track) => (peer!).addTrack(track, broadcastStream!));
      peer.onconnectionstatechange = () => {
        if (!peer) return;
        if (peer.connectionState === 'connected') { broadcasting = true; broadcastStatus = 'Live · WebRTC connected'; }
        else if (peer.connectionState === 'failed' || peer.connectionState === 'disconnected') {
          const state = peer.connectionState;
          broadcastStatus = `Connection ${state}. Ending the WHIP session.`;
          stopBroadcast();
        }
      };
      const offer = await peer.createOffer(); await peer.setLocalDescription(offer); await waitForIce(peer);
      broadcastStatus = 'Negotiating with streaming destination…';
      const headers: Record<string,string> = { 'Content-Type': 'application/sdp', 'Accept': 'application/sdp' };
      if (whipToken.trim()) headers.Authorization = `Bearer ${whipToken.trim()}`;
      const response = await fetch(endpoint, { method: 'POST', headers, body: peer.localDescription?.sdp ?? offer.sdp, redirect: 'error' });
      if (!response.ok) throw new Error(`WHIP server returned HTTP ${response.status}. Check endpoint, token and CORS settings.`);
      const location = response.headers.get('Location');
      if (!location) throw new Error('WHIP server accepted the offer without a Location session URL; cannot safely manage or close the session.');
      const session = resolveWhipSessionUrl(endpoint, location);
      whipSessionOrigin = session.origin;
      whipSessionUrl = session.url;
      const answer = await response.text();
      if (!answer.startsWith('v=0')) throw new Error('The streaming service returned an invalid SDP answer.');
      await peer.setRemoteDescription({ type: 'answer', sdp: answer });
      broadcasting = true; broadcastStartedAt = Date.now(); broadcastStatus = 'Connecting to destination…';
      previousOutbound = null; statsTimer = setInterval(() => { void refreshBroadcastStats(); }, 2000);
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Could not start WebRTC broadcast.';
      broadcastStatus = message.includes('Failed to fetch') ? 'Could not reach WHIP server. Verify HTTPS, endpoint and cross-origin (CORS) support.' : message;
      stopBroadcast(true);
    }
  }
  async function refreshBroadcastStats() {
    if (!peer || peer.connectionState !== 'connected') return;
    try {
      const reports = await peer.getStats(); let outbound: RTCOutboundRtpStreamStats | undefined; let pair: RTCIceCandidatePairStats | undefined;
      reports.forEach((report) => {
        if (report.type === 'outbound-rtp' && report.kind === 'video' && !report.isRemote) outbound = report as RTCOutboundRtpStreamStats;
        if (report.type === 'candidate-pair' && (report as RTCIceCandidatePairStats).state === 'succeeded' && ((report as RTCIceCandidatePairStats & { selected?: boolean }).selected || (report as RTCIceCandidatePairStats).nominated)) pair = report as RTCIceCandidatePairStats;
      });

      if (outbound) {
        const now = outbound.timestamp;
        const bytes = outbound.bytesSent ?? 0;
        const frames = outbound.framesEncoded ?? 0;

        if (previousOutbound && now > previousOutbound.timestamp) {
          const elapsed = (now - previousOutbound.timestamp) / 1000;

          bitrateKbps = Math.max(0, Math.round((bytes - previousOutbound.bytes) * 8 / elapsed / 1000));
          streamFps = Math.max(0, Math.round((frames - previousOutbound.frames) / elapsed));
        }

        previousOutbound = { bytes, timestamp: now, frames };
      }

      if (pair?.currentRoundTripTime != null) latencyMs = Math.round(pair.currentRoundTripTime * 1000);
    } catch {
      /* stats are optional; keep the last reported values */
    }
  }

  function stopBroadcast(sendDelete = true) {
    if (sendDelete && whipSessionUrl && whipSessionOrigin) {
      const sessionUrl = new URL(whipSessionUrl);
      if (sessionUrl.protocol === 'https:' && sessionUrl.origin === whipSessionOrigin) {
        const headers: Record<string,string> = {}; if (whipToken.trim()) headers.Authorization = `Bearer ${whipToken.trim()}`;
        void fetch(sessionUrl.toString(), { method: 'DELETE', headers, keepalive: true }).catch(() => {});
      }
    }
    whipSessionUrl = '';
    whipSessionOrigin = ''; if (statsTimer) clearInterval(statsTimer); statsTimer = null; previousOutbound = null; bitrateKbps = 0; streamFps = 0; latencyMs = 0; if (peer) { peer.onconnectionstatechange = null; peer.close(); peer = null; }
    if (broadcastStream) { broadcastStream.getTracks().forEach((track) => track.stop()); broadcastStream = null; }
    releaseAudio(broadcastAudioMix); broadcastAudioMix = null; broadcasting = false;
    if (!disposed && broadcastStatus.startsWith('Live')) broadcastStatus = `Broadcast ended · ${clock(Math.floor((Date.now()-broadcastStartedAt)/1000))}`;
  }

  function finishRecorder(mediaRecorder: MediaRecorder, data: Blob[]): Promise<Blob> {
    return new Promise((resolve, reject) => {
      const finish = () => resolve(new Blob(data, { type: mediaRecorder.mimeType || 'video/webm' }));
      mediaRecorder.addEventListener('error', () => reject(new Error('A camera recorder failed while finishing.')), { once: true });
      if (mediaRecorder.state === 'inactive') finish();
      else { mediaRecorder.addEventListener('stop', finish, { once: true }); mediaRecorder.stop(); }
    });
  }
  function stopCameraCapture(sourceId: string) {
    const capture = cameraCaptures.find((item) => item.sourceId === sourceId);
    if (capture && capture.recorder.state !== 'inactive') capture.recorder.stop();
  }
  function stopRecording() {
    for (const capture of cameraCaptures) if (capture.recorder.state !== 'inactive') capture.recorder.stop();
    if (recorder && recorder.state !== 'inactive') recorder.stop();
  }
  async function startRecording() {
    if (!allSources().length || recording || recordingStarting) return;
    const sources = availableCameraSources();
    if (!sources.length) { status = 'No active camera streams are ready to record.'; return; }
    if (typeof MediaRecorder === 'undefined') { status = 'This browser does not support local media recording.'; return; }
    const sequence = get(activeSequence);
    if (!sequence) { status = 'Open a sequence before recording.'; return; }
    recordingStarting = true;
    recordingAnchor = { sequenceId: sequence.id, start: get(playhead), fps: sequence.fps, capturedAt: Date.now() };
    try {
      const videoStream = canvas.captureStream(30);
      recordingAudioMix = await captureAudio();
      const audioTracks = recordingAudioMix?.stream.getAudioTracks() ?? [];
      const output = new MediaStream([...videoStream.getVideoTracks(), ...audioTracks]);
      recordingOutput = output;
      const types = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
      const mime = types.find((type) => MediaRecorder.isTypeSupported(type)) ?? '';
      const programRecorder = new MediaRecorder(output, mime ? { mimeType: mime } : undefined);
      recorder = programRecorder;
      chunks = [];
      programRecorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      programRecorder.onerror = () => { status = 'The browser reported a program recording error.'; stopRecording(); };
      programRecorder.onstop = async () => {
        if (timer) clearInterval(timer);
        timer = null;
        recording = false;
        seconds = Math.floor((Date.now() - startedAt) / 1000);
        const programBlob = new Blob(chunks, { type: programRecorder.mimeType || mime || 'video/webm' });
        chunks = [];
        output.getTracks().forEach((track) => track.stop());
        recordingOutput = null;
        releaseAudio(recordingAudioMix); recordingAudioMix = null;
        const captures = cameraCaptures; cameraCaptures = [];
        const anchor = recordingAnchor; recordingAnchor = null;
        for (const capture of captures) capture.ownedTracks.forEach((track) => track.stop());
        if (disposed) return;
        const cameraFiles: Array<{ name: string; index: number; file: File }> = [];
        try {
          for (const capture of captures) {
            const blob = await finishRecorder(capture.recorder, capture.chunks);
            if (blob.size) cameraFiles.push({ name: capture.name, index: capture.index, file: recordingFile(blob, blob.type, new Date(), `camera-${capture.index + 1}-${capture.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`) });
          }
          if (!programBlob.size && !cameraFiles.length) { status = 'No camera frames were captured.'; return; }
          status = `Saving program mix and ${cameraFiles.length} synchronized camera angle(s)…`;
          const importErrors: string[] = [];
          let programSaved = false;
          if (programBlob.size && anchor) {
            try { await importProgram(recordingFile(programBlob, programBlob.type, new Date(), 'multicam-program'), anchor); programSaved = true; }
            catch (error) { importErrors.push(error instanceof Error ? error.message : 'Program mix could not be imported.'); }
          }
          let importedCameraCount = 0;
          if (anchor) for (const item of cameraFiles) {
            try { await importCameraCapture(item.file, item.name, item.index, anchor); importedCameraCount++; }
            catch (error) { importErrors.push(error instanceof Error ? error.message : `${item.name} could not be imported.`); }
          }
          if (!programSaved && !importedCameraCount) throw new Error(importErrors.join(' · ') || 'No recording files could be imported.');
          if (!disposed) status = importErrors.length
            ? `Partial save · ${programSaved ? 'program mix, ' : ''}${importedCameraCount} camera angle(s) saved. ${importErrors.join(' · ')}`
            : `Recording saved · ${programSaved ? 'program mix + ' : ''}${importedCameraCount} independent camera angle(s), aligned at ${anchor?.start.toFixed(2) ?? '0.00'}s.`;
          addToast(`Saved ${programSaved ? 'program mix + ' : ''}${importedCameraCount} synchronized camera angle(s).`, importErrors.length ? 'warning' : 'success');
        } catch (error) {
          if (!disposed) status = error instanceof Error ? error.message : 'Could not import camera recordings.';
        }
      };

      const captures: CameraCapture[] = [];
      cameraCaptures = captures;
      const cameraIndexes = new Map<string, number>();
      const usedCameraIndexes = new Set<number>();
      for (const source of sources) {
        const phoneSlot = /^guest-(\d+)-/.exec(source.id);
        if (phoneSlot) { const index = Number(phoneSlot[1]) - 1; cameraIndexes.set(source.id, index); usedCameraIndexes.add(index); }
      }
      let nextCameraIndex = 0;
      for (const source of sources) {
        if (cameraIndexes.has(source.id)) continue;
        while (usedCameraIndexes.has(nextCameraIndex)) nextCameraIndex++;
        cameraIndexes.set(source.id, nextCameraIndex); usedCameraIndexes.add(nextCameraIndex++);
      }
      for (const source of sources) {
        const index = cameraIndexes.get(source.id) ?? 0;
        const captureCanvas = document.createElement('canvas');
        const sourceWidth = source.video.videoWidth || 1280;
        const sourceHeight = source.video.videoHeight || 720;
        const scale = Math.min(1, 1280 / sourceWidth, 720 / sourceHeight);
        captureCanvas.width = Math.max(2, Math.round(sourceWidth * scale));
        captureCanvas.height = Math.max(2, Math.round(sourceHeight * scale));
        const videoCapture = captureCanvas.captureStream(30);
        const sourceAudio = source.audioEnabled ? source.stream.getAudioTracks().filter((track) => track.readyState === 'live') : [];
        const ownedTracks = videoCapture.getVideoTracks();
        const cameraOutput = new MediaStream([...ownedTracks, ...sourceAudio]);
        const cameraMime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find((type) => MediaRecorder.isTypeSupported(type)) ?? '';
        const cameraRecorder = new MediaRecorder(cameraOutput, cameraMime ? { mimeType: cameraMime } : undefined);
        const capture: CameraCapture = { sourceId: source.id, name: source.name, index, recorder: cameraRecorder, chunks: [], output: cameraOutput, ownedTracks, canvas: captureCanvas };
        cameraRecorder.ondataavailable = (event) => { if (event.data.size) capture.chunks.push(event.data); };
        cameraRecorder.onerror = () => { status = `Recording error on ${source.name}. Its available footage will be kept.`; };
        captures.push(capture);
      }
      startPreview();
      renderFrame();
      const startTimestamp = Date.now();
      captures.forEach((capture) => capture.recorder.start(250));
      programRecorder.start(250);
      startedAt = startTimestamp; seconds = 0; recording = true;
      status = `Recording started together · ${captures.length} camera angle(s) + program mix. Adjustments are baked into every video.`;
      timer = setInterval(() => seconds = Math.floor((Date.now() - startedAt) / 1000), 250);
    } catch (error) {
      for (const capture of cameraCaptures) { if (capture.recorder.state !== 'inactive') { try { capture.recorder.stop(); } catch {} } capture.ownedTracks.forEach((track) => track.stop()); }
      cameraCaptures = [];
      if (recorder && recorder.state !== 'inactive') { try { recorder.stop(); } catch {} }
      recording = false; recordingAnchor = null;
      releaseAudio(recordingAudioMix); recordingAudioMix = null;
      status = error instanceof Error ? error.message : 'Could not start synchronized camera recording.';
    } finally { recordingStarting = false; }
  }
  function toggleSourceAudio(id:string) {
    const nextEnabled = !allSources().find((source) => source.id === id)?.audioEnabled;
    for (const mix of [recordingAudioMix, broadcastAudioMix]) { const gain=mix?.gains.get(id); if (gain && mix) gain.gain.setTargetAtTime(nextEnabled ? 1 : 0, mix.context.currentTime, 0.015); }
    slots = slots.map((source) => source.id === id ? { ...source, audioEnabled: !source.audioEnabled } : source);
    if (screen?.id === id) screen = { ...screen, audioEnabled: !screen.audioEnabled };
  }

  function removeSource(id: string) {
    if (recording) return;
    const guestMatch = /^guest-(\d+)-(.+)$/.exec(id);
    if (guestMatch) { guestControl(Number(guestMatch[1]), guestMatch[2], 'kick'); return; }

    const source = allSources().find((s) => s.id === id);

    if (!source) return;

    if (source.id === 'screen') {
      release(source);
      screen = null;
    } else {
      release(source);
      slots = slots.filter((s) => s.id !== id);
    }

    if (selected === id) selected = allSources()[0]?.id ?? '';

    connected = allSources().length > 0;
  }

  const clock = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
</script>

<section class="multi-studio" aria-label="Four-camera live studio">
  <header class="multicam-header"><div><strong>4-CAMERA LIVE STUDIO</strong><small>Four independent phone cameras · scan the QR in each bay to pair</small></div><span class:recording>{recording ? '● RECORDING' : productionRooms.every((room) => room.socket) ? '● FOUR PAIRING ROOMS READY' : '○ PREPARING CAMERAS'}</span></header>

  <section class="four-camera-grid" aria-label="Four live camera and pairing bays" aria-live="polite">
    {#each productionRooms as room (room.slot)}
      <article class="camera-bay">
        <div class="camera-bay-heading"><div><span class="camera-number">0{room.slot}</span><strong>CAMERA {room.slot}</strong></div><span class="bay-status" class:bay-live={!!roomSource(room.slot)}><i></i>{roomSource(room.slot) ? 'LIVE' : room.busy ? 'CONNECTING' : room.socket ? 'WAITING TO PAIR' : 'STARTING'}</span></div>
        <div class="camera-bay-body">
          <div class="camera-live-view">
            <video bind:this={roomVideoElements[room.slot - 1]} autoplay muted playsinline style={`filter: ${filterCss(roomSource(room.slot)?.id ?? '')}`}></video>
            {#if !roomSource(room.slot)}<div class="camera-empty"><span>◉</span><strong>CAMERA {room.slot} READY</strong><small>Scan the QR code to bring this phone live</small></div>{/if}
            <span class="live-corner">CAM {room.slot}</span>
          </div>
          <div class="camera-pairing">
            <div class="pairing-label">PAIR THIS CAMERA</div>
            {#if room.qrCode}<img class="camera-qr" src={room.qrCode} alt={`Pairing QR code for camera ${room.slot}`}/>{:else}<div class="camera-qr camera-qr-wait">{room.busy ? 'Preparing…' : 'QR loading'}</div>{/if}
            <strong class="camera-room-code">{room.roomCode || `CAM-${room.slot}`}</strong>
            <small class="camera-pair-status">{room.status}</small>
            <button class="camera-send" onclick={() => sendGuestInvite(room.slot)} disabled={!room.guestToken}>Send Invite</button>
            <button class="camera-copy" onclick={() => copyGuestInvite(room.slot)} disabled={!room.guestToken}>Copy Link</button>
          </div>
        </div>
        {#if room.guests.length > 0}
          <div class="camera-bay-footer"><span>{room.guests[0].name}</span><span>{room.guests[0].quality}</span><button onclick={() => guestControl(room.slot, room.guests[0].id, 'kick')}>Disconnect</button></div>
        {:else}
          <div class="camera-bay-footer"><span>Waiting for camera {room.slot}</span><span>Private room</span></div>
        {/if}
      </article>
    {/each}
  </section>

  <details class="preflight-tools" open>
    <summary>CAMERA PRE-FLIGHT · FILTERS &amp; IMAGE ADJUSTMENTS</summary>
    <div class="preflight-head"><label>Adjust camera<select bind:value={lookSourceId} disabled={!allSources().length}>{#each allSources() as source (source.id)}<option value={source.id}>{source.name}</option>{/each}</select></label><label>Look preset<select value={cameraLook(lookSourceId).preset} onchange={(event) => applyLookPreset(lookSourceId, event.currentTarget.value)} disabled={!lookSourceId}><option value="custom">Custom</option><option value="natural">Natural</option><option value="warm">Warm</option><option value="cool">Cool</option><option value="cinematic">Cinematic</option><option value="vivid">Vivid</option><option value="vintage">Vintage</option><option value="mono">Black &amp; white</option></select></label><button type="button" class="reset-look" onclick={() => applyLookPreset(lookSourceId, 'natural')} disabled={!lookSourceId}>Reset look</button></div>
    {#if lookSourceId}
      <div class="look-sliders">
        <label>Brightness <output>{Math.round(cameraLook(lookSourceId).brightness * 100)}%</output><input type="range" min="0.6" max="1.5" step="0.01" value={cameraLook(lookSourceId).brightness} oninput={(event) => updateCameraLook(lookSourceId, { brightness: Number(event.currentTarget.value) })}/></label>
        <label>Contrast <output>{Math.round(cameraLook(lookSourceId).contrast * 100)}%</output><input type="range" min="0.6" max="1.6" step="0.01" value={cameraLook(lookSourceId).contrast} oninput={(event) => updateCameraLook(lookSourceId, { contrast: Number(event.currentTarget.value) })}/></label>
        <label>Saturation <output>{Math.round(cameraLook(lookSourceId).saturation * 100)}%</output><input type="range" min="0" max="1.8" step="0.01" value={cameraLook(lookSourceId).saturation} oninput={(event) => updateCameraLook(lookSourceId, { saturation: Number(event.currentTarget.value) })}/></label>
        <label>Warmth <output>{Math.round(cameraLook(lookSourceId).warmth * 100)}%</output><input type="range" min="0" max="0.6" step="0.01" value={cameraLook(lookSourceId).warmth} oninput={(event) => updateCameraLook(lookSourceId, { warmth: Number(event.currentTarget.value) })}/></label>
        <label>Black &amp; white <output>{Math.round(cameraLook(lookSourceId).grayscale * 100)}%</output><input type="range" min="0" max="1" step="0.01" value={cameraLook(lookSourceId).grayscale} oninput={(event) => updateCameraLook(lookSourceId, { grayscale: Number(event.currentTarget.value) })}/></label>
      </div>
      {@const selectedSource = allSources().find((source) => source.id === lookSourceId)}
      {#if selectedSource?.id.startsWith('cam-')}
        <CameraHardwareControls track={selectedSource.stream.getVideoTracks()[0] ?? null} />
      {:else if selectedSource?.id.startsWith('guest-')}
        <p class="preflight-empty">Adjust the phone’s hardware settings on the phone. Direct camera tether controls appear for cameras connected to this computer.</p>
      {/if}
    {:else}<p class="preflight-empty">Connect a camera to unlock its live image controls. Each camera keeps its own look.</p>{/if}
    <small>Adjustments preview live and are baked into the program recording and each camera’s separate recording. Audio stays on its original camera track.</small>
    <CameraCompanionPanel />
  </details>

  <div class="multicam-actions"><span>{availableCameraSources().length} CONNECTED CAMERAS</span><span>{productionRooms.filter((room) => !!roomSource(room.slot)).length} / 4 PHONE BAYS LIVE</span>{#if recording}<button class="stop" onclick={stopRecording}>■ Stop recording</button>{:else}<button class="record" onclick={startRecording} disabled={!availableCameraSources().length || recordingStarting}>{recordingStarting ? 'Preparing cameras…' : '● Record all connected cameras'}</button>{/if}</div>

  <details class="program-tools">
    <summary>Program output, local cameras and advanced controls</summary>
    <div class="program"><canvas bind:this={canvas} width="1920" height="1080"></canvas><div class="program-label">PROGRAM · {layout.toUpperCase()}</div></div>
    <div class="source-grid">
      {#each allSources() as source (source.id)}
        <div class="source-card">
          <button class:active={selected===source.id} class="source" onclick={()=>selected=source.id}><span>{source.name}</span><small>{source.video.videoWidth||'—'} × {source.video.videoHeight||'—'}</small><b>{selected===source.id?'PROGRAM':'PREVIEW'}</b></button>
          <button class="source-audio" class:muted={!source.audioEnabled} aria-label={`${source.audioEnabled ? 'Mute' : 'Unmute'} ${source.name} audio`} aria-pressed={source.audioEnabled} onclick={()=>toggleSourceAudio(source.id)}>{source.audioEnabled ? 'AUDIO ON' : 'MUTED'}</button>
          {#if !recording}<button class="remove-source" aria-label={`Remove ${source.name}`} onclick={()=>removeSource(source.id)}>×</button>{/if}
        </div>
      {/each}
      {#if allSources().length===0}<div class="empty">No live sources connected</div>{/if}
    </div>
    <div class="controls">
      <label>Add local camera<select aria-label="Add local camera" value="" disabled={recording || recordingStarting} onchange={(e) => addCamera(e.currentTarget.value)}><option value="">Choose webcam…</option>{#each cameras as camera}<option value={camera.deviceId} disabled={slots.some((s) => s.deviceId === camera.deviceId)}>{camera.label || 'Camera'}</option>{/each}</select></label>
      <button onclick={addScreen} disabled={!!screen || recording}>＋ Share screen</button>
      <label>Program layout<select bind:value={layout}><option value="single">Single camera</option><option value="split">Side by side</option><option value="pip">Picture in picture</option><option value="quad">2 × 2 multiview</option></select></label>
    </div>
    <div class="graphics"><label>Lower-third title<input bind:value={title} maxlength="80" placeholder="Show title / speaker name"/></label><label>Subtitle<input bind:value={subtitle} maxlength="120" placeholder="Guest, role or topic"/></label></div>
  </details>
  <footer><span>{status}</span><b>{clock(seconds)}</b>{#if recording}<button class="stop" onclick={stopRecording}>■ Stop & add program to timeline</button>{:else}<button class="record" onclick={startRecording} disabled={!availableCameraSources().length || recordingStarting}>{recordingStarting ? 'Preparing cameras…' : '● Record all cameras + program'}</button>{/if}</footer>
  <section class="broadcast" aria-label="Live broadcast output">
    <div class="broadcast-heading"><strong>LIVE BROADCAST · WHIP / WEBRTC</strong><span>{broadcastStatus}</span></div>
    <div class="broadcast-presets"><button type="button" class="preset" onclick={selectMediaMTXDestination} disabled={broadcasting}>Use MediaMTX · OVH</button><small>Pre-fills the SafeNestT streaming host and the studio-live stream path.</small></div>
    <label>WHIP ingest endpoint<input bind:value={whipEndpoint} type="url" placeholder="https://stream.example.com/stream/whip" autocomplete="off" spellcheck="false" disabled={broadcasting}/></label>
    <label>Publisher bearer token <small>SafeNestT uses your signed-in account automatically. Enter a provider token only for a custom WHIP server.</small><input bind:value={whipToken} type="password" placeholder="Optional provider token" autocomplete="new-password" disabled={broadcasting}/></label>
    {#if broadcasting}<button class="end-broadcast" onclick={()=>stopBroadcast()}>■ End broadcast</button>{:else}<button class="go-live" onclick={startBroadcast} disabled={!connected||!whipEndpoint.trim()}>● Go live</button>{/if}
    {#if broadcasting}<div class="stream-stats"><span>VIDEO OUT <b>{bitrateKbps} kb/s</b></span><span>ENCODE <b>{streamFps} fps</b></span><span>ROUND TRIP <b>{latencyMs} ms</b></span></div>{/if}
    <small>Publishes the filtered program mix to your private account stream. Individual camera recordings stay local. Other providers can use their own bearer tokens.</small>
    <div class="broadcast-divider"></div>
    <div class="broadcast-heading"><strong>REMOTE VIEWER · WHEP</strong><span>{viewerStatus}</span></div>
    <label>WHEP playback endpoint<input bind:value={whepEndpoint} type="url" placeholder="https://stream.example.com/stream/whep" autocomplete="off" spellcheck="false" disabled={!!viewerPeer}/></label>
    <label>Viewer bearer token <small>SafeNestT uses your signed-in account automatically. Enter a provider token only for a custom WHEP server.</small><input bind:value={whepToken} type="password" placeholder="Optional provider token" autocomplete="new-password" disabled={!!viewerPeer}/></label>
    <video class="remote-viewer" bind:this={viewerVideo} autoplay playsinline controls></video>
    {#if viewerPeer}<button class="end-broadcast" onclick={()=>stopWhepViewer()}>■ Disconnect viewer</button>{:else}<button class="go-live" onclick={startWhepViewer} disabled={!whepEndpoint.trim()}>▶ Watch live stream</button>{/if}
    <small>Viewer connects directly to the MediaMTX WHEP endpoint. SafeNestT authorizes your signed-in account; CORS permits browser access but does not grant stream access.</small>
  </section>
</section>

<style>
.multicam-header{align-items:flex-start}.multicam-header>div{display:grid;gap:5px}.multicam-header strong{font-size:15px;letter-spacing:.08em}.multicam-header small{font-size:10px;color:var(--text-muted)}

.preflight-tools{display:grid;gap:10px;padding:11px;border:1px solid var(--border);border-radius:8px;background:var(--bg-elevated)}.preflight-tools>summary{cursor:pointer;font:700 10px var(--font-editor);letter-spacing:.08em;color:var(--text-primary)}.preflight-head{display:flex;align-items:end;gap:9px;flex-wrap:wrap}.preflight-head label{display:grid;gap:4px;min-width:150px;flex:1;font-size:9px;color:var(--text-muted)}.preflight-head select{width:100%;background:var(--bg-surface);border:1px solid var(--border);border-radius:4px;padding:7px;color:var(--text-primary);font-size:10px}.reset-look{border:1px solid var(--border);border-radius:4px;padding:7px 10px;background:var(--bg-surface);color:var(--text-primary);font-size:9px}.look-sliders{display:grid;grid-template-columns:repeat(5,minmax(100px,1fr));gap:10px}.look-sliders label{display:grid;grid-template-columns:1fr auto;gap:5px;font-size:9px;color:var(--text-secondary)}.look-sliders output{font:9px var(--font-editor);color:var(--accent)}.look-sliders input{grid-column:1/-1;width:100%;accent-color:var(--accent)}.preflight-tools>small,.preflight-empty{font-size:9px;color:var(--text-muted);line-height:1.5}.preflight-empty{margin:0}@media(max-width:760px){.look-sliders{grid-template-columns:repeat(2,minmax(0,1fr))}}
.four-camera-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.camera-bay{display:grid;gap:9px;min-width:0;padding:11px;border:1px solid var(--border);border-radius:10px;background:var(--bg-elevated)}.camera-bay-heading{display:flex;align-items:center;justify-content:space-between;gap:8px}.camera-bay-heading>div{display:flex;align-items:center;gap:8px}.camera-number{display:grid;place-items:center;width:27px;height:27px;border-radius:7px;background:color-mix(in srgb,var(--accent) 16%,var(--bg-surface));color:var(--accent);font:700 11px var(--font-editor)}.camera-bay-heading strong{font-size:11px;letter-spacing:.08em}.bay-status{display:inline-flex;align-items:center;gap:6px;font:9px var(--font-editor);color:var(--text-muted)}.bay-status i{width:7px;height:7px;border-radius:50%;background:#a1a1aa}.bay-status.bay-live{color:#16a34a}.bay-status.bay-live i{background:#22c55e;box-shadow:0 0 8px #22c55e88}.camera-bay-body{display:grid;grid-template-columns:minmax(0,1fr) 118px;gap:10px;align-items:center}.camera-live-view{position:relative;min-width:0;aspect-ratio:16/9;overflow:hidden;border-radius:7px;background:#070b12}.camera-live-view video{display:block;width:100%;height:100%;object-fit:cover}.camera-empty{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:10px;text-align:center;color:#94a3b8;background:radial-gradient(ellipse at center,#172235,#070b12 72%)}.camera-empty>span{font-size:24px;color:#64748b}.camera-empty strong{font:700 10px var(--font-editor);letter-spacing:.08em;color:#e2e8f0}.camera-empty small{font-size:9px;line-height:1.35}.live-corner{position:absolute;left:7px;top:7px;padding:4px 6px;border-radius:4px;background:#111c;color:#fff;font:9px var(--font-editor)}.camera-pairing{display:flex;flex-direction:column;align-items:center;gap:6px;min-width:0;text-align:center}.pairing-label{font:700 8px var(--font-editor);letter-spacing:.1em;color:var(--text-muted)}.camera-qr{display:block;width:106px;height:106px;object-fit:contain;padding:5px;border-radius:7px;background:#fff}.camera-qr-wait{display:grid;place-items:center;color:#64748b;font-size:9px}.camera-room-code{max-width:100%;overflow-wrap:anywhere;font:700 10px var(--font-editor);letter-spacing:.08em}.camera-pair-status{display:-webkit-box;min-height:25px;overflow:hidden;-webkit-box-orient:vertical;-webkit-line-clamp:2;line-clamp:2;font-size:8px;line-height:1.3;color:var(--text-muted)}.camera-send,.camera-copy{width:100%;min-height:30px;padding:5px;border:1px solid var(--border);border-radius:5px;font-size:9px}.camera-send{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:700}.camera-copy{background:var(--bg-surface);color:var(--text-primary)}.camera-send:disabled,.camera-copy:disabled{opacity:.45;cursor:not-allowed}.camera-bay-footer{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding-top:7px;border-top:1px solid var(--border);font-size:9px;color:var(--text-muted)}.camera-bay-footer button{border:0;background:transparent;color:#ef8585;font-size:9px}.multicam-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 2px;border-top:1px solid var(--border);font:9px var(--font-editor);color:var(--text-muted)}.multicam-actions>span:first-child{font-weight:700;color:var(--text-primary)}.multicam-actions button{margin-left:auto}.program-tools{padding:9px;border:1px solid var(--border);border-radius:7px;background:var(--bg-elevated)}.program-tools summary{cursor:pointer;font-size:10px;font-weight:650;color:var(--text-secondary)}.program-tools[open]{display:grid;gap:10px;padding-top:12px}.program-tools .program{max-height:220px}.program-tools .source-grid{margin-top:2px}
@media(max-width:760px){.four-camera-grid{grid-template-columns:1fr}.camera-bay-body{grid-template-columns:minmax(0,1fr) 118px}}
@media(max-width:430px){.camera-bay-body{grid-template-columns:minmax(0,1fr) 100px;gap:7px}.camera-qr{width:88px;height:88px}.camera-empty small{font-size:8px}}
.camera-bay-body{grid-template-columns:minmax(0,1fr);align-items:start}.camera-live-view{min-height:clamp(220px,28vh,360px)}.camera-pairing{display:grid;grid-template-columns:76px minmax(0,1fr) auto auto;grid-template-rows:auto auto 30px;align-items:center;text-align:left}.pairing-label{grid-column:2/-1;grid-row:1}.camera-qr{grid-column:1;grid-row:1/4;width:72px;height:72px}.camera-room-code{grid-column:2;grid-row:2}.camera-pair-status{grid-column:2;grid-row:3;min-height:0}.camera-send{grid-column:3;grid-row:3;width:auto}.camera-copy{grid-column:4;grid-row:3;width:auto}
@media(max-width:430px){.camera-live-view{min-height:220px}.camera-pairing{grid-template-columns:60px minmax(0,1fr) minmax(0,1fr);grid-template-rows:auto auto auto auto}.camera-qr{grid-column:1;grid-row:1/5;width:56px;height:56px}.pairing-label{grid-column:2/-1;grid-row:1}.camera-room-code{grid-column:2/-1;grid-row:2}.camera-pair-status{grid-column:2/-1;grid-row:3}.camera-send{grid-column:2;grid-row:4}.camera-copy{grid-column:3;grid-row:4}}
.broadcast{display:grid;gap:7px;padding:10px;border:1px solid var(--border);border-radius:5px;background:var(--bg-elevated)}.broadcast-presets{display:flex;align-items:center;gap:9px;flex-wrap:wrap}.broadcast .preset{background:var(--bg-surface);border:1px solid var(--border);color:var(--text-primary)}.broadcast-divider{height:1px;background:var(--border);margin:5px 0}.remote-viewer{width:100%;max-height:360px;aspect-ratio:16/9;object-fit:contain;background:#05070b;border-radius:5px}.broadcast-heading{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap}.broadcast-heading strong{font-size:10px}.broadcast-heading span,.broadcast small,.broadcast>small{font-size:9px;color:var(--text-muted)}.broadcast label{display:grid;gap:4px;font-size:9px;color:var(--text-muted)}.broadcast input{width:100%;box-sizing:border-box;background:var(--bg-surface);border:1px solid var(--border);color:var(--text-primary);border-radius:4px;padding:7px;font-size:10px}.stream-stats{display:flex;gap:14px;flex-wrap:wrap;font:9px var(--font-editor);color:var(--text-muted)}.stream-stats b{color:var(--text-primary);margin-left:3px}.broadcast button{justify-self:start;border:0;border-radius:4px;padding:8px 12px;color:white;font-size:10px}.broadcast .go-live{background:#b8323b}.broadcast .end-broadcast{background:#7f1d1d}.multi-studio{padding:12px;border-bottom:1px solid var(--border);background:var(--bg-surface);display:grid;gap:10px;color:var(--text-primary)}header,footer,.controls,.graphics,.source-grid{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}header strong{display:block;font-size:12px}header small{display:block;color:var(--text-muted);font-size:10px;margin-top:3px}header>span{font:10px var(--font-editor);color:var(--text-muted)}header>span.recording{color:#ef4444}.program{position:relative;width:100%;aspect-ratio:16/9;max-height:260px;background:#080b11;border-radius:5px;overflow:hidden}.program canvas{width:100%;height:100%;display:block;object-fit:contain}.program-label{position:absolute;left:8px;top:8px;background:#111c;color:#fff;padding:4px 6px;border-radius:3px;font:9px var(--font-editor)}.source-card{position:relative;min-width:100px;flex:1;display:flex}.source{width:100%;min-width:0;background:var(--bg-elevated);border:1px solid var(--border);border-radius:4px;padding:8px;color:var(--text-secondary);text-align:left;display:grid;gap:4px}.source.active{border-color:var(--accent);color:var(--text-primary)}.source span{font-size:10px;font-weight:600}.source small,.source b{font:9px var(--font-editor);color:var(--text-muted)}.source b{color:var(--accent)}.source-audio{position:absolute;left:5px;bottom:4px;border:0;border-radius:3px;background:#172033;color:#a7f3d0;font:8px var(--font-editor);padding:3px 5px}.source-audio.muted{color:#fca5a5;background:#351b23}.remove-source{position:absolute;right:5px;top:4px;border:0;background:transparent;color:var(--text-muted);font-size:15px;padding:0 4px}.empty{font-size:10px;color:var(--text-muted);padding:10px}.controls label,.graphics label{display:grid;gap:4px;font-size:9px;color:var(--text-muted)}.controls select,.graphics input{background:var(--bg-elevated);border:1px solid var(--border);color:var(--text-primary);border-radius:4px;padding:6px;font-size:10px;min-width:110px}.graphics{justify-content:flex-start}.graphics label{flex:1}.graphics input{width:100%;box-sizing:border-box}.controls button,footer button{border:1px solid var(--border);border-radius:4px;padding:7px 10px;font-size:10px;background:var(--bg-elevated);color:var(--text-primary)}footer{justify-content:flex-start}footer span{font-size:9px;color:var(--text-muted);flex:1;min-width:160px}footer b{font:11px var(--font-editor)}footer .record{background:#b8323b;color:white;border:0}footer .stop{background:#8f242b;color:white;border:0}button:disabled{opacity:.45;cursor:not-allowed}
.multi-studio{padding:16px;gap:14px;background:#141518;border-color:#292b30}.multicam-header strong{font-size:13px;letter-spacing:.09em}.multicam-header small{color:#9699a2}.four-camera-grid{gap:14px}.camera-bay{padding:14px;border-color:#303238;border-radius:11px;background:#1b1d21;box-shadow:0 8px 24px #0002}.camera-live-view{border:1px solid #292b30;box-shadow:inset 0 1px #ffffff08}.camera-number{background:#292b32;color:#aab5ff}.camera-pairing{padding:8px;border:1px solid #2c2e34;border-radius:8px;background:#151619}.pairing-label{color:#a2a5ad}.camera-room-code{color:#f1f2f5}.camera-pair-status{color:#9699a2}.camera-send{background:#6f7edc;border-color:#6f7edc}.camera-copy{border-color:#363840;background:#202126}.camera-send:not(:disabled):hover{background:#8190ec}.camera-copy:not(:disabled):hover{border-color:#6977c9;color:#f1f2f5}.preflight-tools,.program-tools{border-color:#303238;border-radius:10px;background:#1b1d21}.preflight-tools>summary,.program-tools summary{font-size:11px;color:#f1f2f5}.preflight-head label,.look-sliders label{color:#b8bbc4}.preflight-head select{border-color:#35373e;background:#151619;color:#f1f2f5}.reset-look{border-color:#35373e;background:#22242a;color:#dfe1e7}.camera-bay-footer{color:#a0a3ab}.multicam-actions{color:#a0a3ab;border-color:#303238}
</style>
