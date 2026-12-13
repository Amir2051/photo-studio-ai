<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { getStudioAuth } from './studioAuth';
  import { resolve } from '$app/paths';
  import QRCode from 'qrcode';
  import { get } from 'svelte/store';
  import { recordingFile } from '#lib/media/recording.ts';
  import { readBlob, remove as removeStoredFile, writeStream } from '#lib/media/opfs.ts';
  import { buildCameraConstraints, cameraInputErrorMessage } from '#lib/media/camera-input.ts';
  import CameraHardwareControls from './CameraHardwareControls.svelte';
  import CameraCompanionPanel from './CameraCompanionPanel.svelte';
  import { importFiles } from '#lib/media/import.ts';
  import { createClipFromMedia } from '#lib/project/defaults.ts';
  import { addTrack, canPlace, placeClips } from '#lib/project/ops.ts';
  import { activeSequence, editSequence } from '#lib/project/store.ts';
  import { addToast, playhead, selection } from '#lib/stores/app.ts';
  import type { Track, TrackKind } from '#lib/project/types.ts';

  let {
    autoStartPhone = false,
    onPhonePairingStarted = () => {}
  }: {
    autoStartPhone?: boolean;
    onPhonePairingStarted?: () => void;
  } = $props();
  let videoElement = $state<HTMLVideoElement | null>(null);
  let cameras = $state<MediaDeviceInfo[]>([]);
  let microphones = $state<MediaDeviceInfo[]>([]);
  let cameraId = $state('');
  let microphoneId = $state('');
  let includeAudio = $state(true);
  let stream = $state<MediaStream | null>(null);
  let connected = $state(false);
  let recording = $state(false);
  let elapsed = $state(0);
  let message = $state('Connect a laptop or external webcam to preview and record directly into this project.');
  let recorder: MediaRecorder | null = null;
  let chunks: Blob[] = [];
  let recordingFinalizing = $state(false);
  let recordingSink: WritableStreamDefaultWriter<FileSystemWriteChunkType> | null = null;
  let recordingSinkKey: string | null = null;
  let recordingWriteChain: Promise<void> = Promise.resolve();
  let recordingStorageError: unknown = null;
  let startedAt = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let disposed = false;
  const phoneSignalBase = (import.meta.env.VITE_GUEST_SIGNAL_URL || '').replace(/\/$/, '');
  let phoneRoomCode = $state('');
  let phoneHostToken = '';
  let phoneGuestToken = '';
  const PHONE_SESSION_STORAGE_KEY = 'minu-studio-phone-camera-session-v1';
  let phoneInviteUrl = $state('');
  let phoneQrCode = $state('');
  let phoneRoomStatus = $state('No phone connected');
  let phoneRoomBusy = $state(false);
  let phoneCameraActive = $state(false);
  let phoneIceServers: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
  let phoneRoomSocketTimer: number | null = null;
  let phoneRoomReconnectTimer: number | null = null;
  let phoneRoomReconnectAttempt = 0;
  let phoneRoomSocket: WebSocket | null = null;
  let phonePeer: RTCPeerConnection | null = null;
  let phoneGuestId = '';
  let pendingPhoneCandidates: Array<RTCIceCandidateInit | null> = [];

  async function refreshDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      cameras = all.filter((device) => device.kind === 'videoinput');
      microphones = all.filter((device) => device.kind === 'audioinput');
      if (!cameras.some((device) => device.deviceId === cameraId)) cameraId = cameras[0]?.deviceId ?? '';
      if (!microphones.some((device) => device.deviceId === microphoneId)) microphoneId = microphones[0]?.deviceId ?? '';
    } catch {
      message = 'Could not list camera devices. Try reconnecting the camera or checking browser permissions.';
    }
  }

  onMount(() => {
    void refreshDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', refreshDevices);
    void restorePhoneSession();
  });

  // The persistent editor toolbar can request a phone connection even when
  // this camera panel is already mounted. React to the prop, not only onMount.
  $effect(() => {
    if (!autoStartPhone) return;
    onPhonePairingStarted();
    void createPhoneRoom();
  });

  function releaseCamera() {
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    connected = false;
    phoneCameraActive = false;
    if (videoElement) videoElement.srcObject = null;
  }

  async function waitForPreviewFrame(video: HTMLVideoElement, activeStream: MediaStream, metadataTimeoutMs = 5000, frameTimeoutMs = 4000): Promise<void> {
    const track = activeStream.getVideoTracks()[0];
    if (!track || track.readyState !== 'live') throw new Error('The video source opened without an active video track. Check the camera privacy shutter and selected device.');
    if (video.readyState < HTMLMediaElement.HAVE_METADATA || !video.videoWidth || !video.videoHeight) {
      await new Promise<void>((resolve, reject) => {
        const timeout = window.setTimeout(() => { cleanup(); reject(new Error('The camera connected but did not provide video dimensions. Check the camera shutter, device selection, and browser permission.')); }, metadataTimeoutMs);
        const cleanup = () => {
          window.clearTimeout(timeout);
          video.removeEventListener('loadedmetadata', onReady);
          video.removeEventListener('error', onError);
        };
        const onReady = () => { cleanup(); resolve(); };
        const onError = () => { cleanup(); reject(new Error('The browser could not decode the live camera preview.')); };
        video.addEventListener('loadedmetadata', onReady, { once: true });
        video.addEventListener('error', onError, { once: true });
        if (video.videoWidth && video.videoHeight) { cleanup(); resolve(); }
      });
    }
    if (video.paused) await video.play();
    if (!video.videoWidth || !video.videoHeight || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      throw new Error('The video source opened, but no picture is arriving yet. Check the privacy shutter or choose another camera.');
    }
    if ('requestVideoFrameCallback' in video) {
      await new Promise<void>((resolve, reject) => {
        const timeout = window.setTimeout(() => reject(new Error('The camera preview has dimensions but is not delivering frames. Check the physical shutter or try another camera.')), frameTimeoutMs);
        video.requestVideoFrameCallback(() => { window.clearTimeout(timeout); resolve(); });
      });
    }
  }

  onDestroy(() => {
    disposed = true;
    if (timer) clearInterval(timer);
    navigator.mediaDevices?.removeEventListener?.('devicechange', refreshDevices);
    if (recorder && recorder.state !== 'inactive') {
      recorder.onstop = null;
      recorder.stop();
    }
    closePhoneRoom(false, false, false);
    releaseCamera();
  });

  function phoneRoomSocketUrl() { const base = phoneSignalBase || `${location.protocol}//${location.host}`; return `${base.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:')}/ws`; }

  function schedulePhoneRoomReconnect() {
    if (disposed || !phoneRoomCode || !phoneHostToken || phoneRoomReconnectTimer) return;
    const delay = Math.min(15_000, 1_000 * 2 ** phoneRoomReconnectAttempt++);
    phoneRoomStatus = `Phone room disconnected · reconnecting in ${Math.ceil(delay / 1_000)}s…`;
    phoneRoomReconnectTimer = window.setTimeout(() => {
      phoneRoomReconnectTimer = null;
      if (!disposed && phoneRoomCode && phoneHostToken && !phoneRoomSocket) connectPhoneRoomSocket(phoneRoomCode, phoneHostToken);
    }, delay);
  }

  function persistPhoneSession() {
    if (!phoneRoomCode || !phoneHostToken || !phoneGuestToken) return;
    try { localStorage.setItem(PHONE_SESSION_STORAGE_KEY, JSON.stringify({ roomCode: phoneRoomCode, hostToken: phoneHostToken, guestToken: phoneGuestToken })); } catch { /* storage is optional */ }
  }

  function clearPersistedPhoneSession() {
    try { localStorage.removeItem(PHONE_SESSION_STORAGE_KEY); } catch { /* storage is optional */ }
  }

  async function restorePhoneSession() {
    try {
      const saved = JSON.parse(localStorage.getItem(PHONE_SESSION_STORAGE_KEY) || 'null');
      if (!saved || typeof saved.roomCode !== 'string' || typeof saved.hostToken !== 'string' || typeof saved.guestToken !== 'string') return;
      phoneRoomCode = saved.roomCode;
      phoneHostToken = saved.hostToken;
      phoneGuestToken = saved.guestToken;
      await updatePhoneInviteQr();
      phoneRoomStatus = 'Restoring your saved phone connection…';
      connectPhoneRoomSocket(phoneRoomCode, phoneHostToken);
    } catch {
      clearPersistedPhoneSession();
      phoneRoomStatus = 'The saved phone session could not be restored. Generate a new QR code.';
    }
  }

  function buildPhoneInviteUrl(): string {
    const editorRoot = new URL(resolve('/'), location.origin);
    return `${new URL('guest.html', editorRoot)}#room=${encodeURIComponent(phoneRoomCode)}&token=${encodeURIComponent(phoneGuestToken)}`;
  }

  async function updatePhoneInviteQr() {
    if (!phoneRoomCode || !phoneGuestToken) return;
    phoneInviteUrl = buildPhoneInviteUrl();
    try { phoneQrCode = await QRCode.toDataURL(phoneInviteUrl, { errorCorrectionLevel: 'M', margin: 2, width: 240, color: { dark: '#111827', light: '#ffffff' } }); }
    catch { phoneQrCode = ''; phoneRoomStatus = 'Invitation ready · QR generation failed; copy the link instead.'; }
  }



  async function createPhoneRoom() {
    if (phoneRoomBusy || phoneRoomSocket || phoneRoomCode || recording) return;
    phoneRoomBusy = true;
    phoneRoomStatus = 'Opening a secure phone camera room…';
    phoneQrCode = '';
    phoneInviteUrl = '';
    phoneGuestToken = '';
    try {
      phoneRoomStatus = 'Contacting the secure phone camera service…';
      // The health route does not expose CORS headers. The room-creation endpoint does,
      // and its POST also wakes an idle signaling service, so create the room directly.
      // The editor is also published as a standalone route. In that mode there
      // is no parent Studio shell to provide an auth token; the signaling service
      // intentionally supports short-lived, origin-restricted guest rooms without
      // an account token. Preserve account ownership when embedded in the shell.
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      try {
        const auth = await getStudioAuth();
        headers.authorization = `Bearer ${auth.token}`;
      } catch {
        // A standalone editor (or an iframe without the Studio shell) has no
        // parent token provider. The signaling endpoint supports anonymous,
        // origin-restricted rooms; use that path instead of blocking QR creation.
      }
      const response = await fetch(`${phoneSignalBase}/api/guest-rooms`, {
        method: 'POST',
        cache: 'no-store',
        headers,
        body: '{}',
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || `Phone room creation failed (HTTP ${response.status}).`);
      if (typeof payload.roomCode !== 'string' || typeof payload.hostToken !== 'string') {
        throw new Error('The signaling service returned an incomplete phone invitation. Try again.');
      }

      phoneRoomCode = payload.roomCode;
      phoneHostToken = payload.hostToken;
      connectPhoneRoomSocket(phoneRoomCode, phoneHostToken);
    } catch (error) {
      closePhoneRoom(false);
      phoneRoomStatus = error instanceof Error ? error.message : 'Could not create a phone camera room. Try again.';
    } finally {
      phoneRoomBusy = false;
    }
  }

  function connectPhoneRoomSocket(roomCode: string, hostToken: string) {
      if (phoneRoomSocket || !roomCode || !hostToken) return;
      const socket = new WebSocket(`${phoneRoomSocketUrl()}?room=${encodeURIComponent(roomCode)}&role=host&token=${encodeURIComponent(hostToken)}`);
      phoneRoomSocket = socket;
      phoneRoomSocketTimer = window.setTimeout(() => {
        if (socket.readyState !== WebSocket.OPEN) {
          phoneRoomStatus = 'The secure connection timed out. Check your network and generate a new QR code.';
          socket.close();
        }
      }, 15_000);
      socket.onopen = () => {
        if (phoneRoomSocketTimer) clearTimeout(phoneRoomSocketTimer);
        if (phoneRoomReconnectTimer) clearTimeout(phoneRoomReconnectTimer);
        phoneRoomSocketTimer = null;
        phoneRoomReconnectTimer = null;
        phoneRoomReconnectAttempt = 0;
        phoneRoomStatus = 'Secure room connected · preparing your private QR invitation…';
      };
      socket.onmessage = async (event) => {
        let signal: Record<string, unknown>;
        try { signal = JSON.parse(String(event.data)) as Record<string, unknown>; }
        catch { phoneRoomStatus = 'The signaling service sent an unreadable response. Generate a new QR code.'; return; }

        if (signal.type === 'host-ready') {
          if (Array.isArray(signal.iceServers) && signal.iceServers.length) phoneIceServers = signal.iceServers as RTCIceServer[];
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'invite-guests' }));
        } else if (signal.type === 'guest-invite') {
          if (typeof signal.guestToken !== 'string') {
            phoneRoomStatus = 'The signaling service did not provide an invitation token. Generate a new QR code.';
            return;
          }
          phoneGuestToken = signal.guestToken;
          await updatePhoneInviteQr();
          persistPhoneSession();
          if (phoneQrCode) phoneRoomStatus = 'Ready · scan this QR code with your phone';
        } else if (signal.type === 'guest-joined') {
          const guestId = String(signal.guestId ?? '');
          if (!guestId) return;
          if (phonePeer && phoneGuestId === guestId && phonePeer.connectionState === 'connected') return;
          phonePeer?.close();
          phonePeer = null;
          phoneGuestId = guestId;
          pendingPhoneCandidates = [];
          await connectPhoneGuest(guestId, phoneIceServers);
        } else if (signal.type === 'answer' && phonePeer && signal.guestId === phoneGuestId) {
          try {
            await phonePeer.setRemoteDescription({ type: 'answer', sdp: String(signal.sdp ?? '') });
            for (const candidate of pendingPhoneCandidates) await phonePeer.addIceCandidate(candidate);
            pendingPhoneCandidates = [];
            phoneRoomStatus = 'Phone camera connected · waiting for live video…';
          } catch (error) {
            phoneRoomStatus = error instanceof Error ? `Could not finish phone connection: ${error.message}` : 'Could not finish the phone connection.';
          }
        } else if (signal.type === 'candidate' && phonePeer && signal.guestId === phoneGuestId) {
          try {
            if (phonePeer.remoteDescription) await phonePeer.addIceCandidate(signal.candidate as RTCIceCandidateInit | null);
            else pendingPhoneCandidates.push(signal.candidate as RTCIceCandidateInit | null);
          } catch { phoneRoomStatus = 'A network route could not be applied. The phone may need a TURN relay.'; }
        } else if (signal.type === 'guest-left' && signal.guestId === phoneGuestId) {
          phonePeer?.close(); phonePeer = null; phoneGuestId = ''; pendingPhoneCandidates = [];
          if (phoneCameraActive) releaseCamera();
          phoneRoomStatus = 'Phone disconnected · scan the QR code to reconnect';
          message = 'Phone camera disconnected. Scan the invitation again to reconnect.';
        } else if (signal.type === 'guest-status' && signal.guestId === phoneGuestId) {
          phoneRoomStatus = `Phone ${String(signal.status).replaceAll('-', ' ')}`;
        } else if (signal.type === 'error') {
          phoneRoomStatus = String(signal.message || 'The signaling service reported an error.');
          if (/Room not found|expired|Invalid host credentials/i.test(phoneRoomStatus)) closePhoneRoom(false, false, true);
        } else if (signal.type === 'room-closed') {
          closePhoneRoom(false);
          if (phoneCameraActive) releaseCamera();
          phoneRoomStatus = 'Phone room closed · generate a new QR code to reconnect';
        }
      };
      socket.onerror = () => {
        phoneRoomStatus = 'Could not reach the secure phone signaling service. Check the network and try again.';
      };
      socket.onclose = () => {
        if (phoneRoomSocketTimer) clearTimeout(phoneRoomSocketTimer);
        phoneRoomSocketTimer = null;
        if (phoneRoomSocket === socket) phoneRoomSocket = null;
        if (!disposed && phoneRoomCode && phoneHostToken) schedulePhoneRoomReconnect();
      };
  }

  function regeneratePhoneRoom() {
    if (recording || phoneRoomBusy) return;
    closePhoneRoom(false, true);
    if (phoneCameraActive) releaseCamera();
    void createPhoneRoom();
  }

  function closePhoneConnection() {
    closePhoneRoom(true, true);
    if (phoneCameraActive) releaseCamera();
  }

  async function connectPhoneGuest(guestId: string, iceServers?: RTCIceServer[]) {
    if (!phoneRoomSocket || phonePeer) return;
    const pc = new RTCPeerConnection({ iceServers: iceServers?.length ? iceServers : [{ urls: 'stun:stun.l.google.com:19302' }], bundlePolicy: 'max-bundle' });
    phonePeer = pc; pc.addTransceiver('video', { direction: 'recvonly' }); pc.addTransceiver('audio', { direction: 'recvonly' });
    pc.onicecandidate = (event) => {
      if (phoneRoomSocket?.readyState === WebSocket.OPEN) phoneRoomSocket.send(JSON.stringify({ type: 'candidate', guestId, candidate: event.candidate?.toJSON() ?? null }));
    };
    pc.ontrack = async (event) => {
      if (event.track.kind !== 'video') return;
      const remote = event.streams[0] ?? new MediaStream([event.track]);
      if (!remote.getVideoTracks().length || phonePeer !== pc) return;
      if (stream && stream !== remote) stream.getTracks().forEach((track) => track.stop());
      stream = remote;
      phoneCameraActive = true;
      try {
        if (!videoElement) throw new Error('The phone connected, but the preview panel is not mounted.');
        videoElement.srcObject = remote;
        await videoElement.play();
        await waitForPreviewFrame(videoElement, remote, 15000, 10000);
      } catch (error) {
        if (disposed || phonePeer !== pc) return;
        connected = false;
        phoneCameraActive = false;
        const detail = error instanceof Error ? error.message : 'No video frames arrived.';
        phoneRoomStatus = `Phone linked, but live video did not start: ${detail}`;
        message = phoneRoomStatus;
        return;
      }
      if (disposed || phonePeer !== pc) return;
      connected = true;
      const track = remote.getVideoTracks()[0];
      track?.addEventListener('ended', () => { if (phonePeer !== pc) return; releaseCamera(); phoneRoomStatus = 'Phone video ended'; message = 'Phone camera stopped. Reconnect it from the phone.'; });
      message = 'Wireless phone camera connected · live preview ready to record directly into your timeline.';
      phoneRoomStatus = 'Phone camera live';
      await refreshDevices();
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') phoneRoomStatus = connected ? 'Phone camera live' : 'Phone linked · waiting for video frames…';
      else if (pc.connectionState === 'failed') phoneRoomStatus = 'Phone connection failed · this network may require a TURN relay. Try another Wi-Fi or mobile network.';
      else if (pc.connectionState === 'disconnected') phoneRoomStatus = 'Phone connection interrupted · waiting for the network to recover…';
    };
    try { const offer = await pc.createOffer(); await pc.setLocalDescription(offer); phoneRoomSocket?.send(JSON.stringify({ type: 'offer', guestId, sdp: pc.localDescription?.sdp })); phoneRoomStatus = 'Connecting to phone camera…'; }
    catch (error) { phoneRoomStatus = error instanceof Error ? error.message : 'Could not connect to phone camera.'; }
  }

  function closePhoneRoom(showStatus = true, closeRemote = false, clearSaved = true) {
    if (closeRemote && phoneRoomSocket?.readyState === WebSocket.OPEN) phoneRoomSocket.send(JSON.stringify({ type: 'close-room' }));
    if (phoneRoomReconnectTimer) clearTimeout(phoneRoomReconnectTimer);
    phoneRoomReconnectTimer = null;
    phoneRoomReconnectAttempt = 0;
    phonePeer?.close(); phonePeer = null; phoneGuestId = ''; pendingPhoneCandidates = [];
    if (phoneRoomSocketTimer) clearTimeout(phoneRoomSocketTimer);
    phoneRoomSocketTimer = null;
    if (phoneRoomSocket) { phoneRoomSocket.onclose = null; phoneRoomSocket.close(); phoneRoomSocket = null; }
    phoneRoomCode = ''; phoneHostToken = ''; phoneGuestToken = ''; phoneInviteUrl = ''; phoneQrCode = '';
    if (clearSaved) clearPersistedPhoneSession();
    if (showStatus) phoneRoomStatus = 'Phone camera room closed';
  }

  async function copyPhoneInvite() {
    if (!phoneInviteUrl) return;
    try { await navigator.clipboard.writeText(phoneInviteUrl); phoneRoomStatus = 'Private phone invitation copied'; }
    catch { phoneRoomStatus = `Copy unavailable · ${phoneInviteUrl}`; }
  }

  async function connectCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      message = 'Camera access requires a secure browser context (HTTPS or localhost) and a supported browser.';
      return;
    }
    if (recording) return;
    releaseCamera();
    message = 'Requesting camera permission…';
    try {
      const constraints = buildCameraConstraints({
        deviceId: cameraId,
        width: 1920,
        height: 1080,
        frameRate: 30,
        maxFrameRate: 60,
        audio: includeAudio
          ? (microphoneId
            ? { deviceId: { exact: microphoneId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false }
            : { echoCancellation: false, noiseSuppression: false, autoGainControl: false })
          : false,
      });
      try {
        stream = await navigator.mediaDevices.getUserMedia(constraints);
      } catch (error) {
        if (!microphoneId || !includeAudio || !(error instanceof DOMException)) throw error;
        stream = await navigator.mediaDevices.getUserMedia({ ...constraints, audio: true });
      }
      const activeStream = stream;
      await refreshDevices();
      if (!videoElement) throw new Error('The camera preview is not mounted. Close and reopen the camera panel, then try again.');
      videoElement.srcObject = activeStream;
      await videoElement.play();
      await waitForPreviewFrame(videoElement, activeStream);
      if (disposed || stream !== activeStream) return;
      connected = true;
      const video = activeStream?.getVideoTracks()[0];
      video?.addEventListener('ended', () => {
        if (stream !== activeStream) return;
        if (recording) stopRecording();
        releaseCamera();
        message = 'Camera disconnected. Any captured recording is being saved; reconnect the camera to continue.';
        void refreshDevices();
      }, { once: true });
      const settings = video?.getSettings();
      message = `Live preview connected${settings?.width && settings?.height ? ` · ${settings.width}×${settings.height}` : ''}${stream.getAudioTracks().length ? ' · microphone ready' : ' · video only'}.`;
    } catch (error) {
      releaseCamera();
      message = cameraInputErrorMessage(error);
      await refreshDevices();
    }
  }

  function freeTrack(seq: import('#lib/project/types.ts').Sequence, kind: TrackKind, start: number, duration: number, preferred?: string): Track | undefined {
    const tracks = seq.tracks.filter((track) => track.kind === kind && !track.locked);
    const chosen = tracks.find((track) => track.id === preferred && canPlace(seq, track.id, start, duration))
      ?? tracks.find((track) => canPlace(seq, track.id, start, duration));
    if (chosen) return chosen;
    const newId = addTrack(seq, kind);
    return seq.tracks.find((track) => track.id === newId);
  }

  async function addCapture(file: File) {
    const imported = await importFiles([file]);
    const media = imported.find((item) => item.kind === 'video' && item.status === 'ready' && item.hasVideo);
    if (!media) throw new Error('The recording was saved, but this browser could not decode it as video. Try WebM/VP8 or another supported browser.');
    const seq = get(activeSequence);
    if (!seq) throw new Error('Open a video sequence before recording.');
    const start = get(playhead);
    const pair = createClipFromMedia(media, start, { fps: seq.fps });
    if (!pair.video) throw new Error('The captured file did not contain a usable video stream.');
    let videoTrackId: string | null = null;
    let audioTrackId: string | null = null;
    editSequence('record live camera', (draftSeq) => {
      const videoTrack = freeTrack(draftSeq, 'video', start, pair.video!.duration);
      if (!videoTrack) return;
      const placements = [{ trackId: videoTrack.id, clip: pair.video! }];
      if (pair.audio) {
        const audioTrack = freeTrack(draftSeq, 'audio', start, pair.audio.duration);
        if (audioTrack) {
          placements.push({ trackId: audioTrack.id, clip: pair.audio });
          audioTrackId = audioTrack.id;
        }
      }
      const placed = placeClips(draftSeq, placements, 'overwrite');
      if (placed.includes(pair.video!.id)) videoTrackId = videoTrack.id;
      else if (audioTrackId) audioTrackId = null;
    });
    if (!videoTrackId) throw new Error('No unlocked video track was available for this camera recording.');
    selection.set([pair.video.id, ...(pair.audio && audioTrackId ? [pair.audio.id] : [])]);
    addToast(`Camera recording added to ${trackName(get(activeSequence), videoTrackId)}${audioTrackId ? ` + ${trackName(get(activeSequence), audioTrackId)}` : ''}.`, 'success');
  }

  function trackName(seq: import('#lib/project/types.ts').Sequence | null, id: string): string {
    return seq?.tracks.find((track) => track.id === id)?.name ?? 'timeline';
  }

  function stopRecording() {
    if (!recorder || recorder.state === 'inactive') return;
    message = 'Finishing camera recording…';
    recorder.stop();
  }

  async function startRecording() {
    if (!stream || !connected || recording || recordingFinalizing) return;
    if (typeof MediaRecorder === 'undefined') {
      message = 'Recording is not supported by this browser.';
      return;
    }
    recordingFinalizing = true;
    const activeStream = stream;
    const types = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm;codecs=h264,opus', 'video/webm', 'video/mp4'];
    const mimeType = types.find((type) => MediaRecorder.isTypeSupported(type)) ?? '';
    try {
      const diskSupported = typeof FileSystemFileHandle !== 'undefined' && 'createWritable' in FileSystemFileHandle.prototype && !!navigator.storage?.getDirectory;
      recordingSinkKey = diskSupported ? `recordings/${crypto.randomUUID()}-live-camera.webm` : null;
      recordingSink = recordingSinkKey ? (await writeStream(recordingSinkKey)).getWriter() : null;
      recordingWriteChain = Promise.resolve();
      recordingStorageError = null;
      recorder = new MediaRecorder(activeStream, mimeType ? { mimeType } : undefined);
      const activeRecorder = recorder;
      chunks = [];
      activeRecorder.ondataavailable = (event) => {
        if (!event.data.size) return;
        if (recordingSink) {
          recordingWriteChain = recordingWriteChain.then(() => recordingSink!.write(event.data)).catch((error) => {
            recordingStorageError = error;
            message = `Recording storage failed: ${error instanceof Error ? error.message : 'browser storage stopped accepting data'}. Stop the take and free browser storage.`;
          });
        } else chunks.push(event.data);
      };
      activeRecorder.onerror = () => {
        recording = false;
        if (timer) clearInterval(timer);
        timer = null;
        recordingFinalizing = true;
        message = 'The browser reported a camera recording error. The captured data is being finalized.';
      };
      activeRecorder.onstop = async () => {
        if (timer) clearInterval(timer);
        timer = null;
        recording = false;
        recordingFinalizing = true;
        elapsed = Date.now() - startedAt;
        const sink = recordingSink;
        const sinkKey = recordingSinkKey;
        recordingSink = null;
        recordingSinkKey = null;
        try {
          await recordingWriteChain;
          if (recordingStorageError) throw new Error('The live recording could not be saved because browser storage ran out or stopped accepting data.');
          let blob: Blob;
          if (sink && sinkKey) {
            await sink.close();
            const stored = await readBlob(sinkKey);
            if (!stored) throw new Error('The live recording could not be read from browser storage.');
            blob = stored;
          } else blob = new Blob(chunks, { type: activeRecorder.mimeType || mimeType || 'video/webm' });
          chunks = [];
          if (disposed) return;
          if (!blob.size) throw new Error('No video data was captured. Check the live camera and try again.');
          const file = recordingFile(blob, blob.type, new Date(), 'camera-recording');
          message = `Importing ${file.name} into the project…`;
          await addCapture(file);
          if (!disposed) message = `Recorded ${file.name} and added it to the editing timeline.`;
        } catch (error) {
          if (!disposed) message = error instanceof Error ? error.message : 'Could not save the live camera recording.';
        } finally {
          if (sinkKey) await removeStoredFile(sinkKey);
          recordingFinalizing = false;
        }
      };
      activeRecorder.start(1000);
      startedAt = Date.now();
      elapsed = 0;
      recording = true;
      recordingFinalizing = false;
      message = diskSupported
        ? 'Recording live camera and microphone to browser storage. Stop to add the synchronized clip to your timeline.'
        : 'Recording live camera and microphone in memory. This browser may limit long takes. Stop to add the clip to your timeline.';
      timer = setInterval(() => { elapsed = Date.now() - startedAt; }, 200);
    } catch (error) {
      const failedKey = recordingSinkKey;
      if (recordingSink) await recordingSink.abort().catch(() => {});
      recordingSink = null;
      recordingSinkKey = null;
      if (failedKey) await removeStoredFile(failedKey);
      recordingFinalizing = false;
      message = error instanceof Error ? error.message : 'Could not start the live camera recording.';
    }
  }

  function disconnect() {
    if (recording) stopRecording();
    closePhoneRoom(false, true);
    releaseCamera();
    message = 'Camera disconnected. Any completed recording remains in the project.';
  }

  const time = (ms: number) => `${String(Math.floor(ms / 60000)).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
</script>

<section class="camera-capture" aria-label="Live camera and recording">
  <div class="heading">
    <div><strong>Live Camera & Recording</strong><small>Laptop webcam · USB webcam · synchronized audio</small></div>
    <span class:live={recording} class="status"><i></i>{recording ? 'RECORDING' : connected ? 'LIVE' : 'OFFLINE'} <b>{time(elapsed)}</b></span>
  </div>
  <div class="preview-wrap">
    <video bind:this={videoElement} autoplay muted playsinline></video>
    {#if !connected}<div class="preview-placeholder"><span>◉</span><b>Camera preview</b><small>Connect a camera to see the live feed</small></div>{/if}
    {#if recording}<span class="rec-dot">● REC</span>{/if}
  </div>
  <div class="device-controls">
    <label>Camera
      <select aria-label="Camera input" bind:value={cameraId} disabled={connected}>
        {#if cameras.length === 0}<option value="">Default camera</option>{/if}
        {#each cameras as camera, i (`camera-${i}`)}<option value={camera.deviceId}>{camera.label || 'Camera'}</option>{/each}
      </select>
    </label>
    <label>Microphone
      <select aria-label="Camera microphone" bind:value={microphoneId} disabled={connected || !includeAudio}>
        {#if microphones.length === 0}<option value="">Default microphone</option>{/if}
        {#each microphones as microphone, i (`microphone-${i}`)}<option value={microphone.deviceId}>{microphone.label || 'Microphone'}</option>{/each}
      </select>
    </label>
    <label class="audio-toggle"><input type="checkbox" bind:checked={includeAudio} disabled={connected}/> Include audio</label>
    <button class="refresh" onclick={refreshDevices} disabled={connected}>↻ Devices</button>
  </div>
  {#if connected}<CameraHardwareControls track={stream?.getVideoTracks()[0] ?? null} />{/if}
  <CameraCompanionPanel />
  <div class="actions">
    {#if !connected}
      <button class="connect" onclick={connectCamera} disabled={!!phoneRoomCode || phoneRoomBusy}>Use this computer’s camera</button>
    {:else}
      {#if recording}
        <button class="stop" onclick={stopRecording}>■ Stop & add to timeline</button>
      {:else}
        <button class="record" onclick={startRecording} disabled={recordingFinalizing}>{recordingFinalizing ? 'Saving…' : '● Record live to project'}</button>
      {/if}
      <button class="disconnect" onclick={disconnect} disabled={recording}>Disconnect</button>
    {/if}
  </div>

  <section class="phone-pairing" aria-label="Add a new camera device" aria-live="polite">
    <div class="phone-pair-heading">
      <div class="phone-pair-title">
        <span class="eyebrow">ADD A NEW DEVICE</span>
        <strong>Connect a phone as a wireless camera</strong>
        <small>{phoneRoomStatus}</small>
      </div>
      <div class="phone-pair-primary">
        <span class:phone-live={phoneCameraActive && connected} class="phone-state"><i></i>{phoneCameraActive && connected ? 'PHONE LIVE' : phoneRoomCode ? 'WAITING FOR PHONE' : 'NOT CONNECTED'}</span>
        <button class="phone-generate-btn" onclick={phoneRoomCode ? regeneratePhoneRoom : createPhoneRoom} disabled={phoneRoomBusy || recording}>
          {phoneRoomBusy ? 'Generating QR code…' : phoneQrCode ? '↻ Generate new QR' : 'Generate QR code'}
        </button>
      </div>
    </div>
    <p class="phone-pair-description">1. Generate your private QR code. 2. Scan it with your iPhone or Android. 3. Approve camera and microphone access. Keep the phone page open while connected.</p>
    <div class="phone-pair-content">
      <div class="phone-qr-panel">
        {#if phoneQrCode}
          <img src={phoneQrCode} alt="Private QR invitation to connect a phone camera"/>
          <small>SCAN WITH YOUR PHONE CAMERA</small>
        {:else if phoneRoomBusy || phoneRoomCode}
          <div class="qr-pending">Preparing your private QR…</div>
        {:else}
          <div class="qr-pending qr-empty"><b>QR CODE APPEARS HERE</b><small>Select “Generate QR code” above to start.</small></div>
        {/if}
      </div>
      <ol class="phone-steps">
        <li><b>Scan the QR code</b><small>Open your phone camera and tap the invitation link.</small></li>
        <li><b>Allow camera and microphone</b><small>Approve both browser permission prompts.</small></li>
        <li><b>Start filming</b><small>Your phone feed appears in the live preview and can be recorded into the timeline.</small></li>
      </ol>
    </div>
    <div class="phone-pair-actions">
      {#if phoneRoomCode}
        <button class="copy-invite" onclick={copyPhoneInvite} disabled={!phoneInviteUrl}>Copy phone link</button>
        <button onclick={closePhoneConnection} disabled={recording}>Disconnect phone</button>
      {/if}
    </div>
    <small class="privacy-note">Private invitation · encrypted WebRTC media · no app installation required. If the phone cannot connect, try another network; some networks require a TURN relay.</small>
  </section>
  <p role="status">{message}</p>
</section>

<style>
  .camera-capture { padding: 10px 12px; border-bottom: 1px solid var(--border); background: var(--bg-surface); display: grid; gap: 8px; }
  .heading, .device-controls, .actions { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .heading strong { display: block; font-size: 12px; color: var(--text-primary); }
  .heading small, .camera-capture p { color: var(--text-muted); font-size: 10px; }
  .status { display: flex; align-items: center; gap: 5px; color: var(--text-muted); font: 10px var(--font-editor); }
  .status i { width: 7px; height: 7px; border-radius: 50%; background: var(--text-muted); }
  .status.live i { background: #ef4444; box-shadow: 0 0 0 3px #ef444422; }
  .status b { color: var(--text-primary); font-size: 12px; }
  .preview-wrap { position: relative; width: 100%; aspect-ratio: 16 / 9; max-height: 190px; overflow: hidden; border-radius: 5px; background: #080b11; display: grid; place-items: center; }
  video { width: 100%; height: 100%; object-fit: contain; display: block; }
  .preview-placeholder { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px; color: #9ca3af; }
  .preview-placeholder span { font-size: 23px; color: var(--accent); }
  .preview-placeholder b { font-size: 11px; }
  .preview-placeholder small { font-size: 9px; }
  .rec-dot { position: absolute; top: 8px; left: 8px; padding: 4px 7px; border-radius: 3px; color: white; background: #a62b32; font: 10px var(--font-editor); }
  .device-controls label { display: flex; align-items: center; gap: 5px; color: var(--text-secondary); font-size: 10px; }
  .device-controls select { min-width: 95px; max-width: 145px; background: var(--bg-elevated); color: var(--text-primary); border: 1px solid var(--border); border-radius: 4px; padding: 5px; font-size: 10px; }
  .device-controls .audio-toggle { gap: 4px; }
  .device-controls input { accent-color: var(--accent); }
  .device-controls button, .actions button { padding: 6px 10px; border-radius: 4px; font-size: 10px; font-weight: 600; }
  .refresh, .disconnect { background: var(--bg-elevated); color: var(--text-secondary); border: 1px solid var(--border); }
  .connect { background: var(--accent); color: #111; }
  .phone-pairing { display: grid; gap: 12px; min-width: 0; container-type: inline-size; padding: 16px; border: 1px solid color-mix(in srgb, var(--accent) 48%, var(--border)); border-radius: 12px; background: linear-gradient(145deg, color-mix(in srgb, var(--accent) 9%, var(--bg-elevated)), var(--bg-elevated) 58%); }
  .phone-pair-heading { display: flex; align-items: center; justify-content: space-between; gap: 14px; min-width: 0; }
  .phone-pair-title { display: grid; gap: 5px; min-width: 0; }
  .phone-pair-primary { display: flex; flex-direction: column; align-items: flex-end; gap: 8px; flex: 0 0 auto; }
  .phone-pair-description { margin: 0; color: var(--text-secondary); font-size: 12px; line-height: 1.55; }
  .phone-pair-heading strong { font-size: 15px; line-height: 1.3; color: var(--text-primary); }
  .phone-pair-heading small, .phone-pairing small { color: var(--text-muted); font-size: 11px; line-height: 1.45; }
  .eyebrow { color: var(--accent); font: 10px var(--font-editor); letter-spacing: .12em; }
  .phone-state { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--border); border-radius: 999px; padding: 6px 9px; color: var(--text-muted); font: 9px var(--font-editor); white-space: nowrap; }
  .phone-state i { width: 7px; height: 7px; border-radius: 50%; background: #eab308; }
  .phone-state.phone-live { color: #16a34a; border-color: #16a34a55; }
  .phone-state.phone-live i { background: #22c55e; }
  .phone-generate-btn { min-height: 42px; padding: 10px 16px; border: 0; border-radius: 7px; background: var(--accent); color: #10151c; font-size: 12px; font-weight: 800; box-shadow: 0 3px 12px color-mix(in srgb, var(--accent) 25%, transparent); cursor: pointer; }
  .phone-generate-btn:disabled { opacity: .65; cursor: wait; }
  .phone-pair-content { display: grid; grid-template-columns: minmax(170px, 220px) minmax(0, 1fr); align-items: center; gap: 18px; }
  .phone-qr-panel { display: grid; justify-items: center; gap: 8px; min-width: 0; padding: 12px; border: 1px solid var(--border); border-radius: 10px; background: color-mix(in srgb, var(--bg-surface) 90%, transparent); }
  .phone-pairing img, .qr-pending { width: 100%; max-width: 196px; aspect-ratio: 1; padding: 8px; object-fit: contain; background: white; border-radius: 8px; }
  .qr-pending { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; color: #475569; font-size: 11px; text-align: center; }
  .qr-empty { border: 1px dashed #94a3b8; background: #f8fafc; }
  .qr-empty b { font-size: 12px; }
  .qr-empty small, .phone-qr-panel>small { color: #475569; font-size: 9px; font-weight: 700; letter-spacing: .07em; text-align: center; }
  .phone-steps { display: grid; gap: 14px; margin: 0; padding-left: 22px; color: var(--text-primary); }
  .phone-steps li { padding-left: 3px; font-size: 12px; }
  .phone-steps b { display: block; font-weight: 700; }
  .phone-steps small { display: block; margin-top: 3px; }
  .phone-pair-actions { display: flex; gap: 8px; flex-wrap: wrap; }
  .phone-pair-actions button { min-height: 38px; padding: 8px 12px; border-radius: 6px; background: var(--bg-surface); color: var(--text-primary); border: 1px solid var(--border); font-size: 11px; }
  .phone-pair-actions .copy-invite { background: var(--accent); color: #10151c; border-color: transparent; font-weight: 700; }
  .phone-pairing .privacy-note { font-size: 10px; }
  @container (max-width: 520px) { .phone-pairing { padding: 12px; } .phone-pair-heading { align-items: stretch; flex-direction: column; } .phone-pair-primary { align-items: stretch; flex-direction: row; justify-content: space-between; flex-wrap: wrap; } .phone-generate-btn { flex: 1 1 100%; } .phone-pair-content { grid-template-columns: 1fr; gap: 14px; } .phone-qr-panel { width: 100%; } .phone-pairing img, .qr-pending { max-width: 220px; } .phone-pair-actions { display: grid; grid-template-columns: 1fr; } .phone-pair-actions button { width: 100%; } }
  .record { background: #b8323b; color: white; }
  .stop { background: #a62b32; color: white; }
  .camera-capture p { margin: 0; line-height: 1.4; }
</style>
