<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import QRCode from 'qrcode';
  import { resolve } from '$app/paths';
  import { get } from 'svelte/store';
  import { getStudioAuth } from './studioAuth';
  import { recordingFile } from '#lib/media/recording.ts';
  import { buildCameraConstraints, cameraInputErrorMessage } from '#lib/media/camera-input.ts';
  import { resolveWhipSessionUrl } from '#lib/media/whip-session.ts';
  import { importFiles } from '#lib/media/import.ts';
  import { createClipFromMedia } from '#lib/project/defaults.ts';
  import { addTrack, canPlace, placeClips } from '#lib/project/ops.ts';
  import { activeSequence, editSequence } from '#lib/project/store.ts';
  import { addToast, playhead, selection } from '#lib/stores/app.ts';
  import type { Sequence, Track, TrackKind } from '#lib/project/types.ts';

  type Source = { id: string; name: string; deviceId: string; stream: MediaStream; video: HTMLVideoElement; audioEnabled: boolean };
  let cameras = $state<MediaDeviceInfo[]>([]);
  let slots = $state.raw<Source[]>([]);
  let selected = $state('');
  let layout = $state<'single'|'split'|'pip'|'quad'>('single');
  let title = $state('');
  let subtitle = $state('');
  let screen = $state<Source | null>(null);
  let canvas: HTMLCanvasElement;
  let connected = $state(false);
  let recording = $state(false);
  let recordingStarting = false;
  let recordingSession = 0;
  type RecordingAnchor = { sequenceId: string; start: number; fps: number; capturedAt: number };
  let recordingAnchor: RecordingAnchor | null = null;
  let seconds = $state(0);
  let status = $state('Connect up to four cameras, then choose a program view.');
  let frame = 0;
  let recorder: MediaRecorder | null = null;
  let recordingOutput: MediaStream | null = null;
  let chunks: Blob[] = [];
  let timer: ReturnType<typeof setInterval> | null = null;
  let startedAt = 0;
  type AudioMix = { context: AudioContext; stream: MediaStream; nodes: MediaStreamAudioSourceNode[]; gains: Map<string, GainNode> };
  let recordingAudioMix: AudioMix | null = null;
  let broadcastAudioMix: AudioMix | null = null;
  type GuestStem = { recorder: MediaRecorder; chunks: Blob[]; output: MediaStream; mix: AudioMix; name: string };
  let guestStems = new Map<string, GuestStem>();
  let disposed = false;
  let whipEndpoint = $state('');
  let whipToken = $state('');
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
    for (const room of productionRooms) closeRoom(room.slot, false, false, false);
    if (recorder && recorder.state !== 'inactive') { recorder.onstop = null; recorder.stop(); }
    recordingOutput?.getTracks().forEach((track) => track.stop()); recordingOutput = null;
    for (const stem of guestStems.values()) {
      stem.recorder.onstop = null;
      if (stem.recorder.state !== 'inactive') { try { stem.recorder.stop(); } catch {} }
      stem.output.getTracks().forEach((track) => track.stop()); releaseAudio(stem.mix);
    }
    guestStems.clear();
    teardown(); navigator.mediaDevices?.removeEventListener?.('devicechange', refresh);
  });

  async function addCamera(deviceId: string) {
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
        release(active);
        slots = slots.filter((item) => item.id !== source.id);
        if (selected === source.id) selected = allSources()[0]?.id ?? '';
        connected = allSources().length > 0;
        status = `${source.name} disconnected. Reconnect it from Add camera.`;
        if (connected) startPreview();
        else { cancelAnimationFrame(frame); if (recording) stopRecording(); }
        void refresh();
      });
      slots = [...slots, source]; if (!selected) selected = source.id;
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
  function startPreview() {
    if (!canvas) return;
    cancelAnimationFrame(frame);
    const draw = () => { renderFrame(); frame = requestAnimationFrame(draw); };
    draw();
  }
  function waitForRemoteVideoFrame(video: HTMLVideoElement): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        video.removeEventListener('loadeddata', onReady);
        if (error) reject(error);
        else if (video.videoWidth > 0 && video.videoHeight > 0) resolve();
        else reject(new Error('The phone connected, but no usable video frame arrived.'));
      };
      const onReady = () => finish();
      const timeout = window.setTimeout(() => {
        finish(new Error('The phone connected, but no video frames arrived. Check the phone camera and reconnect.'));
      }, 6000);
      const requestFrame = (video as unknown as {
        requestVideoFrameCallback?: (callback: () => void) => number;
      }).requestVideoFrameCallback;
      if (typeof requestFrame === 'function') {
        requestFrame.call(video, () => finish());
      } else {
        video.addEventListener('loadeddata', onReady);
        if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) onReady();
      }
    });
  }

  function drawFit(ctx: CanvasRenderingContext2D, video: HTMLVideoElement, x: number, y: number, w: number, h: number) {
    if (video.readyState < 2 || !video.videoWidth) return;
    const scale = Math.max(w / video.videoWidth, h / video.videoHeight); const sw = w / scale, sh = h / scale;
    ctx.drawImage(video, (video.videoWidth-sw)/2, (video.videoHeight-sh)/2, sw, sh, x, y, w, h);
  }
  function renderFrame() {
    if (!canvas) return; const ctx = canvas.getContext('2d'); if (!ctx) return;
    const w = canvas.width, h = canvas.height; ctx.fillStyle = '#080b11'; ctx.fillRect(0,0,w,h);
    const sources = allSources(); const primary = sources.find((s) => s.id === selected) ?? sources[0];
    if (layout === 'split' && sources.length > 1) {
      const secondary = sources.find((s) => s.id !== primary?.id);
      if (primary) drawFit(ctx, primary.video, 0,0,w/2,h);
      if (secondary) drawFit(ctx,secondary.video,w/2,0,w/2,h);
      ctx.strokeStyle='#fff';ctx.lineWidth=4;ctx.beginPath();ctx.moveTo(w/2,0);ctx.lineTo(w/2,h);ctx.stroke();
    } else if (layout === 'quad') {
      sources.slice(0, 4).forEach((s, i) => { const x = i % 2 * w / 2, y = Math.floor(i / 2) * h / 2; drawFit(ctx, s.video, x, y, w / 2, h / 2); ctx.strokeStyle = '#111827'; ctx.lineWidth = 3; ctx.strokeRect(x, y, w / 2, h / 2); });
    } else {
      if (primary) drawFit(ctx, primary.video, 0,0,w,h);
      if (layout === 'pip' && sources.length > 1) { const secondary = sources.find((s) => s.id !== primary?.id); if (secondary) { const pw=w*.32,ph=h*.32;ctx.save();ctx.shadowColor='#000';ctx.shadowBlur=24;drawFit(ctx,secondary.video,w-pw-34,34,pw,ph);ctx.strokeStyle='#fff';ctx.lineWidth=5;ctx.strokeRect(w-pw-34,34,pw,ph);ctx.restore(); } }
    }
    if (title || subtitle) { const boxH=subtitle?112:76;ctx.fillStyle='rgba(5,9,18,.78)';ctx.fillRect(0,h-boxH,w,boxH);ctx.fillStyle='#fff';ctx.font='600 40px Inter, sans-serif';ctx.fillText(title,48,h-boxH+48,w-96);if(subtitle){ctx.fillStyle='#cbd5e1';ctx.font='26px Inter, sans-serif';ctx.fillText(subtitle,48,h-22,w-96);} }
  }
  async function captureSourceAudio(source: Source): Promise<AudioMix | null> {
    if (!source.audioEnabled || !source.stream.getAudioTracks().length) return null;
    const context = new AudioContext(); const destination = context.createMediaStreamDestination();
    const node = context.createMediaStreamSource(new MediaStream(source.stream.getAudioTracks())); const gain = context.createGain();
    gain.gain.value = 1; node.connect(gain); gain.connect(destination); await context.resume();
    return { context, stream: destination.stream, nodes: [node], gains: new Map([[source.id, gain]]) };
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
  async function importGuestStem(file: File, anchor: RecordingAnchor) {
    const imported = await importFiles([file]);
    const media = imported.find((m) => m.kind === 'audio' && m.status === 'ready');

    if (!media) throw new Error(`Guest audio stem ${file.name} could not be decoded.`);
    const seq = get(activeSequence); if (!seq || seq.id !== anchor.sequenceId) throw new Error('The active sequence changed before the recording could be imported.');
    const start = anchor.start; const pair = createClipFromMedia(media, start, { fps: anchor.fps }); if (!pair.audio) throw new Error('No audio stream found in guest stem.');
    let audioTrackId: string | null = null;

    editSequence('record guest audio stem', (draft) => {
      const track = freeTrack(draft, 'audio', start, (pair.audio!).duration);

      if (!track) return;

      const placed = placeClips(draft, [{ trackId: track.id, clip: pair.audio! }], 'overwrite');

      if (placed.includes((pair.audio!).id)) audioTrackId = track.id;
    });

    if (!audioTrackId) throw new Error(`No unlocked audio track available for ${file.name}.`);
    selection.set([pair.audio.id]);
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
    addToast('Multicamera program recording added to timeline.', 'success');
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
    const remoteStream = new MediaStream();
    let videoStartup = false;
    let videoAttempts = 0;
    const attachRemoteVideo = (track: MediaStreamTrack) => {
      const sourceId = `guest-${slot}-${guestId}`;
      if (slots.some((source) => source.id === sourceId) || videoStartup || disposed || roomFor(slot).peers.get(guestId) !== pc) return;
      videoStartup = true;
      videoAttempts += 1;
      roomFor(slot).sourcePending.add(guestId);
      const video = document.createElement('video');
      video.srcObject = remoteStream;
      video.muted = true;
      video.playsInline = true;
      void video.play().then(() => waitForRemoteVideoFrame(video)).then(() => {
        if (disposed || roomFor(slot).peers.get(guestId) !== pc) return;
        const name = roomFor(slot).guests.find((g) => g.id === guestId)?.name ?? `Room ${slot} · Participant`;
        const source: Source = { id: sourceId, name, deviceId: '', stream: remoteStream, video, audioEnabled: true };
        slots = [...slots, source];
        if (!selected) selected = source.id;
        connected = true;
        roomFor(slot).sourcePending.delete(guestId);
        patchRoom(slot, { sourcePending: roomFor(slot).sourcePending });
        startPreview();
        updateGuest(slot, guestId, { status: 'Live · video frames received' });
        if (recording) void startGuestStem(source, recordingSession);
      }).catch((error: unknown) => {
        roomFor(slot).sourcePending.delete(guestId);
        patchRoom(slot, { sourcePending: roomFor(slot).sourcePending });
        if (!disposed && roomFor(slot).peers.get(guestId) === pc) {
          updateGuest(slot, guestId, { status: error instanceof Error ? error.message : 'Connected, but no video frames are arriving' });
          if (track.readyState === 'live' && !track.muted && videoAttempts < 3) {
            window.setTimeout(() => attachRemoteVideo(track), 750);
          }
        }
      }).finally(() => { videoStartup = false; });
    };
    pc.ontrack = (event) => {
      if (!remoteStream.getTracks().includes(event.track)) remoteStream.addTrack(event.track);
      if (event.track.kind !== 'video') {
        updateGuest(slot, guestId, { status: 'Audio received · waiting for video' });
        return;
      }
      event.track.addEventListener('unmute', () => attachRemoteVideo(event.track), { once: true });
      attachRemoteVideo(event.track);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        const hasVideoSource = slots.some((source) => source.id === `guest-${slot}-${guestId}`);
        if (!hasVideoSource) updateGuest(slot, guestId, { status: 'Transport connected · waiting for video frames' });
      } else if (['failed', 'disconnected', 'closed'].includes(pc.connectionState)) {
        updateGuest(slot, guestId, { status: pc.connectionState });
      }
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
    if (source) { release(source); slots = slots.filter((item) => item.id !== sourceId); }
    patchRoom(slot, { peers: room.peers, pendingCandidates: room.pendingCandidates, sourcePending: room.sourcePending, guests: room.guests.filter((guest) => guest.id !== id) });
    if (selected === sourceId) selected = slots[0]?.id ?? '';
    connected = allSources().length > 0;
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

  async function startBroadcast() {
    if (broadcasting || !allSources().length) return;
    const endpoint = whipEndpoint.trim();

    if (!(/^https:\/\//i).test(endpoint)) {
      broadcastStatus = 'Enter a secure HTTPS WHIP endpoint.';

      return;
    }

    try {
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

  function finishGuestStems(): Promise<void>[] {
    const anchor = recordingAnchor;
    const jobs: Promise<void>[] = [];
    for (const [id, stem] of guestStems) {
      const job = new Promise<void>((resolve) => {
        const finish = () => {
          const blob = new Blob(stem.chunks, { type: stem.recorder.mimeType || 'audio/webm' });

          stem.output.getTracks().forEach((track) => track.stop());
          releaseAudio(stem.mix);
          guestStems.delete(id);

          if (!blob.size || disposed) {
            resolve();

            return;
          }

          const file = recordingFile(blob, blob.type, new Date(), `guest-${id}-audio`);

          void (anchor ? importGuestStem(file, anchor) : Promise.resolve()).then(resolve).catch((error) => {
            status = error instanceof Error
              ? error.message
              : `Could not import ${stem.name} audio.`;

            resolve();
          });
        };

        stem.recorder.addEventListener('stop', finish, { once: true });

        if (stem.recorder.state !== 'inactive') stem.recorder.stop(); else finish();
      });

      jobs.push(job);
    }

    return jobs;
  }
  async function startGuestStem(source: Source, session: number) {
    if (!source.id.startsWith('guest-') || !source.audioEnabled || !recordingAnchor || guestStems.has(source.id) || !recording) return;
    try {
      const mix = await captureSourceAudio(source);
      if (!mix) return;
      if (!recording || session !== recordingSession || disposed) { releaseAudio(mix); return; }
      const stemOutput = new MediaStream(mix.stream.getAudioTracks());
      const stemMime = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm'].find((type) => MediaRecorder.isTypeSupported(type)) ?? '';
      const stemRecorder = new MediaRecorder(stemOutput, stemMime ? { mimeType: stemMime } : undefined);
      const stem: GuestStem = { recorder: stemRecorder, chunks: [], output: stemOutput, mix, name: source.name };
      stemRecorder.ondataavailable = (event) => { if (event.data.size) stem.chunks.push(event.data); };
      guestStems.set(source.id, stem);
      stemRecorder.start(1000);
    } catch (error) {
      status = `Program recording continues; isolated audio for ${source.name} could not start${error instanceof Error ? `: ${error.message}` : '.'}`;
    }
  }
  function stopRecording() { if (recorder && recorder.state !== 'inactive') recorder.stop(); }
  async function startRecording() {
    if (!allSources().length || recording || recordingStarting) return;
    const sequence = get(activeSequence);
    if (!sequence) { status = 'Open a sequence before recording.'; return; }
    recordingStarting = true;
    const session = ++recordingSession;
    recordingAnchor = { sequenceId: sequence.id, start: get(playhead), fps: sequence.fps, capturedAt: Date.now() };
    try {
      const videoStream = canvas.captureStream(30);

      recordingAudioMix = await captureAudio();

      const audioTracks = recordingAudioMix?.stream.getAudioTracks() ?? [];
      const output = new MediaStream([...videoStream.getVideoTracks(), ...audioTracks]);
      recordingOutput = output;

      const types = [
        'video/webm;codecs=vp9,opus',
        'video/webm;codecs=vp8,opus',
        'video/webm'
      ];

      const mime = types.find((t) => MediaRecorder.isTypeSupported(t)) ?? '';

      recorder = new MediaRecorder(output, mime ? { mimeType: mime } : undefined);
      chunks = [];

      recorder.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };

      recorder.onerror = () => {
        recording = false;
        status = 'The browser reported a program recording error.';
        stopRecording();
      };

      recorder.onstop = () => {
        if (timer) clearInterval(timer);

        timer = null;
        recording = false;
        seconds = Math.floor((Date.now() - startedAt) / 1000);

        const blob = new Blob(chunks, { type: recorder?.mimeType || mime || 'video/webm' });

        chunks = [];
        output.getTracks().forEach((t) => t.stop());
        recordingOutput = null;
        releaseAudio(recordingAudioMix);
        recordingAudioMix = null;

        const stemJobs = finishGuestStems();
        const anchor = recordingAnchor;
        recordingAnchor = null;

        if (disposed) return;

        if (!blob.size) {
          status = 'No program frames were captured.';

          return;
        }

        const file = recordingFile(blob, blob.type, new Date(), 'multicam-program');

        status = 'Importing program mix and isolated guest audio stems…';

        void Promise.all([anchor ? importProgram(file, anchor) : Promise.reject(new Error('Recording timeline anchor is missing.')), ...stemJobs]).then(() => {
          if (!disposed) status = `Program mix and ${stemJobs.length} isolated guest audio stem(s) added to the timeline.`;
        }).catch((e) => {
          if (!disposed) status = e instanceof Error ? e.message : 'Could not import the program recording.';
        });
      };

      recorder.start(1000);
      startedAt = Date.now(); seconds = 0; recording = true;
      for (const source of slots.filter((item) => item.id.startsWith('guest-'))) void startGuestStem(source, session);
      status = 'Recording program mix and guest audio stems where available.';
      timer = setInterval(() => seconds = Math.floor((Date.now() - startedAt) / 1000), 250);
    } catch (e) {
      if (recorder && recorder.state !== 'inactive') recorder.stop();
      recording = false; recordingAnchor = null;
      for (const stem of guestStems.values()) { try { if (stem.recorder.state !== 'inactive') stem.recorder.stop(); } catch {} stem.output.getTracks().forEach((track) => track.stop()); releaseAudio(stem.mix); }
      guestStems.clear();
      status = e instanceof Error ? e.message : 'Could not start program recording.';
      releaseAudio(recordingAudioMix); recordingAudioMix = null;
    } finally { recordingStarting = false; }
  }
  function toggleSourceAudio(id:string) {
    const nextEnabled = !allSources().find((source) => source.id === id)?.audioEnabled;
    for (const mix of [recordingAudioMix, broadcastAudioMix]) { const gain=mix?.gains.get(id); if (gain && mix) gain.gain.setTargetAtTime(nextEnabled ? 1 : 0, mix.context.currentTime, 0.015); }
    const stemGain = guestStems.get(id)?.mix.gains.get(id);
    const stemMix = guestStems.get(id)?.mix;
    if (stemGain && stemMix) stemGain.gain.setTargetAtTime(nextEnabled ? 1 : 0, stemMix.context.currentTime, 0.015);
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
            <video bind:this={roomVideoElements[room.slot - 1]} autoplay muted playsinline></video>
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

  <div class="multicam-actions"><span>{productionRooms.filter((room) => !!roomSource(room.slot)).length} / 4 CAMERAS LIVE</span><span>Each QR pairs to its own camera bay</span>{#if recording}<button class="stop" onclick={stopRecording}>■ Stop recording</button>{:else}<button class="record" onclick={startRecording} disabled={!connected}>● Record all live cameras</button>{/if}</div>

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
      <label>Add local camera<select aria-label="Add local camera" value="" onchange={(e) => addCamera(e.currentTarget.value)}><option value="">Choose webcam…</option>{#each cameras as camera}<option value={camera.deviceId} disabled={slots.some((s) => s.deviceId === camera.deviceId)}>{camera.label || 'Camera'}</option>{/each}</select></label>
      <button onclick={addScreen} disabled={!!screen || recording}>＋ Share screen</button>
      <label>Program layout<select bind:value={layout}><option value="single">Single camera</option><option value="split">Side by side</option><option value="pip">Picture in picture</option><option value="quad">2 × 2 multiview</option></select></label>
    </div>
    <div class="graphics"><label>Lower-third title<input bind:value={title} maxlength="80" placeholder="Show title / speaker name"/></label><label>Subtitle<input bind:value={subtitle} maxlength="120" placeholder="Guest, role or topic"/></label></div>
  </details>
  <footer><span>{status}</span><b>{clock(seconds)}</b>{#if recording}<button class="stop" onclick={stopRecording}>■ Stop & add program to timeline</button>{:else}<button class="record" onclick={startRecording} disabled={!connected}>● Record program mix</button>{/if}</footer>
  <section class="broadcast" aria-label="Live broadcast output">
    <div class="broadcast-heading"><strong>LIVE BROADCAST · WHIP / WEBRTC</strong><span>{broadcastStatus}</span></div>
    <label>WHIP ingest endpoint<input bind:value={whipEndpoint} type="url" placeholder="https://stream.example.com/whip/…" autocomplete="off" spellcheck="false" disabled={broadcasting}/></label>
    <label>Bearer token <small>Optional · session only · never saved in project</small><input bind:value={whipToken} type="password" placeholder="Paste streaming access token" autocomplete="new-password" disabled={broadcasting}/></label>
    {#if broadcasting}<button class="end-broadcast" onclick={()=>stopBroadcast()}>■ End broadcast</button>{:else}<button class="go-live" onclick={startBroadcast} disabled={!connected||!whipEndpoint.trim()}>● Go live</button>{/if}
    {#if broadcasting}<div class="stream-stats"><span>VIDEO OUT <b>{bitrateKbps} kb/s</b></span><span>ENCODE <b>{streamFps} fps</b></span><span>ROUND TRIP <b>{latencyMs} ms</b></span></div>{/if}
    <small>Requires a WHIP-compatible HTTPS destination with browser CORS enabled (including exposed Location header). No stream key is stored in project files.</small>
  </section>
</section>

<style>
.multicam-header{align-items:flex-start}.multicam-header>div{display:grid;gap:5px}.multicam-header strong{font-size:15px;letter-spacing:.08em}.multicam-header small{font-size:10px;color:var(--text-muted)}
.four-camera-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.camera-bay{display:grid;gap:9px;min-width:0;padding:11px;border:1px solid var(--border);border-radius:10px;background:var(--bg-elevated)}.camera-bay-heading{display:flex;align-items:center;justify-content:space-between;gap:8px}.camera-bay-heading>div{display:flex;align-items:center;gap:8px}.camera-number{display:grid;place-items:center;width:27px;height:27px;border-radius:7px;background:color-mix(in srgb,var(--accent) 16%,var(--bg-surface));color:var(--accent);font:700 11px var(--font-editor)}.camera-bay-heading strong{font-size:11px;letter-spacing:.08em}.bay-status{display:inline-flex;align-items:center;gap:6px;font:9px var(--font-editor);color:var(--text-muted)}.bay-status i{width:7px;height:7px;border-radius:50%;background:#a1a1aa}.bay-status.bay-live{color:#16a34a}.bay-status.bay-live i{background:#22c55e;box-shadow:0 0 8px #22c55e88}.camera-bay-body{display:grid;grid-template-columns:minmax(0,1fr) 118px;gap:10px;align-items:center}.camera-live-view{position:relative;min-width:0;aspect-ratio:16/9;overflow:hidden;border-radius:7px;background:#070b12}.camera-live-view video{display:block;width:100%;height:100%;object-fit:cover}.camera-empty{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:10px;text-align:center;color:#94a3b8;background:radial-gradient(ellipse at center,#172235,#070b12 72%)}.camera-empty>span{font-size:24px;color:#64748b}.camera-empty strong{font:700 10px var(--font-editor);letter-spacing:.08em;color:#e2e8f0}.camera-empty small{font-size:9px;line-height:1.35}.live-corner{position:absolute;left:7px;top:7px;padding:4px 6px;border-radius:4px;background:#111c;color:#fff;font:9px var(--font-editor)}.camera-pairing{display:flex;flex-direction:column;align-items:center;gap:6px;min-width:0;text-align:center}.pairing-label{font:700 8px var(--font-editor);letter-spacing:.1em;color:var(--text-muted)}.camera-qr{display:block;width:106px;height:106px;object-fit:contain;padding:5px;border-radius:7px;background:#fff}.camera-qr-wait{display:grid;place-items:center;color:#64748b;font-size:9px}.camera-room-code{max-width:100%;overflow-wrap:anywhere;font:700 10px var(--font-editor);letter-spacing:.08em}.camera-pair-status{display:-webkit-box;min-height:25px;overflow:hidden;-webkit-box-orient:vertical;-webkit-line-clamp:2;font-size:8px;line-height:1.3;color:var(--text-muted)}.camera-send,.camera-copy{width:100%;min-height:30px;padding:5px;border:1px solid var(--border);border-radius:5px;font-size:9px}.camera-send{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:700}.camera-copy{background:var(--bg-surface);color:var(--text-primary)}.camera-send:disabled,.camera-copy:disabled{opacity:.45;cursor:not-allowed}.camera-bay-footer{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding-top:7px;border-top:1px solid var(--border);font-size:9px;color:var(--text-muted)}.camera-bay-footer button{border:0;background:transparent;color:#ef8585;font-size:9px}.multicam-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 2px;border-top:1px solid var(--border);font:9px var(--font-editor);color:var(--text-muted)}.multicam-actions>span:first-child{font-weight:700;color:var(--text-primary)}.multicam-actions button{margin-left:auto}.program-tools{padding:9px;border:1px solid var(--border);border-radius:7px;background:var(--bg-elevated)}.program-tools summary{cursor:pointer;font-size:10px;font-weight:650;color:var(--text-secondary)}.program-tools[open]{display:grid;gap:10px;padding-top:12px}.program-tools .program{max-height:220px}.program-tools .source-grid{margin-top:2px}
@media(max-width:760px){.four-camera-grid{grid-template-columns:1fr}.camera-bay-body{grid-template-columns:minmax(0,1fr) 118px}}
@media(max-width:430px){.camera-bay-body{grid-template-columns:minmax(0,1fr) 100px;gap:7px}.camera-qr{width:88px;height:88px}.camera-empty small{font-size:8px}}
.broadcast{display:grid;gap:7px;padding:10px;border:1px solid var(--border);border-radius:5px;background:var(--bg-elevated)}.broadcast-heading{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap}.broadcast-heading strong{font-size:10px}.broadcast-heading span,.broadcast small,.broadcast>small{font-size:9px;color:var(--text-muted)}.broadcast label{display:grid;gap:4px;font-size:9px;color:var(--text-muted)}.broadcast input{width:100%;box-sizing:border-box;background:var(--bg-surface);border:1px solid var(--border);color:var(--text-primary);border-radius:4px;padding:7px;font-size:10px}.stream-stats{display:flex;gap:14px;flex-wrap:wrap;font:9px var(--font-editor);color:var(--text-muted)}.stream-stats b{color:var(--text-primary);margin-left:3px}.broadcast button{justify-self:start;border:0;border-radius:4px;padding:8px 12px;color:white;font-size:10px}.broadcast .go-live{background:#b8323b}.broadcast .end-broadcast{background:#7f1d1d}.multi-studio{padding:12px;border-bottom:1px solid var(--border);background:var(--bg-surface);display:grid;gap:10px;color:var(--text-primary)}header,footer,.controls,.graphics,.source-grid{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}header strong{display:block;font-size:12px}header small{display:block;color:var(--text-muted);font-size:10px;margin-top:3px}header>span{font:10px var(--font-editor);color:var(--text-muted)}header>span.recording{color:#ef4444}.program{position:relative;width:100%;aspect-ratio:16/9;max-height:260px;background:#080b11;border-radius:5px;overflow:hidden}.program canvas{width:100%;height:100%;display:block;object-fit:contain}.program-label{position:absolute;left:8px;top:8px;background:#111c;color:#fff;padding:4px 6px;border-radius:3px;font:9px var(--font-editor)}.source-card{position:relative;min-width:100px;flex:1;display:flex}.source{width:100%;min-width:0;background:var(--bg-elevated);border:1px solid var(--border);border-radius:4px;padding:8px;color:var(--text-secondary);text-align:left;display:grid;gap:4px}.source.active{border-color:var(--accent);color:var(--text-primary)}.source span{font-size:10px;font-weight:600}.source small,.source b{font:9px var(--font-editor);color:var(--text-muted)}.source b{color:var(--accent)}.source-audio{position:absolute;left:5px;bottom:4px;border:0;border-radius:3px;background:#172033;color:#a7f3d0;font:8px var(--font-editor);padding:3px 5px}.source-audio.muted{color:#fca5a5;background:#351b23}.remove-source{position:absolute;right:5px;top:4px;border:0;background:transparent;color:var(--text-muted);font-size:15px;padding:0 4px}.empty{font-size:10px;color:var(--text-muted);padding:10px}.controls label,.graphics label{display:grid;gap:4px;font-size:9px;color:var(--text-muted)}.controls select,.graphics input{background:var(--bg-elevated);border:1px solid var(--border);color:var(--text-primary);border-radius:4px;padding:6px;font-size:10px;min-width:110px}.graphics{justify-content:flex-start}.graphics label{flex:1}.graphics input{width:100%;box-sizing:border-box}.controls button,footer button{border:1px solid var(--border);border-radius:4px;padding:7px 10px;font-size:10px;background:var(--bg-elevated);color:var(--text-primary)}footer{justify-content:flex-start}footer span{font-size:9px;color:var(--text-muted);flex:1;min-width:160px}footer b{font:11px var(--font-editor)}footer .record{background:#b8323b;color:white;border:0}footer .stop{background:#8f242b;color:white;border:0}button:disabled{opacity:.45;cursor:not-allowed}
</style>
