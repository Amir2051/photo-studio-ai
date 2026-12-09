import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGuestSignalServer } from '../server/guest-signal.mjs';

const running: Array<{
  app: Awaited<ReturnType<typeof createGuestSignalServer>>;
  directory: string;
}> = [];
async function start(options: Record<string, unknown> = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'minu-device-registry-'));
  const app = createGuestSignalServer({
    host: '127.0.0.1',
    port: 0,
    ...options,
    deviceRegistryOptions: {
      dbPath: join(directory, 'devices.sqlite'),
      supabaseUrl: 'https://auth.example.test',
      supabasePublishableKey: 'public-test-key',
      fetchImpl: async (url: string | URL | Request, init?: RequestInit) => {
        if (String(url) !== 'https://auth.example.test/auth/v1/user')
          throw new Error('Unexpected auth URL');
        const auth = new Headers(init?.headers).get('authorization');
        if (auth === 'Bearer user-a-token')
          return new Response(JSON.stringify({ id: 'user-a' }), { status: 200 });
        if (auth === 'Bearer user-b-token')
          return new Response(JSON.stringify({ id: 'user-b' }), { status: 200 });
        return new Response('{}', { status: 401 });
      },
      ...(options.deviceRegistryOptions as Record<string, unknown> | undefined),
    },
  });
  const address = await app.listen();
  running.push({ app, directory });
  return { base: `http://127.0.0.1:${(address as { port: number }).port}` };
}
const auth = (user = 'a') => ({
  authorization: `Bearer user-${user}-token`,
  'content-type': 'application/json',
});
const json = (value: unknown) => JSON.stringify(value);
afterEach(async () => {
  for (const item of running.splice(0)) {
    await item.app.close();
    rmSync(item.directory, { recursive: true, force: true });
  }
});

describe('persistent device registry', () => {
  it('requires a valid Supabase session to create a pairing challenge', async () => {
    const { base } = await start();
    expect((await fetch(`${base}/api/devices/pairing-challenges`, { method: 'POST' })).status).toBe(
      401,
    );
    expect(
      (
        await fetch(`${base}/api/devices/pairing-challenges`, {
          method: 'POST',
          headers: auth('x'),
          body: '{}',
        })
      ).status,
    ).toBe(401);
  });

  it('supports one-time pairing, explicit approval, owner isolation, rename, and revocation', async () => {
    const { base } = await start();
    const challengeResponse = await fetch(`${base}/api/devices/pairing-challenges`, {
      method: 'POST',
      headers: auth(),
      body: json({ label: 'Camera phone' }),
    });
    expect(challengeResponse.status).toBe(201);
    const challenge = await challengeResponse.json();
    expect(challenge.expiresAt).toBeGreaterThan(Date.now());

    const claim = await fetch(`${base}/api/devices/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: json({
        pairingToken: challenge.pairingToken,
        name: 'Studio iPhone',
        deviceType: 'phone',
        capabilities: ['camera', 'microphone', 'camera'],
      }),
    });
    expect(claim.status).toBe(201);
    const paired = await claim.json();
    expect(paired.status).toBe('pending');
    expect(
      (
        await fetch(`${base}/api/devices/claim`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: json({ pairingToken: challenge.pairingToken, name: 'Second claim' }),
        })
      ).status,
    ).toBe(410);
    expect(
      (
        await fetch(`${base}/api/devices/me`, {
          headers: { authorization: `Bearer ${paired.deviceCredential}` },
        })
      ).status,
    ).toBe(403);

    const list = await fetch(`${base}/api/devices`, { headers: auth() });
    const devices = await list.json();
    expect(devices.devices).toHaveLength(1);
    expect(devices.devices[0]).toMatchObject({
      id: paired.deviceId,
      name: 'Studio iPhone',
      deviceType: 'phone',
      status: 'pending',
      capabilities: ['camera', 'microphone'],
    });
    expect(
      (await (await fetch(`${base}/api/devices`, { headers: auth('b') })).json()).devices,
    ).toHaveLength(0);
    expect(
      (
        await fetch(`${base}/api/devices/${paired.deviceId}`, {
          method: 'PATCH',
          headers: auth('b'),
          body: json({ status: 'approved' }),
        })
      ).status,
    ).toBe(404);

    const approved = await fetch(`${base}/api/devices/${paired.deviceId}`, {
      method: 'PATCH',
      headers: auth(),
      body: json({ status: 'approved' }),
    });
    expect((await approved.json()).device.status).toBe('approved');
    const me = await fetch(`${base}/api/devices/me`, {
      headers: { authorization: `Bearer ${paired.deviceCredential}` },
    });
    expect(me.status).toBe(200);
    expect((await me.json()).device.id).toBe(paired.deviceId);

    const renamed = await fetch(`${base}/api/devices/${paired.deviceId}`, {
      method: 'PATCH',
      headers: auth(),
      body: json({ name: 'Overhead camera' }),
    });
    expect((await renamed.json()).device.name).toBe('Overhead camera');
    expect(
      (await fetch(`${base}/api/devices/${paired.deviceId}`, { method: 'DELETE', headers: auth() }))
        .status,
    ).toBe(200);
    expect(
      (
        await fetch(`${base}/api/devices/me`, {
          headers: { authorization: `Bearer ${paired.deviceCredential}` },
        })
      ).status,
    ).toBe(403);
    expect(
      (await (await fetch(`${base}/api/devices`, { headers: auth() })).json()).devices[0].status,
    ).toBe('revoked');
  });

  it('rejects expired challenges and invalid device metadata', async () => {
    let clock = 1_700_000_000_000;
    const { base } = await start({
      now: () => clock,
      deviceRegistryOptions: { challengeTtlMs: 1000 },
    });
    const challenge = await (
      await fetch(`${base}/api/devices/pairing-challenges`, {
        method: 'POST',
        headers: auth(),
        body: '{}',
      })
    ).json();
    clock += 1001;
    expect(
      (
        await fetch(`${base}/api/devices/claim`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: json({ pairingToken: challenge.pairingToken, name: 'Expired phone' }),
        })
      ).status,
    ).toBe(410);
    expect(
      (
        await fetch(`${base}/api/devices/pairing-challenges`, {
          method: 'POST',
          headers: auth(),
          body: '{',
        })
      ).status,
    ).toBe(400);
  });
});
