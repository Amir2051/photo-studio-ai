import { createServer } from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';
import { createDeviceRegistry } from './device-registry.mjs';

const MAX_ROOMS = 200;
const MAX_GUESTS = 4;
const MAX_SIGNAL_BYTES = 64 * 1024;
const MAX_CONNECTIONS_PER_IP = 12;
const ROOM_CODE = /^[A-Z0-9]{6,10}$/;
const TOKEN = /^[A-Za-z0-9_-]{32,96}$/;

const json = (res, status, body, origin = '') => {
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'vary': 'Origin' };
  if (origin) headers['access-control-allow-origin'] = origin;
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
};
const equalSecret = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};
const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
const requestIp = req => {
  for (const header of ['cf-connecting-ip', 'x-real-ip']) {
    const value = req.headers[header];
    if (typeof value === 'string' && isIP(value.trim())) return value.trim();
  }
  return req.socket.remoteAddress || 'unknown';
};
const validIceCandidate = candidate => candidate === null || (
  candidate && typeof candidate === 'object' && !Array.isArray(candidate) &&
  typeof candidate.candidate === 'string' && candidate.candidate.length <= 8192 &&
  (candidate.sdpMid == null || (typeof candidate.sdpMid === 'string' && candidate.sdpMid.length <= 256)) &&
  (candidate.sdpMLineIndex == null || (Number.isInteger(candidate.sdpMLineIndex) && candidate.sdpMLineIndex >= 0 && candidate.sdpMLineIndex <= 255)) &&
  (candidate.usernameFragment == null || (typeof candidate.usernameFragment === 'string' && candidate.usernameFragment.length <= 256))
);
const roomCode = () => randomBytes(5).toString('hex').toUpperCase();

async function readJsonBody(req, maxBytes = 4096) {
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > maxBytes) throw Object.assign(new Error('Request too large.'), { status: 413 });
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error('Request too large.'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('Request body must be valid JSON.'), { status: 400 }); }
}

async function handleMediaMTXAuth(req, res, registry) {
  try {
    if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
      return json(res, 415, { error: 'Content-Type must be application/json.' });
    }
    const input = await readJsonBody(req);
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return json(res, 400, { error: 'Invalid stream authorization request.' });
    }
    if (input.protocol !== 'webrtc' || !['publish', 'read'].includes(input.action)) {
      return json(res, 403, { error: 'Stream action is not allowed.' });
    }
    const path = typeof input.path === 'string' ? input.path : '';
    const match = /^studio-live\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/(whip|whep))?$/i.exec(path);
    if (!match) return json(res, 403, { error: 'Stream path is not allowed.' });
    if (match[2]) {
      const expectedAction = match[2].toLowerCase() === 'whip' ? 'publish' : 'read';
      if (input.action !== expectedAction) return json(res, 403, { error: 'Stream action is not allowed for this endpoint.' });
    }
    const token = typeof input.token === 'string' && input.token.length <= 4096 ? input.token : '';
    if (!token) return json(res, 401, { error: 'A signed-in Studio session is required.' });
    let userId;
    try { userId = await registry.authenticateUser(token); }
    catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 503;
      return json(res, status, { error: status === 503 ? 'Studio authentication is temporarily unavailable.' : 'Studio session is invalid or expired.' });
    }
    if (!userId || userId.toLowerCase() !== match[1].toLowerCase()) {
      return json(res, 403, { error: 'This stream belongs to a different Studio account.' });
    }
    return json(res, 200, {});
  } catch (error) {
    const status = Number.isInteger(error?.status) ? error.status : 400;
    return json(res, status, { error: status === 413 ? 'Request too large.' : 'Invalid stream authorization request.' });
  }
}

