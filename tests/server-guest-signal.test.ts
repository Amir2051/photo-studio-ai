import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createGuestSignalServer } from '../server/guest-signal.mjs';

const running: Array<Awaited<ReturnType<typeof createGuestSignalServer>>> = [];
async function start(options = {}) {
  const app = createGuestSignalServer({ host: '127.0.0.1', port: 0, deviceRegistryOptions: { dbPath: ':memory:' }, ...options });
  const address = await app.listen();
  running.push(app);
  return { app, base: `http://127.0.0.1:${(address as { port: number }).port}`, ws: `ws://127.0.0.1:${(address as { port: number }).port}/ws` };
}
function nextMessages(socket: WebSocket, type: string, count = 1) {
  return new Promise<any>((resolve, reject) => {
    const messages: any[] = [];
    const timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${type}`)), 2000);
    const onMessage = (raw: WebSocket.RawData) => {
      const message = JSON.parse(raw.toString());
      if (message.type === type) { messages.push(message); if (messages.length === count) { clearTimeout(timeout); socket.off('message', onMessage); resolve(count === 1 ? messages[0] : messages); } }
    };
    socket.on('message', onMessage);
  });
}
const nextMessage = (socket: WebSocket, type: string) => nextMessages(socket, type);
afterEach(async () => { await Promise.all(running.splice(0).map(app => app.close())); });

describe('guest room signaling', () => {
  it('creates a private room and relays offers and answers for multiple guests', async () => {
    const { base, ws } = await start({ maxGuests: 2 });
    const response = await fetch(`${base}/api/guest-rooms`, { method: 'POST' });
    expect(response.status).toBe(201);
    const room = await response.json();
    const host = new WebSocket(`${ws}?room=${room.roomCode}&role=host&token=${room.hostToken}`);
    expect((await nextMessage(host, 'host-ready')).maxGuests).toBe(2);
    host.send(JSON.stringify({ type: 'invite-guests' }));
    const invite = await nextMessage(host, 'guest-invite');
    const joinedPromise = nextMessages(host, 'guest-joined', 2);
    const guests = [new WebSocket(`${ws}?room=${room.roomCode}&role=guest&token=${invite.guestToken}`), new WebSocket(`${ws}?room=${room.roomCode}&role=guest&token=${invite.guestToken}`)];
    const [first, second] = await Promise.all(guests.map(socket => nextMessage(socket, 'guest-ready')));
    const joined = await joinedPromise;
    expect(new Set(joined.map(item => item.guestId)).size).toBe(2);
    host.send(JSON.stringify({ type: 'offer', guestId: first.guestId, sdp: 'v=0\r\n' }));
    expect((await nextMessage(guests[0], 'offer')).sdp).toBe('v=0\r\n');
    guests[1].send(JSON.stringify({ type: 'answer', sdp: 'v=0\r\n' }));
    expect((await nextMessage(host, 'answer')).guestId).toBe(second.guestId);
    const candidate = { candidate: 'candidate:1 1 UDP 2122260223 192.0.2.1 54400 typ host', sdpMid: '0', sdpMLineIndex: 0, usernameFragment: 'unit-test' };
    host.send(JSON.stringify({ type: 'candidate', guestId: first.guestId, candidate }));
    expect((await nextMessage(guests[0], 'candidate')).candidate).toEqual(candidate);
    host.send(JSON.stringify({ type: 'candidate', guestId: first.guestId, candidate: null }));
    expect((await nextMessage(guests[0], 'candidate')).candidate).toBeNull();
    guests[1].send(JSON.stringify({ type: 'candidate', candidate }));
    const relayedCandidate = await nextMessage(host, 'candidate');
    expect(relayedCandidate.guestId).toBe(second.guestId);
    expect(relayedCandidate.candidate).toEqual(candidate);
    host.send(JSON.stringify({ type: 'candidate', guestId: first.guestId, candidate: { candidate: 'x'.repeat(9000) } }));
    expect((await nextMessage(host, 'error')).message).toMatch(/invalid host signaling payload/i);
    guests[0].send(JSON.stringify({ type: 'candidate', candidate: { candidate: 'x'.repeat(9000) } }));
    expect((await nextMessage(guests[0], 'error')).message).toMatch(/invalid guest signaling payload/i);
    guests.forEach(socket => socket.close()); host.close();
  });


  it('keeps four production rooms and their guest signaling isolated at the same time', async () => {
    const { base, ws } = await start();
    const rooms = await Promise.all(Array.from({ length: 4 }, async () => {
      const response = await fetch(`${base}/api/guest-rooms`, { method: 'POST' });
      expect(response.status).toBe(201);
      return response.json();
    }));
    expect(new Set(rooms.map(room => room.roomCode)).size).toBe(4);

    const hosts = rooms.map(room => new WebSocket(`${ws}?room=${room.roomCode}&role=host&token=${room.hostToken}`));
    await Promise.all(hosts.map(host => nextMessage(host, 'host-ready')));
    const invitePromises = hosts.map(host => nextMessage(host, 'guest-invite'));
    hosts.forEach(host => host.send(JSON.stringify({ type: 'invite-guests' })));
    const invites = await Promise.all(invitePromises);

    const guests = rooms.map((room, index) => new WebSocket(`${ws}?room=${room.roomCode}&role=guest&token=${invites[index].guestToken}`));
    const ready = await Promise.all(guests.map(guest => nextMessage(guest, 'guest-ready')));
    await Promise.all(hosts.map(host => nextMessage(host, 'guest-joined')));

    const offers = guests.map((guest, index) => nextMessage(guest, 'offer').then(message => message.sdp));
    hosts.forEach((host, index) => host.send(JSON.stringify({ type: 'offer', guestId: ready[index].guestId, sdp: `v=0\\r\\ns=production-room-${index + 1}\\r\\n` })));
    expect(await Promise.all(offers)).toEqual(rooms.map((_, index) => `v=0\\r\\ns=production-room-${index + 1}\\r\\n`));

    guests.forEach(guest => guest.close());
    hosts.forEach(host => host.close());
  });


  it('removes a guest immediately when the guest leaves and permits a clean rejoin', async () => {
    const { base, ws } = await start({ maxGuests: 2 });
    const room = await (await fetch(`${base}/api/guest-rooms`, { method: 'POST' })).json();
    const host = new WebSocket(`${ws}?room=${room.roomCode}&role=host&token=${room.hostToken}`);
    await nextMessage(host, 'host-ready'); host.send(JSON.stringify({ type: 'invite-guests' }));
    const invite = await nextMessage(host, 'guest-invite');
    const first = new WebSocket(`${ws}?room=${room.roomCode}&role=guest&token=${invite.guestToken}`);
    const firstReady = await nextMessage(first, 'guest-ready'); await nextMessage(host, 'guest-joined');
    const left = nextMessage(host, 'guest-left'); first.send(JSON.stringify({ type: 'leave' }));
    expect((await left).guestId).toBe(firstReady.guestId);
    const second = new WebSocket(`${ws}?room=${room.roomCode}&role=guest&token=${invite.guestToken}`);
    const secondReady = await nextMessage(second, 'guest-ready');
    expect((await nextMessage(host, 'guest-joined')).guestId).toBe(secondReady.guestId);
    first.close(); second.close(); host.close();
  });

  it('applies room-creation limits per forwarded client IP behind the reverse proxy', async () => {
    const { base } = await start();
    const create = (ip: string) => fetch(`${base}/api/guest-rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': ip },
      body: '{}',
    });
    for (let index = 0; index < 5; index += 1) expect((await create('198.51.100.10')).status).toBe(201);
    expect((await create('198.51.100.10')).status).toBe(429);
    expect((await create('198.51.100.11')).status).toBe(201);
  });

  it('does not consume the room-creation quota for rejected sign-in sessions', async () => {
    const registry = {
      handle: async () => false,
      authenticateUser: async (token: string) => {
        if (token !== 'valid-session') throw Object.assign(new Error('Invalid session.'), { status: 401 });
        return 'owner-1';
      },
      authenticateDevice: async () => null,
      close: () => {},
    };
    const { base } = await start({ deviceRegistry: registry });
    const create = (token: string) => fetch(`${base}/api/guest-rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-real-ip': '198.51.100.20' },
      body: '{}',
    });
    for (let index = 0; index < 7; index += 1) expect((await create('expired-session')).status).toBe(401);
    expect((await create('valid-session')).status).toBe(201);
  });

  it('keeps rooms alive after host disconnect, supports host reconnect, and closes explicitly', async () => {
    const { base, ws, app } = await start();
    const room = await (await fetch(`${base}/api/guest-rooms`, { method: 'POST' })).json();
    expect(room.expiresAt).toBeNull();
    const host = new WebSocket(`${ws}?room=${room.roomCode}&role=host&token=${room.hostToken}`);
    await nextMessage(host, 'host-ready');
    host.send(JSON.stringify({ type: 'invite-guests' }));
    const invite = await nextMessage(host, 'guest-invite');
    const firstJoined = nextMessage(host, 'guest-joined');
    const guest = new WebSocket(`${ws}?room=${room.roomCode}&role=guest&token=${invite.guestToken}`);
    const guestReady = await nextMessage(guest, 'guest-ready');
    await firstJoined;

    const hostClosed = new Promise<void>(resolve => host.once('close', () => resolve()));
    host.close();
    await hostClosed;

    const restoredHost = new WebSocket(`${ws}?room=${room.roomCode}&role=host&token=${room.hostToken}`);
    const restoredGuestJoined = nextMessage(restoredHost, 'guest-joined');
    await nextMessage(restoredHost, 'host-ready');
    expect((await restoredGuestJoined).guestId).toBe(guestReady.guestId);
    expect(app.rooms.has(room.roomCode)).toBe(true);

    const guestClosed = nextMessage(guest, 'room-closed');
    restoredHost.send(JSON.stringify({ type: 'close-room' }));
    await guestClosed;
    expect(app.rooms.has(room.roomCode)).toBe(false);
    guest.close();
    restoredHost.close();
  });

  it('authenticates registered devices against the owner of the production room', async () => {
    const registry = {
      handle: async () => false,
      authenticateUser: async (token: string) => token === 'owner-session' ? 'owner-1' : 'owner-2',
      authenticateDevice: async (credential: string) => credential === 'approved-device'
        ? { id: 'device-1', ownerUserId: 'owner-1', name: 'Studio Phone', deviceType: 'phone', capabilities: ['camera', 'microphone'] }
        : null,
      close: () => {},
    };
    const { base, ws } = await start({ deviceRegistry: registry });
    const created = await fetch(`${base}/api/guest-rooms`, { method: 'POST', headers: { authorization: 'Bearer owner-session' } });
    expect(created.status).toBe(201);
    const room = await created.json();
    const host = new WebSocket(`${ws}?room=${room.roomCode}&role=host&token=${room.hostToken}`);
    await nextMessage(host, 'host-ready');
    host.send(JSON.stringify({ type: 'invite-guests' }));
    const invite = await nextMessage(host, 'guest-invite');
    const guest = new WebSocket(`${ws}?room=${room.roomCode}&role=guest&token=${invite.guestToken}`);
    const ready = await nextMessage(guest, 'guest-ready');
    const joined = nextMessage(host, 'guest-joined');
    guest.send(JSON.stringify({ type: 'device-auth', credential: 'approved-device' }));
    const auth = await nextMessage(guest, 'device-auth-result');
    expect(auth.ok).toBe(true);
    expect(auth.device.name).toBe('Studio Phone');
    const source = await joined;
    expect(source.guestId).toBe(ready.guestId);
    expect(source.device.id).toBe('device-1');
    const revokedHeartbeat = nextMessage(guest, 'device-auth-result');
    guest.send(JSON.stringify({ type: 'device-heartbeat', credential: 'revoked-device' }));
    expect((await revokedHeartbeat).ok).toBe(false);
    guest.close(); host.close();

    const otherRoomResponse = await fetch(`${base}/api/guest-rooms`, { method: 'POST', headers: { authorization: 'Bearer other-session' } });
    const otherRoom = await otherRoomResponse.json();
    const otherHost = new WebSocket(`${ws}?room=${otherRoom.roomCode}&role=host&token=${otherRoom.hostToken}`);
    await nextMessage(otherHost, 'host-ready');
    otherHost.send(JSON.stringify({ type: 'invite-guests' }));
    const otherInvite = await nextMessage(otherHost, 'guest-invite');
    const foreignDevice = new WebSocket(`${ws}?room=${otherRoom.roomCode}&role=guest&token=${otherInvite.guestToken}`);
    const foreignReady = await nextMessage(foreignDevice, 'guest-ready');
    foreignDevice.send(JSON.stringify({ type: 'device-auth', credential: 'approved-device' }));
    const downgraded = await nextMessage(foreignDevice, 'device-auth-result');
    expect(downgraded.ok).toBe(false);
    expect(downgraded.error).toMatch(/joining as an invited guest/i);
    const offer = nextMessage(foreignDevice, 'offer');
    otherHost.send(JSON.stringify({ type: 'offer', guestId: foreignReady.guestId, sdp: 'invited-guest-offer' }));
    expect((await offer).sdp).toBe('invited-guest-offer');
    foreignDevice.close(); otherHost.close();
  });

  it('rejects a fifth guest and issues short-lived TURN credentials when configured', async () => {
    const fixedNow = () => 1_700_000_000_000;
    const { base, ws } = await start({ maxGuests: 4, now: fixedNow, turnUrls: ['turn:relay.example:3478'], turnSharedSecret: 'unit-test-secret' });
    const room = await (await fetch(`${base}/api/guest-rooms`, { method: 'POST' })).json();
    const host = new WebSocket(`${ws}?room=${room.roomCode}&role=host&token=${room.hostToken}`);
    const hostReady = await nextMessage(host, 'host-ready');
    expect(hostReady.iceServers[1].username).toBe(`1700003600:${room.roomCode}`);
    expect(hostReady.iceServers[1].credential).toBeTruthy();
    host.send(JSON.stringify({ type: 'invite-guests' })); const invite = await nextMessage(host, 'guest-invite');
    const guests = Array.from({ length: 4 }, () => new WebSocket(`${ws}?room=${room.roomCode}&role=guest&token=${invite.guestToken}`));
    await Promise.all(guests.map(socket => nextMessage(socket, 'guest-ready')));
    const fifth = new WebSocket(`${ws}?room=${room.roomCode}&role=guest&token=${invite.guestToken}`);
    expect((await nextMessage(fifth, 'error')).message).toMatch(/full/i);
    guests.forEach(socket => socket.close()); host.close();
  });
});