export function createGuestSignalServer({ host = '127.0.0.1', port = 18788, now = Date.now, maxRooms = MAX_ROOMS, maxGuests = MAX_GUESTS, allowedOrigins = [], turnUrls = [], turnSharedSecret = '', turnCredentialTtlSeconds = 3600, deviceRegistry = null, deviceRegistryOptions = {} } = {}) {
  function iceServers(roomCode) { const servers = [{ urls: ['stun:stun.l.google.com:19302'] }]; if (turnUrls.length && turnSharedSecret) { const expiry = Math.floor(now() / 1000) + turnCredentialTtlSeconds; const username = `${expiry}:${roomCode}`; const credential = createHmac('sha1', turnSharedSecret).update(username).digest('base64'); servers.push({ urls: turnUrls, username, credential }); } return servers; }
  const registry = deviceRegistry || createDeviceRegistry({ ...deviceRegistryOptions, now });
  const rooms = new Map();
  const ipConnections = new Map();
  const roomCreationBuckets = new Map();
  const server = createServer((req, res) => {
    const origin = req.headers.origin || '';
    if (req.method === 'POST' && req.url === '/api/mediamtx/auth') {
      void handleMediaMTXAuth(req, res, registry);
      return;
    }
    if (req.url?.startsWith('/api/devices')) {
      const registryOriginAllowed = !allowedOrigins.length || (!!origin && allowedOrigins.includes(origin));
      if (!registryOriginAllowed) return json(res, 403, { error: 'Origin not allowed.' }, origin);
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS', 'access-control-allow-headers': 'authorization, content-type', 'access-control-max-age': '600', 'vary': 'Origin' });
        return res.end();
      }
      res.setHeader('access-control-allow-origin', origin);
      return void registry.handle(req, res);
    }
    const originAllowed = !allowedOrigins.length || (!!origin && allowedOrigins.includes(origin));
    if (req.method === 'OPTIONS' && req.url === '/api/guest-rooms') {
      if (!originAllowed) return json(res, 403, { error: 'Origin not allowed.' }, origin);
      res.writeHead(204, { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type, authorization', 'access-control-max-age': '600', 'vary': 'Origin' }); return res.end();
    }
    if (req.method === 'GET' && req.url === '/health') return json(res, 200, { status: 'ok', service: 'every-frame-guest-signaling' });
    if (req.method !== 'POST' || req.url !== '/api/guest-rooms') return json(res, 404, { error: 'Not found.' });
    if (!originAllowed) return json(res, 403, { error: 'Origin not allowed.' }, origin);
    let size = 0;
    req.on('data', chunk => { size += chunk.length; if (size > 2048) { json(res, 413, { error: 'Request too large.' }, origin); req.destroy(); } });
    req.on('end', async () => {
      let ownerUserId = null;
      const authorization = req.headers.authorization || '';
      if (authorization) {
        const match = /^Bearer ([A-Za-z0-9._~-]+)$/.exec(authorization);
        if (!match) return json(res, 401, { error: 'Invalid sign-in authorization.' }, origin);
        try { ownerUserId = await registry.authenticateUser(match[1]); }
        catch (error) { return json(res, Number.isInteger(error?.status) ? error.status : 503, { error: error?.message || 'Could not verify room owner.' }, origin); }
      }
      // Authenticate before consuming the creation quota: rejected/expired sessions
      // must not let a client exhaust its own room allowance.
      const ip = requestIp(req);
      const bucket = roomCreationBuckets.get(ip) || { start: now(), count: 0 };
      if (now() - bucket.start >= 10 * 60 * 1000) { bucket.start = now(); bucket.count = 0; }
      bucket.count += 1; roomCreationBuckets.set(ip, bucket);
      if (bucket.count > 5) return json(res, 429, { error: 'Room creation limit reached. Try again later.' }, origin);
      for (const [code, room] of rooms) if (room.closed) closeRoom(code);
      if (rooms.size >= maxRooms) return json(res, 503, { error: 'Room capacity reached. Try again later.' }, origin);
      let code; do { code = roomCode(); } while (rooms.has(code));
      const hostToken = randomToken();
      const room = { code, hostToken, host: null, guests: new Map(), createdAt: now(), closed: false, ownerUserId };
      rooms.set(code, room);
      return json(res, 201, { roomCode: code, hostToken, expiresAt: null, maxGuests, signalingPath: '/ws' }, origin);
    });
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_SIGNAL_BYTES, perMessageDeflate: false });
  function send(ws, payload) { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload)); }
  function closeRoom(code) {
    const room = rooms.get(code); if (!room) return;
    room.closed = true;
    for (const ws of [room.host, ...room.guests.values()]) if (ws?.readyState === WebSocket.OPEN) { send(ws, { type: 'room-closed' }); ws.close(1000, 'Room closed'); }
    rooms.delete(code);
  }
  server.on('upgrade', (req, socket, head) => {
    const origin = req.headers.origin;
    if (allowedOrigins.length && (!origin || !allowedOrigins.includes(origin))) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); return socket.destroy(); }
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname !== '/ws') { socket.write('HTTP/1.1 404 Not Found\r\n\r\n'); return socket.destroy(); }
    const ip = requestIp(req);
    if ((ipConnections.get(ip) || 0) >= MAX_CONNECTIONS_PER_IP) { socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n'); return socket.destroy(); }
    wss.handleUpgrade(req, socket, head, ws => {
      ipConnections.set(ip, (ipConnections.get(ip) || 0) + 1);
      ws.once('close', () => { const count = (ipConnections.get(ip) || 1) - 1; if (count) ipConnections.set(ip, count); else ipConnections.delete(ip); });
      const role = url.searchParams.get('role'); const code = url.searchParams.get('room') || ''; const token = url.searchParams.get('token') || '';
      const room = rooms.get(code);
      if (!room || room.closed) { send(ws, { type: 'error', message: 'Room not found or disconnected.' }); return ws.close(1008, 'Room unavailable'); }
      if (role === 'host') {
        if (!equalSecret(token, room.hostToken) || (room.host && room.host.readyState === WebSocket.OPEN)) { send(ws, { type: 'error', message: 'Invalid host credentials or host already connected.' }); return ws.close(1008, 'Unauthorized'); }
        room.host = ws; ws.guestId = 'host'; ws.roomCode = code; ws.role = 'host'; send(ws, { type: 'host-ready', roomCode: code, guestCount: room.guests.size, maxGuests, iceServers: iceServers(code) });
        for (const [guestId, guestSocket] of room.guests) send(ws, { type: 'guest-joined', guestId, ...(guestSocket.device ? { device: guestSocket.device } : {}) });
      } else if (role === 'guest') {
        if (!equalSecret(token, room.guestToken) || !room.guestToken) { send(ws, { type: 'error', message: 'This room requires a valid guest invitation.' }); return ws.close(1008, 'Unauthorized'); }
        if (room.guests.size >= maxGuests) { send(ws, { type: 'error', message: 'This room is full.' }); return ws.close(1008, 'Room full'); }
        const guestId = randomToken(9); ws.guestId = guestId; ws.roomCode = code; ws.role = 'guest'; ws.device = null; ws.guestAnnounced = false; room.guests.set(guestId, ws);
        send(ws, { type: 'guest-ready', guestId, iceServers: iceServers(code), deviceAuthAvailable: true });
        ws.guestAnnounceTimer = setTimeout(() => { if (!ws.guestAnnounced && rooms.get(code) === room && room.guests.get(guestId) === ws) { ws.guestAnnounced = true; send(room.host, { type: 'guest-joined', guestId }); } }, 1200);
      } else { send(ws, { type: 'error', message: 'Invalid room role.' }); return ws.close(1008, 'Invalid role'); }
      ws.on('message', async raw => {
        if (raw.length > MAX_SIGNAL_BYTES) return ws.close(1009, 'Message too large');
        let msg; try { msg = JSON.parse(raw.toString()); } catch { return send(ws, { type: 'error', message: 'Invalid signaling message.' }); }
        if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return send(ws, { type: 'error', message: 'Invalid signaling message.' });
        const current = rooms.get(ws.roomCode); if (!current || current.closed) return ws.close(1008, 'Room closed');
        if (ws.role === 'host' && msg.type === 'close-room') {
          closeRoom(ws.roomCode);
        } else if (ws.role === 'host' && msg.type === 'invite-guests') {
          if (current.guestToken) return send(ws, { type: 'guest-invite', guestToken: current.guestToken, guestUrlPath: '/guest.html', roomCode: current.code });
          current.guestToken = randomToken(); send(ws, { type: 'guest-invite', guestToken: current.guestToken, guestUrlPath: '/guest.html', roomCode: current.code });
        } else if (ws.role === 'host' && ['offer', 'candidate', 'host-control'].includes(msg.type)) {
          const target = current.guests.get(msg.guestId); if (!target) return send(ws, { type: 'error', message: 'Guest is no longer connected.' });
          if (msg.type === 'offer' && typeof msg.sdp === 'string' && msg.sdp.length < MAX_SIGNAL_BYTES) send(target, { type: 'offer', sdp: msg.sdp });
          else if (msg.type === 'candidate' && validIceCandidate(msg.candidate)) send(target, { type: 'candidate', candidate: msg.candidate });
          else if (msg.type === 'host-control' && ['mute-audio', 'enable-audio', 'disable-video', 'enable-video', 'kick'].includes(msg.action)) {
            send(target, { type: 'host-control', action: msg.action }); if (msg.action === 'kick') { current.guests.delete(msg.guestId); target.close(1000, 'Removed by host'); send(ws, { type: 'guest-left', guestId: msg.guestId }); }
          } else send(ws, { type: 'error', message: 'Invalid host signaling payload.' });
        } else if (ws.role === 'guest' && msg.type === 'device-auth') {
          if (ws.deviceAuthAttempted) return send(ws, { type: 'device-auth-result', ok: false, error: 'Device authentication was already attempted.' });
          ws.deviceAuthAttempted = true;
          const device = await registry.authenticateDevice(msg.credential);
          if (!device || !current.ownerUserId || device.ownerUserId !== current.ownerUserId) {
            // Device registration is optional for invitation guests. Keep the room-token
            // authenticated guest connected and let it join as an unregistered device.
            send(ws, { type: 'device-auth-result', ok: false, error: 'Device is not registered to this studio account. Joining as an invited guest.' });
            return;
          }
          ws.device = { id: device.id, name: device.name, deviceType: device.deviceType, capabilities: device.capabilities };
          if (ws.guestAnnounceTimer) clearTimeout(ws.guestAnnounceTimer);
          const alreadyAnnounced = ws.guestAnnounced;
          ws.guestAnnounced = true;
          send(ws, { type: 'device-auth-result', ok: true, device: ws.device });
          send(current.host, { type: alreadyAnnounced ? 'guest-device-updated' : 'guest-joined', guestId: ws.guestId, device: ws.device });
        } else if (ws.role === 'guest' && msg.type === 'device-heartbeat') {
          const device = await registry.authenticateDevice(msg.credential);
          if (!device || !current.ownerUserId || device.ownerUserId !== current.ownerUserId || (ws.device && ws.device.id !== device.id)) {
            send(ws, { type: 'device-auth-result', ok: false, error: 'This device is no longer authorized for the active account.' });
            return ws.close(1008, 'Device authorization expired');
          }
          ws.device = { id: device.id, name: device.name, deviceType: device.deviceType, capabilities: device.capabilities };
        } else if (ws.role === 'guest' && msg.type === 'leave') {
          if (current.guests.get(ws.guestId) === ws) { current.guests.delete(ws.guestId); send(current.host, { type: 'guest-left', guestId: ws.guestId }); }
          ws.close(1000, 'Guest left');
        } else if (ws.role === 'guest' && ['answer', 'candidate', 'guest-status'].includes(msg.type)) {
          if (msg.type === 'answer' && typeof msg.sdp === 'string' && msg.sdp.length < MAX_SIGNAL_BYTES) send(current.host, { type: 'answer', guestId: ws.guestId, sdp: msg.sdp });
          else if (msg.type === 'candidate' && validIceCandidate(msg.candidate)) send(current.host, { type: 'candidate', guestId: ws.guestId, candidate: msg.candidate });
          else if (msg.type === 'guest-status' && ['camera-on', 'camera-off', 'mic-on', 'mic-off'].includes(msg.status)) send(current.host, { type: 'guest-status', guestId: ws.guestId, status: msg.status });
          else send(ws, { type: 'error', message: 'Invalid guest signaling payload.' });
        } else send(ws, { type: 'error', message: 'Signaling action is not allowed.' });
      });
      ws.on('close', () => {
        if (ws.guestAnnounceTimer) clearTimeout(ws.guestAnnounceTimer);
        const current = rooms.get(ws.roomCode); if (!current) return;
        if (ws.role === 'host' && current.host === ws) current.host = null;
        else if (ws.role === 'guest' && current.guests.get(ws.guestId) === ws) { current.guests.delete(ws.guestId); if (ws.guestAnnounced) send(current.host, { type: 'guest-left', guestId: ws.guestId }); }
      });
    });
  });
  return { server, wss, rooms, listen: () => new Promise(resolve => server.listen(port, host, () => resolve(server.address()))), close: () => new Promise(resolve => { for (const code of [...rooms.keys()]) closeRoom(code); wss.close(); server.close(() => { registry.close(); resolve(); }); }) };
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const config = { host: process.env.GUEST_SIGNAL_HOST || '127.0.0.1', port: Number(process.env.PORT || process.env.GUEST_SIGNAL_PORT || 18788), allowedOrigins: (process.env.GUEST_ALLOWED_ORIGINS || '').split(',').map(v => v.trim()).filter(Boolean), turnUrls: (process.env.GUEST_TURN_URLS || '').split(',').map(v => v.trim()).filter(Boolean), turnSharedSecret: process.env.GUEST_TURN_SHARED_SECRET || '', turnCredentialTtlSeconds: Number(process.env.GUEST_TURN_CREDENTIAL_TTL || 3600) };
  const app = createGuestSignalServer(config);
  app.listen().then(address => process.stdout.write(`Guest signaling listening on ${address.address}:${address.port}\n`));
}
